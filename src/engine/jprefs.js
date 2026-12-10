// Journalists' side of Relay: every pitch links to the recipient's own page, where they see what Relay holds about
// them, set preferences that every Relay user must respect, and rate pitches with one click. Their answers keep
// the shared database accurate. Stored globally (not per account): journalists deal with Relay, not one user.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson, globalFile, ensureDir, runAsUser, loadCampaign, saveCampaign, dataDir, listUserIds } from '../store.js';
import { publicBase } from '../distribute/newsroom.js';
import { loadJournalists, saveJournalists, forgetJournalist } from './directory.js';
import { loadHistory, suppress, loadSuppression, isSuppressed } from './contacts.js';
import { stem } from './research.js';
import { B } from '../brand.js';

const PREFS = () => globalFile('journalists/prefs.json');
const LINKS = () => globalFile('journalists/links.json');
const RATINGS = () => globalFile('journalists/ratings.jsonl');
const DAY = 86400000;
const norm = (e) => String(e || '').trim().toLowerCase();
const clean = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const list = (v, n = 20) => [...new Set((Array.isArray(v) ? v : String(v || '').split(',')).map((x) => clean(x, 60).toLowerCase()).filter(Boolean))].slice(0, n);

// ---------------------------------------------------------------- links in pitches

function secret() {
  if (process.env.RELAY_SECRET) return process.env.RELAY_SECRET;
  const f = path.join(dataDir(), 'auth', 'secret.key');
  if (!fs.existsSync(f)) { ensureDir(path.dirname(f)); fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 }); }
  return fs.readFileSync(f, 'utf8').trim();
}
let links = null, linksDir = '';
const loadLinks = () => { if (!links || linksDir !== dataDir()) { links = readJson(LINKS(), {}); linksDir = dataDir(); } return links; };

// A stable, unguessable link for one recipient of one campaign (or a plain claim link).
export function journalistLink({ email, uid = null, campaignId = null }) {
  const e = norm(email);
  if (!e) return '';
  const id = crypto.createHmac('sha256', secret()).update(`${uid || ''}|${campaignId || ''}|${e}`).digest('base64url').replace(/[-_]/g, '').slice(0, 12);
  const l = loadLinks();
  if (!l[id]) { l[id] = { email: e, uid, campaignId, at: new Date().toISOString() }; writeJson(LINKS(), l); }
  return `${publicBase()}/j/${id}`;
}
export const resolveLink = (id) => (/^[A-Za-z0-9]{8,16}$/.test(id) ? loadLinks()[id] || null : null);

// The footer every pitch carries: who sent it, a one-click rating, and the journalist's own page.
export function pitchFooter({ target, sender, uid, campaignId }) {
  const url = journalistLink({ email: target.email, uid, campaignId });
  if (!url) return '';
  return B`—\nSent by ${sender} via Relay. Relevant to you? Yes: ${url}/y · Not my beat: ${url}/n\nYour settings, and what Relay holds about you: ${url}`;
}

// ---------------------------------------------------------------- preferences

const loadPrefs = () => readJson(PREFS(), {});
export const prefsFor = (email) => loadPrefs()[norm(email)] || null;
export const allPrefs = () => loadPrefs();

