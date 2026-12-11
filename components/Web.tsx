import React, { useRef, useState, useEffect } from "react";
import { WebView, WebViewMessageEvent } from "react-native-webview";
import type {
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
  WebViewNavigation,
} from "react-native-webview/lib/WebViewTypes";
import { SafeAreaView } from "react-native-safe-area-context";
import { Platform, BackHandler } from "react-native";
import * as Sentry from "@sentry/react-native";

import {
  APP_USER_AGENT,
  FRONTEND_BASE_URL,
  HOME_PATH,
  HOME_URL,
  devLog,
} from "../constants/constants";
import { useGlobalState, OutgoingMessage } from "../lib/GlobalState";
import NetworkError from "./NetworkError";
import Loader from "./Loader";
import { useColorContext } from "@/lib/ColorContext";
import useWebViewEvent from "@/lib/useWebViewEvent";
import useShellWebViewEvents from "@/lib/useShellWebViewEvents";
import {
  dispatchWebViewMessage,
  IncomingShellEvent,
  IncomingWebViewMessage,
  OutgoingShellEvent,
} from "@/lib/webViewMessages";
import { downloadFile } from "../lib/downloadFile";
import {
  isHomeUrl,
  isRestorableUrl,
  pathForLog,
  withoutHash,
} from "../lib/urls";

// react-native-webview 14 declares `class WebView<P = undefined>`, which turns
// every JSX prop into `never`. Fixed upstream in v16 (react-native-webview
// issue #3977). Remove this alias once the Expo SDK ships webview >= 16.
const TypedWebView = WebView<object>;

// "No internet connection": iOS NSURLErrorNotConnectedToInternet, Android ERROR_HOST_LOOKUP
const OFFLINE_ERROR_CODE = Platform.OS === "ios" ? -1009 : -2;

// Based on react-native-webview injection for Android
// https://github.com/react-native-webview/react-native-webview/blob/194c6a2335b12cc05283413c44d0948eb5156e02/android/src/main/java/com/reactnativecommunity/webview/RNCWebViewManager.java#L651-L670
const generateMessageJS = (data: OutgoingMessage) => {
  return [
    "(function(){",
    "var event;",
    `var data = ${JSON.stringify(data)};`,
    "try{",
    'event = new MessageEvent("message",{data});',
    "}catch(e){",
    'event = document.createEvent("MessageEvent");',
    'event.initMessageEvent("message",true,true,data,"","",window);',
    "}",
    "document.dispatchEvent(event);",
    "})();",
    "true;",
  ].join("");
};

type QueuedMessage = IncomingWebViewMessage & { timestamp: number };

