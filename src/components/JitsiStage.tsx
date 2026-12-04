import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { AlertTriangle, RefreshCw, VideoOff } from 'lucide-react';
import type { PreJoinMediaConfig } from '../types/zoomx';
import type { MediaStageHandle } from './LiveKitStage';

export interface JitsiMeetExternalAPIInstance {
  executeCommand: (command: string, ...args: unknown[]) => void;
  addListener: (event: string, listener: (payload: Record<string, unknown>) => void) => void;
  removeListener: (event: string, listener: (payload: Record<string, unknown>) => void) => void;
  dispose: () => void;
}

interface JitsiMeetExternalAPIConstructor {
  new (
    domain: string,
    options: {
      roomName: string;
      width: string | number;
      height: string | number;
      parentNode: HTMLElement;
      userInfo?: { displayName?: string; email?: string };
      configOverwrite?: Record<string, unknown>;
      interfaceConfigOverwrite?: Record<string, unknown>;
    }
  ): JitsiMeetExternalAPIInstance;
}

declare global {
  interface Window {
    JitsiMeetExternalAPI?: JitsiMeetExternalAPIConstructor;
  }
}

let jitsiScriptPromise: Promise<void> | null = null;

function loadJitsiExternalApiScript(): Promise<void> {
  if (window.JitsiMeetExternalAPI) {
    return Promise.resolve();
  }
  if (jitsiScriptPromise) {
    return jitsiScriptPromise;
  }

  jitsiScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://meet.jit.si/external_api.js"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Jitsi SDK')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://meet.jit.si/external_api.js';
    script.async = true;
    const timeout = window.setTimeout(() => {
      jitsiScriptPromise = null;
      reject(new Error('Timed out loading Jitsi Meet SDK.'));
    }, 10000);

    script.onload = () => {
      window.clearTimeout(timeout);
      if (window.JitsiMeetExternalAPI) {
        resolve();
      } else {
        jitsiScriptPromise = null;
        reject(new Error('JitsiMeetExternalAPI unavailable after script load.'));
      }
    };
    script.onerror = () => {
      window.clearTimeout(timeout);
      jitsiScriptPromise = null;
      reject(new Error('Could not reach Jitsi Meet SDK (meet.jit.si).'));
    };
    document.head.appendChild(script);
  });

  return jitsiScriptPromise;
}

export type JitsiStageHandle = MediaStageHandle;

interface JitsiStageProps {
  roomName: string;
  displayName: string;
  email?: string;
  mediaConfig: PreJoinMediaConfig;
  isMuted: boolean;
  isVideoOff: boolean;
  onAudioMuteChanged: (muted: boolean) => void;
  onVideoMuteChanged: (muted: boolean) => void;
  onScreenShareChanged: (sharing: boolean) => void;
  onTileViewChanged: (tileView: boolean) => void;
  onConferenceLeft?: () => void;
}

