// Relay UI — Editorial design, keyboard-first. Vanilla JS, no build step.
// All dynamic text goes through textContent (no HTML injection).
const $ = (s, r = document) => r.querySelector(s);
const main = $('#main');
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl ';

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const kbd = (s) => h('kbd', {}, s.replace('⌘', MOD));

async function api(path, opts = {}) {
  const res = await fetch(`/api/${path}`, {
    method: opts.method || 'GET',
    headers: opts.body !== undefined ? { 'content-type': typeof opts.body === 'string' ? 'text/csv' : 'application/json' } : {},
    body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.signIn) { location.href = `/login?next=${encodeURIComponent(`/${location.hash}`)}`; throw new Error('Please sign in.'); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3200);
}

async function busy(btn, label, fn) {
  if (!btn) return fn();
  const old = [...btn.childNodes];
  btn.disabled = true; btn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), ` ${label}`);
  try { return await fn(); } catch (e) { toast(e.message); throw e; } finally { btn.disabled = false; btn.replaceChildren(...old); }
}

const fmt = {
  n: (x) => (x == null ? '—' : Number(x).toLocaleString()),
  compact: (x) => (x == null ? '—' : new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 2 }).format(x)),
  money: (x) => (x == null ? '—' : `$${Number(x).toLocaleString(undefined, { maximumFractionDigits: x < 10 ? 2 : 0 })}`),
  range: (a, b, f = fmt.n) => (f(a) === f(b) ? f(a) : `${f(a)}–${f(b)}`),
  day: (iso, tz) => new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(iso)),
  time: (iso, tz) => new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(iso)),
  dt: (iso, tz) => new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(iso)),
  rel: (d) => { if (!d) return ''; const days = Math.round((Date.now() - new Date(d)) / 86400000); return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days < 31 ? `${days} days ago` : days < 365 ? `${Math.round(days / 30)} mo ago` : `${Math.round(days / 365)} yr ago`; },
  ago: (iso) => { const d = (Date.now() - new Date(iso)) / 60000; return d < 60 ? `${Math.max(1, Math.round(d))} min ago` : d < 1440 ? `${Math.round(d / 60)} h ago` : `${Math.round(d / 1440)} d ago`; },
};
const badge = (text, kind = '') => h('span', { class: `badge ${kind}` }, text);

// ---- getting started: one tip per page on the first visit, and a short checklist ----
const TIP_TEXT = {
  new: ['Start with your news', 'Write one sentence about what you’re announcing, or talk it through. Relay picks the reporters and writes everything, and nothing is sent until you approve.'],
  campaigns: ['All your campaigns', 'Open one to pick up where you left off. Each campaign moves from Ready, to Approved, to Live.'],
  'c-overview': ['The plan for your story', 'How newsworthy it is, which channels Relay chose and when it goes out. Next, look at who gets your pitch in the Media list.'],
  'c-assets': ['Everything Relay wrote', 'The release, the newsroom page and a pitch for each reporter. Edit any word: nothing is sent yet.'],
  'c-media': ['Who gets your pitch', 'Every reporter here recently covered your topic. Open a name to see their latest articles and why they fit; untick anyone you’d rather leave out.'],
  'c-launch': ['Ready when you are', 'Check the sender details, send yourself a test email, then launch. In test mode pitches go to the outbox, never to reporters.'],
  'c-results': ['What happened', 'Replies, reporters’ ratings and coverage show up here. Log a reply by hand if it reached another inbox.'],
  journalists: ['Your media database', 'Everyone you can pitch: your own list and reporters Relay researched. Tag people, then add a whole tag to a campaign.'],
  opportunities: ['Stories you could join', 'Relay watches the news for stories where your expert view fits, and drafts a short comment for the reporter.'],
};
const ob = () => state.me?.onboarding || null;
// Researched journalists' addresses appear once they're on one of your campaigns; until then the row says one is on file.
const reachable = (x) => Boolean(x.email || x.addressHidden);
const HIDDEN_TIP = 'Relay has a verified address for this journalist. Relay sends your pitch to it; if they reply, they become your contact and the address shows here.';
const hiddenAddress = (x) => h('div', { class: 'small hiddenaddr', title: HIDDEN_TIP }, h('span', { class: 'lock', 'aria-hidden': 'true' }), `Address on file${x.emailDomain ? ` · @${x.emailDomain}` : ''}`);
function seeTip(id) { const o = ob(); if (o && !o.tipsSeen.includes(id)) o.tipsSeen.push(id); api('onboarding', { method: 'POST', body: { tip: id } }).catch(() => {}); }
function tip(id) {
  const o = ob();
  if (!o || o.tipsSeen.includes(id) || !TIP_TEXT[id]) return null;
  const [title, text] = TIP_TEXT[id];
  const el = h('aside', { class: 'tipcard', 'aria-label': `Tip: ${title}` },
    h('span', { class: 'tipmark', 'aria-hidden': 'true' }, 'i'),
    h('div', {}, h('strong', {}, title), h('p', {}, text)),
    h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { el.remove(); seeTip(id); } }, 'Got it'));
  return el;
}
// First visits that count toward the checklist (opening the media list, reading the pitches).
function onboardEvent(event) {
  const step = ob()?.checklist?.steps.find((x) => x.id === event);
  if (step && !step.done) api('onboarding', { method: 'POST', body: { event } }).then((r) => { state.me.onboarding = r; drawStarter(); }).catch(() => {});
}
async function refreshOnboarding() {
  if (!ob()?.checklist) return drawStarter();
  state.me.onboarding = await api('onboarding').catch(() => state.me.onboarding);
  drawStarter();
}
// The checklist: a pill in the header that opens it, and a card on the Campaigns page.
function checklistBody(cl, { compact = false } = {}) {
  return h('ol', { class: `starter-steps${compact ? ' compact' : ''}` }, ...cl.steps.map((st) => h('li', { class: st.done ? 'done' : '' },
    h('span', { class: 'tick', 'aria-hidden': 'true' }, st.done ? '✓' : ''),
    h('div', {}, st.done ? h('span', {}, st.label) : h('a', { href: st.href, onclick: () => closeStarter() }, st.label), st.done ? h('span', { class: 'sr-only' }, ' (done)') : h('div', { class: 'small muted' }, st.hint)))));
}
const hideChecklist = async () => { state.me.onboarding = await api('onboarding', { method: 'POST', body: { checklist: 'hide' } }); drawStarter(); toast('Hidden. Bring it back from your account menu.'); if (state.view === 'campaigns') route(); };
let starterPop = null;
const closeStarter = () => { if (starterPop) starterPop.hidden = true; };
function drawStarter() {
  document.querySelector('.starterwrap')?.remove();
  const cl = ob()?.checklist;
  if (!cl) return;
  starterPop = h('div', { class: 'starterpop', hidden: true, role: 'dialog', 'aria-label': 'Getting started', onclick: (e) => e.stopPropagation() },
    h('div', { class: 'spread' }, h('strong', {}, 'Getting started'), h('span', { class: 'small muted' }, `${cl.done} of ${cl.total}`)),
    checklistBody(cl, { compact: true }),
    h('button', { class: 'link', type: 'button', onclick: hideChecklist }, 'Hide the checklist'));
  const btn = h('button', { class: 'starterpill', type: 'button', 'aria-haspopup': 'dialog', 'aria-label': `Getting started: ${cl.done} of ${cl.total} done`, onclick: (e) => { e.stopPropagation(); starterPop.hidden = !starterPop.hidden; } },
    h('span', { class: 'ring', style: `--p:${Math.round((cl.done / cl.total) * 100)}`, 'aria-hidden': 'true' }), h('span', { class: 'lbl' }, 'Getting started'), h('span', { class: 'muted' }, ` ${cl.done}/${cl.total}`));
  document.body.append(h('div', { class: 'starterwrap' }, starterPop, btn));
}
document.addEventListener('click', closeStarter);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeStarter(); });
function starterCard() {
  const cl = ob()?.checklist;
  if (!cl) return null;
  return h('section', { class: 'startercard' },
    h('div', { class: 'spread' }, h('div', {}, h('div', { class: 'eyebrow' }, `Getting started · ${cl.done} of ${cl.total} done`), h('h2', {}, 'Your first campaign, step by step')),
      h('button', { class: 'link', type: 'button', onclick: hideChecklist }, 'Hide')),
    h('div', { class: 'meter' }, h('span', { style: `width:${Math.max(4, Math.round((cl.done / cl.total) * 100))}%` })),
    checklistBody(cl));
}
const STATUS = { draft: ['Draft', ''], ready: ['Awaiting approval', 'acc'], approved: ['Approved', 'acc'], live: ['Sending', 'warn'], monitoring: ['Monitoring', 'ok'], complete: ['Complete', 'ok'] };

// ------------------------------------------------------------------ app state & chrome

const state = { view: null, campaign: null, tab: null, primary: null, secondary: null, save: null, list: [], status: null };

async function loadStatus() {
  try { state.status = await api('status'); } catch { state.status = null; }
  renderMode();
  const pro = state.status?.plan === 'pro';
  $('#plan').replaceChildren(h('b', {}, pro ? 'Pro' : 'Standard'), pro ? '' : ' · Upgrade');
}
function renderMode() {
  const live = state.campaign?.mode === 'live';
  $('#mode').replaceChildren(h('span', { class: `mode${live ? ' live' : ''}`, title: live ? 'Live: messages reach real reporters on schedule' : 'Test mode: every message goes to the local outbox' }, live ? 'Live campaign' : 'Test mode'));
}
function setNav(key) {
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === key) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  // Phones: the menu is a row that scrolls sideways; keep the current section in view and hint at the rest.
  const links = $('.links'), cur = links?.querySelector('[aria-current]');
  if (links && cur && links.scrollWidth > links.clientWidth) {
    const l = cur.offsetLeft - links.offsetLeft, r = l + cur.offsetWidth;
    if (l < links.scrollLeft || r > links.scrollLeft + links.clientWidth) links.scrollLeft = Math.max(0, l - 16);
  }
  navOverflow();
}
function navOverflow() {
  const l = $('.links');
  if (l) l.classList.toggle('more', l.scrollWidth > l.clientWidth + 2 && l.scrollLeft + l.clientWidth < l.scrollWidth - 2);
}
window.addEventListener('resize', navOverflow);
$('.links')?.addEventListener('scroll', navOverflow, { passive: true });
async function loadList() { state.list = await api('campaigns').catch(() => []); return state.list; }
function render(...nodes) { main.replaceChildren(h('div', { class: 'page' }, ...nodes)); }

// ------------------------------------------------------------------ compose

let knowledge = null;
const ORG_VERBS = /\s(launches|launched|unveils|introduces|announces|raises|raised|acquires|appoints|names|hires|partners|opens|releases|debuts|wins|publishes|reports|expands|teams|joins|responds|will|is|has|today)\b/i;
function guessOrg(news) {
  const m = news.match(ORG_VERBS);
  if (!m || m.index === 0) return '';
  const head = news.slice(0, m.index).trim();
  return head.split(/\s+/).length <= 6 && /^[A-Z0-9]/.test(head) ? head.replace(/,$/, '') : '';
}
function guessCity(news) {
  const skip = /^(January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Europe|Asia|Africa|America|The)$/;
  for (const m of news.matchAll(/\b(?:in|to) ((?:[A-Z][a-z]+)(?:[ -][A-Z][a-z]+)?)\b/g)) if (!skip.test(m[1].split(' ')[0])) return m[1];
  return '';
}
const STEPS = ['Judge the story the way an editor would, and say how to make it stronger.', 'Pick the channels that fit this kind of story — and skip the ones that don’t.', 'Rank the reporters who covered the topic recently. One per outlet.', 'Write the release, pitches, posts and newsroom page — facts only.', 'Check all of it against 33 house standards.'];

async function viewNew() {
  state.view = 'new'; state.campaign = null; setNav('new'); renderMode();
  knowledge ||= await api('knowledge').catch(() => ({ sample: null }));
  const list = await loadList();
  const today = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());

  const news = h('textarea', { id: 'news', rows: 3, 'aria-label': 'The news, in a sentence', placeholder: 'Acme Robotics launches Pathfinder, a warehouse robot that cuts picking time by 30%, available today for $2,400 a month.' });
  // The basics: labelled fields, each with a one-line hint. Organisation and city are suggested from the sentence.
  const inp = (name, attrs = {}) => h('input', { type: 'text', name, autocomplete: 'off', ...attrs });
  const org = inp('org', { placeholder: 'Acme Robotics' });
  const city = inp('city', { placeholder: 'Austin' });
  const when = inp('when', { type: 'date', 'aria-describedby': 'when-hint' });
  const spk = inp('spokesperson', { placeholder: 'Name of the person quoted' });
  const sector = inp('sector', { placeholder: 'Relay works it out' });
  const reads = h('p', { class: 'reads', 'aria-live': 'polite' });
  const budget = h('select', { name: 'budget' },
    h('option', { value: 'free' }, 'Free'),
    h('option', { value: 'lean', selected: true }, 'Lean (recommended)'),
    h('option', { value: 'full' }, 'Full'));
  const areaScope = h('select', { name: 'areaScope', 'aria-label': 'Media area' },
    h('option', { value: 'auto', selected: true }, 'Automatic'),
    h('option', { value: 'local' }, 'Only outlets based in…'),
    h('option', { value: 'national' }, 'Nationwide'),
    h('option', { value: 'international' }, 'International'));
  const areaName = inp('areaName', { placeholder: 'California, Austin, Bavaria…', 'aria-label': 'City, state or region', hidden: true });
  const AREA_HINT = {
    auto: 'Local stories go to local press near your city; everything else nationwide.',
    local: 'Only outlets based in this city, state or region: local papers, TV, business journals and state trade press.',
    national: 'Outlets across the whole country, wherever they’re based.',
    international: 'No country limit: outlets anywhere that cover the topic.',
  };
  const areaHint = h('span', { class: 'hint' }, AREA_HINT.auto);
  areaScope.addEventListener('change', () => {
    areaName.hidden = areaScope.value !== 'local';
    if (areaScope.value === 'local' && !areaName.value.trim()) areaName.value = city.value.trim();
    areaHint.textContent = AREA_HINT[areaScope.value];
    if (!areaName.hidden) areaName.focus();
    preview();
  });
  areaName.addEventListener('input', () => preview());
  const hint = (text, id) => h('span', { class: 'hint', id }, text);
  const orgHint = hint('Who is announcing this.');
  const cityHint = hint('For the dateline: “AUSTIN, Texas —”.');
  const field = (label, control, help) => h('label', { class: 'f' }, label, control, help);
  const basics = h('fieldset', { class: 'basics' },
    h('legend', { class: 'eyebrow' }, 'The basics', h('span', { class: 'muted' }, ' — all optional; Relay fills gaps and flags anything missing')),
    h('div', { class: 'fields' },
      field('Organisation', org, orgHint),
      field('Sector', sector, hint('Steers which journalists Relay looks for. Leave empty to let Relay decide.')),
      field('City', city, cityHint),
      field('Announcement date', when, hint('Leave empty and Relay picks the next good slot (Tue–Thu morning).', 'when-hint')),
      field('Spokesperson', spk, hint('Quoted in the release; Relay drafts the quote for approval.')),
      h('label', { class: 'f' }, 'Media area', h('div', { class: 'arearow' }, areaScope, areaName), areaHint),
      field('Budget for paid distribution', budget, hint('Free: no paid wire services. Lean: a low-cost wire only if the story needs one. Full: a premium wire (e.g. PR Newswire) when it adds reach.'))));
  const touched = new Set();
  for (const t of [org, city]) t.addEventListener('input', () => touched.add(t));
  const suggested = (el, help, base) => { const v = el.value.trim(); help.textContent = v && !touched.has(el) ? `${base} Suggested from your sentence.` : base; };
  news.addEventListener('input', () => {
    if (!touched.has(org)) org.value = guessOrg(news.value);
    if (!touched.has(city)) city.value = guessCity(news.value);
    suggested(org, orgHint, 'Who is announcing this.');
    suggested(city, cityHint, 'For the dateline: “AUSTIN, Texas —”.');
  });
  // Live read-back: how Relay classifies the story and what it will search for (offline, no credits).
  let previewTimer = null;
  const preview = () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      if (news.value.trim().length < 12) { reads.replaceChildren(); sector.placeholder = 'Relay works it out'; return; }
      const r = await api('preview', { method: 'POST', body: { brief: readBrief() } }).catch(() => null);
      if (!r) return;
      sector.placeholder = r.sector ? `Relay’s guess: ${r.sector}` : 'Relay works it out';
      reads.replaceChildren(...[
        h('span', { class: 'eyebrow' }, 'Relay reads this as'), ' ',
        h('strong', {}, `${r.topic.label}${r.sector ? ` · ${r.sector}` : ''}`), '. ',
        r.terms.length ? ['It will search recent news for ', ...r.terms.flatMap((t, i) => [i ? ', ' : '', h('em', {}, `“${t}”`)]), r.local ? (r.scope === 'local' ? `, and only use outlets based in ${r.local}` : ` near ${r.local}`) : '', '. '] : '',
        r.claude ? 'Claude will also name the trade press for this sector, and Relay checks each one has recent coverage before using it.' : 'Not the right sector? Type it in below.'].flat(3).filter((x) => x !== ''));
    }, 350);
  };
  news.addEventListener('input', preview);
  sector.addEventListener('input', preview);

  const f = (name, label, attrs = {}) => h('label', { class: `f${attrs.full ? ' full' : ''}` }, label,
    attrs.textarea ? h('textarea', { name, rows: attrs.rows || 3, placeholder: attrs.placeholder || '' }) : h('input', { name, type: attrs.type || 'text', placeholder: attrs.placeholder || '' }));
  const details = h('details', { class: 'more' }, h('summary', {}, 'Add facts, a quote and contact details', h('span', { class: 'muted small' }, ' — optional, each one strengthens the story')),
    h('div', { class: 'fields' },
      f('facts', 'More facts, one per line', { textarea: true, rows: 4, full: true, placeholder: 'Numbers, dates, prices, customers, partners — only what is true.' }),
      f('quote', 'Spokesperson quote', { textarea: true, rows: 2, full: true, placeholder: 'Leave empty and Relay drafts one for approval.' }),
      f('spokespersonTitle', 'Spokesperson title', { placeholder: 'CEO and co-founder' }),
      f('regionName', 'State or country', { placeholder: 'Texas' }),
      f('contactName', 'Media contact'),
      f('contactEmail', 'Media contact email', { type: 'email' }),
      f('productUrl', 'Announcement link', { type: 'url' }),
      f('about', 'About the organisation', { textarea: true, rows: 2, full: true }),
      f('audience', 'Who is it for?'),
      h('label', { class: 'f' }, 'Region', h('select', { name: 'region' }, ...['us', 'uk', 'eu', 'ca', 'au', 'fi', 'de', 'fr', 'se', 'in', 'sg', 'jp'].map((r) => h('option', { value: r }, r.toUpperCase())))),
      h('label', { class: 'check full' }, h('input', { type: 'checkbox', name: 'publicCompany' }), 'Publicly listed company — applies disclosure rules (tier-1 wire, no exclusives)'),
      h('label', { class: 'check full' }, h('input', { type: 'checkbox', name: 'claimsSubstantiated' }), 'Claims like “first” or “only” are substantiated'),
    ));
  // The organisation's website: Relay reads it and suggests the About text, audience, sector and facts.
  const site = h('input', { class: 'siteurl', type: 'url', name: 'website', placeholder: 'yourcompany.com', 'aria-label': 'Your website', autocomplete: 'url' });
  const siteNote = h('span', { class: 'small muted', 'aria-live': 'polite' }, 'Relay reads it for background, the About text and facts you can check.');
  const readBtn = h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => readSite(e.currentTarget) }, 'Read website');
  async function readSite(btn) {
    if (!site.value.trim()) { site.focus(); return; }
    const r = await busy(btn, 'Reading…', () => api('website', { method: 'POST', body: { brief: readBrief() } })).catch((e) => ({ ok: false, reason: e.message }));
    if (!r.ok) { siteNote.textContent = `Couldn’t read it: ${r.reason}.`; return; }
    const { suggestions: sg } = r, filled = [];
    const setIf = (n, v, label) => { const el = form.elements[n]; if (el && v && !el.value.trim()) { el.value = v; filled.push(label); } };
    setIf('about', sg.about, 'About');
    setIf('audience', sg.audience, 'who it’s for');
    if (sg.sector && !sector.value.trim()) { sector.value = sg.sector; filled.push('sector'); }
    const factsEl = form.elements.facts, have = factsEl.value.toLowerCase();
    const add = (sg.facts || []).map((x) => x.text).filter((t) => !have.includes(t.toLowerCase()));
    if (add.length) { factsEl.value = [factsEl.value.trim(), ...add].filter(Boolean).join('\n'); filled.push(`${add.length} fact${add.length === 1 ? '' : 's'}`); }
    if (filled.length) details.open = true;
    siteNote.textContent = `Read ${r.site.pages.length} page${r.site.pages.length === 1 ? '' : 's'} from ${new URL(r.site.url).hostname}. ${filled.length ? `Filled in ${filled.join(', ')} — check them before you build.` : 'Nothing new to add; it will still be used as background for the release.'}`;
    preview();
  }
  const siteRow = h('div', { class: 'siterow' }, h('label', { class: 'eyebrow', for: 'siteurl' }, 'Website'), site, readBtn, siteNote);
  site.id = 'siteurl';
  site.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); readSite(readBtn); } });
  const form = h('form', { onsubmit: (e) => e.preventDefault() }, details);
  form.addEventListener('input', preview);
  const steps = h('ol', { class: 'steps' }, ...STEPS.map((s) => h('li', {}, s)));
  const buildBtn = h('button', { class: 'btn pri', type: 'button', onclick: () => submit(false) }, 'Build the campaign', kbd('⌘↵'));
  const testBtn = h('button', { class: 'btn ghost', type: 'button', onclick: () => submit(true) }, 'Run a full test', kbd('⇧⌘↵'));

  // Fills the form from an interview (only the fields it captured; your own typing elsewhere is kept).
  function applyBrief(b) {
    const set = (el, v) => { if (v) { el.value = v; touched.add(el); } };
    const setF = (n, v) => { if (v && form.elements[n]) form.elements[n].value = v; };
    set(news, b.news); set(org, b.org); set(city, b.city); set(sector, b.sector); set(spk, b.spokespersonName);
    if (/^\d{4}-\d{2}-\d{2}$/.test(b.launchDate || '')) when.value = b.launchDate;
    if (b.areaName) { areaScope.value = 'local'; areaName.hidden = false; areaName.value = b.areaName; areaHint.textContent = AREA_HINT.local; }
    if (b.website) site.value = b.website;
    setF('spokespersonTitle', b.spokespersonTitle); setF('quote', b.quote); setF('audience', b.audience); setF('about', b.about);
    setF('contactName', b.contactName); setF('contactEmail', b.contactEmail);
    if (b.facts?.length) { const el = form.elements.facts; const have = el.value.toLowerCase(); el.value = [el.value.trim(), ...b.facts.filter((f) => !have.includes(f.toLowerCase()))].filter(Boolean).join('\n'); }
    details.open = true;
    suggested(org, orgHint, 'Who is announcing this.'); suggested(city, cityHint, 'For the dateline: “AUSTIN, Texas —”.');
    preview();
    news.focus();
    toast('Filled in from your interview — check the details, then build.');
  }
  function readBrief() {
    const d = Object.fromEntries(new FormData(form));
    return {
      news: news.value, org: org.value, city: city.value, sector: sector.value, area: { scope: areaScope.value, name: areaName.value.trim() }, launchAt: when.value || '', budget: budget.value,
      spokesperson: { name: spk.value, title: d.spokespersonTitle }, contact: { name: d.contactName, email: d.contactEmail },
      regionName: d.regionName, region: d.region, website: site.value, productUrl: d.productUrl, facts: d.facts, quote: d.quote,
      about: d.about, audience: d.audience, publicCompany: Boolean(d.publicCompany), claimsSubstantiated: Boolean(d.claimsSubstantiated),
    };
  }
  function fillSample() {
    const s = knowledge.sample; if (!s) return;
    news.value = s.news; org.value = s.org; sector.value = ''; city.value = s.city; spk.value = s.spokesperson.name; touched.add(org); touched.add(city);
    const set = (n, v) => { if (form.elements[n]) form.elements[n].value = v || ''; };
    set('spokespersonTitle', s.spokesperson.title); set('regionName', s.regionName); set('contactName', s.contact.name); set('contactEmail', s.contact.email);
    site.value = s.website || ''; set('facts', s.facts.join('\n')); set('about', s.about); set('audience', s.audience);
    details.open = true; news.focus(); preview();
  }
  async function submit(fullTest) {
    const brief = readBrief();
    if (!brief.news.trim()) { toast('Write a sentence about the news first.'); news.focus(); return; }
    const btn = fullTest ? testBtn : buildBtn;
    const items = [...steps.children];
    let i = 0;
    const tick = setInterval(() => { items.forEach((li, k) => { li.classList.toggle('done', k < i); li.classList.toggle('on', k === i); }); i = Math.min(i + 1, items.length - 1); }, 450);
    try {
      const c = await busy(btn, fullTest ? 'Running the test…' : 'Building…', () => api(fullTest ? 'test-campaign' : 'campaigns', { method: 'POST', body: { brief } }));
      items.forEach((li) => { li.classList.add('done'); li.classList.remove('on'); });
      location.hash = `#/c/${c.id}/${fullTest ? 'results' : 'overview'}`;
    } finally { clearInterval(tick); }
  }
  state.primary = () => submit(false);
  state.secondary = () => submit(true);
  state.save = null;
  // First visit: a welcome instead of the usual tip, and a one-click example to see the whole flow.
  async function buildExample(btn) {
    const items = [...steps.children];
    let i = 0;
    const tick = setInterval(() => { items.forEach((li, k) => { li.classList.toggle('done', k < i); li.classList.toggle('on', k === i); }); i = Math.min(i + 1, items.length - 1); }, 450);
    try {
      const c = await busy(btn, 'Building the example…', () => api('campaigns', { method: 'POST', body: { example: true } }));
      location.hash = `#/c/${c.id}/overview`;
    } finally { clearInterval(tick); }
  }
  const isNew = Boolean(ob()?.isNew);
  if (isNew && ob() && !ob().tipsSeen.includes('new')) seeTip('new');
  const hasExample = list.some((c) => c.example);
  const welcome = isNew ? h('section', { class: 'welcome', 'aria-label': 'Welcome' },
    h('div', {}, h('div', { class: 'eyebrow' }, 'Welcome to Relay'),
      h('p', {}, 'Start with your news: one sentence is enough, or talk it through. Relay finds the reporters who cover it and writes a pitch for each. Nothing is sent until you approve.')),
    hasExample ? h('a', { class: 'btn ghost sm', href: `#/c/${list.find((c) => c.example).id}/overview` }, 'Open the example')
      : h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => buildExample(e.currentTarget) }, 'See an example first')) : tip('new');

  render(h('div', { class: 'compose' },
    h('section', {},
      welcome,
      h('div', { class: 'eyebrow' }, `New campaign · ${today}`),
      h('h1', { class: 'hero' }, 'What’s the ', h('em', {}, 'story'), '?'),
      h('div', { class: 'newsbox' }, h('div', { class: 'bar eyebrow' }, h('span', {}, 'The news, in a sentence'), h('span', {}, kbd('⌘↵'), ' to build')), news),
      h('div', { class: 'talkrow' },
        h('button', { class: 'btn ghost talk', type: 'button', onclick: () => openInterview(applyBrief) }, h('span', { class: 'micdot', 'aria-hidden': 'true' }), 'Talk it through instead'),
        h('span', { class: 'small muted' }, 'A short spoken interview: Relay asks, you answer, and the form fills itself.')),
      reads,
      basics,
      siteRow,
      form,
      h('div', { class: 'actions' }, buildBtn, testBtn, knowledge.sample ? h('button', { class: 'link', type: 'button', onclick: fillSample }, 'Use the sample brief') : null)),
    h('aside', { class: 'aside' },
      h('h3', {}, 'What Relay will do'), steps,
      h('p', { class: 'note' }, 'In test mode every message goes to your outbox. No journalist is contacted until you approve and go live.'),
      list.length ? h('div', { class: 'recent' }, h('div', { class: 'eyebrow', style: 'margin-bottom:6px' }, 'Recent campaigns'),
        ...list.slice(0, 4).map((c) => h('a', { href: `#/c/${c.id}` }, h('span', { class: 't' }, c.name), h('small', {}, (STATUS[c.status] || [c.status])[0])))) : null)));
  news.focus();
}

