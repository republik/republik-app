import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";

import * as Notifications from "expo-notifications";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { GlobalStateProvider } from "@/lib/GlobalState";
import DeepLinkingService from "@/services/DeepLinkingService";
import AppStateService from "@/services/AppStateService";
import PushService from "@/services/PushService";
import Web from "@/components/Web";
import ExpoAudioPlayer from "@/components/AudioPlayer/ExpoAudioPlayer";
import { ColorContextProvider } from "@/lib/ColorContext";
import StatusBar from "@/components/StatusBar";
import * as Sentry from "@sentry/react-native";

Sentry.init({
  // Client key "2.4.11" for builds from 2.4.11 on. Builds up to 2.4.10 send with the
  // "Default" key, so that key can be rate-limited or disabled on its own once
  // most users have updated, without affecting current builds.
  dsn: "https://17dc1acbf4ff65ca9d93fa5a2f0695cb@o4507101684105216.ingest.de.sentry.io/4510103813816400",

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: true,

  // uncomment the line below to enable Spotlight (https://spotlightjs.com)
  // spotlight: __DEV__,
});

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export default Sentry.wrap(function RootLayout() {
  useEffect(() => {
    SplashScreen.hide();
  }, []);

  return (
    <GlobalStateProvider>
      <PushService />
      <DeepLinkingService />
      <AppStateService />
      <SafeAreaProvider>
        <ColorContextProvider>
          <StatusBar />
          <Web />
          <ExpoAudioPlayer />
        </ColorContextProvider>
      </SafeAreaProvider>
    </GlobalStateProvider>
  );
});
