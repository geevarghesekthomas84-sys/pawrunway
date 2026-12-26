// Starts the real Worker on a throwaway database.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { carePlan } from '../web/model.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'node_modules/wrangler/bin/wrangler.js');
const dir = mkdtempSync(join(tmpdir(), 'pawrunway-'));
const base = 'http://127.0.0.1:5299';
const model = JSON.parse(readFileSync(join(root, 'web/model.json')));
const sql = (q) => JSON.parse(execFileSync(process.execPath, [cli, 'd1', 'execute', 'pawrunway', '--local', '--persist-to', dir, '--json', '--command', q], { cwd: root, encoding: 'utf8' }))[0].results;
let server;

before(async () => {
  execFileSync(process.execPath, [cli, 'd1', 'migrations', 'apply', 'pawrunway', '--local', '--persist-to', dir], { cwd: root, stdio: 'ignore' });
  server = spawn(process.execPath, [cli, 'dev', '--port', '5299', '--ip', '127.0.0.1', '--test-scheduled', '--persist-to', dir], { cwd: root, stdio: ['pipe', 'ignore', 'ignore'] });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${base}/model.js`)).ok) return; } catch { /* still starting */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not start');
}, { timeout: 40000 });
after(async () => {
  if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  else server.kill();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const jpeg = (n = 400) => { const b = Buffer.alloc(n, 1); b.set([0xff, 0xd8, 0xff]); b.set([0xff, 0xd9], n - 2); return `data:image/jpeg;base64,${b.toString('base64')}`; };
const pet = { Type: 1, Age: 24, Gender: 1, MaturitySize: 2, FurLength: 1, Vaccinated: 1, Dewormed: 1, Sterilized: 1,
  Health: 1, Quantity: 1, Fee: 0, VideoAmt: 0, PhotoAmt: 3, BreedGroup: 1, ColorCount: 1, Description: 'Calm and friendly' };
const form = (o = {}) => ({ name: 'Rex', rescuer: 'Test', daily: 10, medical: 0, pet, photo: jpeg(), ...o });
async function call(path, { method = 'GET', data, key } = {}) {
  const r = await fetch(`${base}/api/campaigns${path}`, { method, body: data && JSON.stringify(data),
    headers: { ...(data && { 'content-type': 'application/json' }), ...(key && { 'x-owner-key': key }) } });
  return { status: r.status, d: await r.json() };
}
const make = async (o) => { const r = await call('', { method: 'POST', data: form(o) }); assert.equal(r.status, 201, JSON.stringify(r.d)); return r.d; };
const give = (id, amount, requestId = crypto.randomUUID()) => call(`/${id}/gifts`, { method: 'POST', data: { amount, requestId } });
const post = (id, part, key, data) => call(`/${id}/${part}`, { method: 'POST', key, data });

test('bad input is refused before anything is stored', async () => {
  const bad = [[{ photo: undefined }, 400], [{ photo: `data:image/jpeg;base64,${btoa('<script>'.repeat(40))}` }, 400], [{ photo: jpeg(310000) }, 413],
    [{ name: '' }, 400], [{ name: 'x'.repeat(41) }, 400], [{ daily: 0 }, 400], [{ daily: 2.5 }, 400], [{ daily: '10' }, 400],
    [{ pet: { ...pet, Age: -1 } }, 400], [{ pet: { ...pet, Quantity: 1e9 } }, 400], [{ pet: undefined }, 400]];
  for (const [o, status] of bad) assert.equal((await call('', { method: 'POST', data: form(o) })).status, status, JSON.stringify(o).slice(0, 80));
  assert.equal((await fetch(`${base}/api/campaigns`, { method: 'POST', body: '{}' })).status, 415);
  assert.equal(sql('SELECT COUNT(*) AS n FROM campaigns')[0].n, 0);
});

test('share page escapes names, and photos are served only as JPEG', async () => {
  const { id, key } = await make({ name: '"><script>alert(1)</script>' });
  const page = await fetch(`${base}/c/${id}`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes(`content="${base}/api/campaigns/${id}/photo"`));
  const photo = await fetch(`${base}/api/campaigns/${id}/photo`);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.equal(photo.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await photo.arrayBuffer()).byteLength, 400);
  assert.ok(!JSON.stringify((await call(`/${id}`)).d).includes('key'));
  assert.equal((await fetch(`${base}/c/s${'0'.repeat(20)}`)).status, 404);
  assert.equal((await call(`/${id}`, { method: 'DELETE', key })).status, 200);
  assert.equal((await fetch(`${base}/api/campaigns/${id}/photo`)).status, 404);
});

test('the server sets the ask, counts a retry once, and refuses too much', async () => {
  const { id, key } = await make();
  const { d } = await call(`/${id}`);
  assert.equal(d.v.ask, carePlan(model, pet, 10, 0, 0).stages[0].goal);
  assert.equal((await give(id, d.v.ask + 1)).status, 409);
  assert.equal((await give(id, -5)).status, 400);
  const same = crypto.randomUUID();
  const twice = await Promise.all([give(id, 10, same), give(id, 10, same)]);
  assert.deepEqual(twice.map((r) => r.status), [200, 200]);
  assert.equal((await give(id, 11, same)).status, 409);
  assert.equal((await call(`/${id}`)).d.v.raised, 10);
  await Promise.all([1, 2, 3].map((n) => give(id, n)));
  assert.equal((await call(`/${id}`)).d.v.raised, 16);
  await call(`/${id}`, { method: 'DELETE', key });
});

test('owner actions need the right key', async () => {
  const { id, key } = await make();
  for (const k of [undefined, 'wrong', `${key}0`]) {
    assert.equal((await post(id, 'adopt', k)).status, 403);
    assert.equal((await post(id, 'skip', k, { days: 7 })).status, 403);
    assert.equal((await call(`/${id}`, { method: 'DELETE', key: k })).status, 403);
  }
  assert.equal((await post(id, 'skip', key, { days: -3 })).status, 400);
  assert.equal((await post(id, 'skip', key, { days: 8 })).d.v.day, 8);
  await call(`/${id}`, { method: 'DELETE', key });
});

test('leftover money moves once, and every ringgit is accounted for', async () => {
  const start = sql('SELECT amount FROM pool')[0].amount;
  const a = await make({ name: 'A' });
  const b = await make({ name: 'B' });
  const before = (await call(`/${b.id}`)).d.v;
  await post(a.id, 'skip', a.key, { days: 30 });
  const ask = (await call(`/${a.id}`)).d.v.ask;
  assert.equal((await give(a.id, ask)).status, 200);
  const closed = await Promise.all([post(a.id, 'adopt', a.key), post(a.id, 'adopt', a.key)]);
  assert.deepEqual(closed.map((r) => r.status), [200, 200]);
  assert.equal((await give(a.id, 1)).status, 409);
  const left = ask - 30 * 10;
  const got = (await call(`/${b.id}`)).d.v;
  const pool = sql('SELECT amount FROM pool')[0].amount;
  assert.equal((await call(`/${a.id}`)).d.adopted.moved, left);
  assert.equal(got.raised - before.raised + pool, left + start);
  assert.equal(got.ask, 0);
  assert.ok(pool > 0);
  // The daily job pays the pool into a goal that has grown since.
  execFileSync(process.execPath, [cli, 'd1', 'execute', 'pawrunway', '--local', '--persist-to', dir, '--command', `UPDATE campaigns SET skipped = 40 WHERE id = '${b.id}'`], { cwd: root, stdio: 'ignore' });
  assert.ok((await fetch(`${base}/__scheduled?cron=17+1+*+*+*`)).ok);
  const later = sql(`SELECT (SELECT amount FROM pool) AS pool, (SELECT SUM(amount) FROM entries WHERE kind = 'pool') AS paid, (SELECT SUM(amount) FROM entries WHERE kind = 'release') AS freed`)[0];
  assert.equal(later.pool, 0);
  assert.equal(later.paid + later.pool, later.freed);
});

test('one visitor cannot create campaigns without end', async () => {
  let status = 201;
  for (let i = 0; i < 12 && status === 201; i++) status = (await call('', { method: 'POST', data: form() })).status;
  assert.equal(status, 429);
});
