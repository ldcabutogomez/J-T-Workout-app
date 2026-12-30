import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

type Row = Record<string, unknown>;
type Payload = { title: string; body: string; tag: string; url?: string };
type Handler = (request: Request) => Promise<Response>;

// Execute the real Deno entry points. Replace only the platform and the shared
// transport module. No provider, clock, credentials or database are required.
function fixture(name: 'send-reminders' | 'notify-activity', instant: string, tables: Record<string, Row[]>) {
  const calls: { device: unknown; payload: Payload }[] = [];
  let handler: Handler;
  let time = Date.parse(instant);
  class Clock extends Date {
    constructor(ms?: number) { super(ms ?? time); }
    static now() { return time; }
  }
  function from(table: string) {
    assert.ok(Object.hasOwn(tables, table), table);
    const filters: Row = {};
    let update: Row | undefined;
    let remove = false;
    function rows() {
      const selected = tables[table].filter(row => Object.entries(filters).every(([key, value]) => row[key] === value));
      if (update) for (const row of selected) Object.assign(row, update);
      if (remove) tables[table] = tables[table].filter(row => !selected.includes(row));
      return selected;
    }
    return {
      select() { return this; },
      eq(field: string, value: unknown) { filters[field] = value; return this; },
      update(patch: Row) { update = patch; return this; },
      delete() { remove = true; return this; },
      async maybeSingle() { return { data: rows()[0] ?? null }; },
      then(resolve: (result: { data: Row[] }) => void) { resolve({ data: rows() }); },
    };
  }
  function deliver(sub: Row, payload: Payload) {
    calls.push({ device: sub.device_id, payload });
    return { ok: !sub.failed && !sub.gone, gone: !!sub.gone };
  }
  const source = readFileSync(new URL('../supabase/functions/' + name + '/index.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  runInNewContext(outputText, {
    exports: {}, Date: Clock, Response,
    Deno: { serve: (run: Handler) => { handler = run; }, env: { get: () => 'synthetic' } },
    require: (path: string) => {
      assert.equal(path, '../_shared/push.ts');
      return {
        corsHeaders: {}, json: (value: unknown, status = 200) => Response.json(value, { status }),
        db: () => ({ from }), cleanText: (s: string, limit = 40) => s?.trim().slice(0, limit),
        isPushEndpoint: (url: string) => url === 'mock', sendRaw: deliver,
        sendPush: (_client: unknown, sub: Row, payload: Payload) => deliver(sub, payload).ok,
      };
    },
  }, { filename: name + '/index.ts' });
  return {
    calls,
    advance: (ms: number) => { time += ms; },
    run: (body: Row = {}) => handler(new Request('https://fixture.invalid/', {
      method: 'POST', headers: { 'x-cron-secret': 'synthetic', 'x-webhook-secret': 'synthetic' },
      body: JSON.stringify(body),
    })).then(async response => {
      assert.equal(response.status, 200);
      return response.json();
    }),
  };
}

const subscription = (id: string, extras: Row = {}) => ({
  code_hash: 'pair', device_id: id, tz: 'America/New_York', train_days: [0, 1, 3, 4],
  reminder_time: '07:00', ...extras,
});

test('scheduled pushes use local training days, the 20-minute window, quiet hours and a daily cap across DST', async () => {
  // First Monday on daylight time. 11:19 UTC is 07:19 in New York, 04:19 on the West Coast.
  const retry: Row = subscription('retry', { failed: true });
  const f = fixture('send-reminders', '2026-03-09T11:19:00Z', {
    push_subscriptions: [
      subscription('on'), retry, subscription('off', { prefs: { reminder: false } }),
      subscription('west', { tz: 'America/Los_Angeles', reminder_time: '04:19' }),
      subscription('trained'), subscription('late', { reminder_time: '06:59' }),
      subscription('rest', { train_days: [1] }),
    ],
    partner_snapshots: [{ code_hash: 'pair', device_id: 'trained', snapshot: { lastSessionAt: Date.parse('2026-03-09T10:00Z') } }],
  });
  assert.equal((await f.run()).sent, 1);
  retry.failed = false;
  assert.equal((await f.run()).sent, 1);
  assert.equal((await f.run()).sent, 0);
  assert.deepEqual(f.calls.map(c => c.device), ['on', 'retry', 'retry']);
  assert.ok(f.calls.every(c => c.payload.tag === 'scheduled-reminder'));
  f.advance(60000);
  assert.equal((await f.run()).sent, 0);
  f.advance(24 * 3600000 - 60000);
  assert.equal((await f.run()).sent, 4); // Tuesday includes yesterday's trainee and rest day.
});

