import { AudioEvent } from "@/components/AudioPlayer/AudioEvent";

/**
 * Messages the web frontend (plattform, apps/www) sends to the app via
 * `window.ReactNativeWebView.postMessage`. The names and payloads are a
 * contract with the web: renaming one here breaks older web deployments.
 *
 * Every message is routed the same way (see `components/Web.tsx`):
 * `onMessage` queues it, the queue calls `dispatchWebViewMessage`, and the
 * handlers registered with `useWebViewEvent` for its `type` run.
 */

/** Messages handled by the app shell (navigation, sharing, system UI). */
export enum ShellEvent {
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

/** Every message type the app knows how to handle. */
export type WebViewEventName = ShellEvent | IncomingAudioEvent;

export type WebViewMessage = {
  type: string;
  id?: string;
  payload?: any;
  // Sent by the web's useColorScheme next to (not inside) the payload.
  colorSchemeKey?: string;
};

export type WebViewEventHandler<P = any> = (
  payload: P,
  message: WebViewMessage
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
  message: WebViewMessage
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
