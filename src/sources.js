import {sameRecordingMetadata} from './matching.js';
import {decodeYandex} from './yandex.js';
import {validate} from './database.js';

export function decodeSpotifyMap(index) {
  if (!index?.tracks || Array.isArray(index.tracks) || typeof index.tracks !== 'object') {
    throw Error('Invalid Spotify map');
  }
  return Object.entries(index.tracks).flatMap(([ids, audioUrl]) =>
    ids.split(',').map(id => id.trim()).filter(id => /^[A-Za-z0-9]{22}$/.test(id))
      .map(spotifyId => ({spotifyId, title: '', artists: [], audioUrl})));
}

// The upstream catalog identifies recordings. Playback URLs come from reviewed permissions.
function decodeReviewedMatches(index, permissions) {
  if (!Array.isArray(index) || !Array.isArray(permissions)) {
    throw Error('Invalid reviewed matches or permissions');
  }
  const allowed = new Map();
  for (const permission of permissions) {
    const {spotifyId, yandexId, audioUrl, basis, evidence, credit} = permission ?? {};
    if (typeof spotifyId !== 'string' || !/^[A-Za-z0-9]{22}$/.test(spotifyId) ||
        typeof yandexId !== 'string' || !/^\d+$/.test(yandexId) ||
        typeof audioUrl !== 'string' || new URL(audioUrl).protocol !== 'https:' ||
        !['license', 'rightsholder-permission'].includes(basis) ||
        typeof evidence !== 'string' || !evidence.trim() ||
        typeof credit !== 'string' || !credit.trim() ||
        permission.stream !== true || allowed.has(spotifyId)) {
      throw Error('Invalid or duplicate playback permission');
    }
    allowed.set(spotifyId, permission);
  }

  const mappings = new Map();
  for (const entry of index) {
    if (!allowed.has(entry?.spotify_id)) continue;
    const group = mappings.get(entry.spotify_id) ?? [];
    group.push(entry);
    mappings.set(entry.spotify_id, group);
  }
  const records = [];
  for (const [spotifyId, permission] of allowed) {
    const candidates = mappings.get(spotifyId);
    if (!candidates || candidates.some(entry => entry.yandex_id !== permission.yandexId)) continue;
    const [{spotify_title: title, artists}] = candidates;
    records.push({
      spotifyId, title, artists, audioUrl: permission.audioUrl,
      exactOnly: true, cacheAudio: permission.cacheAudio === true,
      rights: {
        basis: permission.basis, evidence: permission.evidence,
        credit: permission.credit, yandexId: permission.yandexId
      }
    });
  }
  return validate(records);
}

export async function fetchCatalog(config, fetcher = fetch) {
  if (config.format !== 'kochan-matches' || new URL(config.url).protocol !== 'https:') {
    throw Error('Invalid catalog');
  }
  const response = await fetcher(config.url, {cache: 'no-store', signal: AbortSignal.timeout(30000)});
  if (!response.ok) throw Error(config.name + ': HTTP ' + response.status);
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw Error('Empty catalog');
  const ids = new Map();
  for (const row of rows) {
    const {spotify_id: id, yandex_id: ym} = row ?? {};
    if (typeof id !== 'string' || !/^[A-Za-z0-9]{22}$/.test(id) ||
        typeof ym !== 'string' || !/^\d+$/.test(ym)) throw Error('Invalid catalog pair');
    ids.set(id, ids.has(id) && ids.get(id) !== ym ? null : ym);
  }
  return ids;
}

// Metadata never enters the playback index or the persistent snapshot.
export async function fetchYandexMetadata(config, fetcher) {
  const rows = await fetchSource({...config, format: 'yandex-v2'}, fetcher);
  const byId = new Map();
  for (const {spotifyId, title, artists} of rows) {
    const item = {spotifyId, title, artists, source: config.name};
    if (!byId.has(spotifyId)) byId.set(spotifyId, item);
    else if (byId.get(spotifyId) && !sameRecordingMetadata(byId.get(spotifyId), item))
      byId.set(spotifyId, null);
  }
  const items = [...byId.values()].filter(Boolean);
  if (!items.length) throw Error('Empty metadata index');
  return items;
}

