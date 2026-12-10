// Intake interview (voice or typed): one question at a time, building the campaign brief from the answers.
// With Claude the interviewer adapts its questions and extracts details from free speech; without it, a fixed
// set of questions fills one field each.
import { llmAvailable, interviewTurn } from '../generate/claude.js';

export const EMPTY = { news: '', org: '', city: '', sector: '', areaName: '', launchDate: '', spokespersonName: '', spokespersonTitle: '', quote: '', facts: [], audience: '', website: '', contactName: '', contactEmail: '', about: '' };
const KEY = [['news', 'The news'], ['org', 'Organisation'], ['facts', 'Key facts'], ['audience', 'Who it’s for'], ['city', 'City'], ['spokespersonName', 'Spokesperson'], ['quote', 'Their quote'], ['launchDate', 'Announcement date'], ['website', 'Website']];

const SCRIPT = [
  ['news', 'Let’s start with the news. In a sentence or two, what are you announcing?'],
  ['org', 'What’s the name of the organisation making the announcement?'],
  ['facts', 'What are the key facts? Numbers, prices, dates, customers — as many as you like.'],
  ['audience', 'Who is it for, and why does it matter to them right now?'],
  ['city', 'Which city are you based in?'],
  ['spokesperson', 'Who will speak for you, and what’s their job title?'],
  ['quote', 'If they had one sentence to say why this matters, what would they say?'],
  ['launchDate', 'When would you like to announce it? Give a date, or say “whenever is best”.'],
  ['website', 'Last one: what’s your website?'],
];

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// Without Claude: the answer to each scripted question goes to its field, with light parsing.
function applyAnswer(brief, field, text, today) {
  const t = clean(text);
  if (!t || /^(skip|pass|no|none|not sure|don'?t know|n\/a)\.?$/i.test(t)) return;
  if (field === 'facts') brief.facts = [...brief.facts, ...t.split(/(?<=[.!?])\s+|;\s*/).map(clean).filter((x) => x.length > 3)];
  else if (field === 'spokesperson') { const m = t.match(/^(.+?)(?:,|\s+who(?:'s| is)\s+(?:our|the)?|\s+(?:our|the)\s+)\s*(.+)$/i); brief.spokespersonName = clean(m ? m[1] : t); brief.spokespersonTitle = clean(m?.[2] || '').replace(/\.$/, ''); }
  else if (field === 'website') brief.website = (t.match(/[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?/i) || [''])[0].replace(/\.$/, '').toLowerCase();
  else if (field === 'launchDate') { const d = new Date(/\d{4}/.test(t) ? t : `${t} ${today.slice(0, 4)}`); brief.launchDate = /whenever|best|any ?time|asap|soon/i.test(t) || isNaN(d) ? '' : d.toISOString().slice(0, 10); }
  else if (field === 'news' || field === 'quote') brief[field] = /[.!?]$/.test(t) ? t : `${t}.`;
  else brief[field] = t.replace(/\.$/, '');
}

const merge = (prev, next) => {
  const out = { ...EMPTY, ...prev };
  for (const k of Object.keys(EMPTY)) {
    const v = next?.[k];
    if (Array.isArray(EMPTY[k])) { if (Array.isArray(v) && v.length) out[k] = v.map(clean).filter(Boolean).slice(0, 20); }
    else if (typeof v === 'string' && v.trim()) out[k] = clean(v);
  }
  return out;
};

export function checklist(brief) {
  return KEY.map(([k, label]) => ({ key: k, label, value: Array.isArray(brief[k]) ? brief[k].join(' · ') : brief[k] || '' }));
}

// messages: [{ role: 'interviewer' | 'user', text }]
export async function interviewStep({ messages = [], brief = {} } = {}, { claude = llmAvailable() ? interviewTurn : null, today = new Date().toISOString().slice(0, 10) } = {}) {
  const msgs = messages.filter((m) => m && m.text).slice(-40).map((m) => ({ role: m.role === 'user' ? 'user' : 'interviewer', text: String(m.text).slice(0, 4000) }));
  let b = merge(EMPTY, brief);
  if (claude) {
    try {
      const r = await claude({ messages: msgs, brief: b, today });
      b = merge(b, r.brief);
      return { say: clean(r.say) || 'Anything else you’d like to add?', brief: b, done: Boolean(r.done), by: 'claude', checklist: checklist(b) };
    } catch (e) { /* fall through to the script, keeping what we have */ }
  }
  // Scripted: the last interviewer question tells us which field the last answer belongs to.
  const asked = msgs.filter((m) => m.role === 'interviewer').length;
  const last = msgs[msgs.length - 1];
  if (last?.role === 'user' && asked > 0) {
    const q = SCRIPT[Math.min(asked - 1, SCRIPT.length - 1)];
    if (/^(that'?s (it|all)|done|finished|i'?m done)\.?$/i.test(clean(last.text))) return { say: 'Great — check the form, then build the campaign.', brief: b, done: true, by: 'script', checklist: checklist(b) };
    applyAnswer(b, q[0], last.text, today);
  }
  const next = SCRIPT[asked];
  if (!next) return { say: 'Thanks — that’s everything I need. Check the form, then build the campaign.', brief: b, done: true, by: 'script', checklist: checklist(b) };
  return { say: next[1], brief: b, done: false, by: 'script', checklist: checklist(b) };
}
