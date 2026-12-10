// One view of every journalist you can pitch: your uploaded contacts and researched reporters together.
// Storage stays separate (contacts.json is yours and is never overwritten by research; the research directory
// is built by Relay), but they are listed, tagged, filtered and selected as one list.
//   person ids:  c:<contact id>   — from your uploaded list
//                j:<journalist id> — from research (published addresses or Apollo.io)
import { loadContacts, saveContacts, loadSuppression, isSuppressed } from './contacts.js';
import { isVerified, loadState as loadHarvest } from './harvest.js';
import { allPrefs } from './jprefs.js';
import { currentUser, userFile, readJson, writeJson, listCampaigns, loadCampaign } from '../store.js';
let mxCache = null, mxAt = 0;
const harvestMx = () => { if (!mxCache || Date.now() - mxAt > 60000) { mxCache = loadHarvest().mx || {}; mxAt = Date.now(); } return mxCache; };
import { loadJournalists, saveJournalists, loadOutlets, usableEmail, isStale, forgetJournalist, directoryVersion } from './directory.js';
import { findOutlet, outletNamer } from './targeting.js';
import { outletFacts } from './profiles.js';
import { parseQuery, matchesQuery } from '../knowledge/search-terms.js';
import { identify } from './inbox.js';
import { registrable } from './research.js';

const cleanTags = (tags) => [...new Set((tags || []).map((t) => String(t).trim()).filter(Boolean).map((t) => t.slice(0, 40)))].slice(0, 20);

function fromContact(c, supp, outletOf = outletNamer()) {
  const { outlet, known } = outletOf(c);
  const who = identify({ name: c.name, email: c.email, outlet, outletKnown: known });
  return {
    id: `c:${c.id}`, kind: 'contact', siteDomain: c.siteDomain || '', checkedAt: c.recentAt || '', name: who.name, outlet, domain: c.domain,
    desk: who.desk, unnamed: who.unnamed, nameGuessed: who.nameGuessed, greetTeam: who.greetTeam, givenName: c.name || '',
    email: c.email, emailSource: '', provider: 'list', verifiedAt: '', stale: false,
    sources: ['list'], beats: c.beats || [], topics: [], tags: c.tags || [],
    latestArticle: c.recentArticles?.[0] || c.recentArticle || null, recentVia: c.recentVia || '', outletLine: outletFacts(c.domain), doNotContact: isSuppressed(c.email, supp), raw: c,
  };
}

function fromJournalist(j, supp) {
  const e = usableEmail(j, supp);
  const anyEmail = j.emails[0];
  return {
    id: `j:${j.id}`, kind: 'journalist', siteDomain: '', checkedAt: j.recentAt || '', name: j.name, outlet: j.outlet, domain: j.domain,
    email: e?.address || '', emailSource: e?.source || '', provider: e?.provider || (e ? 'published' : ''), verifiedAt: e?.verifiedAt || '', stale: e ? isStale(e) : false,
    sources: ['research'], /* how an address was found isn't shown to users */ beats: Object.keys(j.beats || {}), topics: Object.keys(j.topics || {}), tags: j.tags || [],
    latestArticle: j.recent?.[0] || j.articles?.[0] || null, outletLine: outletFacts(j.domain), doNotContact: Boolean(anyEmail && !e) || j.optedOut, raw: j,
    zone: j.zone || '', country: j.country || '', coverage: j.coverage || {},
    verifiedIn: Object.keys(j.coverage || {}).filter((cat) => isVerified(j, cat, j.zone, { supp, mx: harvestMx() })),
  };
}

