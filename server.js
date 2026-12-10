#!/usr/bin/env node
// Relay HTTP server: JSON API + web UI + newsroom hosting + click redirects + live-send scheduler.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import {
  createCampaign, loadCampaign, updateCampaign, approveCampaign, launchCampaign, runJobs, logReply, addCoverage,
  monitorCampaign, complianceChecks, runTestCampaign, computeReport, reportHtml, simulateOutcomes, exportCampaignFiles, SAMPLE_BRIEF,
} from './src/index.js';
import { listCampaigns, deleteCampaign, saveCampaign, APP_ROOT, campaignDir, readAudit, dataDir, runAsUser, listUserIds } from './src/store.js';
import * as auth from './src/auth.js';
import { loadContacts, importContactsCsv, contactsCsv, loadSuppression, suppress } from './src/engine/contacts.js';
import { outboxFiles, emailProvider, sendTestEmail, checkEmailConnection, deliver } from './src/distribute/email.js';
import { socialAdapters } from './src/distribute/social.js';
import { newsroomRoot } from './src/distribute/newsroom.js';
import { resolveLink, recordClick } from './src/distribute/tracking.js';
import { llmAvailable, MODEL, translateCategory, classifyReply, proposeSectorOutlets, reviewSectorOutlets } from './src/generate/claude.js';
import { verifyWebhook, handleInbound, inboundStatus, webhookSecret } from './src/distribute/inbound.js';
import { databaseStatus } from './src/engine/dbstatus.js';
import * as jp from './src/engine/jprefs.js';
import { adminOverview, usersOverview, researchOverview, systemOverview } from './src/engine/admin.js';
import { loadRadar, saveProfile, suggestProfile, scanOpportunities, scanRunning, setStatus, opportunityById, commentaryBrief, scanDue } from './src/engine/radar.js';
import { interviewStep } from './src/engine/interview.js';
import { synthesize, ttsStatus, ttsProvider } from './src/distribute/tts.js';
import { runHarvest, harvestRunning, coverageReport, loadState as harvestState, addCategory, removeCategory, updateCategory, startHarvestScheduler, harvestEnabled, nextRunAt, harvestHour, categories as harvestCategories } from './src/engine/harvest.js';
import { TOPICS } from './src/knowledge/topics.js';
import { runResearch, researchState, researchEnabled, runTailoring, tailoringState, tailorEnabled, updateSelection } from './src/engine/campaign.js';
import { searchDirectory, directoryStats, forgetJournalist, directoryCsv, flushDirectory } from './src/engine/directory.js';
import { currentPlan, PLANS, upgradeUrl } from './src/plans.js';
import { apolloEnabled, apolloCap } from './src/engine/apollo.js';
import { listPeople, allTags, peopleStats, tagPeople, removePerson, personById, personKeyOf, fitFor, colleaguesOf, editContact, forViewer, campaignForViewer, hiddenEmailsFor } from './src/engine/people.js';
import { findReportersAt, startInboxUpgrade, inboxJobStatus } from './src/engine/staff.js';
import { greeting as greetingFor } from './src/engine/inbox.js';
import { brandName, brandText, brandSource, setBrandName, DEFAULT_BRAND, B } from './src/brand.js';
import { BOOT_ID, redirectFor, startCanonicalChecks } from './src/canonical.js';
import { onboardingState, updateOnboarding } from './src/engine/onboarding.js';
import { formatsOverview, runFormatDiscovery, formatJobStatus } from './src/engine/formats.js';
import { runVerification, verificationSummary, verifierCredits, verifierEnabled, verifyJobStatus } from './src/engine/verify.js';
import { runMediaMap, resumeMediaMap, mediaMapJobStatus, mediaMapOverview, decideOutlet, topOutlets, researchTopOutlets, topResearchStatus, loadMediaMap } from './src/engine/mediamap.js';
import { sendingState, addDomain, checkDomain, removeDomain, senderFor, pitchDomain, ownerContext } from './src/distribute/sending.js';
import { addInquiry, listInquiries, setInquiryStatus, inquiryText, TOPICS as INQUIRY_TOPICS } from './src/engine/inquiries.js';
import { rolesAllowed, previewBrief, websiteSuggestions } from './src/engine/campaign.js';
import { ensureOutletProfile, ensureRecentArticles, articlesFor, outletProfile, startArticleBackfill, backfillStatus, needsArticles } from './src/engine/profiles.js';
import { allPeople } from './src/engine/people.js';
import { csvEscape } from './src/util.js';
import { CHANNELS } from './src/knowledge/channels.js';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(APP_ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.eml': 'message/rfc822', '.csv': 'text/csv; charset=utf-8', '.png': 'image/png' };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

const send = (res, status, body, type = 'application/json') => {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(data);
};

async function readBody(req, limit = 2_000_000) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'Request too large'); chunks.push(c); }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  if ((req.headers['content-type'] || '').includes('json')) {
    try { return JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON'); }
  }
  return raw;
}

function serveFile(res, root, rel) {
  const file = path.resolve(root, '.' + path.posix.normalize('/' + decodeURIComponent(rel)));
  if (!file.startsWith(path.resolve(root))) return send(res, 403, { error: 'Forbidden' });
  let target = file;
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
  if (!fs.existsSync(target)) return send(res, 404, { error: 'Not found' });
  const ext = path.extname(target);
  res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
  // Pages and scripts carry the product name (Admin → System); everything else streams as is.
  if ((ext === '.html' || ext === '.js') && brandName() !== DEFAULT_BRAND) return res.end(brandText(fs.readFileSync(target, 'utf8'), target));
  fs.createReadStream(target).pipe(res);
}

// Operator access for scripts (RELAY_PASSWORD over HTTP Basic plus an `X-Relay-Operator: 1` header): acts as the
// owner account. The extra header matters: browsers remember Basic passwords from before sign-in existed and keep
// sending them, and that must not skip the sign-in page.
function basicOk(req) {
  const pw = process.env.RELAY_PASSWORD;
  const h = req.headers.authorization || '';
  if (!pw || !h.startsWith('Basic ') || req.headers['x-relay-operator'] !== '1') return false;
  const given = Buffer.from(Buffer.from(h.slice(6), 'base64').toString().split(':').slice(1).join(':'));
  const want = Buffer.from(pw);
  return given.length === want.length && timingSafeEqual(given, want);
}

// Who is making this request: a signed-in user, the operator (Basic), or nobody. Without accounts, everyone is the
// single local user.
function whoIs(req) {
  if (!auth.authRequired()) return { user: null, ok: true };
  const u = auth.sessionUser(req);
  if (u) return { user: u, ok: true };
  if (basicOk(req)) return { user: auth.userById(auth.ownerId()), ok: true, operator: true };
  return { user: null, ok: false };
}

