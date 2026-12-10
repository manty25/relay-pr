// The app's public address. RELAY_PUBLIC_URL (your own domain, e.g. https://ledelark.com) takes over only once
// that domain actually reaches this app; until then links keep using Render's address. So setting it early, or
// while DNS is still spreading, can't break sign-in, emailed links or the site.
// Once it's live, page visits to any other address (relay-pr.onrender.com, www.…) are redirected to it.
import crypto from 'node:crypto';

export const BOOT_ID = crypto.randomBytes(8).toString('hex'); // proves the domain answers from this very app
const state = { verified: false, checkedAt: '', error: '', fails: 0 };
const strip = (u) => String(u || '').trim().replace(/\/+$/, '');
const wanted = () => strip(process.env.RELAY_PUBLIC_URL);
const render = () => strip(process.env.RENDER_EXTERNAL_URL);
export const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch { return ''; } };
// Only on Render with your own domain set: elsewhere RELAY_PUBLIC_URL is used as given.
export const pending = () => Boolean(wanted() && render() && hostOf(wanted()) !== hostOf(render()));

export function publicBase() {
  if (pending() && !state.verified) return render();
  return wanted() || render();
}

export async function checkCanonical({ fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  if (!pending()) return status();
  let ok = false, error = '';
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    const r = await fetchImpl(`${wanted()}/healthz`, { redirect: 'manual', signal: ctl.signal, headers: { 'cache-control': 'no-cache' } });
    clearTimeout(t);
    const d = r.status === 200 ? await r.json().catch(() => null) : null;
    ok = d?.boot === BOOT_ID;
    if (!ok) error = r.status >= 300 && r.status < 400 ? `it redirects to ${r.headers.get('location') || 'another address'} (make ${hostOf(wanted())} the primary domain in Render)` : r.status === 200 ? 'it answers, but not from this app' : `it answered HTTP ${r.status}`;
  } catch (e) { error = e.name === 'AbortError' ? 'no answer yet' : 'no answer yet (DNS or certificate not ready)'; }
  // One failed check after going live doesn't flip it back (a network blip shouldn't change everyone's links).
  if (ok) { state.verified = true; state.fails = 0; state.error = ''; } else { state.fails++; state.error = error; if (!state.verified || state.fails >= 3) state.verified = false; }
  state.checkedAt = new Date().toISOString();
  return status();
}

export const status = () => ({ wanted: wanted(), render: render(), pending: pending(), live: pending() ? state.verified : Boolean(wanted() || render()), using: publicBase(), checkedAt: state.checkedAt, error: state.error });

// Where to send a page visit that came in on another address, or '' to serve it here.
export function redirectFor(req, url) {
  if (!pending() || !state.verified || !['GET', 'HEAD'].includes(req.method)) return '';
  if (/^\/(api|webhooks|healthz|r)(\/|$)/.test(url.pathname)) return ''; // tracked links count the click where they land
  const host = String(req.headers.host || '').toLowerCase();
  if (!host || host === hostOf(wanted())) return '';
  return `${wanted()}${url.pathname}${url.search}`;
}

let timer = null;
export function startCanonicalChecks() {
  if (!pending() || timer) return;
  const run = () => checkCanonical().catch(() => {}).finally(() => { timer = setTimeout(run, state.verified ? 3600000 : 600000); timer.unref?.(); });
  timer = setTimeout(run, 15000); // after startup, once this app is answering
  timer.unref?.();
}
export const _reset = () => { Object.assign(state, { verified: false, checkedAt: '', error: '', fails: 0 }); clearTimeout(timer); timer = null; };
