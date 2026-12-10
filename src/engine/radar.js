// Opportunities: a daily story radar. Relay scans the last two days of news in the topics a user's spokespeople
// can speak to, picks the stories worth commenting on (Claude), drafts the comment for the user to approve, and
// finds the reporter who wrote each story plus others in the database who cover it. "Pitch this" turns one into an
// expert-commentary campaign: pitches only, tailored per reporter, sent now.
import crypto from 'node:crypto';
import { googleNewsSearch, gdeltSearch, domainOf } from './discovery.js';
import { PoliteFetcher, articleAuthors, registrable, matchesTopic } from './research.js';
import { loadJournalists, loadOutlets, usableEmail, journalistId } from './directory.js';
import { findOutlet } from './targeting.js';
import { loadSuppression } from './contacts.js';
import { readJson, writeJson, userFile, listCampaigns, loadCampaign } from '../store.js';
import { llmAvailable, pickOpportunities } from '../generate/claude.js';

const FILE = () => userFile('radar.json');
const DAY = 86400000;
const KEEP_DAYS = 14;
const blank = () => ({ profile: null, opportunities: [], lastScanAt: '', lastScan: null });
export const loadRadar = () => ({ ...blank(), ...readJson(FILE(), {}) });
const saveRadar = (r) => writeJson(FILE(), r);
const clean = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const list = (v, n = 12) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => clean(x, 80)).filter(Boolean).slice(0, n);

// ---------------------------------------------------------------- the profile: what we can comment on

export function saveProfile(input) {
  const r = loadRadar();
  const p = {
    org: clean(input.org, 120), website: clean(input.website, 200), about: clean(input.about, 600),
    sectors: list(input.sectors, 6), topics: list(input.topics, 10), avoid: clean(input.avoid, 300),
    region: ['us', 'uk', 'eu', 'ca', 'au', 'de', 'fr', 'fi', 'se', 'in', 'sg', 'jp'].includes(input.region) ? input.region : 'us',
    spokespeople: (Array.isArray(input.spokespeople) ? input.spokespeople : []).map((s) => ({ name: clean(s.name, 80), title: clean(s.title, 80), expertise: clean(s.expertise, 300) })).filter((s) => s.name).slice(0, 4),
    contactEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(input.contactEmail || '').trim()) ? String(input.contactEmail).trim().toLowerCase() : '',
    daily: input.daily !== false,
    updatedAt: new Date().toISOString(),
  };
  if (!p.org) throw Object.assign(new Error('Add your organisation’s name.'), { status: 400 });
  if (!p.topics.length) throw Object.assign(new Error('Add at least one topic to watch.'), { status: 400 });
  if (!p.spokespeople.length) throw Object.assign(new Error('Add a spokesperson.'), { status: 400 });
  r.profile = p;
  saveRadar(r);
  return p;
}

