// The journalists' side: pitch footer, their own page, preferences that bind every sender, one-click ratings.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate, FIXED_NOW } from './helpers.js';

isolate('journalists');
const relay = await import('../src/index.js');
const jp = await import('../src/engine/jprefs.js');
const { importContactsCsv, recordPitch, loadSuppression } = await import('../src/engine/contacts.js');
const auth = await import('../src/auth.js');
const { createServer } = await import('../server.js');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
process.env.RELAY_PUBLIC_URL = base;
after(() => server.close());

importContactsCsv(`name,email,outlet,domain,beats,recent_article_title,recent_article_url,recent_article_date
Ana Rider,ana@spokes.example.org,Spokes Daily,spokes.example.org,transport;consumer-tech,Folding e-bikes win over city commuters,https://spokes.example.org/folding,2026-11-10
Ben Wheel,ben@cityride.example.org,City Ride,cityride.example.org,transport,Why commuters are switching to e-bikes,https://cityride.example.org/switch,2026-11-10
Cara Volt,cara@gearlab.example.org,Gear Lab,gearlab.example.org,consumer-tech;transport,The best e-bike batteries,https://gearlab.example.org/batteries,2026-11-10`);
const names = (c) => c.targets.filter((t) => t.source === 'import').map((t) => t.name).sort();
const linkIdOf = (body) => body.match(/\/j\/([A-Za-z0-9]{12})\b/)[1];

test('every pitch says it came through Relay, with one-click ratings and a link to the reporter’s page', async () => {
  const c = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const p = c.assets.pitches.find((x) => x.name === 'Ana Rider');
  assert.match(p.body, /\n—\nSent by .+ via Relay\. Relevant to you\? Yes: http\S+\/j\/[A-Za-z0-9]{12}\/y · Not my beat: \S+\/n\nYour settings, and what Relay holds about you: \S+\/j\/[A-Za-z0-9]{12}$/);
  const l = jp.resolveLink(linkIdOf(p.body));
  assert.equal(l.email, 'ana@spokes.example.org'); assert.equal(l.campaignId, c.id);
  assert.equal(linkIdOf(relay.loadCampaign(c.id).assets.pitches.find((x) => x.name === 'Ana Rider').body), linkIdOf(p.body), 'stable link');
  assert.ok(c.qa.checks.find((x) => x.id === 'PT-1').pass, 'the footer doesn’t count toward pitch length');
});

test('“Not my beat” is recorded on the campaign and keeps that reporter off future pitches on the topic', async () => {
  const c = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const ben = c.assets.pitches.find((x) => x.name === 'Ben Wheel');
  const id = linkIdOf(ben.body);
  const r = await fetch(`${base}/j/${id}/n`, { redirect: 'manual' });
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), `/j/${id}?rated=n`);
  const saved = relay.loadCampaign(c.id);
  assert.ok(saved.events.some((e) => e.type === 'rating' && e.email === 'ben@cityride.example.org' && e.value === 'not_my_beat'));
  assert.ok(jp.prefsFor('ben@cityride.example.org').notBeats.length);
  const next = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  assert.ok(!names(next).includes('Ben Wheel'), names(next).join());
  assert.ok(next.targeting.excluded.journalistPrefs >= 1);
  await fetch(`${base}/j/${linkIdOf(c.assets.pitches.find((x) => x.name === 'Ana Rider').body)}/y`, { redirect: 'manual' });
  assert.equal(jp.ratingStats().relevant, 1);
});

