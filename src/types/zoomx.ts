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

export interface User {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  createdAt: string;
}

export interface Meeting {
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

export interface MeetingHistoryEntry {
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

export interface VirtualBackgroundOption {
  id: 'none' | 'blur' | 'office' | 'studio' | 'library';
  label: string;
  imageUrl: string | null;
}

export const VIRTUAL_BACKGROUNDS: VirtualBackgroundOption[] = [
  { id: 'none', label: 'None', imageUrl: null },
  { id: 'blur', label: 'Soft Blur', imageUrl: null },
  {
    id: 'office',
    label: 'Skyline Office',
    imageUrl: '/src/assets/images/bg_modern_office_1796398029005.jpg',
  },
  {
    id: 'studio',
    label: 'Navy Studio',
    imageUrl: '/src/assets/images/bg_navy_studio_1796398029806.jpg',
  },
  {
    id: 'library',
    label: 'Nordic Study',
    imageUrl: '/src/assets/images/bg_nordic_library_1796398029748.jpg',
  },
];

export interface PreJoinMediaConfig {
  audioMuted: boolean;
  videoMuted: boolean;
  noiseSuppression: boolean;
  audioInputId: string;
  videoInputId: string;
  audioOutputId: string;
  facingMode: 'user' | 'environment';
  virtualBackground: VirtualBackgroundOption['id'];
}

export interface ActiveSessionState {
  ticket: string;
  participantId: string;
  role: ParticipantRole;
  admitted: boolean;
  livekitConfigured?: boolean;
  meeting: Meeting;
  displayName: string;
  mediaConfig: PreJoinMediaConfig;
}
