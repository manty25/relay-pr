// Getting started: the welcome and example, first-visit tips, the checklist ticked off by real actions, and the
// admin funnel. Accounts that already had campaigns aren't shown any of it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('onboarding');
process.env.RELAY_AUTH = 'on';
process.env.RELAY_OWNER_EMAIL = 'owner@relay.example';
const auth = await import('../src/auth.js');
const relay = await import('../src/index.js');
const { runAsUser } = await import('../src/store.js');
const { createServer } = await import('../server.js');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); delete process.env.RELAY_AUTH; delete process.env.RELAY_OWNER_EMAIL; });

const owner = auth.findOrCreateUser({ email: 'owner@relay.example' });
// The owner had a campaign before onboarding existed.
await runAsUser(owner.id, () => relay.createCampaign(relay.SAMPLE_BRIEF));
const sessionFor = (u) => auth.createSession({ headers: {} }, u).split(';')[0];
const as = (u) => {
  const cookie = sessionFor(u);
  return async (path, { method = 'GET', body } = {}) => {
    const r = await fetch(`${base}${path}`, { method, headers: { cookie, origin: base, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
};
const newbie = auth.findOrCreateUser({ email: 'new@startup.example' });
const api = as(newbie);
const stepsOf = (o) => Object.fromEntries(o.checklist.steps.map((s) => [s.id, s.done]));

test('a new account gets the welcome, all tips and a four-step checklist', async () => {
  const me = (await api('/api/me')).body;
  assert.equal(me.onboarding.isNew, true);
  assert.deepEqual(me.onboarding.tipsSeen, []);
  assert.deepEqual(me.onboarding.checklist.steps.map((s) => s.id), ['campaign', 'media', 'assets', 'launch'], 'without an email service the third step is reading the pitches');
  assert.equal(me.onboarding.checklist.done, 0);
});

test('a tip stays dismissed', async () => {
  await api('/api/onboarding', { method: 'POST', body: { tip: 'journalists' } });
  await api('/api/onboarding', { method: 'POST', body: { tip: 'not-a-tip' } });
  assert.deepEqual((await api('/api/onboarding')).body.tipsSeen, ['journalists']);
});

test('the example is a full campaign, marked as such, and doesn’t count as your own', async () => {
  const c = (await api('/api/campaigns', { method: 'POST', body: { example: true } })).body;
  assert.equal(c.example, true);
  assert.match(c.name, /^Example: Lumora Mobility/);
  assert.ok(c.assets.pitches.length > 0);
  const o = (await api('/api/onboarding')).body;
  assert.equal(o.isNew, true);
  assert.equal(stepsOf(o).campaign, false);
  assert.match(o.checklist.steps.find((s) => s.id === 'media').href, new RegExp(`#/c/${c.id}/media`), 'steps point at the example until there’s a campaign of your own');
});

test('the checklist ticks off as you build, review, read and launch — then goes away', async () => {
  const brief = { ...relay.SAMPLE_BRIEF, news: 'Northwind Analytics launches Tally, software that reconciles restaurant invoices automatically, for $49 a month.', org: 'Northwind Analytics' };
  const c = (await api('/api/campaigns', { method: 'POST', body: { brief, research: false } })).body;
  let o = (await api('/api/onboarding')).body;
  assert.equal(o.isNew, false);
  assert.equal(stepsOf(o).campaign, true);
  assert.match(o.checklist.steps.find((s) => s.id === 'launch').href, new RegExp(`#/c/${c.id}/launch`), 'now they point at your own campaign');
  await api('/api/onboarding', { method: 'POST', body: { event: 'media' } });
  o = (await api('/api/onboarding', { method: 'POST', body: { event: 'assets' } })).body;
  assert.deepEqual(stepsOf(o), { campaign: true, media: true, assets: true, launch: false });
  assert.equal(o.checklist.done, 3);
  assert.equal((await api(`/api/campaigns/${c.id}/approve`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await api(`/api/campaigns/${c.id}/launch`, { method: 'POST', body: {} })).status, 200);
  o = (await api('/api/onboarding')).body;
  assert.equal(o.checklist, null, 'done: the checklist disappears');
  assert.ok(o.completedAt);
});

test('“Show tips again” brings every tip back', async () => {
  const o = (await api('/api/onboarding', { method: 'POST', body: { reset: 'tips' } })).body;
  assert.deepEqual(o.tipsSeen, []);
});

test('accounts that already had campaigns see no tips and no checklist', async () => {
  const o = (await as(owner)('/api/onboarding')).body;
  assert.equal(o.isNew, false);
  assert.equal(o.checklist, null);
  assert.ok(o.tipsSeen.includes('new') && o.tipsSeen.includes('c-media'));
  const back = (await as(owner)('/api/onboarding', { method: 'POST', body: { reset: 'tips', checklist: 'show' } })).body;
  assert.deepEqual(back.tipsSeen, []);
  assert.ok(back.checklist, 'they can bring both back from the account menu');
});

test('the admin sees how far new accounts get, and how fast', async () => {
  const later = auth.findOrCreateUser({ email: 'stuck@shop.example' });
  await as(later)('/api/me');
  const u = (await as(owner)('/api/admin/users')).body;
  const f = u.funnel;
  assert.equal(f.accounts, 2, 'only accounts that signed up since onboarding began');
  const count = Object.fromEntries(f.steps.map((s) => [s.id, s.count]));
  assert.deepEqual(count, { signup: 2, example: 1, campaign: 1, media: 1, test: 0, launch: 1 });
  assert.equal(f.sameDay, 1);
  assert.ok(f.medianHoursToFirst >= 0 && f.medianHoursToFirst < 1);
  const row = u.rows.find((r) => r.email === 'new@startup.example');
  assert.ok(row.firstOwnAt && row.hoursToFirst < 1);
  assert.equal(u.rows.find((r) => r.email === 'stuck@shop.example').firstOwnAt, '');
});
