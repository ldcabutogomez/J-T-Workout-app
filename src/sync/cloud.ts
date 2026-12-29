import { callPush } from './push';
import { cleanPartnerPlan, type PartnerPlan } from '../engine/partnerPlan';
import { makeAvatarThumb } from '../lib/avatar';
import type { UserProfile } from '../types';
import { parseSnapshot, snapshotBudget, type PartnerSnapshot } from '../engine/leaderboard';

/** Unambiguous alphabet (no 0/O/1/I) matching the `^[A-Z2-9]{10,32}$` check in supabase/schema.sql. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 10;
const CODE_PATTERN = /^[A-Z2-9]{10,32}$/;

export interface CloudConfig {
  url: string;
  anonKey: string;
}

export function readCloudConfig(): CloudConfig | null {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const url = env?.VITE_SUPABASE_URL?.replace(/\/+$/, '');
  const anonKey = env?.VITE_SUPABASE_ANON_KEY;
  return url && anonKey ? { url, anonKey } : null;
}

export function generatePairCode(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  // 256 % 32 === 0, so mapping a byte with % 32 is unbiased.
  return Array.from(random(CODE_LENGTH), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** Normalises what a person typed: case, spaces and dashes. Returns null if it cannot be a valid code. */
export function normalizePairCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]+/g, '');
  return CODE_PATTERN.test(code) ? code : null;
}

export const formatPairCode = (code: string) => `${code.slice(0, 5)}-${code.slice(5)}`;

/** Turns a failed response into a message a person can act on, keeping the server's own explanation. */
export function describeSyncFailure(status: number, detail: string): string {
  if (detail.includes('pairing full')) return 'That code already has two phones linked.';
  let message = '';
  let code = '';
  try {
    const parsed = JSON.parse(detail) as { message?: unknown; code?: unknown };
    message = typeof parsed.message === 'string' ? parsed.message : '';
    code = typeof parsed.code === 'string' ? parsed.code : '';
  } catch {
    message = detail.trim().slice(0, 140);
  }
  if (status === 404 || code === 'PGRST202') {
    return `The sync functions were not found on the server (${status}). Run supabase/schema.sql in your Supabase SQL editor.`;
  }
  if (status === 401 || status === 403) {
    return `The server rejected the key (${status}). Check VITE_SUPABASE_ANON_KEY in the repository variables and redeploy.`;
  }
  return `Sync failed (${status})${message ? `: ${message}` : ''}`;
}

async function rpc<T>(config: CloudConfig, fn: string, body: unknown, fetchImpl: typeof fetch): Promise<T> {
  const response = await fetchImpl(`${config.url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    // Legacy anon keys are JWTs and go in both headers. New sb_publishable_ keys are not JWTs and use apikey only.
    headers: {
      'Content-Type': 'application/json',
      apikey: config.anonKey,
      ...(config.anonKey.startsWith('eyJ') ? { Authorization: `Bearer ${config.anonKey}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(describeSyncFailure(response.status, detail));
  }
  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}

/** Create a smaller wire copy if the recap crowded out the thumbnail.
 * Never write a stale profile or upload the original photo to the feed. */
export async function fitPartnerPhoto(snapshot: PartnerSnapshot, profile: UserProfile): Promise<PartnerSnapshot> {
  const source = profile.avatar?.photo ?? profile.avatar?.thumb;
  if (profile.id !== snapshot.profileId || profile.shareLive === false || !source || snapshot.avatar?.thumb) return snapshot;
  const avatar = { color: profile.avatar?.color, thumb: '' };
  const size = new TextEncoder().encode(JSON.stringify({ ...snapshot, avatar })).length;
  const thumb = await makeAvatarThumb(source, snapshotBudget(snapshot) - size);
  return thumb ? { ...snapshot, avatar: { ...avatar, thumb } } : snapshot;
}

export async function pushSnapshot(
  config: CloudConfig,
  code: string,
  snapshot: PartnerSnapshot,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  // Recheck local consent if this request was assembled before an unlink.
  const payload = snapshot.pair && !readPartnerPlan(code, snapshot.profileId) ? { ...snapshot, pair: undefined } : snapshot;
  await rpc<void>(config, 'push_snapshot', { p_code: code, p_device: snapshot.deviceId, p_snapshot: payload }, fetchImpl);
}

/** Every valid snapshot for this pairing, including our own. Malformed entries are dropped. */
export async function pullSnapshots(
  config: CloudConfig,
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PartnerSnapshot[]> {
  const rows = await rpc<unknown>(config, 'pull_snapshots', { p_code: code }, fetchImpl);
  if (!Array.isArray(rows)) return [];
  return rows.map(parseSnapshot).filter((s): s is PartnerSnapshot => s !== null);
}

/**
 * Read-only check that the server is reachable, the key is accepted, and the sync functions exist.
 * Asks for a throwaway code nobody has used, so it returns an empty list and writes nothing.
 */
export async function testConnection(config: CloudConfig, fetchImpl: typeof fetch = fetch): Promise<void> {
  await rpc<unknown>(config, 'pull_snapshots', { p_code: generatePairCode() }, fetchImpl);
}

/** Which kind of key is configured, without exposing it. */
export function describeKey(anonKey: string): 'legacy JWT' | 'publishable' | 'unrecognized' {
  if (anonKey.startsWith('eyJ')) return 'legacy JWT';
  if (anonKey.startsWith('sb_publishable_')) return 'publishable';
  return 'unrecognized';
}

// Device-local pairing state. Deliberately outside IndexedDB and backups: a restored backup must never
// silently re-link a phone to someone's old pairing.
const KEYS = { device: 'jnt2_device_id', code: 'jnt2_pair_code', me: 'jnt2_sync_profile', plan: 'jnt2_partner_plan' } as const;

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null): void {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage blocked: sync just will not persist */ }
}