// Researched journalists' addresses are Relay's: you see one once you've chosen to pitch that journalist for real,
// i.e. approved a live campaign that includes them. Relay's own picks for a campaign you haven't approved don't
// count, nor do test-mode campaigns (they're never sent) or the example. Live approvals are recorded, so editing
// the list afterwards doesn't hide them again. Your own list is always yours.
const REVEALS = () => userFile('revealed.json');
export function recordReveals(c) {
  if (!c || c.example || c.mode !== 'live') return;
  const r = readJson(REVEALS(), {});
  const at = new Date().toISOString();
  for (const t of c.targets || []) if (t.email && !t.demo) r[String(t.email).toLowerCase()] ||= at;
  writeJson(REVEALS(), r);
  revealCache.key = null;
}
let revealCache = { key: null, set: new Set() };
export function revealedEmails() {
  const camps = listCampaigns().filter((s) => !s.example && s.mode === 'live' && (s.approvedAt || s.launchedAt));
  const key = `${currentUser() || ''}|${camps.map((c) => `${c.id}:${c.updatedAt || c.createdAt}`).join(',')}`;
  if (revealCache.key !== key) {
    const set = new Set();
    for (const s of camps) for (const t of loadCampaign(s.id)?.targets || []) if (t.email && !t.demo) set.add(String(t.email).toLowerCase());
    revealCache = { key, set };
  }
  const recorded = Object.keys(readJson(REVEALS(), {}));
  return recorded.length ? new Set([...revealCache.set, ...recorded]) : revealCache.set;
}
// Every address that came from Relay's research (reporters and outlet desks).
let dirCache = { v: -1, set: new Set() };
export function researchedEmails() {
  if (dirCache.v !== directoryVersion() || dirCache.v === -1) {
    const set = new Set();
    for (const j of loadJournalists()) for (const e of j.emails || []) set.add(String(e.address).toLowerCase());
    for (const o of loadOutlets()) for (const e of o.emails || []) set.add(String(e.address).toLowerCase());
    dirCache = { v: directoryVersion(), set };
  }
  return dirCache.set;
}
// Researched addresses on this campaign you haven't chosen yet (for masking the campaign and its outbox files).
function hiderFor() {
  const revealed = revealedEmails(), dir = researchedEmails();
  const own = new Set(loadContacts().map((x) => String(x.email).toLowerCase()));
  return (e) => { const k = String(e || '').toLowerCase(); return Boolean(k) && dir.has(k) && !own.has(k) && !revealed.has(k); };
}
export function hiddenEmailsFor(c) {
  const hide = hiderFor();
  return [...new Set([...(c?.targets || []), ...(c?.removedTargets || [])].map((t) => String(t.email || '').toLowerCase()).filter(hide))];
}
// A campaign as the browser gets it: researched addresses you haven't chosen yet say only that one is on file.
export function campaignForViewer(c) {
  if (!c) return c;
  const hide = hiderFor();
  const mask = (o) => (o && hide(o.email) ? { ...o, email: '', addressHidden: true, emailDomain: String(o.email).split('@')[1] || '', emailSource: '' } : o);
  const out = { ...c, targets: (c.targets || []).map(mask), removedTargets: (c.removedTargets || []).map(mask) };
  if (c.assets) out.assets = { ...c.assets, pitches: (c.assets.pitches || []).map(mask), ...(c.assets.followUps ? { followUps: c.assets.followUps.map(mask) } : {}) };
  if (c.tailoring?.byTarget) out.tailoring = { ...c.tailoring, byTarget: Object.fromEntries(Object.entries(c.tailoring.byTarget).map(([k, v]) => [k, mask(v)])) };
  return out;
}
export const addressVisible = (p, revealed = revealedEmails()) => !p.email || p.kind !== 'journalist' || revealed.has(String(p.email).toLowerCase());
// What the browser gets: the address, or that there is one (and its domain) until you pick them.
export function forViewer(p, revealed = revealedEmails()) {
  if (addressVisible(p, revealed)) return p;
  return { ...p, email: '', emailSource: '', addressHidden: true, emailDomain: String(p.email).split('@')[1] || '' };
}

