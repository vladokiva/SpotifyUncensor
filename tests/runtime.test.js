import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {Replacement} from '../src/audio.js';

// Isolate the simulated catalog from the user's enabled network sources.
async function catalogBundle() {
  const code = await readFile(new URL('../dist/SpotifyUncensor.js', import.meta.url), 'utf8');
  const catalog = {name: 'Kochan29k', format: 'kochan-matches', catalogOnly: true,
    url: 'https://example.test/pairs', approved: false};
  return code.replace(/^const remoteSources = .*;$/m, 'const remoteSources = ' + JSON.stringify([catalog]) + ';');
}

test('single-file build starts with an empty database and registers the cache menu', async () => {
  let menu, requests = 0;
  const context = {
    console, setInterval, clearInterval,
    fetch() {
      requests++;
      return Response.json([{spotify_id: 'a'.repeat(22), yandex_id: '42'}]);
    }, AbortSignal, URL,
    Spicetify: {
      Player: {addEventListener() {}, removeEventListener() {}},
      Menu: {Item: class {
        constructor(label) { menu = label; }
        register() {}
        deregister() { menu = null; }
      }}
    }
  };
  await runInNewContext(await catalogBundle(), context);
  const runtime = context.SpotifyUncensor;
  try {
    assert.equal(runtime.status().records, 0);
    assert.equal(runtime.status().remote, false);
    await runtime.db.pending;
    assert.equal(requests, 1);
    assert.equal(runtime.status().catalogSize, 1);
    assert.equal(runtime.status().records, 0);
    assert.match(menu, /Clear audio cache/);
  } finally { runtime.stop(); }
  assert.equal(menu, null);
});

test('a runtime error restores Spotify and gives the replacement one retry', async () => {
  const recovery=[];
  let opens = 0, muted = false, finish;
  const retried = new Promise(resolve => { finish = resolve; });
  const engine = new Replacement({
    open: async (url,signal,cache,fresh) => {
      recovery.push(fresh);
      opens++;
      return {start() {}, dispose() {}};
    },
    mute() { muted = true; if (opens === 2) finish(); },
    restore() { muted = false; }
  });
  assert.equal(await engine.play({audioUrl: 'https://example.test/audio'}), true);
  engine.fail(Error('first failure'));
  assert.equal(muted, false);
  await retried;
  engine.fail(Error('second failure'));
  assert.equal(muted, false);
  assert.equal(engine.session, null);
  assert.equal(engine.error, 'second failure');
  assert.deepEqual(recovery,[false,true]);
  assert.equal(opens, 2);
  engine.stop();
});

test('bundle streams a reviewed Kochan match without cache', () => checkStream('Kochan29k'));
test('bundle streams цена through reviewed FkCensorData without cache', () => checkStream('FkCensorData'));

