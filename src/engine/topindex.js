// Which sectors each outlet is a top outlet for (confirmed on the sector media map), with its best rank per region.
// Kept apart from mediamap.js so targeting can read it without importing the research code.
import { globalFile, readJson } from '../store.js';

export const loadMediaMap = () => readJson(globalFile('directory/mediamap.json'), { sectors: {}, runs: [] });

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
