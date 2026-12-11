import { useEffect, useRef } from "react";
import {
  subscribeWebViewEvent,
  WebViewEventHandler,
  WebViewEventName,
} from "./webViewMessages";

/**
 * Subscribes a component to a message from the web frontend. This is the only
 * way messages are handled: see `lib/webViewMessages.ts` for the message names
 * and how dispatch works.
 *
 * The handler always sees the latest props/state; changing it does not
 * re-subscribe.
 *
 * @param eventName The message type to handle.
 * @param callback Called with the message payload and the full message.
 * @param options.blocking Default true: later messages wait until the
 *   returned promise settles. Pass false to start the handler without
 *   holding up the queue.
 */
function useWebViewEvent<P = any>(
  eventName: WebViewEventName,
  callback: WebViewEventHandler<P>,
  { blocking = true }: { blocking?: boolean } = {}
) {
  const savedCallback = useRef<WebViewEventHandler<P>>(callback);

  useEffect(() => {
    savedCallback.current = callback;
  });

  useEffect(() => {
    return subscribeWebViewEvent(
      eventName,
      (payload, message) => savedCallback.current(payload, message),
      { blocking }
    );
  }, [eventName, blocking]);
}

export default useWebViewEvent;
