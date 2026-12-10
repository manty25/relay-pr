// Sign-in page: Google (when configured) or an emailed 6-digit code / one-click link.
const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const next = params.get('next') || '/';
const err = (msg) => { const e = $('#err'); e.textContent = msg || ''; e.hidden = !msg; };
if (params.get('error')) err(params.get('error'));

const cfg = await fetch('/auth/config').then((r) => r.json()).catch(() => ({}));
if (cfg.required === false) location.replace('/');
if (cfg.google) { const g = $('#google'); g.href = `/auth/google?next=${encodeURIComponent(next)}`; g.hidden = false; $('#or').hidden = !cfg.email; }
if (!cfg.email) { $('#emailForm').hidden = true; if (!cfg.google) err('Sign-in isn’t set up on this server yet.'); }

let email = '';
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}
async function send(btn) {
  err('');
  btn.disabled = true;
  try {
    await post('/auth/email', { email, next });
    $('#sentTo').textContent = email; $('#step1').hidden = true; $('#step2').hidden = false; $('#code').value = ''; $('#code').focus();
  } catch (e) { err(e.message); } finally { btn.disabled = false; }
}
$('#emailForm').addEventListener('submit', (e) => {
  e.preventDefault();
  email = $('#email').value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err('Enter a valid email address.');
  send(e.submitter || $('#emailForm button'));
});
$('#codeForm').addEventListener('submit', async (e) => {
  e.preventDefault(); err('');
  const btn = e.submitter || $('#codeForm button');
  btn.disabled = true;
  try { const r = await post('/auth/email/verify', { email, code: $('#code').value }); location.replace(r.next || '/'); } catch (x) { err(x.message); btn.disabled = false; }
});
$('#code').addEventListener('input', (e) => { const d = e.target.value.replace(/\D/g, ''); if (d.length === 6) $('#codeForm').requestSubmit(); });
$('#again').addEventListener('click', () => { $('#step2').hidden = true; $('#step1').hidden = false; $('#email').focus(); err(''); });
$('#resend').addEventListener('click', (e) => send(e.currentTarget));
$('#email').focus();
