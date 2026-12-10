// Top publications per sector, in the US and the EU: the outlets users expect Relay to know for their sector
// (national papers and business titles, trade press, specialist sites, newsletters, broadcasters).
// Two sources check each other:
//   1. Claude proposes the outlets that matter most for the sector and region.
//   2. Live news coverage (Google News, US and EU editions, sector phrases in local languages) shows which outlets
//      actually published on the sector in the last year. Outlets that show up often are added even if unnamed.
// An outlet is confirmed (shown to users) only with recent on-sector articles, and an outlet only the coverage search
// found also needs Claude to rate it an important title for the sector; the evidence is kept.
// Ranked by evidence, Claude's order and Relay's catalogue tier. The administrator can hide, confirm or add outlets.
// A few sectors are refreshed each day, so every sector is renewed about weekly. directory/mediamap.json.
import { globalFile, writeJson } from '../store.js';
import { googleNewsSearch, domainOf } from './discovery.js';
import { registrable, researchJournalists } from './research.js';
import { findOutlet } from './targeting.js';
import { categories, loadState as loadHarvest, zoneOf, EU_COUNTRIES } from './harvest.js';
import { loadJournalists, saveJournalists, usableEmail, mergeResearch, journalistId } from './directory.js';
import { loadSuppression } from './contacts.js';
import { loadMediaMap, topOutletIndex, outletStatus } from './topindex.js';

export { loadMediaMap, topOutletIndex, outletStatus };

const FILE = () => globalFile('directory/mediamap.json');
const saveMediaMap = (m) => writeJson(FILE(), m);
const DAY = 86400000;
const WINDOW = 365;
// Outlets kept per list: the EU spans many markets, so it keeps more.
const KEEP = { us: 35, eu: 50 };
const recent = (d) => d && (Date.now() - new Date(d).getTime()) / DAY <= WINDOW;
export const cleanDomain = (d) => String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '');

// News editions to read per region; EU ones in the local language (phrases translated by daily research).
const EDITIONS = {
  us: [{ gl: 'US', hl: 'en' }],
  eu: [{ gl: 'DE', hl: 'de' }, { gl: 'FR', hl: 'fr' }, { gl: 'ES', hl: 'es' }, { gl: 'IT', hl: 'it' }, { gl: 'NL', hl: 'nl' }, { gl: 'PL', hl: 'pl' },
    { gl: 'SE', hl: 'sv' }, { gl: 'IE', hl: 'en' }, { gl: 'BE', hl: 'fr' }, { gl: 'AT', hl: 'de' }, { gl: 'FI', hl: 'fi' }, { gl: 'DK', hl: 'da' }],
};
const COUNTRY_NAMES = Object.fromEntries(Object.entries(EU_COUNTRIES).filter(([n]) => n !== 'czech republic').map(([n, cc]) => [cc, n.replace(/\b[a-z]/g, (x) => x.toUpperCase())]));
const countryOf = (domain) => COUNTRY_NAMES[domain.split('.').pop()] || '';
const EDITION_BY_CC = Object.fromEntries(EDITIONS.eu.map((e) => [e.gl.toLowerCase(), e]));
const NOT_OUTLETS = /(^|\.)(prnewswire|businesswire|globenewswire|einpresswire|accesswire|newswire|openpr|presseportal|pressebox|yahoo|msn|google|youtube|linkedin|facebook|x|twitter|medium|substack|reddit|wikipedia|apple|flipboard|newsbreak|ground\.news|tradingview|investing|marketscreener|finanznachrichten|aktiencheck|boerse-express|tikr|stocktitan|marketbeat|zacks|seekingalpha|simplywall|europa|gov|gouv|bund|belgium)\./;
const GOVERNMENT = /\.(gov|mil)(\.[a-z]{2})?$|(^|\.)(europa\.eu|gouv\.fr|bund\.de|gov\.pl|overheid\.nl|belgium\.be)$/;

// Region of a candidate. Claude's "pan-European" style countries say nothing about one country, so they count as
// unknown (kept only when Claude proposed the outlet for that region). News-only finds need a clear signal:
// a country domain, Relay's catalogue, or a non-English edition; outlets the catalogue marks global don't count.
const VAGUE_COUNTRY = /^(eu|europe|european union|pan-european|international|global|worldwide)$/i;
function zoneFor(c, editions) {
  const country = VAGUE_COUNTRY.test(String(c.country).trim()) ? '' : c.country;
  const local = editions.find((e) => c.editions.has(e.gl) && e.hl !== 'en') || (c.editions.has('US') ? editions.find((e) => e.gl === 'US') : null);
  const z = zoneOf({ domain: c.domain, country, edition: local }).zone;
  if (!c.claudeRank && findOutlet(c.domain)?.region === 'global') return 'other';
  return z;
}

