// Shared inboxes (contact@, newsroom@) and unnamed contacts: shown under the outlet's name, greeted as a team,
// ranked below named reporters, and upgraded to the named reporters behind them (simulated outlet, no network).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate, FIXED_NOW } from './helpers.js';

isolate('inbox');
const inbox = await import('../src/engine/inbox.js');
const relay = await import('../src/index.js');
const { importContactsCsv, loadContacts } = await import('../src/engine/contacts.js');
const people = await import('../src/engine/people.js');
const { findReportersAt } = await import('../src/engine/staff.js');
const { ensureRecentArticles } = await import('../src/engine/profiles.js');
const { pitchFor } = await import('../src/generate/compose.js');
const { createServer } = await import('../server.js');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

test('shared addresses are recognised; people’s addresses are not', () => {
  const cases = {
    'contact@maddyness.com': 'general inbox', 'Info@x.com': 'general inbox', 'hello+pr@sifted.eu': 'general inbox', 'contact-us@x.com': 'general inbox',
    'newsroom@x.com': 'newsroom', 'news.desk@x.com': 'newsroom', 'redaction@maddyness.com': 'newsroom', 'toimitus@hs.fi': 'newsroom',
    'tips@x.com': 'tips line', 'tips.uk@theverge.com': 'tips line', 'press-office@bbc.co.uk': 'press inbox', 'editors@x.com': 'editors',
    'business@x.com': 'business desk', 'maddyness@maddyness.com': 'general inbox',
    'anna.dupont@x.com': '', 'jsmith@x.com': '', 'alex@x.com': '', 'tom.news@x.com': '', 'kim@kimnews.com': '',
  };
  for (const [email, label] of Object.entries(cases)) assert.equal(inbox.deskLabel(email), label, email);
});

test('a placeholder name becomes the outlet’s inbox, a first.last address gives a name, real names stay', () => {
  const id = (name, email, outlet = 'Maddyness', outletKnown = true) => inbox.identify({ name, email, outlet, outletKnown });
  assert.deepEqual(id('contact', 'contact@maddyness.com'), { name: 'Maddyness general inbox', desk: 'general inbox', unnamed: false, nameGuessed: false, greetTeam: 'Maddyness' });
  assert.equal(id('', 'newsroom@nytimes.com', 'The New York Times').name, 'The New York Times newsroom');
  assert.equal(id('Maddyness Newsroom', 'redaction@maddyness.com').name, 'Maddyness Newsroom', 'a team name you gave is kept');
  assert.equal(id('Maddyness Newsroom', 'redaction@maddyness.com').desk, 'newsroom');
  assert.equal(id('Anna Dupont', 'contact@maddyness.com').desk, '', 'you named the person who reads it');
  assert.deepEqual(id('anna.dupont', 'anna.dupont@x.com'), { name: 'Anna Dupont', desk: '', unnamed: false, nameGuessed: true, greetTeam: '' });
  assert.equal(id('jsmith', 'jsmith@x.com').unnamed, true);
  assert.equal(id('Jo', 'jo@x.com').unnamed, false, '“Jo” for jo@ is a real name');
  assert.equal(id('contact', 'contact@strictlyvc.com', 'Strictlyvc', false).greetTeam, '', 'no team greeting with a guessed outlet name');
  assert.equal(inbox.outletFromDomain('maddyness.com'), 'Maddyness');
  assert.equal(inbox.outletFromDomain('bbc.co.uk'), 'BBC');
});

