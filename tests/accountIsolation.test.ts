import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { writeLock } from '../src/lib/lock';
import { consumeAuthRedirect, loadLogin, pendingSignIn, saveLogin, SESSION_KEY } from '../src/sync/auth';

const values = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
  removeItem: (key: string) => values.delete(key),
} });
const session = { userId: 'member', accessToken: 'synthetic', refreshToken: 'refresh', expiresAt: 100_000 };
beforeEach(() => values.clear());

test('a locked, paired device keeps its existing sign-in and permanently binds it to that lifter', () => {
  writeLock('first');
  localStorage.setItem('jnt2_sync_profile', 'first');
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  assert.equal(loadLogin()?.session.userId, 'member');
  assert.equal(JSON.parse(localStorage.getItem(SESSION_KEY)!).profileId, 'first');
  writeLock('second');
  assert.equal(loadLogin(), null);
  assert.equal(localStorage.getItem(SESSION_KEY), null);
});

test('ambiguous legacy sessions are not inherited after a chooser or a later automatic lock', () => {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  assert.equal(loadLogin(), null);
  writeLock('later');
  assert.equal(loadLogin(), null);
  localStorage.setItem('jnt2_sync_profile', 'other');
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  assert.equal(loadLogin(), null);
  localStorage.removeItem('jnt2_sync_profile');
  assert.equal(loadLogin(), null);
});

test('a sign-in link needs the original lifter and requested email, even when another lifter has signed in', () => {
  const token = 'fake.' + Buffer.from(JSON.stringify({ sub: 'member', email: 'a@example.test' })).toString('base64url') + '.fake';
  const hash = '#access_token=' + token + '&refresh_token=fake&expires_in=100';
  const location = { pathname: '/app/', search: '', hash };
  Object.defineProperty(globalThis, 'location', { configurable: true, value: location });
  Object.defineProperty(globalThis, 'history', { configurable: true, value: { replaceState() { location.hash = ''; } } });
  writeLock('first');
  pendingSignIn('first', 'A@example.test');
  writeLock('second');
  saveLogin({ profileId: 'second', session: { ...session, userId: 'other' } });
  assert.match(consumeAuthRedirect()!, /code/);
  assert.equal(location.hash, '');
  assert.equal(loadLogin()?.session.userId, 'other');
  location.hash = hash;
  pendingSignIn('second', 'other@example.test');
  assert.match(consumeAuthRedirect()!, /code/);
  assert.equal(loadLogin()?.session.userId, 'other');
  writeLock('first');
  pendingSignIn('first', ' A@example.test ');
  location.hash = hash;
  assert.equal(consumeAuthRedirect(500), null);
  assert.equal(loadLogin()?.session.userId, 'member');
  assert.equal(loadLogin()?.session.expiresAt, 100_500);
  saveLogin(null);
  location.hash = hash;
  assert.match(consumeAuthRedirect()!, /code/);
  assert.equal(loadLogin(), null);
});
