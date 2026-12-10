// Email delivery. Providers: outbox (default, local files), resend, postmark, sendgrid.
// Test mode always writes to the outbox; if RELAY_TEST_INBOX is set and a provider is configured,
// a copy goes to that inbox only, with the intended recipient in the subject (DS-3, OP-1).
// Plain text only, no attachments, no tracking pixel (PT-6, PT-9, OP-13). Idempotent (OP-9).
import path from 'node:path';
import fs from 'node:fs';
import { campaignDir, writeText, audit, readJson, writeJson } from '../store.js';
import { hash, isEmail } from '../util.js';
import { inboundEnabled, replyAddressFor } from './inbound.js';
import { B } from '../brand.js';
import { senderFor } from './sending.js';

const KEYS = { resend: 'RESEND_API_KEY', postmark: 'POSTMARK_TOKEN', sendgrid: 'SENDGRID_API_KEY' };
// Which provider keys are set (names only, never values).
export const emailKeysPresent = () => Object.entries(KEYS).filter(([, k]) => process.env[k]).map(([p]) => p);

// RELAY_EMAIL_PROVIDER picks the provider; without it, a single provider key is enough on its own.
export function emailProvider() {
  const p = (process.env.RELAY_EMAIL_PROVIDER || '').toLowerCase();
  if (p === 'outbox') return 'outbox';
  if (KEYS[p]) return process.env[KEYS[p]] ? p : 'outbox';
  const present = emailKeysPresent();
  return present.length === 1 ? present[0] : 'outbox';
}

function eml({ from, to, subject, text, headers = {} }) {
  const h = {
    From: from, To: to, Subject: subject, Date: new Date().toUTCString(), 'MIME-Version': '1.0',
    'Content-Type': 'text/plain; charset=utf-8', 'Content-Transfer-Encoding': '8bit', ...headers,
  };
  return Object.entries(h).map(([k, v]) => `${k}: ${String(v).replace(/[\r\n]+/g, ' ')}`).join('\r\n') + '\r\n\r\n' + text.replace(/\r?\n/g, '\r\n');
}

async function postJson(url, body, headers) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${url.split('/')[2]} responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json().catch(() => ({}));
}

export async function deliver(provider, msg) {
  const { from, to, subject, text, replyTo, listUnsubscribe } = msg;
  const extra = listUnsubscribe ? { 'List-Unsubscribe': `<mailto:${listUnsubscribe}?subject=unsubscribe>` } : {};
  if (provider === 'resend') {
    return postJson('https://api.resend.com/emails', { from, to: [to], subject, text, reply_to: replyTo, headers: extra }, { authorization: `Bearer ${process.env.RESEND_API_KEY}` });
  }
  if (provider === 'postmark') {
    return postJson('https://api.postmarkapp.com/email', { From: from, To: to, Subject: subject, TextBody: text, ReplyTo: replyTo, MessageStream: 'outbound', TrackOpens: false, Headers: Object.entries(extra).map(([Name, Value]) => ({ Name, Value })) }, { 'X-Postmark-Server-Token': process.env.POSTMARK_TOKEN, accept: 'application/json' });
  }
  if (provider === 'sendgrid') {
    return postJson('https://api.sendgrid.com/v3/mail/send', {
      personalizations: [{ to: [{ email: to }] }], from: { email: from.replace(/^.*<|>$/g, '') || from, name: from.replace(/\s*<.*$/, '') }, reply_to: replyTo ? { email: replyTo } : undefined,
      subject, content: [{ type: 'text/plain', value: text }], headers: extra, tracking_settings: { open_tracking: { enable: false }, click_tracking: { enable: false } },
    }, { authorization: `Bearer ${process.env.SENDGRID_API_KEY}` });
  }
  throw new Error(`Unknown provider ${provider}`);
}

