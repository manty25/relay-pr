// Tailored pitching: each reporter's recent coverage, read and judged before a pitch goes out (PT-10).
// Relevance is the main reason journalists reject pitches (and block senders), so every reporter gets an honest
// fit score with evidence, their own angle and wording, and weak fits are held back.
import crypto from 'node:crypto';
import { PoliteFetcher, matchesTopic } from './research.js';
import { pageText } from './website.js';
import { readJson, writeJson, globalFile } from '../store.js';

const CACHE = () => globalFile('directory/article-text.json');
const CACHE_DAYS = 60;
const MAX_CACHE = 1500;
const EXCERPT = 1200;
const DAY = 86400000;

// Changes to the story make earlier tailoring stale.
export const storyHash = (c) => crypto.createHash('sha1').update(JSON.stringify([c.brief.news, c.brief.facts, c.writerOutput?.pitchCore?.news || ''])).digest('hex').slice(0, 12);

// A target's recent articles, newest first: their own work from research/backfill, then the campaign's discovery
// articles for their outlet (for news desks).
export function coverageOf(t, person, discoveryArticles = [], outletHeadlines = []) {
  const raw = person?.raw || {};
  const own = [...(raw.recent || []), ...(raw.recentArticles || []), ...(raw.articles || []), t.recentArticle].filter((a) => a && (a.title || a.url));
  const desk = t.demo || !own.length ? discoveryArticles.filter((a) => a.domain && t.domain && a.domain.replace(/^www\./, '').endsWith(t.domain.replace(/^www\./, '')) && a.url && !/news\.google\.com/.test(a.url)) : [];
  // A news desk with nothing else on record is judged from the outlet's own recent headlines.
  const heads = !own.length && !desk.length ? outletHeadlines.slice(0, 8).map((title) => ({ title, url: '', date: '' })) : [];
  const seen = new Set();
  return [...own, ...desk, ...heads]
    .filter((a) => { const k = a.url || a.title; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .slice(0, heads.length ? 8 : 5)
    .map((a) => ({ title: String(a.title || '').slice(0, 200), url: a.url || '', date: a.date || '' }));
}

// Reads up to `max` of the articles (cached for 60 days) and adds a short excerpt of each.
export async function readArticles(articles, fetcher, { max = 3 } = {}) {
  const cache = readJson(CACHE(), {});
  let dirty = false;
  const out = [];
  for (const a of articles) {
    let excerpt = '';
    const hit = a.url && cache[a.url];
    if (hit && Date.now() - new Date(hit.at).getTime() < CACHE_DAYS * DAY) excerpt = hit.text;
    else if (a.url && out.filter((x) => x.read).length < max && !/news\.google\.com/.test(a.url)) {
      const html = await fetcher.get(a.url).catch(() => null);
      if (html) { excerpt = pageText(html).slice(0, EXCERPT); cache[a.url] = { text: excerpt, at: new Date().toISOString() }; dirty = true; }
    }
    out.push({ ...a, excerpt, read: Boolean(excerpt) });
  }
  if (dirty) {
    const keys = Object.keys(cache);
    if (keys.length > MAX_CACHE) for (const k of keys.sort((x, y) => cache[x].at.localeCompare(cache[y].at)).slice(0, keys.length - MAX_CACHE)) delete cache[k];
    writeJson(CACHE(), cache);
  }
  return out;
}

// Without Claude: how many of their recent pieces touch the campaign's topic words.
export function offlineFit(articles, terms) {
  if (!articles.length || !terms.length) return { relevance: null, verdict: 'unknown', evidence: [], by: 'rules' };
  const hits = articles.filter((a) => matchesTopic({ title: a.title, description: a.excerpt || '' }, terms, ''));
  const ratio = hits.length / articles.length;
  const relevance = Math.round(Math.min(95, 20 + 60 * ratio + 10 * Math.min(hits.length, 2)));
  return {
    relevance, verdict: relevance >= 70 ? 'strong' : relevance >= 40 ? 'possible' : 'weak',
    evidence: hits.slice(0, 3).map((a) => ({ point: `Recently covered: “${a.title}”`, url: a.url })),
    risk: hits.length ? '' : 'None of their recent pieces mention this topic.', by: 'rules',
  };
}

// Text of the articles behind each pitch: numbers quoted from a reporter's own story count as sourced (AE-4).
export const tailoringText = (c) => Object.values(c?.tailoring?.byTarget || {}).flatMap((t) => (t.articles || []).map((a) => `${a.title} ${a.excerpt || ''}`)).join('\n');

// Weak fits to hold back: never ones you added yourself, and always leave at least `keep` reporters.
export function weakFits(c, keyOf, { threshold = 40, keep = 3 } = {}) {
  const by = c.tailoring?.byTarget || {};
  const included = new Set([...(c.selection?.included || []), ...(c.tailoring?.everHeld || [])]); // never hold back the same reporter twice
  const weak = c.targets.filter((t) => { const r = by[t.id]; return r && r.relevance !== null && r.relevance < threshold && r.articles?.length && !included.has(keyOf(t)) && !t.manual; })
    .sort((a, b) => by[a.id].relevance - by[b.id].relevance);
  const room = Math.max(0, c.targets.length - keep);
  return weak.slice(0, room);
}

export const newFetcher = (opts, n) => new PoliteFetcher({ fetchImpl: opts.fetchImpl, delayMs: opts.delayMs, budget: Math.max(10, n * 4) });