// ------------------------------------------------------------------ campaign

const TABS = [['overview', 'Overview'], ['assets', 'Assets'], ['media', 'Media list'], ['launch', 'Launch'], ['results', 'Results']];

async function viewCampaign(id, tab = 'overview') {
  let c;
  try { c = await api(`campaigns/${id}`); } catch (e) { render(h('div', { class: 'empty' }, h('h2', {}, 'Campaign not found'), h('p', {}, e.message))); return; }
  state.view = 'campaign'; state.campaign = c; state.tab = tab; state.save = null; state.secondary = null; setNav('campaigns'); renderMode();
  const [label, kind] = STATUS[c.status] || [c.status, ''];
  const body = h('div', {});
  render(
    h('div', { class: 'mast' },
      h('div', {}, h('div', { class: 'eyebrow' }, `${c.analysis.sector ? `${c.analysis.sector[0].toUpperCase()}${c.analysis.sector.slice(1)} · ` : ''}${c.analysis.topic.label} · ${c.brief.org}`), h('h1', {}, c.name)),
      h('div', { class: 'badges' }, badge(label, kind), badge(`${c.qa.passed} of ${c.qa.total} checks`, c.qa.errors ? 'err' : 'ok'), c.mode === 'live' ? badge('Live', 'err') : badge('Test mode'), badge(c.writer?.name === 'claude' ? 'Written by Claude' : 'Offline writer'))),
    h('nav', { class: 'tabs', 'aria-label': 'Campaign sections' }, ...TABS.map(([k, l], i) => h('a', { href: `#/c/${c.id}/${k}`, 'aria-current': k === tab ? 'page' : null }, l, kbd(String(i + 1))))),
    c.example ? h('div', { class: 'banner examplenote' }, h('span', {}, h('strong', {}, 'This is an example'), ' with a made-up company, so you can see what Relay builds. Nothing here is sent to reporters.'), h('a', { class: 'btn acc sm', href: '#/' }, 'Build one for your own news')) : null,
    tip(`c-${TABS.some(([k]) => k === tab) ? tab : 'overview'}`),
    body);
  if (tab === 'media' || tab === 'assets') onboardEvent(tab);
  state.primary = primaryFor(c);
  body.append(await ({ overview, assets, media, launch, results }[tab] || overview)(c));
  watchResearch(c, tab);
  watchTailoring(c);
  // Phones: the next step is always one thumb away.
  const p = state.primary;
  main.firstChild.classList.add('has-mbar');
  main.append(h('div', { class: 'mbar' }, h('button', { class: 'btn acc', type: 'button', onclick: (e) => p.run(e.currentTarget) }, p.label)));
}

// The single next step for this campaign — bound to ⌘↵ everywhere on the campaign.
function primaryFor(c) {
  const launched = Boolean(c.jobs?.length);
  if (launched) return { label: 'View results', run: () => { location.hash = `#/c/${c.id}/results`; } };
  if (c.mode === 'test') return { label: 'Approve and run the test', fine: 'Runs the whole sequence into your outbox, then shows simulated results.', run: (btn) => runTest(c, btn) };
  if (!c.approvedAt) return { label: 'Approve campaign', fine: c.qa.errors ? `Fix ${c.qa.errors} blocking issue(s) first.` : 'Nothing is sent until you launch.', run: (btn) => busy(btn, 'Approving…', () => api(`campaigns/${c.id}/approve`, { method: 'POST', body: {} })).then(() => { toast('Approved'); route(); }) };
  return { label: 'Launch live campaign', fine: 'Pitches go to real reporters on schedule.', run: (btn) => { if (confirm(`Launch "${c.name}" to ${c.targets.length} real reporters?`)) busy(btn, 'Launching…', () => api(`campaigns/${c.id}/launch`, { method: 'POST', body: {} })).then(() => { toast('Launched'); location.hash = `#/c/${c.id}/launch`; }); } };
}
async function runTest(c, btn) {
  await busy(btn, 'Running…', async () => {
    if (!c.approvedAt) await api(`campaigns/${c.id}/approve`, { method: 'POST', body: {} });
    await api(`campaigns/${c.id}/launch`, { method: 'POST', body: {} });
    await api(`campaigns/${c.id}/simulate`, { method: 'POST', body: {} });
  });
  toast('Test run complete — nothing was sent');
  location.hash = `#/c/${c.id}/results`;
}
function primaryButton(c, cls = 'btn acc block') {
  const p = state.primary;
  const btn = h('button', { class: cls, type: 'button', onclick: (e) => p.run(e.currentTarget) }, p.label, kbd('⌘↵'));
  return h('div', { class: 'go' }, btn, p.fine ? h('span', { class: 'fine' }, p.fine) : null);
}

function overview(c) {
  const nw = c.analysis.newsworthiness;
  const e = c.estimates;
  const tz = c.brief.timezone;
  const names = { timeliness: 'Timeliness', impact: 'Impact', novelty: 'Novelty', prominence: 'Prominence', proximity: 'Proximity', human: 'Human interest', conflict: 'Tension, trend' };
  const pr = c.assets.pressRelease;
  const lede = pr.paragraphs[0].replace(pr.dateline, '').trim();
  const draftQuote = pr.quotes?.some((q) => q.draft);
  const ex = c.targets.find((t) => t.role === 'exclusive');
  const roleName = (r) => (r === 'exclusive' ? 'Exclusive' : r === 'embargo' ? 'Embargo' : /backup/.test(r) ? 'Backup' : 'Launch');
  const errs = c.qa.checks.filter((x) => !x.pass && x.severity === 'error');
  return h('div', { class: 'split' },
    h('div', { class: 'stack', style: 'gap:28px' },
      h('div', { class: 'figs' },
        h('div', { class: 'fig' }, h('div', { class: 'c' }, 'News value'), h('div', { class: 'n' }, String(nw.score), h('small', {}, '/100')), h('div', { class: 'd' }, `${nw.verdict[0].toUpperCase()}${nw.verdict.slice(1)}${nw.improvements[0] ? ` — ${nw.improvements[0].value === 'human' ? 'add a person’s story' : `strengthen ${nw.improvements[0].value}`}` : ''}`)),
        h('div', { class: 'fig' }, h('div', { class: 'c' }, 'Placements'), h('div', { class: 'n' }, fmt.range(Math.max(1, Math.round(e.placements.low)), Math.max(1, Math.round(e.placements.high)))), h('div', { class: 'd' }, ex ? 'expected, incl. one exclusive' : 'expected')),
        h('div', { class: 'fig' }, h('div', { class: 'c' }, 'Reach'), h('div', { class: 'n' }, fmt.compact(e.earnedReach.high)), h('div', { class: 'd' }, `tier-weighted, ${c.targets.length} outlets`)),
        h('div', { class: 'fig' }, h('div', { class: 'c' }, 'Cost'), h('div', { class: 'n' }, fmt.money(e.cost.total[1])), h('div', { class: 'd' }, `vs ≈ ${fmt.money(e.benchmark.cost[0])} a month agency`))),
      h('div', { class: 'cols2' },
        h('section', { class: 'sec plan' }, h('h4', {}, 'The plan', h('span', { class: 'muted' }, 'reporter time zones applied')),
          h('ol', { class: 'list' }, ...c.plan.timeline.filter((s) => s.phase !== 'report').map((s, i) => h('li', { class: i === 0 ? 'next' : '' }, h('time', {}, `${fmt.day(s.at, tz)} · ${fmt.time(s.at, tz)}`), h('span', {}, s.label))))),
        h('section', { class: 'sec who' }, h('h4', {}, 'Who we’re pitching', h('a', { href: `#/c/${c.id}/media` }, `All ${c.targets.length} →`)),
          h('ol', { class: 'list' }, ...c.targets.slice().sort((a, b) => (a.role === 'exclusive' ? -1 : b.role === 'exclusive' ? 1 : 0)).slice(0, 5).map((t) => h('li', {},
            h('span', {}, h('span', { class: 'o' }, t.outlet), h('small', {}, srcKey(t) === 'directory' || srcKey(t) === 'import' ? `${t.name}${t.recentArticle ? ` · wrote “${t.recentArticle.title.slice(0, 40)}”` : ''}` : t.recentArticle ? `Covered “${t.recentArticle.title.slice(0, 48)}”` : t.reason.replace(/^beat: /, '').replace(/ · tier \d/, ''))),
            h('span', { class: 'r' }, h('b', { class: t.role === 'exclusive' ? 'x' : '' }, roleName(t.role)), `fit ${t.score}`)))))),
      h('div', { class: 'cols2' },
        h('section', { class: 'sec' }, h('h4', {}, 'News judgement'), h('p', { style: 'margin-top:12px;font-size:14px;color:var(--ink2)' }, nw.advice),
          h('div', { class: 'values' }, ...Object.entries(nw.values).map(([k, v]) => h('div', { class: 'v' }, h('span', {}, names[k]), h('div', { class: 'meter', role: 'meter', 'aria-label': names[k], 'aria-valuenow': v, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span', { style: `width:${v}%` })), h('span', { class: 'num muted' }, v))))),
        h('section', { class: 'sec' }, h('h4', {}, 'Channels', h('span', { class: 'muted' }, c.plan.channels.some((x) => x.kind === 'paid') ? 'includes a paid wire' : 'no paid wire needed')),
          h('ol', { class: 'list' }, ...c.plan.channels.map((ch) => h('li', { style: 'display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px' }, h('span', {}, ch.label, h('small', { class: 'muted', style: 'display:block;font-size:12.5px' }, ch.why)), h('span', { class: 'small muted' }, { auto: 'Relay sends', assisted: 'Relay prepares', manual: 'Copy ready' }[ch.automation])))),
          c.plan.notes.length ? h('div', { style: 'margin-top:12px' }, ...c.plan.notes.map((n) => h('p', { class: 'small muted' }, n))) : null))),
    h('div', { class: 'vr' }),
    h('aside', {},
      h('article', { class: 'proof' }, h('span', { class: 'stamp' }, c.approvedAt ? 'Approved' : 'Draft'),
        h('div', { class: 'eyebrow', style: 'display:flex;justify-content:space-between' }, h('span', {}, 'Press release'), h('span', {}, `${pr.paragraphs.join(' ').split(/\s+/).length} words`)),
        h('h2', {}, pr.headline),
        h('p', {}, h('strong', {}, pr.dateline, ' '), lede),
        pr.quotes?.[0] ? h('blockquote', {}, `“${pr.quotes[0].text.split(/(?<=\.)\s/)[0]}”`) : null,
        h('p', { style: 'margin:14px 0 0' }, h('a', { href: `#/c/${c.id}/assets` }, 'Read and edit everything →'))),
      h('ul', { class: 'checks' },
        errs.length ? errs.slice(0, 3).map((x) => h('li', {}, h('span', { class: 'i-err' }, '!'), `${x.asset}: ${x.message}`)) : h('li', {}, h('span', { class: 'i-ok' }, '✓'), 'No blocking issues across release, pitches and posts'),
        c.qa.checks.find((x) => x.id === 'AE-4')?.pass ? h('li', {}, h('span', { class: 'i-ok' }, '✓'), 'No invented facts — every number traces to your brief') : null,
        h('li', {}, h('span', { class: 'i-ok' }, '✓'), `${c.assets.pitches.length} pitches under 200 words, each with an opt-out`),
        draftQuote ? h('li', {}, h('span', { class: 'i-warn' }, '●'), `The quote is a draft — send it to ${c.brief.spokesperson.name.startsWith('[TK') ? 'your spokesperson' : c.brief.spokesperson.name}`) : null),
      primaryButton(c)));
}

async function patch(c, body, btn, msg = 'Saved') {
  await busy(btn, 'Saving…', () => api(`campaigns/${c.id}`, { method: 'PATCH', body }));
  toast(msg); route();
}

function qaList(c) {
  const failing = c.qa.checks.filter((x) => !x.pass);
  if (!failing.length) return h('p', { class: 'muted small' }, `All ${c.qa.total} checks pass.`);
  return h('section', { class: 'sec', style: 'margin-bottom:26px' }, h('h4', {}, `Quality check — ${c.qa.passed} of ${c.qa.total} pass`, h('span', {}, c.qa.errors ? badge(`${c.qa.errors} blocking`, 'err') : badge('nothing blocking', 'ok'))),
    h('ul', { class: 'list qa' }, ...failing.map((x) => h('li', {}, badge(x.id, x.severity === 'error' ? 'err' : 'warn'), h('span', { class: 'small' }, h('strong', {}, `${x.asset}: `), x.message)))));
}

function assets(c) {
  const A = c.assets;
  const pane = h('div', {});
  const sections = {
    release: () => {
      const head = h('input', { class: 'head', type: 'text', value: A.pressRelease.headline, 'aria-label': 'Headline' });
      const sub = h('input', { class: 'sub', type: 'text', value: A.pressRelease.subhead, 'aria-label': 'Subhead', placeholder: 'Subhead' });
      const body = h('textarea', { class: 'body', rows: 18, value: A.pressRelease.paragraphs.join('\n\n'), 'aria-label': 'Body, blank line between paragraphs' });
      const about = h('textarea', { class: 'boiler', rows: 3, value: A.pressRelease.boilerplate, 'aria-label': 'Boilerplate' });
      const saveBtn = h('button', { class: 'btn pri', type: 'button' }, 'Save and re-check', kbd('⌘S'));
      const save = () => patch(c, { pressRelease: { headline: head.value.trim(), subhead: sub.value.trim(), paragraphs: body.value.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean), boilerplate: about.value.trim() } }, saveBtn, 'Release saved — checks re-run');
      saveBtn.addEventListener('click', save); state.save = save;
      return h('div', { class: 'stack' }, h('div', { class: 'doc' }, head, sub, body, about),
        h('div', { class: 'row' }, saveBtn, h('button', { class: 'btn ghost', type: 'button', onclick: () => navigator.clipboard?.writeText(A.releaseText).then(() => toast('Release copied as plain text')) }, 'Copy plain text')));
    },
    pitches: () => {
      const all = [...A.pitches, ...A.followUps];
      let cur = 0;
      const subj = h('input', { type: 'text', 'aria-label': 'Subject' });
      const body = h('textarea', { rows: 14, 'aria-label': 'Pitch body' });
      const count = h('div', { class: 'counter' });
      const meta = h('p', { class: 'small muted' });
      const why = h('div', { class: 'why' });
      const rows = all.map((p, i) => h('tr', { tabindex: 0, style: 'cursor:pointer', onclick: () => show(i), onkeydown: (e) => { if (e.key === 'Enter') show(i); } },
        h('td', {}, h('span', { class: 'o' }, p.outlet)), h('td', { class: 'muted' }, p.stage.replace(/_/g, ' ') + (p.conditional ? ' (if declined)' : '')), h('td', {}, p.kind === 'follow_up' ? null : fitChip(p.fit))));
      const upd = () => { const w = body.value.trim().split(/\s+/).length; count.textContent = `${w} words (aim for under 150; max 200) · subject ${subj.value.length}/60`; count.classList.toggle('over', w > 200 || subj.value.length > 60); };
      function show(i) {
        cur = i; const p = all[i];
        rows.forEach((r, k) => r.classList.toggle('sel', k === i));
        subj.value = p.subject; body.value = p.body;
        meta.textContent = `To ${p.name}${p.email ? ` <${p.email}>` : p.addressHidden ? ` (address on file at @${p.emailDomain}; Relay sends to it)` : ''} · ${fmt.dt(p.sendAt, c.brief.timezone)}${p.demo ? ' · test desk, never delivered' : ''}`;
        const r = c.tailoring?.byTarget?.[p.targetId];
        why.replaceChildren(...(r && r.email === p.email && p.kind !== 'follow_up' ? [
          h('div', { class: 'spread', style: 'gap:8px' }, h('strong', {}, 'Why this reporter'), h('div', { class: 'row', style: 'gap:6px' }, fitChip(r), p.tailored ? badge('Written for them') : null)),
          r.angle ? h('p', { style: 'margin:8px 0 0' }, h('span', { class: 'muted' }, 'Angle: '), r.angle) : null,
          r.evidence?.length ? h('ul', { class: 'small' }, ...r.evidence.map((e) => h('li', {}, e.point, e.url ? [' ', h('a', { href: e.url, target: '_blank', rel: 'noopener' }, 'read ↗')] : ''))) : h('p', { class: 'small muted' }, 'No recent work of theirs on this topic was found.'),
          r.offer ? h('p', { class: 'small', style: 'margin:4px 0 0' }, h('span', { class: 'muted' }, 'Offer: '), r.offer) : null,
          r.risk ? h('p', { class: 'small muted', style: 'margin:4px 0 0' }, `Risk: ${r.risk}`) : null,
          h('p', { class: 'small muted', style: 'margin:6px 0 0' }, `Based on ${r.articles?.length || 0} recent article${r.articles?.length === 1 ? '' : 's'}${r.articles?.filter((a) => a.excerpt).length ? `, ${r.articles.filter((a) => a.excerpt).length} read in full` : ''}.`),
        ] : p.kind === 'follow_up' ? [] : [h('p', { class: 'small muted', style: 'margin:0' }, c.tailoring?.summary?.status === 'running' ? 'Being tailored to this reporter now…' : 'Not tailored yet — use “Tailor pitches” on the Media list.')]).filter(Boolean));
        upd();
      }
      body.addEventListener('input', upd); subj.addEventListener('input', upd);
      const saveBtn = h('button', { class: 'btn pri', type: 'button' }, 'Save pitch', kbd('⌘S'));
      const save = () => patch(c, { pitch: { id: all[cur].id, subject: subj.value, body: body.value } }, saveBtn, 'Pitch saved');
      saveBtn.addEventListener('click', save); state.save = save;
      setTimeout(() => show(0));
      return h('div', { class: 'cols2', style: 'grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr)' },
        h('div', { class: 'tablewrap', style: 'max-height:640px;overflow-y:auto' }, h('table', {}, h('tbody', {}, ...rows))),
        h('div', { class: 'stack' }, meta, why, h('label', { class: 'f' }, 'Subject', subj), h('label', { class: 'f' }, 'Body', body), count, h('div', { class: 'row' }, saveBtn)));
    },
    social: () => {
      const limits = { x: 280, bluesky: 300, threads: 500, mastodon: 500, linkedin: 3000 };
      const areas = {};
      const cards = Object.entries(A.social).map(([k, v]) => {
        const ta = h('textarea', { rows: k === 'linkedin' ? 10 : 4, value: v.text });
        const cnt = h('div', { class: 'counter' });
        const upd = () => { const n = ta.value.replace('{link}', 'x'.repeat(23)).length; cnt.textContent = `${n}/${limits[k]}`; cnt.classList.toggle('over', n > limits[k]); };
        ta.addEventListener('input', upd); upd(); areas[k] = ta;
        return h('label', { class: 'f' }, k === 'x' ? 'X' : k, ta, cnt);
      });
      const saveBtn = h('button', { class: 'btn pri', type: 'button' }, 'Save posts', kbd('⌘S'));
      const save = () => patch(c, { social: Object.fromEntries(Object.entries(areas).map(([k, t]) => [k, t.value])) }, saveBtn, 'Posts saved');
      saveBtn.addEventListener('click', save); state.save = save;
      return h('div', { class: 'stack' }, h('p', { class: 'muted small' }, '{link} becomes a tracked newsroom link with UTM tags for each platform.'), h('div', { class: 'cols2' }, ...cards), h('div', { class: 'row' }, saveBtn));
    },
    newsroom: () => h('div', { class: 'stack' }, h('p', { class: 'muted small' }, `Publishes to ${A.newsroomUrl} with NewsArticle and FAQ structured data, RSS, sitemap and llms.txt.`),
      h('iframe', { class: 'preview', title: 'Newsroom page preview', src: `/api/campaigns/${c.id}/newsroom-preview`, sandbox: '' })),
    facts: () => h('div', { class: 'cols2' },
      h('section', { class: 'sec' }, h('h4', {}, 'Fact sheet — the single source of truth'), h('ul', { class: 'list' }, ...A.factSheet.facts.map((f) => h('li', {}, f.text)))),
      h('section', { class: 'sec' }, h('h4', {}, 'Questions people ask AI assistants'), h('ul', { class: 'list' }, ...A.faq.map((f) => h('li', {}, h('strong', {}, f.q), h('div', { class: 'muted' }, f.a)))))),
    wire: () => A.wire ? h('div', { class: 'stack' }, h('p', {}, `Release at ${A.wire.releaseAtLocal}. Recommended: ${A.wire.services.map((s) => `${s.label} (${fmt.range(s.cost[0], s.cost[1], fmt.money)})`).join('; ')}.`),
      h('ul', { class: 'small' }, ...A.wire.checklist.map((x) => h('li', {}, x))), h('div', { class: 'pre mono' }, A.wire.text))
      : h('div', { class: 'empty', style: 'padding:30px 0' }, h('h2', {}, 'No wire needed'), h('p', {}, 'This topic and budget don’t justify one. Coverage comes from direct pitches; search indexing from your newsroom page.')),
    more: () => h('div', { class: 'stack' },
      A.newsletter ? h('section', { class: 'sec' }, h('h4', {}, 'Newsletter to your own list'), h('p', { style: 'margin-top:12px' }, h('strong', {}, 'Subject: '), A.newsletter.subject), h('div', { class: 'pre' }, A.newsletter.body)) : null,
      ...Object.values(A.extras || {}).map((x) => h('section', { class: 'sec' }, h('h4', {}, x.title), h('div', { class: 'pre', style: 'margin-top:12px' }, x.text)))),
  };
  const labels = { release: 'Press release', pitches: `Pitches (${A.pitches.length + A.followUps.length})`, social: 'Social', newsroom: 'Newsroom page', facts: 'Facts & FAQ', wire: 'Wire', more: 'Newsletter & more' };
  const bar = h('div', { class: 'seg', role: 'group', 'aria-label': 'Asset' });
  const show = (k) => { state.save = null; for (const b of bar.children) b.setAttribute('aria-pressed', String(b.dataset.k === k)); pane.replaceChildren(sections[k]()); };
  const commentary = c.plan?.flags?.mode === 'commentary'; // only pitches go out
  for (const [k, l] of Object.entries(labels)) if (!commentary || k === 'pitches') bar.append(h('button', { type: 'button', 'data-k': k, onclick: () => show(k) }, l));
  show(commentary ? 'pitches' : 'release');
  return h('div', {}, qaList(c), bar, pane);
}

// Research runs in the background after a campaign is built; refresh the view when it finishes.
let researchTimer = null;
async function watchResearch(c, tab) {
  clearTimeout(researchTimer);
  const r = await api(`campaigns/${c.id}/research`).catch(() => null);
  if (r?.status !== 'running') return;
  const tick = async () => {
    if (state.campaign?.id !== c.id) return;
    const s = await api(`campaigns/${c.id}/research`).catch(() => null);
    const el = $('#research-progress');
    if (s?.status === 'running') {
      if (el) el.replaceWith(researchPanel(c, s));
      researchTimer = setTimeout(tick, 2000);
    } else if (['overview', 'media'].includes(state.tab)) { toast(s?.status === 'done' ? `Research done — ${s.withEmail} reporters with published addresses` : 'Research finished'); route(); }
  };
  if (tab === 'overview' && !$('#research-progress')) $('.mast')?.after(researchPanel(c, r));
  researchTimer = setTimeout(tick, 1500);
}

function researchPanel(c, r) {
  r ||= c.research || { status: 'idle' };
  const offline = state.status?.research === 'off';
  const pro = state.status?.plan === 'pro';
  const start = (btn) => busy(btn, 'Starting…', () => api(`campaigns/${c.id}/research`, { method: 'POST', body: {} })).then(() => { toast('Researching journalists…'); route(); });
  let title, sub, action = null, meter = null;
  if (r.status === 'running') {
    const p = r.progress || {};
    title = 'Researching journalists…';
    sub = p.step === 'apollo' ? 'Looking up missing addresses…' : `${p.outletsDone || 0} of ${p.outlets || '…'} outlets checked · ${p.withEmail || 0} reporters with an address so far`;
    meter = h('div', { class: 'meter' }, h('span', { style: `width:${p.outlets ? Math.round((p.outletsDone / p.outlets) * 100) : 5}%` }));
  } else if (r.status === 'done') {
    title = `${r.withEmail} reporters with published addresses`;
    const ap = '';
    sub = `${r.reporters} reporters across ${r.outlets} outlets, ${r.deskAddresses} desk addresses, ${r.pagesFetched} pages in ${r.seconds}s${r.blockedByRobots ? ` · ${r.blockedByRobots} pages skipped at the site’s request` : ''}${ap}. Saved to your directory.`;
    action = c.jobs?.length ? null : h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => start(e.currentTarget) }, pro ? 'Re-check addresses' : 'Search again');
  } else if (r.status === 'failed') {
    title = 'Research could not finish'; sub = r.error || '';
    action = h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => start(e.currentTarget) }, 'Try again');
  } else {
    title = 'Find the reporters who cover this'; sub = offline ? 'Needs internet access — research is off on this server.' : 'Relay reads recent bylines on this topic and collects addresses the outlets publish. Nothing is guessed.';
    action = offline || c.jobs?.length ? null : h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => start(e.currentTarget) }, 'Find journalists');
  }
  return h('div', { class: 'research', id: 'research-progress', style: 'margin:20px 0' },
    h('div', {}, h('div', { class: 't' }, title), h('div', { class: 'small muted', style: 'margin-top:4px' }, sub), meter),
    action);
}

