import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { store } from './store.ts';
import type { UserRecord } from './types.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : EPHEMERAL_SECRET;
}

export const SESSION_COOKIE_NAME = 'zoomx_session';
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface SessionPayload {
  uid: string;
  exp: number;
}

export interface RoomTicketPayload {
  mid: string;
  pid: string;
  uid: string | null;
  name: string;
  avatarUrl: string | null;
  role: 'host' | 'cohost' | 'participant';
  admitted: boolean;
  exp: number;
}

function signPayload(payloadObj: object): string {
  const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedToken<T>(token: string): T | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T & {
      exp?: number;
    };
    if (typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function createSessionToken(userId: string): string {
  const payload: SessionPayload = {
    uid: userId,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  return signPayload(payload);
}

export function verifySessionToken(token: string): SessionPayload | null {
  return verifySignedToken<SessionPayload>(token);
}

export function createRoomTicket(payload: Omit<RoomTicketPayload, 'exp'>): string {
  return signPayload({
    ...payload,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  });
}

export function verifyRoomTicket(token: string): RoomTicketPayload | null {
  return verifySignedToken<RoomTicketPayload>(token);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    (req.headers.origin?.startsWith('https://') ?? false);

  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(TOKEN_TTL_MS / 1000)}`,
  ];

  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    (req.headers.origin?.startsWith('https://') ?? false);

  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function extractUserFromRequest(req: Request): { user: UserRecord | null; token: string | null } {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    token = cookies[SESSION_COOKIE_NAME] ?? null;
  }

  if (!token) return { user: null, token: null };
  const payload = verifySessionToken(token);
  if (!payload) return { user: null, token: null };
  const user = store.usersById.get(payload.uid) ?? null;
  return { user, token: user ? token : null };
}

export interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
  authToken?: string;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  // Enforce custom header on cookie-authenticated mutations
  if (req.method !== 'GET' && !req.headers.authorization) {
    if (req.headers['x-requested-with'] !== 'ZOOMX') {
      res.status(403).json({ error: 'Missing required request verification header.' });
      return;
    }
  }

  const { user, token } = extractUserFromRequest(req);
  if (!user || !token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  req.authUser = user;
  req.authToken = token;
  next();
}

export function isValidAvatarDataUrl(avatarUrl: unknown): avatarUrl is string {
  if (typeof avatarUrl !== 'string') return false;
  if (avatarUrl.length > 500_000) return false;
  return /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(avatarUrl);
}
