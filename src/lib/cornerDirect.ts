/** One-way sync to a lifter's private Corner host. Never use the partner backend. */
import type { RunSession, WorkoutSession } from '../types';

const encoder = new TextEncoder();
function hex(data: ArrayBuffer) {
  return Array.from(new Uint8Array(data), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
async function digest(text: string) {
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}
function fingerprint(kind: string, id: string) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('Invalid identifier');
  return digest('Corner JT v1 ' + kind + ' ' + id);
}
export function ownerFor(profile: string) {
  return fingerprint('profile', profile);
}

export function parseInvite(value: string) {
  const parts = value.trim().split('|');
  if (parts.length !== 3 || parts[0] !== 'Corner1' || !/^[0-9a-f]{64}$/.test(parts[2])) return null;
  const origin = parts[1];
  // Production is HTTPS to a private Serve hostname. Loopback is only for local tests.
  const testHost = location.hostname === 'localhost' && /^https:\/\/127\.0\.0\.1:\d+$/.test(origin);
  if (!testHost && !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net(?::\d{1,5})?$/.test(origin)) return null;
  try {
    if (new URL(origin).origin !== origin) return null;
  } catch {
    return null;
  }
  return { origin, code: parts[2] };
}

interface Device {
  owner: string;
  origin: string;
  key: CryptoKey;
  id: string;
  sent: Record<string, string>;
  at?: number;
  paused?: boolean;
  revoked?: boolean;
}
export type DeviceView = Pick<Device, 'origin' | 'at' | 'paused' | 'revoked'>;
const STORE = 'connection';

// A separate database keeps the non-exportable signing key out of app backups.
function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('JT_Corner_device', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export async function connection(owner: string, update?: (device?: Device) => Device | undefined) {
  const db = await database();
  try {
    return await new Promise<Device | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, update ? 'readwrite' : 'readonly');
      const store = tx.objectStore(STORE);
      const request = store.get(owner);
      let result: Device | undefined;
      request.onsuccess = () => {
        result = request.result;
        if (update) {
          result = update(result);
          if (result) store.put(result, owner);
          else store.delete(owner);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function clearCornerDevices() {
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase('JT_Corner_device');
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(Error('Close other J&T tabs and retry.'));
  });
}
export class CornerError extends Error {
  constructor(public status: number) {
    super('Corner transfer interrupted');
  }
}
async function post(origin: string, path: string, body: string, proof?: string) {
  const ctrl = new AbortController();
  const timeout = window.setTimeout(() => ctrl.abort(), 30000);
  try {
    const response = await fetch(origin + '/api/jt/device/' + path, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      mode: 'cors',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
      body,
      headers: { 'Content-Type': 'application/json', ...(proof ? { 'X-Corner-Proof': proof } : {}) },
    });
    if (!response.ok) throw new CornerError(response.status);
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

export async function pair(profile: string, invite: NonNullable<ReturnType<typeof parseInvite>>) {
  const owner = await ownerFor(profile);
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicKey = hex(await crypto.subtle.exportKey('raw', keys.publicKey));
  const device: Device = { owner, origin: invite.origin, key: keys.privateKey, id: publicKey, sent: {} };
  const reply = await post(device.origin, 'pair', JSON.stringify({ owner, code: invite.code, public: publicKey }));
  if (reply.ok !== true) throw new CornerError(401);
  await connection(owner, () => device);
}

export async function selectHistory(profile: string, history: WorkoutSession[], runs: RunSession[]) {
  const owner = await ownerFor(profile);
  const sessions = [];
  let invalid = 0;
  for (const w of history) {
    if (
      w.profileId !== profile ||
      !w.completedTime ||
      w.isDemo ||
      w.isSkipped ||
      w.isEditingCompleted ||
      (w.status !== 'completed' && w.status !== 'partial')
    )
      continue;
    if (typeof w.sessionId !== 'string' || !w.sessionId.trim()) {
      invalid++;
      continue;
    }
    const sets = w.exercises.flatMap((ex) =>
      ex.sets
        .filter((s) => s.completed === true)
        .map((s) => ({
          exercise: ex.exerciseName,
          notation: ex.loadNotation ?? 'unspecified',
          weight: s.load,
          reps: s.actualReps,
          unit: s.unit,
          rir: s.rir ?? null,
          stamp: s.timestamp ?? null,
          type: s.type,
        })),
    );
    if (sets.length)
      sessions.push({
        id: await fingerprint(owner, w.sessionId),
        started: w.startTime,
        finished: w.completedTime,
        updated: w.updatedTime,
        elapsed: w.timer?.runningSince === null ? w.timer.accumulatedMs : null,
        week: w.week,
        day: w.day,
        partial: w.status === 'partial',
        custom: w.workoutKind === 'custom',
        sets,
      });
  }
  const running = await Promise.all(
    runs
      .filter((r) => {
        if (r.profileId !== profile) return false;
        if (typeof r.runId === 'string' && r.runId.trim()) return true;
        invalid++;
        return false;
      })
      .map(async (r) => ({
        id: await fingerprint(owner, 'run:' + r.runId),
        started: r.startTime,
        updated: r.updatedTime,
        durationSeconds: r.durationSeconds,
        distanceMeters: r.distanceMeters,
        runType: r.runType,
        effort: r.effort ?? null,
      })),
  );
  return { owner, sessions, runs: running, invalid };
}
type Selected = Awaited<ReturnType<typeof selectHistory>>;
type Item = Selected['sessions'][number] | Selected['runs'][number];

async function send(d: Device, items: Item[]) {
  const body = JSON.stringify({
    owner: d.owner,
    auto: true,
    sessions: items.filter((i) => 'sets' in i),
    runs: items.filter((i) => !('sets' in i)),
  });
  // Split before transmission, including multi-byte exercise names.
  if (encoder.encode(body).byteLength > 2 * 1024 * 1024) throw new CornerError(413);
  const proof = Date.now() + '.' + hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
  const bytes = encoder.encode('Corner-v1\n' + d.origin + '\n' + proof + '\n' + body);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, d.key, bytes);
  const response = await post(d.origin, 'push', body, proof + '.' + hex(sig));
  if (response.added + response.updated + response.unchanged + response.older !== items.length)
    throw new Error('Missing confirmation');
  return response;
}

// Saved history doubles as a durable queue. Only acknowledge a batch after commit.
// A bad record cannot block the rest of a large backfill.
export async function transfer(
  device: Device,
  data: Selected,
  active: () => boolean,
  progress: (n: number) => void,
  force = false,
) {
  const all: Item[] = [...data.sessions, ...data.runs].sort((a, b) => b.started - a.started);
  const hashes: Record<string, string> = {};
  for (const item of all) hashes[item.id] = await digest(JSON.stringify(item));
  const pending = all.filter((i) => force || device.sent[i.id] !== hashes[i.id]);
  const summary = { count: all.length, older: 0, failed: data.invalid, pending: 0, confirmed: false };
  async function batch(items: Item[]): Promise<void> {
    if (!active() || document.hidden) throw new Error('Interrupted');
    const current = await connection(device.owner);
    if (!current || current.id !== device.id || current.paused || current.revoked || !active())
      throw new Error('Paused');
    let result;
    try {
      result = await send(current, items);
    } catch (err) {
      if (!(err instanceof CornerError) || ![409, 413, 422].includes(err.status)) throw err;
      if (items.length < 2) {
        summary.failed += items.length;
        return;
      }
      const mid = Math.floor(items.length / 2);
      await batch(items.slice(0, mid));
      await batch(items.slice(mid));
      return;
    }
    summary.confirmed = true;
    summary.pending = result.pending;
    summary.older += result.older;
    await connection(device.owner, (d) => {
      if (!d || d.id !== device.id) return d;
      for (const item of items) d.sent[item.id] = hashes[item.id];
      return { ...d, at: Date.now() };
    });
  }
  if (!pending.length && (force || !device.at || Date.now() - device.at > 300000)) await batch([]);
  for (let i = 0; i < pending.length; i += 40) {
    const part = pending.slice(i, i + 40);
    await batch(part);
    progress(pending.length - i - part.length + summary.failed);
  }
  return summary;
}
