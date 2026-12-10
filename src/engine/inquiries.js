// Inquiries from the public About page. Stored for the Admin tab (and emailed to the owner by the server).
import crypto from 'node:crypto';
import { readJson, writeJson, globalFile } from '../store.js';
import { B } from '../brand.js';

const FILE = () => globalFile('inquiries.json');
const MAX = 2000;
export const TOPICS = {
  start: 'Getting started', pricing: 'Plans and pricing', team: 'For a team or agency',
  partner: 'Partnership', press: 'Press', journalist: 'I’m a journalist', other: 'Something else',
};
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, n);
const err = (message) => Object.assign(new Error(message), { status: 400 });

export const listInquiries = () => readJson(FILE(), []);

export function addInquiry(input, { ip = '' } = {}) {
  const r = {
    name: clean(input.name, 80).replace(/\s+/g, ' '), email: clean(input.email, 160).toLowerCase(), company: clean(input.company, 100).replace(/\s+/g, ' '),
    topic: TOPICS[input.topic] ? input.topic : 'other', message: clean(input.message, 4000).replace(/\r\n?/g, '\n'),
  };
  if (!r.name) throw err('Please add your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) throw err('Please add an email address we can reply to.');
  if (r.message.length < 10) throw err('Please tell us a little more (a sentence or two).');
  const rec = { id: `q_${crypto.randomBytes(6).toString('hex')}`, ...r, status: 'new', at: new Date().toISOString(), ipHash: ip ? crypto.createHash('sha256').update(ip).digest('hex').slice(0, 12) : '' };
  writeJson(FILE(), [rec, ...listInquiries()].slice(0, MAX));
  return rec;
}

export function setInquiryStatus(id, status) {
  const all = listInquiries();
  const q = all.find((x) => x.id === id);
  if (!q) return null;
  q.status = status === 'done' ? 'done' : 'new';
  q.doneAt = q.status === 'done' ? new Date().toISOString() : '';
  writeJson(FILE(), all);
  return q;
}

export const inquiryText = (q) => `${q.name}${q.company ? ` (${q.company})` : ''} <${q.email}>\nTopic: ${TOPICS[q.topic]}\n\n${q.message}\n\n` + B`Reply to this email to answer them. All inquiries: Admin → Inquiries in Relay.`;
