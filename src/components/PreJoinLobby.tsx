import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  Image as ImageIcon,
  Lock,
  Mic,
  MicOff,
  Share2,
  Shield,
  Sparkles,
  SwitchCamera,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  apiFetch,
  buildMeetingInvitationText,
  formatMeetingId,
  shareMeetingWithDevice,
} from '../lib/api';
import {
  VIRTUAL_BACKGROUNDS,
  type ActiveSessionState,
  type Meeting,
  type PreJoinMediaConfig,
  type VirtualBackgroundOption,
} from '../types/zoomx';
import { Avatar } from './Avatar';

interface PreJoinLobbyProps {
  meeting: Meeting;
  onBack: () => void;
  onEnterMeeting: (session: ActiveSessionState) => void;
}

export function PreJoinLobby({ meeting, onBack, onEnterMeeting }: PreJoinLobbyProps) {
  const { user } = useAuth();
  const isHostOrCoHost =
    Boolean(user) && (user!.id === meeting.hostId || meeting.coHostIds.includes(user!.id));

  const [displayName, setDisplayName] = useState(user?.name ?? '');
  const [passcode, setPasscode] = useState('');
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [noiseSuppression, setNoiseSuppression] = useState(true);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [virtualBg, setVirtualBg] = useState<VirtualBackgroundOption['id']>('none');

  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedAudioIn, setSelectedAudioIn] = useState('');
  const [selectedVideoIn, setSelectedVideoIn] = useState('');
  const [selectedAudioOut, setSelectedAudioOut] = useState('');

  const [micLevel, setMicLevel] = useState(0);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [testingSpeaker, setTestingSpeaker] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (user?.name && !displayName) {
      setDisplayName(user.name);
    }
  }, [user, displayName]);

  const stopPreviewMedia = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  const initPreviewMedia = async () => {
    stopPreviewMedia();
    setMediaError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaError('Browser media devices API is unavailable in this context.');
      return;
    }

    try {
      const constraints: MediaStreamConstraints = {
        audio: selectedAudioIn
          ? {
              deviceId: { exact: selectedAudioIn },
              noiseSuppression,
              echoCancellation: true,
              autoGainControl: true,
            }
          : {
              noiseSuppression,
              echoCancellation: true,
              autoGainControl: true,
            },
        video: selectedVideoIn
          ? {
              deviceId: { exact: selectedVideoIn },
              facingMode,
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }

      // Sync track mute states
      stream.getAudioTracks().forEach((t) => {
        t.enabled = !audioMuted;
      });
      stream.getVideoTracks().forEach((t) => {
        t.enabled = !videoMuted;
      });

      const devices = await navigator.mediaDevices.enumerateDevices();
      const aIn = devices.filter((d) => d.kind === 'audioinput');
      const vIn = devices.filter((d) => d.kind === 'videoinput');
      const aOut = devices.filter((d) => d.kind === 'audiooutput');
      setAudioInputs(aIn);
      setVideoInputs(vIn);
      setAudioOutputs(aOut);
      if (!selectedAudioIn && aIn[0]) setSelectedAudioIn(aIn[0].deviceId);
      if (!selectedVideoIn && vIn[0]) setSelectedVideoIn(vIn[0].deviceId);
      if (!selectedAudioOut && aOut[0]) setSelectedAudioOut(aOut[0].deviceId);

      // Live Web Audio microphone level meter
      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) {
        const ctx = new AudioContext();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const buffer = new Uint8Array(analyser.frequencyBinCount);

        const tick = () => {
          analyser.getByteFrequencyData(buffer);
          let sum = 0;
          for (let i = 0; i < buffer.length; i++) sum += buffer[i];
          const avg = sum / buffer.length;
          setMicLevel(audioMuted ? 0 : Math.min(100, Math.round((avg / 90) * 100)));
          rafRef.current = requestAnimationFrame(tick);
        };
        tick();
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Camera or microphone permission was denied. You can still join muted.';
      setMediaError(msg);
    }
  };

  useEffect(() => {
    initPreviewMedia();
    return () => {
      stopPreviewMedia();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAudioIn, selectedVideoIn, noiseSuppression, facingMode]);

  useEffect(() => {
    if (streamRef.current) {
      streamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = !audioMuted;
      });
    }
  }, [audioMuted]);

  useEffect(() => {
    if (streamRef.current) {
      streamRef.current.getVideoTracks().forEach((t) => {
        t.enabled = !videoMuted;
      });
    }
  }, [videoMuted]);

  const handleTestSpeaker = async () => {
    setTestingSpeaker(true);
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, ctx.currentTime);
      osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.46);
      setTimeout(() => {
        ctx.close().catch(() => {});
        setTestingSpeaker(false);
      }, 500);
    } catch {
      setTestingSpeaker(false);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinError(null);
    setJoining(true);
    try {
      const data = await apiFetch<{
        ticket: string;
        participantId: string;
        role: ActiveSessionState['role'];
        admitted: boolean;
        livekitConfigured?: boolean;
        meeting: Meeting;
      }>(`/api/meetings/${meeting.id}/verify-join`, {
        method: 'POST',
        body: JSON.stringify({
          displayName: displayName.trim(),
          password: passcode,
        }),
      });

      // Release preview stream so LiveKit/Jitsi can claim camera & mic cleanly
      stopPreviewMedia();

      const mediaConfig: PreJoinMediaConfig = {
        audioMuted,
        videoMuted,
        noiseSuppression,
        audioInputId: selectedAudioIn,
        videoInputId: selectedVideoIn,
        audioOutputId: selectedAudioOut,
        facingMode,
        virtualBackground: virtualBg,
      };

      onEnterMeeting({
        ticket: data.ticket,
        participantId: data.participantId,
        role: data.role,
        admitted: data.admitted,
        livekitConfigured: data.livekitConfigured,
        meeting: data.meeting,
        displayName: displayName.trim() || user?.name || 'Guest',
        mediaConfig,
      });
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : 'Unable to join meeting.');
    } finally {
      setJoining(false);
    }
  };

  const activeBg = VIRTUAL_BACKGROUNDS.find((bg) => bg.id === virtualBg);

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex flex-col">
      <header className="flex items-center justify-between gap-4 px-4 sm:px-8 py-4 border-b border-white/10">
        <button
          type="button"
          onClick={() => {
            stopPreviewMedia();
            onBack();
          }}
          className="px-3 py-2 rounded-xl bg-[#0E1525] hover:bg-[#162036] border border-white/10 text-xs font-medium text-slate-200 flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Dashboard</span>
        </button>

        <div className="flex items-center gap-3 min-w-0">
          <div className="text-right min-w-0">
            <div className="text-sm font-semibold text-white truncate max-w-[180px] sm:max-w-md">
              {meeting.title}
            </div>
            <div className="text-xs text-slate-400 font-mono">
              ID {formatMeetingId(meeting.id)} · Host: {meeting.hostName}
            </div>
          </div>
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(
                buildMeetingInvitationText({ id: meeting.id, title: meeting.title })
              );
              setCopiedInvite(true);
              setTimeout(() => setCopiedInvite(false), 2000);
            }}
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-[#0E1525] hover:bg-[#162036] border border-white/10 text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
            title="Copy Meeting Invitation"
          >
            {copiedInvite ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copiedInvite ? 'Copied' : 'Copy Link'}</span>
          </button>
          <button
            type="button"
            onClick={() => shareMeetingWithDevice({ id: meeting.id, title: meeting.title })}
            className="p-2 rounded-xl bg-[#0E1525] hover:bg-[#162036] border border-white/10 text-blue-400 cursor-pointer shrink-0"
            title="Share Meeting"
            aria-label="Share Meeting"
          >
            <Share2 className="h-4 w-4" />
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-8 py-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Camera Preview Column */}
        <section className="lg:col-span-7 space-y-4">
          <div className="relative aspect-video rounded-2xl overflow-hidden bg-[#0E1525] border border-white/10">
            {activeBg?.imageUrl && (
              <img
                src={activeBg.imageUrl}
                alt={activeBg.label}
                className="absolute inset-0 w-full h-full object-cover opacity-55"
              />
            )}

            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`relative z-10 w-full h-full object-cover transition-all ${
                videoMuted || mediaError ? 'opacity-0' : 'opacity-100'
              } ${virtualBg === 'blur' ? 'blur-[2px]' : ''}`}
            />

            {(videoMuted || mediaError) && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#0E1525]/85">
                <Avatar name={displayName || user?.name || 'Guest'} avatarUrl={user?.avatarUrl} size="xl" />
                <div className="text-sm font-medium text-slate-200">
                  {mediaError ? 'Camera preview unavailable' : 'Camera is turned off'}
                </div>
              </div>
            )}

            {/* Scrim + live audio bar */}
            <div className="absolute inset-x-0 bottom-0 z-20 p-4 bg-gradient-to-t from-black/80 via-black/40 to-transparent flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setAudioMuted((v) => !v)}
                  className={`h-10 px-4 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                    audioMuted
                      ? 'bg-red-600 hover:bg-red-500 text-white'
                      : 'bg-[#162036]/90 hover:bg-[#1E2B48] text-white border border-white/15'
                  }`}
                >
                  {audioMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  <span>{audioMuted ? 'Mic Off' : 'Mic On'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setVideoMuted((v) => !v)}
                  className={`h-10 px-4 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                    videoMuted
                      ? 'bg-red-600 hover:bg-red-500 text-white'
                      : 'bg-[#162036]/90 hover:bg-[#1E2B48] text-white border border-white/15'
                  }`}
                >
                  {videoMuted ? <VideoOff className="h-4 w-4" /> : <Video className="h-4 w-4" />}
                  <span>{videoMuted ? 'Cam Off' : 'Cam On'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedVideoIn('');
                    setFacingMode((f) => (f === 'user' ? 'environment' : 'user'));
                  }}
                  className="h-10 px-3 rounded-xl text-xs font-medium flex items-center gap-1.5 bg-[#162036]/90 hover:bg-[#1E2B48] text-white border border-white/15 transition-colors cursor-pointer"
                  title="Switch Front / Rear Camera"
                >
                  <SwitchCamera className="h-4 w-4" />
                  <span className="hidden sm:inline">
                    {facingMode === 'user' ? 'Front' : 'Rear'}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-300 font-mono">MIC</span>
                <div className="w-20 h-2 rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full bg-emerald-400 transition-all duration-75"
                    style={{ width: `${micLevel}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {mediaError && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-4 py-3 flex items-start justify-between gap-3 text-xs text-amber-200">
              <div className="flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{mediaError}</span>
              </div>
              <button
                type="button"
                onClick={initPreviewMedia}
                className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-medium whitespace-nowrap cursor-pointer"
              >
                Retry Permissions
              </button>
            </div>
          )}

          {/* Virtual Background Strip */}
          <div className="rounded-2xl bg-[#0E1525] border border-white/10 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                <ImageIcon className="h-4 w-4 text-blue-400" />
                <span>Virtual Background</span>
              </div>
              <button
                type="button"
                onClick={() => setNoiseSuppression((v) => !v)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer ${
                  noiseSuppression
                    ? 'bg-blue-600/20 border-blue-500/40 text-blue-200'
                    : 'bg-[#070B14] border-white/10 text-slate-400'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Noise Suppression {noiseSuppression ? 'On' : 'Off'}</span>
              </button>
            </div>

            <div className="grid grid-cols-5 gap-2">
              {VIRTUAL_BACKGROUNDS.map((bg) => (
                <button
                  key={bg.id}
                  type="button"
                  onClick={() => setVirtualBg(bg.id)}
                  className={`rounded-xl overflow-hidden border text-left transition-all cursor-pointer ${
                    virtualBg === bg.id
                      ? 'border-blue-500 ring-2 ring-blue-500/30'
                      : 'border-white/10 hover:border-white/25'
                  }`}
                >
                  <div className="h-12 w-full bg-[#070B14] flex items-center justify-center overflow-hidden">
                    {bg.imageUrl ? (
                      <img
                        src={bg.imageUrl}
                        alt={bg.label}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span className="text-[11px] text-slate-400">
                        {bg.id === 'blur' ? 'Blur' : 'Off'}
                      </span>
                    )}
                  </div>
                  <div className="px-2 py-1 text-[11px] text-slate-300 truncate bg-[#070B14]">
                    {bg.label}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Join Configuration & Devices Column */}
        <section className="lg:col-span-5 rounded-2xl bg-[#0E1525] border border-white/10 p-6 space-y-6">
          <div>
            <h1 className="text-xl font-semibold text-white">Ready to join?</h1>
            <p className="text-xs text-slate-400 mt-1">
              {isHostOrCoHost
                ? 'You are joining as Meeting Host with full moderation controls.'
                : meeting.waitingRoomEnabled
                  ? 'Waiting room is active — the host will admit you shortly after joining.'
                  : 'Verify your audio, video, and meeting passcode below.'}
            </p>
          </div>

          <form onSubmit={handleJoin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Your Display Name
              </label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={64}
                disabled={Boolean(user)}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Enter your name"
                className="w-full rounded-xl bg-[#070B14] border border-white/10 px-4 py-2.5 text-sm text-white disabled:opacity-75 focus:outline-none focus:border-blue-500"
              />
            </div>

            {meeting.hasPassword && !isHostOrCoHost && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Meeting Passcode
                </label>
                <div className="relative">
                  <Lock className="h-4 w-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder="Enter meeting passcode"
                    className="w-full rounded-xl bg-[#070B14] border border-white/10 pl-10 pr-4 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>
            )}

            {/* Hardware device selectors */}
            <div className="space-y-3 pt-2 border-t border-white/10">
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  Microphone
                </label>
                <select
                  value={selectedAudioIn}
                  onChange={(e) => setSelectedAudioIn(e.target.value)}
                  className="w-full rounded-xl bg-[#070B14] border border-white/10 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                >
                  {audioInputs.length === 0 ? (
                    <option value="">Default Microphone</option>
                  ) : (
                    audioInputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Microphone ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  Camera
                </label>
                <select
                  value={selectedVideoIn}
                  onChange={(e) => setSelectedVideoIn(e.target.value)}
                  className="w-full rounded-xl bg-[#070B14] border border-white/10 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                >
                  {videoInputs.length === 0 ? (
                    <option value="">Default Camera</option>
                  ) : (
                    videoInputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Camera ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-medium text-slate-400">Speaker Output</label>
                  <button
                    type="button"
                    onClick={handleTestSpeaker}
                    className="text-[11px] text-blue-400 hover:text-blue-300 flex items-center gap-1 cursor-pointer"
                  >
                    <Volume2 className="h-3 w-3" />
                    <span>{testingSpeaker ? 'Playing tone...' : 'Test Speaker'}</span>
                  </button>
                </div>
                <select
                  value={selectedAudioOut}
                  onChange={(e) => setSelectedAudioOut(e.target.value)}
                  className="w-full rounded-xl bg-[#070B14] border border-white/10 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                >
                  {audioOutputs.length === 0 ? (
                    <option value="">System Default Speaker</option>
                  ) : (
                    audioOutputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Speaker ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            {joinError && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-4 py-3 text-xs text-red-200">
                {joinError}
              </div>
            )}

            <div className="flex items-center gap-2 text-xs text-slate-400 pt-1">
              <Shield className="h-4 w-4 text-emerald-400 shrink-0" />
              <span>
                Capacity {meeting.participantCount} / {meeting.maxParticipants} ·{' '}
                {meeting.isLocked ? 'Locked by Host' : 'Open for verified entry'}
              </span>
            </div>

            <button
              type="submit"
              disabled={joining}
              className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-sm font-semibold text-white transition-colors cursor-pointer"
            >
              {joining
                ? 'Connecting...'
                : isHostOrCoHost
                  ? 'Start Meeting as Host'
                  : 'Join Meeting Now'}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
