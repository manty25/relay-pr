// Automatic reply handling (Resend inbound).
// Each pitch carries a unique Reply-To on a reply subdomain (r-<token>@replies.example.com). Resend receives the
// journalist's reply and calls /webhooks/resend; Relay verifies the signature, fetches the message, sorts it,
// logs it on the right journalist (opt-outs honoured, follow-ups stopped) and forwards it to your inbox.
import crypto from 'node:crypto';
import { readJson, writeJson, globalFile, saveCampaign, audit, currentUser, runAsUser } from '../store.js';
import { isEmail } from '../util.js';
import { deliver } from './email.js';
import { B } from '../brand.js';

export const replyDomain = () => String(process.env.RELAY_REPLY_DOMAIN || '').trim().toLowerCase().replace(/^@/, '');
export const webhookSecret = () => String(process.env.RESEND_WEBHOOK_SECRET || '').trim();
export const inboundEnabled = () => Boolean(replyDomain() && process.env.RESEND_API_KEY);
export function inboundStatus() {
  return { enabled: inboundEnabled(), domain: replyDomain(), webhookSecret: Boolean(webhookSecret()), forwardTo: process.env.RELAY_REPLY_FORWARD_TO || '' };
}

const INDEX = () => globalFile('replies/index.json');
const loadIndex = () => readJson(INDEX(), { tokens: {}, processed: {} });

// The Reply-To for one journalist in one campaign (stable: the same token every time).
export function replyAddressFor(c, targetId) {
  const domain = replyDomain();
  if (!domain || !targetId) return '';
  const idx = loadIndex();
  let token = Object.entries(idx.tokens).find(([, v]) => v.campaignId === c.id && v.targetId === targetId)?.[0];
  if (!token) {
    token = crypto.randomBytes(8).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10).padEnd(10, '0');
    idx.tokens[token] = { campaignId: c.id, targetId, uid: currentUser(), at: new Date().toISOString() };
    writeJson(INDEX(), idx);
  }
  return `r-${token}@${domain}`;
}

