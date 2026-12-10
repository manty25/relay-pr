// The product's name, in one place, so a rename is one setting rather than a code change.
// Order: Admin → System (saved in settings.json), then RELAY_BRAND_NAME, then "Relay".
// Pages and scripts in public/ are written with "Relay"; the server swaps in the chosen name as it serves them.
import { readJson, writeJson, globalFile } from './store.js';

export const DEFAULT_BRAND = 'Relay';
const FILE = () => globalFile('settings.json');
let cached = null;

// Letters (any language), digits, spaces, dots and hyphens: safe inside HTML, JS strings and email headers.
export const cleanBrand = (x) => String(x ?? '').normalize('NFC').replace(/[^\p{L}\p{N} .-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 32);

export function brandName() {
  if (cached === null) cached = cleanBrand(readJson(FILE(), {}).brandName) || cleanBrand(process.env.RELAY_BRAND_NAME) || DEFAULT_BRAND;
  return cached;
}

export function brandSource() {
  if (cleanBrand(readJson(FILE(), {}).brandName)) return 'admin';
  return cleanBrand(process.env.RELAY_BRAND_NAME) ? 'env' : 'default';
}

export function setBrandName(name) {
  const n = cleanBrand(name);
  const s = readJson(FILE(), {});
  if (n && n !== DEFAULT_BRAND) s.brandName = n; else delete s.brandName;
  writeJson(FILE(), s);
  cached = null;
  textCache.clear();
  return brandName();
}

// Our own page text with the chosen name: "Relay", "Relay’s" (not RelayBot, relay-theme or X-Relay-Operator),
// and the initial in the favicon.
const textCache = new Map();
export function brandText(text, key = '') {
  const b = brandName();
  if (b === DEFAULT_BRAND) return text;
  if (key && textCache.has(key)) return textCache.get(key);
  const out = String(text)
    .replace(/(?<![\w-])Relay(?![\w-])/g, () => b)
    .replace(/%3ER%3C\/text%3E/g, () => `%3E${encodeURIComponent(b[0].toUpperCase())}%3C/text%3E`);
  if (key) textCache.set(key, out);
  return out;
}
export const forgetBrandCache = () => { cached = null; textCache.clear(); };

// Tag for our own wording with values in it: B`Sent by ${sender} via Relay.` brands the text, never the values
// (a client called "Relay Robotics" stays as it is).
export const B = (strings, ...vals) => strings.reduce((out, s, i) => out + brandText(s) + (i < vals.length ? String(vals[i]) : ''), '');

// How Relay's research crawler introduces itself to news sites: "<Name>Bot", with a link to the About page.
// HTTP headers are plain ASCII, so accents and spaces are dropped from the token.
export const botName = () => `${brandName().normalize('NFKD').replace(/[^A-Za-z0-9]/g, '') || DEFAULT_BRAND}Bot`;
export function botUserAgent() {
  const base = (process.env.RELAY_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  return `${botName()}/1.0 (+${base ? `${base}/about` : 'https://github.com/manty25/relay-pr'}; journalist research for PR outreach)`;
}