// About page (public): what Relay is for, and an inquiry form that reaches the owner.
const inquiryTimes = new Map();
async function aboutRoutes(req, res, parts) {
  const m = req.method;
  if (!parts[2] && m === 'GET') return serveFile(res, PUBLIC, 'about.html'), true;
  if (parts[2] !== 'inquiry' || m !== 'POST') return false;
  const body = await readBody(req);
  if (body.website) return send(res, 200, { sent: true }), true; // a field people can't see: only bots fill it
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  const recent = (inquiryTimes.get(ip) || []).filter((t) => Date.now() - t < 3600000);
  if (recent.length >= 5) return send(res, 429, { error: 'Too many messages from here. Try again in an hour, or email us.' }), true;
  let q;
  try { q = addInquiry(body, { ip }); } catch (e) { return send(res, e.status || 400, { error: e.message }), true; }
  inquiryTimes.set(ip, [...recent, Date.now()]);
  const to = auth.inquiryInbox();
  if (to && auth.emailConfigured()) auth.sendMail({ to, subject: `${brandName()} inquiry: ${INQUIRY_TOPICS[q.topic]} — ${q.name}`, text: inquiryText(q), replyTo: q.email }).catch((e) => console.error('inquiry email', e.message));
  return send(res, 200, { sent: true }), true;
}

// Journalists' side (public, no account): their page from a pitch link, one-click ratings, preferences that bind
// every Relay user, opting out, deleting their data, claiming a page by email, and the charter.
const claimTimes = new Map();
async function journalistRoutes(req, res, url, parts) {
  const m = req.method;
  if (parts[1] === 'charter' && m === 'GET') return serveFile(res, PUBLIC, 'charter.html'), true;
  if (parts[1] === 'for-journalists') {
    if (!parts[2] && m === 'GET') return serveFile(res, PUBLIC, 'for-journalists.html'), true;
    if (parts[2] === 'claim' && m === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return send(res, 400, { error: 'Enter your work email address.' }), true;
      const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0];
      const recent = (claimTimes.get(ip) || []).filter((t) => Date.now() - t < 3600000);
      if (recent.length >= 5) return send(res, 429, { error: 'Too many requests. Try again in an hour.' }), true;
      claimTimes.set(ip, [...recent, Date.now()]);
      // Same answer either way, so the form doesn't reveal who is in the database.
      if (jp.knownEmail(email)) {
        const link = jp.journalistLink({ email });
        await auth.sendMail({ to: email, subject: `Your ${brandName()} journalist page`, text: B`Here’s the link to your page on Relay:\n${link}\n\nThere you can see what Relay holds about you, set what you want to be pitched (or not), pause pitches, or delete your data. Your settings apply to everyone who uses Relay.\n\nIf you didn’t ask for this, ignore this email.` }).catch((e) => console.error('claim email', e.message));
      }
      return send(res, 200, { sent: true }), true;
    }
  }
  if (parts[1] !== 'j' || !parts[2]) return false;
  const link = jp.resolveLink(parts[2]);
  const page = () => serveFile(res, PUBLIC, 'journalist.html');
  if (!link) { if (m === 'GET' && !parts[3]) return page(), true; return send(res, 404, { error: 'This link isn’t valid. Ask for a new one at /for-journalists.' }), true; }
  if (m === 'GET' && (parts[3] === 'y' || parts[3] === 'n')) {
    jp.rate(parts[2], parts[3]);
    res.writeHead(302, { location: `/j/${parts[2]}?rated=${parts[3]}`, 'cache-control': 'no-store' });
    return res.end(), true;
  }
  if (m === 'GET' && !parts[3]) return page(), true;
  if (m === 'GET' && parts[3] === 'data') {
    let from = null;
    if (link.campaignId) runAsUser(link.uid, () => { const c = loadCampaign(link.campaignId); if (c) from = { sender: c.brief.sender?.name || c.brief.contact?.name || '', org: c.brief.org, story: c.brief.opportunity?.title || c.assets?.pressRelease?.headline || c.brief.news }; });
    return send(res, 200, { ...jp.journalistView(link.email), from }), true;
  }
  if (m === 'POST' && parts[3] === 'prefs') return send(res, 200, jp.savePrefs(link.email, await readBody(req))), true;
  if (m === 'POST' && parts[3] === 'stop') { suppress(link.email, 'journalist_page'); return send(res, 200, { ok: true }), true; }
  if (m === 'POST' && parts[3] === 'forget') { jp.forgetMe(link.email); return send(res, 200, { ok: true }), true; }
  return send(res, 404, { error: 'Not found' }), true;
}

// Public sign-in pages and endpoints (/login, /auth/*).
async function authRoutes(req, res, url) {
  const m = req.method, p = url.pathname;
  const redirect = (to, cookie) => { res.writeHead(302, { location: to, 'cache-control': 'no-store', ...(cookie ? { 'set-cookie': cookie } : {}) }); res.end(); };
  const fail = (msg) => redirect(`/login?error=${encodeURIComponent(msg)}`);
  // Already signed in (e.g. the About page's Sign in button): straight into the app.
  if (p === '/login' && m === 'GET') { if (auth.authRequired() && auth.sessionUser(req)) return redirect(auth.safeNext(url.searchParams.get('next'))), true; return serveFile(res, PUBLIC, 'login.html'), true; }
  if (p === '/auth/config' && m === 'GET') return send(res, 200, { required: auth.authRequired(), google: auth.googleConfigured(), email: auth.emailConfigured() }), true;
  if (p === '/auth/google' && m === 'GET') {
    if (!auth.googleConfigured()) return fail('Google sign-in isn’t set up on this server.'), true;
    try { return redirect(auth.googleStart(req, url.searchParams.get('next'))), true; } catch (e) { return fail(e.message), true; }
  }
  if (p === '/auth/google/callback' && m === 'GET') {
    if (url.searchParams.get('error')) return fail('Google sign-in was cancelled.'), true;
    try { const r = await auth.googleFinish(req, { code: url.searchParams.get('code'), state: url.searchParams.get('state') }); return redirect(r.next, auth.createSession(req, r.user)), true; } catch (e) { return fail(e.message), true; }
  }
  if (p === '/auth/email' && m === 'POST') {
    const body = await readBody(req);
    try { return send(res, 200, await auth.startEmailLogin(req, { email: body.email, next: body.next })), true; } catch (e) { return send(res, e.status || 500, { error: e.message }), true; }
  }
  if (p === '/auth/email/verify' && m === 'POST') {
    const body = await readBody(req);
    try {
      const r = auth.finishEmailCode(body.email, body.code);
      if (!r) return send(res, 400, { error: 'That code is wrong or has expired. Check the latest email, or send a new one.' }), true;
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'set-cookie': auth.createSession(req, r.user) });
      return res.end(JSON.stringify({ ok: true, next: r.next })), true;
    } catch (e) { return send(res, e.status || 500, { error: e.message }), true; }
  }
  if (p === '/auth/email/link' && m === 'GET') {
    try { const r = auth.finishEmailLink(url.searchParams.get('t') || ''); return r ? redirect(r.next, auth.createSession(req, r.user)) : fail('That sign-in link has expired or was already used. Send a new one.'), true; } catch (e) { return fail(e.message), true; }
  }
  if (p === '/auth/logout' && m === 'POST') { res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': auth.destroySession(req) }); return res.end('{"ok":true}'), true; }
  return false;
}

