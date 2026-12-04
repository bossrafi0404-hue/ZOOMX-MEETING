import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import type { ParticipantRole } from './types.ts';

export interface LiveKitConfig {
  url: string;
  apiKey: string;
  apiSecret: string;
}

function cleanEnv(val: string | undefined): string {
  if (!val) return '';
  return val.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

export function maskApiKey(apiKey: string): string {
  if (apiKey.length <= 6) return '***';
  return `${apiKey.slice(0, 6)}...(${apiKey.length} chars)`;
}

export function getLiveKitConfig(): LiveKitConfig | null {
  const url = cleanEnv(process.env.LIVEKIT_URL);
  const apiKey = cleanEnv(process.env.LIVEKIT_API_KEY);
  const apiSecret = cleanEnv(process.env.LIVEKIT_API_SECRET);

  if (!url || !apiKey || !apiSecret) {
    return null;
  }
  return { url, apiKey, apiSecret };
}

export function isLiveKitConfigured(): boolean {
  return getLiveKitConfig() !== null;
}

export function logLiveKitStartupStatus(): void {
  const url = cleanEnv(process.env.LIVEKIT_URL);
  const apiKey = cleanEnv(process.env.LIVEKIT_API_KEY);
  const apiSecret = cleanEnv(process.env.LIVEKIT_API_SECRET);

  if (!url || !apiKey || !apiSecret) {
    console.warn(
      `[LiveKit] Disabled — missing server env vars: url=${Boolean(url)} apiKey=${Boolean(
        apiKey
      )} apiSecret=${Boolean(apiSecret)}`
    );
    return;
  }

  console.log(
    `[LiveKit] Configured — wsUrl=${toWsClientUrl(url)} apiKey=${maskApiKey(
      apiKey
    )} secretPresent=true`
  );
}

function toHttpRoomServiceUrl(rawUrl: string): string {
  const trimmed = rawUrl.replace(/\/+$/, '');
  if (trimmed.startsWith('wss://')) {
    return `https://${trimmed.slice(6)}`;
  }
  if (trimmed.startsWith('ws://')) {
    return `http://${trimmed.slice(5)}`;
  }
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

function toWsClientUrl(rawUrl: string): string {
  const trimmed = rawUrl.replace(/\/+$/, '');
  if (trimmed.startsWith('https://')) {
    return `wss://${trimmed.slice(8)}`;
  }
  if (trimmed.startsWith('http://')) {
    return `ws://${trimmed.slice(7)}`;
  }
  if (!trimmed.startsWith('wss://') && !trimmed.startsWith('ws://')) {
    return `wss://${trimmed}`;
  }
  return trimmed;
}

function buildPublishSources(params: {
  canPublishAudio: boolean;
  canPublishVideo: boolean;
  canPublishScreen: boolean;
}): TrackSource[] {
  const sources: TrackSource[] = [];
  if (params.canPublishAudio) {
    sources.push(TrackSource.MICROPHONE);
  }
  if (params.canPublishVideo) {
    sources.push(TrackSource.CAMERA);
  }
  if (params.canPublishScreen) {
    sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  }
  return sources;
}

export async function validateLiveKitTokenWithServer(
  wsOrHttpUrl: string,
  token: string,
  meta?: { roomName?: string; participantId?: string }
): Promise<{ ok: true } | { ok: false; status?: number; reason: string }> {
  const cfg = getLiveKitConfig();
  const keyMasked = cfg ? maskApiKey(cfg.apiKey) : 'unset';
  const httpBase = toHttpRoomServiceUrl(wsOrHttpUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      `${httpBase}/rtc/validate?access_token=${encodeURIComponent(token)}`,
      { signal: controller.signal }
    );
    if (res.ok) {
      return { ok: true };
    }
    const bodyText = (await res.text().catch(() => '')).trim();
    if (res.status === 401 || res.status === 403 || res.status === 400) {
      const reason = `LiveKit server (${httpBase}) rejected token (${res.status}: ${
        bodyText || 'Unauthorized / NotAllowed'
      }). Ensure LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET belong to the same LiveKit project.`;
      console.error(
        `[LiveKit] Token validation failed: status=${res.status} body="${bodyText}" server=${httpBase} apiKey=${keyMasked} room=${
          meta?.roomName ?? 'unknown'
        } participant=${meta?.participantId ?? 'unknown'}`
      );
      return {
        ok: false,
        status: res.status,
        reason,
      };
    }
    console.warn(
      `[LiveKit] /rtc/validate returned unexpected status=${res.status} body="${bodyText}" server=${httpBase}`
    );
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    console.error(
      `[LiveKit] Failed reaching ${httpBase}/rtc/validate: ${msg} apiKey=${keyMasked} room=${
        meta?.roomName ?? 'unknown'
      }`
    );
    if (msg.includes('abort')) {
      return {
        ok: false,
        reason: `Timed out reaching LiveKit server at ${httpBase}. Verify LIVEKIT_URL is reachable.`,
      };
    }
    return {
      ok: false,
      reason: `Unable to reach LiveKit server (${httpBase}): ${msg}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function createLiveKitParticipantToken(params: {
  roomName: string;
  participantId: string;
  displayName: string;
  role: ParticipantRole;
  canPublishAudio: boolean;
  canPublishVideo: boolean;
  canPublishScreen: boolean;
}): Promise<{ token: string; url: string } | null> {
  const cfg = getLiveKitConfig();
  if (!cfg) {
    console.warn(
      `[LiveKit] Cannot mint token for room=${params.roomName} participant=${params.participantId}: LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET not configured.`
    );
    return null;
  }

  const isPrivileged = params.role === 'host' || params.role === 'cohost';
  const canPublishSources = buildPublishSources(params);

  const at = new AccessToken(cfg.apiKey, cfg.apiSecret, {
    identity: params.participantId,
    name: params.displayName,
    metadata: JSON.stringify({ role: params.role }),
    ttl: '12h',
  });

  at.addGrant({
    room: params.roomName,
    roomJoin: true,
    canPublish: canPublishSources.length > 0,
    canPublishSources,
    canSubscribe: true,
    canPublishData: true,
    roomAdmin: isPrivileged,
    roomRecord: params.role === 'host',
  });

  const token = await at.toJwt();
  return { token, url: toWsClientUrl(cfg.url) };
}

export async function enforceLiveKitUpdateParticipant(params: {
  roomName: string;
  participantId: string;
  role: ParticipantRole;
  canPublishAudio: boolean;
  canPublishVideo: boolean;
  canPublishScreen: boolean;
}): Promise<void> {
  const cfg = getLiveKitConfig();
  if (!cfg) return;
  try {
    const client = new RoomServiceClient(
      toHttpRoomServiceUrl(cfg.url),
      cfg.apiKey,
      cfg.apiSecret
    );
    const canPublishSources = buildPublishSources(params);
    await client.updateParticipant(params.roomName, params.participantId, {
      metadata: JSON.stringify({ role: params.role }),
      permission: {
        canSubscribe: true,
        canPublish: canPublishSources.length > 0,
        canPublishData: true,
        canPublishSources,
      },
    });
  } catch {
    // Participant may not be connected to LiveKit SFU yet
  }
}

export async function enforceLiveKitMuteSource(
  roomName: string,
  participantId: string,
  sources: TrackSource[]
): Promise<void> {
  const cfg = getLiveKitConfig();
  if (!cfg || sources.length === 0) return;
  try {
    const client = new RoomServiceClient(
      toHttpRoomServiceUrl(cfg.url),
      cfg.apiKey,
      cfg.apiSecret
    );
    const info = await client.getParticipant(roomName, participantId);
    for (const track of info.tracks) {
      if (sources.includes(track.source) && !track.muted) {
        await client.mutePublishedTrack(roomName, participantId, track.sid, true).catch(() => {});
      }
    }
  } catch {
    // Participant or track may not be active in LiveKit SFU
  }
}

export async function enforceLiveKitRemoveParticipant(
  roomName: string,
  participantId: string
): Promise<void> {
  const cfg = getLiveKitConfig();
  if (!cfg) return;
  try {
    const client = new RoomServiceClient(
      toHttpRoomServiceUrl(cfg.url),
      cfg.apiKey,
      cfg.apiSecret
    );
    await client.removeParticipant(roomName, participantId);
  } catch {
    // Participant may already have disconnected from LiveKit SFU
  }
}

export async function enforceLiveKitDeleteRoom(roomName: string): Promise<void> {
  const cfg = getLiveKitConfig();
  if (!cfg) return;
  try {
    const client = new RoomServiceClient(
      toHttpRoomServiceUrl(cfg.url),
      cfg.apiKey,
      cfg.apiSecret
    );
    await client.deleteRoom(roomName);
  } catch {
    // Room may already be closed
  }
}