// Tailored pitching: progress, then what Relay found (fit per reporter, weak fits held back).
const FIT = { strong: ['Strong fit', 'ok'], possible: ['Possible fit', 'warn'], weak: ['Weak fit', 'err'], unknown: ['Fit unknown', ''] };
function fitChip(r) {
  if (!r || r.relevance === null || r.relevance === undefined) return null;
  const [label, kind] = FIT[r.verdict] || FIT.unknown;
  return h('span', { class: `badge ${kind}`, title: [r.angle, ...(r.evidence || []).map((e) => `• ${e.point}`)].filter(Boolean).join('\n') }, `${label} · ${r.relevance}`);
}
function tailorPanel(c, s) {
  s ||= c.tailoring?.summary || { status: 'idle' };
  if (c.jobs?.length && s.status !== 'done') return null;
  const start = (btn, force) => busy(btn, 'Starting…', () => api(`campaigns/${c.id}/tailor`, { method: 'POST', body: { force } })).then(() => { toast('Reading each reporter’s recent work…'); route(); });
  let title, sub, action = null, meter = null, extra = null;
  if (s.status === 'running') {
    title = 'Tailoring a pitch for each reporter…';
    sub = `${s.done} of ${s.of} reporters done · ${s.articlesRead} of their recent articles read so far. Approval waits until this finishes.`;
    meter = h('div', { class: 'meter' }, h('span', { style: `width:${s.of ? Math.max(5, Math.round((s.done / s.of) * 100)) : 5}%` }));
  } else if (s.status === 'done') {
    title = s.by === 'claude' ? `${s.tailored} pitches written for their reporter` : `${s.strong + s.possible + s.weak} reporters checked against their recent work`;
    sub = `Relay read ${s.articlesRead} recent articles. On the list now: ${s.strong} strong fit${s.strong === 1 ? '' : 's'}, ${s.possible} possible, ${s.weak} weak.${s.heldBack ? ` ${s.heldBack} weak fit${s.heldBack === 1 ? ' was' : 's were'} held back (below, under Removed) — irrelevant pitches are the top reason journalists block senders.` : ''}${s.by !== 'claude' ? ' Add an Anthropic key to have each pitch written for its reporter.' : ''}`;
    action = c.jobs?.length ? null : h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => start(e.currentTarget, true) }, 'Tailor again');
    const held = c.tailoring?.heldBack || [];
    if (held.length) extra = h('ul', { class: 'small muted', style: 'margin:8px 0 0;padding-left:18px' }, ...held.slice(0, 6).map((x) => h('li', {}, `${x.name} (${x.outlet}) — fit ${x.relevance}: ${x.why}`)));
  } else if (s.status === 'failed') {
    title = 'Tailoring could not finish'; sub = s.error || '';
    action = h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => start(e.currentTarget, false) }, 'Try again');
  } else {
    if (c.jobs?.length) return null;
    title = 'Tailor each pitch to its reporter';
    sub = 'Relay reads each reporter’s recent articles, scores how well this story fits their beat, writes their own subject line, hook and angle, and holds back weak fits.';
    action = h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => start(e.currentTarget, false) }, 'Tailor pitches');
  }
  return h('div', { class: 'research', id: 'tailor-progress', style: 'margin:0 0 20px' },
    h('div', {}, h('div', { class: 't' }, title), h('div', { class: 'small muted', style: 'margin-top:4px' }, sub), meter, extra),
    action);
}
let tailorTimer = null;
async function watchTailoring(c) {
  clearTimeout(tailorTimer);
  const s0 = await api(`campaigns/${c.id}/tailor`).catch(() => null);
  if (s0?.status !== 'running') return;
  const tick = async () => {
    if (state.campaign?.id !== c.id) return;
    const s = await api(`campaigns/${c.id}/tailor`).catch(() => null);
    if (s?.status === 'running') { const el = $('#tailor-progress'); if (el) el.replaceWith(tailorPanel(c, s)); tailorTimer = setTimeout(tick, 2500); }
    else { toast(s?.status === 'done' ? `Pitches tailored — ${s.strong} strong fits${s.heldBack ? `, ${s.heldBack} weak held back` : ''}` : 'Tailoring finished'); route(); }
  };
  tailorTimer = setTimeout(tick, 2500);
}

const SOURCE_LABEL = { import: 'Your list', directory: 'Researched', 'directory-desk': 'Outlet desk', demo: 'Test desk' };
const srcKey = (t) => (t.demo ? 'demo' : t.source || 'import');

// ---- journalist card: who they are, the outlet, their latest work, and fit for this campaign ----
let cardLayer = null;
const closeCard = () => { if (cardLayer) { cardLayer.remove(); cardLayer = null; } };
const shortLine = (l) => (l || '').split(' · ').slice(0, 3).join(' · ');
const VIA = { 'author-page': 'From their author page', research: 'Found by Relay research', 'name-search': 'Found by a news search for their name — check the byline', 'news-search': 'Recent coverage at this outlet', 'outlet-feed': 'The outlet’s latest stories — this is a shared inbox, so there’s no byline of its own' };
const INBOX_TIP = 'A shared address (like contact@ or newsroom@) read by whoever is on duty, not a named reporter. Relay greets the team in pitches and ranks named reporters at the same outlet first.';
// Under a name in a list: what kind of address this is, and for shared inboxes, the named reporters Relay knows there.
function whoNote(p) {
  if (p.desk) return h('div', { class: 'small whonote' }, h('span', { class: 'badge inbox', title: INBOX_TIP }, 'Shared inbox'), ' ',
    p.colleagues ? h('button', { class: 'link', type: 'button', onclick: () => openCard(p.id) }, `${p.colleagues} named reporter${p.colleagues === 1 ? '' : 's'} here →`) : h('span', { class: 'muted' }, 'No named reporter yet'));
  if (p.unnamed) return h('div', { class: 'small whonote' }, h('span', { class: 'badge', title: 'Your list has no name for this address. Open it to add one; pitches say “Hi,” until then.' }, 'No name'), ' ', h('span', { class: 'muted' }, p.outlet));
  if (p.nameGuessed) return h('div', { class: 'small muted', title: 'Your list had no name for this address, so Relay read it from the address (first.last). Open to correct it.' }, `${p.outlet} · name from address`);
  return null;
}

