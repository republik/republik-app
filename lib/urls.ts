import { parse } from "url";

import { FRONTEND_BASE_URL, HOME_PATH } from "../constants/constants";

/** Strict same-origin check: rejects e.g. "https://www.republik.chchrome-error://..." */
export const isFrontendUrl = (
  url: string | undefined | null
): url is string => {
  if (!url || !url.startsWith(FRONTEND_BASE_URL)) return false;
  const next = url.charAt(FRONTEND_BASE_URL.length);
  return next === "" || next === "/" || next === "?" || next === "#";
};

/**
 * The same page is reported with and without `#hash` (the web's app router
 * leaves it out), so compare and store URLs without it.
 */
export const withoutHash = (url: string) => url.split("#")[0];

export const isHomeUrl = (url: string | undefined | null) =>
  isFrontendUrl(url) && (parse(url).pathname || HOME_PATH) === HOME_PATH;

// Pages that only make sense once, such as the sign-in confirmation
// (/mitteilung?type=token-authorization&email=…&token=…). Restoring them on
// the next launch would show an expired token.
const ONE_TIME_PATHS = ["/mitteilung"];
const ONE_TIME_QUERY_KEYS = ["token"];

/** Whether the app may reopen this URL on the next launch. */
export const isRestorableUrl = (
  url: string | undefined | null
): url is string => {
  if (!isFrontendUrl(url)) return false;
  const { pathname, query } = parse(url, true);
  // Files (e.g. a PDF) are opened, not navigated to.
  if (pathname && /\.[a-zA-Z0-9]+$/.test(pathname)) return false;
  if (pathname && ONE_TIME_PATHS.includes(pathname)) return false;
  return !ONE_TIME_QUERY_KEYS.some((key) => query[key] !== undefined);
};

/**
 * The URL's path only, for logs: Sentry receives console output in
 * production, and query strings can contain tokens or email addresses.
 */
export const pathForLog = (url: string | undefined | null) =>
  url ? (parse(url).pathname ?? "(none)") : "none";
