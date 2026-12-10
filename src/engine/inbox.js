// Shared inboxes and unnamed addresses.
// A list row "contact" for contact@maddyness.com isn't a person called Contact: it's Maddyness's general inbox.
// Relay shows it as such ("Maddyness general inbox"), greets the team rather than "Hi contact,", ranks it below
// named reporters at the same outlet, and points to the named reporters there. Pure functions, no I/O.

const LABEL = new Map();
const add = (label, words) => { for (const w of words.split(/\s+/)) LABEL.set(w, label); };
add('general inbox', 'contact contacts contactus info information hello hi hey general mail email office enquiries enquiry inquiries inquiry admin team reception welcome hallo bonjour hola ciao hej moi kontakt kontakti yhteydenotto');
add('newsroom', 'news newsroom newsdesk desk redaction redaktion redazione redaccion redaccio redactie redakcja redakce toimitus uutiset nyheter nyheder redaksjon redaktionen noticias nouvelles nachrichten');
add('tips line', 'tip tips newstip newstips tipline tipsline scoop scoops leaks');
add('editors', 'editor editors editorial eic chefredaktion chefredaktor redacteur redaktor');
add('press inbox', 'press pr media presse prensa stampa pers communications comms');
add('pitches inbox', 'pitch pitches submission submissions submit stories story ideas contribute contributors');
add('letters desk', 'letters feedback readers');
add('events desk', 'events calendar listings');
for (const w of 'business tech technology science health features metro city sport sports culture arts politics money finance lifestyle travel food community planning assignment assignments startups gaming'.split(' ')) LABEL.set(w, `${w} desk`);
// Words that can sit next to a desk word without making it a person (press-office, contact-us, tips.uk).
const FILLER = new Set(['desk', 'office', 'team', 'inbox', 'us', 'uk', 'eu', 'en', 'fr', 'de', 'es', 'it', 'nl', 'fi', 'se', 'intl', 'global', 'the', 'and', 'line', 'room', 'dept', 'department', 'general']);

const fold = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
const localOf = (email) => fold(String(email || '').split('@')[0]).replace(/\+.*$/, '');
const brandOf = (email) => fold(String(email || '').split('@')[1] || '').split('.')[0].replace(/[^a-z0-9]/g, '');

// 'general inbox', 'newsroom', 'tips line'… for a shared address; '' for anything that could be a person.
export function deskLabel(email) {
  const local = localOf(email);
  if (!local) return '';
  const whole = local.replace(/[^a-z]/g, '');
  if (LABEL.has(whole)) return LABEL.get(whole);
  const brand = brandOf(email);
  let label = '', branded = false;
  for (const part of local.split(/[^a-z0-9]+/).filter((x) => x && !/^\d+$/.test(x))) {
    if (LABEL.has(part)) { label ||= LABEL.get(part); continue; }
    if (part === brand) { branded = true; continue; }
    if (FILLER.has(part)) continue;
    return '';
  }
  return label || (branded ? 'general inbox' : ''); // maddyness@maddyness.com
}

// A name that tells you nothing: empty, the address's own local part ("contact", "jsmith"), or a desk word.
export function placeholderName(name, email) {
  const n = fold(name).replace(/[^a-z0-9]/g, '');
  if (!n) return true;
  if (LABEL.has(n)) return true;
  // The address copied into the name field (all lower case, as imports do); "Jo" for jo@ is a real name.
  return n === localOf(email).replace(/[^a-z0-9]/g, '') && !/\p{Lu}/u.test(String(name));
}

// "anna.dupont@x.com" → "Anna Dupont". Only for the unambiguous first.last pattern; '' otherwise.
export function nameFromAddress(email) {
  const parts = localOf(email).split(/[._-]/);
  if (parts.length < 2 || parts.length > 3 || !parts.every((p) => /^[a-z]{2,}$/.test(p))) return '';
  if (parts.some((p) => LABEL.has(p) || FILLER.has(p) || p === brandOf(email))) return '';
  return parts.map((p) => p[0].toUpperCase() + p.slice(1)).join(' ');
}

// "Anna Dupont" yes; "Maddyness Newsroom", "Press Office" no.
function looksLikePerson(name, outlet) {
  const words = String(name || '').trim().split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  const o = fold(outlet).replace(/[^a-z0-9]/g, '');
  return words.every((w) => { const f = fold(w).replace(/[^a-z]/g, ''); return f.length >= 2 && !LABEL.has(f) && !FILLER.has(f) && f !== o; });
}

// Readable outlet name from a domain we know nothing about: "maddyness.com" → "Maddyness".
export function outletFromDomain(domain) {
  const host = String(domain || '').toLowerCase().replace(/^www\./, '');
  const parts = host.split('.');
  const label = parts.length > 2 && /^(co|com|org|net|ac|gov)$/.test(parts[parts.length - 2]) ? parts[parts.length - 3] : parts[0];
  if (!label) return '';
  return label.split('-').map((w) => (w.length <= 3 && parts.length > 1 && /^[a-z]+$/.test(w) && !/[aeiouy]/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
}

// What to call a contact. Keeps a real name; replaces a placeholder with the outlet's inbox, or a name read
// from a first.last address. `outletKnown` = the outlet name came from the user, the catalogue or the site.
export function identify({ name = '', email = '', outlet = '', outletKnown = true }) {
  const desk = deskLabel(email);
  const placeholder = placeholderName(name, email);
  // You named the person who reads contact@ ("Anna Dupont"): treat them as that person.
  if (desk && !placeholder && looksLikePerson(name, outlet)) return { name, desk: '', unnamed: false, nameGuessed: false, greetTeam: '' };
  if (desk) return { name: placeholder ? `${outlet} ${desk}`.trim() : name, desk, unnamed: false, nameGuessed: false, greetTeam: outletKnown && outlet ? outlet : '' };
  if (!placeholder) return { name, desk: '', unnamed: false, nameGuessed: false, greetTeam: '' };
  const guess = nameFromAddress(email);
  if (guess) return { name: guess, desk: '', unnamed: false, nameGuessed: true, greetTeam: '' };
  return { name: name || localOf(email), desk: '', unnamed: true, nameGuessed: false, greetTeam: '' };
}

// The greeting line of a pitch.
export function greeting(t) {
  if (t.demo) return 'Hi,';
  // Rows and targets carry `desk` already (and '' when you named the person who reads it); older targets don't.
  const desk = 'desk' in t ? t.desk : t.source === 'directory-desk' ? 'newsroom' : placeholderName(t.name, t.email) ? deskLabel(t.email) : '';
  if (desk) {
    const team = String(t.greetTeam ?? (t.outlet && !/\.[a-z]{2,}$/i.test(t.outlet) ? t.outlet : '')).replace(/^the\s+/i, '');
    return team ? `Hi ${team} team,` : 'Hello,';
  }
  const name = placeholderName(t.name, t.email) && !t.nameGuessed ? nameFromAddress(t.email) : t.name;
  const first = String(name || '').trim().split(/\s+/)[0];
  return first ? `Hi ${first},` : 'Hi,';
}
