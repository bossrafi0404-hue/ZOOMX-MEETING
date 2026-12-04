import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import {
  clearSessionCookie,
  createRoomTicket,
  createSessionToken,
  extractUserFromRequest,
  isValidAvatarDataUrl,
  requireAuth,
  setSessionCookie,
  verifyRoomTicket,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  DEFAULT_PERMISSIONS,
  MAX_MEETING_CAPACITY,
  hashPassword,
  normalizeMeetingId,
  store,
  toPublicUser,
  verifyPassword,
} from './server/store.ts';
import { TrackSource } from 'livekit-server-sdk';
import {
  createLiveKitParticipantToken,
  enforceLiveKitDeleteRoom,
  enforceLiveKitMuteSource,
  enforceLiveKitRemoveParticipant,
  enforceLiveKitUpdateParticipant,
  isLiveKitConfigured,
  logLiveKitStartupStatus,
  validateLiveKitTokenWithServer,
} from './server/livekit.ts';
import type {
  ChatMessage,
  MeetingPermissions,
  MeetingRecord,
  ParticipantRole,
  ParticipantState,
  UserRecord,
  WaitingParticipant,
} from './server/types.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

const ALLOWED_ORIGINS = new Set<string>([
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
  'http://localhost:3000',
  'http://10.0.2.2:3000',
]);

if (process.env.APP_URL) {
  try {
    ALLOWED_ORIGINS.add(new URL(process.env.APP_URL).origin);
  } catch {
    // ignore malformed APP_URL
  }
}

if (process.env.ALLOWED_ORIGINS) {
  for (const origin of process.env.ALLOWED_ORIGINS.split(',')) {
    const trimmed = origin.trim();
    if (trimmed) ALLOWED_ORIGINS.add(trimmed);
  }
}

// Security + explicit allowlist CORS headers for web preview & Capacitor Android client
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  const requestOrigin = req.headers.origin;
  const forwardedHost = req.headers['x-forwarded-host'] || req.headers.host;
  const isSameHostOrigin =
    Boolean(requestOrigin) &&
    Boolean(forwardedHost) &&
    (() => {
      try {
        return new URL(requestOrigin!).host === String(forwardedHost);
      } catch {
        return false;
      }
    })();

  if (requestOrigin && (ALLOWED_ORIGINS.has(requestOrigin) || isSameHostOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Requested-With'
    );
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  next();
});

// Track live WebSocket connections per meeting
interface RoomSocketMeta {
  ws: WebSocket;
  meetingId: string;
  participantId: string;
  userId: string | null;
  role: ParticipantRole;
  admitted: boolean;
}

const socketsByMeeting = new Map<string, Map<string, RoomSocketMeta>>();

function getMeetingSocketMap(meetingId: string): Map<string, RoomSocketMeta> {
  let map = socketsByMeeting.get(meetingId);
  if (!map) {
    map = new Map();
    socketsByMeeting.set(meetingId, map);
  }
  return map;
}

function sendJson(ws: WebSocket, event: string, data: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ event, data }));
  }
}

function broadcastToRoom(
  meetingId: string,
  event: string,
  data: unknown,
  onlyAdmitted = true,
  excludeParticipantId?: string
): void {
  const map = socketsByMeeting.get(meetingId);
  if (!map) return;
  const payload = JSON.stringify({ event, data });
  for (const meta of map.values()) {
    if (onlyAdmitted && !meta.admitted) continue;
    if (excludeParticipantId && meta.participantId === excludeParticipantId) continue;
    if (meta.ws.readyState === WebSocket.OPEN) {
      meta.ws.send(payload);
    }
  }
}

function broadcastToHosts(meetingId: string, event: string, data: unknown): void {
  const map = socketsByMeeting.get(meetingId);
  if (!map) return;
  const payload = JSON.stringify({ event, data });
  for (const meta of map.values()) {
    if (!meta.admitted) continue;
    if (meta.role === 'host' || meta.role === 'cohost') {
      if (meta.ws.readyState === WebSocket.OPEN) {
        meta.ws.send(payload);
      }
    }
  }
}

function getEffectiveRole(
  meeting: MeetingRecord,
  userId: string | null,
  participantId?: string
): ParticipantRole {
  if (userId && meeting.hostId === userId) return 'host';
  if (userId && meeting.coHostIds.includes(userId)) return 'cohost';
  if (participantId && meeting.coHostIds.includes(participantId)) return 'cohost';
  return 'participant';
}

function buildRoomSnapshot(meeting: MeetingRecord, viewerParticipantId: string, viewerRole: ParticipantRole) {
  const participants = Array.from(store.getRoomParticipants(meeting.id).values());
  const waitingRoom =
    viewerRole === 'host' || viewerRole === 'cohost'
      ? Array.from(store.getWaitingRoom(meeting.id).values())
      : [];
  const allChat = store.getChatList(meeting.id);
  const visibleChat = allChat.filter(
    (msg) =>
      msg.recipientId === 'everyone' ||
      msg.senderId === viewerParticipantId ||
      msg.recipientId === viewerParticipantId
  );

  return {
    meeting: store.toPublicMeeting(meeting),
    participants,
    waitingRoom,
    messages: visibleChat.slice(-200),
  };
}

// ==================== AUTHENTICATION ROUTES ====================

