// PawRunway server: stores campaigns so a link works on any device. Payments are simulated.
import model from '../web/model.json';
import { predictProba, toVector, planFrom, allocate } from '../web/model.js';

const DAY = 864e5;
const KEEP_DAYS = 150;
const MAX_CAMPAIGNS = 1500; // about 300 KB each fits the free 500 MB database
const MAX_PHOTO = 300_000;
const MAX_GIFT = 5000;
const LIMITS = { create: 10, gift: 60, owner: 60 }; // per visitor per hour
const RANGES = { Type: [1, 2], Age: [0, 255], Gender: [1, 3], MaturitySize: [1, 4], FurLength: [1, 3],
  Vaccinated: [1, 3], Dewormed: [1, 3], Sterilized: [1, 3], Health: [1, 3], Quantity: [1, 20], Fee: [0, 3000],
  VideoAmt: [0, 8], PhotoAmt: [0, 30], BreedGroup: [0, 2], ColorCount: [1, 3] };
const FIELDS = `c.id, c.name, c.rescuer, c.daily, c.medical, c.pet, c.proba, c.created_at, c.skipped, c.adopted_at, c.moved,
  (SELECT COALESCE(SUM(amount), 0) FROM entries e WHERE e.campaign = c.id AND e.kind != 'release') AS raised`;

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
async function sha(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

function text(value, label, max) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s || s.length > max) throw new Fail(400, `${label} must be 1 to ${max} characters.`);
  return s;
}
function whole(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Fail(400, `${label} must be a whole number from ${min} to ${max}.`);
  return value;
}
function photoBytes(value) {
  const head = 'data:image/jpeg;base64,';
  if (typeof value !== 'string' || !value.startsWith(head)) throw new Fail(400, 'Add a photo of the pet.');
  let raw;
  try { raw = atob(value.slice(head.length)); } catch { throw new Fail(400, 'That photo could not be read.'); }
  if (raw.length > MAX_PHOTO) throw new Fail(413, 'That photo is too large.');
  const b = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  if (b.length < 100 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff || b.at(-2) !== 0xff || b.at(-1) !== 0xd9) throw new Fail(400, 'That photo is not a valid JPEG.');
  return b;
}
async function body(request) {
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) throw new Fail(415, 'Send JSON.');
  if (Number(request.headers.get('content-length')) > 450_000) throw new Fail(413, 'That request is too large.');
  const t = await request.text();
  if (t.length > 450_000) throw new Fail(413, 'That request is too large.');
  let d;
  try { d = JSON.parse(t); } catch { throw new Fail(400, 'That request could not be read.'); }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Fail(400, 'That request could not be read.');
  return d;
}
async function limit(env, request, what) {
  const hour = Math.floor(Date.now() / 36e5);
  const salt = await env.DB.prepare("SELECT value FROM settings WHERE name = 'salt'").first('value');
  const who = (await sha(`${salt}:${Math.floor(hour / 24)}:${request.headers.get('cf-connecting-ip') || 'local'}`)).slice(0, 24);
  const n = await env.DB.prepare('INSERT INTO hits VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1 RETURNING n').bind(who, what, hour).first('n');
  if (n > LIMITS[what]) throw new Fail(429, 'Too many tries from this connection. Wait an hour and try again.');
}

function view(row, now = Date.now()) {
  const day = Math.min(100, Math.floor(((row.adopted_at || now) - row.created_at) / DAY) + row.skipped);
  const pet = JSON.parse(row.pet);
  const plan = planFrom(JSON.parse(row.proba), pet.Quantity, row.daily, row.medical, day);
  return { pet, v: { plan, day, raised: row.raised, ...allocate(plan.stages, row.raised, day) } };
}
function publish(row) {
  const { pet, v } = view(row);
  return { id: row.id, name: row.name, rescuer: row.rescuer, daily: row.daily, medical: row.medical, pet, v,
    photo: `/api/campaigns/${row.id}/photo`, adopted: row.adopted_at ? { moved: row.moved ?? 0 } : null };
}
async function find(env, id) {
  const row = await env.DB.prepare(`SELECT ${FIELDS} FROM campaigns c WHERE c.id = ?`).bind(id).first();
  if (!row) throw new Fail(404, 'Campaign not found.');
  return row;
}
async function owned(env, request, id) {
  const row = await env.DB.prepare('SELECT key_hash FROM campaigns WHERE id = ?').bind(id).first();
  if (!row) throw new Fail(404, 'Campaign not found.');
  if (row.key_hash !== await sha(request.headers.get('x-owner-key') || '')) throw new Fail(403, 'Only the person who made this campaign can do that.');
}