// With accounts, researched journalists are shared, so your tags on them and the ones you hide are kept in your
// own space (users/<id>/people.json). Without accounts, tags live on the shared record as before.
const OVERLAY = () => userFile('people.json');
export const loadOverlay = () => (currentUser() ? readJson(OVERLAY(), { tags: {}, hidden: [] }) : null);
const saveOverlay = (o) => writeJson(OVERLAY(), o);

// Everyone, deduplicated by email (your list wins and gains the research details).
export function allPeople() {
  const supp = loadSuppression();
  const jp = allPrefs();
  const withPrefs = (p) => { const x = p.email && jp[p.email.toLowerCase()]; if (x) p.prefs = { claimed: true, notes: x.notes || '', beats: x.beats || [], avoid: x.avoid || [], cap: x.cap || 1, embargo: x.embargo !== false, exclusives: x.exclusives !== false, bestTime: x.bestTime || 'any', pausedUntil: x.pausedUntil || '' }; return p; };
  const outletOf = outletNamer();
  const out = loadContacts().map((c) => fromContact(c, supp, outletOf));
  const byEmail = new Map(out.map((p) => [p.email.toLowerCase(), p]));
  const ov = loadOverlay();
  const hidden = new Set(ov?.hidden || []);
  for (const j of loadJournalists()) {
    if (hidden.has(j.id)) continue;
    const p = fromJournalist(j, supp);
    if (ov) p.tags = ov.tags[j.id] || [];
    const same = p.email && byEmail.get(p.email.toLowerCase());
    if (same) {
      same.sources = [...new Set([...same.sources, ...p.sources])];
      same.topics = p.topics; same.beats = [...new Set([...same.beats, ...p.beats])];
      same.latestArticle ||= p.latestArticle; same.tags = [...new Set([...same.tags, ...p.tags])];
      same.alsoId = p.id;
      continue;
    }
    out.push(p);
  }
  // Shared inboxes: how many named, reachable reporters Relay knows at the same outlet.
  if (out.some((p) => p.desk)) {
    const named = new Map();
    for (const p of out) if (p.kind === 'journalist' && p.email && !p.doNotContact) { const k = registrable(p.domain || ''); named.set(k, (named.get(k) || 0) + 1); }
    for (const p of out) if (p.desk) p.colleagues = Math.max(named.get(registrable(p.domain || '')) || 0, p.siteDomain ? named.get(registrable(p.siteDomain)) || 0 : 0);
  }
  return out.map(withPrefs);
}

// Named reporters Relay knows at a shared inbox's outlet (same site), best first: verified, then most recent work.
export function colleaguesOf(p, { limit = 8 } = {}) {
  if (!p?.domain) return [];
  const sites = new Set([registrable(p.domain), p.siteDomain ? registrable(p.siteDomain) : ''].filter(Boolean));
  const when = (x) => String(x.latestArticle?.date || '');
  return allPeople()
    .filter((x) => x.kind === 'journalist' && x.id !== p.id && x.alsoId !== p.id && x.email && !x.doNotContact && sites.has(registrable(x.domain || '')))
    .sort((a, b) => (b.verifiedIn?.length ? 1 : 0) - (a.verifiedIn?.length ? 1 : 0) || when(b).localeCompare(when(a)))
    .slice(0, limit)
    .map((x) => ({ id: x.id, name: x.name, title: x.raw?.title || '', beats: x.beats.slice(0, 3), latestArticle: x.latestArticle, verified: Boolean(x.verifiedIn?.length) }));
}

export function personById(id) {
  return allPeople().find((p) => p.id === id || p.alsoId === id) || null;
}

