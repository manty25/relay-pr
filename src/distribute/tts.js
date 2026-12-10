// The voice interview's voice: one pleasant, professional female ElevenLabs voice ("Bella"), the same on every
// device. There is no other voice: without ElevenLabs the questions are shown as text only.
import crypto from 'node:crypto';

const API = 'https://api.elevenlabs.io/v1';
export const VOICE = { id: 'hpp4J3VqNfWAUOO0d1Us', name: 'Bella' }; // warm, bright, professional; American
const BACKUP = { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah' }; // only if Bella is ever unavailable to the account
// The key under its usual name, or a common variant (names only are ever reported, never the value).
const KEY_NAMES = ['ELEVENLABS_API_KEY', 'ELEVEN_LABS_API_KEY', 'ELEVENLABS_KEY', 'ELEVEN_API_KEY', 'XI_API_KEY'];
export const keyName = () => KEY_NAMES.find((n) => String(process.env[n] || '').trim()) || '';
const apiKey = () => String(process.env[keyName()] || '').trim();
export const ttsProvider = () => (keyName() ? 'elevenlabs' : 'none');
const model = () => process.env.RELAY_TTS_MODEL || 'eleven_flash_v2_5';

let chosen = null; // { id, name }
const cache = new Map(); // text hash → Buffer (small LRU: interview questions repeat in the scripted mode)

// Bella, unless RELAY_TTS_VOICE_ID pins another (an operator setting, not offered to users).
const voice = () => chosen || (process.env.RELAY_TTS_VOICE_ID ? { id: process.env.RELAY_TTS_VOICE_ID, name: 'chosen voice' } : VOICE);

export async function synthesize(text, { fetchImpl = globalThis.fetch } = {}) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  if (!t) throw new Error('Nothing to say');
  const key = crypto.createHash('sha1').update(`${model()}|${voice().id}|${t}`).digest('hex');
  if (cache.has(key)) { const b = cache.get(key); cache.delete(key); cache.set(key, b); return b; }
  const v = voice();
  const res = await fetchImpl(`${API}/text-to-speech/${encodeURIComponent(v.id)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey(), 'content-type': 'application/json', accept: 'audio/mpeg' },
    // Steady and clear, with a little warmth.
    body: JSON.stringify({ text: t, model_id: model(), voice_settings: { stability: 0.55, similarity_boost: 0.75, style: 0.2, use_speaker_boost: true } }),
  });
  if (!res.ok) {
    const msg = (await res.text().catch(() => '')).slice(0, 200);
    // Voice not found for this account: use the backup voice from now on, once.
    if ((res.status === 404 || /voice_not_found/.test(msg)) && v.id !== BACKUP.id && !process.env.RELAY_TTS_VOICE_ID) { chosen = BACKUP; return synthesize(text, { fetchImpl }); }
    throw new Error(`ElevenLabs responded ${res.status}: ${msg}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  cache.set(key, buf);
  if (cache.size > 100) cache.delete(cache.keys().next().value);
  return buf;
}

export const ttsStatus = () => ({ provider: ttsProvider() === 'elevenlabs' ? 'elevenlabs' : 'none', keyVariable: keyName() || null, voice: ttsProvider() === 'elevenlabs' ? voice().name : '' });