export async function fetchSource(config, fetcher = fetch) {
  const reviewedFormat = ['kochan-matches', 'yandex-v2-reviewed'].includes(config.format);
  if (reviewedFormat && config.permissions?.length === 0) return [];
  const read = async url => {
    if (new URL(url).protocol !== 'https:') throw Error('HTTPS required');
    const response = await fetcher(url, {cache: 'no-store', signal: AbortSignal.timeout(30000)});
    if (!response.ok) throw Error(`${config.name}: HTTP ${response.status}`);
    return response.text();
  };
  const [raw, catalog] = await Promise.all([
    read(config.url),
    config.catalogUrl ? read(config.catalogUrl) : ''
  ]);
  const index = JSON.parse(raw);
  switch (config.format ?? 'normalized') {
    case 'liberty-map':
    case 'ym-storage':
    case 'ym-aggregate': {
      const extra = config.extraUrl ? JSON.parse(await read(config.extraUrl)) : undefined;
      return referenceRecords(config,index,extra);
    }
    case 'normalized': return index;
    case 'spotify-map': return decodeSpotifyMap(index);
    case 'kochan-matches': {
      const localMatches = config.localMatches ?? [];
      if (!Array.isArray(index) || !Array.isArray(localMatches)) throw Error('Invalid Kochan29k matches');
      return decodeReviewedMatches([...index, ...localMatches], config.permissions);
    }
    case 'yandex-v2-reviewed': {
      const records = decodeReviewedMatches(config.localMatches, config.permissions);
      const byId = new Map();
      for (const entry of decodeYandex(index, catalog)) {
        const group = byId.get(entry.spotifyId) ?? [];
        group.push(entry);
        byId.set(entry.spotifyId, group);
      }
      return records.filter(record => {
        const entries = byId.get('ym:' + record.rights.yandexId);
        return entries?.every(entry => sameRecordingMetadata(record, entry));
      });
    }
    case 'yandex-v2': {
      const records = decodeYandex(index, catalog);
      if (!records.length) throw Error(`${config.name}: no usable track metadata`);
      const exactIds = new Set((config.exactCatalogIds ?? []).map(id=>'ym:'+id));
      for (const record of records) if (exactIds.has(record.spotifyId)) record.exactOnly = true;
      // Resolve editions inside the named source, before mirror priorities apply.
      for (const pair of config.bindings ?? []) {
        if (!/^[a-zA-Z0-9]{22}$/.test(pair.spotify_id) || !/^\d+$/.test(pair.yandex_id)) continue;
        const rows = records.filter(r => r.spotifyId === 'ym:' + pair.yandex_id);
        if (rows.length !== 1 || !sameRecordingMetadata(rows[0],
          {title:pair.catalog_title, artists:pair.artists})) continue;
        records.push({...rows[0], spotifyId:pair.spotify_id, title:pair.spotify_title,
          catalogId:rows[0].spotifyId, exactOnly:true});
      }
      return records;
    }
    default: throw Error(`Unknown source format: ${config.format}`);
  }
}

// Lower priorities provide coverage for IDs absent from higher priorities.
export function mergeSources(sources) {
  const groups = new Map();
  for (const {name, records, priority = 0, cacheAudio = true} of sources) {
    if (!Number.isFinite(priority)) throw Error('Invalid source priority');
    validate(records, {allowDuplicates: true});
    for (const record of records) {
      const group = groups.get(record.spotifyId) ?? [];
      group.push({...record, source: name, priority, cacheAudio: cacheAudio && record.cacheAudio !== false});
      groups.set(record.spotifyId, group);
    }
  }
  const tracks = [], conflicts = [], alternatives = [];
  for (const [id, rows] of groups) {
    const priority = Math.max(...rows.map(row => row.priority));
    const selected = rows.filter(row => row.priority === priority);
    if (new Set(selected.map(row => row.audioUrl)).size > 1) {
      conflicts.push({id, rows});
      continue;
    }
    const {priority: _, ...record} = selected.find(row => row.title && row.artists.length) ?? selected[0];
    const sameUrl = rows.filter(row => row.audioUrl === record.audioUrl);
    const otherUrls = rows.filter(row => row.audioUrl !== record.audioUrl);
    if (otherUrls.length) alternatives.push({id, rows: otherUrls});
    tracks.push({...record, sources: [...new Set(sameUrl.map(row => row.source))],
      cacheAudio: selected.every(row => row.cacheAudio)});
  }
  return {tracks, conflicts, alternatives};
}

