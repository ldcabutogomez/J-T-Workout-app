import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cancelDeletedActivity, clearPendingActivity, deliveryKey, queuePosts, readDeliveries, reviewedItem, settle, writeDeliveries,
  type Deliveries, type PendingPost,
} from '../src/sync/activityDelivery';
import type { PublishItem } from '../src/sync/community';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  get length() { return storage.size; },
  key: (i: number) => [...storage.keys()][i] ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  getItem: (key: string) => storage.get(key) ?? null,
  removeItem: (key: string) => storage.delete(key),
} });
const key = deliveryKey('synthetic', 'lifter-a', 'user-a');
const id = 'r:test-run';
const run: PublishItem = {
  sourceId: id, kind: 'run', createdAt: 1_700_000_000_000,
  summary: { kind: 'run', title: 'Run', distance: '3 mi', duration: '27 min', pace: '9 min/mi', wrap: 'Edited' },
};
function pending(rows: Deliveries) {
  return Object.values(rows).filter((entry): entry is PendingPost => 'item' in entry);
}

test('offline retries retain the exact approved caption, original time and privacy decision', () => {
  const rows = queuePosts({ [id]: { state: 'private' } }, [run])!;
  const failed = settle(rows, pending(rows), 'failed');
  assert.equal(failed[id].state, 'failed');
  assert.ok(writeDeliveries(key, failed));
  const reloaded = readDeliveries(key);
  assert.deepEqual(pending(reloaded)[0].item, run);
  assert.equal(queuePosts(reloaded, [run]), undefined);
  assert.deepEqual(settle(rows, pending(rows), 'cancel')[id], { state: 'private' });
  assert.deepEqual(settle(reloaded, pending(reloaded), 'cancel')[id], { state: 'unconfirmed' });
  const posted = settle(reloaded, pending(reloaded), 'posted');
  const auto = { ...run, summary: { ...run.summary, wrap: 'New automatic summary' } };
  assert.equal(reviewedItem(auto, posted[id]).summary.wrap, 'Edited');
  const refresh = queuePosts(posted, [auto])!;
  assert.deepEqual(settle(refresh, pending(refresh), 'cancel'), posted);
  const empty = queuePosts({}, [{ ...run, summary: { ...run.summary, wrap: '' } }])!;
  assert.equal(reviewedItem(auto, settle(empty, pending(empty), 'posted')[id]).summary.wrap, undefined);
});

test('a late response cannot revive a cancelled post, undo deletion, or replace a later edit', () => {
  const first = queuePosts({}, [run])!;
  const cancelled = settle(first, pending(first), 'cancel');
  const newer = queuePosts(cancelled, [run])!;
  assert.notEqual(pending(newer)[0].request, pending(first)[0].request);
  for (const entries of [cancelled, newer, {}, { [id]: { state: 'removing' as const, request: 'deleted' } }]) {
    assert.deepEqual(settle(entries, pending(first), 'posted'), entries);
    assert.deepEqual(settle(entries, pending(first), 'failed'), entries);
  }
});

test('device, account and profile boundaries survive sign-out, deletion and replacement imports', () => {
  storage.clear();
  const same = deliveryKey('synthetic', 'lifter-a', 'user-b');
  const other = deliveryKey('synthetic', 'lifter-b', 'user-a');
  const elsewhere = deliveryKey('other', 'lifter-a', 'user-a');
  const rows = queuePosts({}, [run])!;
  assert.ok(writeDeliveries(key, rows));
  for (const scope of [same, other, elsewhere]) assert.deepEqual(readDeliveries(scope), {});
  for (const scope of [same, other]) assert.ok(writeDeliveries(scope, rows));
  cancelDeletedActivity('lifter-a', id);
  for (const scope of [same, key]) assert.equal(readDeliveries(scope)[id].state, 'removing');
  assert.equal(readDeliveries(other)[id].state, 'pending');
  storage.set('unrelated', 'unmodified');
  clearPendingActivity();
  assert.deepEqual([...storage], [['unrelated', 'unmodified']]);
});

test('malformed data never authorizes a post and only public summary fields survive reloading', () => {
  storage.set(key, '{broken');
  assert.deepEqual(readDeliveries(key), {});
  const rows = queuePosts({}, [run])!;
  const entry = pending(rows)[0];
  const dirty = { ...entry, accessToken: 'token', item: { ...run, summary: { ...run.summary, notes: 'sensitive' } } };
  storage.set(key, JSON.stringify({ 'w:bad': 1, 'r:mismatch': entry, [id]: dirty }));
  assert.deepEqual(pending(readDeliveries(key)), [entry]);
  for (const invalid of [{ createdAt: -1 }, { createdAt: NaN }, { kind: 'workout' as const }, { sourceId: 'w:test' }]) {
    assert.equal(queuePosts({}, [{ ...run, ...invalid }]), undefined);
  }
});
