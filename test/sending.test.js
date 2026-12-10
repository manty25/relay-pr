// Who pitches come from: the user's own verified domain, "Name via <app>" until then, never someone else's domain.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('sending');
process.env.RELAY_AUTH = 'on';
process.env.RELAY_OWNER_EMAIL = 'owner@relay.example';
process.env.RESEND_API_KEY = 're_test';
process.env.RELAY_PITCH_DOMAIN = 'pitch.ledelark.example';
const auth = await import('../src/auth.js');
const relay = await import('../src/index.js');
const { runAsUser } = await import('../src/store.js');
const { senderFor } = await import('../src/distribute/sending.js');
const { sendEmail } = await import('../src/distribute/email.js');
const { createServer } = await import('../server.js');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// Resend, simulated: domains get created, then verified; emails are recorded.
const realFetch = globalThis.fetch;
const resendCalls = [];
let domainStatus = 'not_started';
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (!u.startsWith('https://api.resend.com')) return realFetch(url, init);
  const body = init.body ? JSON.parse(init.body) : null;
  resendCalls.push({ method: init.method || 'GET', path: u.slice('https://api.resend.com'.length), body });
  const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/domains') && init.method === 'POST') return json({ id: 'dom_1', name: body.name, status: 'not_started', records: [
    { record: 'SPF', name: 'send', type: 'MX', value: 'feedback-smtp.eu-west-1.amazonses.com', priority: 10, status: 'not_started' },
    { record: 'SPF', name: 'send', type: 'TXT', value: '"v=spf1 include:amazonses.com ~all"', status: 'not_started' },
    { record: 'DKIM', name: 'resend._domainkey', type: 'TXT', value: 'p=MIGfMA0GCSqGSIb3DQEB', status: 'not_started' }] });
  if (u.endsWith('/domains/dom_1/verify')) { domainStatus = 'verified'; return json({ object: 'domain', id: 'dom_1' }); }
  if (u.endsWith('/domains/dom_1')) return json({ id: 'dom_1', name: 'acme-robotics.com', status: domainStatus, records: [] });
  if (u.endsWith('/emails')) return json({ id: 'em_1' });
  return json({ message: 'not found' }, 404);
};
after(() => { server.close(); globalThis.fetch = realFetch; for (const k of ['RELAY_AUTH', 'RELAY_OWNER_EMAIL', 'RESEND_API_KEY', 'RELAY_PITCH_DOMAIN']) delete process.env[k]; });

const owner = auth.findOrCreateUser({ email: 'owner@relay.example' });
const jane = auth.findOrCreateUser({ email: 'jane@acme-robotics.com', name: 'Jane Smith' });
const mallory = auth.findOrCreateUser({ email: 'm@other.example' });
const as = (u) => { const cookie = auth.createSession({ headers: {} }, u).split(';')[0]; return async (path, { method = 'GET', body } = {}) => { const r = await realFetch(`${base}${path}`, { method, headers: { cookie, origin: base, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; }; };
const brief = { ...relay.SAMPLE_BRIEF, org: 'Acme Robotics', sender: { name: 'Jane Smith', email: 'jane@acme-robotics.com' }, contact: { name: 'Jane Smith', email: 'jane@acme-robotics.com' } };

test('until her domain is verified, Jane’s pitches go “via” the app, with replies to her', async () => {
  const c = await runAsUser(jane.id, () => relay.createCampaign(brief));
  const who = await runAsUser(jane.id, async () => senderFor(c));
  assert.equal(who.mode, 'via');
  assert.equal(who.from, 'Jane Smith via Relay <jane.smith@pitch.ledelark.example>');
  assert.equal(who.replyTo, 'jane@acme-robotics.com');
  const api = as(jane);
  const r = await api(`/api/campaigns/${c.id}/test-email`, { method: 'POST', body: { to: 'jane@acme-robotics.com' } });
  assert.equal(r.body.ok, true, r.body.error);
  const sent = resendCalls.filter((x) => x.path === '/emails').at(-1).body;
  assert.equal(sent.from, 'Jane Smith via Relay <jane.smith@pitch.ledelark.example>');
  assert.equal(sent.reply_to, 'jane@acme-robotics.com');
  assert.equal(r.body.sentAs, 'Jane Smith via Relay <jane.smith@pitch.ledelark.example>');
});

test('she verifies her domain in the app: DNS records, check, then pitches come from her own address', async () => {
  const api = as(jane);
  const added = (await api('/api/sending/domain', { method: 'POST', body: { domain: 'https://www.Acme-Robotics.com/' } })).body;
  assert.equal(added.domain, 'acme-robotics.com');
  assert.deepEqual(added.records.map((x) => `${x.type} ${x.name}`), ['MX send', 'TXT send', 'TXT resend._domainkey']);
  const checked = (await api('/api/sending/check', { method: 'POST', body: {} })).body;
  assert.equal(checked.status, 'verified');
  const c = await runAsUser(jane.id, () => relay.createCampaign(brief));
  assert.equal(await runAsUser(jane.id, async () => senderFor(c).from), 'Jane Smith <jane@acme-robotics.com>');
});

test('nobody else can send as acme-robotics.com — or as the administrator’s domains', async () => {
  const api = as(mallory);
  const r = await api('/api/sending/domain', { method: 'POST', body: { domain: 'acme-robotics.com' } });
  assert.equal(r.status, 409);
  const spoof = await runAsUser(mallory.id, () => relay.createCampaign({ ...brief, sender: { name: 'Mallory', email: 'jane@acme-robotics.com' } }));
  assert.equal(await runAsUser(mallory.id, async () => senderFor(spoof).mode), 'via', 'a domain verified by someone else doesn’t count');
  const own = await runAsUser(mallory.id, () => relay.createCampaign({ ...brief, sender: { name: 'Mallory', email: 'owner@relay.example' } }));
  assert.equal(await runAsUser(mallory.id, async () => senderFor(own).mode), 'via');
  assert.equal(await runAsUser(owner.id, async () => senderFor(own).mode), 'own', 'the administrator manages the Resend account directly');
});

test('with no verified domain and no app sending address, nothing goes out — and the user is told why', async () => {
  delete process.env.RELAY_PITCH_DOMAIN;
  try {
    const c = await runAsUser(mallory.id, () => relay.createCampaign({ ...brief, sender: { name: 'Mallory', email: 'm@other.example' } }));
    c.mode = 'live';
    const before = resendCalls.filter((x) => x.path === '/emails').length;
    const rec = await runAsUser(mallory.id, () => sendEmail(c, { to: 'reporter@news.example', subject: 'Hi', text: 'Body', key: 'k1', targetId: 't1' }));
    assert.equal(rec.provider, 'not sent');
    assert.match(rec.error, /other\.example isn’t verified for your account/);
    assert.equal(resendCalls.filter((x) => x.path === '/emails').length, before);
  } finally { process.env.RELAY_PITCH_DOMAIN = 'pitch.ledelark.example'; }
});
