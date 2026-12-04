export type MeetingStatus = 'scheduled' | 'live' | 'ended';
export type ParticipantRole = 'host' | 'cohost' | 'participant';
export type ConnectionQuality = 'excellent' | 'good' | 'fair';

export interface MeetingPermissions {
  allowUnmute: boolean;
  allowVideo: boolean;
  allowScreenShare: boolean;
  allowChat: boolean;
  allowRename: boolean;
}

export interface UserRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  createdAt: string;
}

export interface MeetingRecord {
  id: string;
  jitsiRoomName: string;
  title: string;
  hostId: string;
  hostName: string;
  passwordHash: string | null;
  waitingRoomEnabled: boolean;
  isLocked: boolean;
  status: MeetingStatus;
  scheduledAt: string | null;
  durationMinutes: number;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  coHostIds: string[];
  permissions: MeetingPermissions;
  maxParticipants: number;
  peakParticipants: number;
  hadRecording: boolean;
}

export interface PublicMeeting {
  id: string;
  jitsiRoomName: string;
  title: string;
  hostId: string;
  hostName: string;
  hasPassword: boolean;
  waitingRoomEnabled: boolean;
  isLocked: boolean;
  status: MeetingStatus;
  scheduledAt: string | null;
  durationMinutes: number;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  coHostIds: string[];
  permissions: MeetingPermissions;
  maxParticipants: number;
  peakParticipants: number;
  participantCount: number;
  hadRecording: boolean;
}

export interface ParticipantState {
  participantId: string;
  userId: string | null;
  name: string;
  avatarUrl: string | null;
  role: ParticipantRole;
  isMuted: boolean;
  isVideoOff: boolean;
  isScreenSharing: boolean;
  isHandRaised: boolean;
  joinedAt: string;
  connectionQuality: ConnectionQuality;
}

export interface WaitingParticipant {
  participantId: string;
  userId: string | null;
  name: string;
  avatarUrl: string | null;
  requestedAt: string;
}

export interface ChatMessage {
  id: string;
  meetingId: string;
  senderId: string;
  senderName: string;
  senderAvatar: string | null;
  recipientId: string;
  recipientName: string;
  text: string;
  timestamp: string;
}

export interface MeetingHistoryRecord {
  id: string;
  userId: string;
  meetingId: string;
  title: string;
  hostId: string;
  hostName: string;
  role: ParticipantRole;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  peakParticipants: number;
  hadRecording: boolean;
}

export interface PersistedDatabase {
  users: UserRecord[];
  meetings: MeetingRecord[];
  history: MeetingHistoryRecord[];
}
