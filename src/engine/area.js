// Which outlets are based in a campaign's area (e.g. "California"): local and regional papers, TV, business
// journals and state trade press. National outlets that merely cover the area don't count. Answers are cached
// per outlet and area, so each outlet is judged once.
import { readJson, writeJson, globalFile } from '../store.js';
import { registrable } from './research.js';
import { findOutlet } from './targeting.js';

const FILE = () => globalFile('directory/outlet-areas.json');
const key = (area) => String(area).trim().toLowerCase();
const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Without Claude: the outlet's name or domain names the place (California Globe, sfchronicle.com is not
// caught, which is why Claude is preferred), or several of its recent stories are about the place and it isn't
// a national outlet in Relay's catalogue.
export function guessInArea(o, area, articles = []) {
  const a = words(area);
  if (!a) return false;
  const compact = a.replace(/ /g, '');
  if (words(o.name).includes(a) || o.domain.replace(/[^a-z0-9]/g, '').includes(compact)) return true;
  const seed = findOutlet(o.domain);
  if (seed && seed.tier === 1) return false;
  const about = articles.filter((x) => registrable(x.domain || '') === o.domain && new RegExp(`\\b${escape(area)}\\b`, 'i').test(x.title || '')).length;
  return about >= 2 && !seed;
}

// outlets: [{ domain, name }]; classify: async ({ area, outlets }) => [domain] (Claude), or null.
export async function outletsInArea(area, outlets, { classify = null, articles = [] } = {}) {
  if (!area || !outlets.length) return { inArea: [], by: 'none' };
  const cache = readJson(FILE(), {});
  const k = key(area);
  const list = [...new Map(outlets.filter((o) => o.domain).map((o) => [registrable(o.domain), { domain: registrable(o.domain), name: o.name || o.domain }])).values()];
  const unknown = list.filter((o) => typeof cache[o.domain]?.[k] !== 'boolean');
  let by = 'cache';
  if (unknown.length) {
    let yes = null;
    if (classify) {
      try { yes = new Set((await classify({ area, outlets: unknown.slice(0, 60) })).map(registrable)); by = 'claude'; } catch { yes = null; }
    }
    for (const o of unknown) {
      const v = yes ? yes.has(o.domain) : guessInArea(o, area, articles);
      // Only Claude's answers are cached: a heuristic "no" shouldn't stop Claude judging it later.
      if (yes && unknown.indexOf(o) < 60) (cache[o.domain] ||= {})[k] = v;
      o.inArea = v;
    }
    if (!yes) by = 'guess';
    if (yes) writeJson(FILE(), cache);
  }
  const inArea = list.filter((o) => (typeof cache[o.domain]?.[k] === 'boolean' ? cache[o.domain][k] : o.inArea)).map((o) => o.domain);
  return { inArea, by, judged: list.length };
}
