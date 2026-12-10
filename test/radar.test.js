// Opportunities: the daily story radar and one-click expert-commentary campaigns (Claude simulated).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate, FIXED_NOW } from './helpers.js';

isolate('radar');
const { saveJournalists } = await import('../src/engine/directory.js');
const radar = await import('../src/engine/radar.js');
const relay = await import('../src/index.js');

const now = new Date().toISOString();
const today = now.slice(0, 10);
saveJournalists([
  { id: 'nina-cole@citybike.com', name: 'Nina Cole', outlet: 'City Bike', domain: 'citybike.com', emails: [{ address: 'nina@citybike.com', provider: 'published', foundAt: now, verifiedAt: now }], social: {}, beats: { transport: 1 }, topics: {}, terms: {}, articles: [], recent: [{ title: 'Why the e-bike tariff will hit commuters', url: 'https://citybike.com/tariff', date: today }], regions: [], campaigns: [], firstSeen: now, lastSeen: now },
  { id: 'omar-li@greenwheels.com', name: 'Omar Li', outlet: 'Green Wheels', domain: 'greenwheels.com', emails: [{ address: 'omar@greenwheels.com', provider: 'published', foundAt: now, verifiedAt: now }], social: {}, beats: { transport: 1 }, topics: {}, terms: {}, articles: [{ title: 'E-bike tariff explained', url: 'https://greenwheels.com/explained', date: today }], recent: [], regions: [], campaigns: [], firstSeen: now, lastSeen: now, zone: 'us', coverage: { transport: { title: 'x', url: 'y', date: today } } },
  { id: 'pat-roe@foodnews.com', name: 'Pat Roe', outlet: 'Food News', domain: 'foodnews.com', emails: [{ address: 'pat@foodnews.com', provider: 'published', foundAt: now, verifiedAt: now }], social: {}, beats: { food: 1 }, topics: {}, terms: {}, articles: [{ title: 'Best pizza in town', url: 'https://foodnews.com/pizza', date: today }], recent: [], regions: [], campaigns: [], firstSeen: now, lastSeen: now },
]);

const day = new Date().toUTCString();
const seen = today.replace(/-/g, '') + 'T080000Z';
const fakeFetch = async (url) => {
  const u = String(url);
  if (u.includes('gdeltproject')) return new Response(JSON.stringify({ articles: [{ url: 'https://citybike.com/tariff', title: 'Why the e-bike tariff will hit commuters', seendate: seen, domain: 'citybike.com', sourcecountry: 'United States' }] }));
  if (u.includes('news.google.com')) return new Response(`<rss><channel>
<item><title>Lumora Mobility opens a new store - Local News</title><link>https://news.google.com/x1</link><pubDate>${day}</pubDate><source url="https://localnews.example">Local News</source></item>
<item><title>New e-bike tariff takes effect - Daily Wire</title><link>https://news.google.com/x2</link><pubDate>${day}</pubDate><source url="https://dailywire.example">Daily Wire</source></item>
</channel></rss>`);
  if (u.endsWith('/robots.txt')) return new Response('', { headers: { 'content-type': 'text/plain' } });
  if (u === 'https://citybike.com/tariff') return new Response(`<html><head><script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', author: { '@type': 'Person', name: 'Nina Cole' } })}</script></head><body>…</body></html>`, { headers: { 'content-type': 'text/html' } });
  return new Response('no', { status: 404 });
};
let seenByPicker = null;
const pick = async ({ profile, articles }) => {
  seenByPicker = articles.map((a) => a.title);
  const i = articles.findIndex((a) => /hit commuters/.test(a.title));
  return { opportunities: [{ articles: [i, articles.findIndex((a) => /takes effect/.test(a.title))], headline: 'A new e-bike tariff takes effect', why: 'Dana runs an e-bike maker.', angle: 'What it means for commuter prices', comment: 'Tariffs land on commuters first. We expect prices to rise, so buyers should compare total cost of ownership.', spokesperson: 'Dana Reyes', score: 82, hoursLeft: 18, keywords: ['e-bike tariff', 'tariff'] }], usage: null };
};

const profileIn = { org: 'Lumora Mobility', website: 'lumora.example', about: 'Lumora makes folding e-bikes.', topics: 'e-bike tariff, micromobility', sectors: ['transport'], region: 'us', contactEmail: 'press@lumora.example', spokespeople: [{ name: 'Dana Reyes', title: 'CEO', expertise: 'e-bike pricing and supply chains' }] };

