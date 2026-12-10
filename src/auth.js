// Sign-in: Google, or an emailed one-time link and 6-digit code. Sessions are random tokens in an HttpOnly cookie;
// only their SHA-256 hashes are stored. Each user's campaigns and contact list live in their own space (store.js).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, readJson, writeJson, ensureDir, userRoot } from './store.js';
import { B } from './brand.js';
import { publicBase as canonicalBase } from './canonical.js';

const DAY = 86400000;
const SESSION_DAYS = 30;
const LINK_MINUTES = 15;
const COOKIE = 'relay_sid';
const FILE = (n) => path.join(dataDir(), 'auth', n);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');
const now = () => Date.now();
export const normEmail = (e) => String(e || '').trim().toLowerCase();
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;

// Accounts are required on deployments (Render sets RENDER=true) or with RELAY_AUTH=on; RELAY_AUTH=off and local
// runs keep the single-user mode.
export function authRequired() {
  const v = (process.env.RELAY_AUTH || '').toLowerCase();
  if (v === 'off') return false;
  return v === 'on' || process.env.RENDER === 'true' || Boolean(process.env.RELAY_PASSWORD);
}
export const googleConfigured = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

// ---------------------------------------------------------------- users

const loadUsers = () => readJson(FILE('users.json'), []);
const saveUsers = (u) => writeJson(FILE('users.json'), u);
export const userById = (id) => loadUsers().find((u) => u.id === id) || null;
export const listUsers = () => loadUsers();
const meta = () => readJson(FILE('meta.json'), {});

// Who may sign up: everyone, unless RELAY_ALLOWED_EMAILS lists addresses and/or @domains.
export function allowed(email) {
  const list = String(process.env.RELAY_ALLOWED_EMAILS || '').split(',').map(normEmail).filter(Boolean);
  if (!list.length) return true;
  return list.some((x) => (x.startsWith('@') ? email.endsWith(x) : email === x));
}
const ownerEmail = () => normEmail(process.env.RELAY_OWNER_EMAIL);
export function isAdmin(user) {
  if (!user) return false;
  const admins = String(process.env.RELAY_ADMIN_EMAILS || '').split(',').map(normEmail).filter(Boolean);
  return user.id === meta().ownerId || admins.includes(user.email) || (ownerEmail() && user.email === ownerEmail());
}
export const ownerId = () => meta().ownerId || null;
// Where inquiries from the About page go: RELAY_INQUIRY_TO, else the owner.
export const inquiryInbox = () => normEmail(process.env.RELAY_INQUIRY_TO) || ownerEmail() || loadUsers().find((u) => u.id === meta().ownerId)?.email || '';

export function findOrCreateUser({ email, name = '', picture = '', googleSub = '' }) {
  email = normEmail(email);
  if (!validEmail(email)) throw Object.assign(new Error('That email address doesn’t look right.'), { status: 400 });
  const users = loadUsers();
  let u = users.find((x) => (googleSub && x.googleSub === googleSub) || x.email === email);
  if (!u) {
    if (!allowed(email)) throw Object.assign(new Error('This email address isn’t allowed to sign up here.'), { status: 403 });
    u = { id: `u_${crypto.randomBytes(8).toString('hex')}`, email, name: String(name).slice(0, 80), picture: String(picture).slice(0, 500), googleSub: googleSub || '', createdAt: new Date().toISOString() };
    users.push(u);
    saveUsers(users);
    claimLegacyData(u);
  }
  if (googleSub && !u.googleSub) u.googleSub = googleSub;
  if (name && !u.name) u.name = String(name).slice(0, 80);
  if (picture) u.picture = String(picture).slice(0, 500);
  u.lastLoginAt = new Date().toISOString();
  saveUsers(users.map((x) => (x.id === u.id ? u : x)));
  return u;
}