async function openCard(id, campaignId, { refresh = false } = {}) {
  closeCard();
  const body = h('div', { class: 'cardbody' }, h('p', { class: 'muted', style: 'padding:28px' }, h('span', { class: 'spinner' }), ' Gathering their recent work and the outlet profile…'));
  const panel = h('aside', { class: 'drawer', role: 'dialog', 'aria-label': 'Journalist details' }, h('button', { class: 'drawer-x', type: 'button', 'aria-label': 'Close', onclick: closeCard }, '×'), body);
  cardLayer = h('div', { class: 'drawer-scrim', onmousedown: (e) => { if (e.target === cardLayer) closeCard(); } }, panel);
  document.body.append(cardLayer);
  panel.focus?.();
  let d;
  try { d = await api(`people/${encodeURIComponent(id)}/card?${new URLSearchParams({ ...(campaignId ? { campaign: campaignId } : {}), ...(refresh ? { refresh: '1' } : {}) })}`); }
  catch (e) { body.replaceChildren(h('p', { style: 'padding:28px' }, e.message)); return; }
  const { person: p, outlet: o, articles, campaign: cp } = d;
  const srcBadges = p.sources.map((x) => { const [l, k] = SRC[x] || [x, '']; return badge(l, k); });
  const reload = () => openCard(id, campaignId);
  const act = async (sel, msg) => { await api(`campaigns/${cp.id}`, { method: 'PATCH', body: { selection: sel } }); toast(msg); reload(); if (state.campaign?.id === cp.id) route(); };
  const campaignBox = cp ? h('div', { class: 'cardcamp' },
    h('div', {}, h('div', { class: 'eyebrow' }, 'This campaign'),
      cp.inCampaign ? h('div', {}, h('strong', {}, `Selected · ${ROLE_LABEL[/^exclusive_backup/.test(cp.role) ? 'backup' : cp.role] || cp.role}`), cp.score != null ? h('span', { class: 'muted' }, ` · fit ${cp.score}`) : null, cp.reason ? h('div', { class: 'small muted' }, cp.reason) : null)
        : h('div', {}, h('strong', {}, cp.removed ? 'Removed from this campaign' : 'Not in this campaign'))),
    cp.locked ? h('span', { class: 'small muted' }, 'Locked after launch')
      : cp.inCampaign ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => act({ remove: [id] }, `Removed ${p.name}`) }, 'Remove')
        : cp.removed ? h('button', { class: 'btn acc sm', type: 'button', onclick: () => act({ restore: [id] }, `Restored ${p.name}`) }, 'Restore')
          : p.kind !== 'desk' && reachable(p) ? h('button', { class: 'btn acc sm', type: 'button', onclick: () => act({ add: [id] }, `Added ${p.name}`) }, 'Add to campaign') : null) : null;
  const outletUrl = `https://${o.domain}`;
  // Your own contacts: correct the name or outlet (e.g. the editor who reads contact@).
  const editable = p.kind === 'contact' && p.id.startsWith('c:');
  const nameIn = h('input', { type: 'text', value: p.desk || p.unnamed ? '' : p.givenName || p.name, placeholder: p.desk ? 'e.g. the editor who reads this inbox' : 'First and last name', 'aria-label': 'Name' });
  const outletIn = h('input', { type: 'text', value: p.outlet, 'aria-label': 'Outlet' });
  const editForm = editable ? h('form', { class: 'editwho', hidden: !p.unnamed, onsubmit: async (e) => {
    e.preventDefault();
    await api(`people/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name: nameIn.value, outlet: outletIn.value } });
    toast('Saved'); reload(); if (state.view === 'journalists') viewJournalists();
  } }, h('label', { class: 'f' }, 'Name', nameIn), h('label', { class: 'f' }, 'Outlet', outletIn), h('div', { class: 'row', style: 'gap:8px' }, h('button', { class: 'btn pri sm', type: 'submit' }, 'Save'), p.unnamed ? null : h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { editForm.hidden = true; editLink.hidden = false; } }, 'Cancel'))) : null;
  const editLink = editable ? h('button', { class: 'link', type: 'button', hidden: Boolean(p.unnamed), onclick: () => { editForm.hidden = false; editLink.hidden = true; nameIn.focus(); } }, p.desk ? 'Know who reads it? Add their name' : 'Edit name or outlet') : null;
  // Shared inboxes and unnamed addresses: who's behind them, and the named reporters Relay knows there.
  const cols = d.colleagues || [];
  const findBtn = h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => busy(e.currentTarget, `Reading ${p.outlet}’s latest stories…`, () => api(`people/${encodeURIComponent(id)}/reporters`, { method: 'POST', body: {} })).then((r) => { toast(r.pending ? 'Still looking — check back in a minute' : r.reporters ? `Found ${r.reporters} named reporter${r.reporters === 1 ? '' : 's'} at ${p.outlet}` : `No bylines found on ${o.domain}`); reload(); if (state.view === 'journalists') viewJournalists(); }) }, `Find reporters at ${p.outlet}`);
  const swap = (x) => (cp && !cp.locked ? (cp.inCampaign
    ? h('button', { class: 'btn acc sm', type: 'button', onclick: () => act({ add: [x.id], remove: [id] }, `${x.name} replaces the shared inbox`) }, 'Use instead')
    : h('button', { class: 'btn ghost sm', type: 'button', onclick: () => act({ add: [x.id] }, `Added ${x.name}`) }, 'Add to campaign')) : null);
  const inboxSec = p.desk || p.unnamed ? h('section', { class: 'cardsec inboxsec' },
    h('h4', {}, p.desk ? 'Who reads this inbox' : 'Who is this?'),
    p.desk
      ? h('p', { class: 'small', style: 'margin:10px 0 0' }, `${p.email} is ${p.outlet}’s ${p.desk}: whoever is on duty reads it. Pitches to it open with “${p.greeting || 'Hello,'}”, and named reporters at ${p.outlet} rank above it. A reporter who covers your topic is far likelier to reply.`)
      : h('p', { class: 'small', style: 'margin:10px 0 0' }, `Your list has no name for ${p.email}, so pitches open with “Hi,”. Add the name and Relay uses it.`),
    cols.length ? h('div', {}, h('div', { class: 'eyebrow', style: 'margin-top:16px' }, `Named reporters at ${p.outlet}`),
      h('ul', { class: 'colleagues' }, ...cols.map((x) => h('li', {},
        h('div', {}, h('button', { class: 'namebtn', type: 'button', onclick: () => openCard(x.id, campaignId) }, x.name), x.verified ? [' ', badge('Verified', 'ok')] : null,
          x.title || x.beats.length ? h('div', { class: 'small muted' }, [x.title, x.beats.map(coverLabel).join(', ')].filter(Boolean).join(' · ')) : null,
          x.latestArticle ? h('div', { class: 'small lastwrote' }, `Wrote${x.latestArticle.date ? ` ${fmt.rel(x.latestArticle.date)}` : ''}: “${String(x.latestArticle.title).slice(0, 70)}”`) : null),
        swap(x)))))
      : p.desk ? h('div', { style: 'margin-top:14px' }, findBtn, h('div', { class: 'small muted', style: 'margin-top:6px' }, `Relay reads ${p.outlet}’s newest stories for bylines, then each reporter’s author page for the address the outlet publishes. Takes up to a minute.`)) : null,
    editLink ? h('div', { style: 'margin-top:12px' }, editLink) : null, editForm) : null;
  body.replaceChildren(...[
    h('header', { class: 'cardhead' },
      h('div', { class: 'src' }, ...srcBadges, ...p.tags.map((t) => badge(t))),
      h('h2', {}, p.name),
      p.desk ? h('div', { class: 'muted' }, h('span', { class: 'badge inbox', title: INBOX_TIP }, 'Shared inbox'), ' ', p.email)
        : h('div', { class: 'muted' }, [p.title, p.outlet, p.nameGuessed ? 'name read from the address' : ''].filter(Boolean).join(' · ')),
      !p.desk && !p.unnamed && editLink ? h('div', { style: 'margin-top:6px' }, editLink) : null,
      !p.desk && !p.unnamed ? editForm : null),
    campaignBox,
    inboxSec,
    h('section', { class: 'cardsec' }, h('h4', {}, 'The outlet', h('a', { href: outletUrl, target: '_blank', rel: 'noopener' }, `${o.domain} ↗`)),
      h('div', { class: 'serif', style: 'font-size:22px;margin-top:10px' }, o.name),
      o.line ? h('div', { class: 'small muted', style: 'margin-top:2px' }, o.line) : null,
      o.summary ? h('p', { style: 'margin:12px 0 6px' }, o.summary) : o.description ? h('p', { style: 'margin:12px 0 6px' }, `“${o.description}”`, h('span', { class: 'small muted' }, ' — the site’s own description')) : h('p', { class: 'small muted', style: 'margin-top:12px' }, 'No description available yet.'),
      o.audience ? h('div', { class: 'small' }, h('strong', {}, 'Readers: '), o.audience) : null,
      o.pitchTip ? h('div', { class: 'tip' }, h('strong', {}, 'What fits: '), o.pitchTip) : null,
      o.summary ? h('div', { class: 'small muted', style: 'margin-top:6px' }, `Summary written by Claude from the site’s description and recent headlines${o.summaryAt ? `, ${o.summaryAt.slice(0, 10)}` : ''}.`) : null),
    h('section', { class: 'cardsec' }, h('h4', {}, p.kind === 'desk' ? 'Recent coverage at this outlet' : p.desk ? `${p.outlet}’s latest stories` : 'Recent articles', p.kind !== 'desk' ? h('button', { class: 'link', type: 'button', onclick: () => openCard(id, campaignId, { refresh: true }) }, 'Refresh') : null),
      articles.length ? h('ol', { class: 'arts' }, ...articles.map((a) => h('li', {},
        h('span', { class: 'when' }, a.date ? fmt.rel(a.date) : ''),
        h('span', {}, a.url ? h('a', { href: a.url, target: '_blank', rel: 'noopener' }, a.title, ' ↗') : a.title, a.topical ? [' ', badge('On topic', 'ok')] : null))))
        : h('p', { class: 'small muted', style: 'margin-top:10px' }, 'No recent articles found yet.'),
      p.recentVia ? h('div', { class: 'small muted', style: 'margin-top:8px' }, VIA[p.recentVia] || '') : null),
    p.prefs?.claimed ? h('section', { class: 'cardsec' }, h('h4', {}, 'Their preferences', badge('Set by them', 'ok')),
      p.prefs.notes ? h('p', { class: 'jnote', style: 'margin:10px 0 0' }, `“${p.prefs.notes}”`) : null,
      h('ul', { class: 'small', style: 'margin:8px 0 0;padding-left:18px' },
        p.prefs.beats.length ? h('li', {}, `Covers: ${p.prefs.beats.join(', ')}`) : null,
        p.prefs.avoid.length ? h('li', {}, `Don’t pitch: ${p.prefs.avoid.join(', ')}`) : null,
        h('li', {}, `At most ${p.prefs.cap} pitch${p.prefs.cap === 1 ? '' : 'es'} a month through Relay`),
        h('li', {}, `${p.prefs.embargo ? 'Embargoes fine' : 'No embargoes'} · ${p.prefs.exclusives ? 'exclusives fine' : 'no exclusives'}${p.prefs.bestTime !== 'any' ? ` · best in the ${p.prefs.bestTime}` : ''}`),
        p.prefs.pausedUntil ? h('li', {}, `Paused until ${p.prefs.pausedUntil}`) : null),
      h('p', { class: 'small muted', style: 'margin:6px 0 0' }, 'Relay applies these automatically for every sender.')) : null,
    h('section', { class: 'cardsec' }, h('h4', {}, 'Contact'),
      h('div', { style: 'margin-top:10px' }, p.email || (p.addressHidden ? hiddenAddress(p) : h('span', { class: 'muted' }, 'No address yet'))),
      h('div', { class: 'small muted' }, p.sources.includes('list') ? 'From your uploaded list' : p.kind === 'desk' ? 'Outlet desk / test address' : p.addressHidden ? 'Found and verified by Relay, which sends your pitches to it. It shows here if they reply to you' : p.email ? 'Found and verified by Relay' : '', p.verifiedAt && !p.sources.includes('list') ? ` · checked ${p.verifiedAt.slice(0, 10)}` : ''),
      Object.keys(p.social || {}).length ? h('div', { class: 'src', style: 'margin-top:8px' }, ...Object.entries(p.social).map(([k, v]) => badge(`${k}: ${v}`))) : null,
      p.profileUrl ? h('div', { class: 'small', style: 'margin-top:6px' }, h('a', { href: p.profileUrl, target: '_blank', rel: 'noopener' }, 'Author page ↗')) : null)].filter(Boolean));
}

// ---- campaign media list: a pick list over Relay's recommendations + your whole database ----
const SRC = {
  import: ['Your list', 'acc'], list: ['Your list', 'acc'], directory: ['Researched', 'ok'], research: ['Researched', 'ok'],
  'directory-desk': ['Outlet desk', ''], demo: ['Test desk', ''],
};
const keyOf = (t) => (t.source === 'import' ? `c:${t.id}` : t.source === 'directory' ? `j:${t.directoryId}` : `t:${t.id}`);
const srcOf = (t) => (t.demo ? 'demo' : t.source || 'import');
const ROLE_LABEL = { exclusive: 'Exclusive', backup: 'Backup', embargo: 'Embargo', launch: 'Launch' };
const roleOf = (t) => (/^exclusive_backup/.test(t.role) ? 'backup' : t.role);

async function selectionPatch(c, selection, msg) {
  await api(`campaigns/${c.id}`, { method: 'PATCH', body: { selection } });
  if (msg) toast(msg);
  route();
}

async function media(c) {
  const locked = Boolean(c.jobs?.length);
  const allowed = await api(`campaigns/${c.id}/roles`).catch(() => ['launch']);
  const filter = { q: '', src: '', ids: null, emails: new Set(), others: [], hidden: 0 };
  const othersBox = h('div', {});
  const counts = (fn) => c.targets.reduce((m, t) => { const k = fn(t); m[k] = (m[k] || 0) + 1; return m; }, {});
  const bySrc = counts(srcOf), byRole = counts(roleOf);
  const tbody = h('tbody', {});
  const draw = () => {
    const q = filter.q.trim().toLowerCase();
    // Same meaning-based search as the Journalists page (server-side), plus plain text for outlet desks.
    const inQuery = (t) => !q || filter.ids?.has(keyOf(t)) || filter.emails.has(String(t.email).toLowerCase()) || `${t.name} ${t.outlet} ${t.email}`.toLowerCase().includes(q);
    const rows = c.targets.filter((t) => (!filter.src || srcOf(t) === filter.src) && inQuery(t));
    drawOthers(rows.length);
    tbody.replaceChildren(...rows.map((t) => {
      const k = keyOf(t);
      const [sl, sk] = SRC[srcOf(t)] || ['Contact', ''];
      const roleSel = h('select', { class: 'mini', 'aria-label': `Role for ${t.name}`, disabled: locked, onchange: (e) => selectionPatch(c, { roles: { [k]: e.target.value } }, `${t.name}: ${ROLE_LABEL[e.target.value]}`) },
        ...allowed.map((r) => h('option', { value: r, selected: roleOf(t) === r }, ROLE_LABEL[r])));
      return h('tr', {},
        h('td', { class: 'pick' }, h('input', { type: 'checkbox', checked: true, disabled: locked, 'aria-label': `Keep ${t.name} in this campaign`, onchange: () => selectionPatch(c, { remove: [k] }, `Removed ${t.name}`) })),
        h('td', {}, h('button', { class: 'namebtn o', type: 'button', onclick: () => openCard(k, c.id) }, t.demo ? t.outlet : t.name),
          h('div', { class: 'small muted' }, t.demo ? 'News desk' : t.desk ? h('span', { class: 'badge inbox', title: INBOX_TIP }, 'Shared inbox') : t.outlet, t.outletLine ? h('span', {}, ` · ${shortLine(t.outletLine).split(' · ').slice(0, 2).join(' · ')}`) : null),
          t.prefs?.claimed ? h('div', { class: 'small jnote' }, badge('Set their own preferences', 'ok'), t.prefs.notes ? ` “${t.prefs.notes}”` : '') : null,
          t.recentArticle && !t.demo ? h('div', { class: 'small lastwrote' }, `${t.desk ? `${t.outlet} published` : 'Wrote'}${t.recentArticle.date ? ` ${fmt.rel(t.recentArticle.date)}` : ''}: “${t.recentArticle.title.slice(0, 70)}”`) : null),
        h('td', {}, t.addressHidden ? hiddenAddress(t) : h('div', { class: 'small' }, t.email), h('div', { class: 'src' }, badge(sl, sk), t.manual ? badge('Added by you') : null,
          null)),
        h('td', {}, roleSel),
        h('td', { class: 'num' }, t.score),
        h('td', { class: 'muted small' }, fitChip(c.tailoring?.byTarget?.[t.id]?.email === t.email ? c.tailoring.byTarget[t.id] : null), fitChip(c.tailoring?.byTarget?.[t.id]) ? h('div', { style: 'margin-top:4px' }, c.tailoring.byTarget[t.id].angle || t.reason) : t.reason));
    }));
    if (!rows.length) tbody.append(h('tr', {}, h('td', { colspan: 6, class: 'muted' }, filter.q ? 'Nobody in this campaign matches — see your database below.' : 'Nobody matches this filter.')));
  };
  // People in your database who match the search but aren't in this campaign yet.
  function drawOthers(inCampaignMatches) {
    if (!filter.q.trim()) { othersBox.replaceChildren(); return; }
    const addable = filter.others.filter(reachable);
    othersBox.replaceChildren(h('section', { class: 'sec', style: 'margin-top:8px' },
      h('h4', {}, `Also in your database — not in this campaign (${filter.others.length})`,
        !locked && addable.length > 1 ? h('button', { class: 'link', type: 'button', onclick: () => selectionPatch(c, { add: addable.map((x) => x.id) }, `Added ${addable.length} journalists`) }, `Add all ${addable.length}`) : null),
      filter.others.length ? h('ul', { class: 'list' }, ...filter.others.slice(0, 100).map((x) => h('li', { style: 'display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:center' },
        h('span', {}, h('button', { class: 'namebtn o', type: 'button', onclick: () => openCard(x.id, c.id) }, x.name), h('span', { class: 'small muted' }, ` · ${x.outlet}`),
          h('div', { class: 'small muted' }, reachable(x) ? [x.fit >= 6 ? 'Strong fit' : x.fit >= 3 ? 'Good fit' : x.fit > 0 ? 'Possible fit' : 'Off topic for this campaign', x.latestArticle ? ` · wrote “${x.latestArticle.title.slice(0, 60)}”` : ''] : 'No address yet — can’t be pitched')),
        locked ? null : h('button', { class: 'btn ghost sm', type: 'button', disabled: !reachable(x), onclick: (e) => busy(e.currentTarget, 'Adding…', () => selectionPatch(c, { add: [x.id] }, `Added ${x.name}`)) }, 'Add'))))
        : h('p', { class: 'small muted', style: 'margin-top:10px' }, inCampaignMatches ? 'Everyone who matches is already in this campaign.' : 'Nobody in your database matches either. Try a broader search, import contacts, or run research.'),
      filter.others.length > 100 ? h('p', { class: 'small muted' }, `Showing 100 of ${filter.others.length}. Narrow the search, or use Add journalists to filter by tag or topic.`) : null,
      filter.hidden ? h('p', { class: 'small muted' }, `${filter.hidden} more researched journalists match but are outside your plan’s view. `, h('a', { href: '#/plans' }, 'See plans →')) : null));
  }
  let searchTimer = null;
  const search = h('input', { type: 'search', placeholder: 'Search this campaign and your whole database…', 'aria-label': 'Search journalists', oninput: (e) => {
    filter.q = e.target.value;
    clearTimeout(searchTimer);
    if (!filter.q.trim()) { filter.ids = null; filter.emails = new Set(); filter.others = []; filter.hidden = 0; draw(); return; }
    searchTimer = setTimeout(async () => {
      const r = await api(`people?${new URLSearchParams({ campaign: c.id, q: filter.q })}`).catch(() => ({ rows: [], hidden: 0 }));
      if (e.target.value !== filter.q) return; // a newer keystroke is on its way
      filter.ids = new Set(r.rows.flatMap((x) => [x.id, x.alsoId].filter(Boolean)));
      filter.emails = new Set(r.rows.map((x) => String(x.email).toLowerCase()).filter(Boolean));
      filter.others = r.rows.filter((x) => !x.inCampaign);
      filter.hidden = r.hidden || 0;
      draw();
    }, 250);
  } });
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Source' });
  const chipSet = [['', `All ${c.targets.length}`], ...Object.entries(bySrc).map(([k, n]) => [k, `${(SRC[k] || [k])[0]} ${n}`])];
  for (const [k, l] of chipSet) chips.append(h('button', { type: 'button', class: 'chip', 'aria-pressed': String(filter.src === k), onclick: (e) => { filter.src = k; for (const b of chips.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); draw(); } }, l));
  draw();
  const dq = c.discovery?.query || {};
  const searched = (dq.terms || []).slice(0, 4);
  return h('div', { class: 'stack' },
    researchPanel(c),
    tailorPanel(c),
    searched.length ? h('p', { class: 'small muted' },
      c.analysis.sector ? `Sector: ${c.analysis.sector}. ` : '',
      `Searched recent news for ${searched.map((t) => `“${t}”`).join(', ')}.`,
      dq.trade?.length ? ` Trade press with recent coverage: ${dq.trade.map((o) => o.name).join(', ')}.` : '',
      c.targeting?.excluded?.journalistPrefs ? ` ${c.targeting.excluded.journalistPrefs} reporter${c.targeting.excluded.journalistPrefs === 1 ? '' : 's'} left out at their own request (their Relay settings).` : '',
      dq.scope === 'local' && dq.local ? ` Media area: outlets based in ${dq.local} (${(dq.areaOutlets || []).length} found${dq.areaBy === 'claude' ? ', checked by Claude' : dq.areaBy === 'guess' ? ', judged from names and coverage' : ''}${c.targeting?.excluded?.outOfArea ? `; ${c.targeting.excluded.outOfArea} outside the area left out` : ''}).` : '') : null,
    locked ? h('div', { class: 'banner' }, 'This campaign has launched, so its media list is locked.') : null,
    h('div', { class: 'spread' },
      h('div', {},
        h('div', { class: 'serif', style: 'font-size:28px;line-height:1.1' }, `${c.targets.length} journalists selected`),
        h('div', { class: 'small muted', style: 'margin-top:4px' }, Object.entries(byRole).map(([r, n]) => `${n} ${ROLE_LABEL[r]?.toLowerCase() || r}`).join(' · '))),
      h('div', { class: 'row' },
        locked ? null : h('button', { class: 'btn pri sm', type: 'button', onclick: () => openAddJournalists(c) }, 'Add journalists', kbd('A')),
        h('a', { class: 'btn ghost sm', href: `/api/campaigns/${c.id}/media-list.csv`, download: 'media-list.csv' }, 'Export CSV'),
        locked ? null : h('button', { class: 'btn ghost sm', type: 'button', title: 'Re-run Relay’s recommendations; your additions and removals are kept', onclick: (e) => patch(c, { retarget: true }, e.currentTarget, 'Recommendations refreshed') }, 'Refresh recommendations'))),
    h('div', { class: 'row', style: 'gap:14px' }, h('div', { style: 'flex:1;min-width:220px;max-width:360px' }, search), chips),
    c.targeting.demoUsed ? h('p', { class: 'small muted', style: 'margin:0' }, 'Test desks (undeliverable .test addresses) fill outlets where no journalist is known yet. Add journalists, run research or import your list before going live.') : null,
    h('div', { class: 'tablewrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, ''), h('th', {}, 'Journalist'), h('th', {}, 'Address'), h('th', {}, 'Role'), h('th', {}, 'Fit'), h('th', {}, 'Why'))),
      tbody)),
    othersBox,
    c.removedTargets?.length ? h('details', { class: 'more' }, h('summary', {}, `Removed from this campaign (${c.removedTargets.length})`, h('span', { class: 'muted small' }, ' — restore anyone')),
      h('ul', { class: 'list' }, ...c.removedTargets.map((r) => h('li', { style: 'display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:center' },
        h('span', {}, r.name, h('span', { class: 'small muted' }, ` · ${r.outlet}${r.email ? ` · ${r.email}` : ''}`)),
        locked ? null : h('button', { class: 'link', type: 'button', onclick: () => selectionPatch(c, { restore: [r.key] }, `Restored ${r.name}`) }, 'Restore'))))) : null,
    c.targeting.suggestions?.length ? h('section', { class: 'sec' }, h('h4', {}, 'Outlets that covered this recently — no journalist known yet', h('a', { href: '#/journalists' }, 'Import contacts →')),
      h('ul', { class: 'list' }, ...c.targeting.suggestions.map((x) => h('li', {}, h('span', { class: 'o', style: 'font-family:var(--serif);font-size:18px' }, x.outlet), x.article ? h('small', { class: 'muted', style: 'display:block' }, `“${x.article.title}”`) : null)))) : null);
}

// Sheet: pick people from the whole database (your list + researched), ranked by fit for this campaign.
async function openAddJournalists(c) {
  knowledge ||= await api('knowledge').catch(() => ({ topics: [] }));
  const st = { q: '', source: '', tag: '', cover: '', picked: new Set() };
  const list = h('ul', { class: 'picklist' });
  const addBtn = h('button', { class: 'btn acc', type: 'button', disabled: true, onclick: async (e) => { await busy(e.currentTarget, 'Adding…', () => api(`campaigns/${c.id}`, { method: 'PATCH', body: { selection: { add: [...st.picked] } } })); closeOverlay(); toast(`Added ${st.picked.size} journalist${st.picked.size === 1 ? '' : 's'}`); route(); } }, 'Add selected');
  const tagSel = h('select', { 'aria-label': 'Tag' });
  const coverSel = h('select', { 'aria-label': 'Topic' });
  const srcSel = h('select', { 'aria-label': 'Source' }, ...[['', 'Everyone'], ['list', 'Your list'], ['research', 'Researched']].map(([v, l]) => h('option', { value: v }, l)));
  const q = h('input', { type: 'search', placeholder: 'Search by name, outlet, country, beat or tag', 'aria-label': 'Search journalists' });
  const selectAll = h('button', { class: 'link', type: 'button' }, 'Select all shown');
  let rows = [];
  const upd = () => { addBtn.disabled = !st.picked.size; addBtn.replaceChildren(st.picked.size ? `Add ${st.picked.size} selected` : 'Add selected'); };
  async function load() {
    const p = new URLSearchParams({ campaign: c.id });
    for (const k of ['q', 'source', 'tag', 'cover']) if (st[k]) p.set(k, st[k]);
    const r = await api(`people?${p}`);
    tagOptions(tagSel, r.facets.tags, st.tag);
    coverOptions(coverSel, r.facets.covers, st.cover);
    rows = r.rows;
    list.replaceChildren(...[...(rows.length ? rows.map((x) => {
      const box = h('input', { type: 'checkbox', checked: x.inCampaign || st.picked.has(x.id), disabled: x.inCampaign || !reachable(x), onchange: (e) => { e.target.checked ? st.picked.add(x.id) : st.picked.delete(x.id); upd(); } });
      const s = x.sources.includes('list') ? SRC.list : SRC.research;
      return h('li', {}, h('label', { class: 'pickrow' }, box,
        h('span', {}, h('span', { class: 'o' }, x.name), h('span', { class: 'small muted' }, ` · ${x.outlet}`), ' ', h('button', { class: 'link', type: 'button', onclick: (e) => { e.preventDefault(); e.stopPropagation(); openCard(x.id, c.id); } }, 'Details'),
          x.outletLine ? h('div', { class: 'small muted' }, shortLine(x.outletLine)) : null,
          h('div', { class: 'src' }, badge(s[0], s[1]), ...x.tags.map((t) => badge(t)), x.latestArticle ? h('span', { class: 'small muted' }, ` “${x.latestArticle.title.slice(0, 60)}”`) : null)),
        h('span', { class: 'small muted' }, x.inCampaign ? 'In campaign' : !reachable(x) ? 'No address yet' : x.fit >= 6 ? 'Strong fit' : x.fit >= 3 ? 'Good fit' : x.fit > 0 ? 'Possible' : 'Off topic')));
    }) : [h('li', { class: 'muted small', style: 'padding:16px' }, 'Nobody in your database matches. Try a broader search, import your list, or run research from the Media list.')]),
      r.hidden ? h('li', { class: 'small muted', style: 'padding:12px 8px' }, `${r.hidden} more researched journalists match but are outside your plan’s view. `, h('a', { href: '#/plans', onclick: closeOverlay }, 'See plans →')) : null].filter(Boolean));
    upd();
  }
  selectAll.addEventListener('click', () => { for (const x of rows) if (!x.inCampaign && reachable(x)) st.picked.add(x.id); load(); });
  let t = null;
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { st.q = q.value; load(); }, 200); });
  srcSel.addEventListener('change', () => { st.source = srcSel.value; load(); });
  tagSel.addEventListener('change', () => { st.tag = tagSel.value; load(); });
  coverSel.addEventListener('change', () => { st.cover = coverSel.value; load(); });
  openOverlay(h('div', { class: 'sheet addsheet', role: 'dialog', 'aria-label': 'Add journalists' },
    h('div', { class: 'addhead' }, h('h2', {}, 'Add journalists'), h('p', { class: 'small muted' }, 'Everyone in your database — your own list and researched reporters — ranked by fit for this campaign.'),
      h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:200px' }, q), h('div', { style: 'width:140px' }, srcSel), h('div', { style: 'width:150px' }, tagSel), h('div', { style: 'width:170px' }, coverSel))),
    list,
    h('div', { class: 'addfoot' }, selectAll, h('div', { class: 'row' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeOverlay }, 'Cancel'), addBtn))));
  q.focus();
  load();
}

// ---- filter dropdowns (tags and topics/covers) with live counts ----
const ACRONYMS = new Set(['ai', 'apac', 'emea', 'eu', 'us', 'uk', 'ev', 'evs', 'hr', 'it', 'b2b', 'b2c', 'saas', 'vc', 'esg', 'pr', 'latam', 'mena', 'iot', 'ar', 'vr', 'ml', 'smb', 'nfl', 'nba']);
function coverLabel(v) {
  const known = Object.fromEntries((knowledge?.topics || []).map((t) => [t.id, t.label]));
  if (known[v]) return known[v];
  const t = String(v).replace(/[-_]+/g, ' ').trim().split(/\s+/).map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w)).join(' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}
function tagOptions(sel, facets, selected) {
  sel.replaceChildren(h('option', { value: '' }, facets.length ? 'Any tag' : 'No tags yet'), ...facets.map((f) => h('option', { value: f.value, selected: f.value === selected }, `${f.value} (${f.count})`)));
  sel.disabled = !facets.length && !selected;
}
function coverOptions(sel, facets, selected) {
  const ids = new Set((knowledge?.topics || []).map((t) => t.id));
  const topics = facets.filter((f) => ids.has(f.value));
  const beats = facets.filter((f) => !ids.has(f.value));
  const opt = (f) => h('option', { value: f.value, selected: f.value === selected }, `${coverLabel(f.value)} (${f.count})`);
  sel.replaceChildren(h('option', { value: '' }, facets.length ? 'Any topic' : 'No topics yet'),
    topics.length ? h('optgroup', { label: 'Campaign topics' }, ...topics.map(opt)) : null,
    beats.length ? h('optgroup', { label: 'Covers' }, ...beats.map(opt)) : null);
  sel.disabled = !facets.length && !selected;
}

// ---- Journalists: one database of your uploaded contacts + researched reporters ----
async function viewJournalists() {
  state.view = 'journalists'; state.campaign = null; setNav('journalists'); renderMode(); state.save = null;
  knowledge ||= await api('knowledge').catch(() => ({ topics: [] }));
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const show = params.get('show') || 'active';
  const [data, plan, campaigns, arts, db] = await Promise.all([api(`people?${params}`), api('plan'), loadList(), api('people/articles').catch(() => null), null]);
  const hv = db ? { coverage: db.coverage } : null; // category names come from the Admin tab's data when linked from there
  const pro = plan.current === 'pro';
  const sel = new Set();
  const setParam = (k, v) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); location.hash = `#/journalists?${p}`; };

  const q = h('input', { type: 'search', value: params.get('q') || '', placeholder: 'Search by name, outlet, country, beat or tag — e.g. “French tech”', 'aria-label': 'Search journalists', title: 'Searches by meaning: France = French = .fr addresses; AI = artificial intelligence; plurals and accents ignored', onkeydown: (e) => { if (e.key === 'Enter') setParam('q', e.target.value); } });

  // Latest articles: progress while the background job runs, or a button to start it.
  const artBanner = h('div', {});
  const drawArts = (st) => {
    if (!st?.enabled) { artBanner.replaceChildren(); return; }
    if (st.running) {
      artBanner.replaceChildren(h('div', { class: 'research', style: 'margin:18px 0 0' },
        h('div', {}, h('div', { class: 't', style: 'font-size:19px' }, 'Finding everyone’s latest articles…'),
          h('div', { class: 'small muted', style: 'margin-top:4px' }, `${st.checked} of ${st.total} checked · ${st.found} with recent articles so far. You can keep working; the list updates when it’s done.`),
          h('div', { class: 'meter' }, h('span', { style: `width:${st.total ? Math.round((st.checked / st.total) * 100) : 3}%` }))), null));
    } else if (st.missing > 0) {
      artBanner.replaceChildren(h('div', { class: 'research', style: 'margin:18px 0 0' },
        h('div', {}, h('div', { class: 't', style: 'font-size:19px' }, `${st.missing} journalists have no recent articles yet`),
          h('div', { class: 'small muted', style: 'margin-top:4px' }, 'Relay reads their author pages on the publication’s site, or searches the news for their name at that outlet.')),
        h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => busy(e.currentTarget, 'Starting…', () => api('people/articles', { method: 'POST', body: {} })).then((r) => { drawArts({ ...r, enabled: true }); pollArts(); }) }, 'Find latest articles')));
    } else artBanner.replaceChildren();
  };
  // Shared inboxes in your list (contact@, newsroom@): offer to find the named reporters behind them.
  const inboxBanner = h('div', {});
  const drawInbox = (st) => {
    const n = data.stats.sharedInboxes || 0;
    if (!n || show === 'dnc') return inboxBanner.replaceChildren();
    const ready = data.stats.sharedWithReporters || 0;
    if (st?.running) return inboxBanner.replaceChildren(h('div', { class: 'research', style: 'margin:18px 0 0' },
      h('div', {}, h('div', { class: 't', style: 'font-size:19px' }, 'Looking for the reporters behind your shared inboxes…'),
        h('div', { class: 'small muted', style: 'margin-top:4px' }, `${st.done} of ${st.total} outlets read · ${st.reporters} named reporter${st.reporters === 1 ? '' : 's'} found so far. You can keep working.`),
        h('div', { class: 'meter' }, h('span', { style: `width:${st.total ? Math.round((st.done / st.total) * 100) : 3}%` }))), null));
    const left = n - ready;
    inboxBanner.replaceChildren(h('div', { class: 'research inboxnote', style: 'margin:18px 0 0' },
      h('div', {}, h('div', { class: 't', style: 'font-size:19px' }, `${n} ${n === 1 ? 'contact in your list is a shared inbox' : 'contacts in your list are shared inboxes'}`),
        h('div', { class: 'small muted', style: 'margin-top:4px' }, 'Addresses like contact@ or newsroom@ reach whoever is on duty, so Relay shows them under the outlet’s name and greets the team. A named reporter who covers your topic is far likelier to reply. ',
          ready ? `${ready} already ${ready === 1 ? 'has' : 'have'} named reporters in Relay: open ${ready === 1 ? 'it' : 'one'} to see them.` : ''),
        st?.finishedAt && !st.running ? h('div', { class: 'small', style: 'margin-top:4px' }, `Last search found ${st.reporters} named reporter${st.reporters === 1 ? '' : 's'} (${st.withEmail} with a published address).`) : null),
      left > 0 ? h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => busy(e.currentTarget, 'Starting…', () => api('people/inboxes', { method: 'POST', body: {} })).then((r) => { drawInbox(r); pollInbox(); }) }, `Find named reporters${left < n ? ` (${left} outlet${left === 1 ? '' : 's'})` : ''}`) : null));
  };
  let inboxTimer = null;
  const pollInbox = () => { clearTimeout(inboxTimer); inboxTimer = setTimeout(async () => {
    if (state.view !== 'journalists') return;
    const st = await api('people/inboxes').catch(() => null);
    if (st?.running) { drawInbox(st); pollInbox(); } else viewJournalists();
  }, 3000); };
  if (data.stats.sharedInboxes) api('people/inboxes').then((st) => { drawInbox(st); if (st?.running) pollInbox(); }).catch(() => drawInbox(null));
  let artTimer = null;
  const pollArts = () => { clearTimeout(artTimer); artTimer = setTimeout(async () => {
    if (state.view !== 'journalists') return;
    const st = await api('people/articles').catch(() => null);
    if (st?.running) { drawArts(st); pollArts(); } else viewJournalists();
  }, 3000); };
  drawArts(arts);
  if (arts?.running) pollArts();
  const srcChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Source' }, ...[['', `All ${data.stats.total}`], ['list', `Your list ${data.stats.list}`], ['research', `Researched ${data.stats.research}`]]
    .map(([v, l]) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String((params.get('source') || '') === v && show !== 'dnc'), onclick: () => { const p = new URLSearchParams(params); p.delete('show'); if (v) p.set('source', v); else p.delete('source'); location.hash = `#/journalists?${p}`; } }, l)),
    h('button', { type: 'button', class: 'chip', 'aria-pressed': String(show === 'dnc'), onclick: () => setParam('show', show === 'dnc' ? '' : 'dnc') }, `Do not contact ${data.stats.doNotContact}`));
  const tagSel = h('select', { 'aria-label': 'Tag', onchange: (e) => setParam('tag', e.target.value) });
  tagOptions(tagSel, data.facets.tags, params.get('tag') || '');
  const coverParam = params.get('cover') || params.get('topic') || '';
  const topicSel = h('select', { 'aria-label': 'Topic', onchange: (e) => { const p = new URLSearchParams(params); p.delete('topic'); if (e.target.value) p.set('cover', e.target.value); else p.delete('cover'); location.hash = `#/journalists?${p}`; } });
  coverOptions(topicSel, data.facets.covers, coverParam);
  const filtered = ['q', 'tag', 'cover', 'topic', 'source', 'show', 'zone', 'verified'].some((k) => params.get(k));
  const catLabel = (id) => hv?.coverage.rows.find((r) => r.id === id)?.label || coverLabel(id);
  const ZONE = { us: 'US', eu: 'EU' };

  const fig = (c, n, d) => h('div', { class: 'fig' }, h('div', { class: 'c' }, c), h('div', { class: 'n' }, fmt.n(n)), d ? h('div', { class: 'd' }, d) : null);

  // Bulk actions for checked rows
  const bulk = h('div', { class: 'bulk', hidden: true });
  const tagInput = h('input', { type: 'text', placeholder: 'Tag, e.g. Tier 1 tech', 'aria-label': 'Tag to add', list: 'tag-list' });
  const campSel = h('select', { 'aria-label': 'Campaign' }, h('option', { value: '' }, 'Add to campaign…'), ...campaigns.filter((x) => !['live', 'monitoring', 'complete'].includes(x.status)).map((x) => h('option', { value: x.id }, x.name)));
  const ids = () => [...sel];
  const refreshBulk = () => { bulk.hidden = !sel.size; bulk.querySelector('.n').textContent = `${sel.size} selected`; };
  bulk.append(h('span', { class: 'n' }), h('div', { class: 'row' },
    h('div', { style: 'width:200px' }, tagInput), h('button', { class: 'btn sm', type: 'button', onclick: async () => { if (!tagInput.value.trim()) return tagInput.focus(); await api('people/tags', { method: 'POST', body: { ids: ids(), add: [tagInput.value.trim()] } }); toast(`Tagged ${sel.size}`); viewJournalists(); } }, 'Add tag'),
    h('div', { style: 'width:220px' }, campSel), h('button', { class: 'btn sm', type: 'button', onclick: async () => { if (!campSel.value) return campSel.focus(); await api(`campaigns/${campSel.value}`, { method: 'PATCH', body: { selection: { add: ids() } } }); toast(`Added ${sel.size} to the campaign`); location.hash = `#/c/${campSel.value}/media`; } }, 'Add'),
    h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { if (!confirm(`Never contact these ${sel.size} people?`)) return; await api('people/do-not-contact', { method: 'POST', body: { ids: ids() } }); toast('Added to do-not-contact'); viewJournalists(); } }, 'Do not contact')));

  const head = h('input', { type: 'checkbox', 'aria-label': 'Select all shown', onchange: (e) => { for (const b of document.querySelectorAll('.prow')) { b.checked = e.target.checked; b.checked ? sel.add(b.value) : sel.delete(b.value); } refreshBulk(); } });
  const removeOne = async (p) => {
    const erase = isAdmin() && state.me?.accounts;
    const msg = p.kind === 'contact' ? `Remove ${p.name} from your list?` : erase || !state.me?.accounts ? `Forget ${p.name}? Their data is deleted for everyone and their address is never collected again.` : `Hide ${p.name}? You won’t see them in your list or campaigns.`;
    if (!confirm(msg)) return;
    await api(`people/${encodeURIComponent(p.id)}`, { method: 'DELETE' }); toast(p.kind === 'contact' ? 'Removed from your list' : erase || !state.me?.accounts ? 'Forgotten and blocked' : 'Hidden'); viewJournalists();
  };
  const importPanel = h('details', { class: 'more', open: !data.stats.total },
    h('summary', {}, 'Import your contact list (CSV)', h('span', { class: 'muted small' }, ' — from Muck Rack, Cision or a spreadsheet')),
    importer(() => viewJournalists()));
  state.primary = { run: () => setParam('q', q.value) };

  render(
    h('div', { class: 'mast' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Your media database'), h('h1', {}, 'Journalists')),
      h('div', { class: 'row' },
        h('a', { class: 'btn ghost sm', href: '/api/people/export.csv?source=list', download: 'my-journalists.csv' }, 'Export your list'),
        pro ? h('a', { class: 'btn ghost sm', href: '/api/people/export.csv', download: 'all-journalists.csv' }, 'Export everyone') : h('a', { class: 'lock', href: '#/plans' }, '🔒 Export researched: Pro'))),
    dbSwitch('people'),
    tip('journalists'),
    h('div', { class: 'statrow' }, fig('Journalists', data.stats.total, 'you can pitch'), fig('From your list', data.stats.list, 'uploaded by you'), fig('Researched', data.stats.research, 'found by Relay'), fig('Need re-checking', data.stats.stale, 'verified over 12 months ago')),
    params.get('verified') || params.get('zone') ? h('div', { class: 'banner', style: 'margin-top:16px' }, `Showing verified ${ZONE[params.get('zone')] || ''} journalists${params.get('verified') ? ` for ${catLabel(params.get('verified'))}` : ''}: each has a working address and a bylined article on the topic in the last 2 years. `, h('a', { href: '#/journalists' }, 'Show everyone')) : null,
    importPanel,
    inboxBanner,
    artBanner,
    h('div', { class: 'row', style: 'margin:22px 0 10px;gap:12px' }, h('div', { style: 'flex:1;min-width:220px' }, q), h('div', { style: 'width:190px' }, tagSel), h('div', { style: 'width:230px' }, topicSel)),
    h('div', { class: 'spread', style: 'align-items:center' }, srcChips,
      filtered ? h('span', { class: 'small' }, `${data.total} match${data.total === 1 ? '' : 'es'} · `, h('a', { href: '#/journalists' }, 'Clear filters')) : null),
    h('datalist', { id: 'tag-list' }, ...data.tags.map((t) => h('option', { value: t.tag }))),
    bulk,
    data.rows.length ? h('div', { class: 'tablewrap', style: 'margin-top:12px' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { class: 'pick' }, head), h('th', {}, 'Journalist'), h('th', {}, 'Address'), h('th', {}, params.get('verified') ? 'Evidence' : 'Covers'), h('th', {}, 'Tags'), h('th', {}, 'Latest piece'), h('th', {}, ''))),
      h('tbody', {}, ...data.rows.map((p) => {
        const s = p.sources.includes('list') ? SRC.list : SRC.research;
        return h('tr', {},
          h('td', { class: 'pick' }, h('input', { type: 'checkbox', class: 'prow', value: p.id, 'aria-label': `Select ${p.name}`, onchange: (e) => { e.target.checked ? sel.add(p.id) : sel.delete(p.id); refreshBulk(); } })),
          h('td', {}, h('button', { class: 'namebtn o', type: 'button', onclick: () => openCard(p.id) }, p.name), whoNote(p),
            p.desk || p.unnamed || p.nameGuessed ? null : h('div', { class: 'small muted' }, p.outlet), p.outletLine ? h('div', { class: 'small muted' }, shortLine(p.outletLine)) : null),
          h('td', {}, p.email ? h('div', { class: 'small' }, p.email) : p.addressHidden ? hiddenAddress(p) : h('span', { class: 'small muted' }, 'No address yet'),
            h('div', { class: 'src' }, badge(s[0], s[1]), p.sources.length > 1 ? badge('+ researched', 'ok') : null, p.stale ? badge('re-check', 'warn') : null,
              p.verifiedIn?.length ? h('span', { class: 'badge ok', title: `Verified for ${p.verifiedIn.map(catLabel).join(', ')}` }, `Verified · ${ZONE[p.zone] || ''}`) : null,
              null)),
          h('td', { class: 'small muted' }, params.get('verified') && p.coverage?.[params.get('verified')]
            ? [h('a', { href: p.coverage[params.get('verified')].url, target: '_blank', rel: 'noopener' }, `“${p.coverage[params.get('verified')].title.slice(0, 60)}”`), h('div', {}, fmt.rel(p.coverage[params.get('verified')].date))]
            : [...p.topics, ...p.beats.slice(0, 3)].map(catLabel).join(', ') || '—'),
          h('td', {}, h('div', { class: 'tags' }, ...p.tags.map((t) => h('button', { class: 'badge tagchip', type: 'button', title: `Show everyone tagged ${t}`, onclick: () => setParam('tag', t) }, t)))),
          h('td', { class: 'small' }, p.latestArticle ? [p.latestArticle.url ? h('a', { href: p.latestArticle.url, target: '_blank', rel: 'noopener' }, p.latestArticle.title.slice(0, 64)) : p.latestArticle.title.slice(0, 64), h('div', { class: 'muted' }, [p.desk ? `${p.outlet}’s latest` : '', p.latestArticle.date ? fmt.rel(p.latestArticle.date) : ''].filter(Boolean).join(' · '))] : arts?.running && (!p.checkedAt || p.desk) ? h('span', { class: 'muted' }, 'Looking…') : p.checkedAt ? h('span', { class: 'muted' }, 'None found') : '—'),
          h('td', {}, h('button', { class: 'link', type: 'button', onclick: () => removeOne(p) }, p.kind === 'contact' ? 'Remove' : (isAdmin() || !state.me?.accounts) ? 'Forget' : 'Hide')));
      }))))
      : h('div', { class: 'empty' }, h('h2', {}, data.stats.total || show === 'dnc' ? 'Nobody matches' : 'No journalists yet'), h('p', {}, data.stats.total || show === 'dnc' ? 'Try another search or filter.' : 'Import your contact list above, or build a campaign — Relay researches the reporters who cover your topic and adds them here.')),
    data.hidden > 0 ? h('div', { class: 'banner', style: 'margin-top:20px' }, `${data.hidden} more researched journalists match. Pro shows your whole database. `, h('a', { href: '#/plans' }, 'See plans →')) : null,
    h('p', { class: 'small muted', style: 'margin-top:20px' }, '“Your list” is what you upload — Relay never changes or shares it. “Researched” journalists are found and kept up to date by Relay; Relay sends your pitches to their addresses, and a journalist who replies becomes your contact. Tags are yours: use them to group journalists, then add a whole tag to a campaign.'));
  refreshBulk();
}