test('pitches greet the team at a shared inbox — never “Hi contact,”', () => {
  const g = (t) => inbox.greeting(t);
  assert.equal(g({ name: 'contact', email: 'contact@maddyness.com', outlet: 'Maddyness' }), 'Hi Maddyness team,', 'older targets without the desk field too');
  assert.equal(g({ name: 'x', email: 'newsroom@nyt.com', outlet: 'The New York Times', desk: 'newsroom', greetTeam: 'The New York Times' }), 'Hi New York Times team,');
  assert.equal(g({ name: 'Strictlyvc general inbox', email: 'contact@strictlyvc.com', outlet: 'Strictlyvc', desk: 'general inbox', greetTeam: '' }), 'Hello,');
  assert.equal(g({ name: 'jsmith', email: 'jsmith@x.com' }), 'Hi,');
  assert.equal(g({ name: 'anna.dupont', email: 'anna.dupont@x.com' }), 'Hi Anna,');
  assert.equal(g({ name: 'Anna Dupont', email: 'contact@maddyness.com', outlet: 'Maddyness' }), 'Hi Anna,');
  assert.equal(g({ name: 'Alex Kim', email: 'alex@x.com' }), 'Hi Alex,');
  assert.equal(g({ name: 'CityCycle news desk', email: 'tips@citycycle.news', outlet: 'CityCycle', source: 'directory-desk' }), 'Hi CityCycle team,');
  const brief = { ...relay.SAMPLE_BRIEF, sender: { name: 'Sam' }, contact: { email: 'press@lumora.example' }, spokesperson: { name: 'Ana Ruiz' } };
  const core = { news: 'Lumora launches a 14 kg folding e-bike.', detail: '', whyItMatters: '' };
  const p = pitchFor({ target: { id: 't1', name: 'contact', email: 'contact@maddyness.com', outlet: 'Maddyness', desk: 'general inbox', greetTeam: 'Maddyness', recentArticle: { title: 'Les vélos pliants' }, beats: ['transport'] }, kind: 'launch', core, brief, launchAt: FIXED_NOW, exclusiveDeadline: FIXED_NOW, newsroomUrl: 'https://x.example' });
  assert.match(p.body, /^Hi Maddyness team,\n/);
  assert.match(p.body, /I saw Maddyness’s recent story, “Les vélos pliants”/);
  assert.doesNotMatch(p.body, /Hi contact|your recent Maddyness piece/);
});

// ---- simulated outlet --------------------------------------------------------------------------
const today = new Date().toUTCString();
const SITE = {
  'https://citycycle.news/robots.txt': 'User-agent: *\nAllow: /\n',
  'https://citycycle.news/': '<html><head><title>CityCycle | News for riders</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body><a href="/contact">Contact us</a></body></html>',
  'https://citycycle.news/feed.xml': `<?xml version="1.0"?><rss><channel>
    <item><title>Why commuters are switching to folding e-bikes</title><link>https://citycycle.news/2026/folding-ebikes</link><pubDate>${today}</pubDate><dc:creator>Riya Shah</dc:creator></item>
    <item><title>Local bakery wins award</title><link>https://citycycle.news/2026/bakery</link><pubDate>${today}</pubDate><dc:creator>Ann Lee</dc:creator></item>
  </channel></rss>`,
  'https://citycycle.news/2026/folding-ebikes': '<html><head><script type="application/ld+json">{"@type":"NewsArticle","author":{"@type":"Person","name":"Riya Shah","url":"https://citycycle.news/author/riya-shah"}}</script></head><body>By Riya Shah</body></html>',
  'https://citycycle.news/author/riya-shah': '<html><body><h1>Riya Shah</h1><a href="mailto:riya.shah@citycycle.news">Email</a><a href="/2026/11/02/the-commuter-e-bike-price-war">The commuter e-bike price war heats up</a><a href="/2026/10/20/scooter-parking-rules">Council votes on scooter parking rules</a></body></html>',
  'https://citycycle.news/contact': '<html><body>Write to contact@citycycle.news</body></html>',
};
const fakeFetch = (url) => { const b = SITE[String(url)]; return Promise.resolve(b ? new Response(b, { headers: { 'content-type': String(url).endsWith('.xml') ? 'application/rss+xml' : 'text/html' } }) : new Response('not found', { status: 404 })); };
const online = async (fn) => { delete process.env.RELAY_OFFLINE; try { return await fn(); } finally { process.env.RELAY_OFFLINE = '1'; } };

