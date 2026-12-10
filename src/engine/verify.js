// Checking likely addresses with a verification service (Bouncer: BOUNCER_API_KEY).
//   - A journalist's likely address (their outlet's format) that comes back deliverable, on a domain that doesn't
//     accept every address, becomes a real, verified address that Relay can send to.
//   - Outlets whose examples disagree: their candidate formats are tried in turn until one is confirmed.
//   - Outlets with no known format: a few common formats are tried for one journalist there; a confirmed one
//     becomes the outlet's format for everyone else.
//   - Accept-all domains can't be checked: those addresses stay "likely" and aren't sent to for now.
// Every check is cached (directory/verification.json), so no address is paid for twice.
import { globalFile, readJson, writeJson } from '../store.js';
import { loadJournalists, saveJournalists, usableEmail } from './directory.js';
import { loadSuppression, isSuppressed } from './contacts.js';
import { loadFormats, saveFormats, learnFromKnown, likelyAddress, addressFor, recordVerified } from './formats.js';
import { registrable } from './research.js';

const API = 'https://api.usebouncer.com/v1.1';
const CACHE = () => globalFile('directory/verification.json');
export const verifierEnabled = () => Boolean(process.env.BOUNCER_API_KEY);
const loadCache = () => readJson(CACHE(), { checks: {}, runs: [] });
const PROBE = ['first.last', 'flast', 'f.last', 'first']; // 92% of the addresses we hold use one of these

// One check. verdict: valid | invalid | accept_all | risky | unknown.
export async function verifyAddress(email, { fetchImpl = globalThis.fetch, timeout = 15 } = {}) {
  const res = await fetchImpl(`${API}/email/verify?email=${encodeURIComponent(email)}&timeout=${timeout}`, { headers: { 'x-api-key': process.env.BOUNCER_API_KEY, accept: 'application/json' } });
  if (res.status === 402) throw Object.assign(new Error('The verification account is out of credits.'), { code: 'credits' });
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error('The verification service refused the key (BOUNCER_API_KEY).'), { code: 'auth' });
  if (res.status === 429) throw Object.assign(new Error('Too many checks at once.'), { code: 'rate' });
  if (!res.ok) throw Object.assign(new Error(`The verification service answered ${res.status}.`), { code: 'http' });
  const d = await res.json().catch(() => ({}));
  const acceptAll = /^(yes|true)$/i.test(String(d.domain?.acceptAll ?? d.acceptAll ?? ''));
  const status = String(d.status || 'unknown').toLowerCase();
  const verdict = status === 'undeliverable' ? 'invalid'
    : status === 'deliverable' && !acceptAll ? 'valid'
      : acceptAll || /accept.?all|catch.?all/i.test(String(d.reason || '')) ? 'accept_all'
        : status === 'risky' ? 'risky' : 'unknown';
  return { verdict, status, reason: String(d.reason || ''), acceptAll, score: d.score ?? null, domainInfo: d.domain && typeof d.domain === 'object' ? { acceptAll: d.domain.acceptAll ?? null, disposable: d.domain.disposable ?? null, free: d.domain.free ?? null } : null };
}

export async function verifierCredits({ fetchImpl = globalThis.fetch } = {}) {
  if (!verifierEnabled()) return null;
  try {
    const res = await fetchImpl(`${API}/credits`, { headers: { 'x-api-key': process.env.BOUNCER_API_KEY, accept: 'application/json' } });
    if (!res.ok) return { error: res.status === 401 || res.status === 403 ? 'The key was refused.' : `Answered ${res.status}.` };
    const d = await res.json().catch(() => ({}));
    return { credits: Number(d.credits ?? d.available ?? d.balance ?? NaN) };
  } catch (e) { return { error: e.message }; }
}

const job = { running: false, checks: 0, valid: 0, acceptAll: 0, invalid: 0, unknown: 0, formatsFound: 0, startedAt: '', finishedAt: '', current: '', stopped: '' };
export const verifyJobStatus = () => ({ ...job });

const siteOf = (j) => registrable(j.domain || '');

