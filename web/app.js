import { carePlan, allocate } from './model.js';

const $ = (s, el = document) => el.querySelector(s);
const main = $('#main');
const dialog = $('#dialog');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const rm = (n) => `RM${Math.round(n).toLocaleString('en-MY')}`;
const clamp = (n, a, b) => Math.min(b, Math.max(a, Number(n) || 0));
const age = (m) => (m < 24 ? `${m} month${m === 1 ? '' : 's'}` : `${Math.floor(m / 12)} years`);
const KEY = 'pawrunway.v2';
const MAX_GIFT = 5000;
let model;
let turn = 0; // goes up on every page change, so a slow reply cannot draw over a newer page

// ---------- Invented demo pets, drawn as SVG so no real photos are used ----------
function drawing(type, fur, bg) {
  const ears = type === 1
    ? `<g fill="${fur}"><ellipse cx="118" cy="150" rx="26" ry="58"/><ellipse cx="282" cy="150" rx="26" ry="58"/></g><ellipse cx="118" cy="150" rx="26" ry="58" fill="#0003"/><ellipse cx="282" cy="150" rx="26" ry="58" fill="#0003"/>`
    : `<path d="M122 128l10-78 58 48zM278 128l-10-78-58 48z" fill="${fur}"/><path d="M136 112l5-38 28 24zM264 112l-5-38-28 24z" fill="#f3a6a0"/>`;
  const extra = type === 1
    ? '<ellipse cx="200" cy="186" rx="42" ry="32" fill="#fff9"/>'
    : '<path d="M150 180l-56-8M150 190l-56 6M250 180l56-8M250 190l56 6" stroke="#14343b" stroke-width="3"/>';
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="400" height="300" fill="${bg}"/><ellipse cx="200" cy="318" rx="104" ry="88" fill="${fur}"/><ellipse cx="200" cy="152" rx="88" ry="80" fill="${fur}"/>${ears}${extra}<circle cx="168" cy="146" r="10" fill="#14343b"/><circle cx="232" cy="146" r="10" fill="#14343b"/><path d="M188 172h24l-12 13z" fill="#14343b"/><path d="M200 185q-14 18-26 6M200 185q14 18 26 6" fill="none" stroke="#14343b" stroke-width="4"/></svg>`)}`;
}
const base = { Gender: 1, MaturitySize: 2, FurLength: 1, Vaccinated: 1, Dewormed: 1, Sterilized: 1, Health: 1,
  Quantity: 1, Fee: 0, VideoAmt: 0, PhotoAmt: 3, BreedGroup: 1, ColorCount: 1 };
const DEMO = [
  { id: 'kopi', name: 'Kopi', rescuer: 'Demo rescuer A', daily: 6, medical: 0, day: 12, raised: 95, photo: drawing(1, '#a86f42', '#cfe5dd'),
    pet: { ...base, Type: 1, Age: 60, Gender: 1, PhotoAmt: 2, Description: 'Kopi is a calm older dog who walks well on a lead and likes to nap near people. He is fine with other dogs.' } },
  { id: 'mochi', name: 'Mochi', rescuer: 'Demo rescuer B', daily: 4, medical: 60, day: 2, raised: 30, photo: drawing(2, '#f0e2c8', '#c9dcea'),
    pet: { ...base, Type: 2, Age: 3, Gender: 2, MaturitySize: 1, Vaccinated: 2, Sterilized: 2, PhotoAmt: 6, BreedGroup: 2, Description: 'Mochi was found under a parked car and is now eating well. She plays hard and then sleeps on your lap.' } },
  { id: 'arang', name: 'Arang', rescuer: 'Demo rescuer A', daily: 5, medical: 0, day: 41, raised: 120, photo: drawing(2, '#5a6470', '#f3dfae'),
    pet: { ...base, Type: 2, Age: 30, Gender: 1, PhotoAmt: 1, BreedGroup: 2, Description: 'Arang is shy at first. Give him an hour and he will follow you from room to room.' } },
];