// Moves an adopted pet's unspent money to the pool once. The fixed ledger id makes a repeat fail whole.
async function release(env, id) {
  const row = await find(env, id);
  if (!row.adopted_at || row.moved !== null) return;
  const { pet, v } = view(row);
  const left = Math.max(0, row.raised - (v.day * row.daily * pet.Quantity + row.medical));
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO entries VALUES (?, ?, 'release', ?, ?)").bind(`release:${id}`, id, left, Date.now()),
      env.DB.prepare('UPDATE campaigns SET moved = ? WHERE id = ?').bind(left, id),
      env.DB.prepare('UPDATE pool SET amount = amount + ? WHERE id = 1').bind(left),
    ]);
  } catch (e) {
    if (!/UNIQUE/i.test(String(e))) throw e;
  }
}
async function adopt(env, id) {
  await env.DB.prepare('UPDATE campaigns SET adopted_at = ? WHERE id = ? AND adopted_at IS NULL').bind(Date.now(), id).run();
  await release(env, id);
}
// Pays the pool out to open stages, oldest first. The pool cannot go below zero, so a clash rolls back.
async function settle(env) {
  let left = await env.DB.prepare('SELECT amount FROM pool WHERE id = 1').first('amount');
  if (!left) return;
  const { results } = await env.DB.prepare(`SELECT ${FIELDS} FROM campaigns c WHERE c.adopted_at IS NULL ORDER BY c.created_at LIMIT 200`).all();
  let paid = 0;
  for (const row of results) {
    const give = Math.min(left, view(row).v.ask);
    if (!give) continue;
    try {
      await env.DB.batch([
        env.DB.prepare('UPDATE pool SET amount = amount - ? WHERE id = 1').bind(give),
        env.DB.prepare("INSERT INTO entries VALUES (?, ?, 'pool', ?, ?)").bind(`pool:${crypto.randomUUID()}`, row.id, give, Date.now()),
      ]);
    } catch (e) {
      if (/CHECK/i.test(String(e))) return; // another request paid it out first
      throw e;
    }
    left -= give;
    if (!left || ++paid === 15) return;
  }
}

async function create(env, request) {
  const d = await body(request);
  const pet = { Description: text(d.pet?.Description, 'Description', 2000) };
  for (const [k, [min, max]] of Object.entries(RANGES)) pet[k] = whole(d.pet?.[k], k, min, max);
  const c = { name: text(d.name, 'Name', 40), rescuer: text(d.rescuer, 'Your name or shelter', 60),
    daily: whole(d.daily, 'Daily care', 1, 500), medical: whole(d.medical, 'Vet costs', 0, 20000) };
  const photo = photoBytes(d.photo);
  await limit(env, request, 'create');
  if (await env.DB.prepare('SELECT COUNT(*) AS n FROM campaigns').first('n') >= MAX_CAMPAIGNS) throw new Fail(503, 'This demo is full. Try again later.');
  const id = `s${hex(10)}`;
  const key = hex(24);
  await env.DB.prepare(`INSERT INTO campaigns (id, key_hash, name, rescuer, daily, medical, pet, proba, photo, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, await sha(key), c.name, c.rescuer, c.daily, c.medical, JSON.stringify(pet),
    JSON.stringify(predictProba(model, toVector(model, pet))), photo, Date.now()).run();
  await settle(env);
  return json({ id, key }, 201);
}

async function gift(env, request, id) {
  const d = await body(request);
  const amount = whole(d.amount, 'Amount', 1, MAX_GIFT);
  if (typeof d.requestId !== 'string' || !/^[\w-]{16,64}$/.test(d.requestId)) throw new Fail(400, 'That request could not be read.');
  const entry = `gift:${d.requestId}`;
  const seen = await env.DB.prepare('SELECT campaign, amount FROM entries WHERE id = ?').bind(entry).first();
  if (seen) { // a retry of the same payment is counted once
    if (seen.campaign !== id || seen.amount !== amount) throw new Fail(409, 'That payment was already used.');
    return json(publish(await find(env, id)));
  }
  await limit(env, request, 'gift');
  const row = await find(env, id);
  if (row.adopted_at) throw new Fail(409, `${row.name} has been adopted, so this campaign is closed.`);
  const { ask } = view(row).v;
  if (amount > ask) throw new Fail(409, ask ? `Only RM${ask} is needed right now.` : 'This stage is already covered.');
  const done = await env.DB.prepare(`INSERT INTO entries SELECT ?, ?, 'gift', ?, ?
    WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND adopted_at IS NULL) ON CONFLICT DO NOTHING RETURNING id`)
    .bind(entry, id, amount, Date.now(), id).first();
  const now = await find(env, id);
  if (!done && now.adopted_at) throw new Fail(409, 'This campaign has just closed.');
  return json(publish(now));
}

async function owner(env, request, id, action) {
  await limit(env, request, 'owner');
  await owned(env, request, id);
  if (action === 'skip') {
    const days = whole((await body(request)).days, 'Days', 1, 100);
    await env.DB.prepare('UPDATE campaigns SET skipped = MIN(100, skipped + ?) WHERE id = ? AND adopted_at IS NULL').bind(days, id).run();
  } else {
    await adopt(env, id);
  }
  if (action === 'delete') await env.DB.prepare('DELETE FROM campaigns WHERE id = ?').bind(id).run();
  await settle(env);
  return action === 'delete' ? json({ deleted: true }) : json(publish(await find(env, id)));
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// Chat apps read this page for the preview. People are sent straight on to the campaign.
async function sharePage(env, url, id) {
  const row = await find(env, id);
  const { v } = view(row);
  const title = row.adopted_at ? `${row.name} has a home` : `Help ${row.name} through this stage of care`;
  const about = row.adopted_at ? 'Thank you to everyone who gave.' : v.ask ? `RM${v.ask} is expected to cover the rest of this stage.` : 'This stage is covered for now.';
  const to = `/#/pet/${row.id}`;
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escape(title)}</title><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${to}">
<meta property="og:type" content="website"><meta property="og:site_name" content="PawRunway (demo)"><meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(about)} Demo: payments are simulated."><meta property="og:image" content="${escape(url.origin)}/api/campaigns/${row.id}/photo">
<meta name="twitter:card" content="summary_large_image"></head><body><p><a href="${to}">Open ${escape(row.name)}'s campaign</a></p></body></html>`,
  { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'", 'x-robots-tag': 'noindex' } });
}

