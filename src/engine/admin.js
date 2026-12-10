// The Admin tab: one place to see and run the platform. Each section is one function returning plain data:
// overview (numbers, growth, what needs attention), research runs, users, and system connections.
import { databaseStatus } from './dbstatus.js';
import { loadJournalists } from './directory.js';
import { loadState, harvestEnabled } from './harvest.js';
import { listCampaigns, loadCampaign, runAsUser, listUserIds, userFile, readJson } from '../store.js';
import { llmAvailable, MODEL } from '../generate/claude.js';
import { emailProvider } from '../distribute/email.js';
import { inboundStatus } from '../distribute/inbound.js';
import { ttsStatus } from '../distribute/tts.js';
import { apolloEnabled, apolloCap } from './apollo.js';
import { currentPlan } from '../plans.js';
import { listInquiries } from './inquiries.js';
import { pitchDomain } from '../distribute/sending.js';
import { B } from '../brand.js';
import { status as addressStatus, hostOf } from '../canonical.js';
import * as auth from '../auth.js';
import { ratingStats } from './jprefs.js';

const DAY = 86400000;
const since = (iso, days) => Boolean(iso) && Date.now() - new Date(iso).getTime() <= days * DAY;

// Campaign activity for one account (or the single-user space).
function activity(uid) {
  return runAsUser(uid, () => {
    const out = { campaigns: 0, live: 0, pitches30d: 0, replies30d: 0, lastCampaignAt: '', firstOwnAt: '', example: false, testEmail: false, launched: false, mediaSeen: false, legacy: false };
    const ob = readJson(userFile('onboarding.json'), null);
    out.mediaSeen = Boolean(ob?.events?.media); out.legacy = Boolean(ob?.legacy);
    for (const s of listCampaigns()) {
      out.campaigns++;
      if (s.example) out.example = true;
      else if (!out.firstOwnAt || s.createdAt < out.firstOwnAt) out.firstOwnAt = s.createdAt;
      if (s.testEmailOk) out.testEmail = true;
      if (s.launchedAt) out.launched = true;
      if (s.mode === 'live' && ['live', 'monitoring'].includes(s.status)) out.live++;
      if (s.createdAt > out.lastCampaignAt) out.lastCampaignAt = s.createdAt;
      if (s.mode !== 'live') continue;
      const c = loadCampaign(s.id);
      for (const e of c?.events || []) {
        if (e.type === 'sent' && e.channel === 'email' && !e.error && since(e.at, 30)) out.pitches30d++;
        if (e.type === 'reply' && !e.simulated && since(e.at, 30)) out.replies30d++;
      }
    }
    return out;
  });
}

export function usersOverview() {
  const users = auth.listUsers();
  const rows = users.map((u) => ({
    id: u.id, email: u.email, name: u.name || '', picture: u.picture || '', signIn: u.googleSub ? 'Google' : 'Email',
    createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || u.createdAt, admin: auth.isAdmin(u), ...activity(u.id),
  })).sort((a, b) => String(b.lastLoginAt).localeCompare(String(a.lastLoginAt)));
  const legacy = auth.authRequired() ? null : activity(null);
  for (const r of rows) r.hoursToFirst = r.firstOwnAt ? Math.max(0, (new Date(r.firstOwnAt) - new Date(r.createdAt)) / 3600000) : null;
  return { accounts: auth.authRequired(), rows, legacy, total: rows.length, active7d: rows.filter((r) => since(r.lastLoginAt, 7)).length, funnel: funnel(rows) };
}

// Getting started, for accounts that signed up since onboarding existed: how far people get, and how fast.
function funnel(rows) {
  const fresh = rows.filter((r) => !r.legacy);
  const n = (f) => fresh.filter(f).length;
  const times = fresh.map((r) => r.hoursToFirst).filter((x) => x != null).sort((a, b) => a - b);
  const median = times.length ? times[Math.floor((times.length - 1) / 2)] : null;
  return {
    accounts: fresh.length,
    steps: [
      { id: 'signup', label: 'Signed up', count: fresh.length },
      { id: 'example', label: 'Opened the example', count: n((r) => r.example) },
      { id: 'campaign', label: 'Built their own campaign', count: n((r) => r.firstOwnAt) },
      { id: 'media', label: 'Reviewed the media list', count: n((r) => r.mediaSeen) },
      { id: 'test', label: 'Sent a test email', count: n((r) => r.testEmail) },
      { id: 'launch', label: 'Launched', count: n((r) => r.launched) },
    ],
    medianHoursToFirst: median, sameDay: times.filter((x) => x < 24).length,
  };
}

// New journalists per day for the last 30 days (UTC), oldest first.
function growth(js) {
  const days = [];
  const today = new Date(new Date().toISOString().slice(0, 10));
  for (let i = 29; i >= 0; i--) days.push({ date: new Date(today - i * DAY).toISOString().slice(0, 10), added: 0 });
  const idx = new Map(days.map((d, i) => [d.date, i]));
  for (const j of js) { const d = String(j.firstSeen || '').slice(0, 10); if (idx.has(d)) days[idx.get(d)].added++; }
  return days;
}