// Switch between the people in the database and the top outlets per sector.
const dbSwitch = (cur) => h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' },
  h('button', { type: 'button', 'aria-pressed': String(cur === 'people'), onclick: () => { location.hash = '#/journalists'; } }, 'People'),
  h('button', { type: 'button', 'aria-pressed': String(cur === 'outlets'), onclick: () => { location.hash = '#/outlets'; } }, 'Top outlets by sector'));

// ---- Top outlets: the publications that matter most per sector, US and EU, with evidence and who Relay knows there ----
const OUTLET_TYPE = { national: 'National', business: 'Business', trade: 'Trade press', specialist: 'Specialist', newsletter: 'Newsletter', broadcast: 'Broadcast', regional: 'Regional' };
async function viewOutlets() {
  state.view = 'outlets'; state.campaign = null; setNav('journalists'); renderMode(); state.save = null;
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const index = await api('mediamap');
  const admin = index.admin;
  const sectors = index.sectors;
  const zone = params.get('zone') === 'eu' ? 'eu' : 'us';
  const sector = params.get('sector') || (sectors.find((x) => x[zone]) || sectors[0])?.id;
  const d = sector ? await api(`mediamap?${new URLSearchParams({ sector, zone })}`) : { outlets: [] };
  const go = (k, v) => { const p = new URLSearchParams(params); p.set(k, v); p.delete('country'); if (k === 'zone' && !p.get('sector')) p.set('sector', sector); location.hash = `#/outlets?${p}`; };

  const sectorSel = h('select', { 'aria-label': 'Sector', onchange: (e) => go('sector', e.target.value) },
    ...sectors.map((x) => h('option', { value: x.id, selected: x.id === sector }, `${x.label}${x[zone] ? ` (${x[zone]})` : ''}`)));
  const zoneChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Region' }, ...[['us', 'United States'], ['eu', 'European Union']]
    .map(([z, l]) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(z === zone), onclick: () => go('zone', z) }, l)));
  const decide = (o, decision) => api('admin/mediamap/decide', { method: 'POST', body: { sector, zone, domain: o.domain, decision } }).then(() => { toast(decision === 'hidden' ? `${o.name} hidden from users` : decision === 'reset' ? 'Back to what the evidence says' : `${o.name} shown to users`); viewOutlets(); });

  const label = sectors.find((x) => x.id === sector)?.label || '';
  // EU lists span many markets: narrow them to one country (ranks stay EU-wide).
  const countries = zone === 'eu' ? [...new Set((d.outlets || []).map((o) => o.country).filter(Boolean))].sort() : [];
  const country = countries.includes(params.get('country')) ? params.get('country') : '';
  const rows = (d.outlets || []).filter((o) => !country || o.country === country);
  const countrySel = countries.length > 1 ? h('select', { 'aria-label': 'Country', onchange: (e) => { const p = new URLSearchParams(params); p.set('sector', sector); p.set('zone', zone); if (e.target.value) p.set('country', e.target.value); else p.delete('country'); location.hash = `#/outlets?${p}`; } },
    h('option', { value: '' }, 'All EU countries'), ...countries.map((c) => h('option', { value: c, selected: c === country }, `${c} (${d.outlets.filter((o) => o.country === c).length})`))) : null;
  const people = (o) => o.onSector ? `${o.onSector} on ${label.toLowerCase()}` : o.journalists ? `${o.journalists} known, none on this sector yet` : 'None known yet';
  const table = rows.length ? h('div', { class: 'tablewrap', style: 'margin-top:14px' }, h('table', { class: 'outlets' },
    h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '#'), h('th', {}, 'Outlet'), h('th', {}, 'Why it matters'), h('th', {}, 'Journalists'), h('th', {}, ''))),
    h('tbody', {}, ...rows.map((o) => h('tr', { class: o.status !== 'confirmed' ? 'dim' : '' },
      h('td', { class: 'num' }, o.rank || '–'),
      h('td', {}, h('strong', {}, o.name), h('div', { class: 'small muted' }, [o.domain, o.country].filter(Boolean).join(' · ')),
        h('div', { class: 'src' }, OUTLET_TYPE[o.type] ? badge(OUTLET_TYPE[o.type]) : null,
          admin && o.status === 'proposed' ? badge('Not confirmed', 'warn') : null, admin && o.status === 'hidden' ? badge('Hidden', 'warn') : null,
          admin && o.decision === 'added' ? badge('Added by you') : null)),
      h('td', { class: 'small' }, o.why ? h('div', {}, o.why) : null,
        o.sample?.[0] && /^https?:\/\//.test(o.sample[0].url) ? h('div', { class: 'muted' }, h('a', { href: o.sample[0].url, target: '_blank', rel: 'noopener' }, `“${o.sample[0].title.slice(0, 80)}”`), ` · ${fmt.rel(o.sample[0].date)}`) : null,
        o.articles ? h('div', { class: 'muted' }, `${o.articles} ${o.articles === 1 ? 'story' : 'stories'} on the sector found this year`) : admin ? h('div', { class: 'muted' }, 'No recent stories found') : null),
      h('td', { class: 'small' }, people(o), o.reachable ? h('div', { class: 'muted' }, `${o.reachable} reachable`) : null),
      h('td', { class: 'small', style: 'white-space:nowrap' }, o.journalists ? h('a', { href: `#/journalists?${new URLSearchParams({ q: o.name })}` }, 'See journalists →') : null,
        admin ? h('div', { class: 'row', style: 'gap:10px;margin-top:4px' },
          o.status !== 'hidden' ? h('button', { class: 'link', type: 'button', onclick: () => decide(o, 'hidden') }, 'Hide') : null,
          o.status !== 'confirmed' ? h('button', { class: 'link', type: 'button', onclick: () => decide(o, 'confirmed') }, 'Show') : null,
          o.decision && o.decision !== 'added' ? h('button', { class: 'link', type: 'button', onclick: () => decide(o, 'reset') }, 'Reset') : null) : null)))))) : null;

  // Administrator: map sectors now, add an outlet by hand, and see the nightly progress.
  let adminBox = null;
  if (admin) {
    const job = index.job || {}, rj = index.research || {};
    const domainIn = h('input', { placeholder: 'outlet.com', 'aria-label': 'Outlet website' });
    const nameIn = h('input', { placeholder: 'Name (optional)', 'aria-label': 'Outlet name' });
    adminBox = h('details', { class: 'more', open: !rows.length },
      h('summary', {}, 'Administrator', h('span', { class: 'muted small' }, job.running ? ` — mapping ${job.current} (${job.done} of ${job.total})` : rj.running ? ` — finding reporters at top outlets (${rj.done} of ${rj.total})` : ` — ${sectors.filter((x) => x.updatedAt).length} of ${sectors.length} sectors mapped`)),
      h('p', { class: 'small muted' }, 'Each night Relay refreshes the five sectors mapped longest ago, then looks for reporters at top outlets where it knows fewer than three on the sector. Hidden outlets stay hidden; outlets you add or show stay on the list.'),
      h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap' },
        h('button', { class: 'btn sm', type: 'button', disabled: job.running, onclick: (e) => busy(e.currentTarget, 'Starting…', () => api('admin/mediamap/run', { method: 'POST', body: { ids: [sector] } })).then(() => { toast(`Mapping ${label}; this takes a few minutes`); setTimeout(viewOutlets, 4000); }) }, `Map ${label} again`),
        h('button', { class: 'btn ghost sm', type: 'button', disabled: job.running, onclick: (e) => { if (!confirm('Map every sector now? It runs in the background for about an hour.')) return; busy(e.currentTarget, 'Starting…', () => api('admin/mediamap/run', { method: 'POST', body: {} })).then(() => { toast('Mapping all sectors in the background'); setTimeout(viewOutlets, 4000); }); } }, 'Map all sectors now')),
      h('form', { class: 'row', style: 'gap:8px;margin-top:12px;flex-wrap:wrap', onsubmit: async (e) => { e.preventDefault(); if (!domainIn.value.trim()) return domainIn.focus(); await api('admin/mediamap/decide', { method: 'POST', body: { sector, zone, domain: domainIn.value, name: nameIn.value, decision: 'added' } }).then(() => { toast('Added'); viewOutlets(); }).catch((err) => toast(err.message)); } },
        h('div', { style: 'width:200px' }, domainIn), h('div', { style: 'width:220px' }, nameIn), h('button', { class: 'btn ghost sm', type: 'submit' }, `Add to ${label} (${zone.toUpperCase()})`)));
    if (job.running || rj.running) setTimeout(() => { if (state.view === 'outlets' && !document.querySelector('.page input:focus')) viewOutlets(); }, 8000);
  }

  render(
    h('div', { class: 'mast' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Your media database'), h('h1', {}, 'Journalists'))),
    dbSwitch('outlets'),
    h('p', { class: 'muted lede2', style: 'margin-top:0' }, 'The publications that matter most in each sector: national and business titles, trade press and specialist sites. Each one is checked against what it actually published on the sector in the past year. Reporters at these outlets rank higher when your story is in their sector.'),
    h('div', { class: 'row', style: 'gap:12px;margin:18px 0 6px;align-items:center;flex-wrap:wrap' }, h('div', { style: 'width:300px;max-width:100%' }, sectorSel), zoneChips, countrySel ? h('div', { style: 'width:220px;max-width:100%' }, countrySel) : null),
    adminBox,
    table || h('div', { class: 'empty' }, h('h2', {}, sectors.some((x) => x.updatedAt) ? `No ${zone === 'eu' ? 'EU' : 'US'} outlets for ${label} yet` : 'Outlets are being mapped'),
      h('p', {}, 'Relay maps a few sectors every night and checks each outlet against its recent coverage. This sector will appear soon.')),
    d.updatedAt ? h('p', { class: 'small muted', style: 'margin-top:16px' }, `Updated ${fmt.rel(d.updatedAt)}. Sources: an editorial review of the sector and live news coverage in the ${zone === 'eu' ? 'EU member states' : 'United States'}.`) : null);
}

function importer(done) {
  const csv = h('textarea', { rows: 6, class: 'mono', placeholder: 'name,email,outlet,domain,beats,timezone,recent_article_title,recent_article_url,recent_article_date,tags\nAlex Kim,alex@example-news.com,Example News,example-news.com,transport;climate,America/Chicago,"Cities add protected bike lanes",https://…,2026-11-02,Tier 1;Friendly' });
  const file = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Choose a CSV file' });
  file.addEventListener('change', async () => { csv.value = await file.files[0].text(); });
  return h('div', { class: 'stack', style: 'margin-top:12px' },
    h('p', { class: 'small muted', style: 'margin:0' }, 'Only name and email are required. Beats improve matching; a recent article enables personalised openers; tags (separated by ;) group people.'),
    file, csv,
    h('div', {}, h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => busy(e.currentTarget, 'Importing…', () => api('contacts/import', { method: 'POST', body: csv.value })).then((r) => { toast(`Added ${r.added}, updated ${r.updated}${r.rejected ? `, skipped ${r.rejected} without a valid email` : ''}`); done(); }) }, 'Import')));
}

// Send from your own domain: the app adds it to its email service and shows the DNS records to add.
function sendingDomainPanel(sd, c, redraw) {
  const domainIn = h('input', { type: 'text', value: sd.domain || String(c.brief.sender.email || '').split('@')[1] || '', placeholder: 'yourcompany.com', 'aria-label': 'Your domain', style: 'max-width:260px' });
  const err = h('div', { class: 'small i-err', role: 'alert' });
  const act = (btn, label, fn) => busy(btn, label, fn).then(redraw).catch((e) => { err.textContent = e.message; });
  const copy = async (text, btn) => { try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; } catch { btn.textContent = 'Select and copy'; } };
  const STATUS = { verified: ['Verified', 'ok'], pending: ['Checking DNS…', 'warn'], not_started: ['Waiting for DNS records', 'warn'], failed: ['Records not found', 'err'], temporary_failure: ['Checking again soon', 'warn'] };
  if (!sd.domain) {
    return h('div', { class: 'domainbox' }, h('strong', {}, 'Send from your own domain'),
      h('p', { class: 'small muted', style: 'margin:4px 0 10px' }, 'Pitches come from your own address, and journalists are more likely to open them. You add three DNS records once; it usually takes a few minutes.'),
      h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap' }, domainIn, h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => act(e.currentTarget, 'Setting up…', () => api('sending/domain', { method: 'POST', body: { domain: domainIn.value } })) }, 'Set up domain')), err);
  }
  const [label, kind] = STATUS[sd.status] || [sd.status || 'Waiting', 'warn'];
  if (sd.status === 'verified') {
    return h('div', { class: 'domainbox' }, h('div', { class: 'spread' }, h('strong', {}, `✓ ${sd.domain} is verified`), h('button', { class: 'link', type: 'button', onclick: (e) => { if (confirm(`Stop sending from ${sd.domain}?`)) act(e.currentTarget, 'Removing…', () => api('sending/domain', { method: 'DELETE' })); } }, 'Remove')),
      h('p', { class: 'small muted', style: 'margin:4px 0 0' }, `Any sender address at ${sd.domain} works in your campaigns.`), err);
  }
  return h('div', { class: 'domainbox' },
    h('div', { class: 'spread' }, h('strong', {}, `Verify ${sd.domain}`), badge(label, kind)),
    h('p', { class: 'small muted', style: 'margin:4px 0 10px' }, 'Add these records at your domain’s DNS provider (where you bought the domain, or Cloudflare), then press Check. Records can take a few minutes to an hour to show up.'),
    h('div', { class: 'tablewrap' }, h('table', { class: 'dnstable' }, h('thead', {}, h('tr', {}, h('th', {}, 'Type'), h('th', {}, 'Name'), h('th', {}, 'Value'), h('th', {}, 'Priority'), h('th', {}, ''))),
      h('tbody', {}, ...sd.records.map((r) => {
        const btn = h('button', { class: 'link', type: 'button', onclick: (e) => copy(r.value, e.currentTarget) }, 'Copy');
        return h('tr', {}, h('td', {}, r.type), h('td', { class: 'mono small' }, r.name), h('td', { class: 'mono small dnsval' }, r.value), h('td', { class: 'num' }, r.priority ?? ''), h('td', {}, btn, r.status === 'verified' ? h('div', { class: 'small i-ok' }, '✓') : null));
      })))),
    sd.error ? h('p', { class: 'small i-err', style: 'margin:8px 0 0' }, sd.error) : null,
    h('div', { class: 'row', style: 'gap:8px;margin-top:10px;flex-wrap:wrap;align-items:center' },
      h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => act(e.currentTarget, 'Checking…', () => api('sending/check', { method: 'POST', body: {} })) }, 'Check now'),
      h('button', { class: 'link', type: 'button', onclick: (e) => act(e.currentTarget, 'Removing…', () => api('sending/domain', { method: 'DELETE' })) }, 'Use a different domain'),
      sd.checkedAt ? h('span', { class: 'small muted' }, `Last checked ${fmt.rel(sd.checkedAt)}`) : null), err);
}

async function launch(c) {
  const [comp, outbox, st] = await Promise.all([api(`campaigns/${c.id}/compliance`), api(`campaigns/${c.id}/outbox`).catch(() => []), api('status').catch(() => ({}))]);
  const PROVIDER = { resend: 'Resend', postmark: 'Postmark', sendgrid: 'SendGrid' };
  const te = c.compliance?.testEmail;
  const testTo = h('input', { type: 'email', value: te?.to || (/^[^\s@\[]+@/.test(c.brief.contact.email || '') ? c.brief.contact.email : ''), placeholder: 'you@yourcompany.com', 'aria-label': 'Send the test email to' });
  const testNote = h('div', { class: 'small', 'aria-live': 'polite' }, te ? (te.ok ? h('span', { class: 'i-ok' }, `✓ Sent ${fmt.rel(te.at)} as ${te.sentAs || te.from} to ${te.to}. Check it arrived (not in spam).`) : [h('span', { class: 'i-err' }, `Last test failed: ${te.error}`), te.hint ? h('div', { class: 'muted' }, te.hint) : null]) : null);
  // The administrator sees the email service's own status; users see how their pitches will go out.
  const conn = h('div', { class: 'small', style: 'margin-top:8px' });
  if (st.email && st.email !== 'outbox' && isAdmin()) {
    conn.replaceChildren(h('span', { class: 'muted' }, 'Checking the connection…'));
    api('email/check').then((r) => conn.replaceChildren(
      r.ok ? h('span', { class: 'i-ok' }, `✓ Connected. ${r.note || ''}`) : h('span', { class: 'i-err' }, `Not working: ${r.error}`),
      r.domains?.length ? h('div', { class: 'muted' }, `Domains: ${r.domains.map((d) => `${d.name} (${d.status.replace(/_/g, ' ')})`).join(', ')}`) : '')).catch((e) => conn.replaceChildren(h('span', { class: 'i-err' }, e.message)));
  }
  const fromBox = h('div', { style: 'margin-top:12px' });
  const domainBox = h('div', {});
  const drawSending = async () => {
    const [who, sd] = await Promise.all([api(`campaigns/${c.id}/sender`).catch(() => null), api('sending').catch(() => null)]);
    if (!who) return;
    const replies = st.replies?.enabled ? `Replies are logged here automatically, then forwarded to ${who.replyTo || 'you'}.` : `Replies come to ${who.replyTo || 'your sender address'}.`;
    fromBox.replaceChildren(
      who.mode === 'own' ? h('p', { style: 'margin:0' }, 'Pitches go out from ', h('strong', {}, who.from), `. ${replies}`)
        : who.mode === 'via' ? h('p', { style: 'margin:0' }, 'Pitches go out as ', h('strong', {}, who.from), `, because ${who.reason}. ${replies} Verify your domain below to send as yourself.`)
          : h('p', { class: 'i-err', style: 'margin:0' }, `Pitches can’t go out yet: ${who.reason}.`),
      h('p', { class: 'small muted', style: 'margin:6px 0 0' }, 'Relay sends every pitch, so journalists’ own settings, limits and opt-outs always apply.'));
    domainBox.replaceChildren(sd && !sd.owner && sd.provider === 'resend' ? sendingDomainPanel(sd, c, drawSending) : '');
  };
  drawSending();
  const delivery = h('section', { class: 'sec' }, h('h4', {}, '3 · Email delivery'),
    st.email && st.email !== 'outbox' ? fromBox
      : h('p', { style: 'margin-top:12px' }, 'No email service is connected yet, so everything goes to the outbox.', isAdmin() ? ' Add RESEND_API_KEY in your Render Environment tab.' : ''),
    domainBox,
    conn,
    st.email && st.email !== 'outbox' ? h('div', { class: 'row', style: 'margin-top:12px;gap:8px;flex-wrap:wrap' }, testTo,
      h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => busy(e.currentTarget, 'Sending…', () => api(`campaigns/${c.id}/test-email`, { method: 'POST', body: { to: testTo.value } })).then((r) => { toast(r.ok ? `Test email sent to ${r.to}` : 'Test email failed'); route(); }) }, 'Send me a test email')) : null,
    testNote);
  const legal = h('input', { type: 'checkbox', checked: c.compliance?.legalBasis === 'legitimate_interest' });
  const addr = h('input', { type: 'text', value: c.brief.postalAddress, placeholder: 'Street, city, postcode, country' });
  const sName = h('input', { type: 'text', value: c.brief.sender.name });
  const sEmail = h('input', { type: 'email', value: c.brief.sender.email });
  const counts = (c.jobs || []).reduce((m, j) => ({ ...m, [j.status]: (m[j.status] || 0) + 1 }), {});
  const locked = ['live', 'monitoring', 'complete'].includes(c.status);
  return h('div', { class: 'split' },
    h('div', { class: 'stack', style: 'gap:30px' },
      h('section', { class: 'sec' }, h('h4', {}, '1 · Mode'),
        h('p', { style: 'margin-top:12px' }, c.mode === 'test' ? 'Test: the whole sequence runs at once into your outbox, with simulated replies and coverage. Safe to run any time.' : 'Live: pitches go to real reporters on schedule — Tue–Thu mornings in their time zone, throttled, with one follow-up. Opt-outs are honoured automatically.'),
        locked ? null : h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => patch(c, { mode: c.mode === 'test' ? 'live' : 'test' }, e.currentTarget, `Switched to ${c.mode === 'test' ? 'live' : 'test'} mode`) }, c.mode === 'test' ? 'Switch to live mode' : 'Back to test mode')),
      h('section', { class: 'sec' }, h('h4', {}, '2 · Sender and compliance'),
        h('div', { class: 'fields', style: 'margin-top:14px' }, h('label', { class: 'f' }, 'Sender name', sName), h('label', { class: 'f' }, 'Sender email', sEmail), h('label', { class: 'f full' }, 'Postal address (CAN-SPAM)', addr),
          h('label', { class: 'check full' }, legal, 'We contact journalists under legitimate interest (GDPR Art. 6(1)(f)) and honour every opt-out immediately.')),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => patch(c, { brief: { postalAddress: addr.value, sender: { name: sName.value, email: sEmail.value } }, compliance: { legalBasis: legal.checked ? 'legitimate_interest' : '' } }, e.currentTarget, 'Saved') }, 'Save')),
      delivery,
      c.jobs?.length ? h('details', { class: 'sec', open: c.jobs.length <= 25 }, h('summary', { style: 'cursor:pointer' }, h('h4', { style: 'display:inline-flex;width:100%' }, `Send log — ${c.jobs.length} items`, h('span', {}, Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(' · ')))),
        h('div', { class: 'tablewrap', style: 'border-top:0' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Stage'), h('th', {}, 'Item'), h('th', {}, 'Due'), h('th', {}, 'Status'))),
          h('tbody', {}, ...c.jobs.map((j) => h('tr', {}, h('td', {}, j.stage.replace(/_/g, ' ')), h('td', {}, `${j.type}: ${j.ref.replace(/^[a-z_]+:/, '').replace(/^desk_/, '')}`), h('td', { class: 'num muted' }, fmt.dt(j.dueAt, c.brief.timezone)),
            h('td', {}, badge(j.status, { done: 'ok', failed: 'err', pending: 'warn' }[j.status] || ''), j.reason ? h('div', { class: 'small muted' }, j.reason) : null))))))) : null,
      outbox.length ? h('details', { class: 'sec' }, h('summary', { style: 'cursor:pointer' }, h('h4', { style: 'display:inline-flex;width:100%' }, `Outbox — ${outbox.length} files`, h('span', {}, 'every email, post and wire file'))),
        h('ul', { class: 'list small' }, ...outbox.slice(0, 300).map((f) => h('li', {}, h('a', { href: `/api/campaigns/${c.id}/outbox/${f}`, target: '_blank', rel: 'noopener' }, f))))) : null),
    h('div', { class: 'vr' }),
    h('aside', {},
      h('section', { class: 'sec' }, h('h4', {}, c.mode === 'live' ? 'Before going live' : 'Needed for live mode'),
        h('ul', { class: 'checks' }, ...comp.checks.map((x) => h('li', {}, h('span', { class: x.pass ? 'i-ok' : c.mode === 'live' ? 'i-err' : 'muted' }, x.pass ? '✓' : '○'), x.label)))),
      c.approvedAt ? h('p', { class: 'small muted', style: 'margin-top:16px' }, `Approved by ${c.approvedBy}, ${fmt.dt(c.approvedAt)}.`) : null,
      c.mode === 'live' && c.status === 'live' ? h('button', { class: 'btn ghost block', type: 'button', style: 'margin-top:16px', onclick: (e) => busy(e.currentTarget, 'Sending…', () => api(`campaigns/${c.id}/run-due`, { method: 'POST', body: {} })).then(() => route()) }, 'Send due messages now') : null,
      primaryButton(c)));
}

