import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ChatMessage,
  MeetingHistoryRecord,
  MeetingPermissions,
  MeetingRecord,
  ParticipantState,
  PersistedDatabase,
  PublicMeeting,
  PublicUser,
  UserRecord,
  WaitingParticipant,
} from './types.ts';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const DATA_FILE = path.join(DATA_DIR, 'zoomx-store.json');

export const DEFAULT_PERMISSIONS: MeetingPermissions = {
  allowUnmute: true,
  allowVideo: true,
  allowScreenShare: true,
  allowChat: true,
  allowRename: true,
};

export const MAX_MEETING_CAPACITY = 1000;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    avatarUrl: user.avatarUrl,
    createdAt: user.createdAt,
  };
}

export function normalizeMeetingId(raw: string): string {
  return raw.replace(/[^0-9]/g, '');
}

export function formatMeetingId(id: string): string {
  const clean = normalizeMeetingId(id);
  if (clean.length === 10) {
    return `${clean.slice(0, 3)}-${clean.slice(3, 6)}-${clean.slice(6, 10)}`;
  }
  return id;
}

class ZoomxStore {
  usersById = new Map<string, UserRecord>();
  usersByEmail = new Map<string, UserRecord>();
  meetingsById = new Map<string, MeetingRecord>();
  historyByUserId = new Map<string, MeetingHistoryRecord[]>();

  // Scalable real-time room maps (O(1) per participant up to 300+)
  participantsByMeeting = new Map<string, Map<string, ParticipantState>>();
  waitingRoomByMeeting = new Map<string, Map<string, WaitingParticipant>>();
  kickedByMeeting = new Map<string, Set<string>>();
  chatByMeeting = new Map<string, ChatMessage[]>();

  private saveTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (!fs.existsSync(DATA_FILE)) {
        return;
      }
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedDatabase>;
      if (Array.isArray(parsed.users)) {
        for (const u of parsed.users) {
          this.usersById.set(u.id, u);
          this.usersByEmail.set(u.email.toLowerCase(), u);
        }
      }
      if (Array.isArray(parsed.meetings)) {
        for (const m of parsed.meetings) {
          this.meetingsById.set(m.id, m);
        }
      }
      if (Array.isArray(parsed.history)) {
        for (const h of parsed.history) {
          const list = this.historyByUserId.get(h.userId) ?? [];
          list.push(h);
          this.historyByUserId.set(h.userId, list);
        }
      }
    } catch (err) {
      console.error('Failed to load ZOOMX persisted store:', err);
    }
  }

  scheduleSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.flushToDisk();
    }, 150);
  }

  flushToDisk(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const history: MeetingHistoryRecord[] = [];
      for (const items of this.historyByUserId.values()) {
        history.push(...items);
      }
      const payload: PersistedDatabase = {
        users: Array.from(this.usersById.values()),
        meetings: Array.from(this.meetingsById.values()),
        history,
      };
      const tmpFile = `${DATA_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpFile, DATA_FILE);
    } catch (err) {
      console.error('Failed to flush ZOOMX store to disk:', err);
    }
  }

  generateUniqueMeetingId(): string {
    for (let attempt = 0; attempt < 20; attempt++) {
      const num = crypto.randomInt(1000000000, 9999999999).toString();
      if (!this.meetingsById.has(num)) {
        return num;
      }
    }
    return `${Date.now()}`.slice(-10);
  }

  toPublicMeeting(meeting: MeetingRecord): PublicMeeting {
    const activeMap = this.participantsByMeeting.get(meeting.id);
    return {
      id: meeting.id,
      jitsiRoomName: meeting.jitsiRoomName,
      title: meeting.title,
      hostId: meeting.hostId,
      hostName: meeting.hostName,
      hasPassword: Boolean(meeting.passwordHash),
      waitingRoomEnabled: meeting.waitingRoomEnabled,
      isLocked: meeting.isLocked,
      status: meeting.status,
      scheduledAt: meeting.scheduledAt,
      durationMinutes: meeting.durationMinutes,
      startedAt: meeting.startedAt,
      endedAt: meeting.endedAt,
      createdAt: meeting.createdAt,
      coHostIds: meeting.coHostIds,
      permissions: meeting.permissions,
      maxParticipants: meeting.maxParticipants,
      peakParticipants: meeting.peakParticipants,
      participantCount: activeMap ? activeMap.size : 0,
      hadRecording: meeting.hadRecording,
    };
  }

  getRoomParticipants(meetingId: string): Map<string, ParticipantState> {
    let map = this.participantsByMeeting.get(meetingId);
    if (!map) {
      map = new Map();
      this.participantsByMeeting.set(meetingId, map);
    }
    return map;
  }

  getWaitingRoom(meetingId: string): Map<string, WaitingParticipant> {
    let map = this.waitingRoomByMeeting.get(meetingId);
    if (!map) {
      map = new Map();
      this.waitingRoomByMeeting.set(meetingId, map);
    }
    return map;
  }

  getKickedSet(meetingId: string): Set<string> {
    let set = this.kickedByMeeting.get(meetingId);
    if (!set) {
      set = new Set();
      this.kickedByMeeting.set(meetingId, set);
    }
    return set;
  }

  getChatList(meetingId: string): ChatMessage[] {
    let list = this.chatByMeeting.get(meetingId);
    if (!list) {
      list = [];
      this.chatByMeeting.set(meetingId, list);
    }
    return list;
  }

  recordHistoryForMeeting(meeting: MeetingRecord): void {
    const endedAt = meeting.endedAt ?? new Date().toISOString();
    const startedAt = meeting.startedAt ?? meeting.createdAt;
    const durationSeconds = Math.max(
      1,
      Math.round((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 1000)
    );

    const participants = this.getRoomParticipants(meeting.id);
    const seenUserIds = new Set<string>();

    // Always record for the host
    seenUserIds.add(meeting.hostId);
    this.appendHistoryEntry({
      id: crypto.randomUUID(),
      userId: meeting.hostId,
      meetingId: meeting.id,
      title: meeting.title,
      hostId: meeting.hostId,
      hostName: meeting.hostName,
      role: 'host',
      startedAt,
      endedAt,
      durationSeconds,
      peakParticipants: Math.max(meeting.peakParticipants, 1),
      hadRecording: meeting.hadRecording,
    });

    for (const p of participants.values()) {
      if (!p.userId || seenUserIds.has(p.userId)) continue;
      seenUserIds.add(p.userId);
      this.appendHistoryEntry({
        id: crypto.randomUUID(),
        userId: p.userId,
        meetingId: meeting.id,
        title: meeting.title,
        hostId: meeting.hostId,
        hostName: meeting.hostName,
        role: p.role,
        startedAt,
        endedAt,
        durationSeconds,
        peakParticipants: Math.max(meeting.peakParticipants, 1),
        hadRecording: meeting.hadRecording,
      });
    }
    this.scheduleSave();
  }

  appendHistoryEntry(entry: MeetingHistoryRecord): void {
    const list = this.historyByUserId.get(entry.userId) ?? [];
    // Idempotency: avoid duplicate history for same user + meetingId + endedAt
    const exists = list.some(
      (item) => item.meetingId === entry.meetingId && item.endedAt === entry.endedAt
    );
    if (exists) return;
    list.unshift(entry);
    if (list.length > 200) {
      list.length = 200;
    }
    this.historyByUserId.set(entry.userId, list);
    this.scheduleSave();
  }
}

export const store = new ZoomxStore();