// Svix-style signature check (what Resend uses): HMAC-SHA256 over "<id>.<timestamp>.<raw body>" with the
// base64 key after "whsec_"; the header holds one or more "v1,<base64 signature>" values. 5-minute tolerance.
export function verifyWebhook(rawBody, headers, secret = webhookSecret(), now = Date.now()) {
  const id = headers['svix-id'], ts = headers['svix-timestamp'], sig = headers['svix-signature'];
  if (!secret || !id || !ts || !sig) return false;
  if (!/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300) return false;
  let key;
  try { key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64'); } catch { return false; }
  const expected = Buffer.from(crypto.createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest('base64'));
  return String(sig).split(' ').some((part) => {
    const [v, s] = part.split(',');
    const got = Buffer.from(s || '');
    return v === 'v1' && got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

const addrOf = (s) => (String(s).match(/<([^>]+)>/)?.[1] || String(s)).trim().toLowerCase();

// The reply without the quoted pitch underneath it.
export function stripQuoted(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const l of lines) {
    if (/^\s*>/.test(l)) break;
    if (/^On .{4,200}wrote:\s*$/i.test(l.trim()) || /^-{2,}\s*Original Message\s*-{2,}/i.test(l.trim()) || /^From:\s.+/i.test(l.trim()) && out.length) break;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Without Claude: plain keyword rules, most specific first.
export function classifyOffline(text, subject = '') {
  const t = `${subject}\n${text}`.toLowerCase();
  if (/out of (the )?office|on (annual )?leave|automatic reply|auto-?reply|away until|limited access to email|on vacation/.test(t)) return 'auto_reply';
  if (/unsubscribe|remove me|take me off|stop (emailing|sending)|don'?t (contact|email) me|do not (contact|email)/.test(t)) return 'opt_out';
  if (/not my beat|don'?t cover|do not cover|no longer (cover|at|with)|wrong person|not the right (person|reporter)|left (the|this) (paper|publication)/.test(t)) return 'not_my_beat';
  if (/\bpass\b|not (a fit|for us|interested)|no thanks|we'?ll pass|not something we|decline/.test(t)) return 'declined';
  if (/interested|happy to|would love|let'?s (talk|chat|set)|send (me|over)|can (we|i) (talk|speak|interview)|available (for|to)|set up (a )?(call|time)|embargo works|count me in|sounds (good|great)/.test(t)) return 'interested';
  if (/\?/.test(text)) return 'question';
  return 'other';
}

export const KIND_LABEL = { interested: 'Interested', declined: 'Declined', question: 'Question', not_my_beat: 'Not my beat', opt_out: 'Opt-out', auto_reply: 'Out of office', other: 'Replied' };

async function fetchReceived(emailId, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, { headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, accept: 'application/json' } });
  if (!res.ok) throw new Error(`Resend responded ${res.status} fetching the reply`);
  return res.json();
}
const htmlToText = (html) => String(html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();

// Handles one verified webhook event. Dependencies are injectable for tests.
export async function handleInbound(event, { loadCampaign, logReply, classify = null, fetchImpl, send = deliver } = {}) {
  if (event?.type !== 'email.received') return { ignored: `event ${event?.type || 'unknown'}` };
  const d = event.data || {};
  const emailId = d.email_id || d.id;
  const idx = loadIndex();
  if (emailId && idx.processed[emailId]) return { duplicate: true };
  const domain = replyDomain();
  const tokens = [...(d.to || []), ...(d.cc || [])].map(addrOf).map((a) => a.match(new RegExp(`^r-([a-z0-9]{6,20})@${domain.replace(/[.]/g, '\\.')}$`))?.[1]).filter(Boolean);
  const hit = tokens.map((t) => idx.tokens[t]).find(Boolean);
  if (!hit) return { ignored: 'not addressed to a Relay reply address' };
  // The campaign belongs to the account that sent the pitch.
  return runAsUser(hit.uid || null, () => logInbound(event, d, emailId, hit, { loadCampaign, logReply, classify, fetchImpl, send }));
}

async function logInbound(event, d, emailId, hit, { loadCampaign, logReply, classify, fetchImpl, send }) {
  const c = loadCampaign(hit.campaignId);
  if (!c) return { ignored: 'campaign no longer exists' };
  const t = c.targets.find((x) => x.id === hit.targetId);

  let content = {};
  try { content = emailId ? await fetchReceived(emailId, fetchImpl) : {}; } catch (e) { content = { error: e.message }; }
  const from = addrOf(content.from || d.from || '');
  const subject = String(content.subject || d.subject || '');
  const full = String(content.text || '') || htmlToText(content.html);
  const body = stripQuoted(full) || full.slice(0, 2000);

  let kind = classifyOffline(body, subject), summary = '', by = 'rules';
  if (classify && body) { try { const r = await classify({ text: body, subject, outlet: t?.outlet || '' }); if (KIND_LABEL[r.kind]) { kind = r.kind; summary = r.summary || ''; by = 'claude'; } } catch { /* rules already set */ } }

  const message = { from, subject, text: body.slice(0, 4000), emailId: emailId || '', receivedAt: d.created_at || event.created_at || new Date().toISOString(), classifiedBy: by };
  let ev;
  if (kind === 'auto_reply') {
    // An out-of-office isn't a reply: follow-ups still go out.
    ev = { type: 'auto_reply', targetId: hit.targetId, outlet: t?.outlet || '', at: new Date().toISOString(), auto: true, message };
    c.events.push(ev);
  } else {
    ev = logReply(c, { targetId: hit.targetId, kind, note: summary || body.replace(/\s+/g, ' ').slice(0, 280) });
    Object.assign(ev, { auto: true, message });
  }
  saveCampaign(c);
  const idx = loadIndex();
  idx.processed[emailId || `${hit.targetId}:${Date.now()}`] = { campaignId: c.id, at: new Date().toISOString() };
  writeJson(INDEX(), idx);

  // Forward to your inbox; replying to the forward goes straight to the journalist.
  const forwardTo = [process.env.RELAY_REPLY_FORWARD_TO, c.brief.contact?.email, c.brief.sender?.email].find((x) => isEmail(x || '') && !/\[TK/.test(x));
  const sender = c.brief.sender?.email;
  let forwarded = false, forwardError = '';
  if (forwardTo && isEmail(sender || '')) {
    try {
      await send('resend', {
        from: B`${t?.name || from} via Relay <${sender}>`, to: forwardTo, replyTo: isEmail(from) ? from : undefined,
        subject: `[${KIND_LABEL[kind]}] ${subject || `Reply from ${t?.name || from}`}`,
        text: `${t?.name || from} (${t?.outlet || 'unknown outlet'}) replied to “${c.name}”.\nRelay logged it as: ${KIND_LABEL[kind]}${summary ? ` — ${summary}` : ''}.\nReply to this email to answer them directly.\n\n— Their message —\nFrom: ${from}\nSubject: ${subject}\n\n${full.slice(0, 20000)}`,
      });
      forwarded = true;
    } catch (e) { forwardError = e.message; }
  }
  ev.forwarded = forwarded; if (forwardError) ev.forwardError = forwardError;
  saveCampaign(c);
  audit({ campaignId: c.id, channel: 'email', action: 'reply-received', kind, forwarded, error: forwardError || content.error || undefined });
  return { logged: true, campaignId: c.id, targetId: hit.targetId, kind, forwarded };
}