// ---------- State ----------
// Demo pets live in this browser. Real campaigns live on the server, and their money never mixes.
// "mine" holds the ids and private owner keys of campaigns made here.
const empty = () => ({ mine: [], gifts: {}, days: {}, adopted: {}, pool: 0 });
function load() {
  try { return { ...empty(), ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return empty(); }
}
let state = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); return true; } catch { return false; }
}
const demo = (id) => DEMO.find((c) => c.id === id);
const keyOf = (id) => state.mine.find((m) => m.id === id)?.key;
function view(c) {
  const day = state.days[c.id] ?? c.day;
  const plan = carePlan(model, c.pet, c.daily, c.medical, day);
  const raised = c.raised + (state.gifts[c.id] || 0);
  return { plan, day, raised, ...allocate(plan.stages, raised, day) };
}

async function api(path, { method = 'GET', data, key } = {}) {
  let res;
  try {
    res = await fetch(`/api/campaigns${path}`, { method, body: data && JSON.stringify(data),
      headers: { ...(data && { 'content-type': 'application/json' }), ...(key && { 'x-owner-key': key }) } });
  } catch { throw new Error('No connection to the server. Check your internet and try again.'); }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(out.error || 'The server had a problem. Try again.'), { status: res.status });
  return out;
}
// Same shape for demo pets and shared campaigns.
async function get(id) {
  const c = demo(id);
  if (c) return { ...c, v: view(c), adopted: state.adopted[id] || null, demo: true };
  return api(`/${encodeURIComponent(id)}`);
}
const shareUrl = (id) => `${location.origin}/c/${id}`;

const runway = (v) => `<div class="runway" role="img" aria-label="${v.stages.map((s) => `${s.name}: ${s.open ? `${rm(s.got)} of ${rm(s.goal)}` : 'not open'}`).join(', ')}">${v.stages.map((s) => `<div class="seg ${s.open ? '' : 'shut'}"><i style="width:${s.goal ? (100 * s.got) / s.goal : 0}%"></i></div>`).join('')}</div>`;

// ---------- Pages ----------
const card = (c) => `<a class="card pet" href="#/pet/${esc(c.id)}"><img src="${esc(c.photo)}" alt="${esc(c.name)}"><div class="in"><h3>${esc(c.name)}${c.adopted ? '' : `, day ${c.v.day}`}</h3>${c.adopted ? '<p>Has a home</p>' : `${runway(c.v)}<p>${c.v.ask ? `<strong>${rm(c.v.ask)}</strong> still needed for this stage` : 'This stage is covered'}</p>`}</div></a>`;

async function home() {
  const t = turn;
  const pets = DEMO.filter((c) => !state.adopted[c.id]).map((c) => card({ ...c, v: view(c) })).join('');
  main.innerHTML = `<section class="hero"><h1>Fund the next stretch, not the unknown.</h1>
    <p>Nobody can promise how long a rescue pet will wait for a home. PawRunway splits care into three stages and asks only for the one happening now. If the pet is adopted early, the money left over moves to the next pet.</p>
    <a class="btn" href="#/new">Start a campaign</a><div class="strip"></div></section>
    <section id="mine"></section>
    <h2>Demo pets to try</h2><div class="grid">${pets || '<p>Every demo pet has been adopted.</p>'}</div>
    ${state.pool ? `<p class="muted" style="margin-top:20px">${rm(state.pool)} is waiting for the next pet that needs it.</p>` : ''}
    ${Object.keys(state.gifts).length || Object.keys(state.days).length || !pets ? '<p style="margin-top:20px"><button class="ghost" id="reset">Reset demo pets</button></p>' : ''}`;
  if ($('#reset')) $('#reset').onclick = () => { state = { ...empty(), mine: state.mine }; save(); home(); };
  if (!state.mine.length) return;
  const found = await Promise.allSettled(state.mine.map((m) => get(m.id)));
  if (t !== turn) return;
  const gone = state.mine.filter((_, i) => found[i].reason?.status === 404).map((m) => m.id);
  if (gone.length) { state.mine = state.mine.filter((m) => !gone.includes(m.id)); save(); }
  const ok = found.filter((f) => f.status === 'fulfilled').map((f) => f.value);
  const failed = found.length - ok.length - gone.length;
  $('#mine').innerHTML = `${ok.length ? `<h2>Your campaigns</h2><div class="grid" style="margin-bottom:32px">${ok.map(card).join('')}</div>` : ''}${failed ? '<p class="err">Some of your campaigns could not be loaded. Reload to try again.</p>' : ''}`;
}