// Everything needed to decide whether to pitch someone: who they are, the outlet, their latest work, and
// (with a campaign) why Relay thinks they fit. Fetches missing articles/outlet profile with a time limit.
const withinMs = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
async function journalistCard(id, url) {
  const cid = url.searchParams.get('campaign');
  const camp = cid ? loadCampaign(cid) : null;
  const refresh = url.searchParams.get('refresh') === '1';
  const terms = camp?.discovery?.query?.terms || [];
  const target = camp?.targets.find((t) => personKeyOf(t) === id) || null;
  const removed = camp?.removedTargets?.some((r) => r.key === id) || false;
  let p = id.startsWith('t:') ? null : personById(id);
  if (!p && !target) throw new HttpError(404, 'Journalist not found');
  const domain = p?.domain || target.domain;
  const outletName = p?.outlet || target.outlet;
  const [outlet] = await Promise.all([
    withinMs(ensureOutletProfile(domain, outletName), 15000),
    p ? withinMs(ensureRecentArticles(p, { force: refresh }), 15000) : null,
  ]);
  if (p) p = personById(id); // re-read with fresh articles
  const shown = p ? forViewer(p) : null; // a researched address shows once they're on one of your campaigns
  const raw = p?.raw || {};
  const deskArticles = !p ? (camp?.discovery?.sample || []).filter((a) => (a.domain || '').endsWith(domain)).map((a) => ({ title: a.title, url: a.url, date: a.date, topical: true })) : [];
  return {
    person: p ? { id: p.id, kind: p.kind, name: p.name, desk: p.desk || '', greeting: greetingFor(p), unnamed: Boolean(p.unnamed), nameGuessed: Boolean(p.nameGuessed), givenName: p.givenName ?? null, outlet: p.outlet, domain: p.domain, email: shown.email, emailSource: shown.emailSource, addressHidden: Boolean(shown.addressHidden), emailDomain: shown.emailDomain || '', provider: p.provider, verifiedAt: p.verifiedAt, sources: p.sources, tags: p.tags, beats: p.beats, title: raw.title || '', profileUrl: raw.profileUrl || '', social: raw.social || {}, recentVia: raw.recentVia || (raw.articles?.length ? 'research' : ''), recentAt: raw.recentAt || '' }
      : { id, kind: 'desk', name: target.name, outlet: target.outlet, domain, email: target.email, sources: [target.demo ? 'demo' : target.source], tags: [], beats: target.beats || [], recentVia: deskArticles.length ? 'news-search' : '' },
    outlet: outlet || outletProfile(domain, outletName),
    articles: p ? articlesFor(raw, terms) : deskArticles,
    colleagues: p?.desk || p?.unnamed ? colleaguesOf(p) : [],
    campaign: camp ? { id: camp.id, name: camp.name, locked: Boolean(camp.jobs?.length), inCampaign: Boolean(target), removed, role: target?.role || '', reason: target?.reason || '', score: target?.score ?? null, matchedBeats: target?.matchedBeats || [] } : null,
  };
}

const getCampaign = (cid) => { const c = loadCampaign(cid); if (!c) throw new HttpError(404, 'Campaign not found'); return c; };

function status() {
  return {
    app: brandName(), version: '1.0.0',
    writer: llmAvailable() ? { name: 'claude', model: MODEL } : { name: 'offline', model: null },
    email: emailProvider(), testInbox: Boolean(process.env.RELAY_TEST_INBOX), replies: inboundStatus(), voice: ttsStatus(), social: socialAdapters(),
    discovery: process.env.RELAY_OFFLINE === '1' ? 'offline' : 'gdelt + google news',
    contacts: loadContacts().length, suppression: loadSuppression().length,
    plan: currentPlan().id, research: researchEnabled() ? 'on' : 'off', directory: directoryStats(),
    apollo: apolloEnabled() ? { enabled: true, maxPerCampaign: apolloCap() } : { enabled: false },
  };
}