async function checkStream(name) {
  const {sources} = JSON.parse(await readFile(new URL('../data/remote.json', import.meta.url), 'utf8'));
  const source = sources.find(s => s.name === name);
  const fk = name === 'FkCensorData';
  const ym = fk ? '135266727' : '42';
  const timers = new Map(), opened = [], cacheCalls = [];
  const id = fk ? '0mXuEBzTaqYmzIovJhx20u' : 'a'.repeat(22), url = 'https://audio.example.test/original.mp3';
  let volume = 0.63, retry;
  const item = {uri: 'spotify:track:' + id};
  const context = {
    console, URL, AbortController, AbortSignal,
    setInterval(fn, ms) { timers.set(ms, fn); return ms; },
    clearInterval(ms) { timers.delete(ms); },
    setTimeout(fn, ms) { if (ms === 1200) retry = fn; },
    clearTimeout() {},
    fetch: async endpoint => {
      if (fk && endpoint === source.url) return Response.json({sources: [{
        tracksStorages: [{trackIds: [ym], urlTemplate: 'https://catalog.example.test/%%'}]
      }]});
      if (fk && endpoint === source.catalogUrl) {
        return new Response('| [цена](https://music.yandex.ru/track/135266727) | [madk1d](https://music.yandex.ru/artist/1), [паранойя](https://music.yandex.ru/artist/2) |');
      }
      assert.ok(endpoint === 'https://example.test/pairs' || endpoint === source.url);
      return Response.json([{spotify_id: id, yandex_id: '42', spotify_title: 'Тест', artists: ['Автор']}]);
    },
    Audio: class {
      constructor() { opened.push(this); }
      async play() { this.paused = false; }
      pause() { this.paused = true; }
      removeAttribute(key) { delete this[key]; }
      load() {}
    },
    Spicetify: {
      Queue: {nextTracks: [item]},
      Menu: {Item: class { register() {} }},
      Player: {
        data: {item}, addEventListener() {}, getProgress: () => 3200,
        isPlaying: () => true, getVolume: () => volume, setVolume(v) { volume = v; }
      }
    }
  };
  runInNewContext(await catalogBundle(), context);
  const runtime = context.SpotifyUncensor;
  try {
    const trackCache = async (...args) => { cacheCalls.push(args); };
    runtime.cache.get = runtime.cache.persistent.get = runtime.cache.load = runtime.cache.persistent.put = trackCache;
    await runtime.db.pending;
    const tick = timers.get(50);
    tick();
    assert.equal(runtime.status().active, false);
    assert.equal(volume, 0.63);
    runtime.db.sources = [{
      ...source, format: fk ? 'yandex-v2-reviewed' : 'kochan-matches',
      approved: true, cacheAudio: false, permissions: [{
        spotifyId: id, yandexId: ym, audioUrl: url, stream: true, cacheAudio: false,
        credit: 'Автор', basis: 'license', evidence: 'mock'
      }]
    }];
    await runtime.db.refresh();
    assert.equal(runtime.db.records[0]?.source, name);
    await timers.get(3000)();
    assert.equal(opened.length, 0);
    tick();
    assert.equal(volume, 0, "mute before audio is ready");
    for (let i = 0; i < 2; i++) {
      await new Promise(resolve => setImmediate(resolve));
      const audio = opened[i];
      assert.equal(runtime.status().active, true);
      assert.equal(audio.paused, false);
      assert.equal(audio.src, url);
      assert.equal(audio.currentTime, 3.2);
      assert.equal(audio.muted, false);
      assert.equal(audio.volume, 0.63);
      assert.equal(volume, 0);
      audio.error = Error('stream failed');
      tick();
      assert.equal(volume, 0.63);
      assert.equal(audio.paused, true);
      assert.equal(runtime.status().active, false);
      if (!i) { retry(); retry = undefined; }
    }
    tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(retry, undefined);
    assert.equal(opened.length, 2);
    assert.deepEqual(cacheCalls, []);
    assert.equal(runtime.status().error, 'stream failed');
  } finally { runtime.stop(); }
}

test('single-file build embeds exactly the configured sources', async () => {
  const defaults = new URL('../data/remote.json', import.meta.url);
  const config = await readFile(new URL('remote.local.json',defaults),'utf8').catch(error=>{
    if(error.code!=='ENOENT') throw error;
    return readFile(defaults,'utf8');
  });
  const {sources} = JSON.parse(config);
  const code = await readFile(new URL('../dist/SpotifyUncensor.js', import.meta.url), 'utf8');
  const embedded = JSON.parse(code.match(/^const remoteSources = (.*);$/m)[1]);
  assert.deepEqual(embedded, sources.filter(s => s.approved === true ||
    s.catalogOnly === true));
});

test('late artist metadata keeps the mute across replacements but releases it on a miss', async () => {
  const events = {}, timers = new Map(), writes = [];
  let volume = 0.63;
  const player = {
    data: {}, isPlaying: () => true, getProgress: () => 0,
    getVolume: () => volume, setVolume(v) { volume = v; writes.push(v); },
    addEventListener(k, fn) { events[k] = fn; }
  };
  const context = {
    console, URL, AbortSignal, AbortController, fetch: async () => Response.json([{spotify_id: 'x'.repeat(22), yandex_id: '2'}]),
    setInterval(fn, ms) { timers.set(ms, fn); return ms; }, clearInterval() {},
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; }, clearTimeout(ms) { timers.delete(ms); },
    Audio: class { async play() {} pause() {} load() {} removeAttribute() {} },
    Spicetify: {Player: player, Menu: {Item: class { register() {} }}}
  };
  runInNewContext(await catalogBundle(), context);
  const rt = context.SpotifyUncensor;
  try {
    await rt.db.pending;
    rt.db.records = [{spotifyId: 'ym:1', title: 'Тест', artists: ['Автор', 'Гость'],
      audioUrl: 'https://example.test/a', cacheAudio: false}];
    for (const ch of ['a', 'b']) {
      player.data.item = {uri: 'spotify:track:' + ch.repeat(22), metadata: {title: 'Тест'}};
      events.songchange();
      player.data.item.metadata.artist_name = 'Автор';
      player.data.item.metadata[ch === 'a' ? 'artist_name:1' : 'artist_name_1'] = 'Гость';
      timers.get(50)();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(rt.status().active, true);
      assert.equal(timers.has(280), false);
    }
    assert.deepEqual(writes, [0]);
    player.data.item = {uri: 'spotify:track:' + 'c'.repeat(22)};
    events.songchange();
    assert.equal(rt.status().active, false);
    timers.get(280)();
    assert.deepEqual(writes, [0, 0.63]);
  } finally { rt.stop(); }
});