// A starting point from the user's own campaigns: organisation, spokesperson, sector and topics.
export function suggestProfile() {
  const recent = listCampaigns().slice(0, 5).map((s) => loadCampaign(s.id)).filter(Boolean);
  const c = recent.find((x) => x.analysis?.topic?.id !== 'commentary') || recent[0];
  if (!c) return null;
  const b = c.brief;
  const topics = [...new Set(recent.flatMap((x) => [x.analysis?.sector, ...(x.discovery?.query?.terms || []).slice(0, 3)]).filter((t) => t && !/^\[TK/.test(t)))].slice(0, 8);
  return {
    org: /^\[TK/.test(b.org) ? '' : b.org, website: b.website || '', about: b.about || '', region: b.region || 'us',
    sectors: [c.analysis?.sector].filter(Boolean), topics,
    spokespeople: b.spokesperson?.name && !/^\[TK/.test(b.spokesperson.name) ? [{ name: b.spokesperson.name, title: /^\[TK/.test(b.spokesperson.title || '') ? '' : b.spokesperson.title || '', expertise: '' }] : [],
    avoid: '', daily: true,
  };
}

// ---------------------------------------------------------------- the scan

const REGION_GL = { us: 'US', uk: 'GB', ca: 'CA', au: 'AU', de: 'DE', fr: 'FR', fi: 'FI', se: 'SE', in: 'IN', sg: 'SG', jp: 'JP', eu: 'IE' };
const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const hoursAgo = (d) => (d ? (Date.now() - new Date(d).getTime()) / 3600000 : Infinity);

async function recentNews(profile, { fetchImpl } = {}) {
  const gl = REGION_GL[profile.region] || 'US';
  const queries = [...new Set([...profile.topics, ...profile.sectors])].slice(0, 8);
  const results = await Promise.allSettled([
    ...queries.map((q) => googleNewsSearch(`"${q}" when:2d`, { region: gl, lang: 'en', fetchImpl })),
    gdeltSearch(`(${queries.slice(0, 6).map((q) => `"${q}"`).join(' OR ')})`, { timespan: '2d', max: 75, fetchImpl, timeoutMs: 15000 }),
  ]);
  const orgWords = norm(profile.org);
  // GDELT gives a domain, not a name: use the outlet's own name when Relay knows it.
  const known = new Map(loadOutlets().map((o) => [registrable(o.domain), o.siteName || o.name]));
  const nameOf = (a) => { const d = registrable((a.domain || domainOf(a.url) || '').replace(/^www\./, '')); return a.outlet && a.outlet !== a.domain ? a.outlet : findOutlet(d)?.name || known.get(d) || a.outlet || d; };
  const seen = new Set();
  const out = [];
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const a of r.value) {
      const k = norm(a.title).slice(0, 80);
      if (!a.title || seen.has(k) || (orgWords && norm(a.title).includes(orgWords))) continue; // own coverage isn't an opportunity
      if (a.date && hoursAgo(a.date) > 60) continue;
      seen.add(k);
      out.push({ title: clean(a.title), url: a.url, outlet: clean(nameOf(a), 80), domain: (a.domain || domainOf(a.url) || '').replace(/^www\./, ''), date: a.date || '', source: a.source });
    }
  }
  return out.sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 90);
}

// Who to offer the comment to: the reporter who wrote the story (when Relay can find them), then reporters in the
// database who recently covered the topic and have a working address.
async function reportersFor(opp, articles, { fetchImpl, fetcher, supp }) {
  const all = loadJournalists();
  const byId = new Map(all.map((j) => [j.id, j]));
  const out = [];
  const add = (j, reason, wrote = false) => {
    if (!j || out.some((x) => x.id === `j:${j.id}`) || j.optedOut) return;
    const e = usableEmail(j, supp);
    out.push({ id: `j:${j.id}`, name: j.name, outlet: j.outlet, hasAddress: Boolean(e), reason, wrote, verified: Boolean(j.zone && Object.keys(j.coverage || {}).length) });
  };
  // 1. The story's own reporter(s): byline on a real article page.
  for (const a of articles.slice(0, 3)) {
    if (!a.url || /news\.google\.com/.test(a.url)) continue;
    const html = await fetcher.get(a.url).catch(() => null);
    if (!html) continue;
    for (const au of articleAuthors(html, a.url, a.outlet)) {
      const j = byId.get(journalistId(au.name, registrable(a.domain))) || all.find((x) => x.name === au.name && registrable(x.domain) === registrable(a.domain));
      if (j) add(j, `Wrote this story for ${a.outlet || j.outlet}`, true);
      else if (!out.some((x) => x.name === au.name)) out.push({ id: '', name: au.name, outlet: a.outlet || a.domain, hasAddress: false, reason: 'Wrote this story; address not in the database yet', wrote: true, verified: false });
    }
  }
  // 2. Others who've covered the topic recently.
  const terms = [...(opp.keywords || []), ...norm(opp.headline).split(' ').filter((w) => w.length > 5)].slice(0, 10);
  const cands = [];
  for (const j of all) {
    if (!usableEmail(j, supp)) continue;
    const arts = [...(j.recent || []), ...(j.articles || [])].filter((a) => a?.title);
    const hit = arts.find((a) => matchesTopic({ title: a.title, description: '' }, terms, ''));
    if (!hit) continue;
    const days = hit.date ? Math.round((Date.now() - new Date(hit.date).getTime()) / DAY) : 999;
    cands.push({ j, hit, days, score: (days <= 30 ? 3 : days <= 120 ? 2 : 1) + (j.zone ? 1 : 0) });
  }
  cands.sort((a, b) => b.score - a.score || a.days - b.days);
  for (const c of cands.slice(0, 6)) add(c.j, `Covered “${clean(c.hit.title, 70)}”${c.days < 999 ? ` ${c.days === 0 ? 'today' : `${c.days} day${c.days === 1 ? '' : 's'} ago`}` : ''}`);
  return out.slice(0, 8);
}

// Without Claude: the freshest on-topic stories, for the user to write their own comment on.
function offlinePicks(profile, articles) {
  return articles.filter((a) => matchesTopic({ title: a.title, description: '' }, profile.topics, '')).slice(0, 5)
    .map((a) => ({ articles: [articles.indexOf(a)], headline: a.title, why: 'On one of the topics you watch.', angle: '', comment: '', spokesperson: profile.spokespeople[0]?.name || '', score: 50, hoursLeft: 24, keywords: profile.topics.slice(0, 4) }));
}

let running = new Set();
export const scanRunning = (uid) => running.has(uid || '-');

export async function scanOpportunities({ uid = null, fetchImpl, delayMs = 400, pick = llmAvailable() ? pickOpportunities : null } = {}) {
  const r = loadRadar();
  if (!r.profile) throw Object.assign(new Error('Set up what you can comment on first.'), { status: 400 });
  const key = uid || '-';
  if (running.has(key)) return { running: true };
  running.add(key);
  try {
    const t0 = Date.now();
    const articles = await recentNews(r.profile, { fetchImpl });
    let picks = [], by = 'rules', usage = null;
    if (articles.length) {
      if (pick) { try { const res = await pick({ profile: r.profile, articles }); picks = res.opportunities; usage = res.usage; by = 'claude'; } catch (e) { picks = offlinePicks(r.profile, articles); by = `rules (${e.message})`; } }
      else picks = offlinePicks(r.profile, articles);
    }
    const supp = loadSuppression();
    const fetcher = new PoliteFetcher({ fetchImpl, delayMs, budget: 30 });
    const fresh = loadRadar();
    const known = new Set(fresh.opportunities.map((o) => o.url).filter(Boolean));
    const added = [];
    for (const p of picks.filter((x) => x.score >= 40).sort((a, b) => b.score - a.score)) {
      const arts = (p.articles || []).map((i) => articles[i]).filter(Boolean);
      const main = arts.find((a) => a.url && !/news\.google\.com/.test(a.url)) || arts[0];
      if (!main || known.has(main.url)) continue;
      const sp = r.profile.spokespeople.find((s) => s.name === p.spokesperson) || r.profile.spokespeople[0];
      const opp = {
        id: `op_${crypto.randomBytes(6).toString('hex')}`, createdAt: new Date().toISOString(), status: 'new',
        headline: clean(p.headline || main.title), title: main.title, url: main.url, outlet: main.outlet, date: main.date,
        related: arts.slice(1, 4).map((a) => ({ title: a.title, url: a.url, outlet: a.outlet })),
        why: clean(p.why, 300), angle: clean(p.angle, 300), comment: clean(p.comment, 800), spokesperson: { name: sp?.name || '', title: sp?.title || '' },
        score: Math.max(0, Math.min(100, Math.round(p.score || 0))), expiresAt: new Date(Date.now() + Math.max(4, Math.min(72, p.hoursLeft || 24)) * 3600000).toISOString(),
        keywords: list(p.keywords, 6), by,
      };
      opp.journalists = await reportersFor(opp, arts, { fetchImpl, fetcher, supp });
      added.push(opp);
      known.add(main.url);
    }
    const now = Date.now();
    fresh.opportunities = [...added, ...fresh.opportunities].filter((o) => now - new Date(o.createdAt).getTime() < KEEP_DAYS * DAY).slice(0, 120);
    fresh.lastScanAt = new Date().toISOString();
    fresh.lastScan = { articles: articles.length, picked: picks.length, added: added.length, by, seconds: Math.round((Date.now() - t0) / 1000), usage };
    saveRadar(fresh);
    return fresh.lastScan;
  } finally { running.delete(key); }
}

export function setStatus(id, status, extra = {}) {
  const r = loadRadar();
  const o = r.opportunities.find((x) => x.id === id);
  if (!o) throw Object.assign(new Error('Opportunity not found.'), { status: 404 });
  if (!['new', 'saved', 'dismissed', 'pitched'].includes(status)) throw Object.assign(new Error('Unknown status.'), { status: 400 });
  Object.assign(o, { status, ...extra, updatedAt: new Date().toISOString() });
  saveRadar(r);
  return o;
}

export function opportunityById(id) { return loadRadar().opportunities.find((x) => x.id === id) || null; }

// The brief for an expert-commentary campaign on this story (the comment as approved by the user).
export function commentaryBrief(o, { comment, spokesperson, profile, contact = null }) {
  const sp = profile.spokespeople.find((s) => s.name === spokesperson) || profile.spokespeople.find((s) => s.name === o.spokesperson.name) || profile.spokespeople[0];
  return {
    news: `${sp.name}${sp.title ? `, ${sp.title} at ${profile.org},` : ` of ${profile.org}`} comments on ${o.headline}`,
    org: profile.org, website: profile.website, about: profile.about, region: profile.region,
    spokesperson: { name: sp.name, title: sp.title }, quote: clean(comment, 800),
    facts: [o.why, o.angle].filter(Boolean), sector: profile.sectors[0] || '',
    opportunity: { title: o.title, url: o.url, outlet: o.outlet, date: o.date },
    // Replies come to the person who pitched it.
    ...((contact?.email || profile.contactEmail) ? (() => { const email = contact?.email || profile.contactEmail; const name = contact?.name || sp.name; return { contact: { name, email }, sender: { name, email } }; })() : {}),
  };
}

// Daily: each account with a profile gets a fresh scan once a day (in the server process).
export const scanDue = (r, now = Date.now()) => Boolean(r.profile?.daily !== false && r.profile && (!r.lastScanAt || now - new Date(r.lastScanAt).getTime() > 20 * 3600000));