async function api(req, res, parts, url) {
  const m = req.method;
  const [, , a, b, c2, ...rest] = parts; // '', 'api', a, b, c2
  if (a === 'me' && m === 'GET') return send(res, 200, { user: auth.publicUser(req.user), accounts: auth.authRequired(), admin: !auth.authRequired() || auth.isAdmin(req.user) || req.operator, onboarding: onboardingState() });
  // Sending from your own domain: add it (the app shows the DNS records), check it, or remove it.
  if (a === 'sending') {
    if (m === 'GET' && !b) return send(res, 200, { ...sendingState(), provider: emailProvider(), pitchDomain: pitchDomain(), owner: ownerContext() });
    try {
      if (m === 'POST' && b === 'domain') return send(res, 200, await addDomain((await readBody(req)).domain));
      if (m === 'POST' && b === 'check') return send(res, 200, await checkDomain());
      if (m === 'DELETE' && b === 'domain') return send(res, 200, removeDomain());
    } catch (e) { throw new HttpError(e.status && e.status < 500 ? e.status : 502, e.message); }
  }
  // Getting started: the checklist and which page tips you've seen.
  if (a === 'onboarding' && m === 'GET') return send(res, 200, onboardingState());
  if (a === 'onboarding' && m === 'POST') { const body = await readBody(req); return send(res, 200, updateOnboarding({ tip: body.tip, event: body.event, reset: body.reset, checklist: body.checklist })); }
  if (a === 'status' && m === 'GET') { const st = status(); if (auth.authRequired() && !req.operator && !auth.isAdmin(req.user)) { delete st.apollo; delete st.directory; delete st.suppression; } return send(res, 200, st); }
  if (a === 'knowledge' && m === 'GET') return send(res, 200, { topics: TOPICS.map((t) => ({ id: t.id, label: t.label, wire: t.wire })), channels: CHANNELS, sample: SAMPLE_BRIEF });
  if (a === 'email' && b === 'check' && m === 'GET') return send(res, 200, await checkEmailConnection());
  if (a === 'website' && m === 'POST') { const body = await readBody(req); return send(res, 200, await websiteSuggestions(body.brief || body, { force: Boolean(body.force) })); }
  if (a === 'tts' && m === 'POST') {
    if (ttsProvider() !== 'elevenlabs') throw new HttpError(404, 'Natural voice is not set up (ELEVENLABS_API_KEY).');
    const body = await readBody(req);
    try { return send(res, 200, await synthesize(body.text), 'audio/mpeg'); } catch (e) { throw new HttpError(502, e.message); }
  }
  // Opportunities (story radar): stories to comment on, drafted comments, reporters, and one-click commentary pitches.
  if (a === 'radar') {
    const uid = req.user?.id || null;
    const live = (o) => o.status !== 'dismissed' && (o.status !== 'new' || new Date(o.expiresAt) > new Date());
    if (m === 'GET' && !b) {
      const r = loadRadar();
      const opps = r.opportunities.filter(live).sort((x, y) => (x.status === 'new' ? 0 : 1) - (y.status === 'new' ? 0 : 1) || y.score - x.score);
      return send(res, 200, { profile: r.profile, suggestion: r.profile ? null : suggestProfile(), opportunities: opps, dismissed: r.opportunities.filter((o) => o.status === 'dismissed').length, lastScanAt: r.lastScanAt, lastScan: r.lastScan, running: scanRunning(uid), claude: llmAvailable() });
    }
    if (m === 'GET' && b === 'count') { const r = loadRadar(); return send(res, 200, { new: r.opportunities.filter((o) => o.status === 'new' && new Date(o.expiresAt) > new Date()).length, setUp: Boolean(r.profile) }); }
    if (m === 'PUT' && b === 'profile') { try { return send(res, 200, saveProfile(await readBody(req))); } catch (e) { throw new HttpError(e.status || 400, e.message); } }
    if (m === 'POST' && b === 'scan') {
      if (!loadRadar().profile) throw new HttpError(400, 'Set up what you can comment on first.');
      if (!scanRunning(uid)) scanOpportunities({ uid }).catch((e) => console.error('radar', e.message));
      return send(res, 202, { running: true });
    }
    if (m === 'POST' && b && c2 === 'pitch') {
      const o = opportunityById(b);
      if (!o) throw new HttpError(404, 'Opportunity not found.');
      const body = await readBody(req);
      const profile = loadRadar().profile;
      if (!String(body.comment || '').trim()) throw new HttpError(400, 'Write the comment first.');
      const picked = [...new Set((body.journalists || []).filter((x) => /^[jc]:/.test(String(x))))];
      if (!picked.length) throw new HttpError(400, 'Choose at least one reporter with an address.');
      const c = await createCampaign(commentaryBrief(o, { comment: body.comment, spokesperson: body.spokesperson, profile, contact: req.user ? { name: req.user.name, email: req.user.email } : null }), { discover: false, useClaude: false, name: `Comment: ${o.headline}`.slice(0, 90) });
      // The media list is exactly the reporters chosen on the card.
      const others = c.targets.map(personKeyOf).filter((k) => !picked.includes(k));
      updateSelection(c, { add: picked, remove: others });
      saveCampaign(c);
      exportCampaignFiles(c);
      setStatus(o.id, 'pitched', { campaignId: c.id, comment: String(body.comment).slice(0, 800) });
      if (tailorEnabled() && process.env.RELAY_OFFLINE !== '1') runTailoring(c.id, { holdBack: false }).catch((e) => console.error('tailoring', e.message));
      return send(res, 201, { campaignId: c.id });
    }
    if (m === 'POST' && b) { const body = await readBody(req); return send(res, 200, setStatus(b, String(body.status || ''), body.comment ? { comment: String(body.comment).slice(0, 800) } : {})); }
  }
  if (a === 'interview' && m === 'POST') { const body = await readBody(req); return send(res, 200, await interviewStep({ messages: Array.isArray(body.messages) ? body.messages : [], brief: body.brief || {} })); }
  if (a === 'preview' && m === 'POST') { const body = await readBody(req); return send(res, 200, previewBrief(body.brief || body)); }
  if (a === 'audit' && m === 'GET') return send(res, 200, readAudit(b ? (e) => e.campaignId === b : undefined, 300));

  if (a === 'plan' && m === 'GET') return send(res, 200, { current: currentPlan().id, plans: Object.values(PLANS).map((p) => ({ ...p, research: p.research, directory: { ...p.directory, reusePerCampaign: Number.isFinite(p.directory.reusePerCampaign) ? p.directory.reusePerCampaign : null, browseLimit: Number.isFinite(p.directory.browseLimit) ? p.directory.browseLimit : null } })), upgradeUrl: upgradeUrl() });

  // One list of everyone: your uploaded contacts + researched reporters.
  // Admin only: the shared journalist database and the daily research that fills it.
  const admin = !auth.authRequired() || req.operator || auth.isAdmin(req.user);
  if ((a === 'harvest' || a === 'admin') && !admin) return send(res, 403, { error: 'Only the administrator can see this.' });
  if (a === 'admin' && m === 'GET') {
    if (b === 'database') return send(res, 200, databaseStatus());
    if (b === 'overview') return send(res, 200, adminOverview());
    if (b === 'users') return send(res, 200, usersOverview());
    if (b === 'research') return send(res, 200, researchOverview());
    if (b === 'system') return send(res, 200, systemOverview());
    if (b === 'database.csv') return send(res, 200, directoryCsv(searchDirectory({ limit: Infinity }).rows), TYPES['.csv']);
    if (b === 'formats') return send(res, 200, formatsOverview());
    if (b === 'mediamap') return send(res, 200, mediaMapOverview());
    if (b === 'verify') return send(res, 200, { ...verificationSummary(), credits: await verifierCredits() });
    if (b === 'brand') return send(res, 200, { name: brandName(), source: brandSource(), default: DEFAULT_BRAND, env: process.env.RELAY_BRAND_NAME || '' });
    if (b === 'inquiries') return send(res, 200, { rows: listInquiries(), topics: INQUIRY_TOPICS, inbox: auth.inquiryInbox(), emailOn: auth.emailConfigured() });
  }
  // The product name everywhere: pages, emails, the footer on pitches. Empty goes back to RELAY_BRAND_NAME or the default.
  // Address formats: read outlets' own pages in the background (about 50 minutes at most per run).
  // Verification: check likely addresses (Bouncer), up to RELAY_VERIFY_MAX checks per run (default 1,500).
  if (a === 'admin' && m === 'POST' && b === 'verify' && c2 === 'run') {
    if (!verifierEnabled()) throw new HttpError(400, 'Add BOUNCER_API_KEY in your Render Environment tab first.');
    const max = Math.max(1, Math.min(5000, Number((await readBody(req)).maxChecks) || Number(process.env.RELAY_VERIFY_MAX || 1500)));
    if (!verifyJobStatus().running) runVerification({ maxChecks: max }).catch((e) => console.error('verify', e.message));
    return send(res, 202, verifyJobStatus());
  }
  // Top outlets per sector: map sectors now (all, or the given ids), then research reporters at the top outlets.
  if (a === 'admin' && m === 'POST' && b === 'mediamap') {
    if (process.env.RELAY_OFFLINE === '1') throw new HttpError(400, 'Mapping sectors needs internet access (RELAY_OFFLINE is set).');
    const body = await readBody(req);
    if (c2 === 'run') {
      const ids = Array.isArray(body.ids) && body.ids.length ? body.ids.map(String) : null;
      if (!mediaMapJobStatus().running) {
        runMediaMap({ ids: ids || harvestCategories().map((c) => c.id), propose: llmAvailable() ? proposeSectorOutlets : null, review: llmAvailable() ? reviewSectorOutlets : null, research: body.research !== false })
          .then(() => (body.research === false ? null : researchTopOutlets({ minutes: 60 }))).catch((e) => console.error('media map', e.message));
      }
      return send(res, 202, { map: mediaMapJobStatus(), research: topResearchStatus() });
    }
    if (c2 === 'research') {
      if (!topResearchStatus().running) researchTopOutlets({ minutes: Math.max(5, Math.min(180, Number(body.minutes) || 60)), max: Math.max(1, Math.min(400, Number(body.max) || 80)) }).catch((e) => console.error('top outlet research', e.message));
      return send(res, 202, { map: mediaMapJobStatus(), research: topResearchStatus() });
    }
    if (c2 === 'decide') return send(res, 200, decideOutlet(String(body.sector || ''), String(body.zone || ''), { domain: body.domain, decision: body.decision, name: String(body.name || '').slice(0, 120), type: String(body.type || '').slice(0, 30) }));
  }
  if (a === 'admin' && m === 'POST' && b === 'formats' && c2 === 'run') {
    if (process.env.RELAY_OFFLINE === '1') throw new HttpError(400, 'Reading outlets needs internet access (RELAY_OFFLINE is set).');
    if (!formatJobStatus().running) runFormatDiscovery().catch((e) => console.error('formats', e.message));
    return send(res, 202, formatJobStatus());
  }
  if (a === 'admin' && m === 'POST' && b === 'brand') {
    const body = await readBody(req);
    const name = setBrandName(body.name);
    return send(res, 200, { name, source: brandSource() });
  }
  if (a === 'admin' && m === 'POST' && b === 'inquiries') {
    const body = await readBody(req);
    const q = setInquiryStatus(String(body.id || ''), body.status);
    return send(res, q ? 200 : 404, q || { error: 'Inquiry not found' });
  }
  if (a === 'harvest') {
    if (m === 'GET' && !b) {
      const st = harvestState();
      return send(res, 200, { enabled: harvestEnabled(), hourUtc: harvestHour(), nextRunAt: harvestEnabled() ? nextRunAt(st).toISOString() : null, running: harvestRunning() ? st.running || { startedAt: '' } : null, lastRunDate: st.lastRunDate, runs: st.runs.slice(0, 10), coverage: coverageReport(st) });
    }
    if (m === 'POST' && b === 'run') {
      if (!harvestRunning()) runHarvest({ translate: llmAvailable() ? translateCategory : null }).catch((e) => console.error('daily research', e.message));
      return send(res, 202, { running: true });
    }
    if (m === 'POST' && b === 'categories') {
      const body = await readBody(req);
      if (body.remove) removeCategory(String(body.remove));
      if (body.update) { try { updateCategory(String(body.update.id), { label: body.update.label, phrases: body.update.phrases }); } catch (e) { throw new HttpError(e.status || 400, e.message); } }
      const added = body.add ? addCategory({ label: String(body.add.label || ''), phrases: [].concat(body.add.phrases || []).map(String).flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean) }) : null;
      return send(res, 200, { added, coverage: coverageReport() });
    }
  }
  // Top outlets per sector (US and EU), for everyone; the administrator also sees proposed and hidden ones.
  if (a === 'mediamap' && m === 'GET') {
    const sector = url.searchParams.get('sector');
    if (!sector) {
      const mm = loadMediaMap();
      const sectors = harvestCategories().map((c) => ({ id: c.id, label: c.label, updatedAt: mm.sectors[c.id]?.updatedAt || '',
        us: (mm.sectors[c.id]?.us?.outlets || []).filter((o) => o.status === 'confirmed').length, eu: (mm.sectors[c.id]?.eu?.outlets || []).filter((o) => o.status === 'confirmed').length }));
      return send(res, 200, { sectors, admin: Boolean(admin), job: admin ? mediaMapJobStatus() : undefined, research: admin ? topResearchStatus() : undefined });
    }
    const zone = url.searchParams.get('zone') === 'eu' ? 'eu' : 'us';
    const r = topOutlets(sector, zone, { admin });
    if (!admin) r.outlets = r.outlets.map(({ domain, name, type, country, why, articles, sample, rank, journalists, onSector, reachable }) => ({ domain, name, type, country, why, articles, sample, rank, journalists, onSector, reachable }));
    if (!admin) delete r.job;
    return send(res, 200, { ...r, admin: Boolean(admin), label: harvestCategories().find((c) => c.id === sector)?.label || sector });
  }
  if (a === 'people') {
    const plan = currentPlan();
    if (m === 'GET' && !b) {
      const cid = url.searchParams.get('campaign');
      const camp = cid ? loadCampaign(cid) : null;
      const r = listPeople({ zone: url.searchParams.get('zone') || '', verifiedIn: url.searchParams.get('verified') || '', q: url.searchParams.get('q') || '', source: url.searchParams.get('source') || '', tag: url.searchParams.get('tag') || '', cover: url.searchParams.get('cover') || url.searchParams.get('topic') || '', show: url.searchParams.get('show') || 'active', researchLimit: plan.directory.browseLimit, campaign: camp });
      if (camp) {
        const inList = new Set(camp.targets.map(personKeyOf));
        const emails = new Set(camp.targets.map((t) => t.email.toLowerCase()));
        r.rows = r.rows.map((p) => ({ ...p, inCampaign: inList.has(p.id) || (p.alsoId && inList.has(p.alsoId)) || emails.has(String(p.email).toLowerCase()) }));
      }
      return send(res, 200, { ...r, tags: allTags(), stats: peopleStats(), plan: plan.id });
    }
    if (m === 'GET' && b === 'export.csv') {
      const scope = url.searchParams.get('source') === 'list' ? 'list' : 'all';
      if (scope === 'all' && !plan.directory.export) throw new HttpError(402, 'Exporting researched journalists is part of the Pro plan. Your own list can always be exported.');
      const rows = listPeople({ source: scope === 'list' ? 'list' : '' }).rows;
      const lines = ['name,email,outlet,domain,sources,tags,beats,latest_article,email_source'];
      for (const p of rows) lines.push([p.name, p.email, p.outlet, p.domain, p.sources.join(';'), p.tags.join(';'), p.beats.join(';'), p.latestArticle?.title, p.emailSource].map(csvEscape).join(','));
      return send(res, 200, lines.join('\n') + '\n', TYPES['.csv']);
    }
    // Latest articles for everyone (background job).
    if (b === 'articles' && m === 'GET') {
      const missing = allPeople().filter((p) => !p.doNotContact && (!p.checkedAt || (p.desk && needsArticles(p)))).length;
      return send(res, 200, { ...backfillStatus(), missing, enabled: process.env.RELAY_OFFLINE !== '1' });
    }
    if (b === 'articles' && m === 'POST') {
      if (process.env.RELAY_OFFLINE === '1') throw new HttpError(400, 'Finding articles needs internet access (RELAY_OFFLINE is set).');
      const body = await readBody(req);
      startArticleBackfill(allPeople, { force: Boolean(body.force) }).catch((e) => console.error('articles', e.message));
      return send(res, 202, backfillStatus());
    }
    // Shared inboxes (contact@, newsroom@): find the named reporters at those outlets, in the background.
    if (b === 'inboxes' && m === 'GET') return send(res, 200, inboxJobStatus());
    if (b === 'inboxes' && m === 'POST') {
      if (process.env.RELAY_OFFLINE === '1') throw new HttpError(400, 'Finding reporters needs internet access (RELAY_OFFLINE is set).');
      return send(res, 202, await startInboxUpgrade(allPeople()));
    }
    if (m === 'POST' && b && c2 === 'reporters') {
      const p = personById(decodeURIComponent(b));
      if (!p) throw new HttpError(404, 'Journalist not found');
      if (process.env.RELAY_OFFLINE === '1') throw new HttpError(400, 'Finding reporters needs internet access (RELAY_OFFLINE is set).');
      const r = await withinMs(findReportersAt({ domain: p.siteDomain || p.domain, outlet: p.outlet, beats: p.beats }), 45000);
      return send(res, 200, { ...(r || { pending: true }), colleagues: colleaguesOf(personById(p.id)) });
    }
    // Your own list: fix a contact's name or outlet.
    if (m === 'PATCH' && b && decodeURIComponent(b).startsWith('c:')) {
      const body = await readBody(req);
      const p = editContact(decodeURIComponent(b), { name: body.name, outlet: body.outlet });
      if (!p) throw new HttpError(404, 'Contact not found');
      return send(res, 200, { ok: true, name: p.name, outlet: p.outlet, desk: p.desk });
    }
    if (m === 'POST' && b === 'tags') { const body = await readBody(req); return send(res, 200, { updated: tagPeople(body.ids || [], { add: body.add || [], remove: body.remove || [] }) }); }
    if (m === 'POST' && b === 'do-not-contact') {
      const body = await readBody(req);
      let n = 0;
      for (const id of body.ids || []) { const p = personById(id); if (p?.email) { suppress(p.email, 'manual'); n++; } }
      return send(res, 200, { suppressed: n });
    }
    if (m === 'DELETE' && b) { const admin = !auth.authRequired() || req.operator || auth.isAdmin(req.user); return send(res, removePerson(decodeURIComponent(b), { erase: admin }) ? 200 : 404, { ok: true, erased: admin }); }
    if (m === 'GET' && b && c2 === 'card') return send(res, 200, await journalistCard(decodeURIComponent(b), url));
  }

  // The raw directory lists every address: administrator only (users browse it through Journalists).
  if (a === 'directory' && auth.authRequired() && !req.operator && !auth.isAdmin(req.user)) return send(res, 403, { error: 'Only the administrator can see this.' });
  if (a === 'directory') {
    const plan = currentPlan();
    if (m === 'GET' && b === 'stats') return send(res, 200, directoryStats());
    if (m === 'GET' && b === 'export.csv') {
      if (!plan.directory.export) throw new HttpError(402, 'Directory export is part of the Pro plan.');
      return send(res, 200, directoryCsv(searchDirectory({ limit: Infinity }).rows), TYPES['.csv']);
    }
    if (m === 'GET' && !b) {
      const r = searchDirectory({ q: url.searchParams.get('q') || '', beat: url.searchParams.get('beat') || '', topic: url.searchParams.get('topic') || '', limit: plan.directory.browseLimit });
      return send(res, 200, { ...r, limit: Number.isFinite(plan.directory.browseLimit) ? plan.directory.browseLimit : null, plan: plan.id });
    }
    if (m === 'DELETE' && b === 'journalists' && c2) {
      if (auth.authRequired() && !req.operator && !auth.isAdmin(req.user)) return send(res, 403, { error: 'Only the administrator can erase shared records.' });
      return send(res, forgetJournalist(decodeURIComponent(c2)) ? 200 : 404, { ok: true });
    }
  }

  if (a === 'test-campaign' && m === 'POST') {
    const body = await readBody(req);
    const input = body.brief && String(body.brief.news || '').trim() ? body.brief : SAMPLE_BRIEF;
    const { campaign } = await runTestCampaign(input, { useClaude: body.useClaude, discover: body.discover });
    return send(res, 201, campaignForViewer(campaign));
  }

  if (a === 'contacts') {
    if (m === 'GET' && b === 'export.csv') return send(res, 200, contactsCsv(loadContacts()), TYPES['.csv']);
    if (m === 'GET') return send(res, 200, loadContacts());
    if (m === 'POST' && b === 'import') {
      const body = await readBody(req);
      const result = importContactsCsv(typeof body === 'string' ? body : body.csv || '');
      if (process.env.RELAY_OFFLINE !== '1' && result.added + result.updated > 0) startArticleBackfill(allPeople).catch(() => null); // fill "Latest piece" in the background
      return send(res, 200, result);
    }
  }
  if (a === 'suppression') {
    if (m === 'GET') return send(res, 200, loadSuppression());
    if (m === 'POST') { const body = await readBody(req); return send(res, 200, suppress(body.email, body.reason || 'manual')); }
  }

  if (a === 'campaigns') {
    if (!b && m === 'GET') return send(res, 200, listCampaigns());
    if (!b && m === 'POST') {
      const body = await readBody(req);
      try {
        // An example (the sample story, from the welcome on a first visit) skips reporter research.
        const c = await createCampaign(body.example ? SAMPLE_BRIEF : body.brief || body, { discover: body.discover, useClaude: body.useClaude, example: Boolean(body.example) });
        if (body.example) body.research = false;
        exportCampaignFiles(c);
        // Background: research the reporters, then read each one's recent work and tailor their pitch.
        const tailorAfter = () => (tailorEnabled() ? runTailoring(c.id) : null);
        if (researchEnabled() && body.research !== false) runResearch(c.id).then(tailorAfter).catch((e) => console.error('research/tailoring', e.message));
        else if (process.env.RELAY_OFFLINE !== '1') Promise.resolve().then(tailorAfter).catch((e) => console.error('tailoring', e.message));
        return send(res, 201, { ...campaignForViewer(c), research: { status: researchEnabled() ? 'running' : 'off' } });
      } catch (e) { throw new HttpError(400, e.message); }
    }
    const camp = getCampaign(b);
    if (!c2 && m === 'GET') return send(res, 200, campaignForViewer(camp));
    if (!c2 && m === 'PATCH') {
      const body = await readBody(req);
      const c = await updateCampaign(camp, body);
      exportCampaignFiles(c);
      // New reporters on the list (or an edited story) get their tailored pitch in the background.
      if ((body.selection || body.brief) && tailorEnabled() && process.env.RELAY_OFFLINE !== '1' && !c.jobs?.length) runTailoring(c.id, { holdBack: !body.selection }).catch((e) => console.error('tailoring', e.message));
      return send(res, 200, campaignForViewer(c));
    }
    if (!c2 && m === 'DELETE') { deleteCampaign(camp.id); return send(res, 200, { ok: true }); }
    try {
      if (c2 === 'approve' && m === 'POST') return send(res, 200, campaignForViewer(approveCampaign(camp, (await readBody(req)).by || 'operator')));
      if (c2 === 'launch' && m === 'POST') { const c = await launchCampaign(camp); return send(res, 200, campaignForViewer(c)); }
      if (c2 === 'run-due' && m === 'POST') return send(res, 200, await runJobs(camp));
      if (c2 === 'research' && m === 'GET') return send(res, 200, researchState(camp.id));
      if (c2 === 'research' && m === 'POST') {
        if (process.env.RELAY_OFFLINE === '1') throw new HttpError(400, 'Research needs internet access (RELAY_OFFLINE is set).');
        runResearch(camp.id).catch((e) => console.error('research', e.message));
        return send(res, 202, { status: 'running' });
      }
      if (c2 === 'simulate' && m === 'POST') {
        if (camp.mode !== 'test') throw new HttpError(400, 'Simulation is only available for test campaigns.');
        const c = simulateOutcomes(camp); fs.writeFileSync(path.join(campaignDir(c.id), 'report.html'), reportHtml(c)); return send(res, 200, campaignForViewer(c));
      }
      if (c2 === 'monitor' && m === 'POST') return send(res, 200, campaignForViewer(await monitorCampaign(camp)));
      if (c2 === 'replies' && m === 'POST') { const ev = logReply(camp, await readBody(req)); saveCampaign(camp); return send(res, 200, ev); }
      if (c2 === 'coverage' && m === 'POST') { const ev = addCoverage(camp, await readBody(req)); saveCampaign(camp); return send(res, 200, ev || { duplicate: true }); }
      if (c2 === 'test-email' && m === 'POST') {
        const body = await readBody(req);
        const r = await sendTestEmail(camp, String(body.to || '').trim());
        camp.compliance = { ...(camp.compliance || {}), testEmail: r };
        saveCampaign(camp);
        return send(res, 200, r);
      }
      if (c2 === 'tailor' && m === 'GET') return send(res, 200, tailoringState(camp.id));
      if (c2 === 'sender' && m === 'GET') return send(res, 200, senderFor(camp));
      if (c2 === 'tailor' && m === 'POST') {
        if (camp.jobs?.length) throw new HttpError(400, 'Pitches are locked once the campaign has launched.');
        const body = await readBody(req);
        runTailoring(camp.id, { force: Boolean(body.force) }).catch((e) => console.error('tailoring', e.message));
        return send(res, 202, { status: 'running' });
      }
      if (c2 === 'compliance' && m === 'GET') return send(res, 200, complianceChecks(camp));
      if (c2 === 'roles' && m === 'GET') return send(res, 200, rolesAllowed(camp));
      if (c2 === 'report' && m === 'GET') return send(res, 200, computeReport(camp));
      if (c2 === 'report.html' && m === 'GET') return send(res, 200, reportHtml(camp), TYPES['.html']);
      if (c2 === 'media-list.csv' && m === 'GET') return send(res, 200, contactsCsv(campaignForViewer(camp).targets), TYPES['.csv']);
      if (c2 === 'export.json' && m === 'GET') return send(res, 200, campaignForViewer(camp));
      if (c2 === 'newsroom-preview' && m === 'GET') return send(res, 200, camp.assets.newsroomHtml, TYPES['.html']);
      if (c2 === 'outbox' && m === 'GET') {
        if (!rest.length) return send(res, 200, outboxFiles(camp.id));
        // Test sends sit in the outbox with the reporter's address: it stays hidden until you approve them in a live campaign.
        const hidden = hiddenEmailsFor(camp);
        const root = path.join(campaignDir(camp.id), 'outbox');
        const file = path.resolve(root, '.' + path.posix.normalize('/' + decodeURIComponent(rest.join('/'))));
        if (hidden.length && file.startsWith(path.resolve(root)) && fs.existsSync(file) && fs.statSync(file).isFile()) {
          let text = fs.readFileSync(file, 'utf8');
          for (const e of hidden) text = text.replace(new RegExp(e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), `address-on-file@${e.split('@')[1]}`);
          return send(res, 200, text, 'text/plain; charset=utf-8');
        }
        return serveFile(res, root, rest.join('/'));
      }
    } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, e.message); }
  }
  throw new HttpError(404, 'Unknown endpoint');
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const parts = url.pathname.split('/');
    try {
      // Your own domain is live: pages opened on any other address move there (Render's address keeps working).
      const canonical = redirectFor(req, url);
      if (canonical) { res.writeHead(301, { location: canonical, 'cache-control': 'no-cache' }); return res.end(); }
      if (parts[1] === 'r' && parts[2]) {
        const link = recordClick(parts[2], { referer: req.headers.referer });
        if (!link) return send(res, 404, { error: 'Unknown link' });
        res.writeHead(302, { location: link.url, 'cache-control': 'no-store' });
        return res.end();
      }
      if (parts[1] === 'newsroom') return serveFile(res, newsroomRoot(), parts.slice(2).join('/') || '');
      // Resend inbound: public, but only signed requests are accepted.
      if (url.pathname === '/webhooks/resend' && req.method === 'POST') {
        const chunks = []; let size = 0;
        for await (const ch of req) { size += ch.length; if (size > 1_000_000) return send(res, 413, { error: 'Too large' }); chunks.push(ch); }
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!webhookSecret()) return send(res, 503, { error: 'RESEND_WEBHOOK_SECRET is not set' });
        if (!verifyWebhook(raw, req.headers)) return send(res, 401, { error: 'Invalid signature' });
        let event; try { event = JSON.parse(raw); } catch { return send(res, 400, { error: 'Invalid JSON' }); }
        const r = await handleInbound(event, { loadCampaign, logReply, classify: llmAvailable() ? classifyReply : null });
        return send(res, 200, r);
      }
      if (url.pathname === '/healthz') { const mu = process.memoryUsage(); return send(res, 200, { ok: true, boot: BOOT_ID, memoryMb: Math.round(mu.rss / 1e6), heapMb: Math.round(mu.heapUsed / 1e6), upSeconds: Math.round(process.uptime()) }); } // public, for the host's health checks
      if (parts[1] === 'login' || parts[1] === 'auth') { if (await authRoutes(req, res, url)) return; }
      if (['j', 'for-journalists', 'charter'].includes(parts[1])) { if (await journalistRoutes(req, res, url, parts)) return; }
      if (parts[1] === 'about') { if (await aboutRoutes(req, res, parts)) return; }
      const who = whoIs(req);
      if (!who.ok) {
        if (parts[1] === 'api') return send(res, 401, { error: 'Please sign in.', signIn: '/login' });
        // The front page for visitors is the About page (what it is, and Sign in); the app is for signed-in users.
        if (url.pathname === '/') return serveFile(res, PUBLIC, 'about.html');
        if (url.pathname === '/index.html') { res.writeHead(302, { location: '/login', 'cache-control': 'no-store' }); return res.end(); }
        // Static assets (styles, fonts, scripts) carry no data and stay public.
        return serveFile(res, PUBLIC, url.pathname.slice(1));
      }
      // Changes must come from this app's own pages (SameSite cookies already block other sites; this is belt and braces).
      if (parts[1] === 'api' && !['GET', 'HEAD'].includes(req.method) && req.headers.origin && auth.authRequired() && !who.operator) {
        let same = false; try { same = new URL(req.headers.origin).host === req.headers.host; } catch { /* bad origin */ }
        if (!same) return send(res, 403, { error: 'Cross-site request refused.' });
      }
      req.user = who.user; req.operator = Boolean(who.operator);
      if (parts[1] === 'api') return await runAsUser(who.user?.id || null, () => api(req, res, parts, url));
      return serveFile(res, PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(e);
      if (!res.headersSent) send(res, status, { error: e.message });
    }
  });
}