test('the profile needs an organisation, a topic and a spokesperson', () => {
  assert.throws(() => radar.saveProfile({ ...profileIn, topics: '' }), /topic/);
  assert.throws(() => radar.saveProfile({ ...profileIn, spokespeople: [] }), /spokesperson/);
  const p = radar.saveProfile(profileIn);
  assert.deepEqual(p.topics, ['e-bike tariff', 'micromobility']);
  assert.equal(radar.scanDue(radar.loadRadar()), true, 'a new profile is due a scan');
});

test('a scan finds the story, drafts the comment, and finds its reporter and others on the topic', async () => {
  const r = await radar.scanOpportunities({ fetchImpl: fakeFetch, delayMs: 0, pick });
  assert.equal(r.added, 1);
  assert.ok(!seenByPicker.some((t) => /Lumora Mobility opens/.test(t)), 'coverage of your own organisation is not an opportunity');
  const o = radar.loadRadar().opportunities[0];
  assert.equal(o.url, 'https://citybike.com/tariff', 'a readable article link is preferred over Google News');
  assert.equal(o.spokesperson.name, 'Dana Reyes');
  assert.match(o.comment, /Tariffs land on commuters first/);
  const nina = o.journalists.find((j) => j.name === 'Nina Cole');
  assert.ok(nina && nina.wrote && nina.hasAddress, 'the story’s own reporter, found from the byline');
  assert.ok(o.journalists.some((j) => j.name === 'Omar Li' && !j.wrote), 'another reporter who covered the topic');
  assert.ok(!o.journalists.some((j) => j.name === 'Pat Roe'), 'not reporters on other beats');
  const again = await radar.scanOpportunities({ fetchImpl: fakeFetch, delayMs: 0, pick });
  assert.equal(again.added, 0, 'the same story isn’t added twice');
  assert.equal(radar.scanDue(radar.loadRadar()), false);
});

test('Pitch this: an expert-commentary campaign with only pitches, to the chosen reporters, sent now', async () => {
  const { createServer } = await import('../server.js');
  const server = createServer();
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const o = radar.loadRadar().opportunities[0];
  const nina = o.journalists.find((j) => j.name === 'Nina Cole');
  const res = await fetch(`${base}/api/radar/${o.id}/pitch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ comment: 'Tariffs land on commuters first, so compare total cost of ownership.', spokesperson: 'Dana Reyes', journalists: [nina.id] }) });
  assert.equal(res.status, 201);
  const { campaignId } = await res.json();
  const c = relay.loadCampaign(campaignId);
  assert.equal(c.plan.flags.mode, 'commentary');
  assert.equal(c.analysis.topic.id, 'commentary');
  assert.deepEqual(c.plan.channels.map((x) => x.id), ['pitch_email']);
  assert.deepEqual(c.targets.map((t) => t.name), ['Nina Cole'], 'exactly the reporters chosen');
  const p = c.assets.pitches[0];
  assert.equal(p.kind, 'commentary');
  assert.match(p.body, /“Tariffs land on commuters first, so compare total cost of ownership\.” — Dana Reyes, CEO at Lumora Mobility/);
  assert.match(p.body, /On your piece “Why the e-bike tariff will hit commuters”/);
  assert.match(p.body, /no thanks/i);
  assert.ok(p.subject.length <= 60);
  assert.ok(new Date(p.sendAt) - Date.now() < 60 * 60000, 'goes out now, not next Tuesday');
  assert.equal(c.assets.followUps.length, 0);
  assert.ok(!c.qa.checks.some((x) => /^PR-/.test(x.id)), 'no press-release checks: nothing is published');
  assert.equal(c.qa.errors, 0, JSON.stringify(c.qa.checks.filter((x) => !x.pass)));
  relay.approveCampaign(c);
  await relay.launchCampaign(c);
  assert.ok(!c.jobs.some((j) => j.type === 'newsroom' || j.type === 'wire' || j.type === 'social'));
  assert.equal(radar.loadRadar().opportunities[0].status, 'pitched');
  assert.equal(radar.loadRadar().opportunities[0].campaignId, campaignId);
});

test('dismissing hides an opportunity; a profile is suggested from your campaigns', async () => {
  const o = radar.loadRadar().opportunities[0];
  radar.setStatus(o.id, 'dismissed');
  assert.equal(radar.loadRadar().opportunities[0].status, 'dismissed');
  await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const s = radar.suggestProfile();
  assert.ok(s.org && s.spokespeople.length && s.topics.length, JSON.stringify(s));
});