const Web = () => {
  const {
    globalState,
    setGlobalState,
    persistedState,
    setPersistedState,
    pendingMessages,
    dispatch,
  } = useGlobalState();
  const webviewRef = useRef<WebView<object>>(null);
  const [webUrl, setWebUrl] = useState<string | undefined>();
  const [isReady, setIsReady] = useState(false);
  const { colors, colorSchemeKey } = useColorContext();

  // Latest state reported by the WebView itself (not by the web's messages):
  // its own back-forward list is the source of truth for the back button.
  const currentUrlRef = useRef<string | undefined>(undefined);
  const canGoBackRef = useRef(false);

  const { appState } = globalState;
  const [didCrash, setDidCrash] = useState<boolean | undefined>();

  // Messages from the web, handled one at a time in the order they arrived
  const messageQueue = useRef<QueuedMessage[]>([]);
  const isProcessingQueue = useRef(false);

  useShellWebViewEvents();

  useEffect(() => {
    if (didCrash && appState === "active" && webviewRef.current) {
      webviewRef.current.reload();
      setDidCrash(false);
    }
  }, [appState, didCrash]);

  // Android web view does not support media queries
  useEffect(() => {
    if (Platform.OS !== "android") {
      return;
    }
    // there for we send the os/app color scheme to the web app
    dispatch({
      type: "postMessage",
      content: {
        type: OutgoingShellEvent.OS_COLOR_SCHEME,
        value: colorSchemeKey,
      },
    });
  }, [colorSchemeKey, dispatch]);

  // Android back button: go back in the WebView's own history. With no
  // history left, go to the home page first, then leave the app.
  useEffect(() => {
    if (Platform.OS !== "android") {
      return;
    }
    const backAction = () => {
      if (canGoBackRef.current) {
        webviewRef.current?.goBack();
        return true;
      }
      if (isHomeUrl(currentUrlRef.current)) {
        // Not handled: Android closes the app.
        return false;
      }
      // Replace (not push) the current entry, so the WebView history stays
      // empty and the next back press closes the app.
      webviewRef.current?.injectJavaScript(
        `window.location.replace(${JSON.stringify(HOME_PATH)}); true;`
      );
      return true;
    };
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      backAction
    );
    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    // wait for all services
    if (
      !globalState.deepLinkingReady ||
      !globalState.pushReady ||
      !globalState.persistedStateReady
    ) {
      return;
    }

    if (globalState.pendingUrl) {
      if (webUrl) {
        dispatch({
          type: "postMessage",
          content: {
            type: OutgoingShellEvent.PUSH_ROUTE,
            url: globalState.pendingUrl.replace(FRONTEND_BASE_URL, ""),
          },
        });
      } else {
        setWebUrl(globalState.pendingUrl);
      }
      setGlobalState({ pendingUrl: null });
    } else if (!webUrl) {
      const restoredUrl = isRestorableUrl(persistedState.url)
        ? persistedState.url
        : HOME_URL;
      console.log(
        `[Persist] restore: ${pathForLog(restoredUrl)} (stored: ${pathForLog(persistedState.url)})`
      );
      setWebUrl(restoredUrl);
    }
  }, [webUrl, globalState, persistedState, setGlobalState, dispatch]);

  // Periodic URL sync to guard against OS termination without lifecycle events.
  // Asks the WebView for its actual current URL and persists it via a dedicated
  // "urlSync" message type that does not affect the navigation history stack.
  useEffect(() => {
    if (!isReady) return;

    const interval = setInterval(() => {
      if (webviewRef.current) {
        webviewRef.current.injectJavaScript(`
          (function() {
            window.ReactNativeWebView.postMessage(
              JSON.stringify({ type: '${IncomingShellEvent.URL_SYNC}', payload: { url: window.location.href } })
            );
          })();
          true;
        `);
      }
    }, 10000);

    return () => clearInterval(interval);
  }, [isReady]);

  // Remembers the page to reopen on the next launch.
  const persistUrl = (url: string, source: string) => {
    if (!isRestorableUrl(url)) {
      return;
    }
    const urlToStore = withoutHash(url);
    if (urlToStore === persistedState.url) {
      return;
    }
    console.log(`[Persist] ${source}: ${pathForLog(urlToStore)}`);
    const success = setPersistedState({ url: urlToStore });
    if (!success) {
      console.warn(`[Persist] ${source}: state write failed`);
    }
  };

  useWebViewEvent<{ url: string }>(
    IncomingShellEvent.URL_SYNC,
    ({ url: syncUrl }) => persistUrl(syncUrl, "urlSync")
  );

  // This effect handles sending queued messages
  useEffect(() => {
    if (!isReady) {
      return; // WebView not ready yet
    }

    const message = pendingMessages.filter((msg) => !msg.mark)[0];
    if (!message) {
      return;
    }
    devLog("postMessage", message);
    webviewRef.current?.injectJavaScript(generateMessageJS(message));
    dispatch({
      type: "markMessage",
      id: message.id,
      mark: true,
    });
    setTimeout(() => {
      dispatch({
        type: "markMessage",
        id: message.id,
        mark: false,
      });
    }, 2 * 1000);
  }, [isReady, pendingMessages, dispatch]);

  // Process a single message from the queue: validate it and hand it to the
  // handlers registered with useWebViewEvent (see lib/webViewMessages.ts).
  const processMessage = async (message: QueuedMessage) => {
    if (typeof message?.type !== "string") {
      if (__DEV__) {
        console.warn("WebView message without a type:", message);
      }
      return;
    }

    const startTime = Date.now();

    try {
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => {
          const error = new Error(`WebView message timeout: ${message.type}`);
          error.name = 'WebViewTimeout';
          reject(error);
        }, 3000)
      );

      await Promise.race([dispatchWebViewMessage(message), timeoutPromise]);
      
      // Log slow processing
      const processingTime = Date.now() - startTime;
      if (processingTime > 100) {
        console.warn(`Slow message processing [${message.type}]: ${processingTime}ms`);
      }
    } catch (error) {
      console.error(`WebView message error [${message.type}]:`, {
        error,
        queueAge: Date.now() - message.timestamp,
        platform: Platform.OS
      });
      throw error;
    }
  };

  // Process the message queue asynchronously
  const processMessageQueue = async () => {
    if (isProcessingQueue.current || messageQueue.current.length === 0) {
      return;
    }

    isProcessingQueue.current = true;

    while (messageQueue.current.length > 0) {
      const message = messageQueue.current.shift();
      if (!message) break;

      try {
        await processMessage(message);
      } catch (error) {
        // Error already logged in processMessage, continue processing queue
        console.error('Queue processing error, continuing...', error);
      }

      // Yield control back to the main thread between messages
      await new Promise(resolve => setImmediate(resolve));
    }

    isProcessingQueue.current = false;
  };

  // Fast, non-blocking message handler - just parse and queue
  const onMessage = (e: WebViewMessageEvent) => {
    try {
      const message: IncomingWebViewMessage = JSON.parse(e.nativeEvent.data) || {};
      
      devLog("onMessage (queued)", message);
      
      // Add to queue with timestamp
      messageQueue.current.push({
        ...message,
        timestamp: Date.now()
      });

      // Trigger async processing
      setImmediate(() => processMessageQueue());
      
    } catch (error) {
      console.error('WebView message parse error:', {
        error,
        messageSize: e.nativeEvent.data.length,
        platform: Platform.OS
      });
      // Don't throw - keep WebView responsive
    }
  };

  const captureWebViewFailure = (
    kind: "onError" | "onHttpError",
    code: number,
    description: string,
    data: object,
    level: Sentry.SeverityLevel = "error"
  ) => {
    Sentry.captureMessage(`WebView ${kind}: ${code} ${description}`, {
      level,
      // One issue per failure type and code. The description is localized
      // (German/English), so it must not split the grouping.
      fingerprint: ["webview", kind, String(code)],
      contexts: { webview: { ...data, expectedUrl: webUrl } },
    });
  };

  // Called once per failed page load.
  const onWebViewError = (e: WebViewErrorEvent) => {
    const { code, description } = e.nativeEvent;
    if (code === OFFLINE_ERROR_CODE) {
      // The device is offline: not a bug. Keep it as context for later events.
      Sentry.addBreadcrumb({
        category: "webview",
        level: "warning",
        message: `WebView offline: ${code} ${description}`,
      });
      return;
    }
    captureWebViewFailure("onError", code, description, e.nativeEvent);
  };

  const onWebViewHttpError = (e: WebViewHttpErrorEvent) => {
    const { statusCode, description } = e.nativeEvent;
    captureWebViewFailure(
      "onHttpError",
      statusCode,
      description,
      e.nativeEvent,
      statusCode >= 500 ? "error" : "warning"
    );
  };

  // Called on every render while the error screen is shown, so it must not
  // report anything (that flooded Sentry). onError reports the failure once.
  const renderWebViewError = () => (
    <NetworkError onReload={() => webviewRef.current?.reload()} />
  );

  // Called by the WebView for page loads and History API changes (pushState,
  // replaceState, back/forward) on both iOS and Android.
  const onNavigationStateChange = (navState: WebViewNavigation) => {
    currentUrlRef.current = navState.url;
    canGoBackRef.current = navState.canGoBack;
    persistUrl(navState.url, "navigation");
  };

  // The web also reports its route changes (path only on the pages router).
  // Redundant with onNavigationStateChange for persistence, but kept as a
  // second source in case the WebView misses a History API change.
  useWebViewEvent<{ url: string }>(
    IncomingShellEvent.ROUTE_CHANGE,
    ({ url }) =>
      persistUrl(
        url.startsWith(FRONTEND_BASE_URL) ? url : `${FRONTEND_BASE_URL}${url}`,
        "routeChange"
      )
  );

  return (
    <>
      {webUrl && (
        <SafeAreaView
          style={[
            {
              flex: 1,
              backgroundColor: globalState.isFullscreen
                ? colors.fullScreenStatusBar
                : colors.default,
            },
          ]}
          edges={
            Platform.OS === "android"
              ? ["right", "left", "top", "bottom"]
              : ["top"]
          }
        >
          <TypedWebView
            ref={webviewRef}
            source={{ uri: webUrl }}
            applicationNameForUserAgent={APP_USER_AGENT}
            onNavigationStateChange={onNavigationStateChange}
            onMessage={onMessage}
            onLoad={() => {
              setIsReady(true);
            }}
            startInLoadingState
            renderLoading={() => <Loader loading />}
            renderError={renderWebViewError}
            onError={onWebViewError}
            onHttpError={onWebViewHttpError}
            // stripe url's are included to enable prolong
            // delete once shop.republik.ch is live
            originWhitelist={[
              `${FRONTEND_BASE_URL}*`,
              "https://js.stripe.com",
              "https://*.stripecdn.com",
              "https://newassets.hcaptcha.com",
              "https://*.vimeo.com",
              "https://*.vimeocdn.com"
            ]}
            pullToRefreshEnabled={false}
            allowsFullscreenVideo={true}
            allowsInlineMediaPlayback={true}
            sharedCookiesEnabled={true}
            allowsBackForwardNavigationGestures={true}
            automaticallyAdjustContentInsets={false}
            keyboardDisplayRequiresUserAction={false}
            mediaPlaybackRequiresUserAction={false}
            allowsLinkPreview={true}
            scalesPageToFit={false}
            decelerationRate={0.998}
            onRenderProcessGone={() => {
              setDidCrash(true);
            }}
            onContentProcessDidTerminate={() => {
              setDidCrash(true);
            }}
            onFileDownload={({ nativeEvent: { downloadUrl } }) => {
              downloadFile(downloadUrl);
            }}
            style={{ backgroundColor: colors.default }}
          />
        </SafeAreaView>
      )}
    </>
  );
};

export default Web;
