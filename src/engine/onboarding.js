// Getting started: a short checklist ticked off by what people actually do, and one tip per page on the first
// visit. Kept per account (users/<id>/onboarding.json) so it follows you across devices.
// Accounts that already had campaigns when this arrived start with tips seen and no checklist.
import { userFile, readJson, writeJson, listCampaigns } from '../store.js';
import { emailProvider } from '../distribute/email.js';
import { B } from '../brand.js';

const FILE = () => userFile('onboarding.json');
export const TIPS = ['new', 'campaigns', 'c-overview', 'c-assets', 'c-media', 'c-launch', 'c-results', 'journalists', 'opportunities'];
const EVENTS = ['media', 'assets'];
const now = () => new Date().toISOString();

function load() {
  let o = readJson(FILE(), null);
  if (!o) {
    const existing = listCampaigns().length > 0;
    o = { startedAt: now(), tips: existing ? Object.fromEntries(TIPS.map((t) => [t, now()])) : {}, events: {}, checklistHidden: existing, completedAt: '', legacy: existing };
    writeJson(FILE(), o);
  }
  return o;
}

// The steps, from your campaigns and what you've opened. Links go to the campaign you're most likely working on.
export function checklist(o = load(), camps = listCampaigns()) {
  const work = camps.find((c) => !c.launchedAt && !c.example) || camps.find((c) => !c.launchedAt) || camps[0];
  const at = (tab) => (work ? `#/c/${work.id}/${tab}` : '#/');
  const emailOn = emailProvider() !== 'outbox';
  const steps = [
    { id: 'campaign', label: 'Build a campaign for your own news', hint: 'One sentence about your news is enough.', done: camps.some((c) => !c.example), href: '#/' },
    { id: 'media', label: 'Review who will get your pitch', hint: B`The reporters Relay picked, and why each one fits.`, done: Boolean(o.events.media), href: at('media') },
    emailOn
      ? { id: 'test', label: 'Send yourself a test email', hint: 'See exactly what a reporter will receive.', done: camps.some((c) => c.testEmailOk), href: at('launch') }
      : { id: 'assets', label: B`Read the pitches Relay wrote`, hint: 'Each one is written for that reporter.', done: Boolean(o.events.assets), href: at('assets') },
    { id: 'launch', label: 'Launch your campaign', hint: 'Test mode is safe: pitches go to the outbox, not to reporters.', done: camps.some((c) => c.launchedAt), href: at('launch') },
  ];
  return { steps, done: steps.filter((s) => s.done).length, total: steps.length };
}

export function onboardingState() {
  const o = load();
  const quiet = o.completedAt || o.checklistHidden;
  const list = quiet ? null : checklist(o);
  if (list && list.done === list.total) { o.completedAt = now(); writeJson(FILE(), o); }
  return {
    tipsSeen: Object.keys(o.tips || {}),
    checklist: list && list.done < list.total ? list : null,
    completedAt: o.completedAt || '', hidden: Boolean(o.checklistHidden), isNew: !o.legacy && !listCampaigns().some((c) => !c.example),
  };
}

// { tip } marks a tip seen; { event } records a first visit; { reset: 'tips' } brings tips back;
// { checklist: 'hide' | 'show' }.
export function updateOnboarding({ tip, event, reset, checklist: cl } = {}) {
  const o = load();
  if (tip && TIPS.includes(tip)) o.tips[tip] ||= now();
  if (event && EVENTS.includes(event)) o.events[event] ||= now();
  if (reset === 'tips') o.tips = {};
  if (cl === 'hide') o.checklistHidden = true;
  if (cl === 'show') { o.checklistHidden = false; o.completedAt = ''; }
  writeJson(FILE(), o);
  return onboardingState();
}

// For the admin funnel: one account's onboarding record without creating one.
export const onboardingRecord = (file) => readJson(file, null);
