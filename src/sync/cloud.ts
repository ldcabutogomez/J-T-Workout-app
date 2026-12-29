import { readLock } from '../lib/lock';
import { callPush } from './push';
import { cleanPartnerPlan, currentPlan, type PartnerPlan } from '../engine/partnerPlan';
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

async function rpc<T>(config: CloudConfig, fn: string, body: unknown, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<T> {
  const deadline = AbortSignal.timeout(8_000);
  const response = await fetchImpl(`${config.url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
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
  signal?: AbortSignal,
): Promise<void> {
  if (!pairingMatches(code, snapshot.profileId)) throw new Error('Partner link changed on this phone.');
  // Do not send a stale invitation or revoked plan even if a tab missed its storage event.
  const current = readPartnerPlan(code, snapshot.profileId);
  const payload = snapshot.pair && (!current || !sameProposal(currentPlan(current, snapshot.updatedAt), snapshot.pair)) ? { ...snapshot, pair: undefined } : snapshot;
  await rpc<void>(config, 'push_snapshot', { p_code: code, p_device: snapshot.deviceId, p_snapshot: payload }, fetchImpl, signal);
}

/** Every valid snapshot for this pairing, including our own. Malformed entries are dropped. */
export async function pullSnapshots(
  config: CloudConfig,
  code: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<PartnerSnapshot[]> {
  const rows = await rpc<unknown>(config, 'pull_snapshots', { p_code: code }, fetchImpl, signal);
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
export function pairingMatches(code: string, profileId: string) {
  const lock = readLock();
  return !!code && !!profileId && read(KEYS.code) === code && read(KEYS.me) === profileId && (!lock || lock === profileId);
}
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

type Delivery = 'local' | 'synced' | 'accepted' | 'unavailable';
type StoredPlan = {
  granted: true; code: string; profileId: string; plan: PartnerPlan;
  published?: PartnerPlan; notice?: PlanNotice; delivery?: Delivery;
};
export const PLAN_CHANGED = 'jnt2-plan-delivery';

function storedPlan(code: string, profileId: string): StoredPlan | undefined {
  if (!readPartnerPlan(code, profileId)) return;
  try { return JSON.parse(read(KEYS.plan) ?? 'null') ?? undefined; } catch { return; }
}

export function planDelivery(code: string, profileId: string): string {
  const stored = storedPlan(code, profileId);
  if (!stored) return '';
  const { proposedAt, declinedAt, canceledAt } = stored.plan;
  const at = proposedAt ?? declinedAt ?? canceledAt ?? stored.notice?.expires;
  if (at && at <= Date.now()) return '';
  switch (stored.delivery) {
    case 'local': return 'Saved on this phone · Waiting to sync';
    case 'synced': return stored.notice ? 'Synced · Notification pending' : 'Synced';
    case 'accepted': return 'Synced · Push service accepted the notification';
    case 'unavailable': return 'Synced · Notification unavailable';
    default: return '';
  }
}

function updateDelivery(stored: StoredPlan) {
  const next = JSON.stringify(stored);
  if (read(KEYS.plan) === next) return;
  write(KEYS.plan, next);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PLAN_CHANGED));
}
function sameProposal(a: PartnerPlan, b: PartnerPlan) {
  return a.proposedAt === b.proposedAt && a.declinedAt === b.declinedAt &&
    a.canceledAt === b.canceledAt && a.proposalId === b.proposalId && a.accepted === b.accepted;
}

// A local edit is only a counterproposal if the other phone could have seen
// the previous offer. Keep the latest alert until the proposed workout time.
function planChange(stored: StoredPlan | undefined, next: PartnerPlan, other?: PartnerPlan): PlanNotice | undefined {
  if (stored && sameProposal(stored.plan, next)) return stored.notice;
  const before = stored?.published;
  const now = Date.now();
  const at = next.proposedAt || next.declinedAt || next.canceledAt || before?.proposedAt;
  if (!at || at <= now) return;
  const accepting = next.proposedAt === other?.proposedAt && !next.replaces &&
    (next.accepted || (!next.proposalId && !other?.proposalId));
  const kind = next.proposedAt
    ? accepting ? 'accept'
      : !next.replaces && ((other?.proposedAt ?? 0) > now || (before?.proposedAt ?? 0) > now) ? 'counter' : 'invite'
    : next.declinedAt ? 'decline' : 'cancel';
  const eventId = 'plan-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
  return { kind, eventId, expires: at };
}

const sending = new Set<string>();
export async function sendPlanNotice(config: CloudConfig, code: string, profileId: string, device: string,
  published: PartnerPlan | undefined, fetchImpl: typeof fetch = fetch, signal?: AbortSignal) {
  const stored = storedPlan(code, profileId);
  if (!published || !stored || !sameProposal(stored.plan, published) || !pairingMatches(code, profileId) || signal?.aborted) return;
  stored.published = cleanPartnerPlan(published);
  if (stored.delivery === 'local') stored.delivery = 'synced';
  const notice = stored.notice;
  if (notice && (notice.expires <= Date.now() || !/^plan-[0-9a-f]{24}$/.test(notice.eventId))) {
    delete stored.notice;
    stored.delivery = 'unavailable';
  }
  updateDelivery(stored);
  if (!notice || !stored.notice || sending.has(notice.eventId) || !pairingMatches(code, profileId)) return;
  sending.add(notice.eventId);
  try {
    const result = await callPush(config, { action: 'notify', code, device, kind: notice.kind, eventId: notice.eventId }, fetchImpl, signal);
    if (!['accepted', 'duplicate', 'disabled', 'limited', 'missing', 'expired'].includes(result.status ?? '')) return;
    const latest = storedPlan(code, profileId);
    if (latest?.notice?.eventId === notice.eventId && !signal?.aborted) {
      delete latest.notice;
      latest.delivery = result.status === 'accepted' || result.status === 'duplicate' ? 'accepted' : 'unavailable';
      updateDelivery(latest);
    }
  } catch { /* Same event id retries after the next successful snapshot. */ }
  finally { sending.delete(notice.eventId); }
}

export function storePartnerPlan(code: string, profileId: string, plan: PartnerPlan | undefined, other?: PartnerPlan): boolean {
  if (!code || !profileId || read(KEYS.me) !== profileId || read(KEYS.code) !== code) return false;
  const clean = cleanPartnerPlan(plan);
  if (plan && (!clean || (plan.encouragement && !clean.encouragement)
    || plan.proposedAt !== clean.proposedAt || plan.declinedAt !== clean.declinedAt || plan.canceledAt !== clean.canceledAt || plan.proposalId !== clean.proposalId)) return false;
  const stored = storedPlan(code, profileId);
  const encoded = clean ? JSON.stringify({
    granted: true, code, profileId, plan: clean, published: stored?.published, notice: planChange(stored, clean, other),
    delivery: 'local',
  }) : null;
  try {
    if (encoded === null) localStorage.removeItem(KEYS.plan);
    else localStorage.setItem(KEYS.plan, encoded);
    return localStorage.getItem(KEYS.plan) === encoded;
  } catch { return false; }
}
