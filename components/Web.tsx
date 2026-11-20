import React, { useRef, useState, useEffect } from "react";
import { WebView, WebViewMessageEvent } from "react-native-webview";
import type {
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
} from "react-native-webview/lib/WebViewTypes";
import { SafeAreaView } from "react-native-safe-area-context";
import { Platform, BackHandler } from "react-native";
import * as Sentry from "@sentry/react-native";

import {
  APP_USER_AGENT,
  FRONTEND_BASE_URL,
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

// react-native-webview 14 declares `class WebView<P = undefined>`, which turns
// every JSX prop into `never`. Fixed upstream in v16 (react-native-webview
// issue #3977). Remove this alias once the Expo SDK ships webview >= 16.
const TypedWebView = WebView<object>;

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

const getLast = (array: string[]) => array[array.length - 1];

type QueuedMessage = IncomingWebViewMessage & { timestamp: number };

// Strict same-origin check: rejects e.g. "https://www.republik.chchrome-error://..."
const isFrontendUrl = (url: string | undefined | null): url is string => {
  if (!url || !url.startsWith(FRONTEND_BASE_URL)) return false;
  const next = url.charAt(FRONTEND_BASE_URL.length);
  return next === "" || next === "/" || next === "?" || next === "#";
};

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

  const [history, setHistory] = useState<string[]>([]);
  const historyRef = useRef<string[]>([]);
  historyRef.current = history;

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

  // Capture Android back button press
  useEffect(() => {
    if (Platform.OS !== "android") {
      return;
    }
    const backAction = () => {
      const currentHistory = historyRef.current;
      if (
        currentHistory?.length === 1 &&
        getLast(currentHistory) === HOME_URL
      ) {
        BackHandler.exitApp();
        return false;
      }
      if (currentHistory?.length) {
        dispatch({
          type: "postMessage",
          content: {
            type: OutgoingShellEvent.BACK,
          },
        });
        // needs to happen after setGlobalState because set happens instantaneously instant in react native
        setHistory(currentHistory.slice(0, currentHistory.length - 1));
        return true;
      }
      setGlobalState({ pendingUrl: HOME_URL });
      return true;
    };
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      backAction
    );
    return () => {
      subscription.remove();
    };
  }, [setGlobalState, dispatch]);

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
      const restoredUrl = isFrontendUrl(persistedState.url)
        ? persistedState.url
        : HOME_URL;
      console.log(`[Persist] restore: ${restoredUrl} (stored: ${persistedState.url ?? "none"})`);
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

  useWebViewEvent<{ url: string }>(
    IncomingShellEvent.URL_SYNC,
    ({ url: syncUrl }) => {
      if (!isFrontendUrl(syncUrl)) {
        return;
      }
      const shouldPersist = !/\.[a-zA-Z0-9]+$/.test(syncUrl);
      if (shouldPersist && syncUrl !== persistedState.url) {
        console.log(`[Persist] urlSync: ${syncUrl}`);
        setPersistedState({ url: syncUrl });
      }
    }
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

  const captureWebViewFailure = (kind: string, summary: string, data: object) => {
    Sentry.captureMessage(`WebView ${kind}: ${summary}`, {
      level: "error",
      contexts: { webview: { ...data, expectedUrl: webUrl } },
    });
  };

  const onWebViewError = (e: WebViewErrorEvent) => {
    const { code, description } = e.nativeEvent;
    captureWebViewFailure("onError", `${code} ${description}`, e.nativeEvent);
  };

  const onWebViewHttpError = (e: WebViewHttpErrorEvent) => {
    const { statusCode, description } = e.nativeEvent;
    captureWebViewFailure(
      "onHttpError",
      `${statusCode} ${description}`,
      e.nativeEvent
    );
  };

  const renderWebViewError = (
    domain: string | undefined,
    code: number,
    description: string
  ) => {
    captureWebViewFailure("renderError", `${code} ${description}`, {
      domain,
      code,
      description,
    });
    return <NetworkError onReload={() => webviewRef.current?.reload()} />;
  };

  const onNavigationStateChange = ({ url: urlInput }: { url: string }) => {
    const url = urlInput.startsWith(FRONTEND_BASE_URL)
      ? urlInput
      : `${FRONTEND_BASE_URL}${urlInput}`;
    if (!isFrontendUrl(url)) {
      return;
    }
    // deduplicate
    // - called by onMessage routeChange and onNavigationStateChange
    //   - iOS triggers onNavigationStateChange for pushState in the web view
    //   - Android does not
    // - onNavigationStateChange is still necessary
    //   - for all route changes via pendingUrl
    //   - e.g. notifications & link opening
    if (url !== persistedState.url) {
      const shouldPersist = !/\.[a-zA-Z0-9]+$/.test(url);
      if (shouldPersist) {
        console.log(`[Persist] routeChange: ${url}`);
        const success = setPersistedState({ url });
        if (!success) {
          console.warn("[Persist] routeChange: state write failed");
        }
      }
    }

    if (getLast(history) !== url) {
      setHistory((currentHistory) => {
        if (getLast(currentHistory) === url) {
          return currentHistory;
        }
        return currentHistory.concat(url);
      });
    }
  };

  useWebViewEvent<{ url: string }>(
    IncomingShellEvent.ROUTE_CHANGE,
    onNavigationStateChange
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
