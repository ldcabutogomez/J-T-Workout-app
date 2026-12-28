import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UpdateCard } from '../src/components/UpdateCard';
import { BACKUP_APP, SCHEMA_VERSION } from '../src/storage/schema';
import {
  checkBackup, lastVerifiedBackup, observeBuild, offlineState, recordVerification, serverBuild, storageUsage,
} from '../src/lib/systemStatus';
import { completeSession, profile } from './helpers';

const saved = new Map<string, string>();
beforeEach(() => {
  saved.clear();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, text: string) => saved.set(key, text),
  } });
});

test('only a changed running build records an update, even across repeat opens', () => {
  assert.equal(observeBuild('dev', 100), null);
  assert.equal(observeBuild('test-v1', 200), null);
  assert.equal(observeBuild('test-v1', 300), null);
  assert.equal(observeBuild('test-v2', 400), 400);
  assert.equal(observeBuild('test-v2', 500), 400);
  assert.equal(observeBuild('test-v3', 600), 600);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('storage blocked'); } });
  assert.equal(observeBuild('test-v4', 700), null);
});

test('manifest requests bypass caches and reject missing, malformed and failed version checks', async () => {
  assert.equal(await serverBuild(async (url, init) => {
    assert.match(String(url), /^\.\/version\.json\?t=\d+$/);
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.mode, 'same-origin');
    assert.equal(init?.redirect, 'error');
    return Response.json({ build: 'build-02' });
  }), 'build-02');
  for (const value of [null, {}, { build: '' }, { build: ' ' }, { build: 42 }, { build: 'v'.repeat(100) }]) {
    assert.equal(await serverBuild(async () => Response.json(value)), null);
  }
  assert.equal(await serverBuild(async () => Response.json({ build: 'new' }, { status: 500 })), null);
  assert.equal(await serverBuild(async () => { throw new Error('offline'); }), null);
});

test('readiness requires every cached file under the current controller and valid usage data', () => {
  const current = { build: 'v1', total: 50, missing: 0 };
  assert.equal(offlineState(current, 'v1'), 'ready');
  assert.equal(offlineState(current, 'v2'), 'different');
  assert.equal(offlineState({ ...current, missing: 1 }, 'v1'), 'incomplete');
  for (const reply of [null, {}, { ...current, total: 0 }, { ...current, missing: 51 }, { ...current, missing: -1 }]) {
    assert.equal(offlineState(reply, 'v1'), 'unknown');
  }
  assert.equal(storageUsage({ usage: 40, quota: 100 }), 40);
  assert.equal(storageUsage({ usage: 110, quota: 100 }), 100);
  for (const usage of [undefined, {}, { usage: -1, quota: 100 }, { usage: 1, quota: 0 }]) {
    assert.equal(storageUsage(usage), null);
  }
});

test('only a selected valid file matching a fresh committed snapshot advances backup verification', async () => {
  const owner = profile({ schemaVersion: SCHEMA_VERSION });
  const file = {
    app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: 123,
    profiles: [owner], sessions: [completeSession(owner)], activeSessions: [], runs: [],
  };
  const serialized = JSON.stringify(file);
  const snapshot = async () => JSON.stringify({ ...file, timestamp: 500 });
  const ok = await checkBackup(serialized, snapshot);
  assert.equal(ok.kind, 'match');
  assert.equal(lastVerifiedBackup(), null);
  assert.equal(recordVerification(ok, 600), 600);
  assert.equal(lastVerifiedBackup(700), 600);

  const changed = await checkBackup(serialized, async () => JSON.stringify({ ...file, sessions: [] }));
  assert.equal(changed.kind, 'different');
  assert.equal(recordVerification(changed, 800), null);
  const unreadable = await checkBackup(serialized, async () => { throw new Error('unreadable'); });
  assert.equal(unreadable.kind, 'error');
  let reads = 0;
  for (const input of ['{', JSON.stringify({ ...file, app: 'foreign' }), JSON.stringify({ ...file, profiles: [] })]) {
    const invalid = await checkBackup(input, async () => { reads++; return serialized; });
    assert.equal(invalid.kind, 'error');
    assert.equal(recordVerification(invalid, 900), null);
  }
  assert.equal(reads, 0);
  assert.equal(lastVerifiedBackup(1_000), 600);
  assert.equal(saved.has('jnt2_last_backup_at'), false);
});

test('active workout defers updates, pending input and failed sync remain visible, export alone is unverified', () => {
  const html = renderToStaticMarkup(createElement(UpdateCard, {
    update: {
      latest: 'next-build', checkedAt: 1000, lastUpdate: null, updateReady: true,
      checking: false, check: async () => 'ready' as const, apply: () => {}, result: 'ready',
    },
    activeWorkout: true, persisted: null, backupAt: 1_000, syncStatus: { state: 'error' },
    paired: true, configured: true, saving: false, failed: false, pending: true,
  }));
  assert.match(html, /Finish your workout to update/);
  assert.match(html, /disabled=""/);
  assert.match(html, /Unlogged set input/);
  assert.match(html, /Sync failed/);
  assert.match(html, /None verified/);
  assert.match(html, /next-build/);
});