// One sector, one region: candidates, evidence, ranking.
export async function mapSector(cat, zone, { propose, review, fetchImpl, pause = 600, harvest = loadHarvest(), maxTargeted = 24 } = {}) {
  const wait = () => new Promise((r) => setTimeout(r, pause));
  const cands = new Map(); // domain → candidate
  const add = (domain, fields) => {
    const d = registrable(cleanDomain(domain));
    if (!d || NOT_OUTLETS.test(`.${d}.`) || GOVERNMENT.test(d)) return null;
    const c = cands.get(d) || { domain: d, name: '', type: '', country: '', why: '', claudeRank: 0, articles: 0, sample: [], editions: new Set() };
    Object.entries(fields).forEach(([k, v]) => { if (v && !c[k]) c[k] = v; });
    cands.set(d, c);
    return c;
  };
  const evidence = (item, edition) => {
    if (!item.domain || !recent(item.date)) return;
    const c = add(item.domain, { name: item.outlet });
    if (!c || c.sample.some((s) => s.url === item.url)) return;
    c.articles++;
    c.editions.add(edition.gl);
    if (c.sample.length < 3) c.sample.push({ title: item.title, url: item.url, date: item.date });
  };
  // 1. Claude's view of the sector's important outlets.
  let proposed = [];
  // Tried twice: a list without Claude's proposals misses the titles everyone expects.
  for (let attempt = 0; propose && attempt < 2 && !proposed.length; attempt++) {
    try { proposed = (await propose({ label: cat.label, phrases: cat.phrases, zone })) || []; } catch (e) { console.error('media map proposals', cat.id, zone, e.message); }
  }
  proposed.filter((o) => o.type !== 'wire').forEach((o, i) => { const c = add(o.domain, { name: o.name, type: o.type, country: o.country, why: o.why }); if (c && !c.claudeRank) c.claudeRank = i + 1; });
  // 2. Who actually covered the sector recently: broad searches in each edition.
  const local = harvest.phrases?.[cat.id] || {};
  const editions = zone === 'us' ? EDITIONS.us : EDITIONS.eu;
  for (const ed of editions) {
    const phrases = ed.hl === 'en' ? cat.phrases : (local[ed.hl]?.length ? local[ed.hl] : cat.phrases).slice(0, 2);
    for (const ph of phrases.slice(0, zone === 'us' ? 3 : 2)) {
      const items = await googleNewsSearch(`"${ph}"`, { region: ed.gl, lang: ed.hl, fetchImpl }).catch(() => []);
      for (const it of items) evidence(it, ed);
      await wait();
    }
  }
  // 3. Claude's outlets with too little evidence: a targeted search on the outlet's own site.
  let targeted = 0;
  for (const c of [...cands.values()].filter((x) => x.claudeRank && x.articles < 2).sort((a, b) => a.claudeRank - b.claudeRank)) {
    if (targeted++ >= maxTargeted) break;
    const cc = zone === 'eu' ? (EU_COUNTRIES[String(c.country).toLowerCase()] || c.domain.split('.').pop()) : 'us';
    const ed = zone === 'us' ? EDITIONS.us[0] : EDITION_BY_CC[cc] || { gl: 'IE', hl: 'en' };
    const ph = ed.hl === 'en' ? cat.phrases[0] : (local[ed.hl]?.[0] || cat.phrases[0]);
    const items = await googleNewsSearch(`site:${c.domain} ${ph}`, { region: ed.gl, lang: ed.hl, fetchImpl }).catch(() => []);
    for (const it of items) if (registrable(it.domain || domainOf(it.url)) === c.domain) evidence({ ...it, domain: c.domain }, ed);
    await wait();
  }
  // 4. Outlets found only through coverage: Claude checks they are editorial publications in the region (not
  // vendors, governments, stock sites, outlets elsewhere) and rates their importance. Without Claude, only
  // outlets with a clear country signal and steady coverage stay.
  const newsOnly = [...cands.values()].filter((c) => !c.claudeRank && c.articles >= 2).sort((a, b) => b.articles - a.articles).slice(0, 40);
  const reviewed = new Map();
  for (let attempt = 0; review && newsOnly.length && attempt < 2 && !reviewed.size; attempt++) {
    try {
      const r = await review({ label: cat.label, zone, candidates: newsOnly.map((c) => ({ domain: c.domain, name: c.name, articles: c.articles, titles: c.sample.map((x) => x.title).slice(0, 3) })) });
      for (const o of r || []) reviewed.set(registrable(cleanDomain(o.domain)), o);
    } catch (e) { console.error('media map review', cat.id, zone, e.message); }
  }
  for (const c of newsOnly) {
    const r = reviewed.get(c.domain);
    if (r) Object.assign(c, { reviewed: true, keep: r.keep, importance: r.importance || 0, name: r.name || c.name, type: r.type !== 'other' ? r.type : c.type, country: r.country || c.country, why: r.why || c.why });
  }
  const reviewWorked = reviewed.size > 0;
  // Rank: coverage (log scale, up to 40), Claude's order or importance rating (up to 35), catalogue tier (up to 10).
  const tierBonus = { 1: 10, 2: 6, 3: 3 };
  const ranked = [...cands.values()].filter((c) => {
    if (c.reviewed && (!c.keep || c.importance < 2)) return false; // rejected, or a minor title for this sector
    if (!c.claudeRank && reviewWorked && !c.reviewed) return false; // too little coverage to be reviewed
    if (!c.claudeRank && !c.reviewed && (c.articles < 3 || !strongRegion(c, zone))) return false;
    const z = zoneFor(c, editions);
    return z === zone || (z === 'unknown' && (c.claudeRank || c.reviewed));
  }).map((c) => {
    const seed = findOutlet(c.domain);
    const judged = c.claudeRank ? (1 - (c.claudeRank - 1) / 30) * 35 : c.importance ? c.importance * 7 : 0;
    const score = Math.round(Math.min(40, 12 * Math.log2(1 + c.articles)) + judged + (tierBonus[seed?.tier] || 0));
    const o = { domain: c.domain, name: cleanName(c.name) || seed?.name || c.domain, type: c.type || seed?.type || '', country: c.country || (zone === 'us' ? 'United States' : countryOf(c.domain)), why: c.why,
      claudeRank: c.claudeRank, importance: c.importance || 0, articles: c.articles, sample: c.sample, score };
    return { ...o, status: outletStatus(o), source: [c.claudeRank ? 'claude' : '', c.articles ? 'news' : '', c.reviewed ? 'reviewed' : ''].filter(Boolean) };
  }).sort((a, b) => (b.status === 'confirmed') - (a.status === 'confirmed') || b.score - a.score);
  return ranked.slice(0, KEEP[zone]);
}