app.get('/api/livekit/status', (_req, res) => {
  res.json({ configured: isLiveKitConfigured(), maxParticipants: MAX_MEETING_CAPACITY });
});

app.get('/api/auth/me', (req, res) => {
  const { user, token } = extractUserFromRequest(req);
  if (!user || !token) {
    res.json({
      user: null,
      token: null,
      googleOAuthConfigured: Boolean(process.env.GOOGLE_CLIENT_ID),
      livekitConfigured: isLiveKitConfigured(),
    });
    return;
  }
  res.json({
    user: toPublicUser(user),
    token,
    googleOAuthConfigured: Boolean(process.env.GOOGLE_CLIENT_ID),
    livekitConfigured: isLiveKitConfigured(),
  });
});

app.post('/api/auth/signup', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (name.length < 2 || name.length > 64) {
    res.status(400).json({ error: 'Display name must be between 2 and 64 characters.' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    return;
  }
  if (store.usersByEmail.has(email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const now = new Date().toISOString();
  const user: UserRecord = {
    id: crypto.randomUUID(),
    name,
    email,
    passwordHash: hashPassword(password),
    avatarUrl: null,
    createdAt: now,
    updatedAt: now,
  };

  store.usersById.set(user.id, user);
  store.usersByEmail.set(email, user);
  store.scheduleSave();

  const token = createSessionToken(user.id);
  setSessionCookie(req, res, token);
  res.status(201).json({ user: toPublicUser(user), token });
});

app.post('/api/auth/login', (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  const user = store.usersByEmail.get(email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const token = createSessionToken(user.id);
  setSessionCookie(req, res, token);
  res.json({ user: toPublicUser(user), token });
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.patch('/api/auth/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  const user = req.authUser!;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : undefined;
  const avatarUrl = req.body?.avatarUrl;

  if (name !== undefined) {
    if (name.length < 2 || name.length > 64) {
      res.status(400).json({ error: 'Username must be between 2 and 64 characters.' });
      return;
    }
    user.name = name;
  }

  if (avatarUrl !== undefined) {
    if (avatarUrl === null) {
      user.avatarUrl = null;
    } else if (isValidAvatarDataUrl(avatarUrl)) {
      user.avatarUrl = avatarUrl;
    } else {
      res.status(400).json({ error: 'Avatar must be a PNG, JPEG, or WebP image under 350 KB.' });
      return;
    }
  }

  user.updatedAt = new Date().toISOString();
  store.scheduleSave();

  // Sync updated profile across any active meeting participant records owned by this user
  for (const [meetingId, participants] of store.participantsByMeeting.entries()) {
    for (const p of participants.values()) {
      if (p.userId === user.id) {
        p.name = user.name;
        p.avatarUrl = user.avatarUrl;
        broadcastToRoom(meetingId, 'participant:updated', p);
      }
    }
  }

  res.json({ user: toPublicUser(user) });
});

app.post('/api/auth/change-password', requireAuth, (req: AuthenticatedRequest, res) => {
  const user = req.authUser!;
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (!verifyPassword(currentPassword, user.passwordHash)) {
    res.status(400).json({ error: 'Current password is incorrect.' });
    return;
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    res.status(400).json({ error: 'New password must be between 8 and 128 characters.' });
    return;
  }

  user.passwordHash = hashPassword(newPassword);
  user.updatedAt = new Date().toISOString();
  store.scheduleSave();
  res.json({ ok: true });
});

// ==================== MEETING MANAGEMENT ROUTES ====================

app.get('/api/meetings/user/overview', requireAuth, (req: AuthenticatedRequest, res) => {
  const user = req.authUser!;
  const allMeetings = Array.from(store.meetingsById.values());

  const scheduled = allMeetings
    .filter((m) => m.hostId === user.id && m.status === 'scheduled')
    .sort((a, b) => {
      const aTime = a.scheduledAt ? new Date(a.scheduledAt).getTime() : 0;
      const bTime = b.scheduledAt ? new Date(b.scheduledAt).getTime() : 0;
      return aTime - bTime;
    })
    .map((m) => store.toPublicMeeting(m));

  const active = allMeetings
    .filter((m) => (m.hostId === user.id || m.coHostIds.includes(user.id)) && m.status === 'live')
    .map((m) => store.toPublicMeeting(m));

  const history = store.historyByUserId.get(user.id) ?? [];

  res.json({ scheduled, active, history });
});

app.post('/api/meetings', requireAuth, (req: AuthenticatedRequest, res) => {
  const user = req.authUser!;
  const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const title = rawTitle.length > 0 ? rawTitle.slice(0, 120) : `${user.name}'s ZOOMX Meeting`;
  const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  const waitingRoomEnabled = Boolean(req.body?.waitingRoomEnabled ?? true);
  const scheduledAt =
    typeof req.body?.scheduledAt === 'string' && req.body.scheduledAt.trim()
      ? req.body.scheduledAt.trim()
      : null;
  const durationMinutes =
    typeof req.body?.durationMinutes === 'number' && req.body.durationMinutes >= 15 && req.body.durationMinutes <= 480
      ? Math.round(req.body.durationMinutes)
      : 45;

  if (password.length > 64) {
    res.status(400).json({ error: 'Meeting passcode cannot exceed 64 characters.' });
    return;
  }

  if (scheduledAt && Number.isNaN(new Date(scheduledAt).getTime())) {
    res.status(400).json({ error: 'Invalid schedule date and time.' });
    return;
  }

  const id = store.generateUniqueMeetingId();
  const roomSecret = crypto.randomBytes(5).toString('hex');
  const now = new Date().toISOString();
  const isScheduled = Boolean(scheduledAt);

  const meeting: MeetingRecord = {
    id,
    jitsiRoomName: `zoomx-${id}-${roomSecret}`,
    title,
    hostId: user.id,
    hostName: user.name,
    passwordHash: password ? hashPassword(password) : null,
    waitingRoomEnabled,
    isLocked: false,
    status: isScheduled ? 'scheduled' : 'live',
    scheduledAt,
    durationMinutes,
    startedAt: isScheduled ? null : now,
    endedAt: null,
    createdAt: now,
    coHostIds: [],
    permissions: { ...DEFAULT_PERMISSIONS },
    maxParticipants: MAX_MEETING_CAPACITY,
    peakParticipants: isScheduled ? 0 : 1,
    hadRecording: false,
  };

  store.meetingsById.set(id, meeting);
  store.scheduleSave();

  res.status(201).json({ meeting: store.toPublicMeeting(meeting) });
});

app.get('/api/meetings/:id', (req, res) => {
  const id = normalizeMeetingId(req.params.id);
  const meeting = store.meetingsById.get(id);
  if (!meeting) {
    res.status(404).json({ error: 'Meeting not found. Please check the Meeting ID.' });
    return;
  }
  res.json({ meeting: store.toPublicMeeting(meeting) });
});

app.delete('/api/meetings/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = normalizeMeetingId(req.params.id);
  const meeting = store.meetingsById.get(id);
  if (!meeting) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }
  if (meeting.hostId !== req.authUser!.id) {
    res.status(403).json({ error: 'Only the meeting host can delete this meeting.' });
    return;
  }
  store.meetingsById.delete(id);
  store.participantsByMeeting.delete(id);
  store.waitingRoomByMeeting.delete(id);
  store.chatByMeeting.delete(id);
  store.scheduleSave();
  res.json({ ok: true });
});

app.post('/api/meetings/:id/verify-join', (req, res) => {
  const id = normalizeMeetingId(req.params.id);
  const meeting = store.meetingsById.get(id);
  if (!meeting) {
    res.status(404).json({ error: 'Meeting not found. Please verify the 10-digit Meeting ID.' });
    return;
  }

  if (meeting.status === 'ended') {
    res.status(410).json({ error: 'This meeting has already ended by the host.' });
    return;
  }

  const { user } = extractUserFromRequest(req);
  const guestName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
  const displayName = user ? user.name : guestName;

  if (displayName.length < 2 || displayName.length > 64) {
    res.status(400).json({ error: 'Please enter a display name (2-64 characters).' });
    return;
  }

  const role = getEffectiveRole(meeting, user?.id ?? null);
  const isHostOrCoHost = role === 'host' || role === 'cohost';

  if (meeting.status === 'scheduled' && !isHostOrCoHost) {
    res.status(403).json({ error: 'This meeting has not been started by the host yet.' });
    return;
  }

  if (meeting.isLocked && !isHostOrCoHost) {
    res.status(423).json({ error: 'This meeting has been locked by the host.' });
    return;
  }

  const kickedSet = store.getKickedSet(meeting.id);
  if (user && kickedSet.has(user.id)) {
    res.status(403).json({ error: 'You were removed from this meeting by the host.' });
    return;
  }

  const activeParticipants = store.getRoomParticipants(meeting.id);
  if (activeParticipants.size >= meeting.maxParticipants && !isHostOrCoHost) {
    res.status(429).json({
      error: `Meeting has reached maximum capacity (${meeting.maxParticipants} participants).`,
    });
    return;
  }

  if (meeting.passwordHash && !isHostOrCoHost) {
    const passcode = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!passcode || !verifyPassword(passcode, meeting.passwordHash)) {
      res.status(401).json({ error: 'Incorrect meeting passcode.', requiresPassword: true });
      return;
    }
  }

  // Host starting a scheduled meeting transitions it to live
  if (meeting.status === 'scheduled' && isHostOrCoHost) {
    meeting.status = 'live';
    meeting.startedAt = new Date().toISOString();
    store.scheduleSave();
  }

  const participantId = user ? user.id : `guest-${crypto.randomUUID()}`;
  const admitted = isHostOrCoHost || !meeting.waitingRoomEnabled;

  const ticket = createRoomTicket({
    mid: meeting.id,
    pid: participantId,
    uid: user?.id ?? null,
    name: displayName,
    avatarUrl: user?.avatarUrl ?? null,
    role,
    admitted,
  });

  res.json({
    ticket,
    participantId,
    role,
    admitted,
    livekitConfigured: isLiveKitConfigured(),
    meeting: store.toPublicMeeting(meeting),
  });
});

app.post('/api/meetings/:id/livekit-token', async (req, res) => {
  const id = normalizeMeetingId(req.params.id);
  const meeting = store.meetingsById.get(id);
  if (!meeting || meeting.status === 'ended') {
    res.status(404).json({ error: 'Meeting not found or already ended.' });
    return;
  }

  const ticketToken = typeof req.body?.ticket === 'string' ? req.body.ticket : '';
  const ticket = verifyRoomTicket(ticketToken);
  if (!ticket || ticket.mid !== meeting.id) {
    res.status(401).json({ error: 'Invalid or expired room ticket.' });
    return;
  }

  const participants = store.getRoomParticipants(meeting.id);
  const waitingRoom = store.getWaitingRoom(meeting.id);
  const kickedSet = store.getKickedSet(meeting.id);
  const activeParticipant = participants.get(ticket.pid);
  const role = getEffectiveRole(meeting, ticket.uid, ticket.pid);
  const isPrivileged = role === 'host' || role === 'cohost';

  if (kickedSet.has(ticket.pid) || (ticket.uid && kickedSet.has(ticket.uid))) {
    res.status(403).json({ error: 'You were removed from this meeting by the host.' });
    return;
  }

  if (waitingRoom.has(ticket.pid) && !isPrivileged) {
    res.status(403).json({ error: 'Waiting for host admission before joining media SFU.' });
    return;
  }

  if (meeting.isLocked && !isPrivileged && !activeParticipant) {
    res.status(423).json({ error: 'This meeting has been locked by the host.' });
    return;
  }

  const isAdmitted =
    Boolean(activeParticipant) ||
    isPrivileged ||
    (!meeting.waitingRoomEnabled && ticket.admitted);

  if (!isAdmitted) {
    res.status(403).json({ error: 'Waiting for host admission before joining media SFU.' });
    return;
  }

  const result = await createLiveKitParticipantToken({
    roomName: meeting.jitsiRoomName,
    participantId: ticket.pid,
    displayName: activeParticipant?.name ?? ticket.name,
    role,
    canPublishAudio: isPrivileged || meeting.permissions.allowUnmute,
    canPublishVideo: isPrivileged || meeting.permissions.allowVideo,
    canPublishScreen: isPrivileged || meeting.permissions.allowScreenShare,
  });

  if (!result) {
    res.json({ configured: false, token: null, url: null });
    return;
  }

  const validation = await validateLiveKitTokenWithServer(result.url, result.token, {
    roomName: meeting.jitsiRoomName,
    participantId: ticket.pid,
  });
  if (!validation.ok) {
    res.json({
      configured: true,
      token: null,
      url: result.url,
      error: validation.reason,
    });
    return;
  }

  console.log(
    `[LiveKit] Issued valid token for room=${meeting.jitsiRoomName} participant=${ticket.pid} role=${role}`
  );
  res.json({ configured: true, token: result.token, url: result.url });
});

app.post('/api/meetings/:id/host-action', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = normalizeMeetingId(req.params.id);
  const meeting = store.meetingsById.get(id);
  if (!meeting) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }

  const actor = req.authUser!;
  const actorRole = getEffectiveRole(meeting, actor.id);
  if (actorRole === 'participant') {
    res.status(403).json({ error: 'Forbidden: Host or Co-host privileges required.' });
    return;
  }

  const action = typeof req.body?.action === 'string' ? req.body.action : '';
  const targetId = typeof req.body?.targetId === 'string' ? req.body.targetId : '';
  const participants = store.getRoomParticipants(meeting.id);
  const waitingRoom = store.getWaitingRoom(meeting.id);
  const sockets = getMeetingSocketMap(meeting.id);

  switch (action) {
    case 'lock':
    case 'unlock': {
      meeting.isLocked = action === 'lock';
      store.scheduleSave();
      broadcastToRoom(meeting.id, 'meeting:updated', store.toPublicMeeting(meeting));
      break;
    }

    case 'toggleWaitingRoom': {
      meeting.waitingRoomEnabled = Boolean(req.body?.enabled);
      store.scheduleSave();
      broadcastToRoom(meeting.id, 'meeting:updated', store.toPublicMeeting(meeting));
      break;
    }

    case 'updatePermissions': {
      const incomingPerms = req.body?.permissions as Partial<MeetingPermissions> | undefined;
      if (!incomingPerms || typeof incomingPerms !== 'object') {
        res.status(400).json({ error: 'Invalid permissions payload.' });
        return;
      }
      meeting.permissions = {
        allowUnmute:
          typeof incomingPerms.allowUnmute === 'boolean'
            ? incomingPerms.allowUnmute
            : meeting.permissions.allowUnmute,
        allowVideo:
          typeof incomingPerms.allowVideo === 'boolean'
            ? incomingPerms.allowVideo
            : meeting.permissions.allowVideo,
        allowScreenShare:
          typeof incomingPerms.allowScreenShare === 'boolean'
            ? incomingPerms.allowScreenShare
            : meeting.permissions.allowScreenShare,
        allowChat:
          typeof incomingPerms.allowChat === 'boolean'
            ? incomingPerms.allowChat
            : meeting.permissions.allowChat,
        allowRename:
          typeof incomingPerms.allowRename === 'boolean'
            ? incomingPerms.allowRename
            : meeting.permissions.allowRename,
      };
      store.scheduleSave();
      broadcastToRoom(meeting.id, 'meeting:updated', store.toPublicMeeting(meeting));

      // Mid-meeting enforcement for non-privileged participants
      for (const p of participants.values()) {
        if (p.role !== 'participant') continue;
        let changed = false;
        const enforced: string[] = [];
        const muteSources: TrackSource[] = [];
        if (!meeting.permissions.allowUnmute && !p.isMuted) {
          p.isMuted = true;
          changed = true;
          enforced.push('audio');
          muteSources.push(TrackSource.MICROPHONE);
        }
        if (!meeting.permissions.allowVideo && !p.isVideoOff) {
          p.isVideoOff = true;
          changed = true;
          enforced.push('video');
          muteSources.push(TrackSource.CAMERA);
        }
        if (!meeting.permissions.allowScreenShare && p.isScreenSharing) {
          p.isScreenSharing = false;
          changed = true;
          enforced.push('screen');
          muteSources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
        }
        if (changed) {
          broadcastToRoom(meeting.id, 'participant:updated', p);
        }
        void enforceLiveKitUpdateParticipant({
          roomName: meeting.jitsiRoomName,
          participantId: p.participantId,
          role: p.role,
          canPublishAudio: meeting.permissions.allowUnmute,
          canPublishVideo: meeting.permissions.allowVideo,
          canPublishScreen: meeting.permissions.allowScreenShare,
        });
        if (muteSources.length > 0) {
          void enforceLiveKitMuteSource(meeting.jitsiRoomName, p.participantId, muteSources);
        }
        if (enforced.length > 0) {
          const targetSocket = sockets.get(p.participantId);
          if (targetSocket) {
            sendJson(targetSocket.ws, 'permissions:enforced', {
              by: actor.name,
              restricted: enforced,
            });
          }
        }
      }
      break;
    }

    case 'appointCoHost':
    case 'revokeCoHost': {
      if (actorRole !== 'host') {
        res.status(403).json({ error: 'Only the primary Host can manage Co-host roles.' });
        return;
      }
      const target = participants.get(targetId);
      if (!target) {
        res.status(404).json({ error: 'Participant not found in the meeting.' });
        return;
      }
      const coHostKey = target.userId ?? target.participantId;
      if (target.userId === meeting.hostId) {
        res.status(400).json({ error: 'Cannot modify the primary Host role.' });
        return;
      }
      if (action === 'appointCoHost') {
        if (!meeting.coHostIds.includes(coHostKey)) {
          meeting.coHostIds.push(coHostKey);
        }
        target.role = 'cohost';
      } else {
        meeting.coHostIds = meeting.coHostIds.filter(
          (idVal) => idVal !== coHostKey && idVal !== target.participantId
        );
        target.role = 'participant';
      }
      const targetSocket = sockets.get(targetId);
      if (targetSocket) {
        targetSocket.role = target.role;
      }
      const targetPrivileged = target.role === 'cohost';
      void enforceLiveKitUpdateParticipant({
        roomName: meeting.jitsiRoomName,
        participantId: target.participantId,
        role: target.role,
        canPublishAudio: targetPrivileged || meeting.permissions.allowUnmute,
        canPublishVideo: targetPrivileged || meeting.permissions.allowVideo,
        canPublishScreen: targetPrivileged || meeting.permissions.allowScreenShare,
      });
      store.scheduleSave();
      broadcastToRoom(meeting.id, 'meeting:updated', store.toPublicMeeting(meeting));
      broadcastToRoom(meeting.id, 'participant:updated', target);
      if (targetSocket) {
        sendJson(
          targetSocket.ws,
          'room:snapshot',
          buildRoomSnapshot(meeting, targetId, target.role)
        );
      }
      break;
    }

    case 'muteParticipant': {
      const target = participants.get(targetId);
      if (!target) {
        res.status(404).json({ error: 'Participant not found.' });
        return;
      }
      if (target.role === 'host' && actorRole !== 'host') {
        res.status(403).json({ error: 'Co-hosts cannot mute the primary Host.' });
        return;
      }
      target.isMuted = true;
      void enforceLiveKitMuteSource(meeting.jitsiRoomName, targetId, [TrackSource.MICROPHONE]);
      broadcastToRoom(meeting.id, 'participant:updated', target);
      const targetSocket = sockets.get(targetId);
      if (targetSocket) {
        sendJson(targetSocket.ws, 'participant:force_muted', { by: actor.name });
      }
      break;
    }

    case 'muteAll': {
      for (const p of participants.values()) {
        if (p.role === 'host' || p.participantId === actor.id) continue;
        p.isMuted = true;
        void enforceLiveKitMuteSource(meeting.jitsiRoomName, p.participantId, [
          TrackSource.MICROPHONE,
        ]);
        broadcastToRoom(meeting.id, 'participant:updated', p);
        const s = sockets.get(p.participantId);
        if (s) {
          sendJson(s.ws, 'participant:force_muted', { by: actor.name });
        }
      }
      break;
    }

    case 'removeParticipant': {
      const target = participants.get(targetId);
      if (!target) {
        res.status(404).json({ error: 'Participant not found.' });
        return;
      }
      if (target.role === 'host') {
        res.status(403).json({ error: 'Cannot remove the primary Host.' });
        return;
      }
      if (target.role === 'cohost' && actorRole !== 'host') {
        res.status(403).json({ error: 'Only the primary Host can remove a Co-host.' });
        return;
      }
      participants.delete(targetId);
      if (target.userId) {
        store.getKickedSet(meeting.id).add(target.userId);
      }
      store.getKickedSet(meeting.id).add(targetId);
      void enforceLiveKitRemoveParticipant(meeting.jitsiRoomName, targetId);
      const targetSocket = sockets.get(targetId);
      if (targetSocket) {
        sendJson(targetSocket.ws, 'participant:kicked', { by: actor.name });
        sockets.delete(targetId);
        targetSocket.ws.close(4003, 'Removed by host');
      }
      broadcastToRoom(meeting.id, 'participant:left', {
        participantId: targetId,
        name: target.name,
        reason: 'removed',
      });
      broadcastToRoom(meeting.id, 'meeting:updated', store.toPublicMeeting(meeting));
      break;
    }

    case 'admitWaiting':
    case 'denyWaiting': {
      const waiting = waitingRoom.get(targetId);
      if (!waiting) {
        res.status(404).json({ error: 'Waiting participant not found.' });
        return;
      }
      waitingRoom.delete(targetId);
      const targetSocket = sockets.get(targetId);

      if (action === 'admitWaiting') {
        if (participants.size >= meeting.maxParticipants) {
          res.status(429).json({ error: `Meeting capacity (${meeting.maxParticipants}) reached.` });
          return;
        }
        const admittedParticipant: ParticipantState = {
          participantId: waiting.participantId,
          userId: waiting.userId,
          name: waiting.name,
          avatarUrl: waiting.avatarUrl,
          role: getEffectiveRole(meeting, waiting.userId, waiting.participantId),
          isMuted: true,
          isVideoOff: false,
          isScreenSharing: false,
          isHandRaised: false,
          joinedAt: new Date().toISOString(),
          connectionQuality: 'excellent',
        };
        participants.set(waiting.participantId, admittedParticipant);
        meeting.peakParticipants = Math.max(meeting.peakParticipants, participants.size);
        store.scheduleSave();

        if (targetSocket) {
          targetSocket.admitted = true;
          targetSocket.role = admittedParticipant.role;
          sendJson(
            targetSocket.ws,
            'waiting:admitted',
            buildRoomSnapshot(meeting, waiting.participantId, admittedParticipant.role)
          );
        }
        broadcastToRoom(meeting.id, 'participant:joined', admittedParticipant, true, waiting.participantId);
        broadcastToRoom(meeting.id, 'meeting:updated', store.toPublicMeeting(meeting));
      } else {
        if (targetSocket) {
          sendJson(targetSocket.ws, 'waiting:denied', { by: actor.name });
          sockets.delete(targetId);
          targetSocket.ws.close(4003, 'Denied entry');
        }
      }

      broadcastToHosts(meeting.id, 'waiting:updated', Array.from(waitingRoom.values()));
      break;
    }

    case 'admitAllWaiting': {
      const allWaiting = Array.from(waitingRoom.values());
      for (const waiting of allWaiting) {
        if (participants.size >= meeting.maxParticipants) break;
        waitingRoom.delete(waiting.participantId);
        const admittedParticipant: ParticipantState = {
          participantId: waiting.participantId,
          userId: waiting.userId,
          name: waiting.name,
          avatarUrl: waiting.avatarUrl,
          role: getEffectiveRole(meeting, waiting.userId, waiting.participantId),
          isMuted: true,
          isVideoOff: false,
          isScreenSharing: false,
          isHandRaised: false,
          joinedAt: new Date().toISOString(),
          connectionQuality: 'excellent',
        };
        participants.set(waiting.participantId, admittedParticipant);
        const targetSocket = sockets.get(waiting.participantId);
        if (targetSocket) {
          targetSocket.admitted = true;
          targetSocket.role = admittedParticipant.role;
          sendJson(
            targetSocket.ws,
            'waiting:admitted',
            buildRoomSnapshot(meeting, waiting.participantId, admittedParticipant.role)
          );
        }
        broadcastToRoom(meeting.id, 'participant:joined', admittedParticipant, true, waiting.participantId);
      }
      meeting.peakParticipants = Math.max(meeting.peakParticipants, participants.size);
      store.scheduleSave();
      broadcastToRoom(meeting.id, 'meeting:updated', store.toPublicMeeting(meeting));
      broadcastToHosts(meeting.id, 'waiting:updated', Array.from(waitingRoom.values()));
      break;
    }

    case 'markRecorded': {
      meeting.hadRecording = true;
      store.scheduleSave();
      broadcastToRoom(meeting.id, 'meeting:updated', store.toPublicMeeting(meeting));
      break;
    }

    case 'endForAll': {
      if (actorRole !== 'host') {
        res.status(403).json({ error: 'Only the primary Host can end the meeting for everyone.' });
        return;
      }
      meeting.status = 'ended';
      meeting.endedAt = new Date().toISOString();
      store.recordHistoryForMeeting(meeting);
      void enforceLiveKitDeleteRoom(meeting.jitsiRoomName);
      broadcastToRoom(meeting.id, 'meeting:ended', { by: actor.name }, false);
      for (const s of sockets.values()) {
        s.ws.close(1000, 'Meeting ended by host');
      }
      sockets.clear();
      participants.clear();
      waitingRoom.clear();
      store.scheduleSave();
      break;
    }

    default: {
      res.status(400).json({ error: 'Unsupported host action.' });
      return;
    }
  }

  res.json({ ok: true, meeting: store.toPublicMeeting(meeting) });
});

