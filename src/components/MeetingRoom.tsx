import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  Copy,
  Crown,
  Disc,
  Hand,
  Image as ImageIcon,
  LayoutGrid,
  Lock,
  Maximize,
  MessageSquare,
  Mic,
  MicOff,
  Minimize,
  MonitorUp,
  MoreVertical,
  PhoneOff,
  Radio,
  RefreshCw,
  Search,
  Send,
  Share2,
  Shield,
  Smile,
  Sparkles,
  SwitchCamera,
  Unlock,
  UserMinus,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  apiFetch,
  buildMeetingInvitationText,
  formatClockTime,
  formatElapsedTimer,
  formatMeetingId,
  shareMeetingWithDevice,
} from '../lib/api';
import {
  VIRTUAL_BACKGROUNDS,
  type ActiveSessionState,
  type ChatMessage,
  type ConnectionQuality,
  type Meeting,
  type MeetingPermissions,
  type ParticipantRole,
  type ParticipantState,
  type VirtualBackgroundOption,
  type WaitingParticipant,
} from '../types/zoomx';
import { Avatar } from './Avatar';
import { JitsiStage } from './JitsiStage';
import { LiveKitStage, type MediaStageHandle } from './LiveKitStage';

interface FloatingReaction {
  id: string;
  emoji: string;
  senderName: string;
  leftPercent: number;
}

interface ToastItem {
  id: string;
  text: string;
}

interface MeetingRoomProps {
  session: ActiveSessionState;
  onExit: () => void;
}

const REACTION_EMOJIS = ['👍', '👏', '❤️', '🎉', '😂', '😮'];
const CHAT_EMOJIS = ['😀', '👍', '👏', '❤️', '🎉', '🔥', '💡', '✅', '🙏', '👀'];

