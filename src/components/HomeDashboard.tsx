import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  Clock,
  Copy,
  History,
  LogIn,
  Play,
  Plus,
  Search,
  Share2,
  Trash2,
  User as UserIcon,
  Video,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  apiFetch,
  buildMeetingInvitationText,
  formatDateTime,
  formatDurationLabel,
  formatMeetingId,
  normalizeMeetingId,
  shareMeetingWithDevice,
} from '../lib/api';
import type { Meeting, MeetingHistoryEntry } from '../types/zoomx';
import { Avatar } from './Avatar';
import { CreateScheduleModal } from './CreateScheduleModal';
import { ProfileView } from './ProfileView';

type DashboardTab = 'home' | 'schedule' | 'history' | 'profile';

interface HomeDashboardProps {
  onOpenAuth: (mode?: 'login' | 'signup') => void;
  onSelectMeetingForLobby: (meeting: Meeting) => void;
}

export function HomeDashboard({
  onOpenAuth,
  onSelectMeetingForLobby,
}: HomeDashboardProps) {
  const { user, loading: authLoading } = useAuth();
  const [activeTab, setActiveTab] = useState<DashboardTab>('home');
  const [joinIdInput, setJoinIdInput] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joiningLookup, setJoiningLookup] = useState(false);

  const [scheduled, setScheduled] = useState<Meeting[]>([]);
  const [activeMeetings, setActiveMeetings] = useState<Meeting[]>([]);
  const [history, setHistory] = useState<MeetingHistoryEntry[]>([]);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');

  const [modalMode, setModalMode] = useState<'instant' | 'schedule' | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setClockNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // Auto-populate join input if ?join=XXX-XXX-XXXX is in URL
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const joinParam = params.get('join');
    if (joinParam) {
      setJoinIdInput(formatMeetingId(joinParam));
    }
  }, []);

  const loadOverview = useCallback(async () => {
    if (!user) {
      setScheduled([]);
      setActiveMeetings([]);
      setHistory([]);
      return;
    }
    setLoadingOverview(true);
    try {
      const data = await apiFetch<{
        scheduled: Meeting[];
        active: Meeting[];
        history: MeetingHistoryEntry[];
      }>('/api/meetings/user/overview');
      setScheduled(data.scheduled);
      setActiveMeetings(data.active);
      setHistory(data.history);
    } catch {
      // ignore overview errors silently on transient reload
    } finally {
      setLoadingOverview(false);
    }
  }, [user]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleJoinLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinError(null);
    const normalized = normalizeMeetingId(joinIdInput);
    if (normalized.length < 6) {
      setJoinError('Please enter a valid 10-digit Meeting ID.');
      return;
    }
    setJoiningLookup(true);
    try {
      const data = await apiFetch<{ meeting: Meeting }>(`/api/meetings/${normalized}`);
      onSelectMeetingForLobby(data.meeting);
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : 'Meeting not found.');
    } finally {
      setJoiningLookup(false);
    }
  };

  const handleCreateOrScheduleClick = (mode: 'instant' | 'schedule') => {
    if (!user) {
      onOpenAuth('login');
      return;
    }
    setModalMode(mode);
  };

  const handleDeleteScheduled = async (meetingId: string) => {
    try {
      await apiFetch(`/api/meetings/${meetingId}`, { method: 'DELETE' });
      setScheduled((prev) => prev.filter((m) => m.id !== meetingId));
    } catch {
      // ignore
    }
  };

  const handleCopyInvite = async (meeting: Meeting) => {
    await navigator.clipboard.writeText(
      buildMeetingInvitationText({ id: meeting.id, title: meeting.title })
    );
    setCopiedId(meeting.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleShareMeeting = async (meeting: Meeting) => {
    const res = await shareMeetingWithDevice({ id: meeting.id, title: meeting.title });
    if (res === 'copied') {
      setCopiedId(meeting.id);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const filteredHistory = history.filter((item) => {
    const q = historyQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) ||
      item.hostName.toLowerCase().includes(q) ||
      formatMeetingId(item.meetingId).includes(q)
    );
  });

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#070B14]/90 backdrop-blur-md border-b border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer font-display"
          >
            ZOOMX MEETING
          </button>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
            {(
              [
                ['home', 'Home'],
                ['schedule', 'Schedule'],
                ['history', 'History'],
                ['profile', 'Profile'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                  activeTab === key
                    ? 'text-white border-blue-500'
                    : 'text-slate-400 border-transparent hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            {authLoading ? (
              <div className="h-9 w-24 rounded-xl bg-[#0E1525] animate-pulse" />
            ) : user ? (
              <button
                type="button"
                onClick={() => setActiveTab('profile')}
                className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-[#0E1525] hover:bg-[#162036] border border-white/10 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Avatar name={user.name} avatarUrl={user.avatarUrl} size="xs" />
                <span className="text-xs font-medium text-slate-100 max-w-[120px] truncate">
                  {user.name}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 pb-20 md:pb-12">
        {activeTab === 'profile' ? (
          <ProfileView onOpenAuth={() => onOpenAuth('login')} />
        ) : activeTab === 'schedule' ? (
          <div className="max-w-6xl mx-auto px-4 sm:px-8 py-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
              <div>
                <h1 className="text-2xl font-semibold text-white">Scheduled Meetings</h1>
                <p className="text-sm text-slate-400 mt-1">
                  Organize upcoming sessions with passcodes and waiting rooms
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleCreateOrScheduleClick('schedule')}
                className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-sm font-medium text-white flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="h-4 w-4" />
                <span>Schedule Meeting</span>
              </button>
            </div>

            {!user ? (
              <div className="rounded-2xl bg-[#0E1525] border border-white/10 p-10 text-center space-y-4">
                <Calendar className="h-10 w-10 text-blue-400 mx-auto" />
                <h2 className="text-lg font-semibold text-white">Sign in to view your schedule</h2>
                <p className="text-sm text-slate-400 max-w-md mx-auto">
                  Create scheduled meetings, copy invite links, and launch rooms as Host.
                </p>
                <button
                  type="button"
                  onClick={() => onOpenAuth('login')}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-sm font-medium text-white cursor-pointer"
                >
                  Sign In
                </button>
              </div>
            ) : scheduled.length === 0 ? (
              <div className="rounded-2xl bg-[#0E1525] border border-white/10 p-10 text-center space-y-4">
                <Calendar className="h-10 w-10 text-slate-500 mx-auto" />
                <div className="text-base font-medium text-white">No upcoming scheduled meetings</div>
                <p className="text-sm text-slate-400">
                  Schedule your next meeting with waiting room and passcode protection.
                </p>
                <button
                  type="button"
                  onClick={() => handleCreateOrScheduleClick('schedule')}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-sm font-medium text-white cursor-pointer"
                >
                  Schedule First Meeting
                </button>
              </div>
            ) : (
              <div className="divide-y divide-white/10 rounded-2xl bg-[#0E1525] border border-white/10 overflow-hidden">
                {scheduled.map((m) => (
                  <div
                    key={m.id}
                    className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#162036]/50 transition-colors"
                  >
                    <div className="space-y-1">
                      <div className="text-base font-semibold text-white">{m.title}</div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span className="font-mono text-slate-300">
                          {formatMeetingId(m.id)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {m.scheduledAt ? formatDateTime(m.scheduledAt) : 'Anytime'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{m.durationMinutes} min</span>
                        {m.waitingRoomEnabled && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Waiting Room</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopyInvite(m)}
                        className="px-3 py-2 rounded-xl bg-[#070B14] hover:bg-[#162036] border border-white/10 text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        <span>{copiedId === m.id ? 'Copied' : 'Copy Invitation'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleShareMeeting(m)}
                        className="px-3 py-2 rounded-xl bg-[#070B14] hover:bg-[#162036] border border-white/10 text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer"
                      >
                        <Share2 className="h-3.5 w-3.5 text-blue-400" />
                        <span>Share</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectMeetingForLobby(m)}
                        className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Start</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteScheduled(m.id)}
                        className="p-2 rounded-xl bg-[#070B14] hover:bg-red-500/20 border border-white/10 text-slate-400 hover:text-red-300 cursor-pointer"
                        aria-label="Delete scheduled meeting"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : activeTab === 'history' ? (
          <div className="max-w-6xl mx-auto px-4 sm:px-8 py-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
              <div>
                <h1 className="text-2xl font-semibold text-white">Meeting History</h1>
                <p className="text-sm text-slate-400 mt-1">
                  Completed sessions, duration metrics, and recording status
                </p>
              </div>
              <div className="relative w-full sm:w-72">
                <Search className="h-4 w-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder="Search by topic, host, or ID..."
                  className="w-full rounded-xl bg-[#0E1525] border border-white/10 pl-10 pr-4 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            {!user ? (
              <div className="rounded-2xl bg-[#0E1525] border border-white/10 p-10 text-center space-y-4">
                <History className="h-10 w-10 text-blue-400 mx-auto" />
                <div className="text-lg font-semibold text-white">Sign in to view meeting history</div>
                <button
                  type="button"
                  onClick={() => onOpenAuth('login')}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-sm font-medium text-white cursor-pointer"
                >
                  Sign In
                </button>
              </div>
            ) : filteredHistory.length === 0 ? (
              <div className="rounded-2xl bg-[#0E1525] border border-white/10 p-10 text-center space-y-3">
                <History className="h-10 w-10 text-slate-500 mx-auto" />
                <div className="text-base font-medium text-white">No completed meetings yet</div>
                <p className="text-sm text-slate-400">
                  Your hosted and attended meetings will be logged here automatically.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl bg-[#0E1525] border border-white/10">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/10 text-xs text-slate-400">
                      <th className="py-3.5 px-5 font-medium">Topic</th>
                      <th className="py-3.5 px-4 font-medium">Meeting ID</th>
                      <th className="py-3.5 px-4 font-medium">Role</th>
                      <th className="py-3.5 px-4 font-medium">Ended</th>
                      <th className="py-3.5 px-4 font-medium text-right">Duration</th>
                      <th className="py-3.5 px-5 font-medium text-right">Participants</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10 text-sm">
                    {filteredHistory.map((item) => (
                      <tr key={item.id} className="hover:bg-[#162036]/40 transition-colors">
                        <td className="py-3.5 px-5">
                          <div className="font-medium text-white">{item.title}</div>
                          <div className="text-xs text-slate-400">Host: {item.hostName}</div>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs text-slate-300">
                          {formatMeetingId(item.meetingId)}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-300 capitalize">
                          {item.role}
                          {item.hadRecording ? ' · Recorded' : ''}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-400 font-mono">
                          {formatDateTime(item.endedAt)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs text-slate-200">
                          {formatDurationLabel(item.durationSeconds)}
                        </td>
                        <td className="py-3.5 px-5 text-right font-mono text-xs text-slate-200">
                          {item.peakParticipants}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          /* HOME VIEW */
          <div className="max-w-7xl mx-auto px-4 sm:px-8 py-8 space-y-10">
            {/* Hero 2-Column Split */}
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
              <div className="lg:col-span-7 flex flex-col justify-between rounded-2xl bg-[#0E1525] border border-white/10 p-6 sm:p-8 space-y-8">
                <div className="space-y-4">
                  <div className="text-xs text-slate-400 font-mono">
                    {clockNow.toLocaleDateString([], {
                      weekday: 'long',
                      month: 'short',
                      day: 'numeric',
                    })}{' '}
                    ·{' '}
                    {clockNow.toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                  <h1 className="text-3xl sm:text-4xl font-semibold text-white tracking-tight text-balance">
                    High-definition video meetings built for focused teams.
                  </h1>
                  <p className="text-sm sm:text-base text-slate-300 max-w-xl leading-relaxed">
                    Launch encrypted conferences scaled up to 1,000 participants via LiveKit SFU
                    with waiting rooms, co-host delegation, live chat, and local recording.
                  </p>
                </div>

                {/* Primary Actions */}
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <button
                      type="button"
                      onClick={() => handleCreateOrScheduleClick('instant')}
                      className="rounded-xl bg-blue-600 hover:bg-blue-500 text-white p-4 text-left flex flex-col gap-3 transition-colors cursor-pointer"
                    >
                      <Video className="h-5 w-5" />
                      <div>
                        <div className="text-sm font-semibold">New Meeting</div>
                        <div className="text-xs text-blue-100/80 mt-0.5">
                          Start an instant room
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleCreateOrScheduleClick('schedule')}
                      className="rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-white p-4 text-left flex flex-col gap-3 transition-colors cursor-pointer"
                    >
                      <Calendar className="h-5 w-5 text-blue-400" />
                      <div>
                        <div className="text-sm font-semibold">Schedule</div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          Plan & share invite
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setActiveTab('history')}
                      className="rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-white p-4 text-left flex flex-col gap-3 transition-colors cursor-pointer"
                    >
                      <History className="h-5 w-5 text-slate-300" />
                      <div>
                        <div className="text-sm font-semibold">History</div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          Review past sessions
                        </div>
                      </div>
                    </button>
                  </div>

                  {/* Join by Meeting ID */}
                  <form
                    onSubmit={handleJoinLookup}
                    className="flex flex-col sm:flex-row gap-2.5 pt-2"
                  >
                    <div className="relative flex-1">
                      <LogIn className="h-4 w-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={joinIdInput}
                        onChange={(e) => {
                          setJoinIdInput(e.target.value);
                          setJoinError(null);
                        }}
                        placeholder="Enter 10-digit Meeting ID (e.g. 482-910-3842)"
                        className="w-full rounded-xl bg-[#070B14] border border-white/10 pl-10 pr-4 py-3 text-sm text-white placeholder:text-slate-500 font-mono focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={joiningLookup}
                      className="px-6 py-3 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/15 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {joiningLookup ? 'Checking...' : 'Join Meeting'}
                    </button>
                  </form>
                  {joinError && (
                    <div className="text-xs text-red-300">{joinError}</div>
                  )}
                </div>
              </div>

              {/* Architectural Suite Visual */}
              <div className="lg:col-span-5 relative min-h-[260px] rounded-2xl overflow-hidden bg-[#0E1525] border border-white/10">
                <img
                  src="/src/assets/images/hero_conference_suite_1796398031222.jpg"
                  alt="ZOOMX executive meeting suite"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#070B14]/90 via-[#070B14]/25 to-transparent flex flex-col justify-end p-6">
                  <div className="text-xs text-slate-300 font-mono">
                    Up to 1,000 Participants · LiveKit SFU Ready · Host RBAC
                  </div>
                  <div className="text-lg font-semibold text-white mt-1">
                    {user
                      ? `Welcome back, ${user.name}`
                      : 'Sign in to host meetings and manage participants'}
                  </div>
                </div>
              </div>
            </section>

            {/* Active / Upcoming Meetings & Recent History */}
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              {/* Upcoming & Active Meetings */}
              <div className="rounded-2xl bg-[#0E1525] border border-white/10 p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-blue-400" />
                    <h2 className="text-base font-semibold text-white">
                      Active & Scheduled Rooms
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('schedule')}
                    className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
                  >
                    View all
                  </button>
                </div>

                {loadingOverview ? (
                  <div className="space-y-3">
                    <div className="h-14 rounded-xl bg-[#070B14] animate-pulse" />
                    <div className="h-14 rounded-xl bg-[#070B14] animate-pulse" />
                  </div>
                ) : !user ? (
                  <div className="py-8 text-center text-sm text-slate-400">
                    Sign in to create, schedule, and manage your meeting rooms.
                  </div>
                ) : activeMeetings.length === 0 && scheduled.length === 0 ? (
                  <div className="py-8 text-center space-y-3">
                    <div className="text-sm text-slate-400">No active or upcoming rooms</div>
                    <button
                      type="button"
                      onClick={() => handleCreateOrScheduleClick('schedule')}
                      className="px-4 py-2 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-medium text-white cursor-pointer"
                    >
                      Schedule a Meeting
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-white/10">
                    {[...activeMeetings, ...scheduled].slice(0, 5).map((m) => (
                      <div
                        key={m.id}
                        className="py-3.5 flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-white truncate">
                            {m.title}
                          </div>
                          <div className="text-xs text-slate-400 font-mono mt-0.5">
                            {formatMeetingId(m.id)} ·{' '}
                            {m.status === 'live'
                              ? `Live (${m.participantCount} in room)`
                              : m.scheduledAt
                                ? formatDateTime(m.scheduledAt)
                                : 'Scheduled'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopyInvite(m)}
                            className="px-2.5 py-1.5 rounded-lg bg-[#070B14] hover:bg-[#162036] border border-white/10 text-xs text-slate-300 cursor-pointer"
                          >
                            {copiedId === m.id ? 'Copied' : 'Copy Invite'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleShareMeeting(m)}
                            className="p-1.5 rounded-lg bg-[#070B14] hover:bg-[#162036] border border-white/10 text-blue-400 cursor-pointer"
                            title="Share Meeting"
                            aria-label="Share Meeting"
                          >
                            <Share2 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectMeetingForLobby(m)}
                            className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white cursor-pointer"
                          >
                            {m.status === 'live' ? 'Rejoin' : 'Start'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Recent Meeting History */}
              <div className="rounded-2xl bg-[#0E1525] border border-white/10 p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <History className="h-4 w-4 text-slate-300" />
                    <h2 className="text-base font-semibold text-white">Recent History</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('history')}
                    className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
                  >
                    Full log
                  </button>
                </div>

                {!user ? (
                  <div className="py-8 text-center text-sm text-slate-400">
                    Your meeting duration and attendance history appears here once signed in.
                  </div>
                ) : history.length === 0 ? (
                  <div className="py-8 text-center text-sm text-slate-400">
                    No completed meetings recorded yet.
                  </div>
                ) : (
                  <div className="divide-y divide-white/10">
                    {history.slice(0, 5).map((item) => (
                      <div
                        key={item.id}
                        className="py-3.5 flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-white truncate">
                            {item.title}
                          </div>
                          <div className="text-xs text-slate-400 font-mono mt-0.5">
                            {formatMeetingId(item.meetingId)} · {formatDateTime(item.endedAt)}
                          </div>
                        </div>
                        <div className="text-right shrink-0 font-mono text-xs text-slate-300">
                          <div>{formatDurationLabel(item.durationSeconds)}</div>
                          <div className="text-slate-500">
                            {item.peakParticipants} peak
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </main>

      {/* Mobile Bottom Navigation (compact <= 64px height) */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-[#0E1525]/95 backdrop-blur-md border-t border-white/10 grid grid-cols-4 h-14">
        {(
          [
            ['home', 'Home', Video],
            ['schedule', 'Schedule', Calendar],
            ['history', 'History', History],
            ['profile', 'Profile', UserIcon],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              activeTab === key ? 'text-blue-400' : 'text-slate-400'
            }`}
          >
            <Icon className="h-4 w-4" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <CreateScheduleModal
        isOpen={modalMode !== null}
        mode={modalMode ?? 'instant'}
        defaultTitle={user ? `${user.name}'s ZOOMX Meeting` : 'ZOOMX Meeting'}
        onClose={() => setModalMode(null)}
        onStartMeeting={(m) => {
          loadOverview();
          onSelectMeetingForLobby(m);
        }}
        onScheduled={() => {
          loadOverview();
        }}
      />
    </div>
  );
}
