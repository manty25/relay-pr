// Interview voice: ElevenLabs picks a pleasant, professional female voice; the browser voice is the fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('tts');

test('speech is generated once per line with the chosen voice, and cached', async () => {
  process.env.ELEVENLABS_API_KEY = 'xi_test';
  const { synthesize, ttsStatus } = await import(`../src/distribute/tts.js?fresh=${Date.now()}`);
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } });
  };
  const a = await synthesize('What are you announcing?', { fetchImpl });
  assert.deepEqual([...a], [1, 2, 3]);
  const tts = calls.find((c) => /text-to-speech/.test(c.url));
  assert.match(tts.url, /\/text-to-speech\/hpp4J3VqNfWAUOO0d1Us\?output_format=mp3_44100_128$/, 'always Bella');
  assert.equal(tts.init.headers['xi-api-key'], 'xi_test');
  assert.equal(JSON.parse(tts.init.body).model_id, 'eleven_flash_v2_5');
  await synthesize('What are you announcing?', { fetchImpl });
  assert.equal(calls.filter((c) => /text-to-speech/.test(c.url)).length, 1, 'cached');
  assert.equal(ttsStatus().voice, 'Bella');
  delete process.env.ELEVENLABS_API_KEY;
});

test('if Bella is ever unavailable to the account, the backup female voice is used', async () => {
  process.env.ELEVENLABS_API_KEY = 'xi_test2';
  const { synthesize, ttsStatus } = await import(`../src/distribute/tts.js?fresh2=${Date.now()}`);
  const urls = [];
  const fetchImpl = async (url) => { urls.push(String(url)); return /hpp4J3VqNfWAUOO0d1Us/.test(String(url)) ? new Response('{"detail":{"status":"voice_not_found"}}', { status: 404 }) : new Response(new Uint8Array([9])); };
  await synthesize('Hello there', { fetchImpl });
  assert.ok(urls.some((u) => u.includes('/text-to-speech/EXAVITQu4vr4xnSDxMaL')));
  assert.equal(ttsStatus().voice, 'Sarah');
  delete process.env.ELEVENLABS_API_KEY;
});

test('the key is found under common variant names, and only the name is reported', async () => {
  const { ttsStatus } = await import('../src/distribute/tts.js');
  process.env.ELEVEN_LABS_API_KEY = 'xi_variant';
  assert.equal(ttsStatus().provider, 'elevenlabs');
  assert.equal(ttsStatus().keyVariable, 'ELEVEN_LABS_API_KEY');
  assert.ok(!JSON.stringify(ttsStatus()).includes('xi_variant'));
  delete process.env.ELEVEN_LABS_API_KEY;
  assert.equal(ttsStatus().provider, 'none');
});
