export const normalize = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/ё/g,'е').replace(/[^\p{L}\p{N}*]+/gu,' ').trim();
export function similarity(a,b){
 a=normalize(a); b=normalize(b); if(!a||!b)return 0;
 let row=Array.from({length:b.length+1},(_,i)=>i);
 let next=new Array(b.length+1);
 for(let i=1;i<=a.length;i++){next[0]=i;for(let j=1;j<=b.length;j++)next[j]=Math.min(next[j-1]+1,row[j]+1,row[j-1]+(a[i-1]===b[j-1]||a[i-1]==='*'||b[j-1]==='*'?0:1));const prev=row;row=next;next=prev;}
 return 1-row[b.length]/Math.max(a.length,b.length);
}
const matchIndexes = new WeakMap();
const artistAliases = new Map([['скриптонит', 'skryptonite']]);
const artistKey = artists => [...new Set(artists.map(artist => {
  const name = normalize(artist);
  return artistAliases.get(name) ?? name;
}).filter(Boolean))].sort().join('\0');
const trackTitle = title => normalize(String(title ?? '').replace(/\s*[([](?:feat\.?|ft\.?|prod\.? by)\s+[^)\]]+[)\]]/gi, ''));
const volumeNumber = title => /(?:^| )(\d+|i{1,3}|iv|v|vi{1,3}|ix|x)$/.exec(title)?.[1];

export function sameRecordingMetadata(a, b) {
  const title = trackTitle(a.title);
  const artists = artistKey(a.artists ?? []);
  return Boolean(title && artists && title === trackTitle(b.title) &&
    artists === artistKey(b.artists ?? []));
}

function matchingIndex(records) {
  if (matchIndexes.has(records)) return matchIndexes.get(records);
  const ids = new Map(), artists = new Map();
  for (const record of records) {
    if (!record.spotifyId.startsWith('ym:')) {
      const byId = ids.get(record.spotifyId) ?? [];
      byId.push(record);
      ids.set(record.spotifyId, byId);
    }
    if (record.exactOnly) continue;
    const key = artistKey(record.artists);
    const title = trackTitle(record.title);
    if (!key || !title) continue;
    const group = artists.get(key) ?? [];
    group.push({record, title});
    artists.set(key, group);
  }
  const index = {ids, artists};
  matchIndexes.set(records, index);
  return index;
}

function unambiguous(records) {
  return new Set(records.map(record => record.audioUrl ?? record.spotifyId)).size === 1 ? records[0] : null;
}

export function match(track, records, exactAudioIds) {
  const index = matchingIndex(records);
  const exact = index.ids.get(track.id);
  if (exact) return unambiguous(exact);
  if (exactAudioIds?.has(track.id)) return null;
  const title = trackTitle(track.title);
  if (!title) return null;
  const candidates = index.artists.get(artistKey(track.artists ?? [])) ?? [];
  const normalized = candidates.filter(candidate => title === candidate.title);
  if (normalized.length) return unambiguous(normalized.map(candidate => candidate.record));
  const fuzzy = candidates.filter(candidate => volumeNumber(title) === volumeNumber(candidate.title)).map(candidate => ({
    record: candidate.record, score: similarity(title, candidate.title)
  })).filter(candidate => candidate.score >= 0.88).sort((a, b) => b.score - a.score);
  if (!fuzzy.length) return null;
  return unambiguous(fuzzy.filter(candidate => candidate.score >= fuzzy[0].score - 0.03)
    .map(candidate => candidate.record));
}