async function campaign(id, note = '') {
  const t = turn;
  let c;
  try { c = await get(id); } catch (e) { if (t === turn) missing(e); return; }
  if (t !== turn) return;
  const { v } = c;
  const done = c.adopted;
  const key = keyOf(id);
  main.innerHTML = `<div class="two"><section><img class="photo" src="${esc(c.photo)}" alt="${esc(c.name)}"><h1>${esc(c.name)}</h1>
    <p class="muted">${c.pet.Type === 1 ? 'Dog' : 'Cat'}, ${age(c.pet.Age)}. Cared for by ${esc(c.rescuer)}.</p><p>${esc(c.pet.Description)}</p></section>
    <section class="card">${done ? `<h2>${esc(c.name)} has a home</h2><p>${done.moved ? `${rm(done.moved)} left over goes to the next pets. ` : ""}Thank you to everyone who gave.</p>` : `<p class="muted">Day ${v.day} in care</p>
    ${v.ask ? `<p><span class="big">${rm(v.ask)}</span><br>expected for the rest of this stage</p>` : `<p><span class="big">Covered</span><br>Nothing more is needed today. If the wait runs longer than expected, the goal rises a little each day.</p>`}
    ${runway(v)}<table><thead><tr><th>Stage</th><th>Chance it is needed</th><th>Funded</th></tr></thead><tbody>${v.stages.map((s) => `<tr><td>${s.name}<br><span class="muted">days ${s.from ? s.from + 1 : 0}–${s.to}</span></td><td>${s.open ? 'Open now' : `${Math.round(s.chance * 100)}% at listing`}</td><td>${s.open ? `${rm(s.got)} of ${rm(s.goal)}` : `${rm(s.goal)} if it opens`}</td></tr>`).join('')}</tbody></table>
    <div class="actions">${v.ask ? '<button id="give">Give to this stage</button>' : ''}<a class="btn ghost" href="#/buddy/${esc(id)}">Make a buddy card</a></div>
    <p class="muted">${rm(c.daily)} a day covers ${c.pet.Quantity > 1 ? 'food and basics for each pet' : `${esc(c.name)}'s food and basics`}${c.medical ? `, plus ${rm(c.medical)} for vet care in the first week` : ''}. Set by the rescuer.</p>`}</section></div>
    ${c.demo ? '' : `<section class="card"><h2>Share ${esc(c.name)}'s campaign</h2><label>Link<input id="link" readonly value="${esc(shareUrl(id))}"></label><div class="actions"><button class="ghost" id="copy">Copy link</button></div></section>`}
    <section class="card"><h2>For the rescuer</h2><p>Expected care within 100 days: <strong>${Math.round(v.plan.expectedDays)} days, about ${rm(v.plan.expectedCost)}</strong>. The full 100 days would cost ${rm(v.plan.maxCost)}. This is an estimate from the listing details, not a promise.</p>
    <div class="actions"><button class="ghost" id="poster">Download poster</button></div></section>
    ${key ? `<section class="card"><h2>Manage this campaign</h2><p>Only you can see this. To manage it from another device, open your private link there. Anyone with that link can close the campaign, so keep it to yourself.</p>
    <div class="actions"><button class="ghost" id="private">Copy private link</button>${done ? '' : '<button class="ghost" id="skip">Test: skip ahead 7 days</button><button class="ghost" id="home">Mark as adopted</button>'}<button class="ghost" id="remove">Delete campaign</button></div></section>` : ''}
    ${c.demo && !done ? `<section class="card demo"><h3>Demo controls</h3><label>Move time forward: day <output id="dayout">${v.day}</output><input id="day" type="range" min="0" max="100" value="${v.day}"></label><div class="actions"><button class="ghost" id="adopt">Mark as adopted</button></div></section>` : ''}
    <p id="status" role="status">${esc(note)}</p>`;
  const say = (m) => { if ($('#status')) $('#status').textContent = m; };
  const on = (sel, fn) => { if ($(sel)) $(sel).onclick = fn; };
  const copy = async (text, message) => {
    try { await navigator.clipboard.writeText(text); say(message); } catch { prompt('Copy this link:', text); }
  };
  on('#give', () => checkout(c, v.ask));
  on('#poster', () => poster(c, v));
  on('#copy', () => copy(shareUrl(id), 'Link copied.'));
  on('#private', () => copy(`${location.origin}/#/pet/${id}/${key}`, 'Private link copied. Keep it to yourself.'));
  const act = (question, path, options, after) => async (e) => {
    if (question && !confirm(question)) return;
    e.target.disabled = true;
    try { await api(`/${id}${path}`, { method: 'POST', key, ...options }); if (t === turn) after(); } catch (err) { say(err.message); e.target.disabled = false; }
  };
  on('#skip', act('', '/skip', { data: { days: 7 } }, () => campaign(id, 'Moved ahead 7 days.')));
  on('#home', act(`Mark ${c.name} as adopted? This closes the campaign and cannot be undone.`, '/adopt', {}, () => campaign(id)));
  on('#remove', act(`Delete ${c.name}'s campaign and photo for everyone? This cannot be undone.`, '', { method: 'DELETE' }, () => {
    state.mine = state.mine.filter((m) => m.id !== id);
    save();
    location.hash = '#/';
  }));
  const slider = $('#day');
  if (slider) {
    slider.oninput = () => { $('#dayout').textContent = slider.value; };
    slider.onchange = async () => { state.days[id] = Number(slider.value); settlePool(); save(); await campaign(id); $('#day')?.focus(); };
    $('#adopt').onclick = () => adopt(demo(id), v);
  }
}