// A publication's own name: drops a note Claude sometimes puts before it ("X's peer: MassDevice" → "MassDevice").
const cleanName = (n = '') => String(n).replace(/^[^:]{2,40}:\s+(?=\S)/, (pre) => (/['’]s\b|\bpeer|\bsee\b|\bnow\b|\bformerly\b/i.test(pre) ? '' : pre)).trim();

// Without Claude's review, a news-only outlet needs a clear region signal: a country domain or Relay's catalogue.
function strongRegion(c, zone) {
  const seed = findOutlet(c.domain);
  if (seed?.region) return seed.region === zone;
  return zone === 'eu' ? zoneOf({ domain: c.domain }).zone === 'eu' : false;
}

// Keep what the administrator decided (hidden, confirmed, added by hand) across refreshes.
function mergeDecisions(prev = [], next = []) {
  const byDomain = new Map(prev.map((o) => [o.domain, o]));
  const out = next.map((o) => { const p = byDomain.get(o.domain); return p?.decision ? { ...o, decision: p.decision, status: p.decision === 'hidden' ? 'hidden' : 'confirmed' } : o; });
  for (const p of prev) if (p.decision === 'added' && !out.some((o) => o.domain === p.domain)) out.push(p);
  for (const p of prev) if (p.decision === 'hidden' && !out.some((o) => o.domain === p.domain)) out.push(p);
  return out;
}

const job = { running: false, done: 0, total: 0, current: '', startedAt: '', finishedAt: '' };
export const mediaMapJobStatus = () => ({ ...job });

// Refreshes the sectors whose map is oldest (or the given ones). `propose` is Claude's proposer (optional).
export async function runMediaMap({ ids = null, maxSectors = Number(process.env.RELAY_MEDIAMAP_DAILY || 5), propose, review, fetchImpl, pause, research = true, resumes = 0 } = {}) {
  if (job.running) return mediaMapJobStatus();
  const m = loadMediaMap();
  const cats = categories();
  const todo = (ids ? cats.filter((c) => ids.includes(c.id)) : [...cats].sort((a, b) => String(m.sectors[a.id]?.updatedAt || '').localeCompare(String(m.sectors[b.id]?.updatedAt || '')))).slice(0, ids ? Infinity : maxSectors);
  Object.assign(job, { running: true, done: 0, total: todo.length, current: '', startedAt: new Date().toISOString(), finishedAt: '' });
  // What is left is written down, so a run cut short by a restart carries on (resumeMediaMap).
  m.pending = { ids: todo.map((c) => c.id), startedAt: m.pending?.startedAt || job.startedAt, resumes: resumes || 0, research: research !== false };
  saveMediaMap(m);
  try {
    for (const cat of todo) {
      job.current = cat.label;
      const rec = m.sectors[cat.id] || {};
      for (const zone of ['us', 'eu']) {
        try {
          const next = await mapSector(cat, zone, { propose, review, fetchImpl, pause });
          rec[zone] = { outlets: mergeDecisions(rec[zone]?.outlets, next), updatedAt: new Date().toISOString() };
        } catch (e) { console.error('media map', cat.id, zone, e.message); }
      }
      rec.updatedAt = new Date().toISOString();
      m.sectors[cat.id] = rec;
      if (m.pending) m.pending.ids = m.pending.ids.filter((id) => id !== cat.id);
      saveMediaMap(m);
      job.done++;
    }
    delete m.pending;
  } finally {
    m.runs = [{ startedAt: job.startedAt, finishedAt: new Date().toISOString(), sectors: job.done }, ...(m.runs || [])].slice(0, 20);
    saveMediaMap(m);
    Object.assign(job, { running: false, finishedAt: new Date().toISOString(), current: '' });
  }
  return mediaMapJobStatus();
}

// After a restart: finish a mapping run that was cut short (at most twice, within a day of its start), then the
// research at top outlets that follows it.
export async function resumeMediaMap({ propose, review, fetchImpl, pause } = {}) {
  const m = loadMediaMap();
  const p = m.pending;
  if (!p || job.running) return null;
  if (!p.ids?.length || (p.resumes || 0) >= 2 || Date.now() - new Date(p.startedAt).getTime() > 24 * 3600000) { delete m.pending; saveMediaMap(m); return null; }
  console.log(`Top outlets: resuming the mapping run from ${p.startedAt} (${p.ids.length} sector${p.ids.length === 1 ? '' : 's'} left).`);
  await runMediaMap({ ids: p.ids, propose, review, fetchImpl, pause, research: p.research, resumes: (p.resumes || 0) + 1 });
  if (p.research) await researchTopOutlets({ minutes: 60, fetchImpl });
  return mediaMapJobStatus();
}

// The administrator's decisions: hide or confirm an outlet, or add one by hand.
export function decideOutlet(sectorId, zone, { domain, decision, name = '', type = '' }) {
  const m = loadMediaMap();
  const d = registrable(cleanDomain(domain));
  if (!d || !['hidden', 'confirmed', 'added', 'reset'].includes(decision) || !['us', 'eu'].includes(zone)) throw Object.assign(new Error('Choose a sector, region, outlet and decision.'), { status: 400 });
  const rec = (m.sectors[sectorId] ||= {});
  const z = (rec[zone] ||= { outlets: [], updatedAt: '' });
  let o = z.outlets.find((x) => x.domain === d);
  if (!o) { if (decision !== 'added') throw Object.assign(new Error('That outlet isn’t on this list.'), { status: 404 }); o = { domain: d, name: name || findOutlet(d)?.name || d, type, country: '', why: 'Added by the administrator', claudeRank: 0, articles: 0, sample: [], score: 0, source: ['admin'] }; z.outlets.push(o); }
  if (decision === 'reset') { delete o.decision; o.status = outletStatus(o); }
  else { o.decision = decision; o.status = decision === 'hidden' ? 'hidden' : 'confirmed'; }
  saveMediaMap(m);
  return o;
}

// What a sector's list looks like to a viewer: confirmed outlets (all, for the administrator), with how many
// journalists Relay knows there and how many have an address.
export function topOutlets(sectorId, zone, { admin = false } = {}) {
  const m = loadMediaMap();
  const z = m.sectors[sectorId]?.[zone];
  const people = peopleByOutlet();
  // Confirmed outlets in rank order; the administrator also sees proposed and hidden ones, after them.
  const order = { confirmed: 0, proposed: 1, hidden: 2 };
  let rank = 0;
  const outlets = (z?.outlets || []).filter((o) => admin || o.status === 'confirmed').sort((a, b) => (order[a.status] ?? 1) - (order[b.status] ?? 1)).map((o) => {
    const p = people.get(o.domain) || { journalists: 0, reachable: 0, beats: {} };
    return { ...o, rank: o.status === 'confirmed' ? ++rank : null, journalists: p.journalists, onSector: p.beats[sectorId] || 0, reachable: p.reachable };
  });
  return { sector: sectorId, zone, updatedAt: z?.updatedAt || '', outlets, job: mediaMapJobStatus() };
}

// Journalists Relay knows per outlet: all of them, those on each sector, and how many have an address.
function peopleByOutlet() {
  const supp = loadSuppression();
  const out = new Map();
  for (const j of loadJournalists()) {
    const d = registrable(j.domain || '');
    const p = out.get(d) || { journalists: 0, reachable: 0, beats: {} };
    p.journalists++;
    if (usableEmail(j, supp)) p.reachable++;
    for (const b of Object.keys(j.beats || {})) p.beats[b] = (p.beats[b] || 0) + 1;
    out.set(d, p);
  }
  return out;
}

// Top outlets that still need reporters on the sector: Relay knows fewer than 3 there who cover it.
// Highest-ranked first, taking turns across sectors so every sector gains a little each day.
// An outlet that gave no reporters in two sectors (paywall, bot blocking) is left alone for a month, so the daily
// slots go to outlets Relay can read.
const UNREADABLE_DAYS = 30;
const unreadable = (m, domain, now = Date.now()) => { const u = m.unreadable?.[domain]; return Boolean(u && u.misses >= 2 && (now - new Date(u.at).getTime()) / DAY < UNREADABLE_DAYS); };

export function researchQueue({ max = 40, minPerSector = 3, now = Date.now() } = {}) {
  const m = loadMediaMap();
  const people = peopleByOutlet();
  const cats = categories();
  const lists = [];
  for (const cat of cats) for (const zone of ['us', 'eu']) {
    const tried = m.tried?.[cat.id] || {};
    const outlets = (m.sectors[cat.id]?.[zone]?.outlets || []).filter((o) => o.status === 'confirmed')
      .map((o, i) => ({ cat, zone, domain: o.domain, name: o.name, type: o.type, rank: i + 1, have: people.get(o.domain)?.beats[cat.id] || 0 }))
      .filter((o) => o.rank <= 20 && o.have < minPerSector && !(tried[o.domain] && (now - new Date(tried[o.domain]).getTime()) / DAY < 14) && !unreadable(m, o.domain, now));
    if (outlets.length) lists.push(outlets);
  }
  const queue = [];
  for (let i = 0; queue.length < max && lists.some((l) => l.length > i); i++) for (const l of lists) if (l[i] && queue.length < max) queue.push(l[i]);
  return queue;
}

const RESEARCH = { journalistsPerCampaign: 30, pagesPerCampaign: 120, outletsPerCampaign: 4, contactPages: 2 };
// Up to 8 recent sector stories per outlet, from its feed and its news sitemap. Everything a trade or specialist title
// (or newsletter) runs counts as on the sector.
const OUTLET_READ = { sitemaps: true, maxArticles: 8 };
const ON_SECTOR_TYPES = new Set(['trade', 'specialist', 'newsletter']);
const rjob = { running: false, done: 0, total: 0, current: '', found: 0, startedAt: '', finishedAt: '', log: [] };
export const topResearchStatus = () => ({ ...rjob, log: rjob.log.slice(-60) });

// Reads the top outlets' recent sector coverage and adds the reporters behind it (with the article as evidence).
export async function researchTopOutlets({ max = Number(process.env.RELAY_TOPOUTLETS_DAILY || 150), minutes = 30, fetchImpl, delayMs } = {}) {
  if (rjob.running) return topResearchStatus();
  const deadline = Date.now() + minutes * 60000;
  const queue = researchQueue({ max });
  const harvest = loadHarvest();
  Object.assign(rjob, { running: true, done: 0, total: queue.length, current: '', found: 0, startedAt: new Date().toISOString(), finishedAt: '', log: [] });
  try {
    // Outlets of one sector and region go together (one research pass, up to 4 outlets).
    const groups = new Map();
    for (const q of queue) { const k = `${q.cat.id}:${q.zone}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(q); }
    for (const items of groups.values()) {
      for (let i = 0; i < items.length; i += RESEARCH.outletsPerCampaign) {
        if (Date.now() > deadline) break;
        const slice = items.slice(i, i + RESEARCH.outletsPerCampaign);
        const before = loadMediaMap();
        const batch = slice.filter((o) => !unreadable(before, o.domain)); // found unreadable earlier in this run
        if (!batch.length) { rjob.done += slice.length; continue; }
        const { cat, zone } = batch[0];
        const got = new Map(batch.map((o) => [o.domain, 0]));
        let read = false;
        rjob.current = `${cat.label} (${zone.toUpperCase()})`;
        const terms = [...cat.phrases, ...(zone === 'eu' ? Object.values(harvest.phrases?.[cat.id] || {}).flat() : [])];
        try {
          const research = await researchJournalists({ brief: {}, cls: {}, discovery: { articles: [], query: { terms } }, targets: batch.map((o) => ({ domain: o.domain, outlet: o.name, source: 'mediamap', anyTopic: ON_SECTOR_TYPES.has(o.type) })), plan: { research: RESEARCH }, fetchImpl, delayMs, options: OUTLET_READ });
          mergeResearch(research, { beats: [cat.id], region: zone, terms: cat.phrases });
          const list = loadJournalists();
          for (const f of research.journalists) {
            const j = list.find((x) => x.id === journalistId(f.name, f.domain));
            if (!j) continue;
            j.zone ||= zone;
            const ev = (f.articles || []).filter((a) => recent(a.date)).sort((a, b) => b.date.localeCompare(a.date))[0];
            if (ev) { j.coverage ||= {}; if (!j.coverage[cat.id] || j.coverage[cat.id].date < ev.date) j.coverage[cat.id] = { title: ev.title, url: ev.url, date: ev.date, checkedAt: new Date().toISOString() }; }
          }
          saveJournalists(list);
          for (const f of research.journalists) { const d = registrable(f.domain || ''); if (got.has(d)) got.set(d, got.get(d) + 1); }
          read = true;
          rjob.found += research.journalists.length;
          rjob.log.push(...research.log.map((l) => `${cat.label} (${zone.toUpperCase()}) · ${l}`));
        } catch (e) { console.error('top outlet research', cat.id, e.message); }
        const m = loadMediaMap();
        m.tried ||= {}; // (replaces m.researched: outlets read before news sitemaps are read again)
        m.tried[cat.id] = { ...(m.tried[cat.id] || {}), ...Object.fromEntries(batch.map((o) => [o.domain, new Date().toISOString()])) };
        if (read) {
          m.unreadable ||= {};
          for (const [d, n] of got) {
            const u = m.unreadable[d];
            if (n) delete m.unreadable[d];
            else m.unreadable[d] = { misses: (u && (Date.now() - new Date(u.at).getTime()) / DAY < UNREADABLE_DAYS ? u.misses : 0) + 1, at: new Date().toISOString() };
          }
        }
        saveMediaMap(m);
        rjob.done += slice.length;
      }
    }
  } finally {
    Object.assign(rjob, { running: false, current: '', finishedAt: new Date().toISOString() });
  }
  return topResearchStatus();
}

// The administrator's summary: sectors mapped, confirmed outlets, and how well Relay covers them.
export function mediaMapOverview() {
  const m = loadMediaMap();
  const people = peopleByOutlet();
  const rows = categories().map((cat) => {
    const rec = m.sectors[cat.id] || {};
    const z = (zone) => {
      const outlets = (rec[zone]?.outlets || []).filter((o) => o.status === 'confirmed');
      const top = outlets.slice(0, 20);
      return { confirmed: outlets.length, proposed: (rec[zone]?.outlets || []).filter((o) => o.status === 'proposed').length,
        staffed: top.filter((o) => (people.get(o.domain)?.beats[cat.id] || 0) >= 3).length, withAnyone: top.filter((o) => people.get(o.domain)?.journalists).length, top: top.length };
    };
    return { id: cat.id, label: cat.label, updatedAt: rec.updatedAt || '', us: z('us'), eu: z('eu') };
  });
  return { rows, mapped: rows.filter((r) => r.updatedAt).length, total: rows.length, runs: (m.runs || []).slice(0, 5), job: mediaMapJobStatus(), research: topResearchStatus(), queue: researchQueue({ max: 1000 }).length };
}
