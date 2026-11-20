import { useEffect, useRef } from "react";
import { AppState } from "react-native";

import { useGlobalState } from "@/lib/GlobalState";
import { OutgoingShellEvent } from "@/lib/webViewMessages";

const AppStateService = () => {
  const {
    globalState: { appState },
    setGlobalState,
    setPersistedState,
    dispatch,
  } = useGlobalState();

  // RN 0.87+ types AppState.currentState as `string | null | undefined`.
  const previousAppState = useRef(AppState.currentState);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (
        previousAppState.current === "active" &&
        (nextAppState === "background" || nextAppState === "inactive")
      ) {
        // Passing {} changes no data, but forces a synchronous re-write of
        // the current in-memory state to storage. This is a last-chance flush
        // before the OS suspends (or potentially kills) the process.
        console.log("[Persist] background flush");
        setPersistedState({});
      }
      previousAppState.current = nextAppState;
      setGlobalState({ appState: nextAppState });
    });

    return () => {
      subscription.remove();
    };
  }, [setGlobalState, setPersistedState]);
  
  useEffect(() => {
    if (!appState) {
      return;
    }
    dispatch({
      type: "postMessage",
      content: {
        type: OutgoingShellEvent.APP_STATE,
        current: appState,
      },
    });
  }, [appState, dispatch]);

  return null;
};

export default AppStateService;
