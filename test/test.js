// Local test with a fake WhatsApp API, fake task manager and fake Supabase.
// Run: npm test
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert';

const sent = [], forwarded = [];
const db = { expo_sessions: {}, expo_seen_messages: new Set(), expo_leads: [], expo_scans: [] };

const listen = (port, fn) => new Promise((r) => {
  const s = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => fn(req, res, b));
  }).listen(port, () => r(s));
});

const graph = await listen(4901, (req, res, b) => { sent.push(JSON.parse(b)); res.end('{}'); });
const taskMgr = await listen(4902, (req, res, b) => { forwarded.push({ body: b, sig: req.headers['x-hub-signature-256'] }); res.end('ok'); });
// minimal fake of Supabase PostgREST for the calls the bot makes
const supa = await listen(4903, (req, res, b) => {
  assert.equal(req.headers.apikey, 'sb_secret_svc'); assert.equal(req.headers.authorization, undefined);
  const u = new URL(req.url, 'http://x');
  const table = u.pathname.replace('/rest/v1/', '');
  const send = (o) => { res.setHeader('content-type', 'application/json'); res.end(o === undefined ? '' : JSON.stringify(o)); };
  if (table === 'expo_sessions' && req.method === 'GET' && !u.searchParams.get('phone')) return send(Object.values(db.expo_sessions));
  if (table === 'expo_scans' && req.method === 'POST') { db.expo_scans.push({ created_at: new Date().toISOString(), ...JSON.parse(b) }); res.statusCode = 201; return send(); }
  if (table === 'expo_scans' && req.method === 'GET') return send(db.expo_scans);
  if (table === 'expo_sessions' && req.method === 'GET') {
    const phone = u.searchParams.get('phone').replace('eq.', '');
    return send(db.expo_sessions[phone] ? [db.expo_sessions[phone]] : []);
  }
  if (table === 'expo_sessions' && req.method === 'POST') {
    assert.match(req.headers.prefer, /merge-duplicates/);
    const row = JSON.parse(b); db.expo_sessions[row.phone] = row; res.statusCode = 201; return send();
  }
  if (table === 'expo_seen_messages') {
    const { id } = JSON.parse(b);
    if (db.expo_seen_messages.has(id)) return send([]);
    db.expo_seen_messages.add(id); res.statusCode = 201; return send([{ id }]);
  }
  if (table === 'expo_leads' && req.method === 'POST') {
    db.expo_leads.push({ created_at: new Date().toISOString(), ...JSON.parse(b) }); res.statusCode = 201; return send();
  }
  if (table === 'expo_leads' && req.method === 'GET') return send(db.expo_leads);
  res.statusCode = 404; send({ error: 'unknown ' + table });
});

Object.assign(process.env, {
  VERIFY_TOKEN: 'vt', WA_TOKEN: 't', PHONE_NUMBER_ID: '111', APP_SECRET: 'secret',
  GRAPH_BASE: 'http://127.0.0.1:4901', PUBLIC_BASE_URL: 'https://expo.example.com',
  FORWARD_URL: 'http://127.0.0.1:4902/webhook', STAFF_NUMBERS: '919000000001', ADMIN_KEY: 'k',
  SUPABASE_URL: 'http://127.0.0.1:4903', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_svc',
});

const webhook = await import('../api/webhook.js');
const leads = await import('../api/leads.js');
const qr = await import('../api/qr.js');
const stats = await import('../api/stats.js');

let n = 0;
const sign = (body) => 'sha256=' + crypto.createHmac('sha256', 'secret').update(body).digest('hex');
async function post(body, sig = sign(body)) {
  return webhook.POST(new Request('https://x/api/webhook', { method: 'POST', headers: { 'x-hub-signature-256': sig }, body }));
}
async function inbound(from, msg, id = 'm' + ++n) {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '111' }, contacts: [{ wa_id: from, profile: { name: 'Ravi' } }], messages: [{ from, id, ...msg }] } }] }] });
  return (await post(body)).status;
}
const text = (t) => ({ type: 'text', text: { body: t } });
const btn = (id) => ({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id } } });
const lst = (id) => ({ type: 'interactive', interactive: { type: 'list_reply', list_reply: { id } } });