test('local volume changes sync immediately and unsubscribe on stop', async () => {
  let listener, volume = 0.63;
  const events = {
    addListener(name, fn) { assert.equal(name,'volume'); listener = fn; },
    removeListener(name, fn) { assert.equal(fn,listener); listener = null; }
  };
  const player = {
    data:{}, getVolume:()=>volume, setVolume(v){volume=v;},
    isPlaying:()=>true, getProgress:()=>0, addEventListener(k,fn){this[k]=fn;}
  };
  const context = {
    console, URL, AbortController, AbortSignal, setInterval, clearInterval, setTimeout, clearTimeout,
    fetch:async()=>Response.json([]),
    Audio:class {async play(){} pause(){} load(){} removeAttribute(){}},
    Spicetify:{Player:player, Platform:{PlaybackAPI:{getEvents:()=>events}},
      Menu:{Item:class {register(){}}}}
  };
  runInNewContext(await catalogBundle(),context);
  const rt=context.SpotifyUncensor;
  try {
    await rt.db.pending;
    rt.db.records=[{artists:[],title:'',spotifyId:'a'.repeat(22),audioUrl:'https://example.test/song',cacheAudio:false}];
    player.data.item={uri:'spotify:track:'+'a'.repeat(22)};
    player.songchange();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(volume,0);
    volume=0.63;
    listener({data:{isLocal:true}});
    await Promise.resolve();
    assert.equal(volume,0);
  } finally {rt.stop();}
  assert.equal(listener,null);
  assert.equal(volume,0.63);
});

test('known Spotify IDs resolve from refreshed metadata without mixing versions or artists',async()=>{
  const item={uri:'spotify:track:4DRv5Ob8G3woSjW42W1Hez'};
  let change;
  const context={console,setInterval,clearInterval,AbortController,AbortSignal,URL,
    document:{addEventListener(){},removeEventListener(){},querySelector(){return null;}},
    fetch:async()=>Response.json([]),
    Spicetify:{Platform:{PlayerAPI:{async play(){}}},Player:{data:{item},getProgress:()=>0,isPlaying:()=>false,
      addEventListener(k,f){if(k==='songchange')change=f;},removeEventListener(){}},
      Menu:{Item:class {register(){} deregister(){}}}}};
  await runInNewContext(await catalogBundle(),context);
  const rt=context.SpotifyUncensor;
  try {
    await rt.db.pending;
    const row=(id,title,...artists)=>({spotifyId:'ym:'+id,title,artists,audioUrl:'https://example.test/'+id});
    rt.db.records=[row(1,'Болен','Распад личности'),row(2,'Mary Jane','lil 17th')];
    await change();
    assert.equal(rt.status().pendingTrack,'болен');
    assert.equal(rt.status().matched,false);
    item.uri='spotify:track:0pkdBj2FexpnV3ZkBIFVOY';
    await change();
    assert.equal(rt.status().pendingTrack,'Mary Jane - Night Core');
    assert.equal(rt.status().matched,false);
    rt.db.records=[...rt.db.records,row(3,'болен','mapt0v','dope17'),row(4,'Mary Jane (Night Core)','lil 17th')];
    for(const [id,n] of [['4DRv5Ob8G3woSjW42W1Hez',3],['4HiXhD2daY4ca5nr977V4e',3],
        ['31FHnlT99L8ZXcy6B1KLRb',2],['0pkdBj2FexpnV3ZkBIFVOY',4]]){
      item.uri='spotify:track:'+id;
      await change();
      assert.equal(rt.status().recording,'ym:'+n);
      assert.equal(rt.status().pendingTrack,null);
    }
  } finally {rt.stop();}
});

