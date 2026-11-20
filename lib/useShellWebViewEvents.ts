import * as Haptics from "expo-haptics";
import { Platform, Share } from "react-native";

import { useGlobalState } from "./GlobalState";
import { handleExternalLink } from "./handleExternalLink";
import useWebViewEvent from "./useWebViewEvent";
import { ShellEvent } from "./webViewMessages";

type SharePayload = {
  url: string;
  title: string;
  message: string;
  subject: string;
  dialogTitle: string;
};

const share = async ({
  url,
  title,
  message,
  subject,
  dialogTitle,
}: SharePayload) => {
  try {
    await Share.share(
      Platform.OS === "ios"
        ? {
            url,
            title,
            message,
          }
        : {
            title,
            message: [message, url].filter(Boolean).join("\n"),
          },
      {
        dialogTitle,
        subject,
      }
    );
  } catch (error) {
    alert(error instanceof Error ? error.message : "An error occurred");
  }
};

/**
 * Handlers for the app-shell messages from the web that only need global
 * state. URL handling (`routeChange`, `urlSync`) lives in `components/Web.tsx`
 * because it needs the WebView's history.
 */
const useShellWebViewEvents = () => {
  const { setGlobalState, setPersistedState, dispatch } = useGlobalState();

  useWebViewEvent<SharePayload>(ShellEvent.SHARE, share);

  useWebViewEvent<{ type: Haptics.NotificationFeedbackType }>(
    ShellEvent.HAPTIC,
    (payload) => Haptics.notificationAsync(payload.type)
  );

  useWebViewEvent<boolean>(ShellEvent.IS_SIGNED_IN, (isSignedIn) => {
    setPersistedState({ isSignedIn });
  });

  useWebViewEvent(ShellEvent.FULLSCREEN_ENTER, () => {
    setGlobalState({ isFullscreen: true });
  });

  useWebViewEvent(ShellEvent.FULLSCREEN_EXIT, () => {
    setGlobalState({ isFullscreen: false });
  });

  useWebViewEvent(ShellEvent.SET_COLOR_SCHEME, (_payload, message) => {
    setPersistedState({ userSetColorScheme: message.colorSchemeKey });
  });

  // The web confirms an app→web message (see "postMessage" in GlobalState),
  // so it is no longer re-sent.
  useWebViewEvent(ShellEvent.ACK_MESSAGE, (_payload, message) => {
    dispatch({
      type: "clearMessage",
      id: message.id,
    });
  });

  useWebViewEvent(ShellEvent.EXTERNAL_LINK, () => {
    handleExternalLink();
  });
};

export default useShellWebViewEvents;
