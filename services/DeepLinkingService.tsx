import { useEffect } from "react";
import * as Linking from "expo-linking";

import { useGlobalState } from "@/lib/GlobalState";
import { rewriteBaseUrl, devLog } from "@/constants/constants";

const DeepLinkingService = () => {
  const { setGlobalState } = useGlobalState();

  useEffect(() => {
    const handleOpenURL = ({ url }: { url: string }) => {
      devLog("handleOpenURL", url);
      setGlobalState({ pendingUrl: rewriteBaseUrl(url) });
    };

    const onInitialUrl = (url: string | null) => {
      if (url) {
        handleOpenURL({ url });
      }
      setGlobalState({ deepLinkingReady: true });
    };
    const onInitialError = (error: any) => {
      console.error("getInitialURL", error);
      setGlobalState({ deepLinkingReady: true });
    };

    Linking.getInitialURL().then(onInitialUrl).catch(onInitialError);

    // Max wait on the initial URL: guards against getInitialURL never
    // resolving on Android after a force quit
    // (https://github.com/facebook/react-native/issues/25675).
    const timeout = setTimeout(() => {
      setGlobalState({ deepLinkingReady: true });
    }, 15000);

    const subscription = Linking.addEventListener("url", handleOpenURL);
    return () => {
      clearTimeout(timeout);
      subscription.remove();
    };
  }, [setGlobalState]);

  return null;
};

export default DeepLinkingService;