// Relevance of a person to a campaign: beats, topic history, words in their recent work, and place.
export function fitFor(p, c) {
  if (!c) return 0;
  const beats = c.analysis?.beats || [];
  const specific = c.analysis?.specificBeats || [];
  const terms = c.discovery?.query?.terms || [];
  let s = 0;
  for (const b of p.beats) s += specific.includes(b) ? 3 : beats.includes(b) ? 1 : 0;
  if (p.topics.includes(c.analysis?.topic?.id)) s += 2;
  const text = `${p.latestArticle?.title || ''} ${p.raw?.terms ? Object.keys(p.raw.terms).join(' ') : ''}`.toLowerCase();
  s += terms.filter((t) => text.includes(t)).length * 1.5;
  return Math.round(s * 10) / 10;
}

// Filters + facet counts. Facet counts follow the other active filters (search, source, show and the
// other dropdown), so the dropdowns always reflect what you'd get by choosing an option.
//   cover: a Relay topic id (e.g. product_launch) or a beat from "Covers" (e.g. apac-technology)
export function listPeople({ zone = '', verifiedIn = '', q = '', source = '', tag = '', topic = '', cover = '', show = 'active', researchLimit = Infinity, campaign = null } = {}) {
  cover ||= topic;
  const s = q.trim().toLowerCase();
  const revealed = revealedEmails();
  let base = allPeople();
  if (show === 'dnc') base = base.filter((p) => p.doNotContact);
  else if (show !== 'all') base = base.filter((p) => !p.doNotContact);
  if (source) base = base.filter((p) => p.sources.includes(source));
  if (zone) base = base.filter((p) => p.zone === zone);
  if (verifiedIn) base = base.filter((p) => (p.verifiedIn || []).includes(verifiedIn));
  if (s) {
    // Meaning-based: "France" = "French" = .fr domains; "AI" = "artificial intelligence"; plurals and accents ignored.
    const needs = parseQuery(s);
    base = base.filter((p) => matchesQuery(needs, [p.name, p.desk ? `${p.desk} shared inbox` : '', p.outlet, addressVisible(p, revealed) ? p.email : '', p.domain, p.siteDomain, p.tags.join(' '), p.beats.join(' '), p.topics.join(' '), p.outletLine, p.latestArticle?.title, ...(p.raw?.recent || p.raw?.recentArticles || []).map((a) => a.title)].join(' '), [addressVisible(p, revealed) ? p.email : '', p.domain, p.siteDomain]));
  }
  const covers = (p) => [...new Set([...p.topics, ...p.beats])];
  const hasTag = (p) => !tag || p.tags.includes(tag);
  const hasCover = (p) => !cover || covers(p).includes(cover);
  const count = (list, keysOf, selected) => {
    const m = new Map();
    for (const p of list) for (const k of keysOf(p)) if (k) m.set(k, (m.get(k) || 0) + 1);
    if (selected && !m.has(selected)) m.set(selected, 0);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value, n]) => ({ value, count: n }));
  };
  const facets = {
    tags: count(base.filter(hasCover), (p) => p.tags, tag),
    covers: count(base.filter(hasTag), covers, cover),
  };
  let rows = base.filter((p) => hasTag(p) && hasCover(p));
  if (campaign) rows = rows.map((p) => ({ ...p, fit: fitFor(p, campaign) })).sort((a, b) => b.fit - a.fit || a.name.localeCompare(b.name));
  else rows.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'contact' ? -1 : 1));
  // Plan gating applies to researched people only; your own list is always fully visible.
  let seenResearch = 0, hidden = 0;
  rows = rows.filter((p) => { if (p.kind !== 'journalist') return true; if (seenResearch++ < researchLimit) return true; hidden++; return false; });
  return { total: rows.length + hidden, hidden, facets, rows: rows.map(({ raw, ...p }) => forViewer(p, revealed)) };
}

export function allTags() {
  const counts = {};
  for (const p of allPeople()) for (const t of p.tags) counts[t] = (counts[t] || 0) + 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
}

