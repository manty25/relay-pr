// Media area: a California law firm's campaign goes to outlets based in California, not national press.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isolate, FIXED_NOW } from './helpers.js';

isolate('area');
const { guessInArea, outletsInArea } = await import('../src/engine/area.js');
const { placeOf } = await import('../src/engine/discovery.js');
const { normalizeBrief } = await import('../src/engine/brief.js');
const { classify } = await import('../src/engine/analyze.js');
const { createCampaign } = await import('../src/index.js');

const brief = { org: 'Harbor Legal', news: 'Harbor Legal launches fixed-fee legal services for small businesses', city: 'San Diego', facts: ['The law firm offers flat-fee contract review'], area: { scope: 'local', name: 'California' } };

test('the area choice decides the place: local uses the named area, national and international have none', () => {
  const b = normalizeBrief(brief);
  assert.equal(placeOf(b, classify(b)), 'California');
  const n = normalizeBrief({ ...brief, area: { scope: 'national' } });
  assert.equal(placeOf(n, classify(n)), '');
  const auto = normalizeBrief({ ...brief, area: undefined });
  assert.equal(auto.area.scope, 'auto');
  assert.equal(placeOf(auto, classify(auto)), '', 'a product launch is not a local story by default');
  const named = normalizeBrief({ ...brief, area: { scope: 'local', name: '' } });
  assert.equal(placeOf(named, classify(named)), 'San Diego', 'falls back to the city');
});

test('without Claude: names and repeated local coverage, never national outlets', () => {
  assert.equal(guessInArea({ domain: 'californiaglobe.com', name: 'California Globe' }, 'California'), true);
  const arts = [{ domain: 'gvwire.com', title: 'California law firms expand' }, { domain: 'gvwire.com', title: 'New California rules for lawyers' }];
  assert.equal(guessInArea({ domain: 'gvwire.com', name: 'GV Wire' }, 'California', arts), true);
  const nat = [{ domain: 'nytimes.com', title: 'California law firms expand' }, { domain: 'nytimes.com', title: 'California courts' }];
  assert.equal(guessInArea({ domain: 'nytimes.com', name: 'The New York Times' }, 'California', nat), false);
});

test('Claude’s answers are cached per outlet and area', async () => {
  let calls = 0;
  const classifyFn = async ({ outlets }) => { calls++; return outlets.filter((o) => ['latimes.com', 'sacbee.com'].includes(o.domain)).map((o) => o.domain); };
  const outlets = [{ domain: 'latimes.com', name: 'Los Angeles Times' }, { domain: 'sacbee.com', name: 'Sacramento Bee' }, { domain: 'wsj.com', name: 'WSJ' }];
  const r1 = await outletsInArea('California', outlets, { classify: classifyFn });
  assert.deepEqual(r1.inArea.sort(), ['latimes.com', 'sacbee.com']);
  const r2 = await outletsInArea('california', outlets, { classify: classifyFn });
  assert.equal(calls, 1, 'second campaign uses the cache');
  assert.equal(r2.by, 'cache');
});

test('a California campaign targets only outlets based in California', async () => {
  delete process.env.RELAY_OFFLINE;
  const day = new Date().toUTCString();
  const item = (t, d, n) => `<item><title>${t} - ${n}</title><link>https://news.google.com/x/${encodeURIComponent(t)}</link><pubDate>${day}</pubDate><source url="https://${d}">${n}</source></item>`;
  const rss = `<rss><channel>
${item('California law firms adopt flat fees', 'dailyjournal.com', 'Daily Journal')}
${item('Small businesses in California seek legal help', 'sacbee.com', 'Sacramento Bee')}
${item('California legal market grows', 'law.com', 'Law.com')}
${item('California law firm merger', 'wsj.com', 'WSJ')}
</channel></rss>`;
  const fakeFetch = async (url) => (String(url).includes('gdelt') ? new Response('{"articles":[]}') : new Response(rss));
  const areaClassify = async ({ outlets }) => outlets.filter((o) => ['dailyjournal.com', 'sacbee.com', 'latimes.com'].includes(o.domain)).map((o) => o.domain);
  const c = await createCampaign(brief, { now: FIXED_NOW, fetchImpl: fakeFetch, areaClassify });
  const domains = c.targets.map((t) => t.domain);
  assert.ok(domains.includes('dailyjournal.com') && domains.includes('sacbee.com'), `California outlets targeted: ${domains}`);
  assert.ok(!domains.some((d) => ['wsj.com', 'law.com', 'nytimes.com', 'reuters.com'].includes(d)), `no national outlets: ${domains}`);
  assert.ok(c.targeting.excluded.outOfArea > 0);
  assert.equal(c.discovery.query.local, 'California');
  assert.match(c.discovery.query.news, /"California"/);
  process.env.RELAY_OFFLINE = '1';
});
