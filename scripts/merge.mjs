import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {fetchSource, mergeSources} from '../src/sources.js';

export const merge = mergeSources;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const sources = await Promise.all(config.sources.filter(source => source.approved === true)
    .map(async source => ({
      ...source,
      cacheAudio: source.cacheAudio === true,
      records: source.url ? await fetchSource(source) : JSON.parse(await readFile(source.path, 'utf8'))
    })));
  if (!sources.length) throw Error('No approved sources');
  const {tracks, conflicts} = merge(sources);
  const raw = JSON.stringify(tracks);
  await writeFile('data/tracks.json', raw);
  await writeFile('data/conflicts.json', JSON.stringify(conflicts, null, 2));
  await writeFile('data/manifest.json', JSON.stringify({
    tracksUrl: 'tracks.json', sha256: createHash('sha256').update(raw).digest('hex')
  }, null, 2));
  console.log(`${tracks.length} tracks, ${conflicts.length} conflicts`);
}