export function peopleStats() {
  const all = allPeople();
  return {
    total: all.filter((p) => !p.doNotContact).length,
    list: all.filter((p) => p.sources.includes('list') && !p.doNotContact).length,
    research: all.filter((p) => p.sources.includes('research') && !p.doNotContact).length,
    apollo: all.filter((p) => p.sources.includes('apollo') && !p.doNotContact).length,
    withEmail: all.filter((p) => p.email && !p.doNotContact).length,
    stale: all.filter((p) => p.stale).length,
    sharedInboxes: all.filter((p) => p.desk && !p.doNotContact).length,
    sharedWithReporters: all.filter((p) => p.desk && !p.doNotContact && p.colleagues > 0).length,
    doNotContact: all.filter((p) => p.doNotContact).length,
  };
}

// Your own list: correct a contact's name or outlet (e.g. "contact" → the editor who reads that inbox).
export function editContact(id, { name, outlet } = {}) {
  const all = loadContacts();
  const c = all.find((x) => `c:${x.id}` === id);
  if (!c) return null;
  if (name !== undefined) c.name = String(name).trim().replace(/\s+/g, ' ').slice(0, 80);
  if (outlet !== undefined) c.outlet = String(outlet).trim().replace(/\s+/g, ' ').slice(0, 80);
  saveContacts(all);
  return personById(id);
}

// Add/remove tags on many people at once.
export function tagPeople(ids, { add = [], remove = [] }) {
  const a = cleanTags(add), r = new Set(cleanTags(remove));
  const contacts = loadContacts(), journalists = loadJournalists();
  const ov = loadOverlay();
  let n = 0;
  for (const id of ids) {
    const p = personById(id);
    if (!p) continue;
    const next = (tags) => cleanTags([...(tags || []).filter((t) => !r.has(t)), ...a]);
    const edit = (rec) => { rec.tags = next(rec.tags); n++; };
    if (p.kind === 'contact') { const c = contacts.find((x) => `c:${x.id}` === p.id); if (c) edit(c); }
    for (const jid of [p.kind === 'journalist' ? p.id : p.alsoId].filter(Boolean)) {
      const j = journalists.find((x) => `j:${x.id}` === jid);
      if (!j) continue;
      if (ov) { ov.tags[j.id] = next(ov.tags[j.id]); n++; } else edit(j);
    }
  }
  saveContacts(contacts);
  if (ov) saveOverlay(ov); else saveJournalists(journalists);
  return n;
}

// Remove from your list (contact) or forget a researched person (erasure + suppression, RS-5).
export function removePerson(id, opts = {}) {
  if (id.startsWith('c:')) {
    const list = loadContacts();
    const next = list.filter((c) => `c:${c.id}` !== id);
    saveContacts(next);
    return next.length !== list.length;
  }
  if (id.startsWith('j:')) {
    // Shared records: with accounts, only the owner erases one for everyone; others hide it for themselves.
    if (currentUser() && !opts.erase) { const ov = loadOverlay(); if (!ov.hidden.includes(id.slice(2))) ov.hidden.push(id.slice(2)); saveOverlay(ov); return true; }
    return forgetJournalist(id.slice(2));
  }
  return false;
}

// A person as a targeting contact (src/engine/targeting.js shape).
export function asContact(p) {
  if (p.kind === 'contact') return { ...p.raw, source: 'import' };
  const j = p.raw;
  return {
    id: `dir_${j.id}`, name: j.name, email: p.email, emailSource: p.emailSource, emailProvider: p.provider, emailStale: p.stale,
    outlet: j.outlet, domain: j.domain, beats: p.beats, tier: 0, timezone: '',
    recentArticle: p.latestArticle ? { title: p.latestArticle.title, url: p.latestArticle.url, date: p.latestArticle.date } : null,
    source: 'directory', directoryId: j.id,
  };
}

// The person id behind a campaign target (for keeping manual choices across list rebuilds).
export const personKeyOf = (t) => (t.source === 'import' ? `c:${t.id}` : t.source === 'directory' ? `j:${t.directoryId}` : `t:${t.id}`);