export function getDeviceId(): string {
  let id = read(KEYS.device);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
    write(KEYS.device, id);
  }
  return id;
}

export const loadPairing = () => ({ code: read(KEYS.code), profileId: read(KEYS.me) });
export const savePairing = (code: string, profileId: string) => { write(KEYS.plan, null); write('jnt2_train_together', null); write(KEYS.code, code); write(KEYS.me, profileId); };
export const saveSyncProfile = (profileId: string) => {
  if (read(KEYS.me) !== profileId) { write(KEYS.plan, null); write('jnt2_train_together', null); }
  write(KEYS.me, profileId);
};
export const clearPairing = () => {
  write(KEYS.plan, null);
  write(KEYS.code, null);
  write(KEYS.me, null);
  write('jnt2_workout_alerts', null);
  write('jnt2_train_together', null);
  write('jnt2_push_settings', null);
};

/** A new pairing or profile must opt in again. No pairing details go into profile backups. */
export function readPartnerPlan(code: string, profileId: string): PartnerPlan | undefined {
  if (!code || !profileId || read(KEYS.me) !== profileId || read(KEYS.code) !== code) return;
  try {
    const stored = JSON.parse(read(KEYS.plan) ?? 'null');
    if (stored?.granted === true && stored.code === code && stored.profileId === profileId) return cleanPartnerPlan(stored.plan);
  } catch { /* No opt-in on missing or malformed data. */ }
}

type PlanNotice = { kind: 'invite' | 'counter' | 'accept' | 'cancel' | 'decline'; eventId: string; expires: number };

function pendingPlan(code: string, profileId: string): PlanNotice | undefined {
  if (!readPartnerPlan(code, profileId)) return;
  try {
    const notice = JSON.parse(read(KEYS.plan) ?? 'null')?.notice;
    if (notice?.expires > Date.now() && /^plan-[0-9a-f]{24}$/.test(notice.eventId)) return notice;
  } catch { /* No pending alert. */ }
}

// Persist the latest change atomically with the plan. Editing a cheer must not
// lose an unsent invitation. Replacing a time while offline supersedes it.
function planChange(code: string, profileId: string, next: PartnerPlan, other?: PartnerPlan): PlanNotice | undefined {
  const before = readPartnerPlan(code, profileId);
  if (before?.proposedAt === next.proposedAt && before?.declinedAt === next.declinedAt) return pendingPlan(code, profileId);
  const now = Date.now();
  const at = next.proposedAt || next.declinedAt || before?.proposedAt;
  if (!at || at <= now) return;
  const kind = next.proposedAt
    ? next.proposedAt === other?.proposedAt ? 'accept'
      : (other?.proposedAt ?? 0) > now || (before?.proposedAt ?? 0) > now ? 'counter' : 'invite'
    : next.declinedAt && next.declinedAt !== before?.proposedAt ? 'decline' : 'cancel';
  const eventId = 'plan-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
  return { kind, eventId, expires: Math.min(now + 3_600_000, at) };
}

const sending = new Set<string>();
export async function sendPlanNotice(config: CloudConfig, code: string, profileId: string, device: string,
  published: PartnerPlan | undefined, fetchImpl: typeof fetch = fetch) {
  const notice = pendingPlan(code, profileId);
  const current = readPartnerPlan(code, profileId);
  if (!notice || !published || !current || current.proposedAt !== published.proposedAt ||
      current.declinedAt !== published.declinedAt || sending.has(notice.eventId)) return;
  sending.add(notice.eventId);
  try {
    const result = await callPush(config, { action: 'notify', code, device, kind: notice.kind, eventId: notice.eventId }, fetchImpl);
    if (!['accepted', 'duplicate', 'disabled', 'limited', 'missing', 'expired'].includes(result.status ?? '')) return;
    const stored = JSON.parse(read(KEYS.plan) ?? 'null');
    if (stored?.notice?.eventId === notice.eventId) {
      delete stored.notice;
      write(KEYS.plan, JSON.stringify(stored));
    }
  } catch { /* Same event id retries after the next successful snapshot. */ }
  finally { sending.delete(notice.eventId); }
}

export function storePartnerPlan(code: string, profileId: string, plan: PartnerPlan | undefined, other?: PartnerPlan): boolean {
  if (!code || !profileId || read(KEYS.me) !== profileId || read(KEYS.code) !== code) return false;
  const clean = cleanPartnerPlan(plan);
  if (plan && (!clean || (plan.encouragement && !clean.encouragement)
    || plan.proposedAt !== clean.proposedAt || plan.declinedAt !== clean.declinedAt)) return false;
  const encoded = clean ? JSON.stringify({ granted: true, code, profileId, plan: clean, notice: planChange(code, profileId, clean, other) }) : null;
  try {
    if (encoded === null) localStorage.removeItem(KEYS.plan);
    else localStorage.setItem(KEYS.plan, encoded);
    return localStorage.getItem(KEYS.plan) === encoded;
  } catch { return false; }
}