export function savePrefs(email, input = {}) {
  const e = norm(email);
  const all = loadPrefs();
  const old = all[e] || {};
  const cap = [1, 2, 4, 8].includes(Number(input.cap)) ? Number(input.cap) : old.cap || 1;
  const p = {
    ...old,
    beats: list(input.beats ?? old.beats), notBeats: list(input.notBeats ?? old.notBeats), avoid: list(input.avoid ?? old.avoid),
    cap, embargo: input.embargo === undefined ? old.embargo ?? true : Boolean(input.embargo), exclusives: input.exclusives === undefined ? old.exclusives ?? true : Boolean(input.exclusives),
    bestTime: ['morning', 'afternoon', 'any'].includes(input.bestTime) ? input.bestTime : old.bestTime || 'any',
    notes: clean(input.notes ?? old.notes, 280),
    pausedUntil: /^\d{4}-\d{2}-\d{2}$/.test(input.pausedUntil || '') ? input.pausedUntil : input.pausedUntil === '' ? '' : old.pausedUntil || '',
    outlet: clean(input.outlet ?? old.outlet, 80), leftOutlet: input.leftOutlet === undefined ? Boolean(old.leftOutlet) : Boolean(input.leftOutlet),
    claimedAt: old.claimedAt || new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  all[e] = p;
  writeJson(PREFS(), all);
  // Corrections flow into the shared database at once.
  const js = loadJournalists();
  let touched = false;
  for (const j of js) {
    if (!j.emails?.some((x) => norm(x.address) === e)) continue;
    if (p.beats.length) j.declaredBeats = p.beats;
    if (p.outlet && p.outlet !== j.outlet) { j.outletHistory = [...(j.outletHistory || []), j.outlet]; j.outlet = p.outlet; }
    if (p.leftOutlet) j.leftOutlet = true;
    j.claimed = true;
    touched = true;
  }
  if (touched) saveJournalists(js);
  return p;
}

// ---------------------------------------------------------------- what Relay must respect

// Word roots for matching topics: plurals first ("bikes" → "bike"), then common endings ("folding" → "fold").
const root = (w) => stem(/[^s]s$/.test(w) && w.length > 4 ? w.replace(/(e?s)$/, (m) => (/(ch|sh|x|ss)es$/.test(w) ? '' : m === 'es' ? 'e' : '')) : w);

// Why a journalist can't be pitched for this campaign (or null). Opt-outs are handled by suppression already.
export function blockedBy(p, { email, campaignId, specificBeats = [], terms = [], history = loadHistory(), now = Date.now() } = {}) {
  if (!p) return null;
  if (p.leftOutlet) return 'left';
  if (p.pausedUntil && new Date(`${p.pausedUntil}T23:59:59Z`).getTime() > now) return 'paused';
  if (specificBeats.some((b) => p.notBeats?.includes(b) || p.notBeats?.includes(b.replace(/-/g, ' ')))) return 'notBeat';
  if (p.avoid?.length) {
    const words = new Set(terms.join(' ').toLowerCase().split(/[^a-z0-9]+/).map(root).filter((w) => w.length >= 3));
    if (p.avoid.some((a) => { const ws = a.split(/[^a-z0-9]+/).map(root).filter((w) => w.length >= 3); return ws.length && ws.every((w) => words.has(w)); })) return 'avoid';
  }
  const recent = (history[norm(email)] || []).filter((h) => h.campaignId !== campaignId && now - new Date(h.at).getTime() < 30 * DAY && !h.replied);
  if (recent.length >= (p.cap || 1)) return 'cap';
  return null;
}

// ---------------------------------------------------------------- ratings

export function rate(id, value) {
  const l = resolveLink(id);
  if (!l) return null;
  const v = value === 'y' ? 'relevant' : value === 'n' ? 'not_my_beat' : null;
  if (!v) return null;
  ensureDir(path.dirname(RATINGS()));
  fs.appendFileSync(RATINGS(), JSON.stringify({ email: l.email, uid: l.uid, campaignId: l.campaignId, value: v, at: new Date().toISOString() }) + '\n');
  let beats = [];
  if (l.campaignId) {
    runAsUser(l.uid, () => {
      const c = loadCampaign(l.campaignId);
      if (!c) return;
      beats = c.analysis?.specificBeats || [];
      const t = c.targets.find((x) => norm(x.email) === l.email);
      if (!c.events.some((e) => e.type === 'rating' && e.email === l.email)) c.events.push({ type: 'rating', email: l.email, targetId: t?.id || '', outlet: t?.outlet || '', value: v, at: new Date().toISOString() });
      else for (const e of c.events) if (e.type === 'rating' && e.email === l.email) { e.value = v; e.at = new Date().toISOString(); }
      saveCampaign(c);
    });
  }
  // "Not my beat" teaches Relay what not to send them again; it isn't an opt-out.
  if (v === 'not_my_beat' && beats.length) {
    const p = prefsFor(l.email) || {};
    savePrefs(l.email, { notBeats: [...(p.notBeats || []), ...beats] });
  }
  return { value: v, beats };
}

function ratingsFor(email) {
  if (!fs.existsSync(RATINGS())) return [];
  return fs.readFileSync(RATINGS(), 'utf8').trim().split('\n').filter(Boolean).map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter((x) => x && x.email === norm(email));
}

export function ratingStats() {
  if (!fs.existsSync(RATINGS())) return { total: 0, relevant: 0, notMyBeat: 0, last30: 0, claimed: Object.keys(loadPrefs()).length };
  const all = fs.readFileSync(RATINGS(), 'utf8').trim().split('\n').filter(Boolean).map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);
  const last = new Map();
  for (const r of all) last.set(`${r.email}|${r.campaignId}`, r); // a journalist can change their mind
  const rs = [...last.values()];
  return { total: rs.length, relevant: rs.filter((r) => r.value === 'relevant').length, notMyBeat: rs.filter((r) => r.value === 'not_my_beat').length, last30: rs.filter((r) => Date.now() - new Date(r.at).getTime() < 30 * DAY).length, claimed: Object.keys(loadPrefs()).length };
}

