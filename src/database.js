import {match,sameRecordingMetadata} from './matching.js';
import {referenceRecords, decodeReference, fetchYandexMetadata, fetchCatalog, fetchSource, mergeSources} from './sources.js';

export function validate(records, {allowDuplicates = false} = {}) {
  if (!Array.isArray(records)) throw Error('Invalid index');
  const ids = new Set();
  for (const record of records) {
    const {spotifyId, title, artists, audioUrl} = record ?? {};
    const idOnly = typeof spotifyId === 'string' && !spotifyId.startsWith('ym:') && title === '' && artists?.length === 0;
    if (typeof spotifyId !== 'string' || !spotifyId || typeof title !== 'string' ||
        !Array.isArray(artists) || artists.some(artist => typeof artist !== 'string' || !artist.trim()) ||
        (!idOnly && (!title.trim() || !artists.length)) ||
        typeof audioUrl !== 'string' || new URL(audioUrl).protocol !== 'https:' ||
        (!allowDuplicates && ids.has(spotifyId))) {
      throw Error('Invalid or duplicate record');
    }
    ids.add(spotifyId);
  }
  return records;
}

export class Database {
  constructor({url = '', storage, fetcher = fetch, sources = [], local = []} = {}) {
    this.url = url;
    this.storage = storage;
    this.fetcher = fetcher;
    const reference = s => ['liberty-map','ym-storage','ym-aggregate'].includes(s.format);
    this.references = sources.filter(s=>reference(s) && (s.catalogOnly === true || s.approved === true))
      .map(config=>({config,ids:new Set(),rows:[],error:null}));
    this.sources = sources.filter(s => s.approved === true && !(reference(s) && s.catalogOnly === true));
    this.referenceTracks = new Map();
    this.lastGood = new Map();
    this.sourceErrors = [];
    this.manifest = this.url ? {name:'manifest',cacheAudio:true} : null;
    this.catalogSource = sources.find(s => s.format === 'kochan-matches' &&
      s.catalogOnly === true && (s.approved !== true || !s.permissions?.length));
    this.metadataSource = this.sources.find(s => s.format === 'yandex-v2-reviewed' && s.indexMetadata);
    this.metadataRows = [];
    this.metadataError = null;
    this.catalog = new Map();
    this.catalogError = null;
    this.local = validate(local);
    this.records = this.local;
    this.pending = null;
    this.error = null;
    this.conflicts = [];
    this.alternatives = [];
    this.conflictCount = 0;
    this.alternativeCount = 0;
    this.config = JSON.stringify([this.url, this.sources, this.local]);
  }