importContactsCsv(`name,email,domain,beats
contact,contact@citycycle.news,citycycle.news,transport;consumer-tech
,newsroom@cyclewire.example,cyclewire.example,transport
Alex Kim,alex@spokes.example.org,spokes.example.org,transport;consumer-tech`);
const row = (email) => people.allPeople().find((p) => p.email === email);

test('the Journalists list shows the outlet’s inbox instead of “contact”', () => {
  const p = row('contact@citycycle.news');
  assert.equal(p.name, 'Citycycle general inbox');
  assert.equal(p.desk, 'general inbox');
  assert.equal(p.colleagues, 0);
  assert.equal(row('newsroom@cyclewire.example').name, 'Cyclewire newsroom');
  assert.equal(row('alex@spokes.example.org').desk, '');
  assert.equal(people.peopleStats().sharedInboxes, 2);
  assert.ok(people.listPeople({ q: 'shared inbox' }).rows.some((x) => x.email === 'contact@citycycle.news'), 'searchable as a shared inbox');
});

test('a shared inbox shows the outlet’s latest stories, and Relay learns the outlet’s real name', async () => {
  const list = await online(() => ensureRecentArticles(row('contact@citycycle.news'), { fetchImpl: fakeFetch, delayMs: 0 }));
  assert.equal(list[0].title, 'Why commuters are switching to folding e-bikes');
  const p = row('contact@citycycle.news');
  assert.equal(p.recentVia, 'outlet-feed');
  assert.equal(p.name, 'CityCycle general inbox', 'site name read from the home page');
  assert.equal(p.greetTeam, 'CityCycle');
});

test('a campaign pitches a shared inbox as a team, ranked below a named reporter at the same outlet', async () => {
  const before = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const deskT = before.targets.find((t) => t.email === 'contact@citycycle.news');
  assert.ok(deskT, 'the shared inbox is on the list while it’s all Relay knows at that outlet');
  assert.equal(deskT.desk, 'general inbox');
  assert.match(deskT.reason, /shared inbox/);
  const pitch = before.assets.pitches.find((x) => x.to === 'contact@citycycle.news' || x.email === 'contact@citycycle.news' || x.targetId === deskT.id);
  assert.ok(pitch, 'pitch written');
  assert.match(pitch.body, /^Hi CityCycle team,/);
  assert.doesNotMatch(pitch.body, /Hi contact/);

  // Find the named reporters behind it, then build again: the named reporter takes the outlet's place (TG-2).
  const r = await online(() => findReportersAt({ domain: 'citycycle.news', outlet: 'CityCycle', beats: ['transport'] }, { fetchImpl: fakeFetch, delayMs: 0 }));
  assert.ok(r.reporters >= 1 && r.withEmail === 1, JSON.stringify(r));
  const d = row('contact@citycycle.news');
  assert.equal(d.colleagues, 1);
  assert.deepEqual(people.colleaguesOf(d).map((x) => x.name), ['Riya Shah']);
  const after = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const atOutlet = after.targets.filter((t) => /citycycle/.test(t.domain));
  assert.deepEqual(atOutlet.map((t) => t.email), ['riya.shah@citycycle.news']);
});

test('you can name the person who reads a shared inbox, and pitches use their name', async () => {
  const id = `c:${loadContacts().find((c) => c.email === 'newsroom@cyclewire.example').id}`;
  const res = await fetch(`${base}/api/people/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Dana Fox', outlet: 'CycleWire' }) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.name, 'Dana Fox'); assert.equal(body.desk, '');
  assert.equal(inbox.greeting(people.personById(id)), 'Hi Dana,');
  const card = await (await fetch(`${base}/api/people/${encodeURIComponent(`c:${loadContacts().find((c) => c.email === 'contact@citycycle.news').id}`)}/card`)).json();
  assert.equal(card.person.desk, 'general inbox');
  assert.equal(card.person.greeting, 'Hi CityCycle team,');
  assert.deepEqual(card.colleagues.map((x) => x.name), ['Riya Shah']);
  const st = await (await fetch(`${base}/api/people/inboxes`)).json();
  assert.equal(st.running, false);
});