// Sign-in emails go through the connected email service, from RELAY_AUTH_FROM or a sign-in address on the first
// verified sending domain. Without a service, locally, the link is printed to the console instead.
function setupSignInEmail(local = false) {
  let from = process.env.RELAY_AUTH_FROM || '';
  const provider = emailProvider();
  if (provider === 'outbox') {
    if (!auth.authRequired() || local) auth.setMailer(async ({ to, subject, text }) => console.log(`\n[sign-in email to ${to}] ${subject}\n${text}\n`));
    return;
  }
  auth.setMailer(async ({ to, subject, text, replyTo }) => {
    if (!from) {
      const c = await checkEmailConnection().catch(() => ({}));
      const d = (c.domains || []).find((x) => x.status === 'verified');
      if (!d) throw Object.assign(new Error('Email sign-in needs a verified sending domain (or RELAY_AUTH_FROM).'), { status: 503 });
      from = `${brandName()} <sign-in@${d.name}>`;
    }
    await deliver(provider, { from, to, subject, text, replyTo });
  });
}

// Opportunities: each account with a radar profile gets a fresh scan about once a day.
function startRadarScheduler() {
  if (process.env.RELAY_OFFLINE === '1' || process.env.RELAY_RADAR === 'off') return;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const uid of [null, ...listUserIds()]) {
        await runAsUser(uid, async () => { if (scanDue(loadRadar())) await scanOpportunities({ uid }).catch((e) => console.error('radar', e.message)); });
      }
    } finally { busy = false; }
  };
  setTimeout(tick, 2 * 60000).unref();
  setInterval(tick, 30 * 60000).unref();
}

