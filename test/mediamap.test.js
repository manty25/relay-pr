// Top publications per sector: Claude's proposals checked against live coverage, administrator decisions,
// the user-facing list, and research that adds reporters at top outlets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('mediamap');
delete process.env.RELAY_OFFLINE;
const H = await import('../src/engine/harvest.js');
const M = await import('../src/engine/mediamap.js');
const { loadJournalists, saveJournalists } = await import('../src/engine/directory.js');
const { CATEGORIES } = await import('../src/knowledge/topics.js');
for (const c of CATEGORIES) if (c.id !== 'finance') H.removeCategory(c.id);
const cat = H.categories().find((c) => c.id === 'finance');

const today = new Date().toISOString().slice(0, 10);
const old = '2023-01-05';
const rssItem = (title, source, site, date = today, n = 0) => `<item><title>${title} - ${source}</title><link>https://news.google.com/rss/articles/${site}-${encodeURIComponent(title)}-${n}</link><pubDate>${new Date(date).toUTCString()}</pubDate><source url="https://www.${site}">${source}</source></item>`;
const rss = (items) => `<rss><channel>${items.join('')}</channel></rss>`;
const many = (k, source, site, date) => Array.from({ length: k }, (_, i) => rssItem(`${source} story ${i + 1} on payments`, source, site, date, i));
const page = (author, slug) => `<html><head><script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', datePublished: `${today}T08:00:00Z`, author: { '@type': 'Person', name: author, url: `/author/${slug}` } })}</script></head><body><main>story</main></body></html>`;

const searches = [];
const SITES = {
  'https://bigfinancenews.com/': '<html><head><link rel="alternate" type="application/rss+xml" href="/feed"></head><body>home</body></html>',
  'https://bigfinancenews.com/feed': `<rss><channel><item><title>Payments startups raise record rounds</title><link>https://bigfinancenews.com/p1</link><pubDate>${new Date(today).toUTCString()}</pubDate></item></channel></rss>`,
  'https://bigfinancenews.com/p1': page('Rosa Klein', 'rosa'),
  'https://bigfinancenews.com/author/rosa': '<main><a href="mailto:rosa.klein@bigfinancenews.com">Email Rosa</a></main>',
};
const fakeFetch = async (url) => {
  const u = String(url);
  if (u.includes('news.google.com')) {
    const q = decodeURIComponent(new URL(u).searchParams.get('q'));
    const gl = new URL(u).searchParams.get('gl');
    searches.push({ q, gl });
    if (gl === 'US' && q === 'site:ledgerdaily.com fintech') return new Response(rss([rssItem('Ledger on fintech', 'Ledger Daily', 'ledgerdaily.com')]));
    if (gl === 'US' && !q.startsWith('site:')) {
      return new Response(rss([
        rssItem('Banks and fintech', 'Ledger Daily', 'ledgerdaily.com', today, 7),
        ...many(4, 'Vendor Blog', 'vendorblog.com'),
        ...many(5, 'Big Finance News', 'bigfinancenews.com'),
        ...many(5, 'TradingView', 'tradingview.com'),
        ...many(3, 'Old Times', 'oldtimes.com', old),
        rssItem('Press release', 'PR Newswire', 'prnewswire.com'),
      ]));
    }
    if (gl === 'DE' && !q.startsWith('site:')) return new Response(rss([...many(3, 'Finanzblatt', 'finanzblatt.de'), ...many(2, 'Sometech', 'sometech.com')]));
    return new Response(rss([]));
  }
  if (u.endsWith('/robots.txt')) return new Response('', { headers: { 'content-type': 'text/plain' } });
  const body = SITES[u];
  return body ? new Response(body, { headers: { 'content-type': 'text/html' } }) : new Response('nope', { status: 404 });
};

const propose = async ({ zone }) => zone === 'us'
  ? [{ name: 'Ledger Daily', domain: 'https://www.ledgerdaily.com/', type: 'business', country: 'United States', why: 'The fintech business daily' },
    { name: 'Any Wire', domain: 'anywire.com', type: 'wire', country: 'United States', why: 'Wire' },
    { name: 'Ghost Magazine', domain: 'ghostmag.com', type: 'trade', country: 'United States', why: 'Maybe made up' }]
  : [{ name: 'Brit Money', domain: 'britmoney.co.uk', type: 'trade', country: 'United Kingdom', why: 'UK' },
    { name: 'Euro Finance', domain: 'eurofinance.eu', type: 'specialist', country: 'Pan-European', why: 'Pan-European fintech news' }];
const reviews = [];
const review = async ({ zone, candidates }) => {
  reviews.push({ zone, domains: candidates.map((c) => c.domain) });
  return candidates.map((c) => ({ domain: c.domain, keep: c.domain === 'bigfinancenews.com', name: c.domain === 'bigfinancenews.com' ? 'Big Finance News' : c.name, type: 'business', country: 'United States', importance: 4, why: 'Covers payments closely' }));
};

