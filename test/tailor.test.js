// Tailored pitching (PT-10): each reporter's recent work is read and judged; pitches are written for them and
// weak fits are held back. Claude is simulated; article pages come from a fake site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isolate, FIXED_NOW } from './helpers.js';

isolate('tailor');
const relay = await import('../src/index.js');
const { importContactsCsv } = await import('../src/engine/contacts.js');
const { offlineFit, coverageOf } = await import('../src/engine/tailor.js');
const { personKeyOf } = await import('../src/engine/people.js');

const day = '2026-11-10';
importContactsCsv(`name,email,outlet,domain,beats,recent_article_title,recent_article_url,recent_article_date
Ana Rider,ana@spokes.example.org,Spokes Daily,spokes.example.org,transport;consumer-tech,Folding e-bikes win over city commuters,https://spokes.example.org/folding,${day}
Ben Wheel,ben@cityride.example.org,City Ride,cityride.example.org,transport,Why commuters are switching to e-bikes,https://cityride.example.org/switch,${day}
Cara Volt,cara@gearlab.example.org,Gear Lab,gearlab.example.org,consumer-tech;transport,The best e-bike batteries of the year,https://gearlab.example.org/batteries,${day}
Dan Vine,dan@winenews.example.org,Wine News,winenews.example.org,transport;food,Ten Napa wineries to visit this winter,https://winenews.example.org/napa,${day}
Eve Ledger,eve@taxwatch.example.org,Tax Watch,taxwatch.example.org,transport;finance,What the new estate tax rules mean for you,https://taxwatch.example.org/estate,${day}
Fay Track,fay@railnews.example.org,Rail News,railnews.example.org,transport,Commuter rail adds weekend service,https://railnews.example.org/rail,${day}`);

const pages = {};
const fakeFetch = async (url) => {
  const u = String(url);
  if (u.endsWith('/robots.txt')) return new Response('', { headers: { 'content-type': 'text/plain' } });
  const slug = u.split('/').pop();
  return new Response(`<html><body><main><p>Article ${slug}: ${slug === 'napa' ? 'Pinot noir and long lunches in the valley.' : slug === 'estate' ? 'Estate planning changes for families.' : 'Riders want lighter bikes that fold and charge fast for the commute.'}</p></main></body></html>`, { headers: { 'content-type': 'text/html' } });
};
// Simulated Claude: fit from the articles it is given; a pitch without new numbers.
const calls = [];
const tailorFn = async ({ reporter, articles, story }) => {
  calls.push({ reporter, articles });
  const onTopic = articles.some((a) => /bike|commut/i.test(`${a.title} ${a.excerpt}`));
  return {
    relevance: onTopic ? 86 : 18, verdict: onTopic ? 'strong' : 'weak', by: 'claude',
    evidence: [{ point: `Covered: ${articles[0].title}`, url: articles[0].url }],
    angle: onTopic ? 'Lighter folding e-bikes for commuters' : 'None',
    offer: 'A test ride', risk: onTopic ? '' : 'They cover other topics.',
    subject: `For ${reporter.outlet}: a folding e-bike for commuters`,
    hook: `Your piece “${articles[0].title}” asked what commuters want.`,
    pitch: `${story.news.split(',')[0]}. It folds and recharges quickly.`,
  };
};

test('offline fit: on-topic coverage scores high, unrelated work low, nothing to read is unknown', () => {
  const terms = ['e-bike', 'commuter', 'foldable'];
  assert.equal(offlineFit([{ title: 'Folding e-bikes win over commuters' }, { title: 'Commuter e-bike rebates' }], terms).verdict, 'strong');
  assert.equal(offlineFit([{ title: 'Ten Napa wineries to visit' }, { title: 'Estate tax rules' }], terms).verdict, 'weak');
  assert.equal(offlineFit([], terms).verdict, 'unknown');
});

test('a reporter’s own recent work is what gets judged', () => {
  const t = { domain: 'spokes.example.org', recentArticle: { title: 'A', url: 'https://spokes.example.org/a', date: '2026-11-01' } };
  const person = { raw: { recent: [{ title: 'B', url: 'https://spokes.example.org/b', date: '2026-11-05' }] } };
  assert.deepEqual(coverageOf(t, person).map((a) => a.title), ['B', 'A'], 'newest first, deduplicated');
});