// The data from before accounts existed (campaigns, contact list, audit log, tags on researched journalists)
// belongs to the owner: RELAY_OWNER_EMAIL, or else the first account created.
function claimLegacyData(u) {
  const m = meta();
  if (m.ownerId) return;
  if (ownerEmail() && u.email !== ownerEmail()) return;
  const root = dataDir(), dest = ensureDir(userRoot(u.id));
  const moved = [];
  for (const name of ['campaigns', 'contacts.json', 'audit.log']) {
    const from = path.join(root, name);
    if (fs.existsSync(from) && !fs.existsSync(path.join(dest, name))) { fs.renameSync(from, path.join(dest, name)); moved.push(name); }
  }
  // Your tags on researched journalists become your own overlay.
  const jfile = path.join(root, 'directory', 'journalists.json');
  const tags = {};
  for (const j of readJson(jfile, [])) if (j.tags?.length) tags[j.id] = j.tags;
  if (Object.keys(tags).length) writeJson(path.join(dest, 'people.json'), { tags, hidden: [] });
  writeJson(FILE('meta.json'), { ...m, ownerId: u.id, migratedAt: new Date().toISOString(), moved });
}

// ---------------------------------------------------------------- sessions

const loadSessions = () => readJson(FILE('sessions.json'), {});
const saveSessions = (s) => writeJson(FILE('sessions.json'), s);
export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
const secure = (req) => (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' || Boolean(req.socket?.encrypted);
const cookie = (req, value, maxAgeSec) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure(req) ? '; Secure' : ''}`;

export function createSession(req, user) {
  const sid = rand(32);
  const sessions = loadSessions();
  for (const [k, v] of Object.entries(sessions)) if (v.expiresAt < now()) delete sessions[k]; // tidy
  sessions[sha(sid)] = { uid: user.id, createdAt: now(), expiresAt: now() + SESSION_DAYS * DAY, ua: String(req.headers['user-agent'] || '').slice(0, 120) };
  saveSessions(sessions);
  return cookie(req, sid, SESSION_DAYS * 86400);
}
export function sessionUser(req) {
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  if (!sid) return null;
  const s = loadSessions()[sha(sid)];
  if (!s || s.expiresAt < now()) return null;
  return userById(s.uid);
}
export function destroySession(req) {
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  if (sid) { const s = loadSessions(); delete s[sha(sid)]; saveSessions(s); }
  return cookie(req, '', 0);
}

// ---------------------------------------------------------------- where links point

// Links in emails and the Google redirect always use the configured public address (never the request's Host
// header, which could be forged to send a sign-in link to someone else's site).
export function publicUrl(req) {
  const fixed = canonicalBase(); // your domain once it reaches this app, else Render's address
  if (fixed) return fixed.replace(/\/+$/, '');
  const host = req.headers.host || 'localhost';
  if (authRequired() && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) throw new Error('Set RELAY_PUBLIC_URL to this app’s address to enable sign-in links.');
  return `http://${host}`;
}
export const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[^\s\\]*$/.test(n) ? n : '/');

// ---------------------------------------------------------------- email link + code

const loadLogins = () => readJson(FILE('email-logins.json'), {});
const saveLogins = (l) => writeJson(FILE('email-logins.json'), l);
const recent = new Map(); // email / ip → [timestamps] (rate limits)
function limited(key, max, windowMs) {
  const t = now(), list = (recent.get(key) || []).filter((x) => t - x < windowMs);
  if (list.length >= max) return true;
  list.push(t); recent.set(key, list); return false;
}

let mailer = null; // async ({ to, subject, text }) — set by the server (Resend), replaceable in tests
export const setMailer = (fn) => { mailer = fn; };
export const emailConfigured = () => Boolean(mailer);
export const sendMail = (m) => (mailer ? mailer(m) : Promise.reject(Object.assign(new Error('Email isn’t set up on this server.'), { status: 503 })));

