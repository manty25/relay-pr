// The product name is one setting: pages, emails and new pitch footers follow it; people's own words never change.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('brand');
process.env.RELAY_AUTH = 'on';
process.env.RELAY_OWNER_EMAIL = 'owner@relay.example';
const auth = await import('../src/auth.js');
const brand = await import('../src/brand.js');
const { createServer } = await import('../server.js');
const relay = await import('../src/index.js');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); delete process.env.RELAY_AUTH; delete process.env.RELAY_OWNER_EMAIL; });
const owner = auth.findOrCreateUser({ email: 'owner@relay.example' });
const someone = auth.findOrCreateUser({ email: 'user@else.example' });
const cookieOf = (u) => auth.createSession({ headers: {} }, u).split(';')[0];
const post = (u, path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { cookie: cookieOf(u), origin: base, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const page = async (p) => (await fetch(`${base}${p}`)).text();

test('names are cleaned so they’re safe in pages, scripts and email headers', () => {
  assert.equal(brand.cleanBrand(' Bob’s  <PR> "x" `y` ${z} '), 'Bobs PR x y z');
  assert.equal(brand.cleanBrand('Bylark'), 'Bylark');
  assert.equal(brand.cleanBrand('Ledewell.io'), 'Ledewell.io');
});

test('by default everything says Relay', async () => {
  assert.equal(brand.brandName(), 'Relay');
  assert.match(await page('/about'), /<a class="brand" href="\/about" aria-label="Relay">Relay<i>\.<\/i><\/a>/);
});

test('only the administrator can rename', async () => {
  assert.equal((await post(someone, '/api/admin/brand', { name: 'Nope' })).status, 403);
});

test('renaming changes every page and script, but not code names or settings keys', async () => {
  const r = await post(owner, '/api/admin/brand', { name: 'Bylark' });
  assert.equal((await r.json()).name, 'Bylark');
  const about = await page('/about');
  assert.match(about, /aria-label="Bylark">Bylark<i>\.<\/i>/);
  assert.match(about, /%3EB%3C\/text%3E/, 'the favicon initial follows');
  assert.doesNotMatch(about, /(?<![\w-])Relay(?![\w-])/);
  const app = await page('/app.js');
  assert.match(app, /About Bylark/);
  assert.match(app, /relay-theme|relay_sid|X-Relay|\/api\//, 'internal names stay');
  assert.doesNotMatch(app, /(?<![\w-])Relay(?![\w-])/);
  for (const p of ['/login', '/charter', '/for-journalists']) assert.doesNotMatch(await page(p), /(?<![\w-])Relay(?![\w-])/, p);
  assert.equal((await (await fetch(`${base}/api/status`, { headers: { cookie: cookieOf(owner) } })).json()).app, 'Bylark');
});

test('new pitches say “via Bylark”; a client called Relay Robotics keeps its name', async () => {
  const c = await relay.createCampaign({ ...relay.SAMPLE_BRIEF, org: 'Relay Robotics', news: 'Relay Robotics launches Pathfinder, a warehouse robot that cuts picking time by 30%, available today for $2,400 a month.' });
  const p = c.assets.pitches.find((x) => !x.demo) || c.assets.pitches[0];
  assert.match(p.body, /Relay Robotics/);
  assert.match(p.body, /via Bylark\./);
  assert.match(brand.B`Sent by ${'Relay Robotics'} via Relay.`, /^Sent by Relay Robotics via Bylark\.$/);
});

test('the research crawler is named after the product and links to its About page', async () => {
  const research = await import('../src/engine/research.js');
  await post(owner, '/api/admin/brand', { name: 'Ledelark' });
  assert.equal(brand.botName(), 'LedelarkBot');
  process.env.RELAY_PUBLIC_URL = 'https://ledelark.example/';
  assert.equal(research.userAgent(), 'LedelarkBot/1.0 (+https://ledelark.example/about; journalist research for PR outreach)');
  delete process.env.RELAY_PUBLIC_URL;
  // robots.txt: rules for our name, else rules a site wrote for our earlier name, else everyone's.
  assert.equal(research.parseRobots('User-agent: LedelarkBot\nDisallow: /\n\nUser-agent: *\nAllow: /')('/news'), false);
  assert.equal(research.parseRobots('User-agent: RelayBot\nDisallow: /private/\n\nUser-agent: *\nDisallow: /')('/news'), true);
  assert.equal(research.parseRobots('User-agent: RelayBot\nDisallow: /private/')('/private/x'), false);
  await post(owner, '/api/admin/brand', { name: 'Lédé Lark' });
  assert.equal(brand.botName(), 'LedeLarkBot', 'plain ASCII in the header');
});

test('reset goes back to the default', async () => {
  const r = await post(owner, '/api/admin/brand', { name: '' });
  assert.equal((await r.json()).name, 'Relay');
  assert.match(await page('/about'), />Relay<i>/);
});
