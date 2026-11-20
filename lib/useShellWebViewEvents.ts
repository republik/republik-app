import * as Haptics from "expo-haptics";
import { Platform, Share } from "react-native";

import { useGlobalState } from "./GlobalState";
import { handleExternalLink } from "./handleExternalLink";
import useWebViewEvent from "./useWebViewEvent";
import { ShellEvent } from "./webViewMessages";

/**
 * The web sends react-native-haptic-feedback names (used by the first app),
 * e.g. `impactLight` on pull-to-refresh in plattform's Frame/Header.tsx.
 * Map them to the matching expo-haptics call.
 */
const HAPTICS: Record<string, () => Promise<void>> = {
  impactLight: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  impactMedium: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  impactHeavy: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy),
  soft: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft),
  rigid: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid),
  selection: () => Haptics.selectionAsync(),
  notificationSuccess: () =>
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  notificationWarning: () =>
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning),
  notificationError: () =>
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
  // expo-haptics names, which the app used to pass straight through
  success: () =>
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  warning: () =>
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning),
  error: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
};

const haptic = async ({ type }: { type?: string } = {}) => {
  const trigger = type ? HAPTICS[type] : undefined;
  if (!trigger) {
    if (__DEV__) {
      console.warn(`Unknown haptic type "${type}"`);
    }
    return;
  }
  await trigger();
};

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

  useWebViewEvent<{ type?: string }>(ShellEvent.HAPTIC, haptic);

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