// Live campaigns: send due jobs every minute, throttled (OP-2, OP-3).
export function startScheduler(intervalMs = 60_000) {
  return setInterval(async () => {
    // Every account's live campaigns (and the single-user space, if any campaigns are still there).
    for (const uid of [null, ...listUserIds()]) {
      await runAsUser(uid, async () => {
        for (const s of listCampaigns()) {
          if (s.status !== 'live' || s.mode !== 'live') continue;
          try { await runJobs(loadCampaign(s.id)); } catch (e) { console.error(`scheduler ${s.id}:`, e.message); }
        }
      });
    }
  }, intervalMs);
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

export function start({ port = PORT, host = HOST } = {}) {
  // Never expose campaigns, contacts and send controls to the internet without a password.
  if (!LOOPBACK.has(host) && !auth.authRequired()) {
    console.error(`Refusing to listen on ${host} without sign-in. Set RELAY_AUTH=on (Render turns it on automatically), or run on 127.0.0.1.`);
    process.exit(1);
  }
  setupSignInEmail(LOOPBACK.has(host));
  const server = createServer().listen(port, host, () => {
    const st = status();
    console.log(B`Relay running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    console.log(`Writer: ${st.writer.name}${st.writer.model ? ` (${st.writer.model})` : ''} · Email: ${st.email} · Discovery: ${st.discovery}`);
    console.log(`Data: ${dataDir()}`);
  });
  startScheduler();
  startCanonicalChecks(); // switches links and pages to RELAY_PUBLIC_URL once that domain reaches this app
  // Shortly after start, look up recent articles for anyone who has none yet.
  // Background work must never take the server down: log stray errors instead of exiting.
  process.on('unhandledRejection', (e) => console.error('unhandled rejection:', e?.stack || e));
  process.on('uncaughtException', (e) => console.error('uncaught exception:', e?.stack || e));
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { flushDirectory(); process.exit(0); });
  if (process.env.RELAY_OFFLINE !== '1') setTimeout(() => startArticleBackfill(allPeople, { concurrency: 2 }).catch(() => null), 3 * 60000).unref();
  startRadarScheduler();
  const tick = startHarvestScheduler({ translate: llmAvailable() ? translateCategory : null, propose: llmAvailable() ? proposeSectorOutlets : null, review: llmAvailable() ? reviewSectorOutlets : null });
  if (tick) { tick.unref?.(); console.log(`Daily journalist research: on, ${String(harvestHour()).padStart(2, '0')}:00 UTC`); }
  // A sector mapping run cut short by a restart carries on a couple of minutes after start.
  if (process.env.RELAY_OFFLINE !== '1') setTimeout(() => resumeMediaMap({ propose: llmAvailable() ? proposeSectorOutlets : null, review: llmAvailable() ? reviewSectorOutlets : null }).catch((e) => console.error('media map resume', e.message)), 2 * 60000).unref();
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(APP_ROOT, 'server.js')) start();