// Unspent money = raised minus care already used, passed to pets with an open need.
function adopt(c, v) {
  const used = v.day * c.daily * c.pet.Quantity + c.medical;
  const left = Math.max(0, Math.round(v.raised - used));
  state.adopted[c.id] = { moved: left };
  state.pool += left;
  settlePool();
  save();
  campaign(c.id);
}

// Pays pooled money out to open stages. Runs whenever a new need can appear.
function settlePool() {
  for (const c of DEMO) {
    if (!state.pool) return;
    if (state.adopted[c.id]) continue;
    const give = Math.min(state.pool, view(c).ask);
    state.gifts[c.id] = (state.gifts[c.id] || 0) + give;
    state.pool -= give;
  }
}

function checkout(c, ask, fixed) {
  const options = fixed ? [fixed] : [...new Set([1, 3, 7].map((d) => Math.min(ask, d * c.daily * c.pet.Quantity)))];
  dialog.innerHTML = `<h2>Give to ${esc(c.name)}</h2><p class="muted">Test checkout. No real money moves and no card details are asked for.</p>
    <form id="pay"><label>Amount in RM<input id="amount" type="number" min="1" max="${Math.min(MAX_GIFT, fixed || ask)}" step="1" value="${options.at(-1)}" ${fixed ? 'readonly' : ''} required></label>
    ${fixed ? '' : `<div class="actions">${options.map((o) => `<button type="button" class="ghost" data-a="${o}">${rm(o)}</button>`).join('')}</div>`}
    <p id="payerr" class="err" role="alert"></p><div class="actions"><button id="payb">Complete test payment</button><button type="button" class="ghost" id="cancel">Cancel</button></div></form>`;
  dialog.querySelectorAll('[data-a]').forEach((b) => { b.onclick = () => { $('#amount').value = b.dataset.a; }; });
  $('#cancel').onclick = () => dialog.close();
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(false);
    const requestId = crypto.randomUUID(); // a retry after a lost reply is counted once
    $('#pay').onsubmit = async (e) => {
      e.preventDefault();
      const n = Math.floor(Number($('#amount').value));
      if (!(n >= 1 && n <= MAX_GIFT)) return;
      const t = turn;
      const button = $('#payb');
      button.disabled = true;
      $('#amount').readOnly = true;
      try {
        if (c.demo) { state.gifts[c.id] = (state.gifts[c.id] || 0) + n; save(); } else await api(`/${c.id}/gifts`, { method: 'POST', data: { amount: n, requestId } });
      } catch (err) {
        $('#payerr').textContent = err.message;
        button.disabled = false;
        if (err.status && !fixed) $('#amount').readOnly = false;
        return;
      }
      resolve(true);
      if (t !== turn) return;
      dialog.close();
      if (!fixed) campaign(c.id, `Thank you. ${rm(n)} added as a test payment.`);
    };
    dialog.showModal();
  });
}