// Sends one message. Returns a delivery record.
export async function sendEmail(campaign, message) {
  const { to, subject, text, key } = message;
  const sentFile = path.join(campaignDir(campaign.id), 'sent-keys.json');
  const sent = readJson(sentFile, {});
  const idem = hash(`${campaign.id}:${key}`);
  if (sent[idem]) return { ...sent[idem], duplicate: true };

  const brief = campaign.brief;
  const provider = emailProvider();
  // From: the user's own verified domain, or "Name via the app" until they've verified it (sending.js).
  const who = senderFor(campaign);
  const fromAddr = who.address || brief.sender.email || process.env.RELAY_FROM_EMAIL || 'relay@localhost';
  const from = who.from || `${brief.sender.name || brief.contact.name} <${fromAddr}>`;
  if (campaign.mode === 'live' && provider !== 'outbox' && who.mode === 'none') {
    const record = { key, to, subject, mode: campaign.mode, provider: 'not sent', at: new Date().toISOString(), error: `No sending address: ${who.reason}.` };
    audit({ campaignId: campaign.id, channel: 'email', mode: campaign.mode, to, subject, provider: 'not sent', error: record.error });
    return record;
  }
  // Replies: a per-journalist address on the reply subdomain when automatic reply logging is set up (Resend
  // inbound); otherwise the user's own address, so replies land in their inbox either way.
  const auto = provider === 'resend' && inboundEnabled() && message.targetId ? replyAddressFor(campaign, message.targetId) : '';
  const replyTo = auto || who.replyTo || undefined;
  const base = { from, to, subject, text, replyTo, listUnsubscribe: replyTo || fromAddr };
  const outboxPath = path.join(campaignDir(campaign.id), 'outbox', 'email', `${String(Date.now()).slice(-9)}-${idem}.eml`);
  writeText(outboxPath, eml({ ...base, headers: { 'X-Relay-Mode': campaign.mode, 'X-Relay-Key': key } }));

  let delivered = 'outbox', error = null, deliveredTo = null;
  try {
    if (campaign.mode === 'live' && provider !== 'outbox') {
      await deliver(provider, base); delivered = provider; deliveredTo = to;
    } else if (campaign.mode === 'test' && provider !== 'outbox' && isEmail(process.env.RELAY_TEST_INBOX)) {
      await deliver(provider, { ...base, to: process.env.RELAY_TEST_INBOX, subject: `[TEST → ${to}] ${subject}` });
      delivered = `${provider} (test inbox)`; deliveredTo = process.env.RELAY_TEST_INBOX;
    }
  } catch (e) { error = e.message; }

  const record = { key, to, subject, mode: campaign.mode, provider: delivered, deliveredTo, outbox: path.relative(campaignDir(campaign.id), outboxPath), at: new Date().toISOString(), error };
  if (!error) { sent[idem] = record; writeJson(sentFile, sent); }
  audit({ campaignId: campaign.id, channel: 'email', mode: campaign.mode, to, subject, provider: delivered, error });
  return record;
}

export function outboxFiles(cid) {
  const dir = path.join(campaignDir(cid), 'outbox');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const sub of fs.readdirSync(dir)) for (const f of fs.readdirSync(path.join(dir, sub))) out.push(`${sub}/${f}`);
  return out.sort();
}

// "Send me a test email": one real message through the connected provider, from this campaign's sender,
// to an address the user names. Proves the sender domain is verified before any journalist is contacted.
export async function sendTestEmail(campaign, to) {
  const provider = emailProvider();
  const b = campaign.brief;
  const from = String(b.sender.email || '').trim().toLowerCase();
  const at = new Date().toISOString();
  const fail = (error, hint = '') => ({ ok: false, provider, from, to, at, error, hint });
  if (provider === 'outbox') return fail('No email service is connected.', 'Add RESEND_API_KEY in your Render Environment tab (RELAY_EMAIL_PROVIDER=resend is optional), then redeploy.');
  if (!isEmail(from)) return fail('Set a sender email first.');
  if (!isEmail(to)) return fail('Enter the address to send the test to.');
  const who = senderFor(campaign);
  if (who.mode === 'none') return fail(`No sending address: ${who.reason}.`, `Verify ${who.domain || 'your domain'} under “Send from your own domain” on this page.`);
  const pitch = (campaign.assets?.pitches || [])[0];
  const subject = B`[Relay test] ${pitch?.subject || campaign.name}`;
  const replyTo = who.replyTo || from;
  const text = B`This is a test from Relay. It was sent through ${provider} as “${who.from}”, exactly as pitches will be.\nCheck that it arrived in your inbox (not spam), and that replying goes to ${replyTo}.\n\n— Sample pitch —\n\n${pitch?.body || '(No pitch yet.)'}`;
  try {
    await deliver(provider, { from: who.from, to, subject, text, replyTo, listUnsubscribe: replyTo });
  } catch (e) {
    const msg = String(e.message || e);
    const domain = who.address.split('@')[1];
    const hint = /domain|verif|not allowed|testing emails|own email/i.test(msg) ? `Verify ${domain} in ${provider} (Domains → add the DNS records it shows), wait for it to say Verified, then try again.`
      : /401|403|api key|unauthor/i.test(msg) ? `The ${provider} key was refused. Check the key in your Render Environment tab.` : '';
    audit({ campaignId: campaign.id, channel: 'email', mode: 'test-email', to, provider, error: msg });
    return fail(msg, hint);
  }
  audit({ campaignId: campaign.id, channel: 'email', mode: 'test-email', to, provider, sentAs: who.from });
  return { ok: true, provider, from, to, at, sentAs: who.from, sending: who.mode };
}

