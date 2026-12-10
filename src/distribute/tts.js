// Natural speech for the voice interview (optional): ElevenLabs text-to-speech, the same pleasant, professional
// female voice on every device. Without a key the browser's best built-in female voice is used instead.
import crypto from 'node:crypto';

const API = 'https://api.elevenlabs.io/v1';
const FALLBACK_VOICE = 'EXAVITQu4vr4xnSDxMaL'; // "Sarah", a long-standing ElevenLabs default voice
// The key under its usual name, or a common variant (names only are ever reported, never the value).
const KEY_NAMES = ['ELEVENLABS_API_KEY', 'ELEVEN_LABS_API_KEY', 'ELEVENLABS_KEY', 'ELEVEN_API_KEY', 'XI_API_KEY'];
export const keyName = () => KEY_NAMES.find((n) => String(process.env[n] || '').trim()) || '';
const apiKey = () => String(process.env[keyName()] || '').trim();
export const ttsProvider = () => (keyName() ? 'elevenlabs' : 'browser');
const model = () => process.env.RELAY_TTS_MODEL || 'eleven_flash_v2_5';

let chosen = null; // { id, name }
const cache = new Map(); // text hash → Buffer (small LRU: interview questions repeat in the scripted mode)

// The voice: RELAY_TTS_VOICE_ID if set; otherwise the account's voices are ranked for a warm, professional,
// clear female voice suited to conversation or narration.
export function rankVoices(voices = []) {
  const score = (v) => {
    const l = v.labels || {};
    const text = `${l.description || ''} ${l.descriptive || ''} ${v.description || ''}`.toLowerCase();
    let s = 0;
    if (/female|woman/i.test(l.gender || '')) s += 10; else if (/male/i.test(l.gender || '')) s -= 20;
    if (['premade', 'default'].includes(v.category)) s += 2;
    if (/conversational|narrat|news|informative|educational|social/i.test(l.use_case || l.use_cases || '')) s += 3;
    if (/warm|professional|calm|confident|clear|friendly|pleasant|reassuring|soft|engaging|polished/.test(text)) s += 3;
    if (/american|us\b/i.test(l.accent || '')) s += 1;
    if (/young|middle/i.test(l.age || '')) s += 1;
    if (/child|old|raspy|whisper|deep|anim|character|meme|asmr/i.test(`${text} ${l.age || ''} ${l.use_case || ''}`)) s -= 6;
    return s;
  };
  return [...voices].map((v) => ({ id: v.voice_id, name: v.name, score: score(v) })).sort((a, b) => b.score - a.score);
}

async function voice(fetchImpl) {
  if (process.env.RELAY_TTS_VOICE_ID) return { id: process.env.RELAY_TTS_VOICE_ID, name: 'chosen voice' };
  if (chosen) return chosen;
  try {
    const res = await fetchImpl(`${API}/voices`, { headers: { 'xi-api-key': apiKey() } });
    if (res.ok) { const best = rankVoices((await res.json()).voices || [])[0]; if (best && best.score > 0) return (chosen = { id: best.id, name: best.name }); }
  } catch { /* a key without voice access still speaks with the fallback */ }
  return (chosen = { id: FALLBACK_VOICE, name: 'Sarah' });
}

export async function synthesize(text, { fetchImpl = globalThis.fetch } = {}) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  if (!t) throw new Error('Nothing to say');
  const key = crypto.createHash('sha1').update(`${model()}|${process.env.RELAY_TTS_VOICE_ID || ''}|${t}`).digest('hex');
  if (cache.has(key)) { const b = cache.get(key); cache.delete(key); cache.set(key, b); return b; }
  const v = await voice(fetchImpl);
  const res = await fetchImpl(`${API}/text-to-speech/${encodeURIComponent(v.id)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey(), 'content-type': 'application/json', accept: 'audio/mpeg' },
    // Steady and clear, with a little warmth.
    body: JSON.stringify({ text: t, model_id: model(), voice_settings: { stability: 0.55, similarity_boost: 0.75, style: 0.2, use_speaker_boost: true } }),
  });
  if (!res.ok) { const msg = (await res.text().catch(() => '')).slice(0, 200); if (res.status === 404) chosen = null; throw new Error(`ElevenLabs responded ${res.status}: ${msg}`); }
  const buf = Buffer.from(await res.arrayBuffer());
  cache.set(key, buf);
  if (cache.size > 100) cache.delete(cache.keys().next().value);
  return buf;
}

export const ttsStatus = () => ({ provider: ttsProvider(), keyVariable: keyName() || null, voice: chosen?.name || (process.env.RELAY_TTS_VOICE_ID ? 'chosen voice' : '') });
