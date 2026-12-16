import {readFile} from 'node:fs/promises';

const read = name => readFile(new URL('../src/' + name, import.meta.url), 'utf8');
export async function workerSource() {
  const wasm = (await read('vendor/aac/src/aac.wasm.js'))
    .replace('import.meta.url','self.location.href').replace('export default createAAC;', '');
  const strip = s => s.replace(/^import .*$/gm,'').replace(/^export (default )?/gm,'');
  const aac = strip(await read('vendor/aac/decode-aac.js'));
  const mp4 = strip(await read('vendor/mp4/decode-mp4.js'))
    .replaceAll("import('@audio/decode-aac')",'aacModule')
    .replace(/import\('@audio\/[^']+'\)/g, "Promise.reject(Error('Unsupported codec'))");
  return [
    wasm,
    'const aacModule = (() => {',
    "function createALAC(){ throw Error('ALAC unavailable'); }",
    aac, 'return {decode, decoder, gapless}; })();',
    mp4, await read('aac-worker.js')
  ].join('\n');
}

export async function aacBundle() {
  const licenses = await Promise.all(['mp4/LICENSE','aac/LICENSE','aac/COPYING'].map(p=>read('vendor/'+p)));
  const source = await workerSource();
  new Function(source);
  return '/*! @audio/decode-mp4 1.3.1 + @audio/decode-aac 1.6.0 (AAC only, adapted for worker)\n' +
    licenses.join('\n') + '\n*/\nconst aacCode = "' + Buffer.from(source).toString('base64') + '";';
}