// ---------- New campaign ----------
const select = (name, label, opts, value) => `<label>${label}<select name="${name}">${opts.map(([v, t]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`;
const number = (name, label, value, max) => `<label>${label}<input name="${name}" type="number" min="0" max="${max}" step="1" value="${value}" required></label>`;
const yes = [[1, 'Yes'], [2, 'No'], [3, 'Not sure']];

function create() {
  let photo = null;
  main.innerHTML = `<h1>Start a campaign</h1><form id="new" class="two"><div class="card">
    <fieldset><legend>The pet</legend><div class="row"><label>Name<input name="name" maxlength="40" required></label>${select('Type', 'Animal', [[1, 'Dog'], [2, 'Cat']], 1)}${number('Age', 'Age in months', 12, 255)}</div>
    <div class="row">${select('Gender', 'Sex', [[1, 'Male'], [2, 'Female'], [3, 'Mixed group']], 1)}${select('BreedGroup', 'Breed', [[1, 'Mixed'], [2, 'Domestic cat'], [0, 'Named breed']], 1)}${select('MaturitySize', 'Adult size', [[1, 'Small'], [2, 'Medium'], [3, 'Large'], [4, 'Extra large']], 2)}</div>
    <div class="row">${select('FurLength', 'Fur', [[1, 'Short'], [2, 'Medium'], [3, 'Long']], 1)}${select('ColorCount', 'Coat colours', [[1, 'One'], [2, 'Two'], [3, 'Three']], 1)}${number('Quantity', 'How many pets', 1, 20)}</div></fieldset>
    <fieldset><legend>Health</legend><div class="row">${select('Vaccinated', 'Vaccinated', yes, 3)}${select('Dewormed', 'Dewormed', yes, 3)}${select('Sterilized', 'Neutered', yes, 3)}${select('Health', 'Condition', [[1, 'Healthy'], [2, 'Minor injury'], [3, 'Serious injury']], 1)}</div></fieldset>
    <fieldset><legend>The listing</legend><label>Photo<input id="photo" type="file" accept="image/png,image/jpeg,image/webp"></label><div id="tips" class="muted" aria-live="polite">Avoid photos that show people, addresses or phone numbers.</div>
    <div class="row" style="margin-top:14px">${number('PhotoAmt', 'Photos in the listing', 1, 30)}${number('VideoAmt', 'Videos', 0, 8)}${number('Fee', 'Adoption fee, RM', 0, 3000)}</div>
    <label>Description<textarea name="Description" rows="5" maxlength="2000" required></textarea></label></fieldset>
    <fieldset><legend>Costs</legend><div class="row">${number('daily', 'Care per pet per day, RM', 6, 500)}${number('medical', 'Vet costs now, RM', 0, 20000)}</div><label>Your name or shelter<input name="rescuer" maxlength="60" required></label></fieldset></div>
    <aside class="card" id="preview" aria-live="polite"></aside>
    <div class="card"><p class="muted">Anyone with the link can see the photo and details you enter here. Only use a photo you have the right to share. The campaign is removed after 150 days, and you can delete it sooner.</p><p id="err" class="err" role="alert"></p><button id="go">Create campaign</button></div></form>`;
  const form = $('#new');
  const read = () => {
    const f = Object.fromEntries(new FormData(form));
    const pet = { Description: f.Description.trim() };
    for (const k of model.features) if (k !== 'DescLength') pet[k] = Number(f[k]);
    pet.Quantity = clamp(pet.Quantity, 1, 20);
    return { name: f.name.trim(), rescuer: f.rescuer.trim(), daily: clamp(f.daily, 0, 500), medical: clamp(f.medical, 0, 20000), pet };
  };
  const preview = () => {
    const c = read();
    const plan = carePlan(model, c.pet, c.daily, c.medical);
    $('#preview').innerHTML = `<h2>Care plan</h2><p><span class="big">${rm(plan.stages[0].goal)}</span><br>is all you ask for on day one</p><table><thead><tr><th>Stage</th><th>Chance needed</th><th>Goal</th></tr></thead><tbody>${plan.stages.map((s) => `<tr><td>${s.name}</td><td>${s.id ? `${Math.round(s.chance * 100)}%` : 'Always'}</td><td>${rm(s.goal)}</td></tr>`).join('')}</tbody></table><p style="margin-top:14px">Plan for about <strong>${Math.round(plan.expectedDays)} days</strong> and <strong>${rm(plan.expectedCost)}</strong> within the 100-day window.</p><p class="muted">Based on how long pets with similar listings waited. It cannot tell you that changing a detail will get a pet adopted sooner.</p>`;
  };
  form.oninput = preview;
  preview();
  $('#photo').onchange = async (e) => {
    const file = e.target.files[0];
    photo = null;
    if (!file) return;
    try {
      const r = await readPhoto(file);
      photo = r.url;
      $('#tips').textContent = r.tips.length ? r.tips.join(' ') : 'The photo is sharp, bright and large enough.';
    } catch { $('#tips').textContent = 'That file could not be read. Use a JPG, PNG or WebP image.'; }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const c = read();
    if (!photo) { $('#err').textContent = 'Add a photo of the pet.'; $('#photo').focus(); return; }
    if (c.daily < 1) { $('#err').textContent = 'Daily care must be at least RM1.'; return; }
    const t = turn;
    $('#go').disabled = true;
    $('#err').textContent = '';
    try {
      const made = await api('', { method: 'POST', data: { ...c, photo } });
      state.mine.unshift(made);
      const kept = save();
      if (t !== turn) return;
      if (!kept) alert('This browser cannot save your owner key. Copy the private link on the next page before you leave.');
      location.hash = `#/pet/${made.id}`;
    } catch (err) {
      if (t !== turn) return;
      $('#err').textContent = err.message;
      $('#go').disabled = false;
    }
  };
}