test('a sector map: Claude proposes, coverage confirms, the review drops vendors, stock sites and wires', async () => {
  const out = await M.mapSector(cat, 'us', { propose, review, fetchImpl: fakeFetch, pause: 0 });
  const by = Object.fromEntries(out.map((o) => [o.domain, o]));
  assert.equal(by['ledgerdaily.com'].status, 'confirmed', 'proposed and covered');
  assert.equal(by['ledgerdaily.com'].articles, 2, 'broad and site searches both count');
  assert.equal(by['ledgerdaily.com'].why, 'The fintech business daily');
  assert.equal(by['bigfinancenews.com'].status, 'confirmed', 'found through coverage, kept by the review');
  assert.equal(by['bigfinancenews.com'].importance, 4);
  assert.equal(by['ghostmag.com'].status, 'proposed', 'no coverage found: not shown to users');
  assert.ok(!by['vendorblog.com'], 'the review dropped the vendor blog');
  assert.ok(!by['tradingview.com'] && !by['prnewswire.com'], 'stock sites and wires never count');
  assert.ok(!by['anywire.com'], 'Claude-proposed wires are skipped');
  assert.ok(!by['oldtimes.com'], 'coverage older than a year does not count');
  assert.deepEqual(reviews[0].domains.sort(), ['bigfinancenews.com', 'vendorblog.com'], 'only news-only outlets with steady coverage are reviewed');
  assert.ok(searches.some((s) => s.q === 'site:ghostmag.com fintech'), 'proposed outlets without coverage get a targeted search');
  assert.ok(by['bigfinancenews.com'].sample.length <= 3 && by['bigfinancenews.com'].sample[0].title.includes('payments'));
});

test('without Claude, news-only outlets need a clear region signal', async () => {
  const us = await M.mapSector(cat, 'us', { fetchImpl: fakeFetch, pause: 0 });
  assert.equal(us.length, 0, 'an unknown .com found in the US edition is not enough on its own');
  const eu = await M.mapSector(cat, 'eu', { fetchImpl: fakeFetch, pause: 0 });
  assert.deepEqual(eu.map((o) => [o.domain, o.country, o.status]), [['finanzblatt.de', 'Germany', 'confirmed']]);
});

test('EU lists: EU member states only; pan-European outlets proposed by Claude stay', async () => {
  const eu = await M.mapSector(cat, 'eu', { propose, review, fetchImpl: fakeFetch, pause: 0 });
  const domains = eu.map((o) => o.domain);
  assert.ok(!domains.includes('britmoney.co.uk'), 'UK outlets are not EU');
  assert.ok(domains.includes('eurofinance.eu'));
});

test('daily runs keep the administrator’s decisions; users see confirmed outlets only', async () => {
  await M.runMediaMap({ ids: ['finance'], propose, review, fetchImpl: fakeFetch, pause: 0 });
  let m = M.loadMediaMap();
  assert.ok(m.sectors.finance.us.updatedAt && m.sectors.finance.eu.updatedAt);
  assert.equal(m.runs[0].sectors, 1);
  M.decideOutlet('finance', 'us', { domain: 'ledgerdaily.com', decision: 'hidden' });
  M.decideOutlet('finance', 'us', { domain: 'ghostmag.com', decision: 'confirmed' });
  M.decideOutlet('finance', 'us', { domain: 'https://www.paymentsweekly.com/', decision: 'added', name: 'Payments Weekly', type: 'trade' });
  assert.throws(() => M.decideOutlet('finance', 'us', { domain: 'nowhere.com', decision: 'hidden' }), /isn’t on this list/);
  assert.throws(() => M.decideOutlet('finance', 'xx', { domain: 'ledgerdaily.com', decision: 'hidden' }), /Choose/);
  await M.runMediaMap({ ids: ['finance'], propose, review, fetchImpl: fakeFetch, pause: 0 });
  m = M.loadMediaMap();
  const by = Object.fromEntries(m.sectors.finance.us.outlets.map((o) => [o.domain, o]));
  assert.equal(by['ledgerdaily.com'].status, 'hidden');
  assert.equal(by['ghostmag.com'].status, 'confirmed');
  assert.equal(by['paymentsweekly.com'].decision, 'added');

  const user = M.topOutlets('finance', 'us');
  assert.deepEqual(user.outlets.map((o) => o.domain).sort(), ['bigfinancenews.com', 'ghostmag.com', 'paymentsweekly.com']);
  assert.deepEqual(user.outlets.map((o) => o.rank), [1, 2, 3]);
  const admin = M.topOutlets('finance', 'us', { admin: true });
  assert.ok(admin.outlets.some((o) => o.domain === 'ledgerdaily.com' && o.rank === null), 'the administrator still sees hidden outlets');
  assert.equal(admin.outlets.at(-1).status, 'hidden', 'hidden ones come last');
  M.decideOutlet('finance', 'us', { domain: 'ledgerdaily.com', decision: 'reset' });
  assert.equal(M.topOutlets('finance', 'us').outlets.some((o) => o.domain === 'ledgerdaily.com'), true, 'reset restores the evidence-based status');

  const idx = M.topOutletIndex();
  assert.deepEqual(idx.get('bigfinancenews.com').map((x) => [x.sector, x.zone]), [['finance', 'us']]);
  assert.ok(!idx.has('vendorblog.com'));
});

