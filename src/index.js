(async () => {
  for (let i = 0; i < 120 && !globalThis.Spicetify?.Player?.addEventListener; i++) {
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  const api = globalThis.Spicetify;
  if (!api?.Player?.addEventListener) return;
  if (globalThis.document) {
    for (let i = 0; i < 100 && !api.Platform?.PlayerAPI?.play; i++)
      await new Promise(resolve => setTimeout(resolve, 100));
  }
  globalThis.SpotifyUncensor?.stop?.();

  const cache = new AudioCache({persistent: new PersistentCache()});
  const db = new Database({
    url: api.LocalStorage?.get('anticensor-plus:manifest-url') || '',
    storage: api.LocalStorage,
    sources: remoteSources,
    local: bundledTracks
  });
  const personal = new Map(personalTracks.map(({mp3,...record}) => {
    const bytes = Uint8Array.from(atob(mp3), c=>c.charCodeAt(0));
    const audioUrl = URL.createObjectURL(new Blob([bytes],{type:'audio/mpeg'}));
    return [record.spotifyId,{...record,audioUrl,source:'Local MP3',exactOnly:true,cacheAudio:false}];
  }));
  db.personal = personal;
  const lookupAudio = (track,rows) => personal.get(track.id) ?? match(track,rows,exactAudioIds);
  const adapter = new BrowserAdapter(api, cache);
  const windows = /^Win/i.test(globalThis.navigator?.platform ?? '') ||
    /Windows NT/i.test(globalThis.navigator?.userAgent ?? '');
  const trimKey = 'anticensor-plus:windows-trim-db';
  const trimOptions = [0,-3,-6,-9,-12,-15,-18];
  if (windows) {
    const stored = api.LocalStorage?.get(trimKey);
    adapter.trimDb = trimOptions.find(db=>String(db)===stored) ?? -6;
  }
  const engine = new Replacement(adapter);
  const metadata = item => ({
    id: /^spotify:track:([^:]+)$/.exec(item?.uri)?.[1],
    title: item?.metadata?.title || item?.name || '',
    artists: Object.entries(item?.metadata || {})
      .filter(([key, value]) => /^artist_name(?:[:_]\d+)?$/.test(key) && typeof value === 'string')
      .map(([, value]) => value)
  });
  // Remember metadata only, never reuse an old audio decision after an index refresh.
  const known = new Map();
  function remember(track) {
    if (!track.id || !track.title || !track.artists.length) return;
    known.set(track.id,track);
    if (known.size > 256) known.delete(known.keys().next().value);
  }
  for (const source of remoteSources) {
    for (const pair of [...(source.localMatches ?? []), ...(source.bindings ?? [])]) {
      if (Array.isArray(pair.artists)) remember({
        id:pair.spotify_id, title:pair.spotify_title, artists:pair.artists
      });
    }
  }
  // Only warm a file with persisted metadata. Playback still requires a fresh match.
  const hintStore=new WarmMetadata();
  let hintsCleared=false;
  const warmHints=new Map();
  const hintsReady=hintStore.read().then(rows=>{
    if(hintsCleared) return;
    for(const track of rows.slice(-128)) {
      if(/^[a-zA-Z0-9]{22}$/.test(track?.id) && typeof track.title==='string' &&
          Array.isArray(track.artists) && track.artists.every(x=>typeof x==='string'))
        warmHints.set(track.id,track);
    }
  }).catch(()=>{});
  function saveHint(track) {
    if(!track.title || !track.artists.length) return;
    warmHints.delete(track.id);
    warmHints.set(track.id,track);
    if(warmHints.size>128) warmHints.delete(warmHints.keys().next().value);
    hintStore.write([...warmHints.values()]).catch(()=>{});
  }
  const nativeKey = 'anticensor-plus:native-playback';
  let nativeOnly = api.LocalStorage?.get(nativeKey) === 'true';
  const clockKey = 'anticensor-plus:spotify-clock';
  let spotifyClock = !nativeOnly && String(api.LocalStorage?.get(clockKey) ?? globalThis.localStorage?.getItem(clockKey)) === 'true';
  const pilot = new PausedPilot(api,adapter,uri => {
    const id = uri.split(':')[2];
    if (nativeOnly) return false;
    const record=lookupAudio(known.get(id) || trackHints.get(id) || (spotifyClock && warmHints.get(id)) || {id},db.records);
    if (spotifyClock && record && id!==trackId) {
      adapter.preload(record,{manual:true});
      if (adapter.prepared) adapter.prepared.intentUntil=Date.now()+3500;
    }
    return !spotifyClock && Boolean(record);
  });
  const clock = new ConnectClock(pilot,adapter);
  clock.enabled = spotifyClock;
  adapter.holdOnPause=()=>clock.enabled && !stopped && !pilot.remote() &&
    Boolean(current && engine.abort && api.Player.data?.item?.uri==='spotify:track:'+trackId);
  adapter.startGain=()=>clock.tail ? 0 : clock.short?.audio ?
    Math.min(1,(Date.now()-clock.short.start)/300) : 1;
  adapter.managedGain=()=>clock.enabled && Boolean(clock.short || clock.tail || pilot.mix);
  let remote, trackId, records, current, previousProgress, metadataKey;
  let stopped = false, warming = false, metadataTimer = null;
  db.start();
  adapter.onFailure = error => {
    if (clock.enabled) {
      clock.endSwitch();
      clock.cancel();
    }
    engine.fail(error);
  };

  async function change(force = false) {
    if (stopped) return;
    const track = metadata(api.Player.data?.item);
    const blocked = pilot.remote();
    const localChanged = remote !== blocked;
    remote = blocked;
    if (remote && localChanged) {
      if (spotifyClock) clock.leaveDevice();
      pilot.intent = pilot.advance = pilot.queued = null;
      adapter.dropPrepared();
    }
    if (localChanged) force = true;
    const changed = !localChanged && trackId && track.id && track.id !== trackId;
    const sameTrack = track.id === trackId;
    const key = JSON.stringify([track.title, track.artists]);
    if (!force && sameTrack && records === db.records && key === metadataKey) return;
    remember(track);
    metadataKey = key;
    trackId = track.id;
    records = db.records;
    const incomplete = !track.title || !track.artists.length;
    const candidate = incomplete ? known.get(trackId) ?? trackHints.get(trackId) ?? track : track;
    const next = trackId ? lookupAudio(candidate, records) : null;
    if (!force && sameTrack && next?.audioUrl === current?.audioUrl &&
        next?.cacheAudio === current?.cacheAudio) return;
    current = next;
    if (metadataTimer !== null) clearTimeout(metadataTimer);
    metadataTimer = null;
    const carry = sameTrack && pilot.wanted && !remote;
    const position = carry && pilot.audio ? pilot.audio.currentTime * 1000 : null;
    if (pilot.record) pilot.leave(nativeOnly ? null : next);
    if (remote || nativeOnly || (globalThis.document && !pilot.enabled)) {
      engine.stop();
      if (carry && !remote) {
        if (position != null) api.Player.seek(Math.round(position));
        api.Player.play();
      }
      return;
    }
    if (spotifyClock && pilot.enabled) {
      if (localChanged) clock.returnDevice(Boolean(next));
      clock.transition(engine,next,api.Player.data?.item?.uri,changed && (!incomplete || next));
    }
    if (spotifyClock && pilot.enabled && next) {
      if (carry) {
        if (position != null) api.Player.seek(Math.round(position));
        api.Player.play();
      }
      const epoch=cache.epoch;
      if(await engine.play(next) && epoch===cache.epoch && next.cacheAudio!==false && !stopped) saveHint(track);
      if (clock.enabled) clock.gains();
      return;
    }
    if (carry && next) pilot.intent = {uri:api.Player.data.item.uri, position:position ?? 0, expires:Date.now()+1000};
    if (carry && !next) {
      if (position != null) api.Player.seek(Math.round(position));
      api.Player.play();
    }
    if (next && pilot.enabled) {
      engine.stop();
      if (!pilot.remote()) pilot.enter(next);
    } else if (next) await engine.play(next);
    else if (!sameTrack && trackId && (!track.title || !track.artists.length) &&
             adapter.saved !== null && api.Player.isPlaying()) {
      // Dispose the previous audio now, but allow one tick for late metadata.
      engine.stop(true);
      metadataTimer = setTimeout(() => {
        metadataTimer = null;
        if (!current) adapter.restore();
      }, 280);
    } else engine.stop();
  }

  const report = error => console.warn('[SpotifyUncensor]', error);
  pilot.onReplay = () => change(true).catch(report);
  const songChange = () => {
    previousProgress = undefined;
    change().catch(report);
  };
  api.Player.addEventListener('songchange', songChange);
  // Let Spotify handle Space, media keys and clicks. Follow its confirmed state.
  const playbackChanged=()=>{
    if(!adapter.holdOnPause()) return;
    try {
      adapter.sync();
      clock.sync();
    } catch(error) { adapter.onFailure(error); }
  };
  api.Player.addEventListener('onplaypause', playbackChanged);
  // React to local changes in the same callback, without seeking or resuming audio.
  let volumeEvents, handlingVolume = false;
  const volumeChanged = event => {
    if (stopped || handlingVolume || event?.data?.isLocal === false) return;
    handlingVolume = true;
    try {
      if (pilot.remote()) return;
      if (pilot.enabled && !spotifyClock) pilot.syncVolume();
      else if (engine.abort) { adapter.syncVolume(); if (spotifyClock) clock.gains(); }
    }
    catch (error) { if (pilot.record) pilot.fail(error); else adapter.onFailure(error); }
    finally { handlingVolume = false; }
  };
  try {
    const events = api.Platform?.PlaybackAPI?.getEvents?.();
    if (events?.addListener && events.removeListener) {
      events.addListener('volume', volumeChanged);
      volumeEvents = events;
    }
  } catch (error) { report(error); }
  let nextMetadataCheck = 0;
  const tick = setInterval(() => {
    const progress = api.Player.getProgress?.();
    const restarted = previousProgress > 2000 && progress < 400 &&
      previousProgress >= (api.Player.getDuration?.() ?? Infinity) - 1000;
    previousProgress = progress;
    if (!pilot.enabled || restarted || records !== db.records || remote !== pilot.remote() ||
        (pilot.record || engine.abort) && api.Player.data?.item?.uri?.split(':')[2] !== trackId || Date.now() >= nextMetadataCheck) {
      nextMetadataCheck = Date.now()+400;
      change(!pilot.record && restarted).catch(report);
    }
    try {
      if (pilot.enabled && !spotifyClock) pilot.sync();
      else if (!remote && engine.abort && !(spotifyClock && clock.waitingForChange())) adapter.sync();
      if (spotifyClock) clock.sync();
    }
    catch (error) { if (pilot.record) pilot.fail(error); else adapter.onFailure(error); }
  }, 50);

  const restoreTitles = installTitles(globalThis.document,titleRules,()=>api.Player.data?.item?.uri?.split(':')[2],()=>api.Platform?.History?.location?.pathname,()=>api.Queue?.nextTracks);
  const manual = manualWarmup(globalThis.document, track => {
    if (nativeOnly || remote) return null;
    remember(track);
    if (track.id && track.id === trackId) return null;
    const record = lookupAudio(known.get(track.id) ?? trackHints.get(track.id) ?? track, db.records);
    return record?.audioUrl === current?.audioUrl ? null : record;
  }, adapter);
  const clear = async () => {
    hintsCleared=true;
    warmHints.clear();
    manual.cancel();
    adapter.dropPrepared();
    try { await Promise.all([cache.clear(),hintStore.write([])]); } catch (error) { report(error); }
  };
  let menu, trimMenu, nativeMenu, clockMenu, diagnosticMenu;
  function diagnose() {
    const s=globalThis.SpotifyUncensor.status();
    const phase=s.remoteDevice ? 'другое устройство' : !s.spotifyClock ? 'Connect выключен' :
      !s.matched ? 'нет совпадения' : engine.error ? 'ошибка аудио' :
      !api.Player.isPlaying() ? 'пауза' : s.waitingForVolume ? 'нет громкости' :
      s.replacementPlaying ? 'подмена играет' : 'ожидание подмены';
    const percent=v=>Number.isFinite(v) ? Math.round(v*100)+'%' : '—';
    const reason=String(engine.error || s.error || '').replace(/https?:[^ ]+/g,'…').slice(0,90);
    api.showNotification([phase,s.spotifyId,s.source || s.records+' записей',
      'Spotify '+percent(s.localVolume),'подмена '+percent(s.replacementVolume),reason].filter(Boolean).join(' · '),false,15000);
  }
  function setMode(native,clockMode) {
    if (spotifyClock && !clockMode) { clock.endSwitch(); clock.cancel(); engine.stop(); }
    nativeOnly = native;
    spotifyClock = clock.enabled = clockMode;
    clock.paint();
    nativeMenu.isEnabled = native;
    clockMenu.isEnabled = clockMode;
    api.LocalStorage?.set(nativeKey,String(native));
    api.LocalStorage?.set(clockKey,String(clockMode));
    globalThis.localStorage?.setItem(clockKey,String(clockMode));
    pilot.intent = null;
    change(true).catch(report);
  }
  try {
    menu = new api.Menu.Item('SpotifyUncensor — Clear audio cache', false, clear);
    menu.register();
    if (pilot.enabled) {
      nativeMenu = new api.Menu.Item('SpotifyUncensor — Только Spotify',nativeOnly,()=>setMode(!nativeOnly,false));
      clockMenu = new api.Menu.Item('SpotifyUncensor — Connect и Discord (эксперимент)',spotifyClock,()=>setMode(false,!spotifyClock));
      clockMenu.register();
      if (api.showNotification) {
        diagnosticMenu=new api.Menu.Item('SpotifyUncensor — Диагностика Connect',false,diagnose);
        diagnosticMenu.register();
      }
      nativeMenu.register();
    }
    if (windows && api.Menu.SubMenu) {
      const items = trimOptions.map(db=>new api.Menu.Item(db+' дБ',db===adapter.trimDb,()=>{
        adapter.trimDb=db;
        items.forEach((item,i)=>{item.isEnabled=trimOptions[i]===db;});
        volumeChanged();
        api.LocalStorage?.set(trimKey,String(db));
      }));
      trimMenu=new api.Menu.SubMenu('SpotifyUncensor — Громкость подмены',items);
      trimMenu.register();
    }
  } catch (error) { report(error); }

  const queuedRecord = entry => {
    const track = metadata(entry?.contextTrack || entry);
    remember(track);
    if (!track.id || track.id === trackId) return null;
    const record = lookupAudio(known.get(track.id) ?? trackHints.get(track.id) ?? track, db.records);
    if (record?.audioUrl===current?.audioUrl) return null;
    return record?.cacheAudio !== false || (spotifyClock && personal.has(track.id)) ? record : null;
  };
  // The next track has its own slot so slow downloads further down the queue cannot block it.
  const primeNext = () => {
    if (stopped || nativeOnly || remote || manual.pending() || adapter.prepared?.intentUntil>Date.now() || pilot.mix) return;
    const entry = api.Queue?.nextTracks?.[0];
    const uri = (entry?.contextTrack || entry)?.uri;
    if (uri && uri === api.Player.data?.item?.uri) {
      pilot.queued = null;
      adapter.dropPrepared();
      return;
    }
    const record = queuedRecord(entry);
    pilot.queued = record ? {uri,record} : null;
    if (!nativeOnly && !remote) adapter.preload(record);
  };
  const nextTimer = setInterval(primeNext, 500);
  db.pending?.then(primeNext, report);
  // Read only existing disk entries. Never fetch recent tracks on startup.
  Promise.all([hintsReady,db.pending,cache.persistent.ready]).then(async()=>{
    for(const hint of [...warmHints.values()].slice(-5).reverse()) {
      if(stopped || hintsCleared || !spotifyClock || pilot.remote()) break;
      const record=lookupAudio(hint,db.records);
      if(record?.cacheAudio===true && !cache.get(record.audioUrl) &&
         cache.persistent.mayHave(record.audioUrl)) await cache.readDisk(record.audioUrl);
    }
  }).catch(report);
  const prefetch = setInterval(async () => {
    const queue = api.Queue?.nextTracks;
    if (nativeOnly || remote || warming || stopped || !Array.isArray(queue)) return;
    warming = true;
    const epoch = cache.epoch;
    try {
      for (const entry of queue.slice(1, 5)) {
        if (stopped || epoch !== cache.epoch) break;
        const record = queuedRecord(entry);
        if (record && record.cacheAudio!==false) await cache.load(record.audioUrl).catch(() => {});
      }
    } finally { warming = false; }
  }, 3000);

  const unload = () => globalThis.SpotifyUncensor?.stop();
  globalThis.addEventListener?.("pagehide",unload);
  globalThis.SpotifyUncensor = {
    db, cache, clearCache: clear,
    status() {
      const pendingMappings = current || !trackId ? [] : db.sources.flatMap(source =>
        (source.localMatches ?? []).filter(pair => pair.spotify_id === trackId &&
          !source.permissions?.some(p => p.spotifyId === trackId && p.yandexId === pair.yandex_id && p.stream))
          .map(pair => ({source: source.name, yandexId: pair.yandex_id})));
      const native = metadata(api.Player.data?.item);
      const lookup = native.title && native.artists.length ? native : trackHints.get(trackId) ?? native;
      const ym = current?.catalogId ?? current?.spotifyId ?? (db.catalog.get(trackId) && 'ym:'+db.catalog.get(trackId));
      const catalogs = db.references.map(({config,ids,rows,error})=>({
        name:config.name, size:ids.size, metadata:rows.length, error,
        approved:config.approved === true, catalogOnly:config.catalogOnly === true,
        indexed:(db.referenceTracks.get(config) ?? []).length,
        selected:db.records.filter(record=>record.source===config.name).length,
        cacheAllowed:config.cacheAudio === true && !!db.referenceTracks.get(config)?.some(r=>r.cacheAudio),
        candidate:ids.has(ym) ? ym : match(lookup,rows)?.spotifyId ?? null
      }));
      return {
        catalogs, sourceErrors:db.sourceErrors.slice(),
        pendingTrack: !current ? trackHints.get(trackId)?.title ?? null : null,
        pendingMappings, nativeOnly, spotifyClock, remoteDevice:remote, crossfadeMs:pilot.fadeMs(), fading:Boolean(pilot.mix || clock.tail || clock.nativeFade || clock.short), sliderVolume:clock.owns() ? adapter.saved : null,
        source:current?.source, recording:current?.catalogId ?? current?.spotifyId,
        position:adapter.active?.currentTime, retry:pilot.retried, readyState:pilot.audio?.readyState,
        metadataCount: db.metadataRows.length,
        metadataMatch: match(metadata(api.Player.data?.item), db.metadataRows)?.spotifyId ?? null,
        metadataError: db.metadataError,
        spotifyId: trackId, records: db.records.length, remote: Boolean(db.url || db.sources.length),
        catalogSource: db.catalogSource?.name ?? null, catalogSize: db.catalog.size,
        catalogYandexId: db.catalog.get(trackId) ?? null, catalogError: db.catalogError,
        matched: Boolean(current), active: Boolean(engine.session || pilot.audio),
        pauseAvailable: Boolean(pilot.enabled), pauseMode: Boolean(pilot.record), replacementPlaying: Boolean(adapter.active && !adapter.active.paused && !adapter.active.muted),
        waitingForVolume: Boolean((pilot.audio && pilot.wanted || engine.session && adapter.saved === null) &&
          !pilot.remote() && api.Player.getVolume() === 0),
        localVolume:pilot.remote() ? null : api.Player.getVolume?.(),
        replacementTrimDb:adapter.trimDb,
        replacementVolume:adapter.active ? (adapter.active.muted ? 0 : adapter.active.volume) : null,
        conflicts: db.conflictCount, alternatives: db.alternativeCount, error: db.error || (pilot.enabled && !spotifyClock ? (trackId === pilot.id ? pilot.error : null) : engine.error)
      };
    },
    stop() {
      stopped = true;
      if (metadataTimer !== null) clearTimeout(metadataTimer);
      clearInterval(tick);
      clearInterval(prefetch);
      clock.stop();
      pilot.stop();
      manual.stop();
      restoreTitles();
      adapter.dropPrepared();
      clearInterval(nextTimer);
      try { volumeEvents?.removeListener('volume', volumeChanged); } catch (error) { report(error); }
      api.Player.removeEventListener?.('songchange', songChange);
      api.Player.removeEventListener?.('onplaypause',playbackChanged);
      trimMenu?.deregister?.();
      menu?.deregister?.();
      nativeMenu?.deregister?.();
      clockMenu?.deregister?.();
      diagnosticMenu?.deregister?.();
      globalThis.removeEventListener?.("pagehide",unload);
      db.stop();
      for (const record of personal.values()) URL.revokeObjectURL(record.audioUrl);
      engine.stop();
    }
  };
  change().catch(report);
})();