test('desktop bundle never writes Connect volume during local, pending or remote playback',async()=>{
  const id='z'.repeat(22),uri='spotify:track:'+id;
  const state={activeDevice:{isLocal:false,isActive:true}},timers=new Map(),writes=[];
  let onVolume,level=0.81,plays=0;
  const events={addListener(k,fn){onVolume=fn;},removeListener(){}};
  const player={data:{item:{uri}},getVolume:()=>level,setVolume:v=>writes.push(v),
    isPlaying:()=>false,getProgress:()=>0,addEventListener(){},removeEventListener(){}};
  const origin={async play(){plays++;}};
  const context={console,URL,AbortController,AbortSignal,setTimeout,clearTimeout,
    setInterval(fn,ms){timers.set(ms,fn);return ms;},clearInterval(){},
    document:{addEventListener(){},removeEventListener(){},querySelector(){return null;}},
    Audio:class {currentTime=0;duration=120;async play(){this.paused=false;} pause(){this.paused=true;} load(){} removeAttribute(){}},
    fetch:async()=>Response.json([]),
    Spicetify:{Player:player,Platform:{PlayerAPI:origin,ConnectAPI:{state},PlaybackAPI:{getEvents:()=>events}},
      Menu:{Item:class {register(){} deregister(){}}}}};
  await runInNewContext(await catalogBundle(),context);
  const rt=context.SpotifyUncensor;
  try {
    await rt.db.pending;
    rt.db.records=[{spotifyId:id,title:'',artists:[],audioUrl:'https://example.test/x',cacheAudio:false}];
    const tick=timers.get(50);
    tick();assert.equal(rt.status().remoteDevice,true);
    state.activeDevice={isLocal:true,isActive:true};tick();
    await origin.play({uri},{},{});await new Promise(resolve=>setImmediate(resolve));
    assert.equal(rt.status().replacementVolume,0.81);
    level=0;onVolume({data:{isLocal:true,volume:0}});
    assert.equal(rt.status().waitingForVolume,true);
    level=0.42;onVolume({data:{isLocal:true,volume:level}});
    assert.equal(rt.status().replacementVolume,0.42);
    state.activeDevice=null;tick();
    assert.equal(rt.status().active,false);
    state.activeDevice={isLocal:false,isActive:true};
    for(let i=0;i<20;i++){onVolume({data:{isLocal:false,volume:0}});tick();}
    assert.equal(rt.status().localVolume,null);
    assert.equal(plays,1);
  } finally {rt.stop();}
  assert.deepEqual(writes,[]);
});