test('research at top outlets adds reporters on the sector, with evidence, and then moves on', async () => {
  const queue = M.researchQueue();
  assert.ok(queue.some((q) => q.domain === 'bigfinancenews.com' && q.zone === 'us'), 'a top outlet with no finance reporters is queued');
  const r = await M.researchTopOutlets({ fetchImpl: fakeFetch, delayMs: 0, minutes: 2 });
  assert.equal(r.running, false);
  assert.ok(r.done >= 1);
  const rosa = loadJournalists().find((j) => j.name === 'Rosa Klein');
  assert.ok(rosa, 'the reporter behind the top outlet’s sector story is added');
  assert.ok(rosa.beats.finance);
  assert.equal(rosa.coverage.finance.url, 'https://bigfinancenews.com/p1');
  assert.equal(rosa.emails[0].address, 'rosa.klein@bigfinancenews.com');
  assert.ok(!M.researchQueue().some((q) => q.domain === 'bigfinancenews.com'), 'researched outlets wait two weeks');

  // An outlet with three reporters on the sector needs no more research.
  const list = loadJournalists();
  for (const n of ['A One', 'B Two', 'C Three']) list.push({ id: `${n}@paymentsweekly.com`, name: n, outlet: 'Payments Weekly', domain: 'paymentsweekly.com', emails: [], social: {}, beats: { finance: 1 }, topics: {}, terms: {}, articles: [], regions: [], campaigns: [] });
  saveJournalists(list);
  assert.ok(!M.researchQueue().some((q) => q.domain === 'paymentsweekly.com'));
  const ov = M.mediaMapOverview();
  const row = ov.rows.find((x) => x.id === 'finance');
  assert.equal(ov.mapped, 1);
  assert.ok(row.us.confirmed >= 3 && row.us.staffed >= 1);
  assert.equal(M.topOutlets('finance', 'us').outlets.find((o) => o.domain === 'paymentsweekly.com').onSector, 3);
});

test('minor titles stay off the user list; Claude’s notes are taken out of outlet names', async () => {
  assert.equal(M.outletStatus({ articles: 5, importance: 2 }), 'proposed', 'a minor title only coverage found is not shown');
  assert.equal(M.outletStatus({ articles: 5, importance: 3 }), 'confirmed');
  assert.equal(M.outletStatus({ articles: 1, claudeRank: 4 }), 'confirmed', 'one story is enough for an outlet Claude named');
  assert.equal(M.outletStatus({ articles: 5 }), 'confirmed', 'offline maps have no importance rating');
  assert.equal(M.outletStatus({ articles: 0, importance: 2, decision: 'confirmed' }), 'confirmed', 'the administrator decides');
  const rate = { 'bigfinancenews.com': 2, 'vendorblog.com': 1 };
  const minor = async ({ candidates }) => candidates.map((c) => ({ domain: c.domain, keep: c.domain in rate, name: c.name, type: 'business', country: 'United States', importance: rate[c.domain] || 3, why: 'Covers payments' }));
  const noted = async (a) => (await propose(a)).map((o) => (o.domain.includes('ledgerdaily') ? { ...o, name: 'Fintech’s peer: Ledger Daily' } : o));
  const out = await M.mapSector(cat, 'us', { propose: noted, review: minor, fetchImpl: fakeFetch, pause: 0 });
  const by = Object.fromEntries(out.map((o) => [o.domain, o]));
  assert.equal(by['bigfinancenews.com'].status, 'proposed', 'importance 2: the administrator can still show it');
  assert.ok(!by['vendorblog.com'], 'importance 1: dropped');
  assert.equal(by['ledgerdaily.com'].name, 'Ledger Daily');
});

