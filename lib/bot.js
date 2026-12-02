// Core exhibition bot logic (used by the Vercel functions in /api)
import crypto from 'node:crypto';
import FLOW from './flow.js';
import { store } from './store.js';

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
const sendText = (c, to, body) => wa(c, to, { type: 'text', text: { body } });
const sendDoc = (c, to, file, filename) =>
  wa(c, to, { type: 'document', document: { link: `${c.publicBaseUrl}/files/${encodeURIComponent(file)}`, filename: filename || file } });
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
      action: { button: button.slice(0, 20), sections: [{ title: 'Options', rows: rows.map((r) => ({ id: r.id, title: r.title.slice(0, 24) })) }] },
    },
  });

function ask(c, to, idx) {
  const q = FLOW.questions[idx];
  const opts = (q.options || []).map((title, i) => ({ id: `expo:${q.id}:${i}`, title }));
  if (q.type === 'buttons') return sendButtons(c, to, q.text, opts);
  if (q.type === 'list') return sendList(c, to, q.text, q.button || 'Choose', opts);
  return sendText(c, to, q.text);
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
    await sendText(c, from, FLOW.intro);
    await ask(c, from, 0);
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

  const q = FLOW.questions[s.step];
  let answer = null;
  if (q.type === 'text') {
    if (text.length >= 2) answer = text;
    else return sendText(c, from, 'Please type your answer as a message 🙂');
  } else {
    const [, qid, idx] = rid.split(':');
    if (qid === q.id && q.options[Number(idx)] !== undefined) answer = q.options[Number(idx)];
    else { await sendText(c, from, FLOW.pleaseChoose); return ask(c, from, s.step); }
  }

  s.answers = { ...s.answers, [q.id]: answer };
  s.step += 1;

  if (s.step < FLOW.questions.length) {
    await db.saveSession(s);
    return ask(c, from, s.step);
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

async function saveLead(c, s) {
  await store().addLead({ phone: s.phone, whatsapp_name: s.name, answers: s.answers });
  log('LEAD', s.phone, JSON.stringify(s.answers));
  const row = { time: istTime(s.finished_at), phone: localPhone(s.phone), whatsapp_name: s.name, ...s.answers };
  const jobs = [];
  if (c.sheetWebhook) {
    jobs.push(fetch(c.sheetWebhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(row) }).catch((e) => log('SHEET FAILED', e.message)));
  }
  if (c.salesNotify.length) {
    const msg = `🆕 *Expo lead*\n📞 +${s.phone} (${s.name || '-'})\n` + FLOW.questions.map((q) => `• ${q.id}: ${s.answers[q.id] ?? '-'}`).join('\n');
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
  const rows = await store().listLeads();
  const ids = FLOW.questions.map((q) => q.id);
  const extra = [...new Set(rows.flatMap((r) => Object.keys(r.answers || {})))].filter((k) => !ids.includes(k));
  const header = ['time', 'phone', 'whatsapp_name', ...ids, ...extra];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [header.map(cell).join(',')];
  for (const r of rows) {
    const a = r.answers || {};
    lines.push([istTime(r.created_at), localPhone(r.phone), r.whatsapp_name, ...ids.map((k) => a[k]), ...extra.map((k) => a[k])].map(cell).join(','));
  }
  return new Response('﻿' + lines.join('\n') + '\n', {
    status: 200,
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="nnep-expo-leads.csv"' },
  });
}

export function qrRedirect() {
  const c = cfg();
  const to = `https://wa.me/${c.displayNumber}?text=${encodeURIComponent(c.qrText)}`;
  return new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store' } });
}
