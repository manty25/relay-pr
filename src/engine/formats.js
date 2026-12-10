// Address formats per outlet. Newsrooms use few formats (first.last, flast, f.last, first…), so an outlet's format,
// learned from addresses it publishes, gives every journalist there a likely address. Likely addresses are never
// shown or sent: the next step verifies them with a verification service.
//   Pass 1: learn from addresses the outlets published (not Apollo's: their licence is for internal use only).
//   Pass 2: read each remaining outlet's own pages (staff, masthead, contact, Impressum, author pages, article
//           footers) for name + address pairs; a journalist of ours found with a published address gets it.
//   Then:   likelyAddress(journalist) from their outlet's format.
// Stored in directory/formats.json, one record per outlet site.
import { globalFile, readJson, writeJson } from '../store.js';
import { loadJournalists, saveJournalists, usableEmail } from './directory.js';
import { loadSuppression, isSuppressed } from './contacts.js';
import { PoliteFetcher, emailsIn, links, stripTags, registrable } from './research.js';

const FILE = () => globalFile('directory/formats.json');
export const loadFormats = () => readJson(FILE(), { outlets: {}, runs: [] });
export const saveFormats = (f) => writeJson(FILE(), f);

// ---------------------------------------------------------------- names and formats

const SUFFIX = /^(jr|sr|ii|iii|iv|phd|md)$/i;
const plain = (s) => s.replace(/ß/g, 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z-]/g, '');
const german = (s) => plain(s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss'));

// The ways an outlet might spell a name in an address: accents dropped or (German style) ä→ae; for three or more
// words, the last word, the first surname (Spanish, Portuguese) or the surnames joined ("van der Berg" → vanderberg).
export function nameVariants(name) {
  const words = String(name || '').replace(/[“”"()]/g, ' ').split(/\s+/).map((w) => w.replace(/[.,]+$/, '')).filter((w) => w && !SUFFIX.test(w) && !/^[A-Z]\.?$/.test(w));
  if (words.length < 2) return [];
  const out = [];
  for (const [spelling, f] of [['plain', plain], ['german', german]]) {
    const t = words.map(f).filter(Boolean);
    if (t.length < 2) continue;
    const firsts = [...new Set([t[0].replace(/-/g, ''), t[0].split('-')[0]])];
    const lasts = [['last', t[t.length - 1]]];
    if (t.length >= 3) { lasts.push(['surname1', t[1]]); lasts.push(['joined', t.slice(1).join('')]); }
    for (const first of firsts) for (const [rule, last0] of lasts) {
      const last = last0.replace(/-/g, '');
      if (first.length >= 1 && last.length >= 2) out.push({ first, last, rule, spelling });
    }
  }
  const seen = new Set();
  return out.filter((v) => { const k = `${v.first}|${v.last}|${v.rule}|${v.spelling}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

export const FORMATS = {
  'first.last': (f, l) => `${f}.${l}`, flast: (f, l) => f[0] + l, 'f.last': (f, l) => `${f[0]}.${l}`, first: (f) => f,
  firstlast: (f, l) => f + l, last: (f, l) => l, 'first_last': (f, l) => `${f}_${l}`, 'first-last': (f, l) => `${f}-${l}`,
  lastf: (f, l) => l + f[0], firstl: (f, l) => f + l[0], 'last.first': (f, l) => `${l}.${f}`, 'last.f': (f, l) => `${l}.${f[0]}`,
};
const AMBIGUOUS = new Set(['first', 'last']); // only trusted with two or more people agreeing

// Which format does this person's address follow? (null when it follows none: a nickname, a number, a desk.)
export function formatOf(name, email) {
  const local = String(email || '').toLowerCase().split('@')[0].replace(/\+.*$/, '');
  if (!local) return null;
  // Prefer the specific formats, then plain spelling, then the usual surname rule.
  for (const v of nameVariants(name).sort((a, b) => (a.spelling === 'plain' ? 0 : 1) - (b.spelling === 'plain' ? 0 : 1) || (a.rule === 'last' ? 0 : 1) - (b.rule === 'last' ? 0 : 1))) {
    for (const [k, fn] of Object.entries(FORMATS)) if (fn(v.first, v.last) === local) return { format: k, rule: v.rule, spelling: v.spelling };
  }
  return null;
}
// The format itself ("flast", "flast/surname1"); spelling (ä as a or ae) is tracked separately, per outlet.
export const formatKey = (m) => (m ? `${m.format}${m.rule !== 'last' ? `/${m.rule}` : ''}` : '');

// Address for a name under a format key ("first.last", "flast/surname1"…) and spelling ('plain' or 'german').
export function addressFor(name, key, domain, spelling = 'plain') {
  const [format, ...mods] = String(key).split('/');
  const rule = mods.find((m) => ['surname1', 'joined'].includes(m)) || 'last';
  const v = nameVariants(name).find((x) => x.rule === rule && x.spelling === spelling) || nameVariants(name).find((x) => x.rule === 'last' && x.spelling === 'plain');
  if (!v || !FORMATS[format] || !domain) return '';
  return `${FORMATS[format](v.first, v.last)}@${domain}`;
}

const FREE_MAIL = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|web|t-online|orange|free|wanadoo|libero|virgilio|seznam|wp|o2|interia|mail|yandex|zoho|fastmail|hey)\.[a-z.]+$/i;
const ROLE = /^(news|newsroom|newsdesk|tips?|editor|editors|editorial|desk|press|letters|redaction|redaktion|redazione|redaccion|toimitus|info|contact|hello|team|office|admin|advert|ads|sales|marketing|subscri|support|help|billing|jobs|careers|hr|privacy|legal|gdpr|dpo|webmaster|abo|leserbriefe|service)([._-].*)?@/i;

// ---------------------------------------------------------------- learning

// Summarise an outlet's evidence into its format: confirmed (two or more people agree, and most do), single, or mixed.
function summarise(rec) {
  const people = new Map(); // email → key, one vote per address
  for (const e of rec.evidence) if (e.format) people.set(e.email, e.format);
  const votes = {};
  for (const k of people.values()) votes[k] = (votes[k] || 0) + 1;
  const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1]);
  const domains = {};
  for (const e of rec.evidence) { const d = e.email.split('@')[1]; domains[d] = (domains[d] || 0) + 1; }
  rec.emailDomain = Object.entries(domains).sort((a, b) => b[1] - a[1])[0]?.[0] || rec.emailDomain || '';
  rec.votes = votes;
  const [best, n] = ranked[0] || [];
  const total = people.size;
  rec.format = best || '';
  const sp = rec.evidence.filter((e) => e.spelling).map((e) => e.spelling);
  rec.spelling = sp.length ? (sp.filter((x) => x === 'german').length > sp.length / 2 ? 'german' : 'plain') : '';
  rec.confidence = !best ? 'none' : n >= 2 && n / total >= 0.6 ? 'confirmed' : n === 1 && total === 1 && !AMBIGUOUS.has(best.split('/')[0]) ? 'single' : 'mixed';
  return rec;
}

function addEvidence(rec, { name, email, source, known = false }) {
  email = email.toLowerCase();
  if (rec.evidence.some((e) => e.email === email)) return false;
  const m = formatOf(name, email);
  // Only names with ä, ö, ü or ß show how the outlet spells them.
  rec.evidence.push({ name, email, source, known, format: formatKey(m), ...(m && /[äöüß]/i.test(name) ? { spelling: m.spelling } : {}) });
  if (rec.evidence.length > 40) rec.evidence = rec.evidence.slice(-40);
  return true;
}

const siteOf = (j) => registrable(j.domain || '');

// Pass 1: formats from the addresses outlets published for our journalists.
export function learnFromKnown(f = loadFormats()) {
  for (const j of loadJournalists()) {
    for (const e of j.emails || []) {
      if (e.provider === 'apollo' || FREE_MAIL.test(e.address) || ROLE.test(e.address)) continue;
      const site = siteOf(j);
      if (!site) continue;
      const rec = (f.outlets[site] ||= { site, outlet: j.outlet, evidence: [] });
      addEvidence(rec, { name: j.name, email: e.address, source: e.source || 'directory', known: true });
    }
  }
  for (const rec of Object.values(f.outlets)) summarise(rec);
  return f;
}

// A verification service confirmed this journalist's address: it counts as evidence for the outlet's format.
export function recordVerified(f, site, j, address) {
  const rec = (f.outlets[site] ||= { site, outlet: j.outlet, evidence: [] });
  addEvidence(rec, { name: j.name, email: address, source: 'verified', known: true });
  return summarise(rec);
}

// ---------------------------------------------------------------- pass 2: the outlet's own pages

const PAGE_WORDS = /contact|about|team|staff|masthead|people|journalist|editorial|newsroom|our-?writers|authors?|redac|rédac|equipe|équipe|redaktion|impressum|kontakt|chi-siamo|redazione|contatti|quienes|quiénes|contacto|nosotros|over-ons|redactie|toimitus|yhteys|om-oss|redaktionen|o-nas|redakcja|mitarbeiter|wer-wir-sind|ueber-uns|über-uns/i;
const AUTHOR_PATH = /\/(author|authors|autor|autores|auteur|auteurs|people|staff|profile|journalist|journalists|redakteur|firma|by)\//i;

// Name + address pairs on a page: the link text of a mailto, or a person's name just before or after the address.
export function pairsOn(html, { names = [] } = {}) {
  const out = [];
  const lower = String(html).toLowerCase();
  const known = names.map((n) => ({ n, v: nameVariants(n) }));
  for (const email of emailsIn(html)) {
    if (ROLE.test(email)) continue;
    // One of our journalists, by the address itself?
    const mine = known.find(({ n }) => formatOf(n, email));
    if (mine) { out.push({ name: mine.n, email, known: true }); continue; }
    let name = '';
    for (const l of links(html, 'http://x/')) {
      if (/^mailto:/i.test(l.href) && decodeURIComponent(l.href.slice(7).split('?')[0]).toLowerCase() === email && formatOf(l.text, email)) { name = l.text.trim(); break; }
    }
    if (!name) {
      // The text around the address, wherever it sits (link text such as "Email" hides it from the page text).
      const at = lower.indexOf(email);
      const near = at >= 0 ? stripTags(html.slice(Math.max(0, at - 700), at + email.length + 400)) : '';
      outer: for (const run of near.match(/\p{Lu}[\p{L}'’-]+(?:\s+(?:(?:de|da|del|van|von|der|den|la|le|di|du|dos|das)\s+)?\p{Lu}[\p{L}'’-]+)+/gu) || []) {
        const w = run.split(/\s+/);
        for (let i = 0; i < w.length; i++) for (let k = Math.min(w.length, i + 4); k >= i + 2; k--) {
          const cand = w.slice(i, k).join(' ');
          if (formatOf(cand, email)) { name = cand; break outer; }
        }
      }
    }
    if (name) out.push({ name: name.replace(/\s+/g, ' ').trim(), email, known: false });
  }
  return out;
}

async function sitemapPages(site, fetcher) {
  const urls = [];
  for (const sm of [`https://${site}/sitemap.xml`, `https://www.${site}/sitemap.xml`]) {
    const xml = await fetcher.get(sm);
    if (!xml) continue;
    for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) urls.push(m[1]);
    break;
  }
  return urls.filter((u) => PAGE_WORDS.test(new URL(u, `https://${site}/`).pathname) && !/\.xml(\.gz)?$/i.test(u)).slice(0, 6);
}

// Reads up to ~14 pages of one outlet for name + address pairs. `people` are our journalists there.
export async function discoverOutlet(site, people, { fetcher, sameSiteOnly = false } = {}) {
  const pages = new Set();
  const home = (await fetcher.get(`https://${site}/`)) || (await fetcher.get(`https://www.${site}/`));
  if (home) {
    for (const l of links(home, `https://${site}/`)) {
      let u; try { u = new URL(l.href); } catch { continue; }
      if (registrable(u.hostname) !== site) continue;
      if (PAGE_WORDS.test(u.pathname) || PAGE_WORDS.test(l.text)) pages.add(u.toString().split('#')[0]);
    }
  }
  for (const u of await sitemapPages(site, fetcher)) pages.add(u);
  const ranked = [...pages].sort((a, b) => score(b) - score(a)).slice(0, 7);
  for (const p of people.slice(0, 3)) { if (p.profileUrl) ranked.push(p.profileUrl); const a = p.articles?.[0]?.url; if (a) ranked.push(a); }
  const found = [];
  let read = 0;
  for (const url of [...new Set(ranked)]) {
    const html = await fetcher.get(url);
    if (!html) continue;
    read++;
    for (const pr of pairsOn(html, { names: people.map((p) => p.name) })) {
      const d = pr.email.split('@')[1];
      if (FREE_MAIL.test(pr.email) && !pr.known) continue;
      if (sameSiteOnly && registrable(d) !== site && !pr.known) continue;
      found.push({ ...pr, source: url });
    }
  }
  return { found, pagesRead: read, homeOk: Boolean(home) };
}
const score = (u) => (/impressum|masthead|staff|team|redac|équipe|equipe|redaktion|people|journalist/i.test(u) ? 3 : /contact|kontakt|contacto|contatti/i.test(u) ? 2 : 1);

// ---------------------------------------------------------------- the job

const job = { running: false, total: 0, done: 0, outletsWithFormat: 0, published: 0, startedAt: '', finishedAt: '', current: '' };
export const formatJobStatus = () => ({ ...job });

// Outlets worth reading: journalists without a usable address, and no confirmed format yet (or none in 30 days).
function queue(f, supp) {
  const missing = new Map();
  for (const j of loadJournalists()) {
    if (usableEmail(j, supp) || !j.domain) continue;
    const s = siteOf(j);
    if (!s || /\.(example|test)$/.test(s)) continue;
    if (!missing.has(s)) missing.set(s, []);
    missing.get(s).push(j);
  }
  const fresh = (iso) => iso && Date.now() - new Date(iso).getTime() < 30 * 86400000;
  return [...missing].filter(([s]) => f.outlets[s]?.confidence !== 'confirmed' && !fresh(f.outlets[s]?.crawledAt)).sort((a, b) => b[1].length - a[1].length);
}

export async function runFormatDiscovery({ fetchImpl, delayMs, minutes = 50, maxOutlets = Infinity, concurrency = 4 } = {}) {
  if (job.running) return formatJobStatus();
  const supp = loadSuppression();
  const f = learnFromKnown();
  const todo = queue(f, supp).slice(0, maxOutlets);
  Object.assign(job, { running: true, total: todo.length, done: 0, outletsWithFormat: 0, published: 0, startedAt: new Date().toISOString(), finishedAt: '', current: '' });
  const stopAt = Date.now() + minutes * 60000;
  const work = [...todo];
  const worker = async () => {
    while (work.length && Date.now() < stopAt) {
      const [site, people] = work.shift();
      job.current = site;
      try {
        const fetcher = new PoliteFetcher({ fetchImpl, delayMs, budget: 14 });
        const { found, pagesRead } = await discoverOutlet(site, people, { fetcher });
        const rec = (f.outlets[site] ||= { site, outlet: people[0].outlet, evidence: [] });
        const before = rec.confidence;
        for (const pr of found) if (!FREE_MAIL.test(pr.email)) addEvidence(rec, pr);
        Object.assign(rec, { crawledAt: new Date().toISOString(), pagesRead });
        summarise(rec);
        if (rec.confidence !== 'none' && before !== rec.confidence) job.outletsWithFormat++;
        // A journalist of ours whose own address the outlet publishes: that's a published address, not a guess.
        const js = loadJournalists();
        let changed = false;
        for (const pr of found.filter((x) => x.known)) {
          const j = js.find((x) => siteOf(x) === site && x.name === pr.name);
          if (!j || isSuppressed(pr.email, supp) || (j.emails || []).some((e) => e.address.toLowerCase() === pr.email)) continue;
          const now = new Date().toISOString();
          (j.emails ||= []).push({ address: pr.email, source: pr.source, provider: 'published', foundAt: now, verifiedAt: now });
          job.published++; changed = true;
        }
        if (changed) saveJournalists(js);
      } catch (e) { console.error('formats', site, e.message); }
      job.done++;
      if (job.done % 10 === 0) saveFormats(f);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, todo.length || 1) }, worker));
  } finally {
    f.runs = [{ startedAt: job.startedAt, finishedAt: new Date().toISOString(), outlets: job.done, of: job.total, newFormats: job.outletsWithFormat, published: job.published }, ...(f.runs || [])].slice(0, 20);
    saveFormats(f);
    Object.assign(job, { running: false, finishedAt: new Date().toISOString(), current: '' });
  }
  return formatJobStatus();
}

