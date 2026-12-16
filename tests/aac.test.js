import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {decodeUnsupported} from '../src/aac.js';

async function runWorker(blob) {
  const bundle = await readFile(new URL('../dist/SpotifyUncensor.js', import.meta.url), 'utf8');
  const source = Buffer.from(bundle.match(/^const aacCode = "([^"]+)";/m)[1], 'base64').toString();
  let result;
  const self = {location:{href:'blob:test'}, postMessage(data) { result = data; }};
  runInNewContext(source, {self, console, TextDecoder, TextEncoder, atob, performance});
  await self.onmessage({data:blob});
  return result;
}

test('bundled WASM decodes a synthetic fragmented AAC tone to stereo PCM', async () => {
  const input = await readFile(new URL('./fixtures/tone.m4a', import.meta.url));
  const {pcm, error} = await runWorker(new Blob([input]));
  assert.equal(error, undefined);
  const wav = Buffer.from(pcm);
  assert.equal(wav.toString('ascii',0,4), 'RIFF');
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), 44100);
  assert.equal(wav.readUInt32LE(40), wav.length-44);
  assert.ok(wav.length > 35000 && wav.length < 55000);
  assert.ok(wav.subarray(44).some(v => v !== 0));
});

test('invalid input fails before playback', async () => {
  const result = await runWorker(new Blob(['not audio']));
  assert.match(result.error, /Unknown audio format/);
});

test('cancelled fallback never fetches audio or starts a worker', async () => {
  await assert.rejects(decodeUnsupported('unused', null, AbortSignal.abort()), {name:'AbortError'});
});