export function MeetingRoom({ session, onExit }: MeetingRoomProps) {
  const { user } = useAuth();
  const stageRef = useRef<MediaStageHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  const [meeting, setMeeting] = useState<Meeting>(session.meeting);
  const [admitted, setAdmitted] = useState<boolean>(session.admitted);
  const [myRole, setMyRole] = useState<ParticipantRole>(session.role);
  const [participants, setParticipants] = useState<ParticipantState[]>([]);
  const [waitingRoom, setWaitingRoom] = useState<WaitingParticipant[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  const [livekitConn, setLivekitConn] = useState<{
    configured: boolean;
    token: string | null;
    url: string | null;
    error?: string;
  } | null>(null);
  const [livekitRetryNonce, setLivekitRetryNonce] = useState(0);
  const [useJitsiFallback, setUseJitsiFallback] = useState(false);

  const [isMuted, setIsMuted] = useState(session.mediaConfig.audioMuted);
  const [isVideoOff, setIsVideoOff] = useState(session.mediaConfig.videoMuted);
  const [cameraFacing, setCameraFacing] = useState<'user' | 'environment'>(
    session.mediaConfig.facingMode ?? 'user'
  );
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [isTileView, setIsTileView] = useState(true);
  const [isHandRaised, setIsHandRaised] = useState(false);
  const [noiseSuppression, setNoiseSuppression] = useState(session.mediaConfig.noiseSuppression);
  const [virtualBg, setVirtualBg] = useState<VirtualBackgroundOption['id']>(
    session.mediaConfig.virtualBackground
  );

  // Speaker controls
  const [speakerVolume, setSpeakerVolume] = useState(100);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedAudioOut, setSelectedAudioOut] = useState(session.mediaConfig.audioOutputId);

  // Side drawer & popovers
  const [drawerTab, setDrawerTab] = useState<'participants' | 'chat' | null>(null);
  const [participantSearch, setParticipantSearch] = useState('');
  const [visibleParticipantLimit, setVisibleParticipantLimit] = useState(100);
  const [activePopover, setActivePopover] = useState<
    'speaker' | 'reactions' | 'security' | 'virtualBg' | 'leave' | null
  >(null);
  const [openParticipantMenuId, setOpenParticipantMenuId] = useState<string | null>(null);

  // Chat state
  const [chatRecipientId, setChatRecipientId] = useState<string>('everyone');
  const [chatText, setChatText] = useState('');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Meeting timer, recording timer, fullscreen, connection RTT
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [connectionQuality, setConnectionQuality] = useState<ConnectionQuality>('excellent');

  // Floating reactions, toasts, termination banner
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [endedNotice, setEndedNotice] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const isHostOrCoHost = myRole === 'host' || myRole === 'cohost';

  const pushToast = useCallback((text: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3500);
  }, []);

  const pushReaction = useCallback((emoji: string, senderName: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const leftPercent = 18 + Math.floor(Math.random() * 64);
    setReactions((prev) => [...prev.slice(-12), { id, emoji, senderName, leftPercent }]);
    window.setTimeout(() => {
      setReactions((prev) => prev.filter((r) => r.id !== id));
    }, 2600);
  }, []);

  const sendWs = useCallback((event: string, data: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ event, data }));
    }
  }, []);

  // Enumerate speaker devices for Speaker Control popover
  useEffect(() => {
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((devices) => {
        setAudioOutputs(devices.filter((d) => d.kind === 'audiooutput'));
      })
      .catch(() => {});
  }, []);

  // Meeting timer synchronized from meeting.startedAt
  useEffect(() => {
    if (!admitted) return;
    const startMs = meeting.startedAt ? new Date(meeting.startedAt).getTime() : Date.now();
    const update = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [admitted, meeting.startedAt]);

  // Recording timer
  useEffect(() => {
    if (!isRecording) {
      setRecordingSeconds(0);
      return;
    }
    const id = window.setInterval(() => {
      setRecordingSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  // Fullscreen listener
  useEffect(() => {
    const handler = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  // Fetch LiveKit SFU token once admitted (surfaces server/credential errors instead of spinning)
  useEffect(() => {
    if (!admitted || useJitsiFallback) return;
    let cancelled = false;
    setLivekitConn(null);

    apiFetch<{
      configured: boolean;
      token: string | null;
      url: string | null;
      error?: string;
    }>(`/api/meetings/${meeting.id}/livekit-token`, {
      method: 'POST',
      body: JSON.stringify({ ticket: session.ticket }),
    })
      .then((res) => {
        if (!cancelled) setLivekitConn(res);
      })
      .catch((err) => {
        if (!cancelled) {
          if (session.livekitConfigured === false) {
            setLivekitConn({ configured: false, token: null, url: null });
          } else {
            setLivekitConn({
              configured: true,
              token: null,
              url: null,
              error:
                err instanceof Error
                  ? err.message
                  : 'Failed to request LiveKit SFU access token from backend.',
            });
          }
        }
      });

    return () => {
      cancelled = true;
    };
  }, [admitted, meeting.id, session.ticket, session.livekitConfigured, livekitRetryNonce, useJitsiFallback]);

  // Keep active media stage speaker output synced with UI controls
  useEffect(() => {
    stageRef.current?.setSpeakerVolume(speakerVolume);
    stageRef.current?.setSpeakerMuted(speakerMuted);
  }, [speakerVolume, speakerMuted, livekitConn]);

  // Scroll chat to bottom on new message
  useEffect(() => {
    if (drawerTab === 'chat') {
      setUnreadChatCount(0);
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, drawerTab]);

  // WebSocket Connection & Reconnection
  useEffect(() => {
    let closedByUser = false;
    let pingInterval: number | null = null;

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws/meeting?ticket=${encodeURIComponent(
        session.ticket
      )}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        pingInterval = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'ping', data: { ts: Date.now() } }));
          }
        }, 5000);
      };

      ws.onerror = () => {
        if (!closedByUser) {
          pushToast('Signaling WebSocket encountered a network issue — retrying...');
        }
      };

      ws.onmessage = (evt) => {
        let msg: { event: string; data: unknown };
        try {
          msg = JSON.parse(evt.data as string);
        } catch {
          return;
        }

        switch (msg.event) {
          case 'pong': {
            const ts = Number((msg.data as { ts?: number })?.ts ?? 0);
            if (ts > 0) {
              const rtt = Math.max(1, Date.now() - ts);
              setRttMs(rtt);
              const q: ConnectionQuality =
                rtt < 120 ? 'excellent' : rtt < 280 ? 'good' : 'fair';
              setConnectionQuality(q);
            }
            break;
          }

          case 'waiting:queued': {
            const payload = msg.data as { meeting: Meeting };
            setMeeting(payload.meeting);
            setAdmitted(false);
            break;
          }

          case 'waiting:admitted':
          case 'room:snapshot': {
            const snap = msg.data as {
              meeting: Meeting;
              participants: ParticipantState[];
              waitingRoom: WaitingParticipant[];
              messages: ChatMessage[];
            };
            setAdmitted(true);
            setMeeting(snap.meeting);
            setParticipants(snap.participants);
            setWaitingRoom(snap.waitingRoom);
            setMessages(snap.messages);
            const me = snap.participants.find(
              (p) => p.participantId === session.participantId
            );
            if (me) {
              setMyRole(me.role);
            }
            break;
          }

          case 'waiting:denied': {
            const by = (msg.data as { by?: string })?.by ?? 'Host';
            closedByUser = true;
            setEndedNotice(`Your request to join was declined by ${by}.`);
            break;
          }

          case 'waiting:updated': {
            setWaitingRoom(msg.data as WaitingParticipant[]);
            break;
          }

          case 'meeting:updated': {
            const updatedMeeting = msg.data as Meeting;
            setMeeting(updatedMeeting);
            if (session.role !== 'host') {
              const isCoHost =
                updatedMeeting.coHostIds.includes(session.participantId) ||
                Boolean(user?.id && updatedMeeting.coHostIds.includes(user.id));
              if (isCoHost) {
                setMyRole('cohost');
              } else if (
                updatedMeeting.hostId !== session.participantId &&
                updatedMeeting.hostId !== user?.id
              ) {
                setMyRole('participant');
              }
            }
            break;
          }

          case 'participant:joined': {
            const p = msg.data as ParticipantState;
            setParticipants((prev) => {
              if (prev.some((x) => x.participantId === p.participantId)) {
                return prev.map((x) => (x.participantId === p.participantId ? p : x));
              }
              return [...prev, p];
            });
            pushToast(`${p.name} joined the meeting`);
            break;
          }

          case 'participant:updated': {
            const p = msg.data as ParticipantState;
            setParticipants((prev) => {
              const exists = prev.some((x) => x.participantId === p.participantId);
              if (!exists) return [...prev, p];
              return prev.map((x) => (x.participantId === p.participantId ? p : x));
            });
            if (p.participantId === session.participantId) {
              setMyRole(p.role);
            }
            break;
          }

          case 'participant:left': {
            const info = msg.data as { participantId: string; name: string; reason?: string };
            setParticipants((prev) =>
              prev.filter((x) => x.participantId !== info.participantId)
            );
            pushToast(
              info.reason === 'removed'
                ? `${info.name} was removed from the meeting`
                : `${info.name} left the meeting`
            );
            break;
          }

          case 'participant:force_muted': {
            const by = (msg.data as { by?: string })?.by ?? 'Host';
            stageRef.current?.muteAudio();
            setIsMuted(true);
            pushToast(`You were muted by ${by}`);
            break;
          }

          case 'permissions:enforced': {
            const info = msg.data as { by?: string; restricted?: string[] };
            const restricted = info.restricted ?? [];
            if (restricted.includes('audio')) {
              stageRef.current?.muteAudio();
              setIsMuted(true);
            }
            if (restricted.includes('video')) {
              stageRef.current?.stopVideo();
              setIsVideoOff(true);
            }
            if (restricted.includes('screen')) {
              stageRef.current?.stopScreenShare();
              setIsScreenSharing(false);
            }
            if (restricted.length > 0) {
              pushToast(
                `${info.by ?? 'Host'} restricted participant ${restricted.join(', ')}.`
              );
            }
            break;
          }

          case 'participant:kicked': {
            const by = (msg.data as { by?: string })?.by ?? 'Host';
            closedByUser = true;
            stageRef.current?.hangup();
            setEndedNotice(`You were removed from the meeting by ${by}.`);
            break;
          }

          case 'meeting:ended': {
            const by = (msg.data as { by?: string })?.by ?? 'Host';
            closedByUser = true;
            stageRef.current?.hangup();
            setEndedNotice(`Meeting ended for everyone by ${by}.`);
            break;
          }

          case 'chat:message': {
            const chatMsg = msg.data as ChatMessage;
            setMessages((prev) => {
              if (prev.some((m) => m.id === chatMsg.id)) return prev;
              return [...prev, chatMsg];
            });
            setDrawerTab((currentTab) => {
              if (currentTab !== 'chat') {
                setUnreadChatCount((c) => c + 1);
              }
              return currentTab;
            });
            break;
          }

          case 'chat:blocked': {
            const reason = (msg.data as { reason?: string })?.reason ?? 'Chat disabled.';
            pushToast(reason);
            break;
          }

          case 'reaction:received': {
            const r = msg.data as { emoji: string; senderName: string };
            pushReaction(r.emoji, r.senderName);
            break;
          }
        }
      };

      ws.onclose = (evt) => {
        if (pingInterval) {
          window.clearInterval(pingInterval);
          pingInterval = null;
        }
        if (evt.code === 4001 || evt.code === 4003 || evt.code === 4004) {
          closedByUser = true;
          if (!endedNotice) {
            setEndedNotice(evt.reason || 'Disconnected from the meeting session.');
          }
          return;
        }
        if (!closedByUser) {
          reconnectTimerRef.current = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();

    return () => {
      closedByUser = true;
      if (pingInterval) window.clearInterval(pingInterval);
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close(1000, 'Left meeting');
    };
  }, [session.participantId, session.role, session.ticket, user?.id, pushReaction, pushToast]);

  // Sync media changes to WebSocket
  useEffect(() => {
    if (!admitted) return;
    sendWs('participant:media', {
      isMuted,
      isVideoOff,
      isScreenSharing,
      isHandRaised,
      connectionQuality,
    });
  }, [admitted, isMuted, isVideoOff, isScreenSharing, isHandRaised, connectionQuality, sendWs]);

  const runHostAction = async (
    action: string,
    extra: Record<string, unknown> = {}
  ) => {
    try {
      const res = await apiFetch<{ meeting: Meeting }>(
        `/api/meetings/${meeting.id}/host-action`,
        {
          method: 'POST',
          body: JSON.stringify({ action, ...extra }),
        }
      );
      setMeeting(res.meeting);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Host action failed.');
    }
  };

  const handleToggleMic = () => {
    if (isMuted && !meeting.permissions.allowUnmute && !isHostOrCoHost) {
      pushToast('Host has disabled self-unmuting.');
      return;
    }
    stageRef.current?.toggleAudio();
  };

  const handleToggleCamera = () => {
    if (isVideoOff && !meeting.permissions.allowVideo && !isHostOrCoHost) {
      pushToast('Host has disabled participant cameras.');
      return;
    }
    stageRef.current?.toggleVideo();
  };

  const handleSwitchCamera = async () => {
    if (!stageRef.current) return;
    try {
      const nextFacing = await stageRef.current.switchCameraFacing();
      setCameraFacing(nextFacing);
      pushToast(`Switched to ${nextFacing === 'user' ? 'front' : 'rear'} camera`);
    } catch {
      pushToast('Could not switch camera on this device.');
    }
  };

  const handleToggleScreenShare = () => {
    if (!isScreenSharing && !meeting.permissions.allowScreenShare && !isHostOrCoHost) {
      pushToast('Host has restricted screen sharing.');
      return;
    }
    stageRef.current?.toggleShareScreen();
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore fullscreen errors
    }
  };

  const handleToggleRecording = async () => {
    if (isRecording) {
      mediaRecorderRef.current?.stop();
      recordStreamRef.current?.getTracks().forEach((t) => t.stop());
      setIsRecording(false);
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      recordStreamRef.current = displayStream;
      recordedChunksRef.current = [];

      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      const recorder = new MediaRecorder(displayStream, { mimeType });
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordedChunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `zoomx-${meeting.id}-${Date.now()}.webm`;
        a.click();
        URL.revokeObjectURL(url);
        setIsRecording(false);
        pushToast('Recording saved to your downloads.');
      };

      displayStream.getVideoTracks()[0].addEventListener('ended', () => {
        if (recorder.state !== 'inactive') recorder.stop();
      });

      recorder.start(1000);
      setIsRecording(true);
      if (isHostOrCoHost) {
        runHostAction('markRecorded');
      }
      pushToast('Local meeting recording started.');
    } catch {
      pushToast('Screen recording permission was cancelled.');
    }
  };

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatText.trim();
    if (!trimmed) return;
    sendWs('chat:send', {
      text: trimmed,
      recipientId: chatRecipientId,
    });
    setChatText('');
    setShowEmojiPicker(false);
  };

  const handleCopyInvite = async () => {
    await navigator.clipboard.writeText(
      buildMeetingInvitationText({
        id: meeting.id,
        title: meeting.title,
      })
    );
    setCopiedInvite(true);
    pushToast('Meeting invitation copied to clipboard');
    setTimeout(() => setCopiedInvite(false), 2000);
  };

  const handleShareMeeting = async () => {
    const result = await shareMeetingWithDevice({
      id: meeting.id,
      title: meeting.title,
    });
    if (result === 'copied') {
      pushToast('Meeting link and invitation copied to clipboard');
    }
  };

  const handleLeaveRoom = () => {
    if (isRecording) {
      mediaRecorderRef.current?.stop();
      recordStreamRef.current?.getTracks().forEach((t) => t.stop());
    }
    stageRef.current?.hangup();
    wsRef.current?.close(1000, 'Left meeting');
    onExit();
  };

  const filteredParticipants = useMemo(() => {
    const q = participantSearch.trim().toLowerCase();
    const list = q
      ? participants.filter((p) => p.name.toLowerCase().includes(q))
      : participants;
    return list;
  }, [participants, participantSearch]);

  const displayedParticipants = filteredParticipants.slice(0, visibleParticipantLimit);

  // Ended / Kicked screen
  if (endedNotice) {
    return (
      <div className="min-h-screen bg-[#070B14] text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-2xl bg-[#0E1525] border border-white/10 p-8 text-center space-y-5">
          <div className="h-12 w-12 rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center mx-auto text-red-300">
            <PhoneOff className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-semibold text-white">Meeting Disconnected</h1>
          <p className="text-sm text-slate-300">{endedNotice}</p>
          <button
            type="button"
            onClick={onExit}
            className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-sm font-medium text-white cursor-pointer"
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  // Waiting Room screen
  if (!admitted) {
    return (
      <div className="min-h-screen bg-[#070B14] text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-2xl bg-[#0E1525] border border-white/10 p-8 text-center space-y-6">
          <div className="h-14 w-14 rounded-2xl bg-blue-600/15 border border-blue-500/30 flex items-center justify-center mx-auto text-blue-400">
            <Shield className="h-7 w-7" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-semibold text-white">Waiting for the host to let you in</h1>
            <p className="text-sm text-slate-400">
              {meeting.title} · Host: {meeting.hostName}
            </p>
            <p className="text-xs text-slate-500 font-mono">
              Meeting ID: {formatMeetingId(meeting.id)}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 text-xs text-slate-300">
            <div className="h-2 w-2 rounded-full bg-blue-500 animate-ping" />
            <span>Waiting Room Active</span>
          </div>
          <button
            type="button"
            onClick={handleLeaveRoom}
            className="w-full py-2.5 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-sm font-medium text-slate-200 cursor-pointer"
          >
            Leave Waiting Room
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#070B14] text-slate-100 flex flex-col select-none">
      {/* Top Meeting HUD Bar */}
      <header className="h-14 px-3 sm:px-5 border-b border-white/10 bg-[#0B1120] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {meeting.isLocked ? (
              <Lock className="h-4 w-4 text-amber-400 shrink-0" />
            ) : (
              <Shield className="h-4 w-4 text-emerald-400 shrink-0" />
            )}
            <span className="text-sm font-semibold text-white truncate max-w-[160px] sm:max-w-xs">
              {meeting.title}
            </span>
          </div>

          <button
            type="button"
            onClick={handleCopyInvite}
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-mono text-slate-300 cursor-pointer whitespace-nowrap"
            title="Copy Meeting Invitation"
          >
            {copiedInvite ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{formatMeetingId(meeting.id)}</span>
          </button>

          <button
            type="button"
            onClick={handleShareMeeting}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
            title="Share Meeting Link"
          >
            <Share2 className="h-3.5 w-3.5 text-blue-400" />
            <span className="hidden md:inline">Share</span>
          </button>

          <span
            className={`hidden xl:inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-mono whitespace-nowrap ${
              useJitsiFallback || !livekitConn?.configured
                ? 'bg-blue-500/10 border-blue-500/30 text-blue-200'
                : livekitConn?.error
                  ? 'bg-red-500/10 border-red-500/30 text-red-200'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
            }`}
            title={
              useJitsiFallback || !livekitConn?.configured
                ? 'WebRTC / Jitsi media stage active'
                : livekitConn?.error || 'LiveKit SFU active for up to 1,000 participants'
            }
          >
            {useJitsiFallback || !livekitConn?.configured
              ? 'WebRTC / Jitsi'
              : livekitConn?.error
                ? 'LiveKit Error'
                : 'LiveKit SFU · 1,000'}
          </span>
        </div>

        {/* Timer + Recording + Quality + View Toggle */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {isRecording && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-500/15 border border-red-500/30 text-xs font-mono text-red-200">
              <Radio className="h-3.5 w-3.5 text-red-400 animate-pulse" />
              <span>REC {formatElapsedTimer(recordingSeconds)}</span>
            </div>
          )}

          <div
            className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#162036] border border-white/10 text-xs font-mono text-slate-300"
            title="Live WebSocket connection quality"
          >
            <Wifi
              className={`h-3.5 w-3.5 ${
                connectionQuality === 'excellent'
                  ? 'text-emerald-400'
                  : connectionQuality === 'good'
                    ? 'text-amber-400'
                    : 'text-red-400'
              }`}
            />
            <span>{rttMs !== null ? `${rttMs}ms` : 'Connected'}</span>
          </div>

          <div className="px-2.5 py-1 rounded-lg bg-[#162036] border border-white/10 text-xs font-mono text-slate-200">
            {formatElapsedTimer(elapsedSeconds)}
          </div>

          <button
            type="button"
            onClick={() => {
              const next = !isTileView;
              setIsTileView(next);
              stageRef.current?.setTileView(next);
            }}
            className="px-2.5 py-1.5 rounded-lg bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <LayoutGrid className="h-3.5 w-3.5 text-blue-400" />
            <span className="hidden sm:inline">{isTileView ? 'Gallery' : 'Speaker'}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            className="p-1.5 rounded-lg bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-slate-300 hover:text-white cursor-pointer"
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          >
            {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Main Stage + Collapsible Side Drawer */}
      <div className="flex-1 flex min-h-0 relative p-2 sm:p-3 gap-3">
        <div className="flex-1 relative min-w-0 min-h-0">
          {useJitsiFallback || (livekitConn && !livekitConn.configured) ? (
            <JitsiStage
              ref={stageRef}
              roomName={meeting.jitsiRoomName}
              displayName={session.displayName}
              mediaConfig={session.mediaConfig}
              isMuted={isMuted}
              isVideoOff={isVideoOff}
              onAudioMuteChanged={setIsMuted}
              onVideoMuteChanged={setIsVideoOff}
              onScreenShareChanged={setIsScreenSharing}
              onTileViewChanged={setIsTileView}
              onConferenceLeft={handleLeaveRoom}
            />
          ) : livekitConn === null ? (
            <div className="w-full h-full rounded-2xl bg-[#0B1120] border border-white/10 flex flex-col items-center justify-center gap-3">
              <div className="h-9 w-9 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
              <p className="text-sm text-slate-300">Requesting LiveKit SFU room token...</p>
            </div>
          ) : livekitConn.error || !livekitConn.token || !livekitConn.url ? (
            <div className="w-full h-full rounded-2xl bg-[#070B14] border border-red-500/30 flex items-center justify-center p-6">
              <div className="max-w-md w-full rounded-2xl bg-[#0E1525] border border-white/10 p-6 text-center space-y-4 shadow-2xl">
                <div className="h-12 w-12 rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center mx-auto text-red-400">
                  <AlertTriangle className="h-6 w-6" />
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-base font-semibold text-white">LiveKit SFU Unavailable</h3>
                  <p className="text-xs text-slate-300 leading-relaxed break-words">
                    {livekitConn.error ||
                      'LiveKit access token could not be issued by the backend.'}
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setLivekitConn(null);
                      setLivekitRetryNonce((n) => n + 1);
                    }}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Retry Connection</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setUseJitsiFallback(true)}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-medium text-slate-200 cursor-pointer transition-colors"
                  >
                    Use WebRTC Fallback
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <LiveKitStage
              ref={stageRef}
              livekitUrl={livekitConn.url}
              livekitToken={livekitConn.token}
              displayName={session.displayName}
              mediaConfig={session.mediaConfig}
              isTileView={isTileView}
              roomParticipants={participants}
              onAudioMuteChanged={setIsMuted}
              onVideoMuteChanged={setIsVideoOff}
              onScreenShareChanged={setIsScreenSharing}
              onTileViewChanged={setIsTileView}
              onErrorNotice={pushToast}
              onRetryConnection={() => {
                setLivekitConn(null);
                setLivekitRetryNonce((n) => n + 1);
              }}
              onFallbackToJitsi={() => setUseJitsiFallback(true)}
            />
          )}

          {/* Join/Leave/Mute Toasts */}
          <div className="pointer-events-none absolute top-4 right-4 z-20 flex flex-col gap-2 items-end">
            {toasts.map((t) => (
              <div
                key={t.id}
                className="px-3.5 py-2 rounded-xl bg-[#0E1525]/95 border border-white/15 text-xs text-slate-100 shadow-lg backdrop-blur-md"
              >
                {t.text}
              </div>
            ))}
          </div>

          {/* Floating Reactions Overlay */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden z-20">
            {reactions.map((r) => (
              <div
                key={r.id}
                style={{ left: `${r.leftPercent}%` }}
                className="absolute bottom-8 flex flex-col items-center animate-float-reaction"
              >
                <span className="text-3xl">{r.emoji}</span>
                <span className="mt-1 px-2 py-0.5 rounded bg-black/60 text-[10px] text-white whitespace-nowrap">
                  {r.senderName}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Right Side Drawer (Participants / Chat) */}
        {drawerTab !== null && (
          <aside className="fixed inset-0 z-40 sm:static sm:z-auto w-full sm:w-[360px] shrink-0 bg-[#0E1525] border border-white/10 sm:rounded-2xl flex flex-col overflow-hidden">
            {/* Drawer Header Tabs */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-[#070B14] border border-white/10">
                <button
                  type="button"
                  onClick={() => setDrawerTab('participants')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                    drawerTab === 'participants'
                      ? 'bg-[#162036] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Participants ({participants.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDrawerTab('chat');
                    setUnreadChatCount(0);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                    drawerTab === 'chat'
                      ? 'bg-[#162036] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Chat
                </button>
              </div>
              <button
                type="button"
                onClick={() => setDrawerTab(null)}
                className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5 cursor-pointer"
                aria-label="Close panel"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {drawerTab === 'participants' ? (
              <div className="flex-1 flex flex-col min-h-0">
                {/* Search up to 1,000 participants */}
                <div className="p-3 border-b border-white/10">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={participantSearch}
                      onChange={(e) => setParticipantSearch(e.target.value)}
                      placeholder={`Search ${participants.length} / ${meeting.maxParticipants} participants...`}
                      className="w-full rounded-xl bg-[#070B14] border border-white/10 pl-9 pr-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-3 space-y-4">
                  {/* Waiting Room Queue (Host / Co-host only) */}
                  {isHostOrCoHost && waitingRoom.length > 0 && (
                    <div className="rounded-xl bg-[#070B14] border border-amber-500/30 p-3 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-amber-200">
                          Waiting Room ({waitingRoom.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => runHostAction('admitAllWaiting')}
                          className="text-[11px] font-medium text-blue-400 hover:text-blue-300 cursor-pointer"
                        >
                          Admit All
                        </button>
                      </div>
                      <div className="space-y-2">
                        {waitingRoom.map((w) => (
                          <div
                            key={w.participantId}
                            className="flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Avatar name={w.name} avatarUrl={w.avatarUrl} size="xs" />
                              <span className="text-slate-200 truncate">{w.name}</span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  runHostAction('admitWaiting', { targetId: w.participantId })
                                }
                                className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium cursor-pointer"
                              >
                                Admit
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  runHostAction('denyWaiting', { targetId: w.participantId })
                                }
                                className="px-2 py-1 rounded bg-[#162036] hover:bg-red-500/20 text-slate-300 hover:text-red-300 text-[11px] cursor-pointer"
                              >
                                Deny
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Active Participants List */}
                  <div className="space-y-1">
                    {displayedParticipants.map((p) => {
                      const isSelf = p.participantId === session.participantId;
                      const canModerateTarget =
                        isHostOrCoHost &&
                        !isSelf &&
                        p.role !== 'host' &&
                        (myRole === 'host' || p.role === 'participant');

                      return (
                        <div
                          key={p.participantId}
                          className="relative flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl hover:bg-white/5 transition-colors"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Avatar name={p.name} avatarUrl={p.avatarUrl} size="sm" />
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-white truncate flex items-center gap-1.5">
                                <span>{p.name}</span>
                                {isSelf && <span className="text-slate-400">(You)</span>}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {p.role === 'host'
                                  ? 'Host'
                                  : p.role === 'cohost'
                                    ? 'Co-host'
                                    : 'Participant'}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {p.isHandRaised && (
                              <Hand className="h-3.5 w-3.5 text-amber-400" aria-label="Hand raised" />
                            )}
                            {p.isMuted ? (
                              <MicOff className="h-3.5 w-3.5 text-red-400" />
                            ) : (
                              <Mic className="h-3.5 w-3.5 text-emerald-400" />
                            )}
                            {p.isVideoOff ? (
                              <VideoOff className="h-3.5 w-3.5 text-slate-500" />
                            ) : (
                              <Video className="h-3.5 w-3.5 text-slate-300" />
                            )}

                            {!isSelf && (
                              <button
                                type="button"
                                onClick={() => {
                                  setChatRecipientId(p.participantId);
                                  setDrawerTab('chat');
                                  setUnreadChatCount(0);
                                }}
                                className="p-1 rounded hover:bg-white/10 text-slate-400 hover:text-blue-300 cursor-pointer"
                                title={`Send private message to ${p.name}`}
                                aria-label={`Message ${p.name} privately`}
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                              </button>
                            )}

                            {canModerateTarget && (
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenParticipantMenuId((id) =>
                                    id === p.participantId ? null : p.participantId
                                  )
                                }
                                className="p-1 rounded hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer"
                                aria-label="Moderate participant"
                              >
                                <MoreVertical className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>

                          {/* Host / Co-host Participant Moderation Menu */}
                          {openParticipantMenuId === p.participantId && canModerateTarget && (
                            <div className="absolute right-2 top-11 z-30 w-48 rounded-xl bg-[#162036] border border-white/15 shadow-xl p-1.5 space-y-0.5 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  runHostAction('muteParticipant', { targetId: p.participantId });
                                  setOpenParticipantMenuId(null);
                                }}
                                className="w-full px-3 py-2 rounded-lg hover:bg-white/10 text-left text-slate-200 flex items-center gap-2 cursor-pointer"
                              >
                                <MicOff className="h-3.5 w-3.5" />
                                <span>Mute Audio</span>
                              </button>

                              {myRole === 'host' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    runHostAction(
                                      p.role === 'cohost' ? 'revokeCoHost' : 'appointCoHost',
                                      { targetId: p.participantId }
                                    );
                                    setOpenParticipantMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 rounded-lg hover:bg-white/10 text-left text-slate-200 flex items-center gap-2 cursor-pointer"
                                >
                                  <Crown className="h-3.5 w-3.5 text-amber-400" />
                                  <span>
                                    {p.role === 'cohost' ? 'Remove Co-host' : 'Make Co-host'}
                                  </span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  runHostAction('removeParticipant', { targetId: p.participantId });
                                  setOpenParticipantMenuId(null);
                                }}
                                className="w-full px-3 py-2 rounded-lg hover:bg-red-500/20 text-left text-red-300 flex items-center gap-2 cursor-pointer"
                              >
                                <UserMinus className="h-3.5 w-3.5" />
                                <span>Remove</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {filteredParticipants.length > visibleParticipantLimit && (
                      <button
                        type="button"
                        onClick={() => setVisibleParticipantLimit((n) => n + 100)}
                        className="w-full py-2 text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
                      >
                        Show more ({filteredParticipants.length - visibleParticipantLimit} remaining)
                      </button>
                    )}
                  </div>
                </div>

                {/* Participants Footer Actions */}
                <div className="p-3 border-t border-white/10 space-y-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setIsHandRaised((h) => !h);
                        stageRef.current?.toggleRaiseHand();
                      }}
                      className={`flex-1 py-2 rounded-xl text-xs font-medium flex items-center justify-center gap-1.5 border cursor-pointer ${
                        isHandRaised
                          ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                          : 'bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48]'
                      }`}
                    >
                      <Hand className="h-3.5 w-3.5" />
                      <span>{isHandRaised ? 'Lower Hand' : 'Raise Hand'}</span>
                    </button>

                    {isHostOrCoHost && (
                      <button
                        type="button"
                        onClick={() => runHostAction('muteAll')}
                        className="flex-1 py-2 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-medium text-slate-200 cursor-pointer"
                      >
                        Mute All
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      className="flex-1 py-2 rounded-xl bg-[#070B14] hover:bg-[#162036] border border-white/10 text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {copiedInvite ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>Copy Invitation</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleShareMeeting}
                      className="flex-1 py-2 rounded-xl bg-[#070B14] hover:bg-[#162036] border border-white/10 text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Share2 className="h-3.5 w-3.5 text-blue-400" />
                      <span>Share Link</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              /* LIVE CHAT TAB */
              <div className="flex-1 flex flex-col min-h-0">
                <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
                  {messages.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center text-xs text-slate-500 px-4">
                      <MessageSquare className="h-8 w-8 mb-2 opacity-40" />
                      <span>Messages sent here are visible in real time to participants.</span>
                    </div>
                  ) : (
                    messages.map((m) => {
                      const isPrivate = m.recipientId !== 'everyone';
                      const isMine = m.senderId === session.participantId;
                      return (
                        <div key={m.id} className="flex items-start gap-2.5">
                          <Avatar
                            name={m.senderName}
                            avatarUrl={m.senderAvatar}
                            size="xs"
                            className="mt-0.5"
                          />
                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-semibold text-slate-200 truncate">
                                  {isMine ? 'You' : m.senderName}
                                </span>
                                {isPrivate && (
                                  <span className="text-amber-300 truncate">
                                    → {m.recipientId === session.participantId ? 'You' : m.recipientName}{' '}
                                    (Direct)
                                  </span>
                                )}
                              </div>
                              <span className="text-slate-500 font-mono shrink-0">
                                {formatClockTime(m.timestamp)}
                              </span>
                            </div>
                            <div
                              className={`rounded-xl px-3 py-2 text-xs leading-relaxed break-words ${
                                isPrivate
                                  ? 'bg-amber-500/10 border border-amber-500/25 text-amber-100'
                                  : isMine
                                    ? 'bg-blue-600/25 border border-blue-500/30 text-white'
                                    : 'bg-[#162036] border border-white/10 text-slate-200'
                              }`}
                            >
                              {m.text}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={chatEndRef} />
                </div>

                {/* Chat Composer */}
                <form onSubmit={handleSendChat} className="p-3 border-t border-white/10 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400">To:</span>
                    <select
                      value={chatRecipientId}
                      onChange={(e) => setChatRecipientId(e.target.value)}
                      className="flex-1 rounded-lg bg-[#070B14] border border-white/10 px-2.5 py-1 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                    >
                      <option value="everyone">Everyone in Meeting</option>
                      {participants
                        .filter((p) => p.participantId !== session.participantId)
                        .map((p) => (
                          <option key={p.participantId} value={p.participantId}>
                            {p.name} (Private)
                          </option>
                        ))}
                    </select>
                  </div>

                  {showEmojiPicker && (
                    <div className="flex flex-wrap gap-1.5 p-2 rounded-xl bg-[#070B14] border border-white/10">
                      {CHAT_EMOJIS.map((em) => (
                        <button
                          key={em}
                          type="button"
                          onClick={() => setChatText((t) => `${t}${em}`)}
                          className="h-7 w-7 rounded-lg hover:bg-white/10 text-base flex items-center justify-center cursor-pointer"
                        >
                          {em}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowEmojiPicker((s) => !s)}
                      className="h-9 w-9 rounded-xl bg-[#070B14] hover:bg-[#162036] border border-white/10 flex items-center justify-center text-slate-300 cursor-pointer shrink-0"
                      aria-label="Toggle emoji picker"
                    >
                      <Smile className="h-4 w-4" />
                    </button>
                    <input
                      type="text"
                      maxLength={1000}
                      disabled={!meeting.permissions.allowChat && !isHostOrCoHost}
                      value={chatText}
                      onChange={(e) => setChatText(e.target.value)}
                      placeholder={
                        !meeting.permissions.allowChat && !isHostOrCoHost
                          ? 'Chat disabled by host'
                          : 'Type a message...'
                      }
                      className="flex-1 rounded-xl bg-[#070B14] border border-white/10 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={!chatText.trim() || (!meeting.permissions.allowChat && !isHostOrCoHost)}
                      className="h-9 w-9 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 flex items-center justify-center text-white cursor-pointer shrink-0"
                      aria-label="Send message"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  </div>
                </form>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Bottom Meeting Control Dock */}
      <footer className="relative z-30 border-t border-white/10 bg-[#0B1120] px-2 sm:px-6 py-2.5 shrink-0">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-2 overflow-x-auto">
          {/* Left Audio / Video / Speaker Group */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={handleToggleMic}
              className={`h-11 px-3 sm:px-3.5 rounded-xl flex items-center gap-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                isMuted
                  ? 'bg-red-600/20 border border-red-500/40 text-red-200 hover:bg-red-600/30'
                  : 'bg-[#162036] border border-white/10 text-slate-100 hover:bg-[#1E2B48]'
              }`}
            >
              {isMuted ? <MicOff className="h-4 w-4 text-red-400" /> : <Mic className="h-4 w-4" />}
              <span className="hidden md:inline">{isMuted ? 'Unmute' : 'Mute'}</span>
            </button>

            <button
              type="button"
              onClick={handleToggleCamera}
              className={`h-11 px-3 sm:px-3.5 rounded-xl flex items-center gap-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                isVideoOff
                  ? 'bg-red-600/20 border border-red-500/40 text-red-200 hover:bg-red-600/30'
                  : 'bg-[#162036] border border-white/10 text-slate-100 hover:bg-[#1E2B48]'
              }`}
            >
              {isVideoOff ? (
                <VideoOff className="h-4 w-4 text-red-400" />
              ) : (
                <Video className="h-4 w-4" />
              )}
              <span className="hidden md:inline">{isVideoOff ? 'Start Video' : 'Stop Video'}</span>
            </button>

            <button
              type="button"
              onClick={handleSwitchCamera}
              className="h-11 px-2.5 sm:px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48] transition-colors cursor-pointer whitespace-nowrap"
              title={`Switch front/rear camera (currently ${
                cameraFacing === 'user' ? 'Front' : 'Rear'
              })`}
            >
              <SwitchCamera className="h-4 w-4" />
              <span className="hidden xl:inline">
                {cameraFacing === 'user' ? 'Front' : 'Rear'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActivePopover((p) => (p === 'speaker' ? null : 'speaker'))}
              className={`h-11 px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                activePopover === 'speaker'
                  ? 'bg-blue-600/25 border-blue-500/40 text-white'
                  : 'bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48]'
              }`}
              title="Speaker controls"
            >
              {speakerMuted ? <VolumeX className="h-4 w-4 text-red-400" /> : <Volume2 className="h-4 w-4" />}
              <span className="hidden xl:inline">Speaker</span>
            </button>
          </div>

          {/* Center Collaboration & Advanced Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={handleToggleScreenShare}
              className={`h-11 px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                isScreenSharing
                  ? 'bg-emerald-600/25 border-emerald-500/40 text-emerald-200'
                  : 'bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48]'
              }`}
            >
              <MonitorUp className="h-4 w-4" />
              <span className="hidden lg:inline">
                {isScreenSharing ? 'Stop Share' : 'Share Screen'}
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                setDrawerTab((t) => (t === 'participants' ? null : 'participants'))
              }
              className={`h-11 px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                drawerTab === 'participants'
                  ? 'bg-blue-600/25 border-blue-500/40 text-white'
                  : 'bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48]'
              }`}
            >
              <Users className="h-4 w-4" />
              <span className="font-mono">{participants.length}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setDrawerTab((t) => (t === 'chat' ? null : 'chat'));
                setUnreadChatCount(0);
              }}
              className={`relative h-11 px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                drawerTab === 'chat'
                  ? 'bg-blue-600/25 border-blue-500/40 text-white'
                  : 'bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48]'
              }`}
            >
              <MessageSquare className="h-4 w-4" />
              <span className="hidden lg:inline">Chat</span>
              {unreadChatCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-blue-600 text-[10px] font-mono text-white">
                  {unreadChatCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActivePopover((p) => (p === 'reactions' ? null : 'reactions'))}
              className={`h-11 px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                activePopover === 'reactions' || isHandRaised
                  ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                  : 'bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48]'
              }`}
            >
              <Smile className="h-4 w-4" />
              <span className="hidden xl:inline">Reactions</span>
            </button>

            <button
              type="button"
              onClick={() => setActivePopover((p) => (p === 'virtualBg' ? null : 'virtualBg'))}
              className={`h-11 px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                activePopover === 'virtualBg'
                  ? 'bg-blue-600/25 border-blue-500/40 text-white'
                  : 'bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48]'
              }`}
              title="Virtual Backgrounds"
            >
              <ImageIcon className="h-4 w-4" />
              <span className="hidden xl:inline">Backgrounds</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const next = !noiseSuppression;
                setNoiseSuppression(next);
                stageRef.current?.setNoiseSuppression(next);
                pushToast(`Noise suppression ${next ? 'enabled' : 'disabled'}`);
              }}
              className={`h-11 px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                noiseSuppression
                  ? 'bg-blue-600/20 border-blue-500/35 text-blue-200'
                  : 'bg-[#162036] border-white/10 text-slate-300 hover:bg-[#1E2B48]'
              }`}
              title="Toggle Noise Suppression"
            >
              <Sparkles className="h-4 w-4" />
              <span className="hidden xl:inline">Noise Filter</span>
            </button>

            <button
              type="button"
              onClick={handleToggleRecording}
              className={`h-11 px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                isRecording
                  ? 'bg-red-600/25 border-red-500/45 text-red-200'
                  : 'bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48]'
              }`}
              title="Record Meeting to WebM"
            >
              <Disc className="h-4 w-4" />
              <span className="hidden lg:inline">{isRecording ? 'Stop Rec' : 'Record'}</span>
            </button>

            {isHostOrCoHost && (
              <button
                type="button"
                onClick={() => setActivePopover((p) => (p === 'security' ? null : 'security'))}
                className={`h-11 px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                  activePopover === 'security'
                    ? 'bg-blue-600/25 border-blue-500/40 text-white'
                    : 'bg-[#162036] border-white/10 text-slate-200 hover:bg-[#1E2B48]'
                }`}
              >
                <Shield className="h-4 w-4 text-blue-400" />
                <span className="hidden lg:inline">Security</span>
              </button>
            )}
          </div>

          {/* Right End / Leave Control */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => {
                if (myRole === 'host') {
                  setActivePopover((p) => (p === 'leave' ? null : 'leave'));
                } else {
                  handleLeaveRoom();
                }
              }}
              className="h-11 px-4 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-semibold text-white flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              <PhoneOff className="h-4 w-4" />
              <span>{myRole === 'host' ? 'End' : 'Leave'}</span>
            </button>
          </div>
        </div>

        {/* Popovers Anchored Above Dock */}
        {activePopover === 'speaker' && (
          <div className="absolute bottom-16 left-4 z-50 w-72 rounded-2xl bg-[#0E1525] border border-white/15 shadow-2xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">Speaker Controls</span>
              <button
                type="button"
                onClick={() => setSpeakerMuted((m) => !m)}
                className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
              >
                {speakerMuted ? 'Unmute Speaker' : 'Mute Speaker'}
              </button>
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between text-[11px] text-slate-400 font-mono">
                <span>Output Level</span>
                <span>{speakerMuted ? '0%' : `${speakerVolume}%`}</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={speakerMuted ? 0 : speakerVolume}
                onChange={(e) => {
                  const vol = Number(e.target.value);
                  setSpeakerMuted(vol === 0);
                  setSpeakerVolume(vol);
                }}
                className="w-full accent-blue-500 cursor-pointer"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Audio Output Device</label>
              <select
                value={selectedAudioOut}
                onChange={(e) => {
                  setSelectedAudioOut(e.target.value);
                  stageRef.current?.setAudioOutputDevice(e.target.value);
                }}
                className="w-full rounded-xl bg-[#070B14] border border-white/10 px-3 py-2 text-xs text-slate-200"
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
        )}

        {activePopover === 'reactions' && (
          <div className="absolute bottom-16 left-1/2 -translate-x-1/2 z-50 rounded-2xl bg-[#0E1525] border border-white/15 shadow-2xl p-3 space-y-2.5">
            <div className="flex items-center gap-1.5">
              {REACTION_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => {
                    sendWs('reaction:send', { emoji });
                    setActivePopover(null);
                  }}
                  className="h-10 w-10 rounded-xl hover:bg-white/10 text-xl flex items-center justify-center cursor-pointer transition-transform hover:scale-110"
                >
                  {emoji}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setIsHandRaised((h) => !h);
                stageRef.current?.toggleRaiseHand();
                setActivePopover(null);
              }}
              className="w-full py-2 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-medium text-white flex items-center justify-center gap-2 cursor-pointer"
            >
              <Hand className="h-4 w-4 text-amber-400" />
              <span>{isHandRaised ? 'Lower Hand' : 'Raise Hand'}</span>
            </button>
          </div>
        )}

        {activePopover === 'virtualBg' && (
          <div className="absolute bottom-16 left-1/2 -translate-x-1/2 z-50 w-80 rounded-2xl bg-[#0E1525] border border-white/15 shadow-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">Virtual Background</span>
              <button
                type="button"
                onClick={() => {
                  stageRef.current?.openVirtualBackgroundDialog();
                  setActivePopover(null);
                }}
                className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
              >
                Open Effects
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {VIRTUAL_BACKGROUNDS.map((bg) => (
                <button
                  key={bg.id}
                  type="button"
                  onClick={() => {
                    setVirtualBg(bg.id);
                    stageRef.current?.openVirtualBackgroundDialog();
                    setActivePopover(null);
                  }}
                  className={`rounded-xl overflow-hidden border text-left cursor-pointer ${
                    virtualBg === bg.id ? 'border-blue-500' : 'border-white/10'
                  }`}
                >
                  <div className="h-12 bg-[#070B14] flex items-center justify-center overflow-hidden">
                    {bg.imageUrl ? (
                      <img src={bg.imageUrl} alt={bg.label} className="w-full h-full object-cover" />
                    ) : (
                      <span className="text-[11px] text-slate-400">{bg.label}</span>
                    )}
                  </div>
                  <div className="px-1.5 py-1 text-[10px] text-slate-300 truncate bg-[#070B14]">
                    {bg.label}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {activePopover === 'security' && isHostOrCoHost && (
          <div className="absolute bottom-16 right-16 z-50 w-72 rounded-2xl bg-[#0E1525] border border-white/15 shadow-2xl p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white">Host Security & Permissions</span>
              <span className="text-[10px] font-mono text-slate-400">
                Max {meeting.maxParticipants}
              </span>
            </div>

            <button
              type="button"
              onClick={() => runHostAction(meeting.isLocked ? 'unlock' : 'lock')}
              className="w-full px-3 py-2 rounded-xl bg-[#070B14] hover:bg-[#162036] border border-white/10 flex items-center justify-between text-slate-200 cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {meeting.isLocked ? (
                  <Lock className="h-3.5 w-3.5 text-amber-400" />
                ) : (
                  <Unlock className="h-3.5 w-3.5 text-emerald-400" />
                )}
                <span>Lock Meeting</span>
              </span>
              <span className="font-mono text-slate-400">{meeting.isLocked ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                runHostAction('toggleWaitingRoom', { enabled: !meeting.waitingRoomEnabled })
              }
              className="w-full px-3 py-2 rounded-xl bg-[#070B14] hover:bg-[#162036] border border-white/10 flex items-center justify-between text-slate-200 cursor-pointer"
            >
              <span>Waiting Room</span>
              <span className="font-mono text-slate-400">
                {meeting.waitingRoomEnabled ? 'ON' : 'OFF'}
              </span>
            </button>

            <div className="pt-2 border-t border-white/10 space-y-2">
              <div className="text-[11px] text-slate-400">Allow Participants To:</div>
              {(
                [
                  ['allowUnmute', 'Unmute Themselves'],
                  ['allowVideo', 'Start Video'],
                  ['allowScreenShare', 'Share Screen'],
                  ['allowChat', 'Send Chat Messages'],
                  ['allowRename', 'Rename Themselves'],
                ] as [keyof MeetingPermissions, string][]
              ).map(([permKey, label]) => (
                <label
                  key={permKey}
                  className="flex items-center justify-between gap-2 cursor-pointer text-slate-200"
                >
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={meeting.permissions[permKey]}
                    onChange={(e) =>
                      runHostAction('updatePermissions', {
                        permissions: { [permKey]: e.target.checked },
                      })
                    }
                    className="h-4 w-4 accent-blue-600 cursor-pointer"
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        {activePopover === 'leave' && myRole === 'host' && (
          <div className="absolute bottom-16 right-4 z-50 w-60 rounded-2xl bg-[#0E1525] border border-white/15 shadow-2xl p-2 space-y-1.5">
            <button
              type="button"
              onClick={() => runHostAction('endForAll')}
              className="w-full py-2.5 px-3 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-semibold text-white flex items-center justify-center gap-2 cursor-pointer"
            >
              <CheckCheck className="h-4 w-4" />
              <span>End Meeting for All</span>
            </button>
            <button
              type="button"
              onClick={handleLeaveRoom}
              className="w-full py-2.5 px-3 rounded-xl bg-[#162036] hover:bg-[#1E2B48] text-xs font-medium text-slate-200 cursor-pointer"
            >
              Leave Meeting Only
            </button>
          </div>
        )}
      </footer>
    </div>
  );
}
