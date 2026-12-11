/**
 * ExpoAudioPlayer plays the audio the web player controls, using expo-audio.
 * It has no UI of its own: the web sends commands (see IncomingAudioEvent in
 * lib/webViewMessages.ts) and the player reports its state back.
 */
import { AudioQueueItem } from "./types/AudioQueueItem";
import { AudioEvent } from "./AudioEvent";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  createAudioPlayer,
  AudioPlayer,
  AudioStatus,
  setAudioModeAsync,
} from "expo-audio";
import { Asset } from "expo-asset";
import useWebViewEvent from "@/lib/useWebViewEvent";
import useInterval from "@/lib/useInterval";
import { useGlobalState } from "@/lib/GlobalState";
import { AppState, BackHandler, Platform } from "react-native";

type AudioObject = {
  item: AudioQueueItem;
  url: string;
  title: string;
  artist: string;
  // A remote image URL, or the bundled fallback image (a module id from require()).
  artwork: string | number;
  duration: number;
  initialTime?: number;
};

const SYNC_INTERVAL_WHILE_PLAYING = 500;

// Audio commands have always run without holding up the WebView message
// queue: seeking can take a while, and the web does not expect later
// messages to wait for it.
const NOT_BLOCKING = { blocking: false };

// Keep in sync with SKIP_FORWARD_TIME / SKIP_BACKWARD_TIME of the web player
// (plattform: apps/www/src/components/Audio/AudioPlayerController.tsx), so the
// lock-screen buttons skip as far as the in-app buttons do.
const LOCK_SCREEN_SEEK_FORWARD_SECONDS = 30;
const LOCK_SCREEN_SEEK_BACKWARD_SECONDS = 10;

const FALLBACK_ARTWORK = require("../../assets/images/playlist-logo.png");

function getAudioObjectFromQueueItem(
  item: AudioQueueItem,
  coverImage?: string
): AudioObject | null {
  const { meta } = item.document;
  const { title, audioSource, image } = meta ?? {};
  if (!audioSource) {
    return null;
  }
  return {
    item,
    url: audioSource.mp3,
    title: title || "Republik",
    artist: "Republik",
    artwork: coverImage || image || FALLBACK_ARTWORK,
    duration: audioSource.durationMs / 1000,
  };
}

type UIState = {
  isVisible: boolean;
  isExpanded: boolean;
};

type AudioPlayerState = {
  itemId: string;
  playerState: string;
  duration: number;
  position: number;
  playbackRate: number;
  forceUpdate?: boolean;
};

