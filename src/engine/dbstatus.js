// The journalist database at a glance, for the administrator: size, addresses and how they were found, freshness,
// regions, growth, and how the daily research is doing. Users never see where addresses came from.
import { loadJournalists, loadOutlets, usableEmail, isStale } from './directory.js';
import { loadSuppression } from './contacts.js';
import { coverageReport, loadState, harvestEnabled, nextRunAt, harvestHour, WINDOW_DAYS } from './harvest.js';
import { apolloEnabled } from './apollo.js';

const DAY = 86400000;
const within = (iso, days) => Boolean(iso) && Date.now() - new Date(iso).getTime() <= days * DAY;

export function databaseStatus() {
  const supp = loadSuppression();
  const js = loadJournalists();
  const st = loadState();
  const cov = coverageReport(st);
  const usable = js.map((j) => ({ j, e: usableEmail(j, supp) }));
  const withAddr = usable.filter((x) => x.e);
  const by = (fn) => withAddr.reduce((m, x) => { const k = fn(x); m[k] = (m[k] || 0) + 1; return m; }, {});
  const verifiedIds = new Set();
  for (const j of js) for (const cat of Object.keys(j.coverage || {})) if (within(j.coverage[cat].date, WINDOW_DAYS) && usableEmail(j, supp) && j.zone) verifiedIds.add(j.id);
  const runs = (st.runs || []).slice(0, 14);
  return {
    journalists: {
      total: js.length,
      withAddress: withAddr.length,
      noAddress: js.length - withAddr.length,
      addressFoundBy: { published: by((x) => (x.e.provider === 'apollo' ? '_' : 'p')).p || 0, emailService: withAddr.filter((x) => x.e.provider === 'apollo').length },
      needRecheck: withAddr.filter((x) => isStale(x.e)).length,
      verifiedForACategory: verifiedIds.size,
      byRegion: { us: js.filter((j) => j.zone === 'us').length, eu: js.filter((j) => j.zone === 'eu').length, other: js.filter((j) => !j.zone).length },
      withSocialProfiles: js.filter((j) => Object.keys(j.social || {}).length).length,
      added7d: js.filter((j) => within(j.firstSeen, 7)).length,
      added30d: js.filter((j) => within(j.firstSeen, 30)).length,
      addressesFound30d: { published: js.filter((j) => j.emails.some((e) => e.provider !== 'apollo' && within(e.foundAt, 30))).length, emailService: js.filter((j) => j.emails.some((e) => e.provider === 'apollo' && within(e.foundAt, 30))).length },
    },
    outlets: { total: loadOutlets().length },
    doNotContact: supp.length,
    emailService: { name: 'Apollo.io', connected: apolloEnabled() },
    research: {
      enabled: harvestEnabled(), hourUtc: harvestHour(), nextRunAt: harvestEnabled() ? nextRunAt(st).toISOString() : null, running: st.running || null,
      lastRun: runs[0] || null,
      recentRuns: runs.map((r) => ({ startedAt: r.startedAt, finishedAt: r.finishedAt, interrupted: Boolean(r.interrupted), tasks: r.tasks, verifiedGained: r.verifiedGained })),
      gained7d: runs.filter((r) => within(r.startedAt, 7)).reduce((n, r) => n + (r.verifiedGained || 0), 0),
    },
    coverage: cov,
  };
}