// Keep catalog IDs separate from playable records, including on mirrors.
export function decodeReference(format, index, extra) {
  const ids = new Set(), rows = [];
  function add(value) {
    if (!['string','number'].includes(typeof value) || !/^[1-9]\d*$/.test(String(value)) ||
        !Number.isSafeInteger(Number(value))) throw Error('Invalid Yandex ID');
    ids.add('ym:' + value);
  }
  if (format === 'liberty-map') {
    if (!index?.tracks || Array.isArray(index.tracks)) throw Error('Invalid Liberty map');
    for (const id of Object.keys(index.tracks)) add(id);
  } else if (format === 'ym-aggregate' || format === 'ym-storage') {
    if (format === 'ym-aggregate') {
      if (index?.schemaVersion !== 1 || !Array.isArray(index.tracks)) throw Error('Invalid aggregate');
      for (const row of index.tracks) if (row.kind === 'yandex_candidate') add(row.id);
    }
    const data = format === 'ym-storage' ? index : extra;
    for (const source of data.sources) {
      for (const storage of source.tracksStorages) {
        for (const item of storage.trackIds) {
          const id = item?.id ?? item;
          add(id);
          const meta = source.tracks?.[id];
          const artists = meta?.artists?.map(a=>a.name);
          if (typeof meta?.title === 'string' && meta.title.trim() && artists?.length &&
              artists.every(a=>typeof a === 'string' && a.trim()))
            rows.push({spotifyId:'ym:'+id,title:meta.title,artists});
        }
      }
    }
  } else throw Error('Unknown reference format');
  if (!ids.size) throw Error('Empty reference catalog');
  return {ids,rows};
}

// Match the exact reviewed URL. An ID shared by mirrors does not authorize a different file.
export function referenceRecords(config, index, extra) {
  if (config.approved !== true || config.catalogOnly !== false) return [];
  const urls = new Map();
  const add = (id,url) => {
    const key = String(id);
    urls.set(key,urls.has(key) && urls.get(key) !== url ? null : url);
  };
  if (config.format === 'liberty-map') {
    for (const [id,url] of Object.entries(index.tracks)) add(id,url);
  } else {
    const data = config.format === 'ym-aggregate' ? extra : index;
    for (const source of data.sources) {
      for (const storage of source.tracksStorages) {
        if (!storage.urlTemplate?.includes('%%')) continue;
        for (const item of storage.trackIds) {
          const id = item?.id ?? item;
          const url = storage.urlTemplate.replaceAll('%%',String(id))
            .replace(/^raw\.githubusercontent\.com\//,'https://raw.githubusercontent.com/');
          add(id,url);
        }
      }
    }
  }
  if (config.direct === true && !Object.hasOwn(config,'permissions')) {
    const data = config.format === 'ym-aggregate' ? extra : index;
    const candidates = [];
    for (const [id,audioUrl] of urls) {
      if (!/^[1-9]\d*$/.test(id) || !audioUrl) continue;
      const expected = {
        'liberty-map':'https://huggingface.co/datasets/naloz/YMliberty/resolve/main/tracks/'+id+'.mp3',
        'ym-storage':'https://raw.githubusercontent.com/seuyh/FckCensorDataAdditional/refs/heads/main/tracks/'+id,
        'ym-aggregate':'https://raw.githubusercontent.com/Mag1c3R/Yandex-Music-UnCensored-Tracks/refs/heads/main/tracks/'+id+'.mp3'
      };
      if (expected[config.format] !== audioUrl) continue;
      const hints = [config.metadata?.[id]];
      for (const source of data.sources ?? []) {
        const meta = source.tracks?.[id];
        if (meta) hints.push({title:meta.title,artists:meta.artists?.map(a=>a.name)});
      }
      const info = hints.find(Boolean);
      if (!info || !hints.filter(Boolean).every(h=>sameRecordingMetadata(h,info))) continue;
      candidates.push({spotifyId:'ym:'+id,title:info.title,artists:info.artists,audioUrl,
        cacheAudio:config.cacheAudio === true});
    }
    return validate(candidates);
  }
  const records = decodeReviewedMatches(config.localMatches ?? [],config.permissions ?? []);
  return records.filter(r=>{
    const id = r.rights.yandexId;
    if (urls.get(id) !== r.audioUrl) return false;
    const data = config.format === 'ym-aggregate' ? extra : index;
    for (const source of data.sources ?? []) {
      const meta = source.tracks?.[id];
      if (meta && !sameRecordingMetadata(r,{title:meta.title,artists:meta.artists?.map(a=>a.name)})) return false;
    }
    return true;
  }).map(r=>({...r,catalogId:'ym:'+r.rights.yandexId}));
}
