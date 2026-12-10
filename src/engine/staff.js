// Named reporters behind a shared inbox. contact@maddyness.com reaches whoever is on duty; a named reporter who
// covers your topic is far likelier to read and reply. Relay reads the outlet's newest stories for bylines, then
// those reporters' author pages for the address the outlet publishes (and, when configured, the email service
// fills gaps). Findings go into the shared research directory, so every user benefits.
import { PoliteFetcher, researchOutlet, registrable } from './research.js';
import { mergeResearch } from './directory.js';
import { apolloEnabled, apolloFill } from './apollo.js';
import { currentPlan } from '../plans.js';
import { currentUser } from '../store.js';

// One job per account (outlet names in your list are yours).
const jobs = new Map();
const blank = () => ({ running: false, total: 0, done: 0, reporters: 0, withEmail: 0, startedAt: '', finishedAt: '', outlets: [] });
const jobFor = () => { const k = currentUser() || '_'; if (!jobs.has(k)) jobs.set(k, blank()); return jobs.get(k); };
export const inboxJobStatus = (job = jobFor()) => ({ ...job, outlets: job.outlets.slice(-20) });

export async function findReportersAt({ domain, outlet = '', beats = [] }, { fetchImpl, delayMs, fetcher } = {}) {
  if (!domain || /\.(example|test)$/.test(domain) || process.env.RELAY_OFFLINE === '1') return { reporters: 0, withEmail: 0, skipped: true };
  const site = registrable(domain);
  const f = fetcher || new PoliteFetcher({ fetchImpl, delayMs, budget: 24 });
  const ctx = { terms: [], place: '', plan: currentPlan(), articles: [], log: [], anyTopic: true, maxArticles: 6 };
  const r = await researchOutlet({ domain: site, name: outlet || site }, ctx, f);
  const research = { journalists: r.journalists };
  if (apolloEnabled()) await apolloFill({ research, targets: [{ domain: site, outlet: outlet || r.outlet.name }], beats, fetchImpl, cap: 3 }).catch(() => null);
  mergeResearch({ journalists: research.journalists, outlets: [r.outlet] }, { beats });
  return { reporters: research.journalists.length, withEmail: research.journalists.filter((j) => j.emails?.length).length };
}

// Every shared inbox in your list with no named reporter on record: one outlet at a time, politely.
export async function startInboxUpgrade(people, opts = {}) {
  const job = jobFor();
  if (job.running) return inboxJobStatus(job);
  const seen = new Set();
  const todo = people.filter((p) => p.desk && !p.colleagues && !p.doNotContact && p.domain && !seen.has(registrable(p.domain)) && seen.add(registrable(p.domain)));
  Object.assign(job, blank(), { running: true, total: todo.length, startedAt: new Date().toISOString() });
  (async () => {
    for (const p of todo) {
      const r = await findReportersAt({ domain: p.siteDomain || p.domain, outlet: p.outlet, beats: p.beats }, opts).catch(() => ({ reporters: 0, withEmail: 0 }));
      job.done++; job.reporters += r.reporters; job.withEmail += r.withEmail;
      job.outlets.push({ outlet: p.outlet, reporters: r.reporters, withEmail: r.withEmail });
    }
  })().finally(() => { job.running = false; job.finishedAt = new Date().toISOString(); });
  return inboxJobStatus(job);
}