function results(c) {
  if (!c.jobs?.length) return h('div', { class: 'empty' }, h('h2', {}, 'Not launched yet'), h('p', {}, 'Run the test to see the whole sequence and a simulated report.'), h('div', { style: 'max-width:340px;margin:20px auto 0' }, primaryButton(c)));
  const url = h('input', { type: 'url', placeholder: 'https://' });
  const title = h('input', { type: 'text', placeholder: 'Headline' });
  const outlet = h('input', { type: 'text', placeholder: 'Outlet' });
  const tsel = h('select', {}, ...c.targets.map((t) => h('option', { value: t.id }, `${t.outlet} — ${t.name}`)));
  const ksel = h('select', {}, ...[['interested', 'Interested, wants an interview'], ['declined', 'Declined'], ['question', 'Asked a question'], ['not_my_beat', 'Not my beat (suppress)'], ['opt_out', 'Opt-out (suppress)']].map(([v, l]) => h('option', { value: v }, l)));
  return h('div', { class: 'stack', style: 'gap:28px' },
    h('div', { class: 'row' },
      c.mode === 'test' && !c.simulation ? h('button', { class: 'btn pri', type: 'button', onclick: (e) => busy(e.currentTarget, 'Simulating…', () => api(`campaigns/${c.id}/simulate`, { method: 'POST', body: {} })).then(() => route()) }, 'Simulate outcomes') : null,
      h('button', { class: 'btn ghost', type: 'button', onclick: (e) => busy(e.currentTarget, 'Searching the news…', () => api(`campaigns/${c.id}/monitor`, { method: 'POST', body: {} })).then((r) => { toast(r.ok ? `Found ${r.found} mention(s), ${r.added} new` : `Monitoring unavailable: ${r.reason}`); route(); }) }, 'Check coverage now'),
      h('a', { class: 'btn ghost', href: `/api/campaigns/${c.id}/report.html`, target: '_blank', rel: 'noopener' }, 'Open report'),
      h('a', { class: 'btn ghost', href: `/api/campaigns/${c.id}/export.json`, download: `${c.id}.json` }, 'Export JSON')),
    (() => {
      const rs = c.events.filter((e) => e.type === 'rating');
      if (!rs.length) return null;
      const yes = rs.filter((e) => e.value === 'relevant').length;
      return h('section', { class: 'sec' }, h('h4', {}, 'Reporters’ ratings', h('span', {}, 'one click, from the pitch footer')),
        h('p', { style: 'margin-top:12px' }, `${yes} of ${rs.length} reporter${rs.length === 1 ? '' : 's'} who rated it found it relevant.`, rs.length - yes ? ` ${rs.length - yes} said it wasn’t their beat; Relay won’t pitch them on this topic again.` : ''),
        h('ul', { class: 'small', style: 'margin:6px 0 0;padding-left:18px' }, ...rs.map((e) => h('li', {}, `${e.outlet || e.email}: ${e.value === 'relevant' ? 'relevant' : 'not my beat'}`))));
    })(),
    repliesInbox(c),
    h('iframe', { class: 'preview', title: 'Campaign report', src: `/api/campaigns/${c.id}/report.html`, style: 'height:1100px' }),
    h('div', { class: 'cols2' },
      h('section', { class: 'sec stack' }, h('h4', {}, 'Log a reply'), h('label', { class: 'f' }, 'Reporter', tsel), h('label', { class: 'f' }, 'Reply', ksel),
        h('div', {}, h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => busy(e.currentTarget, 'Saving…', () => api(`campaigns/${c.id}/replies`, { method: 'POST', body: { targetId: tsel.value, kind: ksel.value } })).then(() => { toast('Reply logged'); route(); }) }, 'Save reply'))),
      h('section', { class: 'sec stack' }, h('h4', {}, 'Add coverage'), h('label', { class: 'f' }, 'Link', url), h('label', { class: 'f' }, 'Headline', title), h('label', { class: 'f' }, 'Outlet', outlet),
        h('div', {}, h('button', { class: 'btn ghost sm', type: 'button', onclick: (e) => busy(e.currentTarget, 'Saving…', () => api(`campaigns/${c.id}/coverage`, { method: 'POST', body: { url: url.value, title: title.value, outlet: outlet.value } })).then(() => { toast('Coverage added'); route(); }) }, 'Add')))));
}

// Journalists' replies: logged automatically (Resend inbound) or by hand. Simulated replies are left out.
const REPLY_LABEL = { interested: ['Interested', 'ok'], declined: ['Declined', ''], question: ['Question', 'warn'], not_my_beat: ['Not my beat', ''], opt_out: ['Opt-out', 'err'], auto_reply: ['Out of office', ''], other: ['Replied', ''] };
function repliesInbox(c) {
  const evs = c.events.filter((e) => (e.type === 'reply' || e.type === 'auto_reply') && !e.simulated).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (!evs.length) return null;
  const who = (id) => c.targets.find((t) => t.id === id);
  return h('section', { class: 'sec' }, h('h4', {}, `Replies — ${evs.filter((e) => e.type === 'reply').length}`, h('span', {}, 'newest first')),
    h('ul', { class: 'list replies' }, ...evs.map((e) => {
      const t = who(e.targetId);
      const [label, kind] = REPLY_LABEL[e.type === 'auto_reply' ? 'auto_reply' : e.kind] || [e.kind, ''];
      return h('li', {},
        h('div', { class: 'spread', style: 'gap:10px' },
          h('div', {}, h('strong', {}, t?.demo ? t.outlet : t?.name || 'Unknown'), h('span', { class: 'muted small' }, ` · ${t?.outlet || e.outlet || ''}`)),
          h('div', { class: 'row', style: 'gap:6px' }, badge(label, kind), e.auto ? badge('Logged automatically') : e.message ? null : badge('Logged by you'), h('span', { class: 'small muted' }, fmt.ago(e.at)))),
        e.note && e.note !== e.message?.text ? h('p', { class: 'small', style: 'margin:6px 0 0' }, e.note) : null,
        e.message?.text ? h('details', { class: 'small' }, h('summary', { class: 'muted', style: 'cursor:pointer' }, e.message.subject || 'Their message'), h('pre', { class: 'msg' }, e.message.text)) : null,
        e.auto && e.forwarded === false && e.forwardError ? h('div', { class: 'small i-err' }, `Not forwarded to your inbox: ${e.forwardError}`) : null);
    })));
}

// ------------------------------------------------------------------ opportunities (story radar)

// Every morning Relay scans the news for stories your spokesperson can comment on, drafts the comment, and finds
// the reporters on each story. One click turns a story into an expert-commentary pitch.
let radarTimer = null;
async function viewOpportunities() {
  clearTimeout(radarTimer);
  state.view = 'opportunities'; state.campaign = null; setNav('opportunities'); renderMode(); state.save = null;
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const r = await api('radar');
  if (!r.profile || params.get('edit')) return renderRadarSetup(r);
  const show = params.get('show') || 'new';
  const by = (st) => r.opportunities.filter((o) => o.status === st);
  const rows = by(show);
  const scan = (btn) => busy(btn, 'Starting…', () => api('radar/scan', { method: 'POST', body: {} })).then(() => { toast('Scanning the news — this takes a minute or two'); setTimeout(viewOpportunities, 1500); });
  state.primary = { run: () => { if (!r.running) scan($('#radar-scan')); } };
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' }, ...[['new', `New ${by('new').length}`], ['saved', `Saved ${by('saved').length}`], ['pitched', `Pitched ${by('pitched').length}`]]
    .map(([v, l]) => h('a', { class: 'chip', href: `#/opportunities?show=${v}`, 'aria-pressed': String(v === show) }, l)));
  const last = r.lastScanAt ? `scanned ${fmt.rel(r.lastScanAt)}${r.lastScan ? ` · ${r.lastScan.articles} stories read, ${r.lastScan.added} new` : ''}` : 'not scanned yet';
  render(
    h('div', { class: 'mast' },
      h('div', {}, h('div', { class: 'eyebrow' }, `Story radar · ${last}`), h('h1', {}, 'Opportunities')),
      h('div', { class: 'row', style: 'gap:8px' },
        h('a', { class: 'btn ghost sm', href: '#/opportunities?edit=1' }, 'What we comment on'),
        h('button', { class: 'btn pri sm', id: 'radar-scan', type: 'button', disabled: r.running, onclick: (e) => scan(e.currentTarget) }, r.running ? 'Scanning…' : 'Scan now'))),
    tip('opportunities'),
    h('p', { class: 'muted lede2' }, `Stories from the last two days where ${r.profile.spokespeople.map((x) => x.name).join(' or ')} can add a useful comment. Reporters on deadline want expert sources fast, so pitch the same day.`),
    r.running ? h('div', { class: 'banner' }, 'Scanning today’s news for your topics… new opportunities appear here when it’s done.') : null,
    !r.claude ? h('div', { class: 'banner' }, 'Without Claude, Relay lists on-topic stories but doesn’t draft comments or judge fit. Add an Anthropic key to turn that on.') : null,
    h('div', { class: 'spread', style: 'margin:18px 0 8px' }, chips, h('span', { class: 'small muted' }, `Topics: ${r.profile.topics.join(', ')}`)),
    rows.length ? h('div', { class: 'opplist' }, ...rows.map((o) => oppCard(o, r.profile)))
      : h('div', { class: 'empty' }, h('h2', {}, show === 'new' ? (r.lastScanAt ? 'Nothing worth commenting on right now' : 'No scan yet') : `Nothing ${show}`),
        h('p', {}, show === 'new' ? (r.lastScanAt ? 'Relay checks the news again tomorrow morning. If this happens often, widen the topics you watch.' : 'Press Scan now to look at the last two days of news.') : 'Opportunities you save or pitch show up here.')));
  if (r.running) radarTimer = setTimeout(() => { if (state.view === 'opportunities' && !document.querySelector('.opplist textarea:focus')) viewOpportunities(); }, 5000);
}

function oppCard(o, profile) {
  const hoursLeft = (new Date(o.expiresAt) - Date.now()) / 3600000;
  const when = hoursLeft <= 0 ? ['Window closed', ''] : hoursLeft < 6 ? ['Closing soon', 'warn'] : [`About ${Math.round(hoursLeft)} h left`, ''];
  const fit = o.score >= 75 ? ['Strong fit', 'ok'] : o.score >= 55 ? ['Good fit', ''] : ['Possible fit', ''];
  const sps = profile.spokespeople;
  const spSel = sps.length > 1 ? h('select', { class: 'mini', 'aria-label': 'Spokesperson' }, ...sps.map((x) => h('option', { value: x.name, selected: x.name === o.spokesperson.name }, x.name))) : null;
  const spName = () => (spSel ? spSel.value : o.spokesperson.name || sps[0]?.name);
  const comment = h('textarea', { rows: 4, value: o.comment || '', placeholder: `What would ${spName()} say about this? Two or three sentences, quotable on their own.`, 'aria-label': 'Comment' });
  const picks = new Set(o.journalists.filter((j) => j.id && j.hasAddress).slice(0, 5).map((j) => j.id));
  const btn = h('button', { class: 'btn pri sm', type: 'button' });
  const upd = () => { btn.textContent = picks.size ? `Pitch to ${picks.size} reporter${picks.size === 1 ? '' : 's'}` : 'Choose reporters'; btn.disabled = !picks.size || !comment.value.trim() || o.status === 'pitched'; };
  comment.addEventListener('input', upd);
  btn.addEventListener('click', async () => {
    const res = await busy(btn, 'Preparing…', () => api(`radar/${o.id}/pitch`, { method: 'POST', body: { comment: comment.value.trim(), spokesperson: spName(), journalists: [...picks] } }));
    toast('Commentary pitch ready — check it, then approve and launch');
    location.hash = `#/c/${res.campaignId}/assets`;
  });
  const reporters = o.journalists.length ? h('ul', { class: 'opprep' }, ...o.journalists.map((j) => {
    const box = h('input', { type: 'checkbox', checked: picks.has(j.id), disabled: !j.id || !j.hasAddress || o.status === 'pitched', onchange: (e) => { e.target.checked ? picks.add(j.id) : picks.delete(j.id); upd(); } });
    return h('li', {}, h('label', { class: 'pickrow' }, box,
      h('span', {}, h('span', { class: 'o' }, j.name), h('span', { class: 'muted' }, ` · ${j.outlet}`), h('div', { class: 'small muted' }, j.reason)),
      h('span', { class: 'src' }, j.wrote ? badge('Wrote this story', 'ok') : null, j.verified ? badge('Verified') : null, !j.hasAddress ? badge('No address yet') : null)));
  })) : h('p', { class: 'small muted' }, 'No reporters on this story in the database yet. Research adds more every day.');
  upd();
  const status = (st, msg) => api(`radar/${o.id}`, { method: 'POST', body: { status: st, comment: comment.value } }).then(() => { toast(msg); viewOpportunities(); });
  return h('article', { class: `oppcard${o.status === 'pitched' ? ' done' : ''}` },
    h('div', { class: 'opptop' }, h('div', { class: 'src' }, badge(`${fit[0]} · ${o.score}`, fit[1]), badge(when[0], when[1])), h('span', { class: 'small muted' }, `${o.outlet}${o.date ? ` · ${fmt.rel(o.date)}` : ''}`)),
    h('h3', { class: 'opph' }, o.url ? h('a', { href: o.url, target: '_blank', rel: 'noopener' }, o.title || o.headline) : o.title || o.headline),
    o.related?.length ? h('div', { class: 'small muted' }, 'Also covered by ', ...o.related.flatMap((x, i) => [i ? ', ' : '', x.url ? h('a', { href: x.url, target: '_blank', rel: 'noopener' }, x.outlet || 'another outlet') : x.outlet])) : null,
    o.why ? h('p', { class: 'oppwhy' }, o.why, o.angle ? h('span', { class: 'muted' }, ` Angle: ${o.angle}`) : '') : null,
    h('div', { class: 'oppgrid' },
      h('div', {}, h('label', { class: 'f' }, h('span', {}, 'Comment from ', spSel || h('strong', {}, o.spokesperson.name || sps[0]?.name)), comment),
        h('p', { class: 'small muted', style: 'margin:6px 0 0' }, o.by === 'claude' ? 'Drafted by Relay from your profile. Make it sound like you: it’s sent exactly as written.' : 'Write the comment in your own words.')),
      h('div', {}, h('div', { class: 'f', style: 'margin-bottom:6px' }, 'Send to'), reporters)),
    h('div', { class: 'oppacts' },
      o.status === 'pitched' ? h('a', { class: 'btn ghost sm', href: `#/c/${o.campaignId}` }, 'Open the pitch') : btn,
      o.status !== 'pitched' && o.status !== 'saved' ? h('button', { class: 'link', type: 'button', onclick: () => status('saved', 'Saved for later') }, 'Save for later') : null,
      o.status !== 'pitched' ? h('button', { class: 'link', type: 'button', onclick: () => status('dismissed', 'Dismissed') }, 'Dismiss') : null));
}

function renderRadarSetup(r) {
  const p = r.profile || r.suggestion || {};
  const sp = [...(p.spokespeople || []), {}, {}].slice(0, 2);
  const inp = (name, value, attrs = {}) => h('input', { type: 'text', name, value: value || '', ...attrs });
  const f = (label, control, hint) => h('label', { class: 'f' }, label, control, hint ? h('span', { class: 'hint' }, hint) : null);
  const form = h('form', { class: 'radarform', onsubmit: (e) => e.preventDefault() },
    h('div', { class: 'fields' },
      f('Organisation', inp('org', p.org)),
      f('Website', inp('website', p.website, { placeholder: 'yourcompany.com' })),
      h('label', { class: 'f full' }, 'What you do', h('textarea', { name: 'about', rows: 2, value: p.about || '', placeholder: 'One or two sentences. Comments only use facts from here.' })),
      h('label', { class: 'f full' }, 'Topics to watch', inp('topics', (p.topics || []).join(', '), { placeholder: 'e-bike tariffs, micromobility, city cycling' }), h('span', { class: 'hint' }, 'Comma-separated: the subjects your spokespeople can speak to with authority.')),
      f('Sectors', inp('sectors', (p.sectors || []).join(', '), { placeholder: 'transport' })),
      h('label', { class: 'f' }, 'News region', h('select', { name: 'region' }, ...[['us', 'United States'], ['uk', 'United Kingdom'], ['eu', 'Europe (English)'], ['de', 'Germany'], ['fr', 'France'], ['fi', 'Finland'], ['se', 'Sweden'], ['ca', 'Canada'], ['au', 'Australia'], ['in', 'India'], ['sg', 'Singapore'], ['jp', 'Japan']].map(([v, l]) => h('option', { value: v, selected: (p.region || 'us') === v }, l)))),
      ...sp.flatMap((x, i) => [
        f(i ? 'Second spokesperson (optional)' : 'Spokesperson', inp(`sp${i}name`, x.name, { placeholder: 'Name' })),
        f('Title', inp(`sp${i}title`, x.title, { placeholder: 'CEO' })),
        h('label', { class: 'f full' }, `What ${x.name || (i ? 'they' : 'they')} can speak to`, inp(`sp${i}exp`, x.expertise, { placeholder: 'e.g. pricing, supply chains, city transport policy' })),
      ]),
      h('label', { class: 'f full' }, 'Stay away from', inp('avoid', p.avoid, { placeholder: 'e.g. politics, competitors by name, anything about lawsuits' })),
      state.me?.user ? null : f('Replies go to', inp('contactEmail', p.contactEmail, { type: 'email', placeholder: 'you@company.com' }))));
  const save = async (btn) => {
    const d = Object.fromEntries(new FormData(form));
    const body = { org: d.org, website: d.website, about: d.about, topics: d.topics, sectors: d.sectors, region: d.region, avoid: d.avoid, contactEmail: d.contactEmail,
      spokespeople: [0, 1].map((i) => ({ name: d[`sp${i}name`], title: d[`sp${i}title`], expertise: d[`sp${i}exp`] })).filter((x) => x.name?.trim()) };
    await busy(btn, 'Saving…', () => api('radar/profile', { method: 'PUT', body }));
    if (!r.profile) await api('radar/scan', { method: 'POST', body: {} }).catch(() => null);
    toast(r.profile ? 'Saved' : 'Saved — scanning today’s news now');
    location.hash = '#/opportunities';
  };
  state.primary = { run: () => save($('#radar-save')) };
  render(
    h('div', { class: 'mast' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Story radar'), h('h1', {}, r.profile ? 'What we comment on' : 'Opportunities')),
      r.profile ? h('a', { class: 'btn ghost sm', href: '#/opportunities' }, 'Back') : null),
    r.profile ? null : h('div', { class: 'radarintro' },
      h('p', { class: 'hero2' }, 'Get quoted in today’s stories, not just your announcements.'),
      h('p', { class: 'muted' }, 'Every morning Relay reads the last two days of news on your topics, picks the stories where your spokesperson can add something useful, drafts the comment for you to approve, and finds the reporters on each story. One click sends it to them. Reporters value expert sources and speed; this gives them both.'),
      r.suggestion ? h('p', { class: 'small muted' }, 'We’ve filled this in from your campaigns. Check it, add what your spokesperson can speak to, and save.') : null),
    form,
    h('div', { class: 'actions' }, h('button', { class: 'btn pri', id: 'radar-save', type: 'button', onclick: (e) => save(e.currentTarget) }, r.profile ? 'Save' : 'Save and scan the news', kbd('⌘↵')),
      r.profile ? h('label', { class: 'check', style: 'margin-left:12px' }, h('input', { type: 'checkbox', checked: r.profile.daily !== false, onchange: async (e) => { await api('radar/profile', { method: 'PUT', body: { ...r.profile, daily: e.target.checked } }); toast(e.target.checked ? 'Daily scan on' : 'Daily scan off'); } }), 'Scan every morning') : null));
}

// ------------------------------------------------------------------ admin

// The Admin tab: the shared journalist database, the daily research that fills it, users and system health.
// Sections: Overview (what needs attention + numbers + growth), Research, Coverage, Users, System.
const ADMIN_TABS = [['overview', 'Overview'], ['research', 'Research'], ['coverage', 'Coverage'], ['addresses', 'Addresses'], ['users', 'Users'], ['inquiries', 'Inquiries'], ['system', 'System']];
const STATE_LABEL = { ok: ['Working', 'ok', '✓'], off: ['Off', '', '–'], info: ['Info', '', 'i'], warning: ['Needs attention', 'warn', '!'], critical: ['Not working', 'err', '✕'] };
let adminTimer = null;

async function viewAdmin(sub = 'overview') {
  clearTimeout(adminTimer);
  state.view = 'admin'; state.campaign = null; setNav('admin'); renderMode(); state.save = null;
  if (!isAdmin()) { render(h('div', { class: 'empty' }, h('h2', {}, 'Admin only'), h('p', {}, 'This page is for the administrator.'))); return; }
  if (!ADMIN_TABS.some(([k]) => k === sub)) sub = 'overview';
  const ov = await api('admin/overview').catch((e) => ({ error: e.message }));
  if (ov.error) { render(h('div', { class: 'empty' }, h('h2', {}, 'Couldn’t load Admin'), h('p', {}, ov.error))); return; }
  const R = ov.db.research;
  const running = Boolean(R.running);
  const runNow = (btn) => busy(btn, 'Starting…', () => api('harvest/run', { method: 'POST', body: {} })).then(() => { toast('Daily research started — progress shows here'); setTimeout(() => viewAdmin(sub), 1200); });
  state.primary = { run: () => { if (!running) runNow($('#admin-run')); } };
  const body = h('div', { class: 'admin' });
  render(
    h('div', { class: 'mast' },
      h('div', {}, h('div', { class: 'eyebrow' }, `Administration · updated ${new Date(ov.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`), h('h1', {}, 'Admin')),
      h('div', { class: 'row', style: 'gap:8px' },
        h('a', { class: 'btn ghost sm', href: '/api/admin/database.csv', download: 'relay-journalists.csv' }, 'Export database'),
        h('button', { class: 'btn pri sm', id: 'admin-run', type: 'button', disabled: running, onclick: (e) => runNow(e.currentTarget) },
          running ? `Researching… ${R.running.done || 0}/${R.running.of || '…'}` : 'Run research now'))),
    h('nav', { class: 'tabs', 'aria-label': 'Admin sections' }, ...ADMIN_TABS.map(([k, l], i) => h('a', { href: `#/admin/${k}`, 'aria-current': k === sub ? 'page' : null }, l, k === 'inquiries' && ov.inquiriesNew ? h('span', { class: 'count', 'aria-label': `${ov.inquiriesNew} new` }, String(ov.inquiriesNew)) : null, kbd(String(i + 1))))),
    body);
  const section = { overview: adminOverviewView, research: adminResearchView, coverage: adminCoverageView, addresses: adminAddressesView, users: adminUsersView, inquiries: adminInquiriesView, system: adminSystemView }[sub];
  body.append(await section(ov, runNow));
  // While research runs, keep the page current.
  if (running) adminTimer = setTimeout(() => { if (state.view === 'admin' && !document.querySelector('.admin input:focus')) viewAdmin(sub); }, 4000);
}

const n0 = (x) => fmt.n(x || 0);
const kpi = (label, value, note, href) => h(href ? 'a' : 'div', { class: `fig${href ? ' figlink' : ''}`, ...(href ? { href } : {}) }, h('div', { class: 'c' }, label), h('div', { class: 'n' }, value), note ? h('div', { class: 'd' }, note) : null);

async function adminOverviewView(ov, runNow) {
  const J = ov.db.journalists, R = ov.db.research, cov = ov.db.coverage;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
  const att = ov.attention;
  const attention = h('section', { class: 'sec' }, h('h4', {}, 'Needs attention', h('span', {}, att.length ? `${att.length} item${att.length === 1 ? '' : 's'}` : '')),
    att.length ? h('ul', { class: 'attn' }, ...att.map((a) => {
      const [, kind, icon] = STATE_LABEL[a.level] || STATE_LABEL.info;
      return h('li', { class: `attn-${a.level}` },
        h('span', { class: `attn-icon ${kind}`, 'aria-label': STATE_LABEL[a.level]?.[0] || 'Note' }, icon),
        h('div', {}, h('div', { class: 'attn-t' }, a.title), a.detail ? h('div', { class: 'small muted' }, a.detail) : null),
        a.action ? (a.action.op === 'run'
          ? h('button', { class: 'btn ghost sm', type: 'button', disabled: Boolean(R.running), onclick: (e) => runNow(e.currentTarget) }, a.action.label)
          : h('a', { class: 'btn ghost sm', href: a.action.href }, a.action.label)) : h('span'));
    })) : h('p', { class: 'allclear' }, h('span', { class: 'i-ok' }, '✓ '), 'All clear — nothing needs your attention.'));
  return h('div', { class: 'stack', style: 'gap:28px' },
    attention,
    h('div', {},
      h('div', { class: 'statrow' },
        kpi('Journalists', n0(J.total), `+${n0(J.added7d)} this week · +${n0(J.added30d)} in 30 days`, '#/journalists?source=research'),
        kpi('With an address', n0(J.withAddress), `${pct(J.withAddress, J.total)} of the database`),
        kpi('Verified', n0(J.verifiedForACategory), `recent article on a category · US ${n0(J.byRegion.us)} · EU ${n0(J.byRegion.eu)}`),
        kpi('Coverage', `${ov.progress}%`, `of the ${cov.target} US + ${cov.target} EU goal · ${cov.complete} of ${cov.rows.length} categories done`, '#/admin/coverage')),
      h('div', { class: 'statrow' },
        kpi('Users', n0(ov.users.total), ov.users.accounts ? `${n0(ov.users.active7d)} active this week` : 'single-user mode', '#/admin/users'),
        kpi('Campaigns', n0(ov.campaigns.campaigns), `${n0(ov.campaigns.live)} live now`),
        kpi('Pitches sent', n0(ov.campaigns.pitches30d), `live, last 30 days · ${n0(ov.campaigns.replies30d)} replies`),
        kpi('Journalist feedback', ov.journalists?.total ? `${Math.round((ov.journalists.relevant / ov.journalists.total) * 100)}%` : '—', ov.journalists?.total ? `rated relevant · ${n0(ov.journalists.total)} ratings · ${n0(ov.journalists.claimed)} set their preferences` : `no ratings yet · ${n0(ov.journalists?.claimed)} set their preferences · ${n0(ov.db.doNotContact)} do not contact`))),
    h('section', { class: 'sec' }, h('h4', {}, 'New journalists per day', h('span', {}, 'last 30 days')), growthChart(ov.growth)),
    h('section', { class: 'sec' }, h('h4', {}, 'Daily research', h('a', { href: '#/admin/research', class: 'small' }, 'History →')),
      h('p', { style: 'margin-top:12px' }, R.running ? `Running now: ${R.running.done || 0} of ${R.running.of || '…'} searches done.` : R.enabled ? `Runs every day at ${String(R.hourUtc).padStart(2, '0')}:00 UTC. Next: ${fmt.dt(R.nextRunAt)}.` : 'Daily runs are off on this server; you can start one any time.',
        R.lastRun ? ` Last run ${fmt.rel(R.lastRun.startedAt)}${R.lastRun.interrupted ? ' was interrupted' : `: +${R.lastRun.verifiedGained} verified`}.` : ' No runs yet.',
        ` This week: +${n0(R.gained7d)} verified.`)));
}

// Columns of new journalists per day: one series in the accent colour, hover or focus for the value, table view
// below. Plain HTML so the text stays crisp at any width.
function growthChart(days) {
  const max = Math.max(1, ...days.map((d) => d.added));
  const nice = (v) => { const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 5, 10].map((m) => m * p).find((x) => x >= v); };
  const yMax = nice(max);
  const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const tip = h('div', { class: 'charttip', hidden: true });
  const total = days.reduce((n, d) => n + d.added, 0);
  const cols = days.map((d, i) => {
    const col = h('div', { class: 'gcol', tabindex: 0, 'aria-label': `${day(d.date)}: ${d.added} new` },
      d.added ? h('div', { class: 'gbar', style: `height:${Math.max(2, (d.added / yMax) * 100)}%` }) : null);
    const show = () => { tip.textContent = `${day(d.date)} · ${fmt.n(d.added)} new`; tip.hidden = false; tip.style.left = `${Math.min(90, Math.max(10, ((i + 0.5) / days.length) * 100))}%`; };
    col.addEventListener('mouseenter', show); col.addEventListener('focus', show);
    col.addEventListener('mouseleave', () => { tip.hidden = true; }); col.addEventListener('blur', () => { tip.hidden = true; });
    return col;
  });
  return h('div', { style: 'margin-top:14px' },
    h('div', { class: 'gchart', role: 'img', 'aria-label': `New journalists per day over the last 30 days: ${total} in total, at most ${max} in one day.` },
      h('div', { class: 'gmax small muted' }, fmt.n(yMax)), h('div', { class: 'gplot' }, ...cols), tip),
    h('div', { class: 'gaxis small muted' }, h('span', {}, day(days[0].date)), h('span', {}, day(days[days.length - 1].date))),
    h('details', { class: 'small', style: 'margin-top:8px' }, h('summary', { class: 'muted', style: 'cursor:pointer' }, `${fmt.n(total)} added in 30 days · show as table`),
      h('div', { class: 'tablewrap', style: 'max-height:260px;overflow:auto;margin-top:8px' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', { class: 'num' }, 'New journalists'))),
        h('tbody', {}, ...[...days].reverse().map((d) => h('tr', {}, h('td', {}, day(d.date)), h('td', { class: 'num' }, fmt.n(d.added)))))))));
}

