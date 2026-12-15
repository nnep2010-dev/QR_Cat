// Core exhibition bot logic (used by the Vercel functions in /api)
import crypto from 'node:crypto';
import FLOW from './flow.js';
import { store } from './store.js';
import { group, commoditiesIn, commodityById, machinesFor, standardMachines, nice, processesFor } from './catalog.js';
import fs from 'node:fs';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const env = (k, d = '') => (process.env[k] ?? d).trim();
const nums = (k) => env(k).split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean);

const cfg = () => ({
  verifyToken: env('VERIFY_TOKEN'),
  appSecret: env('APP_SECRET'),
  waToken: env('WA_TOKEN'),
  phoneNumberId: env('PHONE_NUMBER_ID'),
  graphBase: env('GRAPH_BASE', 'https://graph.facebook.com'),
  graphVersion: env('GRAPH_VERSION', 'v21.0'),
  publicBaseUrl: (env('PUBLIC_BASE_URL') || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/$/, ''),
  forwardUrl: env('FORWARD_URL'),
  staff: nums('STAFF_NUMBERS'),
  testers: nums('TEST_NUMBERS'),
  claimAllNonStaff: env('CLAIM_ALL_NON_STAFF', 'false') === 'true',
  sheetWebhook: env('SHEET_WEBHOOK_URL'),
  salesNotify: nums('SALES_NOTIFY_NUMBERS'),
  adminKey: env('ADMIN_KEY'),
  displayNumber: env('WA_DISPLAY_NUMBER', '919943991015').replace(/\D/g, ''),
  qrText: env('QR_PREFILL_TEXT', 'Hi, please send me the catalogue'),
});

const log = (...a) => console.log(...a);

// ---------- routing ----------
const textOf = (m) => (m.type === 'text' ? m.text?.body || '' : '');
const hasTrigger = (t) => FLOW.triggerWords.some((w) => t.toLowerCase().includes(w.toLowerCase()));
const replyId = (m) => m.interactive?.button_reply?.id || m.interactive?.list_reply?.id || '';

async function isExpoMessage(m, c) {
  if (c.staff.includes(m.from) && !c.testers.includes(m.from)) return false;
  if (replyId(m).startsWith('expo:')) return true;
  if (hasTrigger(textOf(m))) return true;
  let s = null;
  try { s = await store().getSession(m.from); } catch (e) { log('SESSION LOOKUP FAILED – passing message to task manager', e.message); }
  if (s && Date.now() - new Date(s.updated_at).getTime() < SESSION_TTL_MS) return true;
  return c.claimAllNonStaff;
}

