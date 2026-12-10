// A journalist's own page: what Relay holds about them, their preferences (which bind every Relay user), their
// pitches, and stopping or deleting. Reached from the link at the bottom of every pitch.
const id = location.pathname.split('/')[2] || '';
const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'value') el.value = v; else if (k === 'checked') el.checked = v; else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};
const api = async (path, body) => {
  const r = await fetch(`/j/${id}/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong.');
  return d;
};
const LABEL = { ai: 'AI', 'consumer-tech': 'consumer tech', 'enterprise-software': 'enterprise software', 'hr-workplace': 'HR and workplace', 'real-estate': 'real estate' };
const beat = (b) => LABEL[b] || String(b).replace(/-/g, ' ');

async function load() {
  let d;
  try { d = await api('data'); } catch (e) {
    app.replaceChildren(h('a', { class: 'brand', href: '/for-journalists' }, 'Relay', h('i', {}, '.')), h('h1', { class: 'hero' }, 'This link has expired'), h('p', { class: 'lede' }, 'Ask for a new one: ', h('a', { href: '/for-journalists' }, 'get your page')));
    return;
  }
  const r = d.record, p = d.prefs || {};
  const rated = params.get('rated');
  const msg = h('div', { class: 'jmsg', 'aria-live': 'polite' });
  const say = (t, err) => { msg.textContent = t; msg.className = `jmsg ${err ? 'err' : 'ok'}`; };

  const input = (name, value, attrs = {}) => h('input', { type: 'text', name, value: value || '', ...attrs });
  const form = h('form', { class: 'jform', onsubmit: (e) => e.preventDefault() },
    h('div', { class: 'fields' },
      h('label', { class: 'f full' }, 'Beats I cover', input('beats', (p.beats || r?.beats || []).map(beat).join(', '), { placeholder: 'e.g. climate tech, energy policy' }), h('span', { class: 'hint' }, 'Comma-separated. Relay only sends you pitches on these.')),
      h('label', { class: 'f full' }, 'Don’t pitch me about', input('avoid', (p.avoid || []).join(', '), { placeholder: 'e.g. crypto, funding rounds, product launches' })),
      h('label', { class: 'f' }, 'At most', h('select', { name: 'cap' }, ...[[1, '1 pitch a month'], [2, '2 pitches a month'], [4, '4 pitches a month'], [8, '8 pitches a month']].map(([v, l]) => h('option', { value: v, selected: (p.cap || 1) === v }, l)))),
      h('label', { class: 'f' }, 'Best time to reach me', h('select', { name: 'bestTime' }, ...[['any', 'Any time'], ['morning', 'Mornings'], ['afternoon', 'Afternoons']].map(([v, l]) => h('option', { value: v, selected: (p.bestTime || 'any') === v }, l)))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'embargo', checked: p.embargo !== false }), 'Embargoed news is fine'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'exclusives', checked: p.exclusives !== false }), 'Exclusive offers are fine'),
      h('label', { class: 'f full' }, 'A note to PR people', h('textarea', { name: 'notes', rows: 2, maxlength: 280, value: p.notes || '', placeholder: 'e.g. Short pitches with data. No calls. I don’t cover funding unless it’s over $50M.' }), h('span', { class: 'hint' }, 'Shown to senders before they pitch you, and followed when Relay drafts pitches.')),
      h('label', { class: 'f' }, 'Pause all pitches until', input('pausedUntil', p.pausedUntil, { type: 'date' })),
      h('label', { class: 'f' }, 'I’ve moved to (outlet)', input('outlet', p.outlet, { placeholder: r?.outlet || '' })),
      h('label', { class: 'check full' }, h('input', { type: 'checkbox', name: 'leftOutlet', checked: Boolean(p.leftOutlet) }), 'I no longer work as a journalist here — stop pitching this address')),
    h('div', { class: 'row', style: 'gap:10px;align-items:center' }, h('button', { class: 'btn pri', type: 'button', onclick: save }, 'Save my settings'), msg));
  async function save() {
    const f = new FormData(form);
    try {
      await api('prefs', {
        beats: String(f.get('beats') || ''), avoid: String(f.get('avoid') || ''), cap: Number(f.get('cap')), bestTime: f.get('bestTime'),
        embargo: f.get('embargo') === 'on', exclusives: f.get('exclusives') === 'on', notes: f.get('notes'), pausedUntil: f.get('pausedUntil') || '', outlet: f.get('outlet'), leftOutlet: f.get('leftOutlet') === 'on',
      });
      say('Saved. Every Relay user now follows these settings.');
    } catch (e) { say(e.message, true); }
  }

  const held = h('section', { class: 'sec' }, h('h4', {}, 'What Relay holds about you'),
    r ? h('dl', { class: 'jdl' },
      h('dt', {}, 'Name'), h('dd', {}, r.name),
      h('dt', {}, 'Outlet'), h('dd', {}, r.outlet, r.profileUrl ? [' · ', h('a', { href: r.profileUrl, target: '_blank', rel: 'noopener' }, 'author page')] : ''),
      h('dt', {}, 'Address'), h('dd', {}, ...r.emails.map((e) => h('div', {}, e.address, h('span', { class: 'muted' }, ` — ${e.how}${e.checked ? `, checked ${e.checked}` : ''}`)))),
      h('dt', {}, 'Beats'), h('dd', {}, r.beats.length ? r.beats.map(beat).join(', ') : '—', h('span', { class: 'muted' }, r.beatsDeclared ? ' (set by you)' : ' (inferred from your recent articles)')),
      r.articles.length ? [h('dt', {}, 'Recent articles'), h('dd', {}, h('ul', {}, ...r.articles.map((a) => h('li', {}, a.url ? h('a', { href: a.url, target: '_blank', rel: 'noopener' }, a.title) : a.title, a.date ? h('span', { class: 'muted' }, ` · ${a.date}`) : ''))))] : null,
      Object.keys(r.social).length ? [h('dt', {}, 'Public profiles'), h('dd', {}, Object.entries(r.social).map(([k, v]) => `${k}: ${v}`).join(' · '))] : null,
      h('dt', {}, 'On record since'), h('dd', {}, r.firstSeen || '—'))
      : h('p', { style: 'margin-top:12px' }, `Relay has only your address, ${d.email}, from a contact list a Relay user uploaded. Nothing else.`),
    h('p', { class: 'small muted' }, 'Relay keeps only work contact details that outlets publish, or that come from business contact directories or senders’ own lists.'));

  const yours = h('section', { class: 'sec' }, h('h4', {}, 'Your pitches through Relay'),
    h('p', { style: 'margin-top:12px' }, `${d.stats.pitches90d} in the last 90 days.${d.stats.rated ? ` You rated ${d.stats.rated}; ${d.stats.relevant} relevant.` : ''}`));

  const stop = h('section', { class: 'sec danger' }, h('h4', {}, 'Stop or delete'),
    d.suppressed ? h('p', { style: 'margin-top:12px' }, 'No Relay user can pitch this address. That’s permanent.') : h('p', { style: 'margin-top:12px' }, 'Stop all pitches from every Relay user, permanently, or delete everything Relay holds about you (which also stops pitches).'),
    h('div', { class: 'row', style: 'gap:10px;margin-top:8px' },
      d.suppressed ? null : h('button', { class: 'btn ghost', type: 'button', onclick: async () => { if (!confirm('Stop all pitches through Relay to this address, permanently?')) return; await api('stop', {}); load(); } }, 'Stop all pitches'),
      h('button', { class: 'btn ghost', type: 'button', onclick: async () => { if (!confirm('Delete everything Relay holds about you? This can’t be undone, and no Relay user can pitch you again.')) return; await api('forget', {}); app.replaceChildren(h('a', { class: 'brand', href: '/for-journalists' }, 'Relay', h('i', {}, '.')), h('h1', { class: 'hero' }, 'Deleted'), h('p', { class: 'lede' }, 'Everything Relay held about you is gone, and your address is blocked so it’s never collected again.')); } }, 'Delete my data')));

  app.replaceChildren(
    h('a', { class: 'brand', href: '/for-journalists' }, 'Relay', h('i', {}, '.')),
    h('div', { class: 'eyebrow' }, 'Your Relay page'),
    h('h1', { class: 'hero' }, r?.name ? `Hi ${r.name.split(' ')[0]}` : 'Your settings'),
    rated ? h('div', { class: 'banner ok', style: 'margin:8px 0 18px' }, rated === 'y' ? 'Thanks — marked as relevant. It helps Relay send you more like it.' : 'Thanks — Relay won’t pitch you on that topic again, from any sender. Tell us below what you do cover.') : null,
    d.from ? h('p', { class: 'lede' }, `You got this link with a pitch from ${d.from.sender}${d.from.org ? ` (${d.from.org})` : ''}${d.from.story ? ` about “${d.from.story}”` : ''}, sent through Relay. Your settings here apply to everyone who uses Relay.`) : h('p', { class: 'lede' }, 'Your settings here apply to everyone who uses Relay.'),
    h('section', { class: 'sec' }, h('h4', {}, 'What you want to be pitched'), form),
    held, yours, stop,
    h('p', { class: 'small' }, h('a', { href: '/charter' }, 'Our charter: what every Relay pitch promises →')));
  if (rated === 'n') setTimeout(() => form.querySelector('[name=beats]')?.focus(), 50);
}
load();
