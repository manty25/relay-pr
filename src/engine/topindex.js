// Which sectors each outlet is a top outlet for (confirmed on the sector media map), with its best rank per region.
// Kept apart from mediamap.js so targeting can read it without importing the research code.
import { globalFile, readJson } from '../store.js';

// Shown to users: an outlet that published on the sector this year (two articles, or one for an outlet Claude named)
// and, when only the coverage search found it, that Claude rated an important title for the sector (3 or more of 5).
// The administrator's decision overrides both.
export function outletStatus(o) {
  if (o.decision) return o.decision === 'hidden' ? 'hidden' : 'confirmed';
  const evidence = o.articles >= 2 || (o.articles >= 1 && o.claudeRank);
  const important = o.claudeRank || !o.importance || o.importance >= 3;
  return evidence && important ? 'confirmed' : 'proposed';
}

export function loadMediaMap() {
  const m = readJson(globalFile('directory/mediamap.json'), { sectors: {}, runs: [] });
  for (const rec of Object.values(m.sectors || {})) for (const zone of ['us', 'eu']) for (const o of rec[zone]?.outlets || []) o.status = outletStatus(o);
  return m;
}

// domain → [{ sector, zone, rank }]
export function topOutletIndex(m = loadMediaMap()) {
  const idx = new Map();
  for (const [sector, rec] of Object.entries(m.sectors || {})) {
    for (const zone of ['us', 'eu']) {
      let rank = 0;
      for (const o of rec[zone]?.outlets || []) {
        if (o.status !== 'confirmed') continue;
        rank++;
        if (!idx.has(o.domain)) idx.set(o.domain, []);
        idx.get(o.domain).push({ sector, zone, rank });
      }
    }
  }
  return idx;
}
