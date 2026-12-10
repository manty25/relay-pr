// Who a pitch comes from. The app always does the sending, so journalists' settings, caps and opt-outs are applied
// to every pitch. The From line, though, is the user's:
//   own  — their own domain, verified in the app (it's added to the app's Resend account and checked by DNS);
//   via  — until then, "Jane Smith via the app <jane.smith@pitch.example>", replies straight to them;
//   none — neither is possible (no verified domain, and the administrator hasn't set up a pitch domain).
// The administrator's account keeps sending from any domain verified in Resend, as before.
import { userFile, readJson, writeJson, globalFile, currentUser } from '../store.js';
import { authRequired, ownerId } from '../auth.js';
import { brandName } from '../brand.js';
import { emailProvider } from './email.js';

const MINE = () => userFile('sending.json');
const REGISTRY = () => globalFile('sending-domains.json'); // domain → { uid, id }: one account per domain
const isEmail = (e) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(e || '').trim());
export const cleanDomain = (d) => String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/>].*$/, '').replace(/^.*@/, '');
const validDomain = (d) => /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(d);

// The app's own sending domain for the "via" fallback: RELAY_PITCH_DOMAIN, or the domain of RELAY_AUTH_FROM.
export const pitchDomain = () => cleanDomain(process.env.RELAY_PITCH_DOMAIN || String(process.env.RELAY_AUTH_FROM || '').split('@')[1] || '');
export const ownerContext = () => !authRequired() || !currentUser() || currentUser() === ownerId();
export const sendingState = () => readJson(MINE(), { domain: '', id: '', status: '', records: [], checkedAt: '', error: '' });

async function resend(method, path, body, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(`https://api.resend.com${path}`, { method, headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json', accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = String(data.message || data.name || `Resend responded ${res.status}`);
    const err = new Error(/restricted/i.test(`${data.name} ${msg}`) ? 'The Resend key can only send email. Give it full access (Resend → API Keys) so the app can add domains.' : msg);
    err.status = res.status; throw err;
  }
  return data;
}
const tidyRecords = (rs) => (rs || []).map((r) => ({ type: r.type || r.record || '', name: r.name || '', value: r.value || '', priority: r.priority ?? null, status: r.status || '' }));
const save = (s) => { writeJson(MINE(), s); return s; };

// Add the user's domain to the app's Resend account and return the DNS records they need to add.
export async function addDomain(input, { fetchImpl } = {}) {
  if (emailProvider() !== 'resend') throw Object.assign(new Error('Sending from your own domain needs the Resend email service, which isn’t connected.'), { status: 400 });
  const domain = cleanDomain(input);
  if (!validDomain(domain)) throw Object.assign(new Error('Enter a domain like yourcompany.com.'), { status: 400 });
  if (domain === pitchDomain()) throw Object.assign(new Error(`That’s ${brandName()}’s own sending domain.`), { status: 400 });
  const reg = readJson(REGISTRY(), {});
  const uid = currentUser() || '_';
  if (reg[domain] && reg[domain].uid !== uid) throw Object.assign(new Error(`${domain} is already set up by another account. If it’s yours, contact us.`), { status: 409 });
  let d;
  try { d = await resend('POST', '/domains', { name: domain }, fetchImpl); }
  catch (e) {
    // Already in the account (added before, or verified by the administrator): use that record.
    if (![403, 409, 422].includes(e.status)) throw e;
    const list = await resend('GET', '/domains', null, fetchImpl);
    const found = (list.data || []).find((x) => x.name === domain);
    if (!found) throw e;
    d = await resend('GET', `/domains/${found.id}`, null, fetchImpl);
  }
  reg[domain] = { uid, id: d.id, at: new Date().toISOString() };
  writeJson(REGISTRY(), reg);
  return save({ domain, id: d.id, status: d.status || 'not_started', records: tidyRecords(d.records), checkedAt: new Date().toISOString(), error: '' });
}

// Ask Resend to check the DNS records now, then read the result.
export async function checkDomain({ fetchImpl } = {}) {
  const s = sendingState();
  if (!s.id) throw Object.assign(new Error('Add your domain first.'), { status: 400 });
  try { await resend('POST', `/domains/${s.id}/verify`, null, fetchImpl); } catch (e) { if (e.status !== 409 && e.status !== 422) throw e; }
  const d = await resend('GET', `/domains/${s.id}`, null, fetchImpl);
  return save({ ...s, status: d.status || s.status, records: tidyRecords(d.records).length ? tidyRecords(d.records) : s.records, checkedAt: new Date().toISOString(), error: d.status === 'failed' ? 'Resend couldn’t find the records. Check them at your DNS provider and try again in a few minutes.' : '' });
}

export function removeDomain() {
  const s = sendingState();
  const reg = readJson(REGISTRY(), {});
  if (s.domain && reg[s.domain]?.uid === (currentUser() || '_')) { delete reg[s.domain]; writeJson(REGISTRY(), reg); }
  return save({ domain: '', id: '', status: '', records: [], checkedAt: '', error: '' });
}

const localFor = (name) => String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 40) || 'pitch';

// How this campaign's pitches will go out, and where replies go.
export function senderFor(c) {
  const b = c.brief || {};
  const email = String(b.sender?.email || '').trim().toLowerCase();
  const name = String(b.sender?.name || b.contact?.name || b.org || '').trim() || brandName();
  const replyTo = isEmail(b.contact?.email) ? String(b.contact.email).trim() : isEmail(email) ? email : '';
  const domain = email.split('@')[1] || '';
  // The administrator manages the Resend account directly: any domain verified there works, as before.
  if (ownerContext() && isEmail(email)) return { mode: 'own', from: `${name} <${email}>`, address: email, replyTo };
  const mine = sendingState();
  if (isEmail(email) && mine.domain === domain && mine.status === 'verified') return { mode: 'own', from: `${name} <${email}>`, address: email, replyTo };
  const pd = pitchDomain();
  if (pd) {
    const address = `${localFor(name)}@${pd}`;
    return { mode: 'via', from: `${name} via ${brandName()} <${address}>`, address, replyTo, domain, reason: domain ? `${domain} isn’t verified for your account yet` : 'no sender address yet' };
  }
  return { mode: 'none', from: '', address: '', replyTo, domain, reason: isEmail(email) ? `${domain} isn’t verified for your account, and the ${brandName()} sending address isn’t set up` : 'add a sender address' };
}
