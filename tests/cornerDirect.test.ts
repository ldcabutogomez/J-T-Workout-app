import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { selectHistory, parseInvite } from '../src/lib/cornerDirect';
import { profile, completeSession } from './helpers';
import type { RunSession } from '../src/types';

test('Transfer uses the same stable IDs as a Corner backup and only finished work for the selected profile', async () => {
  const owner = profile(),
    other = profile({ id: 'unrelated' });
  const workout = completeSession(owner);
  const partial = structuredClone(workout);
  partial.status = 'partial';
  partial.isPartial = true;
  partial.sessionId = 'partial';
  partial.exercises = partial.exercises.slice(0, 1);
  partial.exercises[0].sets = partial.exercises[0].sets.slice(0, 2);
  partial.exercises[0].sets[1].completed = false;
  partial.exercises[0].sets[0].load = 0;
  partial.exercises[0].sets[0].rir = 0;
  partial.exercises[0].userNote = 'private-note';
  workout.note = 'private-note';
  const run: RunSession = {
    runId: 'local-run',
    profileId: owner.id,
    startTime: 1000,
    updatedTime: 2000,
    createdTime: 1000,
    source: 'manual',
    runType: 'tempo',
    durationSeconds: 600,
    distanceMeters: 1609.344,
    distanceUnit: 'mi',
    effort: 0,
    notes: 'private-note',
  };
  const data = await selectHistory(
    owner.id,
    [
      workout,
      partial,
      completeSession(other),
      { ...workout, status: 'active' },
      { ...workout, isDemo: true },
      { ...workout, isEditingCompleted: true },
      { ...workout, isSkipped: true },
      { ...workout, completedTime: undefined },
    ],
    [run, { ...run, profileId: other.id }],
  );
  const hashed = (kind: string, id: string) =>
    createHash('sha256')
      .update('Corner JT v1 ' + kind + ' ' + id)
      .digest('hex');
  assert.equal(data.owner, hashed('profile', owner.id));
  assert.equal(data.sessions.length, 2);
  assert.equal(data.sessions[0].id, hashed(data.owner, workout.sessionId));
  assert.equal(data.sessions[1].sets.length, 1);
  assert.equal(data.sessions[1].sets[0].weight, 0);
  assert.equal(data.sessions[1].sets[0].rir, 0);
  assert.equal(data.runs.length, 1);
  assert.equal(data.runs[0].effort, 0);
  assert.equal(data.runs[0].id, hashed(data.owner, 'run:' + run.runId));
  assert.doesNotMatch(
    JSON.stringify(data),
    /private-note|unrelated|local-run|profileId|sessionId|sourceRefs|trainingMax/,
  );
});

test('Pairing accepts only a complete private-host code', () => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { hostname: 'example.org' } });
  try {
    const code = '0'.repeat(64);
    const invite = (url: string) => parseInvite('Corner1|' + url + '|' + code);
    assert.equal(invite('https://host.example.ts.net:8433')?.code, code);
    for (const host of [
      'https://127.0.0.1:8443',
      'http://host.example.ts.net',
      'https://user@host.example.ts.net',
      'https://host.example.ts.net/',
      'https://host.example.ts.net?q=1',
      'https://host.example.ts.net.other.example',
      'https://host.example.ts.net:99999',
    ]) {
      assert.equal(invite(host), null);
    }
  } finally {
    Reflect.deleteProperty(globalThis, 'location');
  }
});

test('An incomplete identity cannot block other days, including long stable identifiers', async () => {
  const lifter = profile();
  const row = completeSession(lifter);
  const result = await selectHistory(
    lifter.id,
    [{ ...row, sessionId: '' }, { ...row, sessionId: 'a'.repeat(600) }, row],
    [],
  );
  assert.equal(result.invalid, 1);
  assert.equal(result.sessions.length, 2);
  assert.notEqual(result.sessions[0].id, result.sessions[1].id);
});