async function adminResearchView(ov, runNow) {
  const R = ov.db.research;
  const res = await api('admin/research');
  const prog = R.running?.of ? Math.round(((R.running.done || 0) / R.running.of) * 100) : 0;
  const status = h('section', { class: 'research', style: 'margin:0' },
    h('div', {},
      h('div', { class: 't' }, R.running ? 'Researching now' : R.enabled ? `Every day at ${String(R.hourUtc).padStart(2, '0')}:00 UTC` : 'Daily runs are off on this server'),
      h('div', { class: 'small muted', style: 'margin-top:4px' }, R.running ? `${R.running.done || 0} of ${R.running.of || '…'} category searches done. The page updates by itself.` : `${R.nextRunAt ? `Next run ${fmt.dt(R.nextRunAt)}. ` : ''}Each run searches the categories furthest from ${ov.db.coverage.target} US + ${ov.db.coverage.target} EU first, for up to 45 minutes.`),
      R.running ? h('div', { class: 'meter' }, h('span', { style: `width:${Math.max(4, prog)}%` })) : null),
    h('button', { class: 'btn ghost sm', type: 'button', disabled: Boolean(R.running), onclick: (e) => runNow(e.currentTarget) }, R.running ? 'Running…' : 'Run now'));
  const rows = res.runs.flatMap((r, i) => {
    const detail = h('tr', { class: 'runlog', hidden: true }, h('td', { colspan: 5 },
      r.log.length ? h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...['Category', 'Region', 'Outlets', 'Reporters', 'With address', 'Evidence', 'Note'].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...r.log.map((l) => h('tr', {}, h('td', {}, l.category), h('td', {}, l.zone?.toUpperCase() || ''), h('td', { class: 'num' }, l.outlets), h('td', { class: 'num' }, l.reporters), h('td', { class: 'num' }, l.withEmail), h('td', { class: 'num' }, l.withEvidence), h('td', { class: `small ${l.error ? 'i-err' : 'muted'}` }, l.note))))))
        : h('p', { class: 'small muted' }, 'No per-category log for this run.')));
    const row = h('tr', { class: 'runrow', tabindex: 0, onclick: () => { detail.hidden = !detail.hidden; row.classList.toggle('open', !detail.hidden); }, onkeydown: (e) => { if (e.key === 'Enter') row.click(); } },
      h('td', {}, fmt.dt(r.startedAt)), h('td', { class: 'num' }, r.minutes != null ? `${r.minutes} min` : '—'), h('td', { class: 'num' }, n0(r.tasks)), h('td', { class: 'num' }, r.interrupted ? '—' : `+${n0(r.verifiedGained)}`),
      h('td', {}, r.interrupted ? badge('Interrupted', 'warn') : badge('Finished', 'ok')));
    return [row, detail];
  });
  return h('div', { class: 'stack', style: 'gap:24px' }, status,
    h('section', { class: 'sec' }, h('h4', {}, 'Run history', h('span', {}, 'click a run for its log')),
      res.runs.length ? h('div', { class: 'tablewrap', style: 'margin-top:8px' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Started'), h('th', { class: 'num' }, 'Took'), h('th', { class: 'num' }, 'Searches'), h('th', { class: 'num' }, 'Verified'), h('th', {}, 'Status'))), h('tbody', {}, ...rows)))
        : h('p', { class: 'muted', style: 'margin-top:12px' }, 'No runs yet. Start one with Run now.')));
}

async function adminCoverageView(ov) {
  const cov = ov.db.coverage, goal = cov.target;
  const st = { q: '', show: 'all', sort: 'gap' };
  try { Object.assign(st, JSON.parse(sessionStorage.getItem('relay.admin.coverage') || '{}')); } catch { /* ignore */ }
  const remember = () => { try { sessionStorage.setItem('relay.admin.coverage', JSON.stringify({ show: st.show, sort: st.sort })); } catch { /* ignore */ } };
  const tbody = h('tbody', {});
  const gap = (r) => Math.max(0, goal - r.us) + Math.max(0, goal - r.eu);
  const bar = (r, z) => {
    const v = r[z], p = Math.min(100, Math.round((v / goal) * 100));
    return h('td', {}, h('a', { href: `#/journalists?zone=${z}&verified=${encodeURIComponent(r.id)}`, class: 'covcell', title: `Show the ${v} verified ${z.toUpperCase()} journalists for ${r.label}` },
      h('span', { class: `covn${v >= goal ? ' i-ok' : ''}` }, String(v), h('span', { class: 'muted' }, ` / ${goal}`)),
      h('span', { class: 'covbar', 'aria-hidden': 'true' }, h('span', { style: `width:${p}%` }))),
      r[`${z}Candidates`] ? h('div', { class: 'small muted' }, `+${r[`${z}Candidates`]} not yet verified`) : null);
  };
  const save = async (body, msg) => { await api('harvest/categories', { method: 'POST', body }); toast(msg); viewAdmin('coverage'); };
  function rowFor(r) {
    const tr = h('tr', {});
    const view = () => tr.replaceChildren(
      h('td', {}, h('div', {}, r.label, r.complete ? h('span', { class: 'i-ok' }, ' ✓') : null), h('div', { class: 'small muted' }, r.phrases.join(' · '), r.auto ? ' · added by a campaign' : '')),
      bar(r, 'us'), bar(r, 'eu'),
      h('td', { class: 'rowacts' }, h('button', { class: 'link', type: 'button', onclick: edit }, 'Edit'), ' ',
        h('button', { class: 'link', type: 'button', onclick: () => { if (confirm(`Stop researching ${r.label}? Journalists already found stay in the database.`)) save({ remove: r.id }, `Stopped researching ${r.label}`); } }, 'Remove')));
    function edit() {
      const label = h('input', { type: 'text', value: r.label, 'aria-label': 'Category name' });
      const phrases = h('input', { type: 'text', value: r.phrases.join(', '), 'aria-label': 'Search phrases, separated by commas' });
      const ok = () => save({ update: { id: r.id, label: label.value.trim(), phrases: phrases.value.split(',').map((x) => x.trim()).filter(Boolean) } }, `Saved ${label.value.trim()}`);
      for (const i of [label, phrases]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); if (e.key === 'Escape') view(); });
      tr.replaceChildren(h('td', { colspan: 3 }, h('div', { class: 'editrow' },
        h('label', { class: 'f' }, 'Name', label), h('label', { class: 'f' }, 'Search phrases (comma-separated, most specific first)', phrases))),
        h('td', { class: 'rowacts' }, h('button', { class: 'btn pri sm', type: 'button', onclick: ok }, 'Save'), ' ', h('button', { class: 'link', type: 'button', onclick: view }, 'Cancel')));
      label.focus();
    }
    view();
    return tr;
  }
  const draw = () => {
    const q = st.q.trim().toLowerCase();
    let rows = cov.rows.filter((r) => (!q || `${r.label} ${r.phrases.join(' ')}`.toLowerCase().includes(q)) && (st.show === 'all' || (st.show === 'behind' ? !r.complete : r.complete)));
    rows = rows.sort(st.sort === 'az' ? (a, b) => a.label.localeCompare(b.label) : st.sort === 'most' ? (a, b) => (b.us + b.eu) - (a.us + a.eu) : (a, b) => gap(b) - gap(a) || a.label.localeCompare(b.label));
    tbody.replaceChildren(...(rows.length ? rows.map(rowFor) : [h('tr', {}, h('td', { colspan: 4, class: 'muted' }, 'No categories match.'))]));
    for (const b of chips.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === st.show));
  };
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' }, ...[['all', `All ${cov.rows.length}`], ['behind', `Behind ${cov.rows.length - cov.complete}`], ['done', `Done ${cov.complete}`]]
    .map(([v, l]) => h('button', { type: 'button', class: 'chip', 'data-v': v, onclick: () => { st.show = v; remember(); draw(); } }, l)));
  const search = h('input', { type: 'search', placeholder: 'Find a category', 'aria-label': 'Find a category', oninput: (e) => { st.q = e.target.value; draw(); } });
  const sort = h('select', { 'aria-label': 'Sort', onchange: (e) => { st.sort = e.target.value; remember(); draw(); } },
    ...[['gap', 'Biggest gap first'], ['az', 'A–Z'], ['most', 'Most verified']].map(([v, l]) => h('option', { value: v, selected: st.sort === v }, l)));
  const newName = h('input', { type: 'text', placeholder: 'New category, e.g. Veterinary care', 'aria-label': 'New category name' });
  const newPhrases = h('input', { type: 'text', placeholder: 'Search phrases, e.g. veterinary, animal health', 'aria-label': 'Search phrases for the new category' });
  const add = async (btn) => { if (!newName.value.trim()) return newName.focus(); await busy(btn, 'Adding…', () => api('harvest/categories', { method: 'POST', body: { add: { label: newName.value.trim(), phrases: newPhrases.value } } })); toast(`Added ${newName.value.trim()} — the next run researches it`); viewAdmin('coverage'); };
  for (const i of [newName, newPhrases]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(addBtn); });
  const addBtn = h('button', { class: 'btn sm', type: 'button', onclick: (e) => add(e.currentTarget) }, 'Add category');
  setTimeout(draw);
  return h('div', { class: 'stack', style: 'gap:18px' },
    h('p', { class: 'muted', style: 'margin:0' }, `Verified means a working address and a bylined article on the category in the last two years. The goal is ${goal} in the US and ${goal} in the EU for each category; overall ${ov.progress}% there.`),
    h('div', { class: 'spread', style: 'gap:12px;flex-wrap:wrap' }, h('div', { class: 'row', style: 'gap:10px;flex-wrap:wrap' }, h('div', { style: 'width:220px' }, search), chips), h('div', { style: 'width:200px' }, sort)),
    h('div', { class: 'tablewrap' }, h('table', { class: 'covtable' }, h('thead', {}, h('tr', {}, h('th', {}, 'Category'), h('th', {}, 'US verified'), h('th', {}, 'EU verified'), h('th', {}, ''))), tbody)),
    h('section', { class: 'sec' }, h('h4', {}, 'Add a category'), h('div', { class: 'addcat' }, newName, newPhrases, addBtn),
      h('p', { class: 'small muted' }, 'Use the words news articles on the beat actually use. Relay translates them for EU newsrooms. Campaigns in new sectors add categories by themselves.')));
}

async function adminUsersView() {
  const u = await api('admin/users');
  if (!u.accounts) return h('div', { class: 'empty' }, h('h2', {}, 'Single-user mode'), h('p', {}, 'Accounts are off on this server, so there’s one shared workspace.'), u.legacy ? h('p', { class: 'muted' }, `${u.legacy.campaigns} campaigns · ${u.legacy.live} live`) : null);
  const f = u.funnel;
  const dur = (hrs) => (hrs == null ? '—' : hrs < 1 ? `${Math.max(1, Math.round(hrs * 60))} min` : hrs < 48 ? `${Math.round(hrs)} h` : `${Math.round(hrs / 24)} days`);
  // How far new accounts get: one bar per step, as a share of everyone who signed up.
  const funnelBox = f?.accounts ? h('section', { class: 'sec funnel' },
    h('h4', {}, 'Getting started', h('span', {}, `${n0(f.accounts)} account${f.accounts === 1 ? '' : 's'} since onboarding began`)),
    h('div', { class: 'funnelfacts' },
      kpi('Median time to first campaign', dur(f.medianHoursToFirst), 'from sign-up to their own campaign'),
      kpi('Built one on day one', `${n0(f.sameDay)} of ${n0(f.accounts)}`, f.accounts ? `${Math.round((f.sameDay / f.accounts) * 100)}%` : '')),
    h('ol', { class: 'funnelbars', 'aria-label': 'How far new accounts get' }, ...f.steps.map((st) => {
      const pct = f.accounts ? Math.round((st.count / f.accounts) * 100) : 0;
      return h('li', {}, h('span', { class: 'l' }, st.label), h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width:${Math.max(pct, st.count ? 1 : 0)}%` })), h('span', { class: 'v' }, `${n0(st.count)} · ${pct}%`));
    }))) : h('p', { class: 'small muted', style: 'margin:0' }, 'The getting-started funnel appears here once people sign up.');
  return h('div', { class: 'stack', style: 'gap:14px' },
    h('p', { class: 'muted', style: 'margin:0' }, `${n0(u.total)} account${u.total === 1 ? '' : 's'} · ${n0(u.active7d)} active this week. Each account’s campaigns and contact list are private; the journalist database is shared.`),
    funnelBox,
    h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'User'), h('th', {}, 'Sign-in'), h('th', {}, 'Joined'), h('th', {}, 'Last active'), h('th', {}, 'First campaign'), h('th', { class: 'num' }, 'Campaigns'), h('th', { class: 'num' }, 'Live'), h('th', { class: 'num' }, 'Pitches · 30d'), h('th', {}, ''))),
      h('tbody', {}, ...u.rows.map((r) => h('tr', {},
        h('td', {}, h('div', { class: 'userc' }, h('span', { class: 'acct sm', 'aria-hidden': 'true' }, r.picture ? h('img', { src: r.picture, alt: '', referrerpolicy: 'no-referrer' }) : (r.name || r.email)[0].toUpperCase()), h('div', {}, h('div', {}, r.name || r.email), r.name ? h('div', { class: 'small muted' }, r.email) : null))),
        h('td', {}, r.signIn), h('td', { class: 'muted' }, fmt.rel(r.createdAt)), h('td', {}, fmt.rel(r.lastLoginAt)),
        h('td', { class: r.firstOwnAt ? '' : 'muted' }, r.firstOwnAt ? `after ${dur(r.hoursToFirst)}` : r.legacy ? '—' : r.example ? 'only the example' : 'not yet'),
        h('td', { class: 'num' }, n0(r.campaigns)), h('td', { class: 'num' }, n0(r.live)), h('td', { class: 'num' }, `${n0(r.pitches30d)}${r.replies30d ? ` · ${n0(r.replies30d)} replies` : ''}`),
        h('td', {}, r.admin ? badge('Admin', 'ok') : null)))))));
}

// Address formats per outlet: how many journalists have an address, a likely one (from their outlet's format,
// not yet verified), or none yet; and the outlets where the most are missing.
const CONF = { confirmed: ['Confirmed', 'ok'], single: ['One example', ''], mixed: ['Unclear', 'warn'], none: ['Not found yet', ''] };
async function adminAddressesView() {
  const [d, v] = await Promise.all([api('admin/formats'), api('admin/verify').catch(() => null)]);
  const c = d.counts, total = c.journalists || 1;
  const share = (n) => `${Math.round((n / total) * 100)}%`;
  const parts = [['Published by the outlet', c.withAddress - c.verifiedByCheck, 'var(--ok)'], ['Verified by a check', c.verifiedByCheck, 'color-mix(in srgb, var(--ok) 55%, var(--card))'],
    ['Likely: domain accepts all mail', c.likelyAcceptAll, 'var(--acc)'], ['Likely: waiting for a check', c.likelyConfirmed + c.likelySingle, 'color-mix(in srgb, var(--acc) 45%, var(--sunk))'], ['No format yet', c.noFormat, 'var(--sunk)']];
  const j = d.job;
  const vj = v?.job || {};
  const runVerify = (btn) => busy(btn, 'Starting…', () => api('admin/verify/run', { method: 'POST', body: {} })).then(() => { toast('Checking likely addresses'); setTimeout(() => viewAdmin('addresses'), 1500); });
  if (vj.running) setTimeout(() => { if (state.view === 'admin' && location.hash.startsWith('#/admin/addresses') && !document.querySelector('.admin input:focus')) viewAdmin('addresses'); }, 5000);
  const verifyBox = h('section', { class: 'sec' }, h('h4', {}, 'Checking likely addresses', h('span', {}, !v?.enabled ? 'not connected' : v.credits?.credits >= 0 ? `${n0(v.credits.credits)} credits left` : v.credits?.error || '')),
    !v?.enabled ? h('p', { class: 'small muted', style: 'margin:12px 0 0' }, 'Add BOUNCER_API_KEY in Render → Environment to check likely addresses before anything is sent to them.')
      : vj.running ? h('div', { style: 'margin-top:12px' }, h('p', { class: 'small', style: 'margin:0' }, `Checking ${vj.current || '…'} · ${n0(vj.checks)} checks so far: ${n0(vj.valid)} confirmed, ${n0(vj.acceptAll)} on domains that accept all mail, ${n0(vj.invalid)} wrong guesses, ${n0(vj.formatsFound)} new outlet formats.`))
        : h('div', { style: 'margin-top:12px' },
          h('div', { class: 'row', style: 'gap:12px;align-items:center' }, h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => runVerify(e.currentTarget) }, 'Check likely addresses'),
            h('span', { class: 'small muted' }, `Up to 1,500 checks a run, outlets with the most missing first; it also runs daily (300 checks). ${n0(v.checked)} addresses checked so far: ${n0(v.valid)} confirmed, ${n0(v.acceptAll)} accept-all, ${n0(v.invalid)} wrong.`)),
          vj.stopped ? h('p', { class: 'small i-err', style: 'margin:8px 0 0' }, `Last run stopped: ${vj.stopped}`) : null,
          v.runs?.[0] ? h('p', { class: 'small muted', style: 'margin:8px 0 0' }, `Last run ${fmt.rel(v.runs[0].finishedAt)}: ${n0(v.runs[0].checks)} checks, ${n0(v.runs[0].valid)} confirmed${v.runs[0].stopped ? ` · stopped: ${v.runs[0].stopped}` : ''}.`) : null),
    h('p', { class: 'small muted', style: 'margin:10px 0 0;max-width:80ch' }, 'A confirmed address becomes a real one Relay can send to. Where an outlet’s format is unknown, a few common formats are tried for one or two journalists there; the one that’s confirmed becomes the outlet’s format. Domains that accept all mail can’t be checked, so those addresses stay likely and aren’t sent to yet.'));
  const run = (btn) => busy(btn, 'Starting…', () => api('admin/formats/run', { method: 'POST', body: {} })).then(() => { toast('Reading outlets’ pages for their address formats'); setTimeout(() => viewAdmin('addresses'), 1500); });
  if (j.running) setTimeout(() => { if (state.view === 'admin' && location.hash.startsWith('#/admin/addresses') && !document.querySelector('.admin input:focus')) viewAdmin('addresses'); }, 5000);
  return h('div', { class: 'stack', style: 'gap:18px' },
    h('p', { class: 'muted', style: 'margin:0;max-width:80ch' }, 'Newsrooms use a few address formats (first.last, flast…). Relay learns each outlet’s from addresses it publishes, then works out a likely address for every journalist there. Likely addresses aren’t shown to users or sent to until a verification service confirms them.'),
    h('section', { class: 'sec' }, h('h4', {}, 'Journalists by address status', h('span', {}, `${n0(c.journalists)} journalists`)),
      h('div', { class: 'stackbar', role: 'img', 'aria-label': parts.map(([l, n]) => `${l}: ${n}`).join(', ') }, ...parts.filter(([, n]) => n > 0).map(([l, n, col]) => h('span', { style: `width:${(n / total) * 100}%;background:${col}`, title: `${l}: ${n0(n)} (${share(n)})` }))),
      h('ul', { class: 'stacklegend' }, ...parts.map(([l, n, col]) => h('li', {}, h('i', { style: `background:${col}` }), h('span', {}, l), h('b', {}, n0(n)), h('span', { class: 'muted' }, share(n)))))),
    verifyBox,
    h('section', { class: 'sec' }, h('h4', {}, 'Reading outlets’ pages', h('span', {}, j.running ? `${n0(j.done)} of ${n0(j.total)} outlets` : d.runs[0] ? `last run ${fmt.rel(d.runs[0].finishedAt)}` : 'not run yet')),
      j.running ? h('div', { style: 'margin-top:12px' }, h('div', { class: 'meter' }, h('span', { style: `width:${j.total ? Math.round((j.done / j.total) * 100) : 2}%` })),
        h('p', { class: 'small muted', style: 'margin:8px 0 0' }, `Now reading ${j.current || '…'} · ${n0(j.outletsWithFormat)} outlets gained a format · ${n0(j.published)} published addresses found for our journalists. Runs at most 50 minutes; run it again to continue.`))
        : h('div', { class: 'row', style: 'gap:12px;margin-top:12px;align-items:center' }, h('button', { class: 'btn pri sm', type: 'button', onclick: (e) => run(e.currentTarget) }, 'Find address formats'),
          h('span', { class: 'small muted' }, `${n0(d.outletTotals.known)} outlet${d.outletTotals.known === 1 ? '' : 's'} confirmed · ${n0(d.outletTotals.single)} with one example · ${n0(d.outletTotals.crawled)} read so far. It also runs after each daily research.`)),
      d.runs.length ? h('p', { class: 'small muted', style: 'margin:10px 0 0' }, `Recent runs: ${d.runs.map((r) => `${r.outlets}/${r.of} outlets, +${r.newFormats} formats, +${r.published} published`).join(' · ')}`) : null),
    h('section', { class: 'sec' }, h('h4', {}, 'Outlets with the most journalists missing an address', h('span', {}, Object.entries(d.formatMix).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${k} ${n}`).join(' · '))),
      h('div', { class: 'tablewrap', style: 'margin-top:8px' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Outlet'), h('th', { class: 'num' }, 'Missing'), h('th', {}, 'Format'), h('th', {}, 'Status'), h('th', { class: 'num' }, 'Examples'))),
        h('tbody', {}, ...d.outlets.map((o) => h('tr', {},
          h('td', {}, h('div', {}, o.outlet || o.site), h('div', { class: 'small muted' }, o.site)),
          h('td', { class: 'num' }, n0(o.missing)),
          h('td', { class: 'mono small' }, o.example ? o.example.replace(/^[^@]+/, (l) => `${l}`) : '—', o.format ? h('div', { class: 'small muted', style: 'font-family:var(--sans)' }, o.format) : null),
          h('td', {}, badge(...(CONF[o.confidence] || CONF.none)), o.crawledAt ? h('div', { class: 'small muted' }, `read ${fmt.rel(o.crawledAt)}`) : null),
          h('td', { class: 'num' }, n0(o.evidence)))))))),
    h('p', { class: 'small muted', style: 'margin:0' }, 'Format examples use the name Jane Smith. Addresses from Apollo aren’t used to learn formats.'));
}