// ==================== HTTP + WEBSOCKET SERVER ====================

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws/meeting') {
    const wsProto = request.headers['sec-websocket-protocol'] ?? '';
    const isViteDevSocket =
      !IS_PROD && (wsProto.includes('vite-hmr') || wsProto.includes('vite-ping'));
    if (!isViteDevSocket) {
      socket.destroy();
    }
    return;
  }

  const ticketToken = url.searchParams.get('ticket') ?? '';
  const ticket = verifyRoomTicket(ticketToken);
  if (!ticket) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  const meeting = store.meetingsById.get(ticket.mid);
  if (!meeting || meeting.status === 'ended') {
    socket.write('HTTP/1.1 410 Gone\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, ticket);
  });
});

wss.on('connection', (ws: WebSocket, ticket: ReturnType<typeof verifyRoomTicket>) => {
  if (!ticket) {
    ws.close(4001, 'Invalid ticket');
    return;
  }

  const meeting = store.meetingsById.get(ticket.mid);
  if (!meeting || meeting.status === 'ended') {
    ws.close(4004, 'Meeting ended');
    return;
  }

  const role = getEffectiveRole(meeting, ticket.uid, ticket.pid);
  const admitted = role === 'host' || role === 'cohost' || !meeting.waitingRoomEnabled || ticket.admitted;
  const sockets = getMeetingSocketMap(meeting.id);
  const participants = store.getRoomParticipants(meeting.id);
  const waitingRoom = store.getWaitingRoom(meeting.id);

  // Close stale socket for same participantId if reconnecting
  const existingSocket = sockets.get(ticket.pid);
  if (existingSocket && existingSocket.ws !== ws) {
    existingSocket.ws.close(1000, 'Replaced by new connection');
  }

  const meta: RoomSocketMeta = {
    ws,
    meetingId: meeting.id,
    participantId: ticket.pid,
    userId: ticket.uid,
    role,
    admitted,
  };
  sockets.set(ticket.pid, meta);

  if (admitted) {
    const participant: ParticipantState = {
      participantId: ticket.pid,
      userId: ticket.uid,
      name: ticket.name,
      avatarUrl: ticket.avatarUrl,
      role,
      isMuted: false,
      isVideoOff: false,
      isScreenSharing: false,
      isHandRaised: false,
      joinedAt: new Date().toISOString(),
      connectionQuality: 'excellent',
    };
    participants.set(ticket.pid, participant);
    meeting.peakParticipants = Math.max(meeting.peakParticipants, participants.size);
    store.scheduleSave();

    sendJson(ws, 'room:snapshot', buildRoomSnapshot(meeting, ticket.pid, role));
    broadcastToRoom(meeting.id, 'participant:joined', participant, true, ticket.pid);
    broadcastToRoom(meeting.id, 'meeting:updated', store.toPublicMeeting(meeting));
  } else {
    const waiting: WaitingParticipant = {
      participantId: ticket.pid,
      userId: ticket.uid,
      name: ticket.name,
      avatarUrl: ticket.avatarUrl,
      requestedAt: new Date().toISOString(),
    };
    waitingRoom.set(ticket.pid, waiting);
    sendJson(ws, 'waiting:queued', {
      meeting: store.toPublicMeeting(meeting),
      participantId: ticket.pid,
    });
    broadcastToHosts(meeting.id, 'waiting:updated', Array.from(waitingRoom.values()));
  }

  ws.on('message', (raw) => {
    let parsed: { event?: string; data?: Record<string, unknown> };
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }

    if (parsed.event === 'ping') {
      sendJson(ws, 'pong', { ts: parsed.data?.ts ?? Date.now() });
      return;
    }

    if (!meta.admitted) return;

    const currentMeeting = store.meetingsById.get(meta.meetingId);
    if (!currentMeeting || currentMeeting.status === 'ended') return;

    const participant = participants.get(meta.participantId);
    if (!participant) return;

    switch (parsed.event) {
      case 'participant:media': {
        const d = parsed.data ?? {};
        if (typeof d.isMuted === 'boolean') {
          if (!d.isMuted && !currentMeeting.permissions.allowUnmute && meta.role === 'participant') {
            sendJson(ws, 'participant:force_muted', { by: 'Host policy' });
            return;
          }
          participant.isMuted = d.isMuted;
        }
        if (typeof d.isVideoOff === 'boolean') {
          if (!d.isVideoOff && !currentMeeting.permissions.allowVideo && meta.role === 'participant') {
            participant.isVideoOff = true;
            sendJson(ws, 'permissions:enforced', { by: 'Host policy', restricted: ['video'] });
          } else {
            participant.isVideoOff = d.isVideoOff;
          }
        }
        if (typeof d.isScreenSharing === 'boolean') {
          if (d.isScreenSharing && !currentMeeting.permissions.allowScreenShare && meta.role === 'participant') {
            participant.isScreenSharing = false;
            sendJson(ws, 'permissions:enforced', { by: 'Host policy', restricted: ['screen'] });
          } else {
            participant.isScreenSharing = d.isScreenSharing;
          }
        }
        if (typeof d.isHandRaised === 'boolean') {
          participant.isHandRaised = d.isHandRaised;
        }
        if (d.connectionQuality === 'excellent' || d.connectionQuality === 'good' || d.connectionQuality === 'fair') {
          participant.connectionQuality = d.connectionQuality;
        }
        broadcastToRoom(meta.meetingId, 'participant:updated', participant);
        break;
      }

      case 'participant:rename': {
        if (!currentMeeting.permissions.allowRename && meta.role === 'participant') {
          sendJson(ws, 'permissions:enforced', { by: 'Host policy', restricted: ['rename'] });
          return;
        }
        const nextName = typeof parsed.data?.name === 'string' ? parsed.data.name.trim() : '';
        if (nextName.length >= 2 && nextName.length <= 64) {
          participant.name = nextName;
          broadcastToRoom(meta.meetingId, 'participant:updated', participant);
        }
        break;
      }

      case 'chat:send': {
        if (!currentMeeting.permissions.allowChat && meta.role === 'participant') {
          sendJson(ws, 'chat:blocked', { reason: 'Chat has been disabled by the host.' });
          return;
        }
        const text = typeof parsed.data?.text === 'string' ? parsed.data.text.trim() : '';
        if (!text || text.length > 1000) return;

        const recipientId =
          typeof parsed.data?.recipientId === 'string' && parsed.data.recipientId.trim()
            ? parsed.data.recipientId.trim()
            : 'everyone';

        let recipientName = 'Everyone';
        if (recipientId !== 'everyone') {
          const target = participants.get(recipientId);
          if (!target) return;
          recipientName = target.name;
        }

        const msg: ChatMessage = {
          id: crypto.randomUUID(),
          meetingId: meta.meetingId,
          senderId: participant.participantId,
          senderName: participant.name,
          senderAvatar: participant.avatarUrl,
          recipientId,
          recipientName,
          text,
          timestamp: new Date().toISOString(),
        };

        const chatList = store.getChatList(meta.meetingId);
        chatList.push(msg);
        if (chatList.length > 500) {
          chatList.splice(0, chatList.length - 500);
        }

        if (recipientId === 'everyone') {
          broadcastToRoom(meta.meetingId, 'chat:message', msg);
        } else {
          // Deliver private DM only to sender and intended recipient
          sendJson(ws, 'chat:message', msg);
          const recipientSocket = sockets.get(recipientId);
          if (recipientSocket && recipientSocket.participantId !== participant.participantId) {
            sendJson(recipientSocket.ws, 'chat:message', msg);
          }
        }
        break;
      }

      case 'reaction:send': {
        const emoji = typeof parsed.data?.emoji === 'string' ? parsed.data.emoji.slice(0, 8) : '';
        const allowedEmojis = ['👍', '👏', '❤️', '🎉', '😂', '😮', '✋'];
        if (!allowedEmojis.includes(emoji)) return;
        broadcastToRoom(meta.meetingId, 'reaction:received', {
          id: crypto.randomUUID(),
          senderId: participant.participantId,
          senderName: participant.name,
          emoji,
        });
        break;
      }
    }
  });

  ws.on('close', () => {
    const activeSocket = sockets.get(meta.participantId);
    if (activeSocket && activeSocket.ws === ws) {
      sockets.delete(meta.participantId);
    }

    if (waitingRoom.has(meta.participantId)) {
      waitingRoom.delete(meta.participantId);
      broadcastToHosts(meta.meetingId, 'waiting:updated', Array.from(waitingRoom.values()));
    }

    const leaving = participants.get(meta.participantId);
    if (leaving) {
      // Save individual history entry on leave if signed in
      const currentMeeting = store.meetingsById.get(meta.meetingId);
      if (currentMeeting && leaving.userId && currentMeeting.status === 'live') {
        const now = new Date().toISOString();
        const start = currentMeeting.startedAt ?? leaving.joinedAt;
        store.appendHistoryEntry({
          id: crypto.randomUUID(),
          userId: leaving.userId,
          meetingId: currentMeeting.id,
          title: currentMeeting.title,
          hostId: currentMeeting.hostId,
          hostName: currentMeeting.hostName,
          role: leaving.role,
          startedAt: start,
          endedAt: now,
          durationSeconds: Math.max(
            1,
            Math.round((new Date(now).getTime() - new Date(start).getTime()) / 1000)
          ),
          peakParticipants: Math.max(currentMeeting.peakParticipants, 1),
          hadRecording: currentMeeting.hadRecording,
        });
      }

      participants.delete(meta.participantId);
      broadcastToRoom(meta.meetingId, 'participant:left', {
        participantId: meta.participantId,
        name: leaving.name,
        reason: 'left',
      });
      if (currentMeeting) {
        broadcastToRoom(meta.meetingId, 'meeting:updated', store.toPublicMeeting(currentMeeting));
      }
    }
  });
});

// ==================== VITE / STATIC SERVING ====================

async function startServer() {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(hmrDisabled ? { hmr: false } : {}),
        ws: { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`ZOOMX MEETING server running on http://0.0.0.0:${PORT}`);
    logLiveKitStartupStatus();
  });
}

startServer();
