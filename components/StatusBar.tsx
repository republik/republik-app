import { StatusBar } from "expo-status-bar";
import { NavigationBar } from "expo-navigation-bar";
import { useColorContext } from "@/lib/ColorContext";
import { useGlobalState } from "@/lib/GlobalState";
import { useOrientation } from "@/lib/useOrientation";
import * as Device from "expo-device";

export default function CustomStatusBar() {
  const {
    globalState: { isFullscreen },
  } = useGlobalState();
  const { colorSchemeKey } = useColorContext();
  const orientation = useOrientation();
  const isAlwaysHidden =
    orientation === "landscape" && !Device.modelName?.match("iPad");

  return (
    <>
      <StatusBar
        // StatusBar style names the content color: "light" = light icons.
        style={colorSchemeKey === "dark" ? "light" : "dark"}
        animated
        hidden={isFullscreen || isAlwaysHidden}
      />
      {/*
        Android only. NavigationBar style names the bar color: "dark" = dark
        bar with light buttons. The app is always edge-to-edge since SDK 56, so
        the bar's background is the SafeAreaView behind it (see Web.tsx).
      */}
      <NavigationBar style={colorSchemeKey === "dark" ? "dark" : "light"} />
    </>
  );
}