const ExpoAudioPlayer = () => {
  const appState = useRef(AppState.currentState);
  const { dispatch } = useGlobalState();
  const playerRef = useRef<AudioPlayer | null>(null);
  const lazyInitializedTrack = useRef<AudioObject | null>(null);
  const activeTrackRef = useRef<AudioObject | null>(null);
  const isInitializedRef = useRef(false);
  const playbackRateRef = useRef(1);
  const fallbackArtworkUriRef = useRef<string | undefined>(undefined);
  const wasPlayingRef = useRef(false);
  const lastReportedPlayerErrorRef = useRef<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [uiState, setUIState] = useState<UIState>({
    isVisible: false,
    isExpanded: false,
  });

  useEffect(() => {
    setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: "doNotMix",
    });

    playerRef.current = createAudioPlayer(null, {
      updateInterval: SYNC_INTERVAL_WHILE_PLAYING,
    });

    // The lock screen loads artwork from a URL. Resolve the bundled fallback
    // image to a local file once, so tracks without a cover still get artwork
    // (since SDK 58, missing artworkUrl clears the artwork on both platforms).
    Asset.fromModule(FALLBACK_ARTWORK)
      .downloadAsync()
      .then((asset) => {
        fallbackArtworkUriRef.current = asset.localUri ?? asset.uri;
      })
      .catch((error) =>
        console.warn("Could not resolve fallback lock screen artwork", error)
      );

    return () => {
      playerRef.current?.remove();
    };
  }, []);

  const notifyStateSync = useCallback(
    (state: AudioPlayerState) =>
      dispatch({
        type: "postMessage",
        content: {
          type: AudioEvent.SYNC,
          payload: {
            itemId: state.itemId,
            playerState: state.playerState,
            duration: state.duration,
            currentTime: state.position,
            playbackRate: state.playbackRate,
            forceUpdate: state.forceUpdate,
          },
        },
      }),
    [dispatch]
  );

  const notifyQueueAdvance = useCallback(
    (itemId: string) =>
      dispatch({
        type: "postMessage",
        content: {
          type: AudioEvent.QUEUE_ADVANCE,
          payload: itemId,
        },
      }),
    [dispatch]
  );

  const notifyError = useCallback(
    (error: Error) => {
      dispatch({
        type: "postMessage",
        content: {
          type: AudioEvent.ERROR,
          payload: JSON.stringify(error, Object.getOwnPropertyNames(error), 2),
        },
      });
    },
    [dispatch]
  );

  const notifyMinimize = useCallback(() => {
    dispatch({
      type: "postMessage",
      content: {
        type: AudioEvent.MINIMIZE_PLAYER,
        payload: null,
      },
    });
  }, [dispatch]);

  const saveProgressToWeb = useCallback((track: AudioObject | null) => {
    const player = playerRef.current;
    const mediaId = track?.item.document.meta?.audioSource?.mediaId;
    if (player && mediaId && player.currentTime > 0) {
      dispatch({
        type: "postMessage",
        content: {
          type: AudioEvent.MEDIA_PROGRESS_UPDATE,
          currentTime: player.currentTime,
          mediaId,
        },
      });
    }
  }, [dispatch]);

  const resetCurrentTrack = useCallback(async () => {
    saveProgressToWeb(activeTrackRef.current);
    lazyInitializedTrack.current = null;
    activeTrackRef.current = null;
    playerRef.current?.clearLockScreenControls();
    playerRef.current?.pause();
  }, [saveProgressToWeb]);

  const handleError = useCallback(
    (error: Error) => {
      console.error(error);
      notifyError(error);
    },
    [notifyError]
  );

  const applyPlaybackRate = useCallback((player: AudioPlayer) => {
    player.setPlaybackRate(playbackRateRef.current);
  }, []);

  const activateLockScreen = useCallback(
    (player: AudioPlayer, track: AudioObject) => {
      player.setActiveForLockScreen(
        true,
        {
          title: track.title,
          artist: track.artist,
          artworkUrl:
            typeof track.artwork === "string"
              ? track.artwork
              : fallbackArtworkUriRef.current,
        },
        {
          showSeekForward: true,
          showSeekBackward: true,
          seekForwardIntervalSeconds: LOCK_SCREEN_SEEK_FORWARD_SECONDS,
          seekBackwardIntervalSeconds: LOCK_SCREEN_SEEK_BACKWARD_SECONDS,
        }
      );
    },
    []
  );

  const syncStateWithWebUI = useCallback(async () => {
    const player = playerRef.current;
    if (!player) return;

    const track = activeTrackRef.current ?? lazyInitializedTrack.current;
    const rate = playbackRateRef.current;

    if (isInitializedRef.current && track) {
      if (Math.abs(player.playbackRate - rate) > 0.01) {
        player.setPlaybackRate(rate);
      }

      notifyStateSync({
        itemId: track.item.id,
        playerState: player.playing
          ? "playing"
          : player.isBuffering
          ? "buffering"
          : player.isLoaded
          ? "paused"
          : "loading",
        duration: player.duration || 0,
        position: player.currentTime || 0,
        playbackRate: rate,
      });
    } else if (lazyInitializedTrack.current) {
      notifyStateSync({
        itemId: lazyInitializedTrack.current.item.id,
        playerState: "idle",
        duration: 0,
        position: lazyInitializedTrack.current.initialTime ?? 0,
        playbackRate: rate,
        forceUpdate: true,
      });
    }
  }, [notifyStateSync]);

  const handleQueueAdvance = useCallback(
    async (itemId: string) => {
      notifyQueueAdvance(itemId);
      syncStateWithWebUI();
    },
    [syncStateWithWebUI, notifyQueueAdvance]
  );

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;

    const statusListener = player.addListener(
      "playbackStatusUpdate",
      (status: AudioStatus) => {
        setIsPlaying(status.playing);
        setIsBuffering(status.isBuffering);

        // Playback can stop without a command from the web UI: lock screen or
        // notification controls, phone calls and other audio focus loss, and
        // (since SDK 58, Android) unplugged headphones or Bluetooth. The sync
        // interval stops together with playback, so push the new state once.
        if (status.playing !== wasPlayingRef.current) {
          wasPlayingRef.current = status.playing;
          syncStateWithWebUI();
        }

        // Load and playback errors (e.g. an unreachable mp3) are reported on
        // the status since SDK 56 rather than thrown. Report each one once.
        if (status.error && status.error !== lastReportedPlayerErrorRef.current) {
          lastReportedPlayerErrorRef.current = status.error;
          handleError(new Error(status.error));
        } else if (!status.error) {
          lastReportedPlayerErrorRef.current = null;
        }

        if (status.didJustFinish && activeTrackRef.current) {
          handleQueueAdvance(activeTrackRef.current.item.id);
          resetCurrentTrack();
        }
      }
    );

    return () => {
      statusListener.remove();
    };
  }, [handleQueueAdvance, resetCurrentTrack, syncStateWithWebUI, handleError]);

  const handlePlay = useCallback(
    async (initialTime?: number) => {
      try {
        const player = playerRef.current;
        if (!player) return;

        if (!isInitializedRef.current) {
          isInitializedRef.current = true;
          if (lazyInitializedTrack.current) {
            const track = lazyInitializedTrack.current;
            activeTrackRef.current = track;

            player.replace({ uri: track.url });
            activateLockScreen(player, track);

            initialTime = track.initialTime;
          }
        }

        if (initialTime && initialTime > 0) {
          await player.seekTo(initialTime);
        }

        player.play();
        applyPlaybackRate(player);

        if (Platform.OS === "ios") {
          // iOS sometimes needs the rate to be re-applied after playback starts
          setTimeout(() => {
            const currentPlayer = playerRef.current;
            if (currentPlayer) {
              applyPlaybackRate(currentPlayer);
            }
          }, 100);
        }

        syncStateWithWebUI();
      } catch (error: any) {
        handleError(error);
      }
    },
    [syncStateWithWebUI, applyPlaybackRate, activateLockScreen, handleError]
  );

  const handlePause = useCallback(async () => {
    try {
      playerRef.current?.pause();
      syncStateWithWebUI();
    } catch (error: any) {
      handleError(error);
    }
  }, [syncStateWithWebUI, handleError]);

  const handleStop = useCallback(async () => {
    try {
      saveProgressToWeb(activeTrackRef.current);
      isInitializedRef.current = false;
      playerRef.current?.pause();
      playerRef.current?.clearLockScreenControls();
      syncStateWithWebUI();
    } catch (error: any) {
      handleError(error);
    }
  }, [saveProgressToWeb, syncStateWithWebUI, handleError]);

  const handleSeek = useCallback(
    async (payload: number) => {
      try {
        if (isInitializedRef.current) {
          await playerRef.current?.seekTo(payload);
        } else if (lazyInitializedTrack.current) {
          lazyInitializedTrack.current = {
            ...lazyInitializedTrack.current,
            initialTime: payload,
          };
        }
        syncStateWithWebUI();
      } catch (error: any) {
        handleError(error);
      }
    },
    [syncStateWithWebUI, handleError]
  );

  const handleForward = useCallback(
    async (payload: number) => {
      try {
        const player = playerRef.current;
        if (isInitializedRef.current && player) {
          await player.seekTo(player.currentTime + payload);
        } else if (lazyInitializedTrack.current) {
          lazyInitializedTrack.current = {
            ...lazyInitializedTrack.current,
            initialTime: Math.max(
              (lazyInitializedTrack.current.initialTime || 0) + payload,
              0
            ),
          };
        }
        syncStateWithWebUI();
      } catch (error: any) {
        handleError(error);
      }
    },
    [syncStateWithWebUI, handleError]
  );

  const handleBackward = useCallback(
    async (payload: number) => {
      try {
        const player = playerRef.current;
        if (isInitializedRef.current && player) {
          await player.seekTo(Math.max(player.currentTime - payload, 0));
        } else if (lazyInitializedTrack.current) {
          lazyInitializedTrack.current = {
            ...lazyInitializedTrack.current,
            initialTime: Math.max(
              (lazyInitializedTrack.current.initialTime || 0) - payload,
              0
            ),
          };
        }
        syncStateWithWebUI();
      } catch (error: any) {
        handleError(error);
      }
    },
    [syncStateWithWebUI, handleError]
  );

  const handlePlaybackRate = useCallback(
    async (payload: number) => {
      try {
        playbackRateRef.current = payload;
        const player = playerRef.current;
        if (player) {
          applyPlaybackRate(player);
        }
        syncStateWithWebUI();
      } catch (error: any) {
        handleError(error);
      }
    },
    [syncStateWithWebUI, applyPlaybackRate, handleError]
  );

  useInterval(
    () => syncStateWithWebUI(),
    isPlaying || isBuffering ? SYNC_INTERVAL_WHILE_PLAYING : null
  );

  useWebViewEvent<number | undefined>(AudioEvent.PLAY, handlePlay, NOT_BLOCKING);
  useWebViewEvent<void>(AudioEvent.PAUSE, handlePause, NOT_BLOCKING);
  useWebViewEvent<void>(AudioEvent.STOP, handleStop, NOT_BLOCKING);
  useWebViewEvent<number>(AudioEvent.SEEK, handleSeek, NOT_BLOCKING);
  useWebViewEvent<number>(AudioEvent.FORWARD, handleForward, NOT_BLOCKING);
  useWebViewEvent<number>(AudioEvent.BACKWARD, handleBackward, NOT_BLOCKING);
  useWebViewEvent<number>(
    AudioEvent.PLAYBACK_RATE,
    handlePlaybackRate,
    NOT_BLOCKING
  );

  type AudioSetupData = {
    item: AudioQueueItem;
    autoPlay?: boolean;
    initialTime?: number;
    playbackRate?: number;
    coverImage?: string;
  };

  useWebViewEvent<AudioSetupData>(
    AudioEvent.SETUP_TRACK,
    async ({
      item,
      autoPlay,
      initialTime,
      playbackRate: newPlaybackRate,
      coverImage,
    }: AudioSetupData) => {
      try {
        const audioObject = getAudioObjectFromQueueItem(item, coverImage);
        if (!audioObject) {
          console.warn("No audio source found for item", item.id);
          return;
        }

        audioObject.initialTime = initialTime || 0;

        if (newPlaybackRate !== undefined && newPlaybackRate > 0) {
          playbackRateRef.current = newPlaybackRate;
        }

        if (!isInitializedRef.current) {
          lazyInitializedTrack.current = audioObject;
          return;
        }

        activeTrackRef.current = audioObject;
        const player = playerRef.current;
        if (player) {
          player.replace({ uri: audioObject.url });
          activateLockScreen(player, audioObject);
        }

        syncStateWithWebUI();
        if (autoPlay) {
          await handlePlay(initialTime);
        } else if (initialTime && player) {
          await player.seekTo(initialTime);
        }
      } catch (error: any) {
        handleError(error);
      }
    },
    NOT_BLOCKING
  );

  useWebViewEvent<UIState>(
    AudioEvent.UPDATE_UI_STATE,
    (newUIState: UIState) => setUIState(newUIState),
    NOT_BLOCKING
  );

  useEffect(() => {
    if (Platform.OS === "android") {
      const handleBackPress = () => {
        if (uiState.isExpanded) {
          notifyMinimize();
          return true;
        }
        return false;
      };

      const backHandler = BackHandler.addEventListener(
        "hardwareBackPress",
        handleBackPress
      );
      return () => backHandler.remove();
    }
  }, [uiState, notifyMinimize]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (
        appState.current?.match(/inactive|background/) &&
        nextAppState === "active"
      ) {
        syncStateWithWebUI();
      }
      appState.current = nextAppState;
    });

    return () => {
      subscription.remove();
    };
  }, [syncStateWithWebUI]);

  return null;
};

export default ExpoAudioPlayer;