// Messages from the public About page.
async function adminInquiriesView() {
  const d = await api('admin/inquiries');
  const fresh = d.rows.filter((q) => q.status === 'new').length;
  const set = async (q, status) => { await api('admin/inquiries', { method: 'POST', body: { id: q.id, status } }); toast(status === 'done' ? 'Marked handled' : 'Marked as new'); viewAdmin('inquiries'); };
  const mailto = (q) => `mailto:${q.email}?subject=${encodeURIComponent('Re: your message to Relay')}&body=${encodeURIComponent(`Hi ${q.name.split(' ')[0]},\n\n\n\n> ${q.message.split('\n').join('\n> ')}`)}`;
  return h('div', { class: 'stack', style: 'gap:14px' },
    h('p', { class: 'muted', style: 'margin:0' }, d.rows.length ? `${fresh} new · ${d.rows.length} in total. ` : 'No inquiries yet. ', 'They come from the form on the ', h('a', { href: '/about', target: '_blank', rel: 'noopener' }, 'About page'), '. ',
      d.inbox && d.emailOn ? `Each one is also emailed to ${d.inbox}: reply to that email to answer.` : 'To get them by email too, connect an email service and set RELAY_INQUIRY_TO (or RELAY_OWNER_EMAIL).'),
    ...d.rows.map((q) => h('article', { class: `inq${q.status === 'new' ? ' isnew' : ''}` },
      h('div', { class: 'spread', style: 'gap:10px;align-items:baseline' },
        h('div', {}, h('strong', {}, q.name), q.company ? h('span', { class: 'muted' }, ` · ${q.company}`) : null, ' · ', h('a', { href: mailto(q) }, q.email)),
        h('span', { class: 'small muted' }, fmt.rel(q.at))),
      h('div', { class: 'src', style: 'margin-top:6px' }, badge(d.topics[q.topic] || q.topic), q.status === 'new' ? badge('New', 'warn') : badge('Handled', 'ok')),
      h('p', { class: 'inqmsg' }, q.message),
      h('div', { class: 'row', style: 'gap:8px' }, h('a', { class: 'btn ghost sm', href: mailto(q) }, 'Reply by email'),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => set(q, q.status === 'new' ? 'done' : 'new') }, q.status === 'new' ? 'Mark handled' : 'Mark as new')))));
}

async function adminSystemView() {
  const [sys, br] = await Promise.all([api('admin/system'), api('admin/brand')]);
  // The product name: one setting for every page, email and pitch footer.
  const nameIn = h('input', { type: 'text', value: br.name, maxlength: 32, 'aria-label': 'Product name', style: 'max-width:280px' });
  const saveName = (btn, value) => busy(btn, 'Saving…', () => api('admin/brand', { method: 'POST', body: { name: value } })).then((r) => { toast(`Renamed to ${r.name}. Reloading…`); setTimeout(() => location.reload(), 700); });
  const brandBox = h('section', { class: 'sec' }, h('h4', {}, 'Product name', h('span', {}, br.source === 'admin' ? 'set here' : br.source === 'env' ? 'from RELAY_BRAND_NAME' : 'default')),
    h('p', { class: 'small muted', style: 'margin:12px 0 10px' }, 'Shown on every page, in sign-in and test emails, on journalists’ pages and in the footer of new pitches. Pitches already written keep the old name. Letters, numbers, spaces, dots and hyphens.'),
    h('form', { class: 'row', style: 'gap:8px;flex-wrap:wrap', onsubmit: (e) => { e.preventDefault(); if (nameIn.value.trim() !== br.name) saveName(e.submitter || e.target.querySelector('button'), nameIn.value); } },
      nameIn, h('button', { class: 'btn pri sm', type: 'submit' }, 'Save'),
      br.source === 'admin' ? h('button', { class: 'link', type: 'button', onclick: (e) => saveName(e.currentTarget, '') }, `Reset to ${br.env || br.default}`) : null));
  const emailOut = h('div', { class: 'small' });
  const check = (btn) => busy(btn, 'Checking…', () => api('email/check')).then((r) => emailOut.replaceChildren(
    r.ok ? h('span', { class: 'i-ok' }, `✓ Connected. ${r.note || ''}`) : h('span', { class: 'i-err' }, `✕ ${r.error}`),
    r.domains?.length ? h('div', { class: 'muted' }, `Domains: ${r.domains.map((d) => `${d.name} (${d.status.replace(/_/g, ' ')})`).join(', ')}`) : ''));
  return h('div', { class: 'stack', style: 'gap:18px' },
    brandBox,
    h('p', { class: 'muted', style: 'margin:0' }, 'Change any of these in Render → your service → Environment. Saving redeploys the app.'),
    h('ul', { class: 'syslist' }, ...sys.items.map((i) => {
      const [label, kind, icon] = STATE_LABEL[i.state] || STATE_LABEL.info;
      return h('li', {},
        h('span', { class: `attn-icon ${kind}`, 'aria-hidden': 'true' }, icon),
        h('div', {}, h('div', { class: 'spread', style: 'gap:8px' }, h('strong', {}, i.name), badge(label, kind)),
          h('div', { class: 'small', style: 'margin-top:2px' }, i.detail),
          i.id === 'email' ? h('div', { style: 'margin-top:6px' }, h('button', { class: 'link', type: 'button', onclick: (e) => check(e.currentTarget) }, 'Check connection'), emailOut) : null,
          i.settings.length ? h('div', { class: 'envs' }, ...i.settings.map((v) => h('code', {}, v))) : null));
    })),
    h('p', { class: 'small muted' }, `Server: up ${sys.server.uptimeHours} h · memory ${sys.server.memoryMb} MB (heap ${sys.server.heapMb} MB) · Node ${sys.server.node}`));
}

// ------------------------------------------------------------------ campaigns & contacts

async function viewCampaigns() {
  state.view = 'campaigns'; state.campaign = null; setNav('campaigns'); renderMode();
  state.primary = { run: () => { location.hash = '#/'; } }; state.save = null;
  const list = await loadList();
  render(h('div', { class: 'mast' }, h('div', {}, h('div', { class: 'eyebrow' }, `${list.length} campaign${list.length === 1 ? '' : 's'}`), h('h1', {}, 'Campaigns')), h('a', { class: 'btn pri', href: '#/' }, 'New campaign', kbd('N'))),
    starterCard() || tip('campaigns'),
    list.length ? h('div', { class: 'tablewrap', style: 'border-top:0;margin-top:8px' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Campaign'), h('th', {}, 'Story'), h('th', {}, 'Status'), h('th', {}, 'Mode'), h('th', {}, 'Created'))),
      h('tbody', {}, ...list.map((c) => h('tr', {}, h('td', {}, h('a', { href: `#/c/${c.id}`, class: 'o', style: 'color:var(--ink);text-decoration:none' }, c.name)), h('td', { class: 'muted' }, c.topic), h('td', {}, badge(...(STATUS[c.status] || [c.status]))), h('td', { class: 'muted' }, c.mode), h('td', { class: 'muted num' }, fmt.ago(c.createdAt)))))))
      : h('div', { class: 'empty' }, h('h2', {}, 'No campaigns yet'), h('p', {}, 'Write one sentence about your news to start.'), h('a', { class: 'btn pri', href: '#/', style: 'margin-top:12px' }, 'New campaign')));
}

// ------------------------------------------------------------------ plans

async function viewPlans() {
  state.view = 'plans'; state.campaign = null; setNav(''); renderMode(); state.save = null;
  const plan = await api('plan');
  const up = plan.upgradeUrl;
  state.primary = { run: () => { if (up) location.href = up; } };
  render(h('div', { class: 'mast' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Plans'), h('h1', {}, 'More reporters, less searching'))),
    h('div', { class: 'tiers' }, ...plan.plans.map((p) => h('section', { class: `tier${p.id === plan.current ? ' cur' : ''}` },
      h('div', { class: 'eyebrow' }, p.id === plan.current ? 'Your plan' : p.price), h('h2', {}, p.label),
      h('ul', {}, ...p.features.map((f) => h('li', {}, f))),
      p.id === plan.current ? h('span', { class: 'badge ok', style: 'align-self:flex-start' }, 'Current plan')
        : up ? h('a', { class: 'btn acc', href: up, target: '_blank', rel: 'noopener' }, `Upgrade to ${p.label}`)
          : h('p', { class: 'small muted' }, 'To offer upgrades, the operator sets RELAY_UPGRADE_URL (e.g. a payment link) and RELAY_PLAN=pro for paying customers.')))));
}

// ------------------------------------------------------------------ command palette & shortcuts

let overlay = null;
// ------------------------------------------------------------------ voice interview

// A short spoken (or typed) intake interview. Speech-to-text and the spoken questions use the browser's own
// speech services; the interviewer (Claude, or a fixed script without it) runs on the server.
// The interviewer has one voice: Bella from ElevenLabs (server). Without it, questions are shown as text only.
function openInterview(onFill) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const natural = state.status?.voice?.provider === 'elevenlabs';
  const tts = natural;
  let audio = null;
  let muted = false; try { muted = localStorage.getItem('relay.voice.muted') === '1'; } catch { /* private mode */ }
  const st = { messages: [], brief: {}, checklist: [], done: false, busy: false, rec: null, closed: false, finalText: '', silence: null };
  const log = h('div', { class: 'ivlog', 'aria-live': 'polite' });
  const caption = h('div', { class: 'ivcaption' });
  const status = h('div', { class: 'small muted ivstatus' });
  const checks = h('ul', { class: 'ivchecks' });
  const typed = h('input', { type: 'text', placeholder: SR ? 'Or type your answer…' : 'Type your answer…', 'aria-label': 'Your answer' });
  const mic = h('button', { class: 'ivmic', type: 'button', 'aria-label': 'Answer by voice', disabled: !SR, onclick: () => (st.rec ? stopListening() : listen()) }, h('span', { 'aria-hidden': 'true' }, '●'));
  const muteBtn = h('button', { class: 'link', type: 'button', onclick: () => { muted = !muted; try { localStorage.setItem('relay.voice.muted', muted ? '1' : '0'); } catch { /* ignore */ } if (muted) stopSpeaking(); muteBtn.textContent = muted ? 'Read questions aloud' : 'Mute questions'; } }, muted ? 'Read questions aloud' : 'Mute questions');
  const fillBtn = h('button', { class: 'btn pri', type: 'button', disabled: true, onclick: () => { const b = st.brief; closeOverlay(); onFill(b); } }, 'Fill in the form');
  const say = (role, text) => { log.append(h('div', { class: `ivmsg ${role}` }, text)); log.scrollTop = log.scrollHeight; };
  const drawChecks = () => checks.replaceChildren(...st.checklist.map((c) => h('li', { class: c.value ? 'got' : '' }, h('span', { class: 'ivtick', 'aria-hidden': 'true' }, c.value ? '✓' : '○'), h('span', {}, h('strong', {}, c.label), c.value ? h('span', { class: 'muted' }, ` — ${c.value.length > 90 ? `${c.value.slice(0, 90)}…` : c.value}`) : ''))));
  const stopSpeaking = () => { try { audio?.pause(); } catch { /* ignore */ } audio = null; };
  // Bella (ElevenLabs) reads each question; if that fails, the question simply stays on screen.
  const speak = (text) => new Promise((resolve) => {
    if (muted || !natural || st.closed) return resolve();
    stopSpeaking();
    fetch('/api/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((blob) => {
        if (st.closed) return resolve();
        const url = URL.createObjectURL(blob);
        audio = new Audio(url);
        const end = () => { URL.revokeObjectURL(url); audio = null; resolve(); };
        audio.onended = end; audio.onerror = end;
        audio.play().catch(end);
      })
      .catch(() => resolve());
  });
  async function turn(answer) {
    if (st.busy || st.closed) return;
    if (answer) { st.messages.push({ role: 'user', text: answer }); say('user', answer); }
    st.busy = true; status.textContent = 'Thinking…'; mic.disabled = true;
    try {
      const r = await api('interview', { method: 'POST', body: { messages: st.messages, brief: st.brief } });
      if (st.closed) return;
      st.brief = r.brief; st.checklist = r.checklist || []; st.done = r.done;
      st.messages.push({ role: 'interviewer', text: r.say }); say('interviewer', r.say);
      drawChecks();
      fillBtn.disabled = !st.brief.news;
      if (st.done) { fillBtn.classList.add('ready'); status.textContent = 'All set — fill in the form, or keep adding details.'; }
      else status.textContent = SR ? 'Listening starts after the question. Tap the button to stop or answer again.' : 'Type your answer below.';
      st.busy = false; mic.disabled = !SR;
      await speak(r.say);
      if (!st.done && SR && !st.closed) listen();
      else typed.focus();
    } catch (e) { st.busy = false; mic.disabled = !SR; status.textContent = `Something went wrong: ${e.message}. Try again or type your answer.`; }
  }
  function listen() {
    if (!SR || st.rec || st.busy || st.closed) return;
    stopSpeaking();
    const rec = new SR();
    rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.continuous = true;
    st.finalText = ''; caption.textContent = ''; st.rec = rec;
    mic.classList.add('on'); mic.setAttribute('aria-label', 'Stop and send your answer');
    status.textContent = 'Listening… pause for a moment when you’re done.';
    const finishSoon = () => { clearTimeout(st.silence); st.silence = setTimeout(() => stopListening(), 2200); };
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) st.finalText += `${r[0].transcript} `; else interim += r[0].transcript; }
      caption.textContent = `${st.finalText}${interim}`.trim();
      finishSoon();
    };
    rec.onerror = (e) => {
      status.textContent = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'Microphone access is blocked — allow it in the browser, or type your answers.' : e.error === 'no-speech' ? 'I didn’t catch that — tap the button and try again, or type.' : `Voice input stopped (${e.error}). You can type instead.`;
    };
    rec.onend = () => {
      clearTimeout(st.silence); st.rec = null; mic.classList.remove('on'); mic.setAttribute('aria-label', 'Answer by voice');
      const text = (st.finalText || caption.textContent).trim();
      caption.textContent = '';
      if (text && !st.closed) turn(text);
    };
    try { rec.start(); } catch { st.rec = null; mic.classList.remove('on'); }
  }
  function stopListening() { clearTimeout(st.silence); try { st.rec?.stop(); } catch { /* already stopped */ } }
  typed.addEventListener('keydown', (e) => { if (e.key === 'Enter' && typed.value.trim()) { e.preventDefault(); stopListening(); const v = typed.value.trim(); typed.value = ''; turn(v); } });

  const sheet = h('div', { class: 'sheet ivsheet', role: 'dialog', 'aria-label': 'Talk it through' },
    h('div', { class: 'ivhead' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Talk it through'), h('div', { class: 'small muted' }, SR ? 'Answer out loud, or type. You can stop any time and fill in the rest by hand.' : 'Voice input isn’t available in this browser (try Chrome, Edge or Safari) — type your answers instead.')),
      h('div', { class: 'row', style: 'gap:12px' }, tts ? muteBtn : null, h('button', { class: 'drawer-x', type: 'button', 'aria-label': 'Close', onclick: closeOverlay, style: 'position:static' }, '×'))),
    h('div', { class: 'ivbody' },
      h('div', { class: 'ivconvo' }, log, caption,
        h('div', { class: 'ivinput' }, mic, h('div', { style: 'flex:1;min-width:0' }, typed))),
      h('aside', { class: 'ivside' }, h('div', { class: 'eyebrow', style: 'margin-bottom:8px' }, 'What Relay has so far'), checks)),
    h('div', { class: 'ivfoot' }, status, h('div', { class: 'row', style: 'gap:8px' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeOverlay }, 'Cancel'), fillBtn)),
    SR ? h('p', { class: 'small muted ivnote' }, 'Speech is turned into text by your browser’s speech service (in Chrome, Google’s). Only the text is sent to Relay.') : null);
  openOverlay(sheet);
  overlay.classList.add('ivscrim');
  overlay._cleanup = () => { st.closed = true; stopListening(); stopSpeaking(); };
  turn(null);
}

function closeOverlay() { if (overlay) { try { overlay._cleanup?.(); } catch { /* ignore */ } overlay.remove(); overlay = null; } }
function openOverlay(sheet) {
  closeOverlay();
  overlay = h('div', { class: 'scrim', onmousedown: (e) => { if (e.target === overlay) closeOverlay(); } }, sheet);
  document.body.append(overlay);
}

function toggleTheme() {
  const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  const next = dark ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('relay-theme', next); } catch {}
}

async function openPalette() {
  if (!state.list.length) await loadList();
  const c = state.campaign;
  const items = [];
  const add = (group, label, run, hint = '') => items.push({ group, label, run, hint });
  if (state.view === 'new') { add('Actions', 'Build the campaign', () => state.primary(), '⌘↵'); add('Actions', 'Run a full test', () => state.secondary(), '⇧⌘↵'); }
  if (c) {
    add('Actions', state.primary.label, () => state.primary.run(null), '⌘↵');
    add('Actions', 'Export media list (CSV)', () => { location.href = `/api/campaigns/${c.id}/media-list.csv`; });
    add('Actions', 'Open report in a new tab', () => window.open(`/api/campaigns/${c.id}/report.html`, '_blank', 'noopener'));
    TABS.forEach(([k, l], i) => add('This campaign', l, () => { location.hash = `#/c/${c.id}/${k}`; }, String(i + 1)));
  }
  add('Go to', 'New campaign', () => { location.hash = '#/'; }, 'N');
  add('Go to', 'Opportunities', () => { location.hash = '#/opportunities'; });
  if (isAdmin()) add('Go to', 'Admin', () => { location.hash = '#/admin'; });
  add('Go to', 'Campaigns', () => { location.hash = '#/campaigns'; }, 'C');
  add('Go to', 'Journalists', () => { location.hash = '#/journalists'; }, 'J');
  add('Go to', 'Top outlets by sector', () => { location.hash = '#/outlets'; });
  add('Actions', 'Import a contact list (CSV)', () => { location.hash = '#/journalists'; });
  add('Go to', 'Plans', () => { location.hash = '#/plans'; });
  if (c && !c.jobs?.length) add('Actions', 'Add journalists to this campaign', () => { location.hash = `#/c/${c.id}/media`; setTimeout(() => openAddJournalists(c), 300); }, 'A');
  if (c && !c.jobs?.length) add('Actions', 'Find journalists for this campaign', () => api(`campaigns/${c.id}/research`, { method: 'POST', body: {} }).then(() => { toast('Researching journalists…'); location.hash = `#/c/${c.id}/media`; route(); }).catch((e) => toast(e.message)));
  add('Actions', 'Run a test with the sample brief', async () => { toast('Running the sample test…'); const r = await api('test-campaign', { method: 'POST', body: {} }); location.hash = `#/c/${r.id}/results`; });
  for (const x of state.list.slice(0, 12)) add('Campaigns', x.name, () => { location.hash = `#/c/${x.id}`; }, (STATUS[x.status] || [x.status])[0]);
  add('Preferences', 'Switch light / dark', toggleTheme);
  add('Preferences', 'Keyboard shortcuts', openShortcuts, '?');

  const input = h('input', { type: 'search', placeholder: 'Type a command or a campaign…', 'aria-label': 'Command', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'pal-list' });
  const ul = h('ul', { id: 'pal-list', role: 'listbox' });
  let sel = 0, shown = [];
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    shown = items.filter((i) => !q || `${i.group} ${i.label}`.toLowerCase().includes(q));
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    const nodes = []; let g = null;
    shown.forEach((it, i) => {
      if (it.group !== g) { g = it.group; nodes.push(h('li', { class: 'grp', role: 'presentation' }, g)); }
      nodes.push(h('li', { role: 'option', 'aria-selected': String(i === sel), onmousemove: () => { if (sel !== i) { sel = i; draw(); } }, onclick: () => pick(i) }, h('span', {}, it.label), it.hint ? h('small', {}, it.hint) : null));
    });
    ul.replaceChildren(...(nodes.length ? nodes : [h('li', { class: 'grp' }, 'No matches')]));
    ul.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  };
  const pick = (i) => { const it = shown[i]; closeOverlay(); it?.run(); };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, shown.length - 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
  });
  openOverlay(h('div', { class: 'sheet pal', role: 'dialog', 'aria-label': 'Command menu' }, input, ul));
  draw(); input.focus();
}

function openShortcuts() {
  const row = (label, ...keys) => [h('dt', {}, label), h('dd', {}, ...keys.map(kbd))];
  openOverlay(h('div', { class: 'sheet keys', role: 'dialog', 'aria-label': 'Keyboard shortcuts' },
    h('h2', {}, 'Keyboard shortcuts'),
    h('dl', {},
      row('Command menu — jump anywhere, run anything', '⌘K'),
      row('Do the main thing on this screen', '⌘↵'),
      row('Run a full test (new campaign)', '⇧⌘↵'),
      row('Save the asset you are editing', '⌘S'),
      row('Campaign or Admin sections', '1', '2', '3', '4', '5'),
      row('New campaign', 'N'),
      row('Campaigns', 'C'),
      row('Journalists', 'J'),
      row('Add journalists (on a campaign)', 'A'),
      row('Focus the news box', '/'),
      row('Close a dialog', 'Esc'),
      row('This list', '?'))));
}

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if (e.key === 'Escape' && cardLayer) { e.preventDefault(); closeCard(); return; }
  if (e.key === 'Escape' && overlay) { e.preventDefault(); closeOverlay(); return; }
  if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); overlay ? closeOverlay() : openPalette(); return; }
  if (overlay) return;
  if (mod && e.key === 'Enter') {
    e.preventDefault();
    if (e.shiftKey && state.secondary) return state.secondary();
    if (typeof state.primary === 'function') return state.primary();
    if (state.primary?.run) return state.primary.run(document.querySelector('.go .btn'));
    return;
  }
  if (mod && e.key.toLowerCase() === 's' && state.save) { e.preventDefault(); state.save(); return; }
  if (typing || mod || e.altKey) return;
  if (e.key === '?') { e.preventDefault(); openShortcuts(); }
  else if (e.key === 'n') { location.hash = '#/'; }
  else if (e.key === 'c') { location.hash = '#/campaigns'; }
  else if (e.key === 'j') { location.hash = '#/journalists'; }
  else if (e.key === 'a' && state.campaign && !state.campaign.jobs?.length) { e.preventDefault(); openAddJournalists(state.campaign); }
  else if (e.key === '/' && state.view === 'new') { e.preventDefault(); $('#news')?.focus(); }
  else if (/^[1-5]$/.test(e.key) && state.campaign) { location.hash = `#/c/${state.campaign.id}/${TABS[Number(e.key) - 1][0]}`; }
  else if (/^[1-7]$/.test(e.key) && state.view === 'admin') { location.hash = `#/admin/${ADMIN_TABS[Number(e.key) - 1][0]}`; }
});
$('#palette-btn').addEventListener('click', openPalette);

// ------------------------------------------------------------------ router

async function route() {
  closeOverlay();
  refreshOnboarding();
  if (!location.hash.includes('/media') && !location.hash.includes('journalists') && !location.hash.includes('outlets')) closeCard();
  const [, kind, id, tab] = location.hash.replace(/^#/, '').split('/');
  if (kind === 'c' && id) return viewCampaign(id, tab);
  if (kind === 'campaigns') return viewCampaigns();
  if (kind?.startsWith('journalists')) return viewJournalists();
  if (kind?.startsWith('outlets')) return viewOutlets();
  if (kind === 'contacts' || kind?.startsWith('directory')) { location.replace('#/journalists'); return; }
  if (kind?.startsWith('opportunities')) return viewOpportunities();
  if (kind === 'admin') return viewAdmin(id);
  if (kind === 'plans') return viewPlans();
  return viewNew();
}
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });
// Who's signed in (accounts on deployments); the account menu sits at the right of the header.
async function loadMe() {
  try { state.me = await api('me'); } catch { state.me = { user: null, accounts: false, admin: true }; }
  if (state.me.admin) { const a = document.querySelector('[data-nav="admin"]'); if (a) a.hidden = false; navOverflow(); }
  const u = state.me.user;
  if (!u) return;
  const initial = (u.name || u.email).trim()[0].toUpperCase();
  const menu = h('div', { class: 'acctmenu', hidden: true, role: 'menu' },
    h('div', { class: 'small' }, h('strong', {}, u.name || u.email), u.name ? h('div', { class: 'muted' }, u.email) : null, state.me.admin ? h('div', { class: 'muted' }, 'Administrator') : null),
    h('button', { class: 'link', type: 'button', role: 'menuitem', onclick: async () => { state.me.onboarding = await api('onboarding', { method: 'POST', body: { reset: 'tips', ...(state.me.onboarding?.completedAt ? {} : { checklist: 'show' }) } }); drawStarter(); route(); toast('Tips are back on every page'); } }, 'Show tips again'),
    h('a', { class: 'link', href: '/about', role: 'menuitem' }, 'About Relay'),
    h('button', { class: 'link', type: 'button', role: 'menuitem', onclick: async () => { await fetch('/auth/logout', { method: 'POST' }); location.href = '/login'; } }, 'Sign out'));
  const btn = h('button', { class: 'acct', type: 'button', 'aria-label': `Account: ${u.email}`, 'aria-haspopup': 'menu', onclick: (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; } },
    u.picture ? h('img', { src: u.picture, alt: '', referrerpolicy: 'no-referrer' }) : initial);
  document.addEventListener('click', () => { menu.hidden = true; });
  $('.navr').append(h('div', { class: 'acctwrap' }, btn, menu));
}
const isAdmin = () => state.me?.admin !== false;
// A count of new opportunities on the Opportunities link.
async function loadRadarCount() {
  const c = await api('radar/count').catch(() => null);
  const a = document.querySelector('[data-nav="opportunities"]');
  if (!a || !c) return;
  a.querySelector('.navcount')?.remove();
  if (c.new) a.append(h('span', { class: 'navcount', 'aria-label': `${c.new} new` }, String(c.new)));
}
loadStatus();
loadMe().then(() => { drawStarter(); route(); loadRadarCount(); });
