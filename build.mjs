import {aacBundle} from './scripts/aac-bundle.mjs';
import {readFile,mkdir,writeFile} from 'node:fs/promises';

import {createHash} from 'node:crypto';
import {dirname,resolve} from 'node:path';

const personal = process.argv[2] === '--personal';
const manifest = personal && resolve(process.argv[3]);
const additions = [];
if (personal) {
  for (const {spotifyId,title,artists,file,sha256} of JSON.parse(await readFile(manifest,'utf8'))) {
    const bytes = await readFile(resolve(dirname(manifest),file));
    if (!/^[a-zA-Z0-9]{22}$/.test(spotifyId) || additions.some(r=>r.spotifyId===spotifyId) ||
        createHash('sha256').update(bytes).digest('hex')!==sha256) throw Error('Invalid personal track '+spotifyId);
    additions.push({spotifyId,title,artists,sha256,mp3:bytes.toString('base64')});
  }
}
const modules = ['matching','yandex','sources','database','audio','persistent','cache','aac','player','manual','titles','lyrics','paused','clock','index'];
const parts = await Promise.all(modules.map(async name =>
  (await readFile(`src/${name}.js`, 'utf8')).replace(/^import .*\n|^export /gm, '')));
const [tracks, config] = await Promise.all(['tracks', 'remote'].map(async name =>
  JSON.parse(await readFile(`data/${name}.json`, 'utf8'))));
// A local setup survives updates to the public defaults.
try {
  const local = JSON.parse(await readFile('data/remote.local.json','utf8'));
  if (!Array.isArray(local.sources)) throw Error('Invalid remote.local.json sources');
  config.sources = local.sources;
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
// Display rules are local metadata even when an audio source is disabled.
const labels = config.sources.flatMap(s=>s.bindings ?? []).filter(r=>r.display_title)
  .map(({spotify_id,single_id,spotify_title,display_title,artists})=>
    ({spotify_id,single_id,spotify_title,display_title,artists}));
await mkdir('dist', {recursive: true});
await writeFile(personal ? resolve(dirname(manifest),'SpotifyUncensor.js') : 'dist/SpotifyUncensor.js', [
  '(()=>{',
  `const personalTracks = ${JSON.stringify(additions)};`,
  `const bundledTracks = ${JSON.stringify(tracks)};`,
  `const remoteSources = ${JSON.stringify(config.sources.filter(source => source.approved === true || source.catalogOnly === true))};`,
  `const exactAudioIds = new Set(${JSON.stringify(config.exactAudioIds ?? [])});`,
  `const titleRules = ${JSON.stringify(labels.concat(config.titles ?? []))};`,
  `const trackHints = new Map(${JSON.stringify((config.trackHints ?? []).map(t=>[t.id,t]))});`,
  await aacBundle(),
  ...parts,
  '})();\n'
].join('\n'));