export async function startEmailLogin(req, { email, next = '/' }) {
  email = normEmail(email);
  if (!validEmail(email)) throw Object.assign(new Error('Enter a valid email address.'), { status: 400 });
  if (!mailer) throw Object.assign(new Error('Email sign-in isn’t set up on this server.'), { status: 503 });
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  if (limited(`e:${email}`, 3, 15 * 60000) || limited(`i:${ip}`, 12, 60 * 60000)) throw Object.assign(new Error('Too many sign-in emails. Wait a few minutes and try again.'), { status: 429 });
  // Same answer whether or not the address may sign up, so the form doesn't reveal who has an account.
  if (!allowed(email) && !loadUsers().some((u) => u.email === email)) return { sent: true };
  const token = rand(32), code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'), id = rand(9);
  const logins = loadLogins();
  for (const [k, v] of Object.entries(logins)) if (v.expiresAt < now() || v.used) delete logins[k];
  logins[id] = { email, tokenHash: sha(token), codeHash: sha(`${email}:${code}`), expiresAt: now() + LINK_MINUTES * 60000, attempts: 0, next: safeNext(next) };
  saveLogins(logins);
  const link = `${publicUrl(req)}/auth/email/link?t=${encodeURIComponent(token)}`;
  await mailer({
    to: email,
    subject: B`Your Relay sign-in code: ${code}`,
    text: B`Sign in to Relay\n\nYour code: ${code}\n\nOr open this link on this device:\n${link}\n\nThe code and link work once and expire in ${LINK_MINUTES} minutes. If you didn’t ask to sign in, ignore this email.`,
  });
  return { sent: true };
}

export function finishEmailLink(token) {
  const logins = loadLogins();
  const entry = Object.entries(logins).find(([, v]) => v.tokenHash === sha(token) && !v.used && v.expiresAt > now());
  if (!entry) return null;
  entry[1].used = true; saveLogins(logins);
  return { user: findOrCreateUser({ email: entry[1].email }), next: entry[1].next };
}

export function finishEmailCode(email, code) {
  email = normEmail(email);
  const logins = loadLogins();
  const entries = Object.entries(logins).filter(([, v]) => v.email === email && !v.used && v.expiresAt > now()).sort((a, b) => b[1].expiresAt - a[1].expiresAt);
  const [id, v] = entries[0] || [];
  if (!v) return null;
  if (v.attempts >= 5) { v.used = true; saveLogins(logins); return null; }
  if (v.codeHash !== sha(`${email}:${String(code).replace(/\D/g, '')}`)) { v.attempts++; saveLogins(logins); return null; }
  logins[id].used = true; saveLogins(logins);
  return { user: findOrCreateUser({ email }), next: v.next };
}

// ---------------------------------------------------------------- Google (OAuth 2.0 + PKCE)

const pending = new Map(); // state → { verifier, next, at }
export function googleStart(req, next = '/') {
  const state = rand(24), verifier = rand(48);
  for (const [k, v] of pending) if (now() - v.at > 10 * 60000) pending.delete(k);
  pending.set(state, { verifier, next: safeNext(next), at: now() });
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: `${publicUrl(req)}/auth/google/callback`, response_type: 'code',
    scope: 'openid email profile', state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export async function googleFinish(req, { code, state }, fetchImpl = globalThis.fetch) {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || now() - p.at > 10 * 60000) throw Object.assign(new Error('That sign-in took too long or was already used. Please try again.'), { status: 400 });
  const tok = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: `${publicUrl(req)}/auth/google/callback`, grant_type: 'authorization_code', code_verifier: p.verifier }),
  });
  if (!tok.ok) throw Object.assign(new Error('Google sign-in failed. Please try again.'), { status: 400 });
  const { access_token: accessToken } = await tok.json();
  const info = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${accessToken}` } });
  if (!info.ok) throw Object.assign(new Error('Google sign-in failed. Please try again.'), { status: 400 });
  const u = await info.json();
  if (!u.email || u.email_verified === false) throw Object.assign(new Error('Your Google account’s email address isn’t verified.'), { status: 403 });
  return { user: findOrCreateUser({ email: u.email, name: u.name, picture: u.picture, googleSub: u.sub }), next: p.next };
}

export const publicUser = (u) => (u ? { id: u.id, email: u.email, name: u.name || '', picture: u.picture || '', admin: isAdmin(u) } : null);
