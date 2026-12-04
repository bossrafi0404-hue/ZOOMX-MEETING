import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ConnectionState,
  DisconnectReason,
  LocalVideoTrack,
  Participant,
  RemoteParticipant,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
} from 'livekit-client';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Crown,
  Hand,
  MicOff,
  MonitorUp,
  RefreshCw,
} from 'lucide-react';
import type { ParticipantState, PreJoinMediaConfig } from '../types/zoomx';
import { Avatar } from './Avatar';

export interface MediaStageHandle {
  toggleAudio: () => void;
  muteAudio: () => void;
  toggleVideo: () => void;
  stopVideo: () => void;
  toggleShareScreen: () => void;
  stopScreenShare: () => void;
  switchCameraFacing: () => Promise<'user' | 'environment'>;
  setTileView: (enabled: boolean) => void;
  toggleRaiseHand: () => void;
  setNoiseSuppression: (enabled: boolean) => void;
  setSpeakerVolume: (volumePercent: number) => void;
  setSpeakerMuted: (muted: boolean) => void;
  setAudioOutputDevice: (deviceId: string) => void;
  openVirtualBackgroundDialog: () => void;
  hangup: () => void;
}

interface LiveKitStageProps {
  livekitUrl: string;
  livekitToken: string;
  displayName: string;
  mediaConfig: PreJoinMediaConfig;
  isTileView: boolean;
  roomParticipants?: ParticipantState[];
  onAudioMuteChanged: (muted: boolean) => void;
  onVideoMuteChanged: (muted: boolean) => void;
  onScreenShareChanged: (sharing: boolean) => void;
  onTileViewChanged: (tileView: boolean) => void;
  onErrorNotice?: (msg: string) => void;
  onRetryConnection?: () => void;
  onFallbackToJitsi?: () => void;
}

function VideoTrackTile({
  participant,
  participantMeta,
  source,
  isSpeaking,
  mirrored,
  compact = false,
}: {
  participant: Participant;
  participantMeta?: ParticipantState;
  source: Track.Source;
  isSpeaking: boolean;
  mirrored?: boolean;
  compact?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pub = participant.getTrackPublication(source);
  const track = pub?.track;
  const isMuted = !track || pub?.isMuted;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !track) return;
    track.attach(el);
    el.play().catch(() => {});
    return () => {
      track.detach(el);
    };
  }, [track]);

  const audioPub = participant.getTrackPublication(Track.Source.Microphone);
  const audioMuted = !audioPub || audioPub.isMuted;
  const displayName =
    participantMeta?.name || participant.name || participant.identity || 'Participant';

  return (
    <div
      className={`relative w-full h-full rounded-2xl overflow-hidden bg-[#0E1525] border transition-colors ${
        isSpeaking ? 'border-blue-500 ring-2 ring-blue-500/35' : 'border-white/10'
      }`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`w-full h-full ${
          source === Track.Source.ScreenShare ? 'object-contain bg-black' : 'object-cover'
        } ${isMuted ? 'hidden' : 'block'} ${mirrored ? '-scale-x-100' : ''}`}
      />

      {isMuted && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#0E1525]">
          <Avatar
            name={displayName}
            avatarUrl={participantMeta?.avatarUrl}
            size={compact ? 'md' : 'xl'}
          />
        </div>
      )}

      {participantMeta?.isHandRaised && source === Track.Source.Camera && (
        <div
          className="absolute top-2.5 left-2.5 h-7 w-7 rounded-lg bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300"
          title="Hand raised"
        >
          <Hand className="h-3.5 w-3.5" />
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 px-3 py-2 bg-gradient-to-t from-black/80 via-black/35 to-transparent flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {source === Track.Source.ScreenShare && (
            <MonitorUp className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
          )}
          {(participantMeta?.role === 'host' || participantMeta?.role === 'cohost') && (
            <Crown className="h-3.5 w-3.5 text-amber-400 shrink-0" />
          )}
          <span className="text-xs font-medium text-white truncate">
            {displayName}
            {participant.isLocal ? ' (You)' : ''}
            {source === Track.Source.ScreenShare ? ' · Screen' : ''}
          </span>
        </div>
        {audioMuted && <MicOff className="h-3.5 w-3.5 text-red-400 shrink-0" />}
      </div>
    </div>
  );
}