// ---------------------------------------------------------------- likely addresses and the summary

// A journalist's likely address from their outlet's format (never shown or sent until verified).
export function likelyAddress(j, f = loadFormats()) {
  const rec = f.outlets[siteOf(j)];
  if (!rec || !['confirmed', 'single'].includes(rec.confidence) || !rec.emailDomain) return null;
  // ä, ö, ü, ß: the outlet's own spelling when its examples show it; otherwise both, for the verifier to decide.
  const umlaut = /[äöüß]/i.test(j.name);
  const german = rec.spelling === 'german' || (!rec.spelling && /\.(de|at|ch)$/.test(rec.emailDomain));
  const address = addressFor(j.name, rec.format, rec.emailDomain, german ? 'german' : 'plain');
  if (!address) return null;
  const alt = umlaut && !rec.spelling ? addressFor(j.name, rec.format, rec.emailDomain, german ? 'plain' : 'german') : '';
  return { address, alternates: alt && alt !== address ? [alt] : [], format: rec.format, confidence: rec.confidence, evidence: new Set(rec.evidence.filter((e) => e.format).map((e) => e.email)).size };
}

export function formatsOverview({ top = 40 } = {}) {
  const f = learnFromKnown(loadFormats()); // pass 1 is quick: always current, even before a crawl
  const supp = loadSuppression();
  const js = loadJournalists();
  const counts = { journalists: js.length, withAddress: 0, verifiedByCheck: 0, likelyAcceptAll: 0, likelyConfirmed: 0, likelySingle: 0, noFormat: 0 };
  const perOutlet = new Map();
  for (const j of js) {
    const u = usableEmail(j, supp);
    if (u) { counts.withAddress++; if (u.provider === 'verified') counts.verifiedByCheck++; continue; }
    const l = likelyAddress(j, f);
    if (j.likely) counts.likelyAcceptAll++; else if (l?.confidence === 'confirmed') counts.likelyConfirmed++; else if (l) counts.likelySingle++; else counts.noFormat++;
    const s = siteOf(j);
    const o = perOutlet.get(s) || { site: s, outlet: j.outlet, missing: 0 };
    o.missing++; perOutlet.set(s, o);
  }
  const recs = Object.values(f.outlets);
  const outlets = [...perOutlet.values()].sort((a, b) => b.missing - a.missing).slice(0, top).map((o) => {
    const r = f.outlets[o.site];
    return { ...o, format: r?.format || '', emailDomain: r?.emailDomain || '', confidence: r?.confidence || 'none', evidence: r ? new Set(r.evidence.filter((e) => e.format).map((e) => e.email)).size : 0, crawledAt: r?.crawledAt || '', example: r?.format && r.emailDomain ? addressFor('Jane Smith', r.format, r.emailDomain) : '' };
  });
  return {
    counts, outlets,
    outletTotals: { known: recs.filter((r) => r.confidence === 'confirmed').length, single: recs.filter((r) => r.confidence === 'single').length, mixed: recs.filter((r) => r.confidence === 'mixed').length, crawled: recs.filter((r) => r.crawledAt).length },
    formatMix: recs.filter((r) => r.confidence === 'confirmed').reduce((m, r) => { const k = r.format.split('/')[0]; m[k] = (m[k] || 0) + 1; return m; }, {}),
    job: formatJobStatus(), runs: (f.runs || []).slice(0, 5),
  };
}
