import { readLock } from '../lib/lock';
import type { CloudConfig } from './cloud';

/** A Supabase Auth session. Device-local, outside IndexedDB and backups, like the pairing code. */
export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  /** ms epoch when the access token expires. */
  expiresAt: number;
  userId: string;
  email?: string;
}

export const SESSION_KEY = 'jnt2_auth_session';
const PENDING_KEY = 'jnt2_pending_activity_signin';
const REFRESH_MARGIN_MS = 60_000;

function decodeJwt(token: string): Record<string, unknown> | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const padded = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
    return JSON.parse(atob(padded)) as Record<string, unknown>;
  } catch { return null; }
}

/** Builds a session from a token response, or null when it is not a usable one. */
export function sessionFromTokens(accessToken: unknown, refreshToken: unknown, expiresInSec: unknown, now: number): AuthSession | null {
  if (typeof accessToken !== 'string' || typeof refreshToken !== 'string') return null;
  const claims = decodeJwt(accessToken);
  const userId = typeof claims?.sub === 'string' ? claims.sub : null;
  if (!userId) return null;
  const seconds = Number(expiresInSec);
  return {
    accessToken, refreshToken, userId,
    email: typeof claims?.email === 'string' ? claims.email : undefined,
    expiresAt: now + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000,
  };
}

/** Reads the session a magic-link redirect leaves in the URL hash (`#access_token=...`). */
export function parseAuthHash(hash: string, now: number): { session: AuthSession | null; error: string | null } {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const error = params.get('error_description') ?? params.get('error');
  if (error) return { session: null, error: error.replace(/\+/g, ' ') };
  const session = sessionFromTokens(params.get('access_token'), params.get('refresh_token'), params.get('expires_in'), now);
  return { session, error: null };
}

/** A legacy session belongs only to the lifter already using this phone at startup.
 * Never assign it to somebody selected later in the profile chooser. */
export type ActivityLogin = { profileId: string; session: AuthSession };

export function loadLogin(): ActivityLogin | null {
  try {
    const profileId = readLock();
    const raw = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as (Partial<AuthSession> & { profileId?: unknown }) | null;
    if (!raw || typeof raw.accessToken !== 'string' || typeof raw.refreshToken !== 'string' || typeof raw.userId !== 'string' || !raw.userId || !Number.isFinite(raw.expiresAt)) return null;
    const legacy = raw.profileId === undefined;
    const owner = legacy ? localStorage.getItem('jnt2_sync_profile') : raw.profileId;
    if (!profileId || (legacy ? owner !== null && owner !== profileId : owner !== profileId)) {
      // In particular, don't let automatic locking of a single profile claim
      // this login on the next page load.
      saveLogin(null);
      return null;
    }
    const login = { profileId, session: raw as AuthSession };
    if (legacy) saveLogin(login);
    return login;
  } catch { return null; }
}

export function saveLogin(login: ActivityLogin | null): void {
  try {
    if (login) localStorage.setItem(SESSION_KEY, JSON.stringify({ ...login.session, profileId: login.profileId }));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* signed in for this visit only */ }
}

export function pendingSignIn(profileId?: string, email?: string): void {
  try {
    if (profileId && email) localStorage.setItem(PENDING_KEY, JSON.stringify({ profileId, email: email.trim().toLowerCase() }));
    else localStorage.removeItem(PENDING_KEY);
  } catch { /* Entering the code in the original app still works. */ }
}

/** A link may have been opened after a different lifter took over the phone. */
export function consumeAuthRedirect(now = Date.now()): string | null {
  if (typeof location === 'undefined' || !/access_token=|error_description=|error=/.test(location.hash)) return null;
  const { session, error } = parseAuthHash(location.hash, now);
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* no history API */ }
  if (!session) return error;
  const profileId = readLock();
  try {
    const pending = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null');
    if (profileId && session.email && pending?.profileId === profileId && pending.email === session.email.trim().toLowerCase()) {
      saveLogin({ profileId, session });
      pendingSignIn();
      return null;
    }
  } catch { /* mismatched or unavailable device state */ }
  return 'Enter your email code in Activity on the phone that requested it.';
}

function headers(config: CloudConfig, token?: string): Record<string, string> {
  return { 'Content-Type': 'application/json', apikey: config.anonKey, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/** Emails a sign-in link. Creates the account on first use. */
export async function sendMagicLink(config: CloudConfig, email: string, redirectTo: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(`${config.url}/auth/v1/otp?redirect_to=${encodeURIComponent(redirectTo)}`, {
      method: 'POST', headers: headers(config), body: JSON.stringify({ email, create_user: true }), signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    if ((e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError') throw new Error('Sending took too long. The email service may be misconfigured. Check Supabase Authentication, SMTP settings and logs.');
    throw e;
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    let message = '';
    let code = '';
    try {
      const body = JSON.parse(detail) as { msg?: string; message?: string; error_code?: string };
      message = String(body.msg ?? body.message ?? '');
      code = String(body.error_code ?? '');
    } catch { /* raw */ }
    // Supabase uses 429 for several different limits (hourly email cap, per-address cooldown, per-IP). Say which one it was.
    if (response.status === 429) throw new Error(`Too many requests${code ? ` (${code})` : ''}${message ? `: ${message}` : '. Wait a minute and try again.'}`);
    throw new Error(`Could not send the link (${response.status})${message ? `: ${message}` : ''}`);
  }
}

/** Signs in with the 6 to 8 digit code from the sign-in email, so the installed app never has to open a browser. */
export async function verifyEmailCode(config: CloudConfig, email: string, code: string, now = Date.now(), fetchImpl: typeof fetch = fetch): Promise<AuthSession> {
  const response = await fetchImpl(`${config.url}/auth/v1/verify`, {
    method: 'POST', headers: headers(config), body: JSON.stringify({ type: 'email', email, token: code.replace(/\s+/g, '') }),
  });
  if (!response.ok) throw new Error(response.status === 400 || response.status === 401 || response.status === 403 ? 'That code is wrong or expired. Request a new one.' : `Could not verify the code (${response.status}).`);
  const body = await response.json() as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };
  const session = sessionFromTokens(body.access_token, body.refresh_token, body.expires_in, now);
  if (!session) throw new Error('Sign-in did not return a session.');
  return session;
}

/** The session, refreshed when it is about to expire. Null when signed out or the refresh was refused. */
export async function freshSession(config: CloudConfig, session: AuthSession, now = Date.now(), fetchImpl: typeof fetch = fetch): Promise<AuthSession | null> {
  if (session.expiresAt - now > REFRESH_MARGIN_MS) return session;
  const response = await fetchImpl(`${config.url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST', headers: headers(config), body: JSON.stringify({ refresh_token: session.refreshToken }), signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 400 || response.status === 401) return null;
  if (!response.ok) throw new Error(`Could not refresh the sign-in (${response.status}).`);
  const body = await response.json() as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };
  return sessionFromTokens(body.access_token, body.refresh_token, body.expires_in, now);
}
