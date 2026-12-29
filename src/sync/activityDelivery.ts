import { clampWrap, parseActivitySummary } from '../engine/activity';
import type { PublishItem } from './community';

// A backup or a different login must never authorize a public upload.
// Store only the approved public summary, never tokens, notes or set logs.
const PREFIX = 'jnt2_activity_delivery_';
export function deliveryKey(server: string, profileId: string, userId: string) {
  return PREFIX + JSON.stringify([server, profileId, userId]);
}

type Choice = { state: 'private' | 'unconfirmed' } | { state: 'posted'; wrap?: string };
export type PendingPost = {
  state: 'pending' | 'failed';
  request: string;
  item: PublishItem;
  previous?: Choice;
};
export type Delivery = Choice | PendingPost | { state: 'removing'; request: string };
export type Deliveries = Record<string, Delivery>;

function savedChoice(value?: Delivery): Choice | undefined {
  if (value?.state === 'private' || value?.state === 'unconfirmed') return { state: value.state };
  if (value?.state === 'posted') {
    return { state: 'posted', wrap: typeof value.wrap === 'string' ? clampWrap(value.wrap) : '' };
  }
}

function validTime(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && Number.isFinite(new Date(value).getTime());
}

export function requestId() {
  return globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
}

export function readDeliveries(key: string): Deliveries {
  const result: Deliveries = {};
  try {
    const entries = JSON.parse(localStorage.getItem(key) ?? '{}');
    for (const [id, entry] of Object.entries(entries as Deliveries)) {
      if (!/^[wr]:./.test(id) || !entry || typeof entry !== 'object') continue;
      const choice = savedChoice(entry);
      if (choice) { result[id] = choice; continue; }
      if (!('request' in entry) || typeof entry.request !== 'string' || !entry.request) continue;
      const { state, request } = entry;
      if (state === 'removing') { result[id] = { state, request }; continue; }
      if (state !== 'pending' && state !== 'failed') continue;
      const summary = parseActivitySummary(entry.item?.summary);
      if (!summary || id !== entry.item.sourceId || summary.kind !== entry.item.kind ||
          summary.kind[0] !== id[0] || !validTime(entry.item.createdAt)) continue;
      result[id] = {
        state, request, previous: savedChoice(entry.previous),
        item: { kind: summary.kind, sourceId: id, summary, createdAt: entry.item.createdAt },
      };
    }
  } catch { /* An unreadable record confers no permission to post. */ }
  return result;
}

export function writeDeliveries(key: string, deliveries: Deliveries) {
  try {
    const value = JSON.stringify(deliveries);
    localStorage.setItem(key, value);
    return localStorage.getItem(key) === value;
  } catch { return false; }
}

// Local history can be deleted while signed out. Do not resurrect queued
// posts the next time the same lifter signs in.
export function cancelDeletedActivity(profileId: string, id: string) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      let scope;
      try { scope = JSON.parse(key.slice(PREFIX.length)); } catch { continue; }
      if (scope?.[1] !== profileId) continue;
      const rows = readDeliveries(key);
      if (rows[id] && 'item' in rows[id]) {
        rows[id] = { state: 'removing', request: requestId() };
        writeDeliveries(key, rows);
      }
    }
  } catch { /* Device storage unavailable. */ }
}

export function clearPendingActivity() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) localStorage.removeItem(key);
    }
  } catch { /* No access to device storage. */ }
}

export function queuePosts(entries: Deliveries, items: PublishItem[]): Deliveries | undefined {
  const next = { ...entries };
  for (const item of items) {
    const old = next[item.sourceId];
    if (old && 'request' in old) return;
    const summary = parseActivitySummary(item.summary);
    const createdAt = item.createdAt ?? Date.now();
    if (!summary || item.kind !== summary.kind || !validTime(createdAt) ||
        !item.sourceId.startsWith(item.kind[0] + ':') || item.sourceId.length <= 2) return;
    next[item.sourceId] = {
      state: 'pending', request: requestId(),
      item: { kind: item.kind, sourceId: item.sourceId, summary, createdAt },
      previous: savedChoice(old),
    };
  }
  return next;
}

/** A delayed response must never undo a cancellation, deletion or newer decision. */
export function settle(entries: Deliveries, sent: PendingPost[], outcome: 'posted' | 'failed' | 'cancel'): Deliveries {
  const next = { ...entries };
  for (const { request, item, previous } of sent) {
    const old = next[item.sourceId];
    if (!old || !('item' in old) || old.request !== request) continue;
    // Losing a response does not prove the server never accepted the post.
    if (outcome === 'cancel') next[item.sourceId] = old.state === 'failed'
      ? { state: 'unconfirmed' } : previous ?? { state: 'private' };
    else if (outcome === 'posted') next[item.sourceId] = { state: 'posted', wrap: clampWrap(item.summary.wrap ?? '') };
    else next[item.sourceId] = { ...old, state: 'failed' };
  }
  return next;
}

export function reviewedItem(item: PublishItem, choice?: Delivery) {
  if (choice?.state !== 'posted') return item;
  return { ...item, summary: { ...item.summary, wrap: choice.wrap || undefined } };
}
