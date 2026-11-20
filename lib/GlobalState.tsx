import React, {
  useState,
  useEffect,
  useCallback,
  useContext,
  useReducer,
  useRef,
  ReactNode,
} from "react";
import { Storage } from "expo-sqlite/kv-store";
import * as Crypto from "expo-crypto";

// Key-value store backed by SQLite, maintained by Expo. The synchronous API is
// used on purpose: AppStateService relies on writes finishing before the app
// is suspended. State persisted by older app versions (in MMKV) is not
// migrated; users start with a fresh state after updating.
const storage = Storage;

export interface Message {
  type: "postMessage" | "clearMessage" | "markMessage";
  content?: Record<string, any>;
  id?: string;
  mark?: boolean;
}

interface PersistedState {
  [key: string]: any;
}

interface GlobalStateContext {
  error: Error | undefined;
  persistedState: PersistedState;
  setPersistedState: (newState: Partial<PersistedState>) => boolean;
  globalState: Record<string, any>;
  setGlobalState: (newState: Record<string, any>) => void;
  pendingMessages: Message[];
  dispatch: React.Dispatch<Message>;
}


const GlobalState = React.createContext<GlobalStateContext | undefined>(
  undefined
);

export const useGlobalState = (): GlobalStateContext => {
  const context = useContext(GlobalState);
  if (!context) {
    throw new Error("useGlobalState must be used within a GlobalStateProvider");
  }
  return context;
};

const KEY = "globalState";

const readStore = ({
  setPersistedStateInternal,
  setGlobalState,
  setError,
}: {
  setPersistedStateInternal: (state: PersistedState) => void;
  setGlobalState: (state: Record<string, any>) => void;
  setError: (error: Error) => void;
}) => {
  try {
    const storedStateString = storage.getItemSync(KEY);
    const storedState = storedStateString ? JSON.parse(storedStateString) : {};
    setPersistedStateInternal(storedState);
  } catch (e) {
    console.error("readStore", e);
    setError(e instanceof Error ? e : new Error("Unknown error reading state"));
  }
  setGlobalState({ persistedStateReady: true });
};

const writeStore = ({
  persistedState,
  setError,
}: {
  persistedState: PersistedState;
  setError: (error: Error) => void;
}): boolean => {
  try {
    storage.setItemSync(KEY, JSON.stringify(persistedState));
    return true;
  } catch (e) {
    console.error("writeStore", e);
    setError(e instanceof Error ? e : new Error("Unknown error writing state"));
    return false;
  }
};

const messageReducer = (state: Message[], action: Message) => {
  switch (action.type) {
    case "postMessage":
      return state.concat({
        id: Crypto.randomUUID(),
        type: "postMessage",
        content: action.content,
      });
    case "clearMessage":
      return state.filter((msg) => msg.id !== action.id);
    case "markMessage":
      const message = state.find((msg) => msg.id === action.id);
      if (!message) {
        if (action.mark) {
          console.warn("message to mark not found");
        }
        return state;
      }
      return state.map((msg) =>
        msg.id === message.id
          ? {
              ...message,
              mark: action.mark,
            }
          : msg
      );
    default:
      throw new Error("Unknown action type");
  }
};

interface GlobalStateProviderProps {
  children: ReactNode;
}

export const GlobalStateProvider: React.FC<GlobalStateProviderProps> = ({
  children,
}) => {
  const [error, setError] = useState<Error | undefined>();
  const [persistedState, setPersistedStateInternal] = useState<PersistedState>({});
  const persistedStateRef = useRef<PersistedState>(persistedState);

  useEffect(() => {
    persistedStateRef.current = persistedState;
  }, [persistedState]);

  const setPersistedState = useCallback(
    (newState: Partial<PersistedState>): boolean => {
      const updatedState = { ...persistedStateRef.current, ...newState };
      persistedStateRef.current = updatedState;
      setPersistedStateInternal(updatedState);
      try {
        return writeStore({
          persistedState: updatedState,
          setError,
        });
      } catch (e) {
        console.error("State persistence failed in setPersistedState:", e);
        setError(e instanceof Error ? e : new Error("Unknown error during persistence"));
        return false;
      }
    },
    [setError]
  );

  const [globalState, setGlobalStateRaw] = useState<Record<string, any>>({});
  const setGlobalState = useCallback(
    (newState: Record<string, any>) =>
      setGlobalStateRaw((state) => ({ ...state, ...newState })),
    []
  );

  const [pendingMessages, dispatch] = useReducer(messageReducer, []);

  useEffect(() => {
    readStore({
      setPersistedStateInternal,
      setGlobalState,
      setError,
    });
  }, [setGlobalState, setPersistedStateInternal]);

  const context: GlobalStateContext = {
    error,
    persistedState,
    setPersistedState,
    globalState,
    setGlobalState,
    pendingMessages,
    dispatch,
  };

  return (
    <GlobalState.Provider value={context}>{children}</GlobalState.Provider>
  );
};