test('pitches are written for each reporter and weak fits are held back', async () => {
  const c = await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW });
  const listed = c.targets.filter((t) => t.source === 'import').map((t) => t.name);
  assert.ok(listed.includes('Dan Vine') || listed.includes('Eve Ledger'), `an off-topic reporter starts on the list: ${listed}`);

  // Approval waits while tailoring runs.
  const run = relay.runTailoring(c.id, { fetchImpl: fakeFetch, delayMs: 0, tailor: tailorFn });
  assert.throws(() => relay.approveCampaign(relay.loadCampaign(c.id)), /still tailoring/);
  const summary = await run;
  assert.equal(summary.status, 'done');
  assert.ok(summary.articlesRead > 0, 'articles were read');
  assert.ok(calls.some((x) => x.articles.some((a) => /Riders want lighter bikes/.test(a.excerpt))), 'Claude saw the article text, not just titles');

  const fresh = relay.loadCampaign(c.id);
  const names = fresh.targets.map((t) => t.name);
  assert.ok(!names.includes('Dan Vine') && !names.includes('Eve Ledger'), `weak fits held back: ${names}`);
  assert.ok(fresh.tailoring.heldBack.some((x) => x.name === 'Dan Vine' || x.name === 'Eve Ledger'));
  assert.ok(fresh.removedTargets.some((x) => ['Dan Vine', 'Eve Ledger'].includes(x.name)), 'held-back reporters can be restored from Removed');

  const ana = fresh.assets.pitches.find((p) => p.name === 'Ana Rider');
  assert.ok(ana.tailored);
  assert.equal(ana.fit.verdict, 'strong');
  assert.match(ana.body, /Your piece “Folding e-bikes win over city commuters” asked what commuters want\./);
  assert.match(ana.subject, /^(Exclusive: |Embargoed: )?For Spokes Daily: a folding e-bike/);
  assert.ok(ana.subject.length <= 60);
  assert.match(ana.body, /no thanks/i, 'opt-out line kept');
  const pt9 = fresh.qa.checks.find((x) => x.id === 'PT-10');
  assert.ok(pt9, 'fit check present');
  assert.ok(fresh.qa.checks.find((x) => x.id === 'AE-4').pass, 'no invented numbers');
});

test('a reporter you restore is not held back again', async () => {
  const c0 = relay.loadCampaign((await relay.createCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW })).id);
  await relay.runTailoring(c0.id, { fetchImpl: fakeFetch, delayMs: 0, tailor: tailorFn });
  let c = relay.loadCampaign(c0.id);
  const key = c.tailoring.heldBack[0].key;
  relay.updateSelection(c, { restore: [key] });
  (await import('../src/store.js')).saveCampaign(c);
  await relay.runTailoring(c.id, { fetchImpl: fakeFetch, delayMs: 0, tailor: tailorFn, force: true });
  c = relay.loadCampaign(c.id);
  assert.ok(c.targets.some((t) => personKeyOf(t) === key), 'restored reporter stays on the list');
});

test('a full test run tailors before it launches', async () => {
  const { campaign } = await relay.runTestCampaign(relay.SAMPLE_BRIEF, { now: FIXED_NOW, fetchImpl: fakeFetch, delayMs: 0, tailorFn, simulate: false });
  assert.ok(campaign.assets.pitches.some((p) => p.tailored));
  assert.equal(campaign.tailoring.summary.status, 'done');
});

test('a news desk with no articles on record is judged from its outlet’s headlines', () => {
  const t = { domain: 'gearlab.example.org', demo: true };
  const got = coverageOf(t, null, [], ['E-bike batteries tested', 'The best folding bikes']);
  assert.deepEqual(got.map((a) => a.title), ['E-bike batteries tested', 'The best folding bikes']);
  assert.equal(coverageOf({ ...t, recentArticle: { title: 'Own piece', url: 'https://x.example/a' } }, null, [], ['Headline']).length, 1, 'own work wins');
});
