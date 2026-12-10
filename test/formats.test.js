// Address formats per outlet: learned from published addresses and the outlet's own pages, then a likely
// address for each journalist there (simulated sites, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('formats');
const F = await import('../src/engine/formats.js');
const dir = await import('../src/engine/directory.js');

test('formats are recognised across languages and name shapes', () => {
  const k = (n, e) => F.formatKey(F.formatOf(n, e));
  assert.equal(k('Jane Doe', 'jane.doe@x.com'), 'first.last');
  assert.equal(k('Aaron Mehta', 'amehta@breakingmedia.com'), 'flast');
  assert.equal(k('Manuel Ansede Rodríguez', 'mansede@elpais.es'), 'flast/surname1', 'Spanish: first surname');
  assert.equal(k('Anne van der Berg', 'a.vanderberg@x.nl'), 'f.last/joined');
  assert.equal(k('José García', 'jgarcia@x.es'), 'flast', 'accents dropped');
  assert.equal(F.formatOf('Martin Müller', 'm.mueller@zeitung.de').spelling, 'german');
  assert.equal(F.formatOf('Sam Lee', 'news@x.com'), null);
  assert.equal(F.addressFor('Lucía Pérez García', 'flast/surname1', 'elpais.es'), 'lperez@elpais.es');
  assert.equal(F.addressFor('Elena Sevillano', 'flast/surname1', 'elpais.es'), 'esevillano@elpais.es', 'two names fall back to the last');
  assert.equal(F.addressFor('Jürgen Groß', 'f.last', 'zeitung.de'), 'j.gross@zeitung.de');
  assert.equal(F.addressFor('Jürgen Groß', 'f.last', 'zeitung.de', 'german'), 'j.gross@zeitung.de');
  assert.equal(F.addressFor('Jörg Kühn', 'first.last', 'z.de', 'german'), 'joerg.kuehn@z.de');
});

test('names are paired with addresses on a page', () => {
  const html = `<ul><li>Sam Lee — <a href="mailto:slee@citynews.com">Email</a></li><li><a href="mailto:rita.ora@citynews.com">Rita Ora</a></li>
    <li>Tips: tips@citynews.com</li><p>Reach Omar Haddad at ohaddad@citynews.com or on Bluesky.</p></ul>`;
  const pairs = F.pairsOn(html).map((p) => `${p.name}|${p.email}`).sort();
  assert.deepEqual(pairs, ['Omar Haddad|ohaddad@citynews.com', 'Rita Ora|rita.ora@citynews.com', 'Sam Lee|slee@citynews.com']);
});

test('published addresses teach a format, also on a parent company’s domain; Apollo’s don’t count', () => {
  dir.mergeResearch({ journalists: [
    { name: 'Aaron Mehta', outlet: 'Breaking Defense', domain: 'breakingdefense.com', emails: [{ address: 'amehta@breakingmedia.com', source: 'https://breakingdefense.com/author/aaron-mehta' }] },
    { name: 'Valerie Insinna', outlet: 'Breaking Defense', domain: 'breakingdefense.com', emails: [{ address: 'vinsinna@breakingmedia.com', source: 'https://breakingdefense.com/author/valerie-insinna' }] },
    { name: 'Ashley Roque', outlet: 'Breaking Defense', domain: 'breakingdefense.com', emails: [] },
    { name: 'Tom Apollo', outlet: 'Other News', domain: 'othernews.com', emails: [{ address: 'tom.apollo@othernews.com', source: 'https://www.apollo.io/', provider: 'apollo' }] },
  ] }, {});
  const f = F.learnFromKnown();
  const rec = f.outlets['breakingdefense.com'];
  assert.equal(rec.format, 'flast'); assert.equal(rec.confidence, 'confirmed'); assert.equal(rec.emailDomain, 'breakingmedia.com');
  assert.equal(f.outlets['othernews.com'], undefined);
  const ashley = dir.loadJournalists().find((j) => j.name === 'Ashley Roque');
  assert.deepEqual(F.likelyAddress(ashley, f), { address: 'aroque@breakingmedia.com', alternates: [], format: 'flast', confidence: 'confirmed', evidence: 2 });
});

// A German regional paper: the Impressum lists editors with addresses; two of our journalists work there.
const SITE = {
  'https://zeitung-musterstadt.de/robots.txt': 'User-agent: *\nDisallow: /intern/\n',
  'https://zeitung-musterstadt.de/': '<html><body><a href="/impressum">Impressum</a> <a href="/intern/team">Team</a> <a href="/politik">Politik</a></body></html>',
  'https://zeitung-musterstadt.de/impressum': `<html><body><h1>Impressum</h1><p>Chefredakteur: Martin Müller, E-Mail: m.mueller@zeitung-musterstadt.de</p>
    <p>Stellvertreterin: Anna Schmidt (<a href="mailto:a.schmidt@zeitung-musterstadt.de">a.schmidt@zeitung-musterstadt.de</a>)</p>
    <p>Redaktion: redaktion@zeitung-musterstadt.de · Anzeigen: anzeigen@zeitung-musterstadt.de</p></body></html>`,
  'https://zeitung-musterstadt.de/intern/team': '<html><body>Petra Klein p.klein@zeitung-musterstadt.de</body></html>',
};
const fakeFetch = async (url) => { const b = SITE[String(url)]; return b ? new Response(b, { headers: { 'content-type': 'text/html' } }) : new Response('nope', { status: 404 }); };

test('reading an outlet’s own pages finds its format and our journalists’ published addresses', async () => {
  dir.mergeResearch({ journalists: [
    { name: 'Martin Müller', outlet: 'Zeitung', domain: 'zeitung-musterstadt.de', emails: [] },
    { name: 'Petra Klein', outlet: 'Zeitung', domain: 'zeitung-musterstadt.de', emails: [] },
  ] }, {});
  delete process.env.RELAY_OFFLINE;
  try { await F.runFormatDiscovery({ fetchImpl: fakeFetch, delayMs: 0 }); } finally { process.env.RELAY_OFFLINE = '1'; }
  const rec = F.loadFormats().outlets['zeitung-musterstadt.de'];
  assert.equal(rec.format, 'f.last'); assert.equal(rec.confidence, 'confirmed'); assert.equal(rec.spelling, 'german');
  assert.ok(!rec.evidence.some((e) => /redaktion|anzeigen|klein/.test(e.email)), 'no desks, and robots.txt kept us out of /intern/');
  const js = dir.loadJournalists();
  const martin = js.find((j) => j.name === 'Martin Müller');
  assert.equal(martin.emails[0].address, 'm.mueller@zeitung-musterstadt.de', 'his own address is published there');
  assert.equal(martin.emails[0].source, 'https://zeitung-musterstadt.de/impressum');
  assert.equal(F.likelyAddress(js.find((j) => j.name === 'Petra Klein')).address, 'p.klein@zeitung-musterstadt.de');
  const o = F.formatsOverview();
  assert.ok(o.counts.likelyConfirmed >= 2, JSON.stringify(o.counts));
  assert.equal(o.outlets.find((x) => x.site === 'zeitung-musterstadt.de')?.example, 'j.smith@zeitung-musterstadt.de');
});
