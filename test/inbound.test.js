// Automatic reply logging through Resend inbound (signature, matching, sorting, logging, forwarding).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { isolate, FIXED_NOW } from './helpers.js';

isolate('inbound');
process.env.RELAY_REPLY_DOMAIN = 'replies.lumora.com';
process.env.RESEND_API_KEY = 're_test';
const secretBytes = crypto.randomBytes(24);
process.env.RESEND_WEBHOOK_SECRET = `whsec_${secretBytes.toString('base64')}`;

const relay = await import('../src/index.js');
const { verifyWebhook, replyAddressFor, handleInbound, stripQuoted, classifyOffline } = await import('../src/distribute/inbound.js');
const { sendEmail } = await import('../src/distribute/email.js');
const { loadSuppression } = await import('../src/engine/contacts.js');

const sign = (body, ts = Math.floor(Date.now() / 1000), id = 'msg_1') => ({ 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': `v1,${crypto.createHmac('sha256', secretBytes).update(`${id}.${ts}.${body}`).digest('base64')}` });

test('webhook signatures: valid, tampered, stale and missing', () => {
  const body = '{"type":"email.received"}';
  assert.equal(verifyWebhook(body, sign(body)), true);
  assert.equal(verifyWebhook(body + ' ', sign(body)), false, 'tampered body');
  assert.equal(verifyWebhook(body, sign(body, Math.floor(Date.now() / 1000) - 3600)), false, 'replayed an hour later');
  assert.equal(verifyWebhook(body, {}), false);
  assert.equal(verifyWebhook(body, { ...sign(body), 'svix-signature': 'v1,abc v1,def' }), false);
});

test('replies are sorted by rules when Claude is off, and quoted pitches are dropped', () => {
  assert.equal(classifyOffline('Happy to chat — can we set up a call Thursday?'), 'interested');
  assert.equal(classifyOffline('Thanks, but we will pass on this one.'), 'declined');
  assert.equal(classifyOffline('Please remove me from your list.'), 'opt_out');
  assert.equal(classifyOffline("I don't cover legal anymore, try Sam."), 'not_my_beat');
  assert.equal(classifyOffline('I am out of the office until Monday.', 'Automatic reply'), 'auto_reply');
  assert.equal(classifyOffline('What is the price?'), 'question');
  assert.equal(stripQuoted('Sounds great.\n\nOn Tue, Dec 1, 2026 at 9:00 AM Ana <ana@x.com> wrote:\n> Hi Dana'), 'Sounds great.');
});

test('a live pitch carries a unique reply address; the reply is logged, opt-outs honoured, and forwarded', async () => {
  const c = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  c.brief.sender = { name: 'Ana Ruiz', email: 'ana@lumora.com' };
  c.brief.contact = { ...c.brief.contact, email: 'press@lumora.com' };
  const t = c.targets[0];
  t.demo = false; t.email = 'dana.price@realnews.com'; // a real journalist, so the opt-out is recorded
  const addr = replyAddressFor(c, t.id);
  assert.match(addr, /^r-[a-z0-9]{10}@replies\.lumora\.com$/);
  assert.equal(replyAddressFor(c, t.id), addr, 'stable per journalist');
  assert.notEqual(replyAddressFor(c, c.targets[1].id), addr);

  // The pitch itself uses that Reply-To when sent through Resend.
  process.env.RELAY_EMAIL_PROVIDER = 'resend';
  const realFetch = globalThis.fetch; const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response('{"id":"em"}'); };
  c.mode = 'live';
  await sendEmail(c, { to: t.email, subject: 'Hi', text: 'Pitch', key: 'k1', targetId: t.id });
  globalThis.fetch = realFetch; c.mode = 'test';
  assert.equal(sent[0].reply_to, addr);
  (await import('../src/store.js')).saveCampaign(c);

  // A journalist replies to that address.
  const forwards = [];
  const fetchImpl = async (url) => { assert.match(String(url), /\/emails\/receiving\/inb_1$/); return new Response(JSON.stringify({ from: `${t.name} <${t.email}>`, subject: 'Re: Hi', text: 'Please remove me from your list.\n\nOn Mon, someone wrote:\n> Pitch' })); };
  const event = { type: 'email.received', created_at: new Date().toISOString(), data: { email_id: 'inb_1', from: t.email, to: [addr], subject: 'Re: Hi' } };
  const deps = { loadCampaign: relay.loadCampaign, logReply: relay.logReply, fetchImpl, send: async (p, m) => forwards.push(m) };
  const r = await handleInbound(event, deps);
  assert.equal(r.logged, true); assert.equal(r.kind, 'opt_out'); assert.equal(r.forwarded, true);
  const saved = relay.loadCampaign(c.id);
  const ev = saved.events.find((e) => e.type === 'reply' && e.targetId === t.id);
  assert.equal(ev.kind, 'opt_out'); assert.equal(ev.auto, true);
  assert.equal(ev.message.text, 'Please remove me from your list.');
  assert.ok(loadSuppression().some((x) => (x.email || x).toString().toLowerCase().includes(t.email.toLowerCase())), 'opt-out suppressed');
  assert.equal(forwards[0].to, 'press@lumora.com');
  assert.equal(forwards[0].replyTo, t.email.toLowerCase());
  assert.match(forwards[0].subject, /^\[Opt-out\]/);
  // Resend retries: the same email is handled once.
  assert.equal((await handleInbound(event, deps)).duplicate, true);
  // Mail to other addresses is ignored.
  assert.match((await handleInbound({ type: 'email.received', data: { email_id: 'inb_2', to: ['someone@replies.lumora.com'] } }, deps)).ignored, /not addressed/);
  delete process.env.RELAY_EMAIL_PROVIDER;
});

test('out-of-office replies are logged without stopping follow-ups', async () => {
  const c = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const t = c.targets[1];
  const addr = replyAddressFor(c, t.id);
  (await import('../src/store.js')).saveCampaign(c);
  const deps = { loadCampaign: relay.loadCampaign, logReply: relay.logReply, fetchImpl: async () => new Response(JSON.stringify({ subject: 'Automatic reply', text: 'I am out of the office until Monday.' })), send: async () => {} };
  const r = await handleInbound({ type: 'email.received', data: { email_id: 'inb_3', to: [`"Relay" <${addr}>`] } }, deps);
  assert.equal(r.kind, 'auto_reply');
  const saved = relay.loadCampaign(c.id);
  assert.ok(saved.events.some((e) => e.type === 'auto_reply' && e.targetId === t.id));
  assert.ok(!saved.events.some((e) => e.type === 'reply' && e.targetId === t.id), 'not counted as a reply');
});

test('a reply logged while a send run holds the campaign is not lost when the run saves', async () => {
  const { saveCampaign } = await import('../src/store.js');
  const c = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const t = c.targets[2];
  const addr = replyAddressFor(c, t.id);
  saveCampaign(c);
  const stale = relay.loadCampaign(c.id); // e.g. the scheduler's copy, mid-run
  await handleInbound({ type: 'email.received', data: { email_id: 'inb_9', to: [addr] } }, { loadCampaign: relay.loadCampaign, logReply: relay.logReply, fetchImpl: async () => new Response(JSON.stringify({ text: 'Sounds great, send it over.' })), send: async () => {} });
  stale.events.push({ type: 'sent', targetId: t.id, at: new Date().toISOString() });
  saveCampaign(stale);
  const final = relay.loadCampaign(c.id);
  assert.ok(final.events.some((e) => e.message?.emailId === 'inb_9'), 'reply kept');
  assert.ok(final.events.some((e) => e.type === 'sent' && e.targetId === t.id), 'send kept');
});

test('the webhook endpoint is public but rejects unsigned requests', async () => {
  process.env.RELAY_PASSWORD = 'pw';
  const { createServer } = await import('../server.js');
  const srv = createServer().listen(0);
  const port = srv.address().port;
  const post = (body, headers = {}) => new Promise((resolve) => { const r = http.request({ port, path: '/webhooks/resend', method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, body: b })); }); r.end(body); });
  const body = JSON.stringify({ type: 'email.sent', data: {} });
  assert.equal((await post(body)).status, 401);
  const ok = await post(body, sign(body));
  assert.equal(ok.status, 200);
  assert.match(ok.body, /ignored/);
  srv.close(); delete process.env.RELAY_PASSWORD;
});