function image(src) {
  return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
}
// Simple checks: size, brightness, and edge strength (variance of the Laplacian) for blur.
async function readPhoto(file) {
  const blob = URL.createObjectURL(file);
  try {
    const img = await image(blob);
    const scale = Math.min(1, 900 / Math.max(img.width, img.height));
    const cv = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0, cv.width, cv.height);
    const { data, width: w, height: h } = g.getImageData(0, 0, cv.width, cv.height);
    const y = new Float32Array(w * h);
    let sum = 0;
    for (let i = 0; i < y.length; i++) sum += y[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    let a = 0, b = 0, n = 0;
    for (let r = 1; r < h - 1; r++) for (let c = 1; c < w - 1; c++) {
      const i = r * w + c;
      const l = 4 * y[i] - y[i - 1] - y[i + 1] - y[i - w] - y[i + w];
      a += l; b += l * l; n++;
    }
    const tips = [];
    if (Math.min(img.width, img.height) < 400) tips.push('This photo is small. Try one at least 400 pixels wide.');
    if (sum / y.length < 70) tips.push('It looks dark. Face the pet toward a window.');
    if (n && b / n - (a / n) ** 2 < 60) tips.push('It may be blurry. Hold still and focus on the eyes.');
    let quality = 0.8;
    let url = cv.toDataURL('image/jpeg', quality); // drawing it again also drops location data
    while (url.length > 380000 && quality > 0.3) url = cv.toDataURL('image/jpeg', quality -= 0.1);
    return { url, tips };
  } finally { URL.revokeObjectURL(blob); }
}

