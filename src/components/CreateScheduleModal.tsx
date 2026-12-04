import React, { useState } from 'react';
import { Calendar, Check, Copy, Lock, Share2, Shield, Video, X } from 'lucide-react';
import { apiFetch, buildMeetingShareUrl, formatMeetingId, shareMeetingWithDevice } from '../lib/api';
import type { Meeting } from '../types/zoomx';

interface CreateScheduleModalProps {
  isOpen: boolean;
  mode: 'instant' | 'schedule';
  defaultTitle: string;
  onClose: () => void;
  onStartMeeting: (meeting: Meeting) => void;
  onScheduled: (meeting: Meeting) => void;
}

export function CreateScheduleModal({
  isOpen,
  mode,
  defaultTitle,
  onClose,
  onStartMeeting,
  onScheduled,
}: CreateScheduleModalProps) {
  const [title, setTitle] = useState(defaultTitle);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState(() => String(Math.floor(100000 + Math.random() * 900000)));
  const [waitingRoomEnabled, setWaitingRoomEnabled] = useState(true);
  const [scheduledDate, setScheduledDate] = useState(() => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  });
  const [scheduledTime, setScheduledTime] = useState(() => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    return d.toTimeString().slice(0, 5);
  });
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdMeeting, setCreatedMeeting] = useState<Meeting | null>(null);
  const [copied, setCopied] = useState(false);
  const [sharedMsg, setSharedMsg] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (usePassword && !password.trim()) {
      setError('Please enter a meeting passcode or disable the passcode requirement.');
      return;
    }
    setSubmitting(true);
    try {
      const scheduledAt =
        mode === 'schedule' ? new Date(`${scheduledDate}T${scheduledTime}`).toISOString() : null;

      const data = await apiFetch<{ meeting: Meeting }>('/api/meetings', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim() || defaultTitle,
          password: usePassword ? password.trim() : '',
          waitingRoomEnabled,
          scheduledAt,
          durationMinutes,
        }),
      });

      if (mode === 'instant') {
        onStartMeeting(data.meeting);
        onClose();
      } else {
        setCreatedMeeting(data.meeting);
        onScheduled(data.meeting);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create meeting.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!createdMeeting) return;
    const formatted = formatMeetingId(createdMeeting.id);
    const link = `${window.location.origin}/?join=${formatted}`;
    const text = `Join ZOOMX MEETING: ${createdMeeting.title}\nMeeting ID: ${formatted}${
      usePassword && password ? `\nPasscode: ${password}` : ''
    }\nLink: ${link}`;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleShareMeeting = async () => {
    if (!createdMeeting) return;
    await shareMeetingWithDevice({
      id: createdMeeting.id,
      title: createdMeeting.title,
      passcode: usePassword && password ? password : undefined,
    });
    setSharedMsg(true);
    setTimeout(() => setSharedMsg(false), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-lg rounded-2xl bg-[#0E1525] border border-white/10 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            {mode === 'instant' ? (
              <Video className="h-5 w-5 text-blue-400" />
            ) : (
              <Calendar className="h-5 w-5 text-blue-400" />
            )}
            <h2 className="text-lg font-semibold text-white">
              {createdMeeting
                ? 'Meeting Scheduled'
                : mode === 'instant'
                  ? 'Start New Meeting'
                  : 'Schedule Meeting'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {createdMeeting ? (
          <div className="p-6 space-y-5">
            <div className="rounded-xl bg-[#070B14] border border-white/10 p-4 space-y-2">
              <div className="text-sm font-semibold text-white">{createdMeeting.title}</div>
              <div className="text-xs text-slate-300 font-mono">
                Meeting ID: {formatMeetingId(createdMeeting.id)}
              </div>
              <div className="text-xs text-blue-400 font-mono truncate">
                {buildMeetingShareUrl(createdMeeting.id)}
              </div>
              {createdMeeting.scheduledAt && (
                <div className="text-xs text-slate-400">
                  Scheduled: {new Date(createdMeeting.scheduledAt).toLocaleString()} ·{' '}
                  {createdMeeting.durationMinutes} min
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={handleCopyInvite}
                className="flex-1 py-2.5 px-3 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-medium text-white flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
              >
                {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                <span>{copied ? 'Copied Invitation' : 'Copy Invitation'}</span>
              </button>
              <button
                type="button"
                onClick={handleShareMeeting}
                className="flex-1 py-2.5 px-3 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-xs font-medium text-white flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Share2 className="h-4 w-4 text-blue-400" />
                <span>{sharedMsg ? 'Shared' : 'Share Meeting'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onStartMeeting(createdMeeting);
                  onClose();
                }}
                className="w-full sm:w-auto flex-1 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                Start Now
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            {error && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-4 py-3 text-xs text-red-200">
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Meeting Topic
              </label>
              <input
                type="text"
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Weekly Product Architecture Review"
                className="w-full rounded-xl bg-[#070B14] border border-white/10 px-4 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            {mode === 'schedule' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Date</label>
                  <input
                    type="date"
                    required
                    value={scheduledDate}
                    onChange={(e) => setScheduledDate(e.target.value)}
                    className="w-full rounded-xl bg-[#070B14] border border-white/10 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Time</label>
                  <input
                    type="time"
                    required
                    value={scheduledTime}
                    onChange={(e) => setScheduledTime(e.target.value)}
                    className="w-full rounded-xl bg-[#070B14] border border-white/10 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Duration
                  </label>
                  <select
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Number(e.target.value))}
                    className="w-full rounded-xl bg-[#070B14] border border-white/10 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                  >
                    <option value={15}>15 min</option>
                    <option value={30}>30 min</option>
                    <option value={45}>45 min</option>
                    <option value={60}>60 min</option>
                    <option value={90}>90 min</option>
                    <option value={120}>2 hours</option>
                  </select>
                </div>
              </div>
            )}

            <div className="rounded-xl bg-[#070B14] border border-white/10 p-4 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <Lock className="h-4 w-4 text-slate-400" />
                  <div>
                    <div className="text-sm font-medium text-white">Require Meeting Passcode</div>
                    <div className="text-xs text-slate-400">
                      Only participants with the passcode can enter
                    </div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={usePassword}
                  onChange={(e) => setUsePassword(e.target.checked)}
                  className="h-4 w-4 accent-blue-600 cursor-pointer"
                />
              </div>

              {usePassword && (
                <input
                  type="text"
                  required
                  maxLength={64}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter meeting passcode"
                  className="w-full rounded-lg bg-[#0E1525] border border-white/10 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
              )}

              <div className="flex items-center justify-between gap-4 pt-2 border-t border-white/10">
                <div className="flex items-center gap-2.5">
                  <Shield className="h-4 w-4 text-slate-400" />
                  <div>
                    <div className="text-sm font-medium text-white">Enable Waiting Room</div>
                    <div className="text-xs text-slate-400">
                      Host or Co-host admits participants before entry
                    </div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={waitingRoomEnabled}
                  onChange={(e) => setWaitingRoomEnabled(e.target.checked)}
                  className="h-4 w-4 accent-blue-600 cursor-pointer"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl bg-[#162036] hover:bg-[#1E2B48] text-sm font-medium text-slate-200 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-sm font-medium text-white transition-colors cursor-pointer"
              >
                {submitting
                  ? 'Creating...'
                  : mode === 'instant'
                    ? 'Launch Meeting'
                    : 'Save Schedule'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