// Connection check without sending anything: is the key accepted, and which sending domains are verified?
export async function checkEmailConnection({ fetchImpl = globalThis.fetch } = {}) {
  const provider = emailProvider();
  const at = new Date().toISOString();
  if (provider === 'outbox') {
    const named = (process.env.RELAY_EMAIL_PROVIDER || '').toLowerCase();
    const present = emailKeysPresent();
    const error = named === 'outbox' ? 'RELAY_EMAIL_PROVIDER is set to "outbox", so email is switched off.'
      : KEYS[named] ? `RELAY_EMAIL_PROVIDER is "${named}" but ${KEYS[named]} is not set.`
      : named ? `RELAY_EMAIL_PROVIDER "${named}" isn't one of resend, postmark or sendgrid.`
      : present.length > 1 ? `Keys for ${present.join(' and ')} are both set: set RELAY_EMAIL_PROVIDER to choose one.`
      : 'No email key is set: add RESEND_API_KEY (or POSTMARK_TOKEN / SENDGRID_API_KEY) in the Render Environment tab.';
    return { provider, ok: false, at, keysPresent: present, error };
  }
  const get = async (url, headers) => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
    try { const res = await fetchImpl(url, { headers: { accept: 'application/json', ...headers }, signal: ctl.signal }); return { status: res.status, body: await res.json().catch(() => ({})) }; }
    catch (e) { return { status: 0, body: { message: e.name === 'AbortError' ? 'timed out' : e.message } }; } finally { clearTimeout(t); }
  };
  if (provider === 'resend') {
    const r = await get('https://api.resend.com/domains', { authorization: `Bearer ${process.env.RESEND_API_KEY}` });
    if (r.status === 200) {
      const domains = (r.body.data || []).map((d) => ({ name: d.name, status: d.status, region: d.region }));
      const verified = domains.filter((d) => d.status === 'verified');
      return { provider, ok: true, at, keyOk: true, domains,
        note: verified.length ? `Can send from ${verified.map((d) => `@${d.name}`).join(', ')}.` : domains.length ? 'No domain is verified yet — finish DNS setup in Resend → Domains.' : 'No sending domain added yet — add your work domain in Resend → Domains.' };
    }
    // A "sending access" key can send but not list domains: the key works; the domain is proven by a test email.
    if (r.status === 401 && /restricted/i.test(`${r.body.name || ''} ${r.body.message || ''}`)) return { provider, ok: true, at, keyOk: true, restricted: true, domains: null, note: 'The key works (sending-only key, so domains can’t be listed). Send a test email to confirm your domain.' };
    return { provider, ok: false, at, keyOk: r.status !== 401 && r.status !== 403 ? null : false, error: r.status ? `Resend responded ${r.status}: ${r.body.message || r.body.name || ''}`.trim() : `Couldn’t reach Resend (${r.body.message}).` };
  }
  if (provider === 'postmark') {
    const r = await get('https://api.postmarkapp.com/server', { 'X-Postmark-Server-Token': process.env.POSTMARK_TOKEN });
    return r.status === 200 ? { provider, ok: true, at, keyOk: true, note: `Server “${r.body.Name}”. Sender signatures are checked by a test email.` } : { provider, ok: false, at, keyOk: false, error: `Postmark responded ${r.status}: ${r.body.Message || ''}` };
  }
  const r = await get('https://api.sendgrid.com/v3/scopes', { authorization: `Bearer ${process.env.SENDGRID_API_KEY}` });
  const canSend = (r.body.scopes || []).includes('mail.send');
  return r.status === 200 ? { provider, ok: canSend, at, keyOk: true, note: canSend ? 'The key can send mail.' : '', error: canSend ? undefined : 'The SendGrid key lacks the mail.send permission.' } : { provider, ok: false, at, keyOk: false, error: `SendGrid responded ${r.status}` };
}