test('their settings bind every sender: pause, monthly limit, topics to avoid, declared beats, left the outlet', async () => {
  jp.savePrefs('cara@gearlab.example.org', { pausedUntil: '2099-01-01' });
  assert.ok(!names(await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW })).includes('Cara Volt'), 'paused');
  jp.savePrefs('cara@gearlab.example.org', { pausedUntil: '', avoid: 'folding e-bikes' });
  assert.ok(!names(await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW })).includes('Cara Volt'), 'avoided topic');
  jp.savePrefs('cara@gearlab.example.org', { avoid: '', beats: 'opera, ballet' });
  assert.ok(!names(await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW })).includes('Cara Volt'), 'declared beats replace the guess');
  jp.savePrefs('cara@gearlab.example.org', { beats: 'e-bikes, transport' });
  assert.ok(names(await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW })).includes('Cara Volt'), 'back when it fits');
  recordPitch('ana@spokes.example.org', 'cmp_elsewhere');
  assert.ok(!names(await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW })).includes('Ana Rider'), 'default: one pitch per 30 days');
  jp.savePrefs('ana@spokes.example.org', { cap: 2 });
  assert.ok(names(await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW })).includes('Ana Rider'), 'she allows two a month');
  jp.savePrefs('ana@spokes.example.org', { leftOutlet: true });
  assert.ok(!names(await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW })).includes('Ana Rider'), 'left the outlet');
  jp.savePrefs('ana@spokes.example.org', { leftOutlet: false, notes: 'Short pitches with data, please.' });
  const c = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  assert.equal(c.targets.find((t) => t.name === 'Ana Rider').prefs.notes, 'Short pitches with data, please.', 'senders see their note');
  const people = (await import('../src/engine/people.js')).listPeople({ q: 'Ana Rider' });
  assert.equal(people.rows[0].prefs.claimed, true);
});

test('their page: what Relay holds, settings, stop and delete; claim by email never reveals who is in the database', async () => {
  const c = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const id = linkIdOf(c.assets.pitches.find((x) => x.name === 'Cara Volt').body);
  const page = await fetch(`${base}/j/${id}`);
  assert.equal(page.status, 200); assert.match(await page.text(), /journalist\.js/);
  const d = await (await fetch(`${base}/j/${id}/data`)).json();
  assert.equal(d.email, 'cara@gearlab.example.org');
  assert.equal(d.from.org, 'Lumora Mobility');
  const saved = await (await fetch(`${base}/j/${id}/prefs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cap: 4, embargo: false, notes: 'No embargoes.' }) })).json();
  assert.equal(saved.cap, 4); assert.equal(saved.embargo, false);
  assert.equal((await fetch(`${base}/j/nonexistent99/data`)).status, 404);
  assert.equal((await fetch(`${base}/charter`)).status, 200);
  assert.equal((await fetch(`${base}/for-journalists`)).status, 200);
  const mails = [];
  auth.setMailer(async (m) => mails.push(m));
  const claim = (email) => fetch(`${base}/for-journalists/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) }).then((r) => r.json());
  assert.deepEqual(await claim('cara@gearlab.example.org'), { sent: true });
  assert.deepEqual(await claim('stranger@nowhere.example'), { sent: true }, 'same answer');
  assert.equal(mails.length, 1); assert.equal(mails[0].to, 'cara@gearlab.example.org'); assert.match(mails[0].text, /\/j\/[A-Za-z0-9]{12}/);
  await fetch(`${base}/j/${id}/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.ok(loadSuppression().some((x) => JSON.stringify(x).includes('cara@gearlab.example.org')));
  await fetch(`${base}/j/${id}/forget`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(jp.prefsFor('cara@gearlab.example.org'), null);
});

test('settings changed after a campaign is built still win at send time', async () => {
  const c = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const ben = c.targets.find((t) => t.name === 'Ben Wheel') || c.targets.find((t) => t.source === 'import');
  jp.savePrefs(ben.email, { pausedUntil: '2099-01-01' });
  relay.approveCampaign(c);
  await relay.launchCampaign(c);
  const job = c.jobs.find((j) => j.type === 'email' && c.assets.pitches.find((p) => p.id === j.ref)?.email === ben.email && j.stage !== 'follow_up');
  assert.equal(job.status, 'skipped');
  assert.match(job.reason, /Relay settings \(paused\)/);
});