test('Connect mode keeps Spotify playing, follows a seek and restores gain on pause and native playback',async()=>{
  const id='q'.repeat(22),uri='spotify:track:'+id;
  const state={activeDevice:{isLocal:true,isActive:true}},timers=new Map(),menu=new Map(),storage=new Map();
  let message;
  let level=.81,playing=true,progress=1000;
  const player={data:{item:{uri}},getVolume:()=>level,setVolume:v=>{level=v;},
    isPlaying:()=>playing,getProgress:()=>progress,addEventListener(){},removeEventListener(){}};
  const context={console,URL,AbortController,AbortSignal,setTimeout,clearTimeout,
    setInterval(fn,ms){timers.set(ms,fn);return ms;},clearInterval(){},
    document:{addEventListener(){},removeEventListener(){},querySelector(){return null;}},
    Audio:class {currentTime=0;duration=120;async play(){this.paused=false;} pause(){this.paused=true;} load(){} removeAttribute(){}},
    fetch:async()=>Response.json([]),
    Spicetify:{showNotification:v=>message=v,Player:player,Platform:{PlayerAPI:{async play(){}},ConnectAPI:{state}},
      LocalStorage:storage,Menu:{Item:class {constructor(label,on,fn){menu.set(label,fn);} register(){} deregister(){}}}}};
  await runInNewContext(await catalogBundle(),context);
  const rt=context.SpotifyUncensor;
  try {
    await rt.db.pending;
    rt.db.records=[{spotifyId:id,title:'',artists:[],audioUrl:'https://example.test/x',cacheAudio:false}];
    menu.get('SpotifyUncensor — Connect и Discord (эксперимент)')();
    await new Promise(resolve=>setImmediate(resolve));
    const tick=timers.get(50);
    tick();assert.equal(level,0);assert.equal(rt.status().replacementVolume,.81);
    assert.equal(rt.status().pauseMode,false);
    assert.equal(storage.get('anticensor-plus:spotify-clock'),'true');
    progress=54000;tick();assert.equal(rt.status().position,54);
    playing=false;tick();assert.equal(level,0);
    assert.equal(rt.status().sliderVolume,.81);
    assert.equal(rt.status().replacementPlaying,false);
    playing=true;tick();assert.equal(level,0);
    // Return to the same URI via an empty Connect state, with a late device level.
    state.activeDevice=null;tick();
    assert.equal(rt.status().active,false);
    state.activeDevice={isLocal:false,isActive:true};level=.55;tick();
    assert.equal(level,.55);
    state.activeDevice={isLocal:true,isConnecting:true};tick();
    assert.equal(level,.55);
    level=0;progress=61000;
    state.activeDevice={isLocal:true,isActive:true};tick();
    await new Promise(resolve=>setImmediate(resolve));
    tick();assert.equal(rt.status().replacementPlaying,true);
    assert.equal(rt.status().replacementVolume,.81);
    assert.equal(rt.status().position,61);
    menu.get('SpotifyUncensor — Диагностика Connect')();
    assert.match(message,/подмена играет.*81%/);
    level=.55;tick();
    assert.equal(level,0);
    assert.equal(rt.status().replacementVolume,.55);
    assert.equal(rt.status().replacementPlaying,true);
    level=.81;tick();
    menu.get('SpotifyUncensor — Только Spotify')();
    assert.equal(level,.81);assert.equal(rt.status().active,false);
    assert.equal(rt.status().spotifyClock,false);
  } finally {rt.stop();}
});

test('personal MP3 wins by exact ID across remote refresh and stays outside the snapshot',async()=>{
  const id='v'.repeat(22);
  const fixture=[{spotifyId:id,mp3:'YWJj'}];
  const code=(await catalogBundle()).replace('const personalTracks = [];','const personalTracks = '+JSON.stringify(fixture)+';');
  const context={console,Blob,atob,URL,AbortController,AbortSignal,setInterval,clearInterval,setTimeout,clearTimeout,
    fetch:async()=>Response.json([]),Spicetify:{Player:{data:{item:{uri:'spotify:track:'+id}},
    getVolume:()=>.5,isPlaying:()=>false,getProgress:()=>0,addEventListener(){}},
    Menu:{Item:class {register(){}}}},Audio:class {pause(){} load(){} removeAttribute(){}}};
  await runInNewContext(code,context);
  const rt=context.SpotifyUncensor;
  try {
    await rt.db.pending;
    const row=rt.db.personal.get(id);
    assert.equal(await (await fetch(row.audioUrl)).text(),'abc');
    assert.equal(rt.status().source,'Local MP3');
    assert.equal(row.cacheAudio,false);
    assert.ok(!rt.db.records.includes(row));
    assert.equal(rt.db.personal.get('w'.repeat(22)),undefined);
  } finally {rt.stop();}
});

test('Windows profile trim persists locally including zero and leaves Mac unchanged', async()=>{
  const storage=new Map();
  const code=await catalogBundle();
  for(const [platform,expected] of [['Win32',-6],['Win32',0],['MacIntel',0]]){
    let options;
    const context={console,setInterval,clearInterval,AbortSignal,URL,navigator:{platform},
      fetch:async()=>Response.json([]),
      Spicetify:{
        Player:{addEventListener(){},removeEventListener(){}},
        LocalStorage:{get:k=>storage.get(k),set:(k,v)=>storage.set(k,v)},
        Menu:{
          Item:class{constructor(label,enabled,click){Object.assign(this,{label,enabled,click});}register(){}},
          SubMenu:class{constructor(label,items){options=items;}register(){}deregister(){options=null;}}
        }
      }};
    await runInNewContext(code,context);
    const rt=context.SpotifyUncensor;
    try{
      await rt.db.pending;
      assert.equal(rt.status().replacementTrimDb,expected);
      if(platform==='Win32'){
        options[0].click();
        assert.equal(rt.status().replacementTrimDb,0);
      }else assert.equal(options,undefined);
    }finally{rt.stop();}
    assert.ok(!options);
  }
});