function RemoteAudioSink({
  participant,
  volume,
  muted,
  sinkId,
}: {
  participant: RemoteParticipant;
  volume: number;
  muted: boolean;
  sinkId: string;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const micTrack = participant.getTrackPublication(Track.Source.Microphone)?.track;
  const screenAudioTrack = participant.getTrackPublication(Track.Source.ScreenShareAudio)?.track;

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (micTrack) micTrack.attach(el);
    if (screenAudioTrack) screenAudioTrack.attach(el);
    el.play().catch(() => {});
    return () => {
      if (micTrack) micTrack.detach(el);
      if (screenAudioTrack) screenAudioTrack.detach(el);
    };
  }, [micTrack, screenAudioTrack]);

  useEffect(() => {
    const el = audioRef.current as
      | (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> })
      | null;
    if (!el) return;
    el.volume = muted ? 0 : Math.max(0, Math.min(1, volume / 100));
    el.muted = muted;
    if (sinkId && typeof el.setSinkId === 'function') {
      el.setSinkId(sinkId).catch(() => {});
    }
  }, [volume, muted, sinkId]);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
}

export const LiveKitStage = forwardRef<MediaStageHandle, LiveKitStageProps>(function LiveKitStage(
  {
    livekitUrl,
    livekitToken,
    mediaConfig,
    isTileView,
    roomParticipants = [],
    onAudioMuteChanged,
    onVideoMuteChanged,
    onScreenShareChanged,
    onTileViewChanged,
    onErrorNotice,
    onRetryConnection,
    onFallbackToJitsi,
  },
  ref
) {
  const roomRef = useRef<Room | null>(null);
  const [connected, setConnected] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [localRetryCount, setLocalRetryCount] = useState(0);
  const [tick, setTick] = useState(0);
  const [activeSpeakers, setActiveSpeakers] = useState<string[]>([]);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>(
    mediaConfig.facingMode || 'user'
  );
  const [speakerVolume, setSpeakerVolumeState] = useState(100);
  const [speakerMuted, setSpeakerMutedState] = useState(false);
  const [sinkId, setSinkId] = useState(mediaConfig.audioOutputId || '');
  const [page, setPage] = useState(0);

  const forceRender = () => setTick((t) => t + 1);

  useEffect(() => {
    let disposed = false;
    let hasConnectedOnce = false;
    setConnected(false);
    setConnectionError(null);

    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: {
        ...(mediaConfig.videoInputId
          ? { deviceId: mediaConfig.videoInputId }
          : { facingMode: mediaConfig.facingMode || 'user' }),
        resolution: VideoPresets.h720.resolution,
      },
      audioCaptureDefaults: {
        ...(mediaConfig.audioInputId ? { deviceId: mediaConfig.audioInputId } : {}),
        noiseSuppression: mediaConfig.noiseSuppression,
        echoCancellation: true,
        autoGainControl: true,
      },
    });
    roomRef.current = room;

    const connectTimeout = window.setTimeout(() => {
      if (!disposed && !hasConnectedOnce) {
        room.disconnect().catch(() => {});
        setConnectionError(
          `Timed out connecting to LiveKit SFU (${livekitUrl}). Verify LIVEKIT_URL and network/WebRTC connectivity.`
        );
      }
    }, 15_000);

    const handleChange = () => forceRender();

    room.on(RoomEvent.Connected, () => {
      if (disposed) return;
      hasConnectedOnce = true;
      window.clearTimeout(connectTimeout);
      setConnectionError(null);
      setConnected(true);
      forceRender();
    });

    room.on(RoomEvent.Disconnected, (reason) => {
      if (disposed) return;
      window.clearTimeout(connectTimeout);
      setConnected(false);
      if (reason && reason !== DisconnectReason.CLIENT_INITIATED) {
        const msg =
          reason === DisconnectReason.PARTICIPANT_REMOVED
            ? 'You were removed from the LiveKit media room.'
            : reason === DisconnectReason.ROOM_DELETED
              ? 'The LiveKit media room was closed.'
              : `Disconnected from LiveKit SFU (${String(reason)}).`;
        setConnectionError(msg);
      } else if (!hasConnectedOnce) {
        setConnectionError('Unable to establish LiveKit SFU WebSocket connection.');
      }
      forceRender();
    });

    room.on(RoomEvent.ConnectionStateChanged, (state) => {
      if (disposed) return;
      if (state === ConnectionState.Reconnecting) {
        onErrorNotice?.('LiveKit connection interrupted — reconnecting...');
      } else if (state === ConnectionState.Connected) {
        setConnectionError(null);
        setConnected(true);
      }
    });

    room.on(RoomEvent.MediaDevicesError, (err) => {
      if (disposed) return;
      onErrorNotice?.(
        err instanceof Error
          ? `Media device error: ${err.message}`
          : 'Camera or microphone device error.'
      );
    });

    room.on(RoomEvent.ParticipantConnected, handleChange);
    room.on(RoomEvent.ParticipantDisconnected, handleChange);
    room.on(RoomEvent.TrackSubscribed, handleChange);
    room.on(RoomEvent.TrackUnsubscribed, handleChange);
    room.on(RoomEvent.TrackPublished, handleChange);
    room.on(RoomEvent.TrackMuted, (pub, participant) => {
      if (participant.isLocal) {
        if (pub.source === Track.Source.Microphone) onAudioMuteChanged(true);
        if (pub.source === Track.Source.Camera) onVideoMuteChanged(true);
        if (pub.source === Track.Source.ScreenShare) onScreenShareChanged(false);
      }
      forceRender();
    });
    room.on(RoomEvent.TrackUnmuted, (pub, participant) => {
      if (participant.isLocal) {
        if (pub.source === Track.Source.Microphone) onAudioMuteChanged(false);
        if (pub.source === Track.Source.Camera) onVideoMuteChanged(false);
      }
      forceRender();
    });
    room.on(RoomEvent.LocalTrackPublished, (pub) => {
      if (pub.source === Track.Source.ScreenShare) onScreenShareChanged(true);
      if (pub.source === Track.Source.Camera) onVideoMuteChanged(false);
      if (pub.source === Track.Source.Microphone) onAudioMuteChanged(false);
      forceRender();
    });
    room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
      if (pub.source === Track.Source.ScreenShare) onScreenShareChanged(false);
      if (pub.source === Track.Source.Camera) onVideoMuteChanged(!room.localParticipant.isCameraEnabled);
      if (pub.source === Track.Source.Microphone) {
        onAudioMuteChanged(!room.localParticipant.isMicrophoneEnabled);
      }
      forceRender();
    });
    room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      setActiveSpeakers(speakers.map((s) => s.identity));
    });

    const enableMicWithFallback = async () => {
      if (mediaConfig.audioMuted) {
        await room.localParticipant.setMicrophoneEnabled(false).catch(() => {});
        onAudioMuteChanged(true);
        return;
      }
      try {
        await room.localParticipant.setMicrophoneEnabled(true);
        onAudioMuteChanged(false);
      } catch (firstErr) {
        await new Promise((r) => setTimeout(r, 250));
        try {
          await room.localParticipant.setMicrophoneEnabled(true, { deviceId: undefined });
          onAudioMuteChanged(false);
        } catch {
          onAudioMuteChanged(true);
          const msg = firstErr instanceof Error ? firstErr.message : 'Microphone permission denied';
          onErrorNotice?.(`Microphone unavailable: ${msg}`);
        }
      }
    };

    const enableCameraWithFallback = async () => {
      if (mediaConfig.videoMuted) {
        await room.localParticipant.setCameraEnabled(false).catch(() => {});
        onVideoMuteChanged(true);
        return;
      }
      try {
        await room.localParticipant.setCameraEnabled(true);
        onVideoMuteChanged(false);
      } catch (firstErr) {
        // Hardware release delay from PreJoinLobby or Overconstrained deviceId/facingMode
        await new Promise((r) => setTimeout(r, 350));
        try {
          await room.localParticipant.setCameraEnabled(true, {
            deviceId: undefined,
            facingMode: undefined,
          });
          onVideoMuteChanged(false);
        } catch {
          onVideoMuteChanged(true);
          const msg = firstErr instanceof Error ? firstErr.message : 'Camera permission denied';
          onErrorNotice?.(`Camera unavailable: ${msg}`);
        }
      }
    };

    room
      .connect(livekitUrl, livekitToken, { autoSubscribe: true })
      .then(async () => {
        if (disposed) return;
        hasConnectedOnce = true;
        window.clearTimeout(connectTimeout);
        setConnected(true);
        setConnectionError(null);
        await Promise.all([enableMicWithFallback(), enableCameraWithFallback()]);
        if (!disposed) {
          forceRender();
        }
      })
      .catch((err) => {
        if (disposed) return;
        window.clearTimeout(connectTimeout);
        setConnected(false);
        const errObj = err as { status?: number; reasonName?: string; message?: string };
        const rawMsg = errObj?.message || 'Could not connect to LiveKit SFU server.';
        const statusTag =
          errObj?.status || errObj?.reasonName
            ? ` (${[errObj.status, errObj.reasonName].filter(Boolean).join(' ')})`
            : '';
        const friendlyMsg =
          errObj?.status === 401 || errObj?.reasonName === 'NotAllowed'
            ? `LiveKit authentication failed${statusTag}: ${rawMsg}. Verify LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET match the same LiveKit project.`
            : `${rawMsg}${statusTag}`;
        console.error('[LiveKitStage] Media connection failed:', {
          url: livekitUrl,
          status: errObj?.status,
          reasonName: errObj?.reasonName,
          message: rawMsg,
        });
        setConnectionError(friendlyMsg);
        onErrorNotice?.(friendlyMsg);
      });

    return () => {
      disposed = true;
      window.clearTimeout(connectTimeout);
      room.disconnect().catch(() => {});
      roomRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [livekitUrl, livekitToken, localRetryCount]);

  useImperativeHandle(ref, () => ({
    toggleAudio: async () => {
      const room = roomRef.current;
      if (!room) return;
      const currentlyEnabled = room.localParticipant.isMicrophoneEnabled;
      try {
        await room.localParticipant.setMicrophoneEnabled(!currentlyEnabled);
        onAudioMuteChanged(currentlyEnabled);
        forceRender();
      } catch {
        try {
          await room.localParticipant.setMicrophoneEnabled(!currentlyEnabled, {
            deviceId: undefined,
          });
          onAudioMuteChanged(currentlyEnabled);
          forceRender();
        } catch (err) {
          onErrorNotice?.(err instanceof Error ? err.message : 'Microphone permission error.');
        }
      }
    },
    muteAudio: async () => {
      const room = roomRef.current;
      if (!room) return;
      await room.localParticipant.setMicrophoneEnabled(false).catch(() => {});
      onAudioMuteChanged(true);
      forceRender();
    },
    toggleVideo: async () => {
      const room = roomRef.current;
      if (!room) return;
      const currentlyEnabled = room.localParticipant.isCameraEnabled;
      try {
        await room.localParticipant.setCameraEnabled(!currentlyEnabled);
        onVideoMuteChanged(currentlyEnabled);
        forceRender();
      } catch {
        try {
          await room.localParticipant.setCameraEnabled(!currentlyEnabled, {
            deviceId: undefined,
            facingMode: undefined,
          });
          onVideoMuteChanged(currentlyEnabled);
          forceRender();
        } catch (err) {
          onErrorNotice?.(err instanceof Error ? err.message : 'Camera permission error.');
        }
      }
    },
    stopVideo: async () => {
      const room = roomRef.current;
      if (!room) return;
      await room.localParticipant.setCameraEnabled(false).catch(() => {});
      onVideoMuteChanged(true);
      forceRender();
    },
    toggleShareScreen: async () => {
      const room = roomRef.current;
      if (!room) return;
      const currentlySharing = room.localParticipant.isScreenShareEnabled;
      try {
        await room.localParticipant.setScreenShareEnabled(!currentlySharing, {
          audio: true,
          resolution: VideoPresets.h1080.resolution,
        });
        onScreenShareChanged(!currentlySharing);
        forceRender();
      } catch {
        onScreenShareChanged(false);
      }
    },
    stopScreenShare: async () => {
      const room = roomRef.current;
      if (!room) return;
      await room.localParticipant.setScreenShareEnabled(false).catch(() => {});
      onScreenShareChanged(false);
      forceRender();
    },
    switchCameraFacing: async () => {
      const next: 'user' | 'environment' = facingMode === 'user' ? 'environment' : 'user';
      setFacingMode(next);
      const room = roomRef.current;
      if (room) {
        const pub = room.localParticipant.getTrackPublication(Track.Source.Camera);
        const videoTrack = pub?.track as LocalVideoTrack | undefined;
        if (videoTrack) {
          await videoTrack.restartTrack({ facingMode: next }).catch(() => {});
        }
      }
      return next;
    },
    setTileView: (enabled: boolean) => {
      onTileViewChanged(enabled);
    },
    toggleRaiseHand: () => {
      // Handled over WebSocket room state
    },
    setNoiseSuppression: async (enabled: boolean) => {
      const room = roomRef.current;
      if (!room) return;
      const micPub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
      const track = micPub?.track;
      if (track && 'mediaStreamTrack' in track) {
        await track.mediaStreamTrack
          .applyConstraints({ noiseSuppression: enabled, echoCancellation: true })
          .catch(() => {});
      }
    },
    setSpeakerVolume: (volumePercent: number) => {
      setSpeakerVolumeState(volumePercent);
    },
    setSpeakerMuted: (muted: boolean) => {
      setSpeakerMutedState(muted);
    },
    setAudioOutputDevice: async (deviceId: string) => {
      setSinkId(deviceId);
      const room = roomRef.current;
      if (room && deviceId) {
        await room.switchActiveDevice('audiooutput', deviceId).catch(() => {});
      }
    },
    openVirtualBackgroundDialog: () => {
      onErrorNotice?.('Virtual background blur is active on Pre-Join and local video stream.');
    },
    hangup: () => {
      roomRef.current?.disconnect().catch(() => {});
    },
  }));

  const participantsList = useMemo(() => {
    void tick;
    const room = roomRef.current;
    if (!room) return [];
    return [room.localParticipant, ...Array.from(room.remoteParticipants.values())];
  }, [tick]);

  const remoteParticipants = useMemo(() => {
    void tick;
    const room = roomRef.current;
    if (!room) return [];
    return Array.from(room.remoteParticipants.values());
  }, [tick]);

  const screenShareOwner = useMemo(() => {
    return participantsList.find((p) => {
      const pub = p.getTrackPublication(Track.Source.ScreenShare);
      return Boolean(pub?.track && !pub.isMuted);
    });
  }, [participantsList]);

  const PAGE_SIZE = 16;
  const totalPages = Math.max(1, Math.ceil(participantsList.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const visibleTiles = participantsList.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const primarySpeaker = useMemo(() => {
    if (activeSpeakers.length > 0) {
      const found = participantsList.find((p) => p.identity === activeSpeakers[0]);
      if (found) return found;
    }
    return participantsList[1] ?? participantsList[0] ?? null;
  }, [activeSpeakers, participantsList]);

  const participantMetaById = useMemo(() => {
    const map = new Map<string, ParticipantState>();
    for (const p of roomParticipants) {
      map.set(p.participantId, p);
    }
    return map;
  }, [roomParticipants]);

  if (connectionError) {
    return (
      <div className="relative w-full h-full bg-[#070B14] rounded-2xl border border-red-500/30 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl bg-[#0E1525] border border-white/10 p-6 text-center space-y-4 shadow-2xl">
          <div className="h-12 w-12 rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center mx-auto text-red-400">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-base font-semibold text-white">LiveKit Connection Failed</h3>
            <p className="text-xs text-slate-300 leading-relaxed break-words">{connectionError}</p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => {
                if (onRetryConnection) {
                  onRetryConnection();
                } else {
                  setLocalRetryCount((n) => n + 1);
                }
              }}
              className="flex-1 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry Connection</span>
            </button>
            {onFallbackToJitsi && (
              <button
                type="button"
                onClick={onFallbackToJitsi}
                className="flex-1 py-2.5 px-4 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-medium text-slate-200 cursor-pointer transition-colors"
              >
                Use WebRTC Fallback
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!connected) {
    return (
      <div className="relative w-full h-full bg-[#070B14] rounded-2xl border border-white/10 flex flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="h-9 w-9 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
        <div className="text-sm font-medium text-slate-200">
          Connecting to LiveKit SFU (1,000-participant scalable media)...
        </div>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full bg-[#070B14] rounded-2xl overflow-hidden border border-white/10 p-2 sm:p-3 flex flex-col gap-2">
      {/* Hidden audio sinks for remote participants */}
      {remoteParticipants.map((rp) => (
        <RemoteAudioSink
          key={rp.identity}
          participant={rp}
          volume={speakerVolume}
          muted={speakerMuted}
          sinkId={sinkId}
        />
      ))}

      {/* Screen share or Speaker View */}
      {screenShareOwner || !isTileView ? (
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-2.5">
          <div className="flex-1 min-h-0">
            {screenShareOwner ? (
              <VideoTrackTile
                participant={screenShareOwner}
                participantMeta={participantMetaById.get(screenShareOwner.identity)}
                source={Track.Source.ScreenShare}
                isSpeaking={false}
              />
            ) : primarySpeaker ? (
              <VideoTrackTile
                participant={primarySpeaker}
                participantMeta={participantMetaById.get(primarySpeaker.identity)}
                source={Track.Source.Camera}
                isSpeaking={activeSpeakers.includes(primarySpeaker.identity)}
                mirrored={primarySpeaker.isLocal && facingMode === 'user'}
              />
            ) : null}
          </div>

          <div className="h-28 lg:h-full lg:w-56 shrink-0 flex lg:flex-col gap-2 overflow-x-auto lg:overflow-y-auto">
            {participantsList.slice(0, 12).map((p) => (
              <div key={p.identity} className="w-40 lg:w-full h-full lg:h-32 shrink-0">
                <VideoTrackTile
                  participant={p}
                  participantMeta={participantMetaById.get(p.identity)}
                  source={Track.Source.Camera}
                  isSpeaking={activeSpeakers.includes(p.identity)}
                  mirrored={p.isLocal && facingMode === 'user'}
                  compact
                />
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* Paginated Gallery Grid (up to 1,000 participants) */
        <div
          className={`flex-1 min-h-0 grid gap-2.5 ${
            visibleTiles.length <= 1
              ? 'grid-cols-1'
              : visibleTiles.length <= 2
                ? 'grid-cols-1 md:grid-cols-2'
                : visibleTiles.length <= 4
                  ? 'grid-cols-2'
                  : visibleTiles.length <= 9
                    ? 'grid-cols-2 md:grid-cols-3'
                    : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'
          }`}
        >
          {visibleTiles.map((p) => (
            <VideoTrackTile
              key={p.identity}
              participant={p}
              participantMeta={participantMetaById.get(p.identity)}
              source={Track.Source.Camera}
              isSpeaking={activeSpeakers.includes(p.identity)}
              mirrored={p.isLocal && facingMode === 'user'}
            />
          ))}
        </div>
      )}

      {totalPages > 1 && isTileView && !screenShareOwner && (
        <div className="flex items-center justify-center gap-3 py-1">
          <button
            type="button"
            disabled={safePage === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="p-1.5 rounded-lg bg-[#162036] disabled:opacity-40 text-slate-200 cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="text-xs font-mono text-slate-300">
            Page {safePage + 1} / {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage >= totalPages - 1}
            onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            className="p-1.5 rounded-lg bg-[#162036] disabled:opacity-40 text-slate-200 cursor-pointer"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
});
