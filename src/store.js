// Tiny JSON-file store. Atomic writes; one directory per campaign.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';

const here = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(here, '..');

export function dataDir() {
  return path.resolve(process.env.RELAY_DATA_DIR || path.join(APP_ROOT, 'data'));
}

export function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); return p; }

// Accounts: each request (and the background work it starts) runs as one user. Their campaigns, contact list
// and audit log live under users/<id>/; the research directory, caches, suppression and pitch history are shared.
// Without a user (local single-user mode) everything lives at the top of the data directory, as before.
const scope = new AsyncLocalStorage();
export const runAsUser = (uid, fn) => scope.run({ uid: uid || null }, fn);
export const currentUser = () => scope.getStore()?.uid || null;
export const userRoot = (uid = currentUser()) => (uid ? path.join(dataDir(), 'users', uid) : dataDir());
export const userFile = (name) => path.join(userRoot(), name);
export function listUserIds() {
  const dir = path.join(dataDir(), 'users');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^u_[a-z0-9]+$/i.test(x)) : [];
}

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function writeText(file, text) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, text);
  return file;
}

export const campaignDir = (cid) => path.join(userRoot(), 'campaigns', cid);
export const campaignFile = (cid) => path.join(campaignDir(cid), 'campaign.json');

export function saveCampaign(c) {
  // Replies logged by the inbound webhook while this copy was in memory (e.g. during a send run) are kept.
  const prev = readJson(campaignFile(c.id), null);
  if (prev?.events?.length && Array.isArray(c.events)) {
    const have = new Set(c.events.map((e) => e.message?.emailId).filter(Boolean));
    for (const e of prev.events) if (e.message?.emailId && !have.has(e.message.emailId)) { c.events.push(e); have.add(e.message.emailId); }
  }
  // Same for reporters tailored in the background while this copy was being edited.
  const pt = prev?.tailoring?.byTarget;
  if (pt && c.tailoring !== undefined) {
    c.tailoring ||= { byTarget: {} };
    c.tailoring.byTarget ||= {};
    for (const [tid, r] of Object.entries(pt)) if (!c.tailoring.byTarget[tid] || String(r.at) > String(c.tailoring.byTarget[tid].at)) c.tailoring.byTarget[tid] = r;
  } else if (pt && !c.tailoring) c.tailoring = prev.tailoring;
  c.updatedAt = new Date().toISOString();
  writeJson(campaignFile(c.id), c);
  return c;
}

export function loadCampaign(cid) {
  if (!/^[a-z0-9_-]+$/i.test(cid)) return null;
  return readJson(campaignFile(cid), null);
}

export function listCampaigns() {
  const dir = path.join(userRoot(), 'campaigns');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .map((cid) => readJson(path.join(dir, cid, 'campaign.json'), null))
    .filter(Boolean)
    .map((c) => ({
      id: c.id, name: c.name, org: c.brief?.org, status: c.status, mode: c.mode, topic: c.analysis?.topic?.label,
      createdAt: c.createdAt, updatedAt: c.updatedAt, test: c.mode === 'test',
      launchedAt: c.launchedAt || '', approvedAt: c.approvedAt || '', testEmailOk: Boolean(c.compliance?.testEmail?.ok), example: Boolean(c.example),
    }))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export function deleteCampaign(cid) {
  if (!/^[a-z0-9_-]+$/i.test(cid)) return false;
  fs.rmSync(campaignDir(cid), { recursive: true, force: true });
  return true;
}

// Append-only audit log of outbound actions (OP-8). Never contains secrets (OP-10).
export function audit(entry) {
  const file = path.join(ensureDir(userRoot()), 'audit.log');
  fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

export function readAudit(filter = () => true, limit = 500) {
  const file = path.join(userRoot(), 'audit.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((x) => x && filter(x)).slice(-limit);
}

export const globalFile = (name) => path.join(dataDir(), name);