export const JitsiStage = forwardRef<MediaStageHandle, JitsiStageProps>(function JitsiStage(
  {
    roomName,
    displayName,
    email,
    mediaConfig,
    isMuted,
    isVideoOff,
    onAudioMuteChanged,
    onVideoMuteChanged,
    onScreenShareChanged,
    onTileViewChanged,
    onConferenceLeft,
  },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<JitsiMeetExternalAPIInstance | null>(null);
  const fallbackVideoRef = useRef<HTMLVideoElement | null>(null);
  const fallbackScreenRef = useRef<HTMLVideoElement | null>(null);
  const fallbackStreamRef = useRef<MediaStream | null>(null);
  const fallbackScreenStreamRef = useRef<MediaStream | null>(null);

  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;
  const isVideoOffRef = useRef(isVideoOff);
  isVideoOffRef.current = isVideoOff;

  const [sdkStatus, setSdkStatus] = useState<'loading' | 'ready' | 'fallback'>('loading');
  const [sdkError, setSdkError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>(
    mediaConfig.facingMode || 'user'
  );
  const [fallbackSharing, setFallbackSharing] = useState(false);

  const stopFallbackStream = () => {
    if (fallbackStreamRef.current) {
      fallbackStreamRef.current.getTracks().forEach((t) => t.stop());
      fallbackStreamRef.current = null;
    }
    if (fallbackScreenStreamRef.current) {
      fallbackScreenStreamRef.current.getTracks().forEach((t) => t.stop());
      fallbackScreenStreamRef.current = null;
    }
  };

  const startFallbackCamera = async (targetFacing: 'user' | 'environment' = facingMode) => {
    if (fallbackStreamRef.current) {
      fallbackStreamRef.current.getTracks().forEach((t) => t.stop());
      fallbackStreamRef.current = null;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { noiseSuppression: mediaConfig.noiseSuppression, echoCancellation: true },
        video: { facingMode: targetFacing },
      });
      fallbackStreamRef.current = stream;
      stream.getAudioTracks().forEach((t) => {
        t.enabled = !isMutedRef.current;
      });
      stream.getVideoTracks().forEach((t) => {
        t.enabled = !isVideoOffRef.current;
      });
      if (fallbackVideoRef.current) {
        fallbackVideoRef.current.srcObject = stream;
      }
    } catch {
      // Camera permission denied or unavailable
    }
  };

  useEffect(() => {
    let cancelled = false;
    setSdkStatus('loading');
    setSdkError(null);

    loadJitsiExternalApiScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.JitsiMeetExternalAPI) return;
        containerRef.current.innerHTML = '';

        const api = new window.JitsiMeetExternalAPI('meet.jit.si', {
          roomName,
          width: '100%',
          height: '100%',
          parentNode: containerRef.current,
          userInfo: {
            displayName,
            email,
          },
          configOverwrite: {
            prejoinPageEnabled: false,
            startWithAudioMuted: mediaConfig.audioMuted,
            startWithVideoMuted: mediaConfig.videoMuted,
            disableDeepLinking: true,
            hideConferenceSubject: true,
            hideConferenceTimer: true,
            toolbarButtons: [],
            enableNoAudioDetection: true,
            enableNoisyMicDetection: true,
            noiseSuppression: {
              enabled: mediaConfig.noiseSuppression,
            },
          },
          interfaceConfigOverwrite: {
            SHOW_JITSI_WATERMARK: false,
            SHOW_WATERMARK_FOR_GUESTS: false,
            SHOW_BRAND_WATERMARK: false,
            DISABLE_JOIN_LEAVE_NOTIFICATIONS: true,
            TOOLBAR_ALWAYS_VISIBLE: false,
          },
        });

        apiRef.current = api;
        setSdkStatus('ready');

        api.addListener('audioMuteStatusChanged', (e) => {
          onAudioMuteChanged(Boolean(e.muted));
        });
        api.addListener('videoMuteStatusChanged', (e) => {
          onVideoMuteChanged(Boolean(e.muted));
        });
        api.addListener('screenSharingStatusChanged', (e) => {
          onScreenShareChanged(Boolean(e.on));
        });
        api.addListener('tileViewChanged', (e) => {
          onTileViewChanged(Boolean(e.enabled));
        });
        api.addListener('videoConferenceLeft', () => {
          onConferenceLeft?.();
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setSdkError(err instanceof Error ? err.message : 'Unable to load Jitsi Meet SDK.');
        setSdkStatus('fallback');
        startFallbackCamera(facingMode);
      });

    return () => {
      cancelled = true;
      if (apiRef.current) {
        try {
          apiRef.current.dispose();
        } catch {
          // ignore dispose errors
        }
        apiRef.current = null;
      }
      stopFallbackStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomName, retryTick]);

  // Keep fallback local media tracks synced if Jitsi fallback is active
  useEffect(() => {
    if (sdkStatus !== 'fallback' || !fallbackStreamRef.current) return;
    fallbackStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !isMuted;
    });
    fallbackStreamRef.current.getVideoTracks().forEach((t) => {
      t.enabled = !isVideoOff;
    });
  }, [sdkStatus, isMuted, isVideoOff]);

  useImperativeHandle(ref, () => ({
    toggleAudio: () => {
      if (apiRef.current) {
        apiRef.current.executeCommand('toggleAudio');
      } else {
        onAudioMuteChanged(!isMutedRef.current);
      }
    },
    muteAudio: () => {
      if (apiRef.current && !isMutedRef.current) {
        apiRef.current.executeCommand('toggleAudio');
      }
      onAudioMuteChanged(true);
    },
    toggleVideo: () => {
      if (apiRef.current) {
        apiRef.current.executeCommand('toggleVideo');
      } else {
        onVideoMuteChanged(!isVideoOffRef.current);
      }
    },
    stopVideo: () => {
      if (apiRef.current && !isVideoOffRef.current) {
        apiRef.current.executeCommand('toggleVideo');
      }
      onVideoMuteChanged(true);
    },
    toggleShareScreen: async () => {
      if (apiRef.current) {
        apiRef.current.executeCommand('toggleShareScreen');
        return;
      }
      if (fallbackScreenStreamRef.current) {
        fallbackScreenStreamRef.current.getTracks().forEach((t) => t.stop());
        fallbackScreenStreamRef.current = null;
        setFallbackSharing(false);
        onScreenShareChanged(false);
        return;
      }
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
        fallbackScreenStreamRef.current = screenStream;
        if (fallbackScreenRef.current) {
          fallbackScreenRef.current.srcObject = screenStream;
        }
        screenStream.getVideoTracks()[0]?.addEventListener('ended', () => {
          fallbackScreenStreamRef.current = null;
          setFallbackSharing(false);
          onScreenShareChanged(false);
        });
        setFallbackSharing(true);
        onScreenShareChanged(true);
      } catch {
        setFallbackSharing(false);
        onScreenShareChanged(false);
      }
    },
    stopScreenShare: () => {
      if (apiRef.current) {
        // Only toggle off if currently sharing
        return;
      }
      if (fallbackScreenStreamRef.current) {
        fallbackScreenStreamRef.current.getTracks().forEach((t) => t.stop());
        fallbackScreenStreamRef.current = null;
        setFallbackSharing(false);
        onScreenShareChanged(false);
      }
    },
    switchCameraFacing: async () => {
      const next: 'user' | 'environment' = facingMode === 'user' ? 'environment' : 'user';
      setFacingMode(next);
      if (apiRef.current) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const cams = devices.filter((d) => d.kind === 'videoinput');
          const match = cams.find((c) =>
            next === 'environment'
              ? /back|rear|environment/i.test(c.label)
              : /front|user|facetime/i.test(c.label)
          );
          if (match) {
            apiRef.current.executeCommand('setVideoInputDevice', match.label, match.deviceId);
          } else if (cams.length > 1) {
            const idx = next === 'environment' ? 1 : 0;
            apiRef.current.executeCommand('setVideoInputDevice', cams[idx].label, cams[idx].deviceId);
          }
        } catch {
          // ignore
        }
      } else if (sdkStatus === 'fallback') {
        await startFallbackCamera(next);
      }
      return next;
    },
    setTileView: (enabled: boolean) => {
      if (apiRef.current) {
        apiRef.current.executeCommand('setTileView', enabled);
      }
      onTileViewChanged(enabled);
    },
    toggleRaiseHand: () => {
      if (apiRef.current) {
        apiRef.current.executeCommand('toggleRaiseHand');
      }
    },
    setNoiseSuppression: (enabled: boolean) => {
      if (apiRef.current) {
        apiRef.current.executeCommand('setNoiseSuppressionEnabled', enabled);
      }
    },
    setSpeakerVolume: (volumePercent: number) => {
      if (fallbackVideoRef.current) {
        fallbackVideoRef.current.volume = Math.max(0, Math.min(1, volumePercent / 100));
      }
    },
    setSpeakerMuted: (muted: boolean) => {
      if (fallbackVideoRef.current) {
        fallbackVideoRef.current.muted = muted;
      }
    },
    setAudioOutputDevice: (deviceId: string) => {
      if (apiRef.current && deviceId) {
        apiRef.current.executeCommand('setAudioOutputDevice', deviceId);
      }
    },
    openVirtualBackgroundDialog: () => {
      if (apiRef.current) {
        apiRef.current.executeCommand('toggleVirtualBackgroundDialog');
      }
    },
    hangup: () => {
      if (apiRef.current) {
        try {
          apiRef.current.executeCommand('hangup');
        } catch {
          // ignore
        }
      }
      stopFallbackStream();
    },
  }));

  return (
    <div className="relative w-full h-full bg-[#070B14] rounded-2xl overflow-hidden border border-white/10">
      <div
        ref={containerRef}
        className={`w-full h-full ${sdkStatus === 'fallback' ? 'hidden' : 'block'}`}
      />

      {sdkStatus === 'loading' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#070B14]/90 z-10">
          <div className="h-9 w-9 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
          <div className="text-sm font-medium text-slate-200">
            Connecting to Jitsi Meet WebRTC stage...
          </div>
        </div>
      )}

      {sdkStatus === 'fallback' && (
        <div className="absolute inset-0 flex flex-col bg-[#0A101E]">
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-amber-500/10 border-b border-amber-500/20 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{sdkError || 'Jitsi Meet external script unreachable. Using local WebRTC feed.'}</span>
            </div>
            <button
              type="button"
              onClick={() => setRetryTick((t) => t + 1)}
              className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry Jitsi</span>
            </button>
          </div>

          <div className="flex-1 relative flex items-center justify-center">
            {fallbackSharing && (
              <video
                ref={fallbackScreenRef}
                autoPlay
                playsInline
                className="w-full h-full object-contain bg-black"
              />
            )}
            <video
              ref={fallbackVideoRef}
              autoPlay
              playsInline
              muted
              className={`${
                fallbackSharing
                  ? 'absolute bottom-4 right-4 w-44 aspect-video rounded-xl border border-white/20 shadow-lg'
                  : 'w-full h-full'
              } object-cover ${isVideoOff ? 'hidden' : 'block'} ${
                facingMode === 'user' ? '-scale-x-100' : ''
              }`}
            />
            {isVideoOff && !fallbackSharing && (
              <div className="flex flex-col items-center gap-2 text-slate-400">
                <VideoOff className="h-10 w-10" />
                <span className="text-sm font-medium">{displayName} (Camera Off)</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