async function handle(request, env) {
  const url = new URL(request.url);
  const { method } = request;
  const share = url.pathname.match(/^\/c\/(s[0-9a-f]{20})$/);
  if (share && method === 'GET') return sharePage(env, url, share[1]);
  if (url.pathname === '/api/campaigns' && method === 'POST') return create(env, request);
  const m = url.pathname.match(/^\/api\/campaigns\/(s[0-9a-f]{20})(?:\/(photo|gifts|adopt|skip))?$/);
  if (m) {
    const [, id, part] = m;
    if (method === 'GET' && !part) return json(publish(await find(env, id)));
    if (method === 'GET' && part === 'photo') {
      const row = await env.DB.prepare('SELECT photo FROM campaigns WHERE id = ?').bind(id).first();
      if (!row) throw new Fail(404, 'Campaign not found.');
      return new Response(new Uint8Array(row.photo), { headers: { 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=300', 'x-robots-tag': 'noindex' } });
    }
    if (method === 'POST' && part === 'gifts') return gift(env, request, id);
    if (method === 'POST' && (part === 'adopt' || part === 'skip')) return owner(env, request, id, part);
    if (method === 'DELETE' && !part) return owner(env, request, id, 'delete');
  }
  throw new Fail(404, 'Page not found.');
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (e) {
      const isPage = new URL(request.url).pathname.startsWith('/c/');
      if (e instanceof Fail) return isPage ? new Response(e.message, { status: e.status }) : json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'The server had a problem. Try again.' }, 500);
    }
  },
  // Daily: finish interrupted releases, remove old campaigns, and pay the pool into goals that have grown.
  async scheduled(event, env) {
    const { results: stuck } = await env.DB.prepare('SELECT id FROM campaigns WHERE adopted_at IS NOT NULL AND moved IS NULL LIMIT 3').all();
    for (const { id } of stuck) await release(env, id);
    const { results: old } = await env.DB.prepare('SELECT id FROM campaigns WHERE created_at < ? LIMIT 3').bind(Date.now() - KEEP_DAYS * DAY).all();
    for (const { id } of old) {
      await adopt(env, id);
      await env.DB.prepare('DELETE FROM campaigns WHERE id = ?').bind(id).run();
    }
    await env.DB.prepare('DELETE FROM hits WHERE hour < ?').bind(Math.floor(Date.now() / 36e5) - 48).run();
    await settle(env);
  },
};