try {
  let r = webhook.GET(new Request('https://x/api/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=abc'));
  assert.equal(await r.text(), 'abc');
  r = webhook.GET(new Request('https://x/api/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc'));
  assert.equal(r.status, 403);

  const V = '919876543210';
  assert.equal(await inbound(V, text('Hi, please send me the catalogue')), 200);
  assert.equal(sent.length, 4, 'welcome, pdf, intro, Q1');
  assert.equal(sent[1].document.link, 'https://expo.example.com/files/catalogue.pdf');
  assert.equal(sent[3].interactive.type, 'list');
  for (const row of sent[3].interactive.action.sections[0].rows) assert.ok(row.title.length <= 24, row.title);

  // duplicate delivery of the same message id is ignored
  await inbound(V, text('catalogue'), 'm1');
  assert.equal(sent.length, 4);

  await inbound(V, text('rice'));
  assert.equal(sent.at(-2).text.body, 'Please tap one of the options above 👆');
  await inbound(V, lst('expo:commodity:0'));
  await inbound(V, lst('expo:machine:1'));
  await inbound(V, lst('expo:capacity:2'));
  await inbound(V, btn('expo:timeline:0'));
  assert.match(sent.at(-1).text.body, /Name, Company and City/);
  await inbound(V, text('Ravi, Sri Murugan Rice Mill, Erode'));
  await inbound(V, btn('expo:followup:1'));
  assert.match(sent.at(-1).text.body, /Thank you/);

  // message after finishing → polite reply once
  const c0 = sent.length;
  await inbound(V, text('ok thanks'));
  await inbound(V, text('👍'));
  assert.equal(sent.length, c0 + 1);

  r = await leads.GET(new Request('https://x/leads.csv?key=k'));
  const csv = await r.text();
  assert.match(csv, /"9876543210","Ravi"/);
  assert.match(csv, /Paddy \/ Rice.*Destoner.*1000 kg\/hr.*Within 3 months.*Sri Murugan Rice Mill.*Factory visit/);
  assert.equal((await leads.GET(new Request('https://x/leads.csv?key=wrong'))).status, 404);

  // staff → forwarded untouched with the original signature, no bot reply
  const c1 = sent.length;
  const staffBody = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '111' }, messages: [{ from: '919000000001', id: 'staff1', type: 'text', text: { body: 'send catalogue to Ravi' } }] } }] }] });
  assert.equal((await post(staffBody)).status, 200);
  assert.equal(sent.length, c1);
  assert.equal(forwarded.at(-1).body, staffBody);
  assert.equal(forwarded.at(-1).sig, sign(staffBody));

  // delivery statuses → forwarded
  const st = '{"entry":[{"changes":[{"value":{"metadata":{"phone_number_id":"111"},"statuses":[{}]}}]}]}';
  await post(st);
  assert.equal(forwarded.at(-1).body, st);

  // stranger without trigger word → forwarded
  const f0 = forwarded.length;
  await inbound('919111111111', text('hello'));
  assert.equal(forwarded.length, f0 + 1);

  // bad signature
  assert.equal((await post('{}', 'sha256=bad')).status, 401);

  // incomplete visitor: sends catalogue, answers 2 questions, stops
  const I = '919555500000';
  await inbound(I, text('Hi, please send me the catalogue'));
  await inbound(I, lst('expo:commodity:1'));
  await inbound(I, lst('expo:machine:0'));
  r = await leads.GET(new Request('https://x/leads.csv?key=k'));
  const csv2 = await r.text();
  assert.match(csv2, /"Incomplete \(2 of 6 answered\)","9555500000","Ravi","Wheat","Grain cleaning machine"/);
  assert.match(csv2, /"Completed","9876543210"/);
  assert.ok(!/Incomplete[^\n]*9876543210/.test(csv2), 'completed visitor not listed as incomplete');
  console.log(csv2);

  // scan counting: phones counted, link-preview robots ignored
  const ua = (u) => new Request('https://x/', { headers: { 'user-agent': u } });
  await qr.GET(ua('Mozilla/5.0 (Linux; Android 14; SM-A146B) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36'));
  await qr.GET(ua('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'));
  await qr.GET(ua('WhatsApp/2.24.1 A'));
  await qr.GET(ua('facebookexternalhit/1.1'));
  assert.equal(db.expo_scans.length, 2);
  assert.deepEqual(db.expo_scans.map((x) => x.device), ['Android', 'iPhone']);

  r = await stats.GET(new Request('https://x/stats?key=k'));
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /<div class="n">2<\/div><div class="l">QR scans/);
  assert.match(html, /<div class="n">1<\/div><div class="l">Completed questions/);
  assert.match(html, /<div class="n">1<\/div><div class="l">Incomplete/);
  assert.equal((await stats.GET(new Request('https://x/stats?key=bad'))).status, 404);
  globalThis.statsHtml = html;

  // QR redirect
  r = await qr.GET(ua('Mozilla/5.0 (Linux; Android 14)'));
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), 'https://wa.me/919943991015?text=Hi%2C%20please%20send%20me%20the%20catalogue');

  (await import('node:fs')).writeFileSync('/tmp/stats.html', globalThis.statsHtml);
  console.log('ALL TESTS PASSED ✅');
} catch (e) {
  console.error('TEST FAILED ❌', e);
  process.exitCode = 1;
} finally {
  graph.close(); taskMgr.close(); supa.close();
}