test('a mapping run cut short by a restart carries on, at most twice', async () => {
  const { writeJson, globalFile } = await import('../src/store.js');
  const m = M.loadMediaMap();
  const before = m.sectors.finance.updatedAt;
  writeJson(globalFile('directory/mediamap.json'), { ...m, pending: { ids: ['finance'], startedAt: new Date().toISOString(), resumes: 0, research: false } });
  await M.resumeMediaMap({ propose, review, fetchImpl: fakeFetch, pause: 0 });
  const after = M.loadMediaMap();
  assert.ok(after.sectors.finance.updatedAt > before, 'the sector left over was mapped');
  assert.equal(after.pending, undefined, 'nothing left to do');
  writeJson(globalFile('directory/mediamap.json'), { ...after, pending: { ids: ['finance'], startedAt: new Date().toISOString(), resumes: 2 } });
  assert.equal(await M.resumeMediaMap({ propose, review, fetchImpl: fakeFetch, pause: 0 }), null, 'a run that keeps failing is dropped');
  assert.equal(M.loadMediaMap().pending, undefined);
});

test('a failed proposal call is tried again', async () => {
  let calls = 0;
  const flaky = async (a) => { if (++calls === 1) throw new Error('Claude did not finish (max_tokens)'); return propose(a); };
  const out = await M.mapSector(cat, 'us', { propose: flaky, review, fetchImpl: fakeFetch, pause: 0 });
  assert.equal(calls, 2);
  assert.ok(out.some((o) => o.domain === 'ledgerdaily.com' && o.claudeRank === 1));
});

test('top outlet research reads the news sitemap; at a trade title every story counts', async () => {
  const { researchJournalists } = await import('../src/engine/research.js');
  const pageFor = (author) => page(author, author.toLowerCase().replace(/\s+/g, '-'));
  const story = (path, title) => `<url><loc>https://www.tradepost.com${path}</loc><news:news><news:publication_date>${today}T07:00:00Z</news:publication_date><news:title><![CDATA[${title}]]></news:title></news:news></url>`;
  const site = {
    'https://tradepost.com/robots.txt': 'User-agent: *\nAllow: /\nSitemap: https://www.tradepost.com/news-sitemap.xml',
    'https://tradepost.com/': '<html><body>no feed here</body></html>',
    'https://www.tradepost.com/news-sitemap.xml': `<urlset>${story('/a1', 'Payments firms cut fees')}${story('/a2', 'Card networks face new rules')}${story('/a3', 'Weather delays the trade fair')}</urlset>`,
    'https://www.tradepost.com/a1': pageFor('Ana Payne'), 'https://www.tradepost.com/a2': pageFor('Bo Cardwell'), 'https://www.tradepost.com/a3': pageFor('Cy Rain'),
  };
  const fetchImpl = async (url) => { const b = site[String(url)]; return b ? new Response(b, { headers: { 'content-type': String(url).endsWith('.txt') ? 'text/plain' : 'text/html' } }) : new Response('', { status: 404 }); };
  const run = (anyTopic) => researchJournalists({ brief: {}, cls: {}, discovery: { articles: [], query: { terms: ['payments'] } }, targets: [{ domain: 'tradepost.com', outlet: 'Trade Post', anyTopic }], plan: { research: { journalistsPerCampaign: 30, pagesPerCampaign: 60, outletsPerCampaign: 4, contactPages: 2 } }, fetchImpl, delayMs: 0, options: { sitemaps: true, maxArticles: 8 } });
  assert.deepEqual((await run(false)).journalists.map((j) => j.name), ['Ana Payne'], 'a general title: only stories on the sector');
  assert.deepEqual((await run(true)).journalists.map((j) => j.name).sort(), ['Ana Payne', 'Bo Cardwell', 'Cy Rain'], 'a trade title: every recent story');
});

test('an outlet that gives no reporters in two sectors is left alone for a month', async () => {
  const { writeJson, globalFile } = await import('../src/store.js');
  const m = M.loadMediaMap();
  const walled = { domain: 'walledpaper.com', name: 'Walled Paper', type: 'national', claudeRank: 1, articles: 5, sample: [], score: 90 };
  for (const zone of ['us', 'eu']) m.sectors.finance[zone].outlets.unshift({ ...walled });
  writeJson(globalFile('directory/mediamap.json'), { ...m, tried: {} });
  assert.equal(M.researchQueue().filter((q) => q.domain === 'walledpaper.com').length, 2, 'queued for the US and the EU list');
  await M.researchTopOutlets({ fetchImpl: fakeFetch, delayMs: 0, minutes: 2 });
  const after = M.loadMediaMap();
  assert.equal(after.unreadable['walledpaper.com'].misses, 2);
  writeJson(globalFile('directory/mediamap.json'), { ...after, tried: {} });
  assert.ok(!M.researchQueue().some((q) => q.domain === 'walledpaper.com'), 'skipped even once the two-week wait is over');
  assert.ok(M.researchQueue().some((q) => q.domain === 'bigfinancenews.com'), 'outlets that gave reporters stay in turn');
});