export function systemOverview() {
  const plan = currentPlan();
  const replies = inboundStatus();
  const voice = ttsStatus();
  const provider = emailProvider();
  const mem = process.memoryUsage();
  const item = (id, name, state, detail, settings = []) => ({ id, name, state, detail, settings });
  return {
    items: [
      item('claude', 'Writing and research (Claude)', llmAvailable() ? 'ok' : 'critical', llmAvailable() ? `Connected · ${MODEL}` : 'Not connected: campaigns use the offline writer and pitches aren’t tailored.', ['ANTHROPIC_API_KEY', 'RELAY_MODEL']),
      (() => {
        const a = addressStatus();
        if (a.pending) return item('address', 'Web address', a.live ? 'ok' : 'warning', a.live ? `Live at ${hostOf(a.wanted)}. Visits to ${hostOf(a.render)} and other addresses are redirected there; links in emails use it.` : `${hostOf(a.wanted)} doesn’t reach this app yet: ${a.error || 'not checked yet'}. Until it does, links keep using ${hostOf(a.render)}, so nothing breaks. Checked every 10 minutes${a.checkedAt ? `, last at ${a.checkedAt.slice(11, 16)} UTC` : ''}.`, ['RELAY_PUBLIC_URL']);
        return item('address', 'Web address', a.wanted || a.render ? 'info' : 'off', a.using ? `Using ${hostOf(a.using)}. To use your own domain, add it in Render (Settings → Custom Domains) and set RELAY_PUBLIC_URL.` : 'Local: links use this computer’s address.', ['RELAY_PUBLIC_URL']);
      })(),
      item('pitch', B`Relay sending address`, provider !== 'resend' ? 'off' : pitchDomain() ? 'ok' : 'warning', provider !== 'resend' ? 'Needs Resend.' : pitchDomain() ? B`Users who haven’t verified their own domain send as “Name via Relay <name@${pitchDomain()}>”, replies to them.` : 'Not set: users without a verified domain of their own can’t send. Verify a sending domain (such as pitch.yourdomain.com) in Resend and set RELAY_PITCH_DOMAIN, or RELAY_AUTH_FROM.', ['RELAY_PITCH_DOMAIN']),
      item('email', 'Sending email', provider === 'outbox' ? 'warning' : 'ok', provider === 'outbox' ? 'No email service: messages only go to the outbox.' : `Through ${provider === 'resend' ? 'Resend' : provider}. Use “Check connection” to see verified domains.`, ['RESEND_API_KEY', 'RELAY_EMAIL_PROVIDER']),
      item('replies', 'Automatic reply logging', replies.enabled && replies.webhookSecret ? 'ok' : replies.enabled ? 'warning' : 'off', replies.enabled ? (replies.webhookSecret ? `Replies arrive at *@${replies.domain} and are logged and forwarded.` : 'Reply domain set, but the webhook secret is missing.') : 'Off: journalists’ replies go straight to your inbox and are logged by hand.', ['RELAY_REPLY_DOMAIN', 'RESEND_WEBHOOK_SECRET', 'RELAY_REPLY_FORWARD_TO']),
      item('voice', 'Interview voice', voice.provider === 'elevenlabs' ? 'ok' : 'off', voice.provider === 'elevenlabs' ? `ElevenLabs · ${voice.voice}` : 'Off: interview questions are shown as text.', ['ELEVENLABS_API_KEY', 'RELAY_TTS_VOICE_ID']),
      item('lookup', 'Address lookup service', apolloEnabled() ? 'ok' : 'off', apolloEnabled() ? `Apollo.io · up to ${apolloCap()} lookups per campaign, ${Math.max(0, Number(process.env.RELAY_HARVEST_APOLLO_MAX ?? 10))} per daily run` : 'Not connected: only addresses outlets publish are used.', ['APOLLO_API_KEY', 'RELAY_APOLLO_MAX_PER_CAMPAIGN', 'RELAY_HARVEST_APOLLO_MAX']),
      item('research', 'Daily research', harvestEnabled() ? 'ok' : 'off', harvestEnabled() ? `Runs daily at ${String(process.env.RELAY_HARVEST_HOUR_UTC ?? 2).padStart(2, '0')}:00 UTC, up to ${process.env.RELAY_HARVEST_MINUTES || 45} minutes` : 'Off on this server.', ['RELAY_HARVEST', 'RELAY_HARVEST_HOUR_UTC', 'RELAY_HARVEST_MINUTES', 'RELAY_HARVEST_TARGET']),
      item('discovery', 'News discovery', process.env.RELAY_OFFLINE === '1' ? 'warning' : 'ok', process.env.RELAY_OFFLINE === '1' ? 'Offline mode: no live news search.' : 'GDELT and Google News', ['RELAY_OFFLINE']),
      item('signin', 'Sign-in', !auth.authRequired() ? 'info' : auth.googleConfigured() || auth.emailConfigured() ? 'ok' : 'critical', !auth.authRequired() ? 'Single-user mode (accounts are off on this server).' : [auth.googleConfigured() ? 'Google' : null, auth.emailConfigured() ? 'email code' : null].filter(Boolean).join(' and ') + (process.env.RELAY_ALLOWED_EMAILS ? ` · sign-ups limited to ${process.env.RELAY_ALLOWED_EMAILS}` : ' · open sign-up'), ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'RELAY_ALLOWED_EMAILS', 'RELAY_OWNER_EMAIL', 'RELAY_ADMIN_EMAILS']),
      item('plan', 'Plan', 'info', `${plan.label || plan.id} plan`, ['RELAY_PLAN']),
    ],
    server: { uptimeHours: Math.round(process.uptime() / 360) / 10, memoryMb: Math.round(mem.rss / 1e6), heapMb: Math.round(mem.heapUsed / 1e6), node: process.version },
  };
}