  async manifestRecords() {
    const manifestResponse = await this.request(this.url);
    const manifest = await manifestResponse.json();
    const response = await this.request(new URL(manifest.tracksUrl, this.url).href);
    const raw = await response.text();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== manifest.sha256) throw Error('Checksum mismatch');
    return validate(JSON.parse(raw));
  }

  async request(url) {
    if (new URL(url).protocol !== 'https:') throw Error('HTTPS required');
    const response = await this.fetcher(url, {cache: 'no-store', signal: AbortSignal.timeout(30000)});
    if (!response.ok) throw Error('Database HTTP ' + response.status);
    return response;
  }

  async refreshReference(entry) {
    const {format,url,extraUrl} = entry.config;
    const read = async address => (await this.request(address)).json();
    try {
      const [index,extra] = await Promise.all([read(url), extraUrl && read(extraUrl)]);
      const data = decodeReference(format,index,extra);
      const records = referenceRecords(entry.config,index,extra);
      if (this.stopped) return;
      this.referenceTracks.set(entry.config,records);
      Object.assign(entry,data,{error:null});
    } catch (error) {
      if (!this.stopped) entry.error = error.message;
    }
  }

  refresh() {
    if (this.pending) return this.pending;
    if (this.stopped) return Promise.resolve();
    const catalog = this.catalogSource && fetchCatalog(this.catalogSource, this.fetcher)
      .then(ids => {
        if (this.stopped) return;
        this.catalog = ids;
        this.catalogError = null;
      }).catch(error => { if (!this.stopped) this.catalogError = error.message; });
    const metadata = this.metadataSource && fetchYandexMetadata(this.metadataSource, this.fetcher)
      .then(rows => {
        if (this.stopped) return;
        this.metadataRows = rows;
        this.metadataError = null;
      }).catch(error => { if (!this.stopped) this.metadataError = error.message; });
    const refreshes = new Map(this.references.map(entry=>[entry.config,this.refreshReference(entry)]));
    const audio = (this.url || this.sources.length) ? this.update(refreshes) : undefined;
    this.pending = Promise.all([catalog, audio, metadata, ...refreshes.values()]).catch(error => {
      this.error = error.message;
      throw error;
    }).finally(() => { this.pending = null; });
    return this.pending;
  }

  async update(refreshes) {
    const configs = this.manifest ? [...this.sources,this.manifest] : this.sources;
    const results = await Promise.allSettled(configs.map(async source => {
      if (source === this.manifest) return this.manifestRecords();
      if (refreshes.has(source)) {
        await refreshes.get(source);
        const entry = this.references.find(e=>e.config===source);
        if (entry.error) throw Error(entry.error);
        return this.referenceTracks.get(source) ?? [];
      }
      return validate(await fetchSource(source,this.fetcher),{allowDuplicates:true});
    }));
    if (this.stopped) return;
    const errors = [], sources = [];
    let missing = false;
    for (const [i,source] of configs.entries()) {
      const result = results[i];
      if (result.status==='fulfilled') this.lastGood.set(source,result.value);
      else errors.push({name:source.name,error:String(result.reason?.message ?? result.reason)});
      const records = this.lastGood.get(source);
      if (!records) { missing=true; continue; }
      sources.push({...source,cacheAudio:source.cacheAudio===true,records});
    }
    this.sourceErrors = errors;
    const warning = errors.map(e=>e.name+' — '+e.error).join(', ');
    // Never replace a complete startup snapshot with a partial index.
    const noneUpdated = errors.length===configs.length;
    if ((missing && this.restored) || noneUpdated) throw Error(warning);
    this.restored = false;
    // A new edition with the same metadata must not break an existing lookup.
    const primary = [this.local,...sources.filter(s=>!s.direct).map(s=>s.records)].flat();
    for (const source of sources) {
      if (source.direct !== true) continue;
      source.records = source.records.filter(r=>{
        const existing = match(r,primary);
        return !existing || existing.spotifyId === r.spotifyId || !sameRecordingMetadata(existing,r);
      });
    }
    const {tracks, conflicts, alternatives} = mergeSources([{name: 'bundled', records: this.local}, ...sources]);
    if (this.stopped) return;
    if (JSON.stringify(this.records) !== JSON.stringify(tracks)) this.records = tracks;
    this.conflicts = conflicts;
    this.alternatives = alternatives;
    this.conflictCount = conflicts.length;
    this.alternativeCount = alternatives.length;
    this.error = warning || null;
    if (missing) return;
    try {
      this.storage?.set('anticensor-plus:source-snapshot', JSON.stringify({
        config: this.config, tracks, conflictCount: conflicts.length, alternativeCount: alternatives.length
      }));
    } catch (error) {
      this.error = 'Snapshot: ' + error.message;
    }
  }

  start() {
    this.stopped = false;
    try {
      const saved = JSON.parse(this.storage?.get('anticensor-plus:source-snapshot') || 'null');
      if (saved?.config === this.config) {
        this.records = validate(saved.tracks);
        this.restored = this.records.length>0;
        this.conflictCount = saved.conflictCount ?? 0;
        this.alternativeCount = saved.alternativeCount ?? 0;
      }
    } catch {}
    const refresh = () => this.refresh().catch(error => console.warn('[SpotifyUncensor]', error));
    refresh();
    this.timer = setInterval(refresh, 3600000);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
  }
}
