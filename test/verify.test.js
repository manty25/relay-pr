// Checking likely addresses with a verification service (simulated Bouncer): confirmed addresses become real ones,
// unknown outlets get their format from a probe, accept-all domains stay "likely", and nothing is paid for twice.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('verify');
process.env.BOUNCER_API_KEY = 'bk_test';
const dir = await import('../src/engine/directory.js');
const V = await import('../src/engine/verify.js');
const F = await import('../src/engine/formats.js');
const { optOutLine } = await import('../src/generate/compose.js');
after(() => { delete process.env.BOUNCER_API_KEY; });

// What the simulated service says about each address.
const DELIVERABLE = new Set(['aroque@breakingmedia.com', 'lpark@newsroom-b.com', 'odiaz@newsroom-b.com']);
const ACCEPT_ALL = /@(catchall-c\.com|catchall-d\.com)$/;
const asked = [];
let outOfCredits = false;
const fakeBouncer = async (url, init) => {
  const u = new URL(String(url));
  assert.equal(init.headers['x-api-key'], 'bk_test');
  if (u.pathname.endsWith('/credits')) return new Response(JSON.stringify({ credits: 4321 }));
  if (outOfCredits) return new Response('{}', { status: 402 });
  const email = u.searchParams.get('email');
  asked.push(email);
  const body = DELIVERABLE.has(email) ? { email, status: 'deliverable', reason: 'accepted_email', domain: { acceptAll: 'no' } }
    : ACCEPT_ALL.test(email) ? { email, status: 'deliverable', reason: 'accepted_email', domain: { acceptAll: 'yes' } }
      : { email, status: 'undeliverable', reason: 'rejected_email', domain: { acceptAll: 'no' } };
  return new Response(JSON.stringify(body));
};

dir.mergeResearch({ journalists: [
  // Known format (two published flast addresses at the parent company's domain).
  { name: 'Aaron Mehta', outlet: 'Breaking Defense', domain: 'breakingdefense.com', emails: [{ address: 'amehta@breakingmedia.com', source: 'https://breakingdefense.com/a' }] },
  { name: 'Valerie Insinna', outlet: 'Breaking Defense', domain: 'breakingdefense.com', emails: [{ address: 'vinsinna@breakingmedia.com', source: 'https://breakingdefense.com/v' }] },
  { name: 'Ashley Roque', outlet: 'Breaking Defense', domain: 'breakingdefense.com', emails: [] },
  // No known format: a probe finds it.
  { name: 'Lena Park', outlet: 'Newsroom B', domain: 'newsroom-b.com', emails: [] },
  { name: 'Omar Diaz', outlet: 'Newsroom B', domain: 'newsroom-b.com', emails: [] },
  // Confirmed format on a domain that accepts all mail.
  { name: 'Ann Cole', outlet: 'Catchall C', domain: 'catchall-c.com', emails: [{ address: 'ann.cole@catchall-c.com', source: 'https://catchall-c.com/team' }] },
  { name: 'Ben Dorn', outlet: 'Catchall C', domain: 'catchall-c.com', emails: [{ address: 'ben.dorn@catchall-c.com', source: 'https://catchall-c.com/team' }] },
  { name: 'Tom Gray', outlet: 'Catchall C', domain: 'catchall-c.com', emails: [] },
  // No format, accepts all mail: one check, then stop.
  { name: 'Ada Lin', outlet: 'Catchall D', domain: 'catchall-d.com', emails: [] },
  { name: 'Bo Kim', outlet: 'Catchall D', domain: 'catchall-d.com', emails: [] },
] }, {});
const find = (name) => dir.loadJournalists().find((j) => j.name === name);

test('a run confirms likely addresses, finds formats by probing, and leaves accept-all domains as likely', async () => {
  const r = await V.runVerification({ fetchImpl: fakeBouncer, concurrency: 1 });
  assert.equal(r.stopped, '');
  const ashley = find('Ashley Roque').emails[0];
  assert.deepEqual([ashley.address, ashley.provider, ashley.source], ['aroque@breakingmedia.com', 'verified', 'format:flast@breakingmedia.com']);
  assert.equal(find('Lena Park').emails[0].address, 'lpark@newsroom-b.com', 'found by trying the common formats');
  assert.equal(find('Omar Diaz').emails[0].address, 'odiaz@newsroom-b.com', 'then the outlet’s format is used for the next person');
  assert.ok(!asked.includes('omar.diaz@newsroom-b.com'), 'no probing once the format is known');
  assert.equal(F.loadFormats().outlets['newsroom-b.com'].format, 'flast');
  assert.equal(find('Tom Gray').emails.length, 0);
  assert.equal(find('Tom Gray').likely.address, 'tom.gray@catchall-c.com');
  assert.equal(asked.filter((a) => a.endsWith('@catchall-d.com')).length, 1, 'an accept-all domain can’t tell formats apart: one check, then stop');
  assert.ok(!find('Bo Kim').likely && !find('Ada Lin').likely);
  assert.equal(r.formatsFound, 1);
  const o = F.formatsOverview();
  assert.equal(o.counts.verifiedByCheck, 3);
  assert.equal(o.counts.likelyAcceptAll, 1);
});

test('nothing is checked twice, and a run stops cleanly at its limit or when credits run out', async () => {
  const before = asked.length;
  await V.runVerification({ fetchImpl: fakeBouncer });
  assert.equal(asked.length, before, 'everything left was already checked');
  dir.mergeResearch({ journalists: [{ name: 'Cara Bell', outlet: 'Breaking Defense', domain: 'breakingdefense.com', emails: [] }, { name: 'Dan Ford', outlet: 'Newsroom E', domain: 'newsroom-e.com', emails: [] }] }, {});
  const r = await V.runVerification({ fetchImpl: fakeBouncer, maxChecks: 1, concurrency: 1 });
  assert.match(r.stopped, /limit of 1 checks/);
  outOfCredits = true;
  const r2 = await V.runVerification({ fetchImpl: fakeBouncer });
  assert.match(r2.stopped, /out of credits/);
  outOfCredits = false;
  assert.deepEqual(await V.verifierCredits({ fetchImpl: fakeBouncer }), { credits: 4321 });
});

test('journalists are told how a verified address was found', () => {
  assert.match(optOutLine({ source: 'directory', emailSource: 'format:flast@breakingmedia.com', emailProvider: 'verified' }), /worked out your work address from your outlet’s address format and confirmed it/);
});