export function researchOverview() {
  const st = loadState();
  return {
    runs: (st.runs || []).slice(0, 30).map((r) => ({
      startedAt: r.startedAt, finishedAt: r.finishedAt, interrupted: Boolean(r.interrupted), tasks: r.tasks, verifiedGained: r.verifiedGained,
      minutes: r.startedAt && r.finishedAt ? Math.round((new Date(r.finishedAt) - new Date(r.startedAt)) / 6000) / 10 : null,
      log: (r.log || []).map((x) => ({ category: x.category, zone: x.zone, outlets: x.outlets || 0, reporters: x.reporters || 0, withEmail: x.withEmail || 0, withEvidence: x.withEvidence || 0, lookups: x.apollo || 0, note: x.error || x.note || x.skipped || '', error: Boolean(x.error) })),
    })),
  };
}

// What needs attention, most important first; each item says what to do.
function attention(db, sys, users) {
  const out = [];
  const add = (level, title, detail, action) => out.push({ level, title, detail, action });
  const R = db.research, J = db.journalists, cov = db.coverage;
  const fresh = listInquiries().filter((q) => q.status === 'new');
  if (fresh.length) add('warning', `${fresh.length} new inquir${fresh.length === 1 ? 'y' : 'ies'} from the About page`, `Latest: ${fresh[0].name}${fresh[0].company ? `, ${fresh[0].company}` : ''}.`, { label: 'Read', href: '#/admin/inquiries' });
  for (const i of sys.items) if (i.state === 'critical') add('critical', `${i.name}: not working`, i.detail, { label: 'See System', href: '#/admin/system' });
  if (R.lastRun?.interrupted) add('warning', 'The last research run was interrupted', 'A restart stopped it part-way. The next run picks up where it left off.', { label: 'Run now', op: 'run' });
  else if (R.enabled && R.lastRun && !since(R.lastRun.startedAt, 1.6)) add('warning', 'Daily research hasn’t run in over a day', `Last run ${String(R.lastRun.startedAt).slice(0, 16).replace('T', ' ')} UTC.`, { label: 'Run now', op: 'run' });
  if (!R.lastRun) add('info', 'Daily research hasn’t run yet', 'Start the first run to begin filling the database.', { label: 'Run now', op: 'run' });
  const gaps = cov.rows.map((r) => ({ r, gap: Math.max(0, cov.target - r.us) + Math.max(0, cov.target - r.eu) })).filter((x) => x.gap > 0).sort((a, b) => b.gap - a.gap);
  if (gaps.length) add('info', `${gaps.length} of ${cov.rows.length} categories are below ${cov.target} US + ${cov.target} EU`, `Furthest behind: ${gaps.slice(0, 3).map(({ r }) => `${r.label} (US ${r.us}, EU ${r.eu})`).join('; ')}.`, { label: 'View coverage', href: '#/admin/coverage' });
  if (J.total && J.noAddress / J.total > 0.4 && !db.emailService.connected) add('info', `${J.noAddress} researched journalists have no address yet`, 'Connecting the address lookup service fills addresses that outlets don’t publish.', { label: 'See System', href: '#/admin/system' });
  if (J.needRecheck) add('info', `${J.needRecheck} addresses were last checked over a year ago`, 'They’re left out of verified counts until research sees them again.', null);
  for (const i of sys.items) if (i.state === 'warning') add('warning', i.name, i.detail, { label: 'See System', href: '#/admin/system' });
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

export function adminOverview() {
  const db = databaseStatus();
  const sys = systemOverview();
  const users = usersOverview();
  const js = loadJournalists();
  const cov = db.coverage;
  const progress = cov.rows.length ? Math.round((cov.rows.reduce((n, r) => n + Math.min(r.us, cov.target) + Math.min(r.eu, cov.target), 0) / (cov.rows.length * cov.target * 2)) * 100) : 0;
  const totals = users.rows.reduce((t, u) => ({ campaigns: t.campaigns + u.campaigns, live: t.live + u.live, pitches30d: t.pitches30d + u.pitches30d, replies30d: t.replies30d + u.replies30d }), users.legacy || { campaigns: 0, live: 0, pitches30d: 0, replies30d: 0 });
  return { db, journalists: ratingStats(), growth: growth(js), progress, users: { total: users.total, active7d: users.active7d, accounts: users.accounts }, campaigns: totals, attention: attention(db, sys, users), inquiriesNew: listInquiries().filter((q) => q.status === 'new').length, generatedAt: new Date().toISOString() };
}
