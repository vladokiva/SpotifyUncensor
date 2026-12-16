function yandexMetadata(markdown) {
  const links = /\[([^\n]*?)\]\(https:\/\/music\.yandex\.[a-z.]+\/(?:album\/\d+\/)?(track|artist)\/(\d+)[^)]*\)|<a\b[^>]*href="https:\/\/music\.yandex\.[a-z.]+\/(?:album\/\d+\/)?(track|artist)\/(\d+)[^"]*"[^>]*>(.*?)<\/a>/gis;
  const catalog = new Map();
  for (const row of markdown.match(/<tr\b[^>]*>[\s\S]*?<\/tr>|^\|[^\n]+/gim) ?? []) {
    const entries = Array.from(row.matchAll(links), m => ({
      type: m[2] ?? m[4], id: m[3] ?? m[5],
      label: (m[1] ?? m[6]).replace(/<[^>]*>/g, '').replace(/\\([^\w\s])/g, '$1')
        .replace(/&(amp|quot|apos|lt|gt|nbsp);/g, (_, key) =>
          ({amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' '})[key]).trim()
    }));
    const track = entries.find(entry => entry.type === 'track');
    const artists = entries.filter(entry => entry.type === 'artist').map(entry => entry.label).filter(Boolean);
    if (!track?.label || !artists.length) continue;
    const metadata = {title: track.label, artists};
    if (!catalog.has(track.id)) catalog.set(track.id, metadata);
    else if (JSON.stringify(catalog.get(track.id)) !== JSON.stringify(metadata)) catalog.set(track.id, null);
  }
  return catalog;
}

export function decodeYandex(index, markdown = '') {
  if (!Array.isArray(index?.sources)) throw Error('Invalid Yandex index');
  const catalog = yandexMetadata(markdown);
  const records = [];
  for (const source of index.sources) {
    for (const storage of source.tracksStorages ?? []) {
      if (typeof storage.urlTemplate !== 'string' || !storage.urlTemplate.includes('%%')) continue;
      const tracks = new Map(Object.entries(storage.tracks ?? {}));
      for (const item of storage.trackIds ?? []) {
        const id = String(item?.id ?? item);
        tracks.set(id, {...tracks.get(id), ...(typeof item === 'object' ? item : {})});
      }
      for (const [id, info] of tracks) {
        if (!/^\d+$/.test(id)) continue;
        const override = source.tracks?.[id];
        const title = override?.title || catalog.get(id)?.title;
        const artists = override?.artists?.map(artist => artist.name).filter(Boolean) || catalog.get(id)?.artists;
        if (!title || !artists?.length) continue;
        const audio = storage.urlTemplate.replaceAll('%%', id).replace(/^raw\.githubusercontent\.com\//, 'https://$&');
        const url = new URL(audio);
        if (info?.v != null) url.searchParams.set('v', String(info.v));
        records.push({spotifyId: 'ym:' + id, title, artists, audioUrl: url.href});
      }
    }
  }
  return records;
}
