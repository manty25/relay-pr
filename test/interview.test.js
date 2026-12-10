// Intake interview: questions one at a time; answers become the campaign brief (Claude simulated).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('interview');
const { interviewStep } = await import('../src/engine/interview.js');
const today = '2026-12-10';

test('without Claude: a fixed set of questions, one field each, with light parsing', async () => {
  const answers = ['Lumora launches a folding e-bike that weighs 14 kg', 'Lumora Mobility', 'It costs $1,290. It recharges to 80% in 45 minutes.', 'City commuters', 'Austin', 'Dana Reyes, CEO', 'Commuting should not need a car.', 'December 8', 'Our site is lumora.com.'];
  let r = await interviewStep({}, { claude: null, today });
  assert.match(r.say, /what are you announcing/i);
  const messages = [];
  for (const a of answers) { messages.push({ role: 'interviewer', text: r.say }, { role: 'user', text: a }); r = await interviewStep({ messages, brief: r.brief }, { claude: null, today }); }
  assert.equal(r.done, true);
  const b = r.brief;
  assert.equal(b.org, 'Lumora Mobility');
  assert.deepEqual(b.facts, ['It costs $1,290.', 'It recharges to 80% in 45 minutes.']);
  assert.equal(b.spokespersonName, 'Dana Reyes'); assert.equal(b.spokespersonTitle, 'CEO');
  assert.equal(b.launchDate, '2026-12-08');
  assert.equal(b.website, 'lumora.com');
  assert.ok(r.checklist.find((c) => c.key === 'news').value);
});

test('"that’s it" ends the scripted interview early, and skipped answers stay empty', async () => {
  let r = await interviewStep({}, { claude: null, today });
  const messages = [{ role: 'interviewer', text: r.say }, { role: 'user', text: 'Acme opens a new office' }];
  r = await interviewStep({ messages, brief: r.brief }, { claude: null, today });
  messages.push({ role: 'interviewer', text: r.say }, { role: 'user', text: 'skip' });
  r = await interviewStep({ messages, brief: r.brief }, { claude: null, today });
  assert.equal(r.brief.org, '');
  messages.push({ role: 'interviewer', text: r.say }, { role: 'user', text: "That's it" });
  r = await interviewStep({ messages, brief: r.brief }, { claude: null, today });
  assert.equal(r.done, true);
  assert.equal(r.brief.news, 'Acme opens a new office.');
});

test('with Claude: its brief is merged without losing earlier answers, and failures fall back to the script', async () => {
  const claude = async ({ messages, brief }) => ({ brief: { ...brief, org: 'Lumora Mobility', news: '', facts: ['Weighs 14 kg'] }, say: 'Great. Who is it for?', done: false });
  const r = await interviewStep({ messages: [{ role: 'interviewer', text: 'What’s new?' }, { role: 'user', text: 'Lumora Mobility launches a 14 kg e-bike' }], brief: { news: 'Lumora launches an e-bike.' } }, { claude, today });
  assert.equal(r.by, 'claude');
  assert.equal(r.brief.news, 'Lumora launches an e-bike.', 'an empty value from Claude never erases an answer');
  assert.equal(r.brief.org, 'Lumora Mobility');
  assert.deepEqual(r.brief.facts, ['Weighs 14 kg']);
  const failing = async () => { throw new Error('overloaded'); };
  const f = await interviewStep({ messages: [], brief: {} }, { claude: failing, today });
  assert.equal(f.by, 'script');
  assert.match(f.say, /what are you announcing/i);
});
