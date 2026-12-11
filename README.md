# Republik App

A React Native mobile application that provides a native wrapper for the [Republik.ch](https://www.republik.ch) website with enhanced native capabilities.

## Overview

The Republik App is built with Expo SDK 55 and React Native 0.83, serving as a WebView wrapper for the Republik.ch website. The app enables browsing of Republik content while providing native mobile features like background audio playback, push notifications, and deep linking.

## Architecture

### Core Components

- **WebView Container** (`components/Web.tsx`): Main component that renders the Republik website and handles communication
- **Audio Player** (`components/AudioPlayer/ExpoAudioPlayer.tsx`): Headless React component using `expo-audio` with native lock screen controls
- **Global State Management** (`lib/GlobalState.tsx`): Centralized state management for app-wide data
- **Services**: Background services for deep linking, push notifications, and app state

### PostMessage Bridge

The app uses a PostMessage API to communicate between the native React Native layer and the web content:

```typescript
// Native → Web: Sending messages to the webview
dispatch({
  type: "postMessage",
  content: {
    type: "push-route",
    url: "/article/123"
  }
});

// Web → Native: Receiving messages from webview
const onMessage = (e: WebViewMessageEvent) => {
  const message = JSON.parse(e.nativeEvent.data);
  switch (message.type) {
    case "play-audio":
      // Handle audio playback
      break;
    case "share":
      // Handle native sharing
      break;
    // ... other message types
  }
};
```

## Development Setup

### Prerequisites

- Node.js ≥ 18 (LTS version recommended)
- [pnpm](https://pnpm.io/installation) (enable via Corepack: `corepack enable`)
- iOS Simulator (macOS) or Android Emulator; requires Xcode 16+ and Android Studio

### Installation

1. Install dependencies:
```bash
pnpm install
```

2. Start the development server:
```bash
pnpm start
# or
pnpm exec expo start
```

### Running on Devices

#### iOS Simulator
```bash
pnpm ios
# or
pnpm exec expo run:ios
```

#### Android Emulator
```bash
pnpm android
# or
pnpm exec expo run:android
```

#### Physical Device (Development Builds)

For testing on physical devices, a development build needs to be created.

**Prerequisites:**
- EAS CLI installed: `pnpm add -g @expo/eas-cli`
- Expo account (sign up at [expo.dev](https://expo.dev))
- EAS CLI logged in: `eas login`

**Create development builds:**

For iOS:
```bash
eas build --profile development --platform ios
```

For Android:
```bash
eas build --profile development --platform android
```

The builds will be available in your [Expo dashboard](https://expo.dev) for download and installation.

## Configuration

### Environment Variables

Copy `.env.example` to `.env` and fill in the required values:

- `EXPO_PUBLIC_ENV`: Environment name (`development` or `production`)
- `EXPO_PUBLIC_FRONTEND_BASE_URL`: Base URL for the WebView (defaults to `https://www.republik.ch`)
- `SENTRY_AUTH_TOKEN`: Sentry auth token for source map uploads at build time (not bundled into the app)

### Key Files

- `app.json`: Expo app configuration
- `eas.json`: EAS Build configuration
- `package.json`: Dependencies and scripts
- `pnpm-lock.yaml`: Locked dependency versions (use `pnpm install`, not npm)

## Features

### Audio Player

`ExpoAudioPlayer` is a headless React component mounted at the app root alongside the WebView. It uses `expo-audio`'s `createAudioPlayer` API and communicates with the web layer entirely through the PostMessage bridge.

**Lazy initialization**: the track is set up via a `SETUP_TRACK` event before the user hits play. The audio session is started only when `PLAY` is received, reducing unnecessary resource usage.

- Background audio playback
- Native lock screen controls
- Playback speed control
- Forward / backward seek
- Progress synchronization with the web UI at 500 ms intervals while playing
- Android hardware back button collapses the expanded player UI
- Automatic state sync when the app returns to foreground

### URL Persistence

The app persists the WebView's current URL to a SQLite-backed key-value store (`expo-sqlite/kv-store`) so users return to their last-viewed page on next launch. Three complementary strategies ensure the URL is saved reliably:

1. **Navigation events**: The WebView's `onNavigationStateChange` fires for page loads and History API changes (`pushState`, `replaceState`, back/forward) on iOS and Android. The web frontend also sends a `routeChange` postMessage on every navigation. Both paths write to storage immediately.
2. **Periodic sync**: A 10-second interval reads `window.location.href` from the WebView and persists it if it differs from the stored value — a safety net in case a navigation event is missed.
3. **Background flush**: When the app transitions to background or inactive, a synchronous storage write is forced as a last-chance flush before the OS suspends the process.

URLs are stored without `#hash`. One-time pages, such as the sign-in confirmation (`/mitteilung`) or URLs with a `token` parameter, are not stored, and a stored URL is checked again before it is restored (`isRestorableUrl` in `lib/urls.ts`). Logs show only the path, because console output reaches Sentry in production and query strings can contain tokens or email addresses.

> **Android note:** URL formats differ between the sources: the web's app router sends `routeChange` without `#hash` and with a re-encoded query, the pages router sends only the path. Do not use these events to rebuild the navigation history.

### Android Back Button

The hardware back button follows the WebView's own history: while `canGoBack` (reported with every `onNavigationStateChange`) is true, it calls `goBack()`. With no history left it replaces the current page with the home page, and on the home page it closes the app. The app does not keep its own copy of the history, so replace navigations and redirects on the web cannot put the two out of step.

### Messages Between Web and App

The web frontend talks to the app with `window.ReactNativeWebView.postMessage(JSON.stringify({ type, payload }))`. All messages take one path:

1. `onMessage` in `components/Web.tsx` parses the message and appends it to a queue.
2. The queue handles one message at a time: `processMessage` checks that it has a `type` and calls `dispatchWebViewMessage` (`lib/webViewMessages.ts`), with a 3-second timeout.
3. `dispatchWebViewMessage` runs every handler registered for that `type` with the `useWebViewEvent` hook. In development, a message without a handler logs a warning.

Message names are typed in `lib/webViewMessages.ts`: `IncomingShellEvent` for the app shell (navigation, share, haptics, fullscreen, colour scheme, acknowledgements, external links) and `IncomingAudioEvent` for the audio player. To find who handles a message, search for its enum member. Shell handlers live in `lib/useShellWebViewEvents.ts`, except `routeChange` and `urlSync`, which stay in `components/Web.tsx` because they need the WebView's history; audio handlers live in `components/AudioPlayer/ExpoAudioPlayer.tsx`.

By default the queue waits for a handler's promise before it handles the next message, so messages are processed in the order they were sent (e.g. `share` waits for the share sheet, up to the timeout). Handlers registered with `{ blocking: false }`, such as the audio commands, start right away and do not hold up later messages.

In the other direction, the app queues a message with `dispatch({ type: "postMessage", content })` from `useGlobalState`. `content` is an `OutgoingWebViewMessage`: its `type` is an `OutgoingShellEvent` or an outgoing `AudioEvent`, and the typecheck enforces the fields the web expects for it. `components/Web.tsx` delivers one message at a time and re-sends it every 2 seconds until the web answers with `ackMessage`.

The names and payloads are a contract with the web (`plattform`, `apps/www`); keep them backwards compatible, since older web deployments and app versions are in use at the same time.

### Deep Linking

The app handles incoming `republik.ch` URLs and routes them directly into the WebView:

- iOS: Associated domains configured for `republik.ch` and `www.republik.ch`
- Android: Intent filters for HTTPS scheme on both domains

### Push Notifications

Push notifications are handled via [Expo Notifications](https://docs.expo.dev/push-notifications/overview/). Tapping a notification navigates the WebView to the notification's target URL.

- iOS: APNs configuration
- Android: FCM via `google-services.json`

## Deployment with EAS Build

The app uses Expo Application Services (EAS) for building and deploying to app stores.

### Build Profiles

The app has three build profiles configured in `eas.json`:

- **Development**: Development client builds for testing
- **Preview**: Internal distribution builds for testing
- **Production**: App store ready builds with auto-increment

### EAS Setup

1. Install EAS CLI:
```bash
pnpm add -g @expo/eas-cli
```

2. Login to your Expo account:
```bash
eas login
```

### Building

#### Development Build
```bash
eas build --profile development --platform ios
eas build --profile development --platform android
```

#### Preview Build
```bash
eas build --profile preview --platform ios
eas build --profile preview --platform android
```

#### Production Build
```bash
eas build --profile production --platform ios
eas build --profile production --platform android
```

### Submission to App Stores

#### iOS App Store
```bash
eas submit --platform ios --profile production
```

#### Google Play Store
```bash
eas submit --platform android --profile production
```

#### APK File

Download the «Distribution APK» file from Google Play Console and upload it to the APK hosting location.

Make sure to update the APK download link at `republik.ch/app/apk/latest` so that it points to the newly uploaded file.