test('noon nudges and end-of-week streak alerts honor recent work, partial credit and per-device preferences', async () => {
  const f = fixture('send-reminders', '2027-01-03T17:00:00Z', {
    push_subscriptions: [subscription('nudge'), subscription('goal'), subscription('short'),
      subscription('muted', { prefs: { nudge: false, streak: false } })],
    partner_snapshots: ['goal', 'short'].map(device_id => ({
      code_hash: 'pair', device_id, snapshot: {
        lastSessionAt: Date.parse('2027-01-02T18:00:00Z'), weeklyGoal: 4,
        weekly: { '2026-12-28': device_id === 'goal' ? 4 : 3.5 },
      },
    })),
  });
  assert.equal((await f.run()).sent, 1);
  f.advance(6 * 3600000);
  assert.equal((await f.run()).sent, 1);
  assert.deepEqual(f.calls.map(c => [c.device, c.payload.tag]), [['nudge', 'scheduled-nudge'], ['short', 'scheduled-streak']]);
  assert.match(f.calls[1].payload.body, /1 more session\b/);
});

test('Activity alerts route to the post owner only, deduplicate by kind and retire expired endpoints', async () => {
  const phones = ['enabled', 'muted', 'expired', 'other'].map(device_id => ({
    device_id, user_id: device_id === 'other' ? 'third' : 'owner', endpoint: 'mock',
    prefs: { likes: device_id !== 'muted', comments: device_id !== 'muted' }, gone: device_id === 'expired',
  }));
  const tables = {
    community_push: phones, community_members: [{ user_id: 'actor', display_name: 'Casey' }],
    activities: [{ id: 'post/1', user_id: 'owner', summary: { title: 'Squat' } }],
  };
  const f = fixture('notify-activity', '2026-12-28T14:00:00Z', tables);
  const like = { type: 'INSERT', table: 'activity_likes', record: { user_id: 'actor', activity_id: 'post/1' } };
  const comment = { ...like, table: 'activity_comments', record: { ...like.record, body: 'Keep going!' } };
  await f.run({ ...like, type: 'DELETE' });
  await f.run({ ...like, record: { ...like.record, user_id: 'owner' } });
  await f.run({ ...like, record: { ...like.record, activity_id: 'missing' } });
  assert.equal(f.calls.length, 0);
  assert.equal((await f.run(like)).sent, 1);
  assert.deepEqual(tables.community_push.map(row => row.device_id), ['enabled', 'muted', 'other']);
  assert.equal((await f.run(like)).sent, 0);
  assert.equal((await f.run(comment)).sent, 1);
  f.advance(14999);
  assert.equal((await f.run(comment)).sent, 0);
  f.advance(1);
  assert.equal((await f.run(comment)).sent, 1);
  assert.equal((await f.run(like)).sent, 0);
  f.advance(105000);
  assert.equal((await f.run(like)).sent, 1);
  assert.deepEqual(f.calls.map(c => c.device), ['enabled', 'expired', 'enabled', 'enabled', 'enabled']);
  assert.equal(f.calls[2].payload.body, 'Keep going!');
  assert.ok(f.calls.every(c => c.payload.url === './?open=activity&post=post%2F1'));
});
