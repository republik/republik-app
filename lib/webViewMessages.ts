import { AudioEvent } from "@/components/AudioPlayer/AudioEvent";
import type { ColorSchemeSetting } from "./GlobalState";

/**
 * Messages between the app and the web frontend (plattform, apps/www). The
 * names and payloads are a contract with the web: renaming one here breaks
 * older web deployments.
 *
 * Web → app: the web calls `window.ReactNativeWebView.postMessage`. Every
 * message is routed the same way (see `components/Web.tsx`): `onMessage`
 * queues it, the queue calls `dispatchWebViewMessage`, and the handlers
 * registered with `useWebViewEvent` for its `type` run.
 *
 * App → web: `dispatch({ type: "postMessage", content })` from `useGlobalState`
 * queues an `OutgoingWebViewMessage`; `components/Web.tsx` delivers it and
 * re-sends it until the web answers with `ackMessage`.
 */

/** Messages handled by the app shell (navigation, sharing, system UI). */
export enum IncomingShellEvent {
  ROUTE_CHANGE = "routeChange",
  URL_SYNC = "urlSync",
  SHARE = "share",
  HAPTIC = "haptic",
  IS_SIGNED_IN = "isSignedIn",
  FULLSCREEN_ENTER = "fullscreen-enter",
  FULLSCREEN_EXIT = "fullscreen-exit",
  SET_COLOR_SCHEME = "setColorScheme",
  ACK_MESSAGE = "ackMessage",
  EXTERNAL_LINK = "external-link",
}

/** Audio player commands sent by the web (the other `AudioEvent`s go app→web). */
export type IncomingAudioEvent =
  | AudioEvent.PLAY
  | AudioEvent.PAUSE
  | AudioEvent.STOP
  | AudioEvent.SEEK
  | AudioEvent.FORWARD
  | AudioEvent.BACKWARD
  | AudioEvent.PLAYBACK_RATE
  | AudioEvent.SETUP_TRACK
  | AudioEvent.UPDATE_UI_STATE;

/** Messages the app shell sends to the web. */
export enum OutgoingShellEvent {
  BACK = "back",
  PUSH_ROUTE = "push-route",
  OS_COLOR_SCHEME = "osColorScheme",
  APP_STATE = "appState",
  ON_PUSH_REGISTERED = "onPushRegistered",
  AUTHORIZATION = "authorization",
}

export type AudioSyncPayload = {
  itemId: string;
  playerState: string;
  duration: number;
  currentTime: number;
  playbackRate: number;
  forceUpdate?: boolean;
};

/**
 * Fields sent next to `type` for each app→web message. The shapes differ per
 * message because the web reads them that way (see plattform's
 * NativeApp/MessageSync.js and app/components/native-app/handlers).
 */
type OutgoingMessageFields = {
  [OutgoingShellEvent.BACK]: unknown; // no fields besides type
  [OutgoingShellEvent.PUSH_ROUTE]: { url: string };
  [OutgoingShellEvent.OS_COLOR_SCHEME]: { value: string };
  [OutgoingShellEvent.APP_STATE]: { current: string };
  [OutgoingShellEvent.ON_PUSH_REGISTERED]: {
    data: {
      token: string;
      os: string;
      osVersion: string | number;
      brand: string | null;
      model: string | null;
      deviceId: string | null;
      appVersion: string | null;
      userAgent: string;
    };
  };
  [OutgoingShellEvent.AUTHORIZATION]: { url: unknown };
  [AudioEvent.SYNC]: { payload: AudioSyncPayload };
  [AudioEvent.QUEUE_ADVANCE]: { payload: string };
  [AudioEvent.ERROR]: { payload: string };
  [AudioEvent.MINIMIZE_PLAYER]: { payload: null };
  [AudioEvent.MEDIA_PROGRESS_UPDATE]: { currentTime: number; mediaId: string };
};

export type OutgoingWebViewMessage = {
  [K in keyof OutgoingMessageFields]: { type: K } & OutgoingMessageFields[K];
}[keyof OutgoingMessageFields];

/** Every message type the app knows how to handle. */
export type WebViewEventName = IncomingShellEvent | IncomingAudioEvent;

export type IncomingWebViewMessage = {
  type: string;
  id?: string;
  payload?: any;
  // Sent by the web's useColorScheme next to (not inside) the payload.
  colorSchemeKey?: ColorSchemeSetting;
};

export type WebViewEventHandler<P = any> = (
  payload: P,
  message: IncomingWebViewMessage
) => Promise<void> | void;

type Subscription = {
  handler: WebViewEventHandler;
  blocking: boolean;
};

const subscriptions = new Map<string, Set<Subscription>>();

/**
 * Registers a handler. Prefer the `useWebViewEvent` hook in components.
 * Returns a function that removes the handler again.
 *
 * `blocking` (default true): the message queue waits for the handler's
 * promise before it processes the next message, so messages are handled in
 * the order the web sent them. Pass false for handlers that must not hold
 * up later messages; their promise is not awaited and errors are logged.
 */
export function subscribeWebViewEvent(
  name: WebViewEventName,
  handler: WebViewEventHandler,
  { blocking = true }: { blocking?: boolean } = {}
): () => void {
  const subscription: Subscription = { handler, blocking };
  let set = subscriptions.get(name);
  if (!set) {
    set = new Set();
    subscriptions.set(name, set);
  }
  set.add(subscription);
  return () => {
    set.delete(subscription);
  };
}

/**
 * Runs all handlers registered for `message.type`, one after the other.
 * Resolves once every blocking handler has finished; rejects with the first
 * error a blocking handler throws.
 */
export async function dispatchWebViewMessage(
  message: IncomingWebViewMessage
): Promise<void> {
  const set = subscriptions.get(message.type);
  if (!set || set.size === 0) {
    if (__DEV__) {
      console.warn(
        `WebView message "${message.type}" has no handler. ` +
          "Register one with useWebViewEvent or remove it from the web.",
        message
      );
    }
    return;
  }

  // Copy, so handlers that (un)subscribe while running do not affect this run.
  for (const { handler, blocking } of Array.from(set)) {
    if (blocking) {
      await handler(message.payload, message);
    } else {
      // Started right away, but its promise is not awaited.
      Promise.resolve(handler(message.payload, message)).catch((error) =>
        console.error(`WebView message error [${message.type}]:`, error)
      );
    }
  }
}