// ---------- WhatsApp senders ----------
async function wa(c, to, payload) {
  const res = await fetch(`${c.graphBase}/${c.graphVersion}/${c.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.waToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, ...payload }),
  });
  if (!res.ok) log('SEND FAILED', to, res.status, await res.text());
  return res.ok;
}
// WhatsApp caches files fetched by link: a version tag that changes on every deploy makes it fetch the new file
const fileVersion = () => (env('FILE_VERSION') || process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || '').slice(0, 12);
const fileUrl = (c, file) => { const v = fileVersion(); return `${c.publicBaseUrl}/files/${encodeURIComponent(file)}${v ? `?v=${v}` : ''}`; };
const sendText = (c, to, body) => wa(c, to, { type: 'text', text: { body } });
const sendDoc = (c, to, file, filename) =>
  wa(c, to, { type: 'document', document: { link: fileUrl(c, file), filename: filename || file } });
const sendButtons = (c, to, text, opts) =>
  wa(c, to, {
    type: 'interactive',
    interactive: { type: 'button', body: { text }, action: { buttons: opts.map((o) => ({ type: 'reply', reply: { id: o.id, title: o.title.slice(0, 20) } })) } },
  });
const sendList = (c, to, text, button, rows) =>
  wa(c, to, {
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text },
      action: {
        button: button.slice(0, 20),
        sections: [{ title: 'Options', rows: rows.map((r) => {
          const title = r.title.length > 24 ? r.title.slice(0, 23) + '…' : r.title;
          const description = r.description || (r.title.length > 24 ? r.title : '');
          return description ? { id: r.id, title, description: description.slice(0, 72) } : { id: r.id, title };
        }) }],
      },
    },
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// WhatsApp lists hold max 10 rows: show 9 + "More options" when longer
function pagedList(c, to, text, button, rows, stage, page = 0) {
  const rest = rows.slice(page * 9);
  const shown = rest.length <= 10 ? rest : [...rest.slice(0, 9), { id: `expo:more:${stage}:${page + 1}`, title: 'More options ›', description: 'See the rest of the list' }];
  return sendList(c, to, text, button, shown);
}

// ---------- questionnaire stages ----------
// group → commodity → machine are built from the Commodity Process Library; the rest come from flow.js
const STAGES = ['group', 'commodity', 'machine', ...FLOW.questions.map((q) => q.id)];
const ANSWER_IDS = STAGES;
const stageIdx = (id) => STAGES.indexOf(id);

function ask(c, to, s, page = 0, prefix = '') {
  const stage = STAGES[s.step];
  const body = (t) => (prefix ? prefix + '\n\n' + t : t);
  if (stage === 'group') {
    const rows = FLOW.groups.map((g) => ({ id: `expo:group:${g.key}`, title: g.title, description: g.description }));
    return pagedList(c, to, body(FLOW.groupQuestion), 'Choose product', rows, stage, page);
  }
  if (stage === 'commodity') {
    const rows = commoditiesIn(s.answers._group).map((x) => ({ id: `expo:com:${x.id}`, title: nice(x.name) }));
    rows.push({ id: 'expo:com:_other', title: 'Other / not listed' });
    return pagedList(c, to, body(FLOW.commodityQuestion.replace('{group}', s.answers.group)), 'Choose', rows, stage, page);
  }
  if (stage === 'machine') {
    const rows = (s.answers._machines || []).map((mm, i) => ({ id: `expo:mac:${i}`, title: mm.title, description: mm.description }));
    return pagedList(c, to, body(FLOW.machineQuestion.replace('{commodity}', s.answers.commodity)), 'Choose machine', rows, stage, page);
  }
  const q = FLOW.questions.find((x) => x.id === stage);
  const opts = (q.options || []).map((title, i) => ({ id: `expo:${q.id}:${i}`, title }));
  if (q.type === 'buttons') return sendButtons(c, to, body(q.text), opts);
  if (q.type === 'list') return pagedList(c, to, body(q.text), q.button || 'Choose', opts, stage, page);
  return sendText(c, to, body(q.text));
}

// Settings for the chosen group, plus any commodity-specific override from flow.js (overrides win)
function rules(s) {
  const g = group(s.answers._group) || {};
  const name = String(s.answers.commodity || '').trim().toLowerCase();
  const key = Object.keys(FLOW.commodityOverrides || {}).find((k) => k.trim().toLowerCase() === name);
  const o = key ? FLOW.commodityOverrides[key] : {};
  return {
    machines: o.machines || g.machines,
    excludeMachines: [...(g.excludeMachines || []), ...(o.excludeMachines || [])],
    skipQuestions: [...(g.skipQuestions || []), ...(o.skipQuestions || [])],
  };
}

function setCommodity(s, name, id) {
  s.answers.commodity = name;
  s.answers._commodityId = id || null;
  const r = rules(s);
  let list = r.machines ? r.machines.map((title) => ({ title })) : id ? machinesFor(id) : standardMachines();
  list = list.filter((mm) => !r.excludeMachines.includes(mm.title));
  s.answers._machines = list;
  s.step = stageIdx('machine');
  // Only one machine → choose it automatically and tell the visitor in the next question
  if (list.length === 1) {
    s.answers.machine = list[0].title;
    s.answers._note = `Machine for ${name}: *${list[0].title}*`;
    advance(s);
  }
}

// Machine options for a group + commodity (same rules as the WhatsApp questions)
export function machineList(groupKey, name, id) {
  const s = { answers: { _group: groupKey }, step: 0 };
  setCommodity(s, name, id);
  return s.answers._machines.map((m) => m.title);
}

// Next stage, skipping questions the chosen group/commodity doesn't need
function advance(s) {
  const skip = rules(s).skipQuestions;
  s.step += 1;
  while (s.step < STAGES.length && skip.includes(STAGES[s.step])) s.step += 1;
}

// Applies the visitor's reply to the current stage. Returns true if accepted.
function applyAnswer(s, rid, text) {
  const stage = STAGES[s.step];
  const [, kind, val] = rid.split(':');
  if (stage === 'group') {
    const g = kind === 'group' && group(val);
    if (!g) return false;
    s.answers.group = g.title; s.answers._group = g.key;
    const list = commoditiesIn(g.key);
    if (list.length === 1) setCommodity(s, nice(list[0].name), list[0].id);
    else if (list.length === 0) setCommodity(s, g.title, null);
    else s.step = stageIdx('commodity');
    return true;
  }
  if (stage === 'commodity') {
    if (kind !== 'com') return false;
    if (val === '_other') { setCommodity(s, `Other (${s.answers.group})`, null); return true; }
    const x = commodityById(val);
    if (!x) return false;
    setCommodity(s, nice(x.name), x.id);
    return true;
  }
  if (stage === 'machine') {
    const mm = kind === 'mac' && (s.answers._machines || [])[Number(val)];
    if (!mm) return false;
    s.answers.machine = mm.title; advance(s);
    return true;
  }
  const q = FLOW.questions.find((x) => x.id === stage);
  if (q.type === 'text') {
    if (text.length < 2) return false;
    s.answers[q.id] = text; advance(s);
    return true;
  }
  if (kind === q.id && q.options[Number(val)] !== undefined) { s.answers[q.id] = q.options[Number(val)]; advance(s); return true; }
  return false;
}

// ---------- conversation ----------
async function handleExpo(c, m, profileName) {
  const db = store();
  const from = m.from;
  const text = textOf(m).trim();
  const rid = replyId(m);
  let s = await db.getSession(from);

  if (rid.startsWith('expo:brochure:')) {
    const b = FLOW.brochures[Number(rid.split(':')[2])];
    if (b) await sendDoc(c, from, b.file, b.filename || `${b.title}.pdf`);
    if (s) await db.saveSession(s);
    return;
  }

  if (hasTrigger(text) || !s) {
    s = { phone: from, step: 0, answers: {}, name: profileName || '', done: false, started_at: new Date().toISOString(), finished_at: null, last_done_reply: null };
    await db.saveSession(s);
    await sendText(c, from, FLOW.welcome);
    await sendDoc(c, from, FLOW.catalogue.file, FLOW.catalogue.filename);
    await sleep(Number(env('DOC_DELAY_MS', '3000'))); // let the PDF arrive before the next messages
    await sendText(c, from, FLOW.websiteLine);
    await sleep(Number(env('MSG_DELAY_MS', '800')));
    await ask(c, from, s, 0, FLOW.intro); // questions always come last
    return;
  }

  if (s.done) {
    if (!s.last_done_reply || Date.now() - new Date(s.last_done_reply).getTime() > 10 * 60 * 1000) {
      s.last_done_reply = new Date().toISOString();
      await sendText(c, from, FLOW.alreadyDone);
    }
    await db.saveSession(s);
    return;
  }

  // "More options" on a long list
  if (rid.startsWith('expo:more:')) {
    const [, , stage, page] = rid.split(':');
    if (stage === STAGES[s.step]) return ask(c, from, s, Number(page));
  }

  s.answers = { ...s.answers };
  if (!applyAnswer(s, rid, text)) {
    const q = FLOW.questions.find((x) => x.id === STAGES[s.step]);
    if (q && q.type === 'text') return sendText(c, from, 'Please type your answer as a message 🙂');
    await sendText(c, from, FLOW.pleaseChoose);
    return ask(c, from, s);
  }

  if (s.step < STAGES.length) {
    const note = s.answers._note;
    delete s.answers._note;
    await db.saveSession(s);
    return ask(c, from, s, 0, note || '');
  }

  s.done = true;
  s.finished_at = new Date().toISOString();
  await db.saveSession(s);
  await saveLead(c, s);
  await sendText(c, from, FLOW.thankYou);
  if (FLOW.brochures.length) {
    const rows = FLOW.brochures.slice(0, 10).map((b, i) => ({ id: `expo:brochure:${i}`, title: b.title }));
    await sendList(c, from, FLOW.brochurePrompt, 'View brochures', rows);
  }
}

const publicAnswers = (a) => Object.fromEntries(Object.entries(a || {}).filter(([k]) => !k.startsWith('_')));

async function saveLead(c, s) {
  const answers = publicAnswers(s.answers);
  await store().addLead({ phone: s.phone, whatsapp_name: s.name, answers });
  log('LEAD', s.phone, JSON.stringify(answers));
  const row = { time: istTime(s.finished_at), phone: localPhone(s.phone), whatsapp_name: s.name, ...answers };
  const jobs = [];
  if (c.sheetWebhook) {
    jobs.push(fetch(c.sheetWebhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(row) }).catch((e) => log('SHEET FAILED', e.message)));
  }
  if (c.salesNotify.length) {
    const msg = `🆕 *Expo lead*\n📞 +${s.phone} (${s.name || '-'})\n` + ANSWER_IDS.map((k) => `• ${k}: ${answers[k] ?? '-'}`).join('\n');
    for (const n of c.salesNotify) jobs.push(sendText(c, n, msg));
  }
  await Promise.allSettled(jobs);
}

// Indian numbers without the 91 (e.g. 9876543210); foreign numbers keep their country code with +
const localPhone = (p) => (/^91\d{10}$/.test(p) ? p.slice(2) : `+${p}`);

const istTime = (iso) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

// ---------- public handlers ----------
export function verify(searchParams) {
  const c = cfg();
  const ok = searchParams.get('hub.mode') === 'subscribe' && c.verifyToken && searchParams.get('hub.verify_token') === c.verifyToken;
  return ok ? new Response(searchParams.get('hub.challenge'), { status: 200 }) : new Response('forbidden', { status: 403 });
}

function validSignature(c, raw, header) {
  if (!c.appSecret) return true;
  if (!header) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', c.appSecret).update(raw).digest('hex');
  const a = Buffer.from(header), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function forward(c, raw, sig) {
  if (!c.forwardUrl) return 200;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (sig) headers['X-Hub-Signature-256'] = sig;
    const r = await fetch(c.forwardUrl, { method: 'POST', headers, body: raw });
    return r.status;
  } catch (e) {
    log('FORWARD FAILED', e.message);
    return 502;
  }
}

export async function handleWebhook(raw, sig) {
  const c = cfg();
  if (!validSignature(c, raw, sig)) return new Response('bad signature', { status: 401 });
  let body;
  try { body = JSON.parse(raw); } catch { return new Response('bad json', { status: 400 }); }

  const expo = [];
  let others = 0;
  for (const entry of body.entry || []) {
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      if (c.phoneNumberId && v.metadata?.phone_number_id && v.metadata.phone_number_id !== c.phoneNumberId) { others += 1; continue; }
      // Log WhatsApp delivery failures (e.g. the catalogue template not delivered) so they show in Vercel logs
      for (const st of v.statuses || []) {
        if (st.status === 'failed') log('DELIVERY FAILED to', st.recipient_id, JSON.stringify((st.errors || []).map((e) => ({ code: e.code, title: e.title, details: e.error_data?.details || e.message }))));
      }
      const names = Object.fromEntries((v.contacts || []).map((x) => [x.wa_id, x.profile?.name]));
      for (const m of v.messages || []) {
        if (await isExpoMessage(m, c)) expo.push({ m, name: names[m.from] });
        else others += 1;
      }
      if (!(v.messages || []).length) others += 1; // statuses etc.
    }
  }

  for (const { m, name } of expo) {
    try {
      if (await store().firstTime(m.id)) await handleExpo(c, m, name);
    } catch (e) {
      log('HANDLER ERROR', m.from, e.stack || e);
    }
  }
  if (expo.length && !others) return new Response('ok', { status: 200 });
  if (expo.length && others) log('WARN mixed batch – forwarding whole payload too');

  const st = await forward(c, raw, sig);
  return new Response(null, { status: st >= 200 && st < 300 ? 200 : 502 });
}

export async function leadsCsv(key) {
  const c = cfg();
  if (!c.adminKey || key !== c.adminKey) return new Response('not found', { status: 404 });
  const db = store();
  const [leads, sessions] = await Promise.all([db.listLeads(), db.listSessions()]);
  const ids = ANSWER_IDS;
  const total = STAGES.length;
  const completedPhones = new Set(leads.map((r) => r.phone));

  const rows = leads.map((r) => ({ time: r.created_at, status: 'Completed', phone: r.phone, name: r.whatsapp_name, answers: publicAnswers(r.answers) }));
  // People who sent the message but did not finish the questions (and never completed earlier)
  for (const s of sessions) {
    if (s.done || completedPhones.has(s.phone)) continue;
    rows.push({ time: s.started_at || s.updated_at, status: `Incomplete (${Math.min(s.step, total)} of ${total} answered)`, phone: s.phone, name: s.name, answers: publicAnswers(s.answers) });
  }
  rows.sort((a, b) => new Date(a.time) - new Date(b.time));

  const fixed = ['notes', 'sales_status', 'remarks'];
  const extra = [...new Set(rows.flatMap((r) => Object.keys(r.answers)))].filter((k) => !ids.includes(k) && !fixed.includes(k) && k !== 'source');
  const header = ['time', 'status', 'source', 'phone', 'name', ...ids, ...fixed, ...extra];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [header.map(cell).join(',')];
  for (const r of rows) {
    lines.push([istTime(r.time), r.status, r.answers.source || 'WhatsApp', localPhone(r.phone), r.name, ...ids.map((k) => r.answers[k]), ...fixed.map((k) => r.answers[k]), ...extra.map((k) => r.answers[k])].map(cell).join(','));
  }
  return new Response('﻿' + lines.join('\n') + '\n', {
    status: 200,
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="nnep-expo-leads.csv"' },
  });
}

// ---------- scan counting ----------
const BOT_UA = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|curl|wget|python|headless/i;
function deviceOf(ua) {
  if (/iphone|ipad|ipod/i.test(ua)) return 'iPhone';
  if (/android/i.test(ua)) return 'Android';
  return 'Other';
}
export async function recordScan(ua = '') {
  if (!ua || BOT_UA.test(ua)) return; // ignore link-preview robots
  try {
    await Promise.race([store().addScan(deviceOf(ua)), new Promise((r) => setTimeout(r, 1500))]);
  } catch (e) {
    log('SCAN LOG FAILED', e.message); // never block the visitor
  }
}

// ---------- stats page ----------
const istDay = (iso) => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
export async function statsPage(key) {
  const c = cfg();
  if (!c.adminKey || key !== c.adminKey) return new Response('not found', { status: 404 });
  const db = store();
  const [scans, sessions, leads] = await Promise.all([db.listScans(), db.listSessions(), db.listLeads()]);
  const completedPhones = new Set(leads.map((l) => l.phone));
  const started = new Set([...sessions.map((s) => s.phone), ...completedPhones]);
  const incomplete = sessions.filter((s) => !s.done && !completedPhones.has(s.phone)).length;

  const days = {};
  const bump = (iso, k) => { const d = istDay(iso); days[d] ??= { scans: 0, started: 0, completed: 0, t: new Date(iso).getTime() }; days[d][k] += 1; };
  scans.forEach((s) => bump(s.created_at, 'scans'));
  sessions.forEach((s) => s.started_at && bump(s.started_at, 'started'));
  leads.forEach((l) => bump(l.created_at, 'completed'));
  const dev = scans.reduce((a, s) => ((a[s.device] = (a[s.device] || 0) + 1), a), {});
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '–');

  const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const dayRows = Object.entries(days).sort((a, b) => b[1].t - a[1].t)
    .map(([d, v]) => `<tr><td>${esc(d)}</td><td>${v.scans}</td><td>${v.started}</td><td>${v.completed}</td></tr>`).join('');
  const card = (label, n, sub = '') => `<div class="card"><div class="n">${n}</div><div class="l">${label}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NNEP Expo – Stats</title><style>
body{font-family:system-ui,sans-serif;margin:0;background:#f6f3f0;color:#222}
header{background:#8a0202;color:#fff;padding:18px 20px;font-weight:700;font-size:18px}
main{padding:16px;max-width:760px;margin:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.card{background:#fff;border-radius:12px;padding:14px;box-shadow:0 1px 3px #0001}
.n{font-size:30px;font-weight:700;color:#8a0202}.l{font-weight:600;margin-top:2px}.s{color:#666;font-size:13px;margin-top:4px}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden;margin-top:18px}
th,td{padding:10px;text-align:left;border-bottom:1px solid #eee;font-size:14px}th{background:#efe7e0}
a.btn{display:inline-block;margin-top:18px;background:#8a0202;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none}
p.note{color:#666;font-size:13px}
</style></head><body><header>NNEP Expo – Live Stats</header><main>
<div class="grid">
${card('QR scans', scans.length, `Android ${dev.Android || 0} · iPhone ${dev.iPhone || 0} · Other ${dev.Other || 0}`)}
${card('Sent the message', started.size, `${pct(started.size, scans.length)} of scans`)}
${card('Completed questions', completedPhones.size, `${pct(completedPhones.size, started.size)} of those who sent`)}
${card('Incomplete', incomplete, 'Number saved – follow up')}
</div>
<table><tr><th>Day</th><th>Scans</th><th>Sent message</th><th>Completed</th></tr>${dayRows || '<tr><td colspan="4">No data yet</td></tr>'}</table>
<a class="btn" href="/leads.csv?key=${encodeURIComponent(key)}">Download leads (Excel)</a> <a class="btn" href="/manage?key=${encodeURIComponent(key)}">Edit leads &amp; follow-up</a>
<p class="note">Scans are counted when the QR link is opened. People who scan but don't tap Send can't be identified – WhatsApp doesn't share their number. Some phones open the link twice, so treat the scan count as approximate.</p>
</main></body></html>`;
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export function qrRedirect() {
  const c = cfg();
  const to = `https://wa.me/${c.displayNumber}?text=${encodeURIComponent(c.qrText)}`;
  return new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store' } });
}


// ---------- staff entry form (for visitors who don't want to scan) ----------
// https://<your-domain>/add?key=ADMIN_KEY
function formData() {
  return FLOW.groups.map((g) => {
    const list = commoditiesIn(g.key);
    let commodities;
    if (list.length === 0) commodities = [{ name: g.title, id: '', machines: machineList(g.key, g.title, null) }];
    else commodities = list.map((x) => ({ name: nice(x.name), id: x.id, machines: machineList(g.key, nice(x.name), x.id) }));
    if (list.length > 1) commodities.push({ name: `Other (${g.title})`, id: '', machines: machineList(g.key, `Other (${g.title})`, null) });
    return { key: g.key, title: g.description || g.title, commodities, skip: (g.skipQuestions || []) };
  });
}

function normalisePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = '91' + d;
  return d.length >= 11 && d.length <= 15 ? d : null;
}

async function sendCatalogueTemplate(c, to, name) {
  const tpl = env('CATALOGUE_TEMPLATE');
  if (!tpl) return { sent: false, reason: 'No catalogue template set (CATALOGUE_TEMPLATE)' };
  const components = [
    { type: 'header', parameters: [{ type: 'document', document: { link: fileUrl(c, FLOW.catalogue.file), filename: FLOW.catalogue.filename } }] },
  ];
  if (env('CATALOGUE_TEMPLATE_HAS_NAME', 'true') === 'true') components.push({ type: 'body', parameters: [{ type: 'text', text: String(name).slice(0, 60) }] });
  const res = await fetch(`${c.graphBase}/${c.graphVersion}/${c.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.waToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template: { name: tpl, language: { code: env('CATALOGUE_TEMPLATE_LANG', 'en') }, components } }),
  });
  if (res.ok) return { sent: true };
  const t = await res.text();
  log('TEMPLATE FAILED', to, res.status, t);
  return { sent: false, reason: 'WhatsApp did not accept the message' };
}

export async function staffAdd(key, body) {
  const c = cfg();
  if (!c.adminKey || key !== c.adminKey) return new Response('not found', { status: 404 });
  const j = (x) => new Response(JSON.stringify(x), { status: x.ok ? 200 : 400, headers: { 'Content-Type': 'application/json' } });
  const name = String(body.name || '').trim().slice(0, 80);
  const phone = normalisePhone(body.mobile);
  if (!name) return j({ ok: false, error: 'Please enter the name' });
  if (!phone) return j({ ok: false, error: 'Please enter a valid mobile number' });
  const clean = (v) => String(v || '').trim().slice(0, 200);
  const g = group(body.group);
  const details = [name, clean(body.company), clean(body.city)].filter(Boolean).join(', ');
  const answers = { source: 'Staff entry' };
  if (g) answers.group = g.title;
  if (clean(body.commodity)) answers.commodity = clean(body.commodity);
  if (clean(body.machine)) answers.machine = clean(body.machine);
  for (const q of FLOW.questions) {
    if (q.id === 'details') answers.details = details;
    else if (clean(body[q.id])) answers[q.id] = clean(body[q.id]);
  }
  if (clean(body.notes)) answers.notes = clean(body.notes);
  const db = store();
  await db.addLead({ phone, whatsapp_name: name, answers });
  log('STAFF LEAD', phone, JSON.stringify(answers));
  // Mark as done so a reply from this visitor reaches the bot (polite reply), not the task manager
  await db.saveSession({ phone, step: STAGES.length, answers: { ...answers }, name, done: true, started_at: new Date().toISOString(), finished_at: new Date().toISOString(), last_done_reply: null });
  let wa = { sent: false, reason: 'Not requested' };
  if (body.sendCatalogue) wa = await sendCatalogueTemplate(c, phone, name);
  if (c.sheetWebhook) fetch(c.sheetWebhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ time: istTime(new Date().toISOString()), phone: localPhone(phone), whatsapp_name: name, ...answers }) }).catch(() => {});
  return j({ ok: true, catalogue: wa });
}

export function staffPage(key) {
  const c = cfg();
  if (!c.adminKey || key !== c.adminKey) return new Response('not found', { status: 404 });
  const data = JSON.stringify({ groups: formData(), questions: FLOW.questions.filter((q) => q.type !== 'text').map((q) => ({ id: q.id, text: q.text, options: q.options })), template: !!env('CATALOGUE_TEMPLATE') }).replace(/</g, '\\u003c');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NNEP Expo – Add visitor</title><style>
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;font-family:system-ui,sans-serif;background:#f6f3f0;color:#222}
header{background:#8a0202;color:#fff;padding:16px 18px;font-weight:700;font-size:18px}
main{max-width:560px;margin:auto;padding:16px}
form{background:#fff;border-radius:12px;padding:16px;box-shadow:0 1px 3px #0001;display:flex;flex-direction:column;gap:14px}
label{display:flex;flex-direction:column;gap:6px;font-weight:600;font-size:14px}
.req{color:#8a0202}
input,select,textarea{font:inherit;font-weight:400;padding:12px;border:1.5px solid #d6cfc8;border-radius:8px;background:#fff;min-height:48px;width:100%}
textarea{min-height:80px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.check{flex-direction:row;align-items:center;gap:10px;font-weight:500}
.check input{width:22px;height:22px;min-height:0}
button{font:inherit;font-weight:700;background:#8a0202;color:#fff;border:0;border-radius:10px;padding:14px;min-height:52px;font-size:16px}
button:disabled{opacity:.6}
.msg{border-radius:10px;padding:12px 14px;font-weight:600}
.ok{background:#e6f4ea;color:#14532d}.err{background:#fdecea;color:#7f1d1d}
small{color:#666;font-weight:400}
a{color:#8a0202}
</style></head><body><header>NNEP Expo – Add visitor</header><main>
<div id="msg" role="status" aria-live="polite"></div>
<form id="f" novalidate>
<label><span>Name <span class="req">*</span></span><input name="name" autocomplete="off" required></label>
<label><span>Mobile number <span class="req">*</span></span><input name="mobile" inputmode="tel" autocomplete="off" placeholder="10-digit mobile" required></label>
<div class="row"><label>Company<input name="company" autocomplete="off"></label><label>City<input name="city" autocomplete="off"></label></div>
<label>Product<select name="group" id="group"><option value="">– Select –</option></select></label>
<label id="comWrap" hidden>Which one<select name="commodity" id="commodity"></select></label>
<label id="macWrap" hidden>Machine<select name="machine" id="machine"></select></label>
<div id="qs" style="display:flex;flex-direction:column;gap:14px"></div>
<label>Notes<textarea name="notes" placeholder="Anything the visitor mentioned"></textarea></label>
<label class="check" id="sendWrap"><input type="checkbox" name="sendCatalogue" id="send" checked> Send catalogue on WhatsApp</label>
<button id="b" type="submit">Save visitor</button>
</form>
<p><a href="/manage?key=${encodeURIComponent(key)}">Edit leads &amp; follow-up</a> · <a href="/stats?key=${encodeURIComponent(key)}">Live stats</a> · <a href="/leads.csv?key=${encodeURIComponent(key)}">Download leads</a></p>
</main>
<script type="application/json" id="d">${data}</script>
<script>
const D=JSON.parse(document.getElementById('d').textContent);
const $=(id)=>document.getElementById(id);
const opt=(v,t)=>{const o=document.createElement('option');o.value=v;o.textContent=t;return o;};
const G=$('group'),C=$('commodity'),M=$('machine');
D.groups.forEach(g=>G.append(opt(g.key,g.title)));
const qs=$('qs');
D.questions.forEach(q=>{const l=document.createElement('label');l.dataset.q=q.id;l.append(document.createTextNode(q.text.replace(/\\*/g,'')));const s=document.createElement('select');s.name=q.id;s.append(opt('','– Select –'));q.options.forEach(o=>s.append(opt(o,o)));l.append(s);qs.append(l);});
if(!D.template){$('send').checked=false;$('sendWrap').append(Object.assign(document.createElement('small'),{textContent:' (template not set up yet)'}));$('send').disabled=true;}
function grp(){return D.groups.find(g=>g.key===G.value);}
function fillMachines(){const g=grp();const c=g&&(g.commodities.length<2?g.commodities[0]:g.commodities[C.selectedIndex-1]);M.textContent='';M.append(opt('','– Select –'));if(c){c.machines.forEach(m=>M.append(opt(m,m)));}$('macWrap').hidden=!c;}
G.onchange=()=>{const g=grp();C.textContent='';if(!g){$('comWrap').hidden=true;$('macWrap').hidden=true;}else{if(g.commodities.length>1)C.append(opt('','– Select –'));g.commodities.forEach(c=>C.append(opt(c.name,c.name)));$('comWrap').hidden=g.commodities.length<2;fillMachines();}
document.querySelectorAll('[data-q]').forEach(l=>{l.hidden=!!(g&&g.skip.includes(l.dataset.q));if(l.hidden)l.querySelector('select').value='';});};
C.onchange=fillMachines;
$('f').onsubmit=async(e)=>{e.preventDefault();const f=e.target;const b=$('b');const msg=$('msg');
const body=Object.fromEntries(new FormData(f));body.sendCatalogue=$('send').checked;
if(!body.name.trim()||body.mobile.replace(/\\D/g,'').length<10){msg.className='msg err';msg.textContent='Please enter the name and a valid mobile number.';return;}
b.disabled=true;b.textContent='Saving…';
try{const r=await fetch(location.pathname.replace(/\\/?$/,'')+location.search,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();
if(j.ok){msg.className='msg ok';msg.textContent='Saved ✓ '+body.name+(body.sendCatalogue?(j.catalogue.sent?' – catalogue sent on WhatsApp':' – catalogue NOT sent ('+j.catalogue.reason+')'):'');f.reset();G.onchange();window.scrollTo(0,0);}
else{msg.className='msg err';msg.textContent=j.error||'Could not save';}}
catch(err){msg.className='msg err';msg.textContent='No connection – please try again.';}
b.disabled=false;b.textContent='Save visitor';};
</script></body></html>`;
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}


// ---------- edit leads page (with sales follow-up) ----------
// https://<your-domain>/manage?key=ADMIN_KEY
const SALES_STATUSES = ['New', 'Called', 'Quotation sent', 'Follow up later', 'Won', 'Lost'];

export async function manageData(key) {
  const c = cfg();
  if (!c.adminKey || key !== c.adminKey) return new Response('not found', { status: 404 });
  const leads = (await store().listLeads()).map((l) => ({
    id: l.id, time: istTime(l.created_at), phone: localPhone(l.phone), name: l.whatsapp_name || '', answers: publicAnswers(l.answers),
  })).reverse();
  const body = { leads, groups: formData(), questions: FLOW.questions.filter((q) => q.type !== 'text').map((q) => ({ id: q.id, text: q.text, options: q.options })), statuses: SALES_STATUSES };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

export async function manageAction(key, body) {
  const c = cfg();
  if (!c.adminKey || key !== c.adminKey) return new Response('not found', { status: 404 });
  const j = (x) => new Response(JSON.stringify(x), { status: x.ok ? 200 : 400, headers: { 'Content-Type': 'application/json' } });
  const db = store();
  const lead = body && body.id != null ? await db.getLead(body.id) : null;
  if (!lead) return j({ ok: false, error: 'Lead not found – it may have been deleted. Reload the page.' });
  if (body.action === 'delete') { await db.deleteLead(body.id); log('LEAD DELETED', body.id); return j({ ok: true }); }
  if (body.action !== 'update') return j({ ok: false, error: 'Unknown action' });
  const f = body.fields || {};
  const patch = {};
  if ('name' in f) { const n = String(f.name || '').trim().slice(0, 80); if (!n) return j({ ok: false, error: 'Name cannot be empty' }); patch.whatsapp_name = n; }
  if ('mobile' in f) { const p = normalisePhone(f.mobile); if (!p) return j({ ok: false, error: 'Please enter a valid mobile number' }); patch.phone = p; }
  const answers = { ...(lead.answers || {}) };
  const keys = ['group', 'commodity', 'machine', ...FLOW.questions.map((q) => q.id), 'notes', 'sales_status', 'remarks'];
  for (const k of keys) {
    if (!(k in f)) continue;
    const v = String(f[k] ?? '').trim().slice(0, 500);
    if (v) answers[k] = v; else delete answers[k];
  }
  if (f.group) { const g = group(f.group); answers.group = g ? g.title : String(f.group); }
  patch.answers = answers;
  await db.updateLead(body.id, patch);
  log('LEAD UPDATED', body.id);
  return j({ ok: true });
}

export function managePage(key) {
  const c = cfg();
  if (!c.adminKey || key !== c.adminKey) return new Response('not found', { status: 404 });
  const k = encodeURIComponent(key);
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NNEP Expo – Leads</title><style>
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;font-family:system-ui,sans-serif;background:#f6f3f0;color:#222}
header{background:#8a0202;color:#fff;padding:16px 18px;font-weight:700;font-size:18px;display:flex;justify-content:space-between;align-items:center;gap:10px}
header a{color:#fff;font-weight:500;font-size:14px}
main{max-width:720px;margin:auto;padding:14px}
.bar{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px}
input,select,textarea{font:inherit;padding:11px;border:1.5px solid #d6cfc8;border-radius:8px;background:#fff;min-height:46px;width:100%}
.bar input{flex:1 1 220px;width:auto}.bar select{flex:0 1 190px;width:auto}
.count{color:#555;font-size:14px;margin:4px 2px 10px}
.list{display:flex;flex-direction:column;gap:8px}
.card{background:#fff;border-radius:10px;padding:12px 14px;box-shadow:0 1px 3px #0001;display:flex;justify-content:space-between;gap:10px;align-items:center;width:100%;border:0;text-align:left;font:inherit;color:inherit;cursor:pointer;min-height:56px}
.card b{display:block}.card small{color:#555}
.pill{font-size:12px;font-weight:700;border-radius:99px;padding:4px 10px;white-space:nowrap;background:#eee;color:#333}
.s-New{background:#e8eefc;color:#1e3a8a}.s-Called{background:#fff4d6;color:#7a4b00}.s-Quotation{background:#efe7fb;color:#4c1d95}.s-Follow{background:#e0f2f1;color:#134e4a}.s-Won{background:#e6f4ea;color:#14532d}.s-Lost{background:#fdecea;color:#7f1d1d}
form{background:#fff;border-radius:12px;padding:16px;box-shadow:0 1px 3px #0001;display:flex;flex-direction:column;gap:12px}
label{display:flex;flex-direction:column;gap:6px;font-weight:600;font-size:14px}
textarea{min-height:76px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.meta{color:#555;font-size:13px}
.btns{display:flex;gap:10px;flex-wrap:wrap}
button.main{font:inherit;font-weight:700;background:#8a0202;color:#fff;border:0;border-radius:10px;padding:13px 18px;min-height:48px;flex:1}
button.sec{font:inherit;font-weight:600;background:#fff;color:#333;border:1.5px solid #d6cfc8;border-radius:10px;padding:12px 16px;min-height:48px}
button.del{font:inherit;font-weight:600;background:#fff;color:#a11;border:1.5px solid #e3b4b4;border-radius:10px;padding:12px 16px;min-height:48px}
.msg{border-radius:10px;padding:12px 14px;font-weight:600;margin-bottom:10px}.ok{background:#e6f4ea;color:#14532d}.err{background:#fdecea;color:#7f1d1d}
h2{margin:0;font-size:18px}
</style></head><body>
<header><span>NNEP Expo – Leads</span><span><a href="/add?key=${k}">+ Add</a> · <a href="/stats?key=${k}">Stats</a> · <a href="/leads.csv?key=${k}">Excel</a></span></header>
<main>
<div id="msg" role="status" aria-live="polite"></div>
<section id="listView">
<div class="bar"><input id="q" type="search" placeholder="Search name, number, product, remarks" aria-label="Search leads"><select id="fs" aria-label="Filter by status"><option value="">All statuses</option></select></div>
<div class="count" id="count">Loading…</div>
<div class="list" id="list"></div>
</section>
<section id="editView" hidden>
<form id="f" novalidate>
<div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><h2 id="title">Edit lead</h2><button type="button" class="sec" id="back">← Back</button></div>
<div class="meta" id="meta"></div>
<div class="row"><label>Sales status<select name="sales_status" id="ss"></select></label><label>Name<input name="name" required></label></div>
<label>Mobile number<input name="mobile" inputmode="tel" required></label>
<label>Remarks (follow-up)<textarea name="remarks" placeholder="e.g. Called on 12 Dec, wants quotation for 2 TPH"></textarea></label>
<label>Product<select name="group" id="group"></select></label>
<label>Which one<select name="commodity" id="commodity"></select></label>
<label>Machine<select name="machine" id="machine"></select></label>
<div id="qs" style="display:flex;flex-direction:column;gap:12px"></div>
<label>Name, company, city (as given)<input name="details"></label>
<label>Notes<textarea name="notes"></textarea></label>
<div class="btns"><button class="main" type="submit" id="save">Save changes</button><button class="del" type="button" id="del">Delete</button></div>
<div id="delConfirm" hidden class="msg err" style="margin:0">Delete this lead permanently? <button type="button" class="del" id="delYes" style="margin-left:8px">Yes, delete</button> <button type="button" class="sec" id="delNo">Cancel</button></div>
</form>
</section>
</main>
<script>
const KEY=new URLSearchParams(location.search).get('key')||'';
const API='/api/manage?key='+encodeURIComponent(KEY);
const $=(id)=>document.getElementById(id);
const opt=(v,t)=>{const o=document.createElement('option');o.value=v;o.textContent=t;return o;};
let D=null,cur=null;
function say(t,ok){const m=$('msg');m.className='msg '+(ok?'ok':'err');m.textContent=t;if(ok)setTimeout(()=>{if(m.textContent===t){m.className='';m.textContent='';}},4000);}
function cls(s){return 's-'+(s||'New').split(' ')[0];}
async function load(){const r=await fetch(API+'&data=1');if(!r.ok){$('count').textContent='Could not load – check the key in the link.';return;}D=await r.json();
if(!$('fs').options.length||$('fs').options.length===1){D.statuses.forEach(s=>$('fs').append(opt(s,s)));D.statuses.forEach(s=>$('ss').append(opt(s,s)));}
render();}
function render(){const q=$('q').value.toLowerCase().trim(),fs=$('fs').value;const L=$('list');L.textContent='';
const rows=D.leads.filter(l=>{const a=l.answers;const st=a.sales_status||'New';if(fs&&st!==fs)return false;if(!q)return true;return [l.name,l.phone,a.commodity,a.machine,a.group,a.remarks,a.notes,a.details].join(' ').toLowerCase().includes(q);});
$('count').textContent=rows.length+' of '+D.leads.length+' leads';
rows.forEach(l=>{const a=l.answers;const b=document.createElement('button');b.type='button';b.className='card';
const left=document.createElement('span');const n=document.createElement('b');n.textContent=(l.name||'(no name)')+' · '+l.phone;const sm=document.createElement('small');sm.textContent=[a.commodity||a.group,a.machine,l.time,a.source||'WhatsApp'].filter(Boolean).join(' · ');left.append(n,sm);
const p=document.createElement('span');p.className='pill '+cls(a.sales_status);p.textContent=a.sales_status||'New';b.append(left,p);b.onclick=()=>edit(l);L.append(b);});}
function grp(){return D.groups.find(g=>g.key===$('group').value);}
function setSel(sel,val){if(val&&![...sel.options].some(o=>o.value===val))sel.append(opt(val,val));sel.value=val||'';}
function fillCom(val){const g=grp();const C=$('commodity');C.textContent='';C.append(opt('','– Select –'));if(g)g.commodities.forEach(c=>C.append(opt(c.name,c.name)));setSel(C,val);}
function fillMac(val){const g=grp();const c=g&&g.commodities.find(x=>x.name===$('commodity').value);const M=$('machine');M.textContent='';M.append(opt('','– Select –'));if(c)c.machines.forEach(m=>M.append(opt(m,m)));setSel(M,val);}
function edit(l){cur=l;const a=l.answers,f=$('f');$('listView').hidden=true;$('editView').hidden=false;$('delConfirm').hidden=true;window.scrollTo(0,0);
$('title').textContent=l.name||'Edit lead';$('meta').textContent=l.time+' · '+(a.source||'WhatsApp');
f.name.value=l.name;f.mobile.value=l.phone;f.remarks.value=a.remarks||'';f.details.value=a.details||'';f.notes.value=a.notes||'';$('ss').value=a.sales_status||'New';
const G=$('group');G.textContent='';G.append(opt('','– Select –'));D.groups.forEach(g=>G.append(opt(g.key,g.title)));
const g=D.groups.find(x=>x.title===a.group||x.key===a.group||(x.title.replace('Rice, wheat, grains and pulses','Rice, wheat & pulses')===a.group));
if(g)G.value=g.key;else if(a.group){G.append(opt(a.group,a.group));G.value=a.group;}
fillCom(a.commodity);fillMac(a.machine);
const qs=$('qs');qs.textContent='';D.questions.forEach(q=>{const lb=document.createElement('label');lb.append(document.createTextNode(q.text.replace(/\\*/g,'')));const s=document.createElement('select');s.name=q.id;s.append(opt('','– Select –'));q.options.forEach(o=>s.append(opt(o,o)));setSel(s,a[q.id]);lb.append(s);qs.append(lb);});}
$('group').onchange=()=>{fillCom('');fillMac('');};$('commodity').onchange=()=>fillMac('');
$('back').onclick=()=>{$('editView').hidden=true;$('listView').hidden=false;};
$('q').oninput=render;$('fs').onchange=render;
$('f').onsubmit=async(e)=>{e.preventDefault();const fields=Object.fromEntries(new FormData(e.target));
if(!fields.name.trim()||fields.mobile.replace(/\\D/g,'').length<10){say('Please enter the name and a valid mobile number.');return;}
$('save').disabled=true;$('save').textContent='Saving…';
try{const r=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'update',id:cur.id,fields})});const j=await r.json();
if(j.ok){say('Saved ✓ '+fields.name,true);await load();$('editView').hidden=true;$('listView').hidden=false;}else say(j.error||'Could not save');}catch(err){say('No connection – please try again.');}
$('save').disabled=false;$('save').textContent='Save changes';};
$('del').onclick=()=>{$('delConfirm').hidden=false;};$('delNo').onclick=()=>{$('delConfirm').hidden=true;};
$('delYes').onclick=async()=>{try{const r=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'delete',id:cur.id})});const j=await r.json();
if(j.ok){say('Deleted '+(cur.name||'lead'),true);await load();$('editView').hidden=true;$('listView').hidden=false;}else say(j.error||'Could not delete');}catch(err){say('No connection – please try again.');}};
load();
</script></body></html>`;
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}


// ---------- interactive app (expo.nnepindia.com/app) ----------
const CONTAM = ['stones', 'dust', 'husk', 'straw', 'broken', 'seeds'];
// Which impurities each kind of machine takes out (simple machine names)
const REMOVES = {
  '3-in-1 Cleaner': ['dust', 'husk', 'stones', 'straw', 'broken', 'seeds', 'other'],
  'Grader with Aspirator': ['dust', 'husk', 'straw', 'broken', 'seeds', 'other'],
  'Destoner with Aspirator': ['dust', 'husk', 'stones', 'other'],
  'Destoner with Grader': ['stones', 'straw', 'broken', 'seeds', 'other'],
  'Destoner': ['stones', 'other'],
  'Grader': ['straw', 'broken', 'seeds', 'other'],
  'Grader (Classifier)': ['straw', 'broken', 'seeds', 'other'],
  'Aspirator': ['dust', 'husk'],
  'Spiral Separator': ['seeds', 'broken'],
  'NN3000 Coir Destoner': ['stones'],
  'NN4000 Coir Grader': ['dust', 'other'],
  'NN3000 Coin Grader': ['dust', 'other'],
};
function removesFor(name) {
  if (REMOVES[name]) return REMOVES[name];
  const n = name.toLowerCase();
  if (n.includes('destoner') && n.includes('grader')) return REMOVES['Destoner with Grader'];
  if (n.includes('destoner')) return REMOVES['Destoner'];
  if (n.includes('grader')) return REMOVES['Grader'];
  return [];
}
let contamCache = null;
function contaminants() {
  if (contamCache) return contamCache;
  try { contamCache = JSON.parse(fs.readFileSync(new URL('../data/contaminants.json', import.meta.url), 'utf8')).commodities || {}; }
  catch { contamCache = {}; }
  return contamCache;
}

function plantFor(groupKey, name, id) {
  const s = { answers: { _group: groupKey, commodity: name }, step: 0 };
  const r = rules(s);
  const c = contaminants()[String(name).toLowerCase()] || { stones: true, dust: true, other: '' };
  const present = CONTAM.filter((k) => c[k]);
  if (c.other) present.push('other');
  let processName = '', steps;
  let extra = [];
  if (r.machines) steps = r.machines.slice();
  else {
    const procs = id ? processesFor(id) : [];
    const chosen = (c.process && procs.find((p) => p.name.toLowerCase() === String(c.process).toLowerCase())) || procs[0];
    steps = chosen ? chosen.steps.slice() : [...FLOW.standardMachines];
    processName = chosen ? chosen.name : '';
    extra = procs.filter((p) => p !== chosen).flatMap((p) => p.steps);
  }
  steps = steps.filter((m) => !r.excludeMachines.includes(m));
  // Impurities the chosen line can't remove: add a machine from the commodity's other lines that can
  const covered = new Set(steps.flatMap(removesFor));
  for (const k of present.filter((k) => !covered.has(k))) {
    const m = extra.find((x) => !steps.includes(x) && removesFor(x).includes(k) && !r.excludeMachines.includes(x));
    if (m) { steps.push(m); removesFor(m).forEach((v) => covered.add(v)); }
  }
  // Still uncovered: add a standard machine right after the cleaning section
  const STD = { stones: 'Destoner', dust: 'Aspirator', husk: 'Aspirator', straw: 'Grader', broken: 'Grader', seeds: 'Grader' };
  for (const k of present.filter((k) => !covered.has(k) && STD[k])) {
    const m = STD[k];
    if (r.excludeMachines.includes(m) || r.machines) continue;
    let at = 0; steps.forEach((x, i) => { if (removesFor(x).length && i === at) at = i + 1; });
    steps.splice(at, 0, m); removesFor(m).forEach((v) => covered.add(v));
  }
  // Each impurity drops out at the first machine that removes it
  const left = new Set(present);
  const plant = steps.map((m) => {
    const rem = removesFor(m).filter((k) => left.has(k));
    rem.forEach((k) => left.delete(k));
    return { machine: m, removes: rem };
  });
  const firstCleaner = plant.find((p) => removesFor(p.machine).length);
  if (left.size && firstCleaner) { firstCleaner.removes.push(...left); left.clear(); }
  return { contaminants: { ...Object.fromEntries(CONTAM.map((k) => [k, !!c[k]])), other: c.other || '' }, processName, plant, skip: r.skipQuestions };
}

export function appData() {
  const groups = FLOW.groups.map((g) => {
    const list = commoditiesIn(g.key);
    const commodities = (list.length ? list : [{ id: '', name: g.title }]).map((x) => ({ id: x.id, name: nice(x.name), ...plantFor(g.key, nice(x.name), x.id) }));
    return { key: g.key, title: g.description || g.title, short: g.title, commodities };
  });
  const capacity = FLOW.questions.find((q) => q.id === 'capacity');
  const timeline = FLOW.questions.find((q) => q.id === 'timeline');
  const body = { groups, capacity: capacity ? capacity.options : [], timeline: timeline ? timeline.options : [], template: !!env('CATALOGUE_TEMPLATE') };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

const LABEL = { other: 'Others', stones: 'Stones', dust: 'Dust / fines', husk: 'Husk / skin', straw: 'Straw / stems', broken: 'Broken / immature', seeds: 'Other seeds' };
export async function appSave(body) {
  const c = cfg();
  const j = (x) => new Response(JSON.stringify(x), { status: x.ok ? 200 : 400, headers: { 'Content-Type': 'application/json' } });
  const name = String(body.name || '').trim().slice(0, 80);
  const phone = normalisePhone(body.mobile);
  if (!name) return j({ ok: false, error: 'Please enter your name' });
  if (!phone) return j({ ok: false, error: 'Please enter a valid mobile number' });
  const clean = (v, n = 200) => String(v || '').trim().slice(0, n);
  const g = group(body.group);
  const plant = (Array.isArray(body.plant) ? body.plant : []).map((x) => clean(x, 40)).filter(Boolean).slice(0, 12);
  const imp = (Array.isArray(body.contaminants) ? body.contaminants : []).map((k) => LABEL[k] || clean(k, 40)).filter(Boolean).slice(0, 10);
  const answers = { source: 'Interactive app' };
  if (g) answers.group = g.title;
  if (clean(body.commodity)) answers.commodity = clean(body.commodity);
  if (plant.length) answers.machine = 'Plant: ' + plant.join(' → ');
  if (clean(body.capacity)) answers.capacity = clean(body.capacity);
  if (clean(body.timeline)) answers.timeline = clean(body.timeline);
  answers.details = [name, clean(body.city)].filter(Boolean).join(', ');
  const notes = [];
  if (imp.length) notes.push('Impurities: ' + imp.join(', '));
  const language = clean(body.language, 20);
  if (language && language !== 'English') notes.push('Language: ' + language);
  if (notes.length) answers.notes = notes.join(' | ');
  const db = store();
  await db.addLead({ phone, whatsapp_name: name, answers });
  log('APP LEAD', phone, JSON.stringify(answers));
  await db.saveSession({ phone, step: STAGES.length, answers: { ...answers }, name, done: true, started_at: new Date().toISOString(), finished_at: new Date().toISOString(), last_done_reply: null });
  let wa = { sent: false, reason: 'Not requested' };
  if (body.sendCatalogue !== false) wa = await sendCatalogueTemplate(c, phone, name);
  return j({ ok: true, catalogue: wa });
}
