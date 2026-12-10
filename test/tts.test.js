// Interview voice: ElevenLabs picks a pleasant, professional female voice; the browser voice is the fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('tts');

test('voice ranking prefers a warm, professional female conversational voice', async () => {
  const { rankVoices } = await import('../src/distribute/tts.js');
  const ranked = rankVoices([
    { voice_id: 'm1', name: 'Brian', category: 'premade', labels: { gender: 'male', use_case: 'narration', description: 'deep' } },
    { voice_id: 'f1', name: 'Gigi', category: 'premade', labels: { gender: 'female', use_case: 'animation', description: 'childish' } },
    { voice_id: 'f2', name: 'Sarah', category: 'premade', labels: { gender: 'female', use_case: 'news', description: 'professional, confident', accent: 'american', age: 'young' } },
    { voice_id: 'f3', name: 'Lily', category: 'premade', labels: { gender: 'female', use_case: 'narration', description: 'warm', accent: 'british', age: 'middle aged' } },
  ]);
  assert.equal(ranked[0].id, 'f2');
  assert.equal(ranked.at(-1).id, 'm1');
});

test('speech is generated once per line with the chosen voice, and cached', async () => {
  process.env.ELEVENLABS_API_KEY = 'xi_test';
  const { synthesize, ttsStatus } = await import(`../src/distribute/tts.js?fresh=${Date.now()}`);
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/voices')) return new Response(JSON.stringify({ voices: [{ voice_id: 'f2', name: 'Sarah', category: 'premade', labels: { gender: 'female', use_case: 'conversational', description: 'warm' } }] }));
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } });
  };
  const a = await synthesize('What are you announcing?', { fetchImpl });
  assert.deepEqual([...a], [1, 2, 3]);
  const tts = calls.find((c) => /text-to-speech/.test(c.url));
  assert.match(tts.url, /\/text-to-speech\/f2\?output_format=mp3_44100_128$/);
  assert.equal(tts.init.headers['xi-api-key'], 'xi_test');
  assert.equal(JSON.parse(tts.init.body).model_id, 'eleven_flash_v2_5');
  await synthesize('What are you announcing?', { fetchImpl });
  assert.equal(calls.filter((c) => /text-to-speech/.test(c.url)).length, 1, 'cached');
  assert.equal(ttsStatus().voice, 'Sarah');
  delete process.env.ELEVENLABS_API_KEY;
});

test('a key that can’t list voices still speaks, with the default female voice', async () => {
  process.env.ELEVENLABS_API_KEY = 'xi_restricted';
  const { synthesize } = await import(`../src/distribute/tts.js?fresh2=${Date.now()}`);
  const urls = [];
  const fetchImpl = async (url) => { urls.push(String(url)); return String(url).endsWith('/voices') ? new Response('{"detail":"missing_permissions"}', { status: 401 }) : new Response(new Uint8Array([9])); };
  await synthesize('Hello there', { fetchImpl });
  assert.ok(urls.some((u) => u.includes('/text-to-speech/EXAVITQu4vr4xnSDxMaL')));
  delete process.env.ELEVENLABS_API_KEY;
});

test('the key is found under common variant names, and only the name is reported', async () => {
  const { ttsStatus } = await import('../src/distribute/tts.js');
  process.env.ELEVEN_LABS_API_KEY = 'xi_variant';
  assert.equal(ttsStatus().provider, 'elevenlabs');
  assert.equal(ttsStatus().keyVariable, 'ELEVEN_LABS_API_KEY');
  assert.ok(!JSON.stringify(ttsStatus()).includes('xi_variant'));
  delete process.env.ELEVEN_LABS_API_KEY;
  assert.equal(ttsStatus().provider, 'browser');
});