// ---------- Poster and buddy card ----------
function cover(g, img, x, y, w, h) {
  const s = Math.max(w / img.width, h / img.height);
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.drawImage(img, x + (w - img.width * s) / 2, y + (h - img.height * s) / 2, img.width * s, img.height * s);
  g.restore();
}
function fit(g, text, x, y, size, width) {
  do { g.font = `700 ${size}px "Trebuchet MS", sans-serif`; size -= 2; } while (g.measureText(text).width > width && size > 14);
  g.fillText(text, x, y);
}
function download(cv, name) {
  cv.toBlob((b) => {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(b), download: `${name.replace(/[^\w-]+/g, '-').slice(0, 40) || 'pet'}.png` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}
const sheet = (h) => {
  const cv = Object.assign(document.createElement('canvas'), { width: 1080, height: h });
  const g = cv.getContext('2d');
  g.fillStyle = '#14343b'; g.fillRect(0, 0, 1080, h);
  g.fillStyle = '#ffc53d'; for (let x = 60; x < 1020; x += 120) g.fillRect(x, h - 60, 74, 12);
  g.fillStyle = '#fff';
  return [cv, g];
};
async function poster(c, v) {
  const [cv, g] = sheet(1350);
  cover(g, await image(c.photo), 0, 0, 1080, 800);
  fit(g, c.name, 60, 920, 96, 960);
  fit(g, v.ask ? `${rm(v.ask)} covers this stage of care` : 'This stage of care is covered', 60, 1010, 52, 960);
  g.font = '34px "Segoe UI", sans-serif';
  g.fillText(`${rm(c.daily)} pays for one day. We only ask for the stage happening now.`, 60, 1090, 960);
  g.fillText(`Cared for by ${c.rescuer}`, 60, 1150, 960);
  fit(g, c.demo ? 'Made with PawRunway (demo)' : shareUrl(c.id), 60, 1240, 34, 960);
  download(cv, `${c.name}-poster`);
}

async function buddy(id) {
  const t = turn;
  let c;
  try { c = await get(id); } catch (e) { if (t === turn) missing(e); return; }
  if (t !== turn) return;
  if (c.adopted) { location.replace(`#/pet/${id}`); return; }
  const price = 9;
  const { ask } = c.v;
  main.innerHTML = `<h1>Your pet and ${esc(c.name)}</h1><div class="two"><section class="card"><p>Put your own pet on a card with ${esc(c.name)}. The card costs ${rm(price)}, and it goes to ${esc(c.name)}'s care. In a live version, a small payment fee would come out first.</p>
    <label>Your pet's name<input id="bn" maxlength="24"></label><br><label>Your pet's photo<input id="bp" type="file" accept="image/png,image/jpeg,image/webp"></label><p class="muted" id="bt">The photo stays in this browser.</p>
    <button id="bb" disabled>Unlock the card for ${rm(price)}</button>${ask < price ? `<p class="muted">${esc(c.name)}'s stage is already covered, so cards open again when the next stage starts.</p>` : ''}</section><section><canvas id="bc" width="1080" height="1080"></canvas></section></div>`;
  let mine = null;
  let paid = false;
  const draw = async () => {
    const name = $('#bn').value.trim() || 'Your pet';
    const theirs = await image(c.photo);
    const [cv, g] = sheet(1080);
    if (mine) cover(g, mine, 60, 60, 465, 620); else { g.fillStyle = '#2c525a'; g.fillRect(60, 60, 465, 620); g.fillStyle = '#fff'; }
    cover(g, theirs, 555, 60, 465, 620);
    fit(g, `${name} + ${c.name}`, 60, 800, 84, 960);
    fit(g, `${name} helped pay for ${c.name}'s care`, 60, 890, 44, 960);
    if (!paid) { g.globalAlpha = 0.55; g.translate(540, 400); g.rotate(-0.4); g.textAlign = 'center'; fit(g, 'PREVIEW', 0, 0, 190, 900); }
    const out = $('#bc');
    out?.getContext('2d').drawImage(cv, 0, 0);
    return cv;
  };
  $('#bn').oninput = draw;
  $('#bp').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { mine = await image((await readPhoto(f)).url); $('#bb').disabled = !paid && ask < price; draw(); } catch { $('#bt').textContent = 'That file could not be read. Use a JPG, PNG or WebP image.'; }
  };
  $('#bb').onclick = async () => {
    if (!paid) paid = await checkout(c, price, price);
    if (!paid) return;
    $('#bb').textContent = 'Download the card';
    download(await draw(), `${c.name}-buddy-card`);
  };
  draw();
}

function how() {
  main.innerHTML = `<h1>How it works</h1><div class="two"><section class="card"><h2>Three stages, one at a time</h2><p>Care is planned for 100 days: the first week, days 8 to 30, and days 31 to 100. A campaign asks only for the stage the pet is in. The next stage opens if the pet is still waiting.</p><p>Each goal is the care given so far plus the care the model expects for the rest of the stage. It updates daily, so a pet that waits longer than expected is still covered.</p><p>If a pet is adopted, whatever has not been spent moves to other pets with an open stage.</p></section>
    <section class="card"><h2>What the model does</h2><p>It estimates the chance that a pet is still waiting after 7, 30 and 90 days, using listing details such as age, size and health. Those chances set the goal for each stage. Donors also see how likely a later stage is.</p><p>It is small enough to run in the browser while a rescuer fills in the form. The server runs the same model to set the goal, so nobody can change the amount from their side.</p></section>
    <section class="card"><h2>Where the money goes</h2><p>In a live version, a payment provider would collect the money and pay the verified rescuer or shelter. This demo only simulates payments. The server keeps a record of every test gift and every transfer between campaigns.</p></section>
    <section class="card"><h2>Abuse checks a live version needs</h2><p>Verified rescuers, payouts by stage, limits on repeated payments, a bot check at checkout, and server-side records. The demo limits gift sizes and repeated requests, counts a repeated payment once, and keeps new campaigns unlisted.</p></section></div>`;
}
const missing = (e) => { main.innerHTML = `${!e || e.status === 404 ? '<h1>Campaign not found</h1><p>The link may be incomplete, or the rescuer has deleted the campaign.</p>' : `<h1>The campaign did not load</h1><p>${esc(e.message)}</p>`}<a class="btn" href="#/">See all pets</a>`; };

function route() {
  turn++;
  if (dialog.open) dialog.close();
  const [, page, id, key] = location.hash.split('/');
  if (page === 'pet' && /^s[0-9a-f]{20}$/.test(id) && /^[0-9a-f]{48}$/.test(key || '')) { // private owner link
    state.mine = [{ id, key }, ...state.mine.filter((m) => m.id !== id)];
    save();
    history.replaceState(null, '', `#/pet/${id}`);
  }
  if (page === 'new') create();
  else if (page === 'pet') campaign(id);
  else if (page === 'buddy') buddy(id);
  else if (page === 'how') how();
  else if (!page) home();
  else missing();
  scrollTo(0, 0);
}

try {
  const r = await fetch('model.json');
  if (!r.ok) throw new Error(r.status);
  model = await r.json();
  if (model.trained_on === 'synthetic') {
    $('#notice').hidden = false;
    $('#notice').textContent = 'Placeholder model: trained on invented data to test the app. Its estimates are not real.';
  }
  addEventListener('hashchange', () => { if (location.hash !== '#main') { route(); main.focus({ preventScroll: true }); } });
  route();
} catch (e) {
  console.error(e);
  main.innerHTML = '<h1>The wait-time model did not load</h1><p>Check your connection and reload the page.</p>';
}
