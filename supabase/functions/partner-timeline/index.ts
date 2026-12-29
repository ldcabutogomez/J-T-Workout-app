// Independent of public Activity. As with snapshot sync, the secret pair code
// grants read access. Deleting also requires the private key of the posting phone.
import { CODE_PATTERN, corsHeaders, db, hashCode, json } from '../_shared/push.ts';
import { pairedDevice, readEntry } from './entry.ts';

const PAGE = 6;
const invalid = () => json({ error: 'Invalid request' }, 400);
const unavailable = () => json({ error: 'Timeline unavailable' }, 503);

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (Number(request.headers.get('content-length')) > 230000) return invalid();
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 230000) return invalid();
    body = JSON.parse(raw);
  } catch { return invalid(); }
  if (!body || typeof body !== 'object') return invalid();
  const { code, device, action, id, before, ownerKey } = body;
  if (typeof code !== 'string' || !CODE_PATTERN.test(code) ||
      typeof device !== 'string' || device.length < 8 || device.length > 64 ||
      typeof ownerKey !== 'string' || !/^[a-f0-9]{32}$/.test(ownerKey)) return invalid();
  const client = db();
  const codeHash = await hashCode(code);
  const ownerHash = await hashCode(ownerKey);
  const { data, error } = await client.from('partner_snapshots').select('device_id').eq('code_hash', codeHash);
  if (error) return unavailable();
  const partner = pairedDevice((data ?? []).map(row => row.device_id), device);
  if (!partner) return json({ error: 'Both phones must be paired' }, 403);

  const table = 'partner_memories';
  if (action === 'list') {
    let query = client.from(table).select('id,device_id,owner_hash,created_at,photo,caption,recap')
      .eq('code_hash', codeHash).in('device_id', [device, partner]).in('partner_id', [device, partner])
      .order('created_at', { ascending: false }).limit(PAGE + 1);
    if (before !== undefined) {
      if (typeof before !== 'string' || !/^\d{4}-\d\d-\d\dT[\d:.+-]+Z?$/.test(before) || !Number.isFinite(Date.parse(before))) return invalid();
      query = query.lt('created_at', before);
    }
    const { data: rows, error: failed } = await query;
    if (failed || !rows) return unavailable();
    const items = rows.slice(0, PAGE).map(row => ({
      id: row.id, device: row.device_id, mine: row.device_id === device && row.owner_hash === ownerHash,
      createdAt: row.created_at, caption: row.caption, photo: row.photo ?? undefined, recap: row.recap ?? undefined,
    }));
    return json({ ok: true, items, more: rows.length > PAGE });
  }
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)) return invalid();
  const own = { id, code_hash: codeHash, device_id: device, partner_id: partner, owner_hash: ownerHash };
  if (action === 'delete') {
    const { data: removed, error: failed } = await client.from(table).delete().match(own).select('id');
    if (failed) return unavailable();
    if (!removed?.length) return json({ error: 'Item unavailable' }, 404);
  } else if (action === 'share') {
    const entry = readEntry(body);
    if (!entry) return invalid();
    const { error: failed } = await client.from(table).insert({ ...own, ...entry });
    if (failed) {
      if (failed.code !== '23505') return unavailable();
      // Retrying a lost response is safe. A conflicting ID never edits an existing memory.
      const { data: exists } = await client.from(table).select('id').match(own).maybeSingle();
      if (!exists) return json({ error: 'Item conflict' }, 409);
    }
  } else return invalid();
  return json({ ok: true });
});