// Checks journalists without a usable address, outlets with the most of them first, up to `maxChecks` checks.
export async function runVerification({ fetchImpl, maxChecks = Number(process.env.RELAY_VERIFY_MAX || 1500), concurrency = 4 } = {}) {
  if (job.running || !verifierEnabled()) return verifyJobStatus();
  Object.assign(job, { running: true, checks: 0, valid: 0, acceptAll: 0, invalid: 0, unknown: 0, formatsFound: 0, startedAt: new Date().toISOString(), finishedAt: '', current: '', stopped: '' });
  const cache = loadCache();
  const supp = loadSuppression();
  const f = learnFromKnown(loadFormats());
  const js = loadJournalists();
  const groups = new Map();
  for (const j of js) {
    if (usableEmail(j, supp) || j.optedOut || !j.domain) continue;
    const s = siteOf(j);
    if (!s || /\.(example|test)$/.test(s)) continue;
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(j);
  }
  const queue = [...groups].sort((a, b) => b[1].length - a[1].length);
  let dirty = 0;
  const check = async (address) => {
    const key = address.toLowerCase();
    if (cache.checks[key]) return cache.checks[key];
    if (isSuppressed(key, supp)) return { verdict: 'invalid', reason: 'suppressed' };
    if (job.checks >= maxChecks) throw Object.assign(new Error(`Reached this run’s limit of ${maxChecks} checks.`), { code: 'budget' });
    job.checks++;
    let r;
    for (let attempt = 0; ; attempt++) {
      try { r = await verifyAddress(key, { fetchImpl }); break; }
      catch (e) { if (e.code === 'rate' && attempt < 3) { await new Promise((res) => setTimeout(res, 5000 * (attempt + 1))); continue; } throw e; }
    }
    cache.checks[key] = { ...r, at: new Date().toISOString() };
    if (++dirty % 25 === 0) writeJson(CACHE(), cache);
    return cache.checks[key];
  };
  const ok = (c) => c === 'confirmed' || c === 'single';
  const accept = (j, site, address, how) => {
    const now = new Date().toISOString();
    const before = f.outlets[site]?.confidence;
    (j.emails ||= []).push({ address, source: `${how}:${f.outlets[site]?.format || ''}@${address.split('@')[1]}`, provider: 'verified', foundAt: now, verifiedAt: now });
    delete j.likely;
    job.valid++;
    const rec = recordVerified(f, site, j, address);
    if (!ok(before) && ok(rec.confidence)) job.formatsFound++;
  };
  // One outlet: its journalists, with the format we know, the formats in dispute, or (twice at most) a probe.
  const doOutlet = async (site, people) => {
    job.current = site;
    for (const j of people) {
      const rec = f.outlets[site];
      const domain = rec?.emailDomain || site;
      const spelling = rec?.spelling === 'german' ? 'german' : 'plain';
      let tries = [], how = 'format';
      if (rec?.probe === 'accept_all' && !ok(rec.confidence)) break; // can't tell formats apart there
      if (ok(rec?.confidence)) { const l = likelyAddress(j, f); if (l) tries = [l.address, ...l.alternates]; }
      else if (rec?.confidence === 'mixed') { tries = Object.entries(rec.votes || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => addressFor(j.name, k, domain, spelling)); how = 'resolved'; }
      else { if ((rec?.probes || 0) >= 2) break; tries = PROBE.map((k) => addressFor(j.name, k, domain)); how = 'probe'; }
      tries = [...new Set(tries.filter(Boolean))];
      if (!tries.length) continue;
      if (how === 'probe') { const r = (f.outlets[site] ||= { site, outlet: j.outlet, evidence: [] }); r.probes = (r.probes || 0) + 1; }
      for (const address of tries) {
        const r = await check(address);
        if (r.verdict === 'valid') { accept(j, site, address, how); break; }
        if (r.verdict === 'accept_all') {
          job.acceptAll++;
          // A confirmed format on an accept-all domain gives a "likely" address; a probe there proves nothing.
          if (f.outlets[site]?.confidence === 'confirmed') j.likely = { address, reason: 'accept_all', at: new Date().toISOString() };
          else (f.outlets[site] ||= { site, outlet: j.outlet, evidence: [] }).probe = 'accept_all';
          break;
        }
        if (r.verdict === 'invalid') job.invalid++; else job.unknown++;
      }
    }
  };
  const work = [...queue];
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, work.length || 1) }, async () => {
      while (work.length && !job.stopped) {
        const [site, people] = work.shift();
        try { await doOutlet(site, people); }
        catch (e) { if (['credits', 'auth', 'budget'].includes(e.code)) { job.stopped = e.message; break; } console.error('verify', site, e.message); }
      }
    }));
  } finally {
    saveJournalists(js);
    saveFormats(f);
    cache.runs = [{ startedAt: job.startedAt, finishedAt: new Date().toISOString(), checks: job.checks, valid: job.valid, acceptAll: job.acceptAll, invalid: job.invalid, stopped: job.stopped }, ...(cache.runs || [])].slice(0, 20);
    writeJson(CACHE(), cache);
    Object.assign(job, { running: false, finishedAt: new Date().toISOString(), current: '' });
  }
  return verifyJobStatus();
}

export function verificationSummary() {
  const c = loadCache();
  const v = Object.values(c.checks);
  const by = (k) => v.filter((x) => x.verdict === k).length;
  const recent = Object.entries(c.checks).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 20).map(([address, x]) => ({ address, verdict: x.verdict, status: x.status, reason: x.reason, acceptAll: x.acceptAll, domainInfo: x.domainInfo || null }));
  return { enabled: verifierEnabled(), checked: v.length, valid: by('valid'), acceptAll: by('accept_all'), invalid: by('invalid'), other: v.length - by('valid') - by('accept_all') - by('invalid'), runs: (c.runs || []).slice(0, 5), job: verifyJobStatus(), recent };
}