// ---------------------------------------------------------------- the journalist's page

const how = (e) => (e.provider === 'apollo' ? 'From a business contact directory (Apollo.io)' : e.provider === 'verified' ? `Worked out from your outlet’s address format (${e.address.replace(/^[^@]+/, '…')}) and confirmed with an email verification service` : e.source ? `Published on ${(() => { try { return new URL(e.source).hostname.replace(/^www\./, ''); } catch { return e.source; } })()}` : B`From a contact list a Relay user uploaded`);

export function journalistView(email) {
  const e = norm(email);
  const j = loadJournalists().find((x) => x.emails?.some((y) => norm(y.address) === e));
  const hist = (loadHistory()[e] || []).filter((h) => Date.now() - new Date(h.at).getTime() < 90 * DAY);
  const ratings = ratingsFor(e);
  return {
    email: e,
    suppressed: isSuppressed(e, loadSuppression()),
    record: j ? {
      name: j.name, outlet: j.outlet, domain: j.domain, profileUrl: j.profileUrl || '',
      beats: j.declaredBeats || Object.keys(j.beats || {}), beatsDeclared: Boolean(j.declaredBeats),
      emails: j.emails.map((x) => ({ address: x.address, how: how(x), checked: (x.verifiedAt || x.foundAt || '').slice(0, 10) })),
      articles: [...(j.recent || []), ...(j.articles || [])].filter((a) => a?.title).slice(0, 6).map((a) => ({ title: a.title, url: a.url, date: a.date })),
      social: j.social || {}, firstSeen: (j.firstSeen || '').slice(0, 10), lastSeen: (j.lastSeen || '').slice(0, 10),
    } : null,
    prefs: prefsFor(e),
    stats: { pitches90d: hist.length, rated: ratings.length, relevant: ratings.filter((r) => r.value === 'relevant').length },
  };
}

export function forgetMe(email) {
  const e = norm(email);
  const j = loadJournalists().find((x) => x.emails?.some((y) => norm(y.address) === e));
  if (j) forgetJournalist(j.id);
  suppress(e, 'journalist_request');
  const all = loadPrefs(); delete all[e]; writeJson(PREFS(), all);
  return true;
}

// Is this address one Relay has (so a claim link may be sent to it)?
export function knownEmail(email) {
  const e = norm(email);
  if (loadJournalists().some((x) => x.emails?.some((y) => norm(y.address) === e)) || loadHistory()[e] || loadPrefs()[e]) return true;
  // Any account's uploaded contact list.
  const roots = [dataDir(), ...listUserIds().map((u) => path.join(dataDir(), 'users', u))];
  return roots.some((r) => readJson(path.join(r, 'contacts.json'), []).some((c) => norm(c.email) === e));
}
