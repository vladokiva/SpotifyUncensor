import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserAdapter} from '../src/player.js';

function setup(volume, playing = true) {
  const writes = [];
  const player = {
    volume, playing,
    getVolume() { return this.volume; },
    setVolume(value) { writes.push(value); this.volume = value; },
    isPlaying() { return this.playing; },
    getProgress: () => 0
  };
  const adapter = new BrowserAdapter({Player: player});
  adapter.active = {muted: true, paused: !playing, currentTime: 0,
    pause() { this.paused = true; }, play() { this.paused = false; }};
  return {adapter, player, writes};
}

test('a zero before takeover is never saved or restored as the replacement volume', () => {
  const {adapter, player, writes} = setup(0);
  adapter.mute();
  adapter.sync();
  assert.equal(adapter.active.muted, true);
  assert.equal(adapter.saved, null);
  assert.deepEqual(writes, []);
  player.volume = 0.63;
  adapter.sync();
  assert.equal(adapter.active.volume, 0.63);
  assert.equal(adapter.active.muted, false);
  adapter.mute();
  adapter.restore();
  assert.deepEqual(writes, [0, 0.63]);
});

test('stop preserves a newer slider adjustment between sync ticks', () => {
  const {adapter, player, writes} = setup(0.63);
  adapter.mute();
  player.volume = 0.41;
  adapter.restore();
  assert.equal(player.volume, 0.41);
  assert.deepEqual(writes, [0]);
});

test('a paused replacement does not mute Spotify before playback', () => {
  const {adapter, player, writes} = setup(0.5, false);
  adapter.mute();
  adapter.sync();
  assert.deepEqual(writes, []);
  player.playing = true;
  adapter.sync();
  adapter.sync();
  assert.equal(adapter.active.volume, 0.5);
  assert.deepEqual(writes, [0]);
});

test('delayed mute acknowledgement neither repeats writes nor plays both streams', () => {
  const {adapter, player, writes} = setup(0.63);
  player.setVolume = v => writes.push(v);
  adapter.mute();
  adapter.sync();
  adapter.sync();
  assert.equal(adapter.active.muted, true);
  assert.deepEqual(writes, [0]);
  player.volume = 0;
  adapter.sync();
  assert.equal(adapter.active.muted, false);
  adapter.restore();
  assert.deepEqual(writes, [0, 0.63]);
});

test('stop cancels a pending asynchronous mute', () => {
  const {adapter, player, writes} = setup(0.63);
  player.setVolume = v => writes.push(v);
  adapter.mute();
  adapter.restore();
  assert.deepEqual(writes, [0, 0.63]);
});

test('slow preparation releases the early mute after 2800 ms', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {adapter, player, writes} = setup(0.63);
  adapter.active = null;
  adapter.prepareMute();
  assert.equal(player.volume, 0);
  t.mock.timers.tick(2799);
  assert.equal(player.volume, 0);
  t.mock.timers.tick(1);
  assert.equal(player.volume, 0.63);
  assert.deepEqual(writes, [0, 0.63]);
});

test('consecutive replacements keep Spotify muted and cancel stale deadlines', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {adapter, player, writes} = setup(0.63);
  adapter.active = null;
  adapter.prepareMute();
  t.mock.timers.tick(500);
  adapter.prepareMute();
  t.mock.timers.tick(500);
  assert.equal(player.volume, 0);
  adapter.active = {muted:true};
  adapter.mute();
  t.mock.timers.tick(1000);
  assert.equal(adapter.active.volume, 0.63);
  assert.equal(adapter.active.muted, false);
  assert.deepEqual(writes, [0]);
  adapter.restore();
  assert.deepEqual(writes, [0, 0.63]);
});

test('pause during a pending load returns volume without waiting for the deadline', () => {
  const {adapter, player, writes} = setup(0.63);
  adapter.active = null;
  adapter.prepareMute();
  player.playing = false;
  adapter.sync();
  assert.deepEqual(writes, [0, 0.63]);
});

test('resume and device volume reset during preparation respect the deadline', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {adapter, player, writes} = setup(0.63, false);
  adapter.active = null;
  adapter.prepareMute();
  player.playing = true;
  adapter.sync();
  adapter.sync();
  t.mock.timers.tick(1500);
  player.volume = 0.5;
  adapter.sync();
  t.mock.timers.tick(1300);
  adapter.sync();
  assert.deepEqual(writes, [0, 0, 0.5]);
});

test('next audio is prepared silently and transferred once without another download', async t => {
  const previous = globalThis.Audio;
  t.after(() => { globalThis.Audio = previous; });
  let loads = 0, plays = 0, created = 0;
  globalThis.Audio = class {
    constructor() { created++; }
    play() { plays++; }
    pause() {}
    removeAttribute() {}
    load() {}
  };
  const {adapter, writes} = setup(0.63);
  adapter.active = null;
  adapter.cache = {async load() { loads++; return new Blob(['test']); }};
  const record = {audioUrl:'https://example.test/test'};
  await adapter.preload({...record, cacheAudio:false});
  assert.equal(loads, 0);
  await Promise.all([adapter.preload(record), adapter.preload(record)]);
  assert.equal(plays, 0);
  assert.deepEqual(writes, []);
  const controller = new AbortController();
  const session = await adapter.open(record.audioUrl, controller.signal);
  adapter.dropPrepared();
  await session.start();
  assert.equal(plays, 1);
  assert.equal(created, 1);
  assert.equal(loads, 1);
  assert.ok(adapter.active.muted);
  controller.abort();
  assert.equal(adapter.active, null);
});

test('discarding an in-flight preload never starts a session', async () => {
  const {adapter} = setup(0.63);
  adapter.active = null;
  let complete;
  adapter.cache = {load: () => new Promise(resolve => { complete = resolve; })};
  const task = adapter.preload({audioUrl:'https://example.test/stale'});
  adapter.dropPrepared();
  complete(new Blob(['stale']));
  assert.equal(await task, null);
  assert.equal(adapter.active, null);
});

test('a dropped re-mute is retried at a bounded rate and respects a later slider change', t => {
  t.mock.timers.enable({apis:['Date'], now:10000});
  const {adapter, player, writes} = setup(0.63);
  adapter.mute();
  player.setVolume = v => writes.push(v);
  player.volume = 0.63;
  adapter.syncVolume();
  assert.equal(adapter.active.muted,true);
  t.mock.timers.tick(299);
  adapter.syncVolume();
  assert.deepEqual(writes,[0,0]);
  t.mock.timers.tick(1);
  adapter.syncVolume();
  assert.deepEqual(writes,[0,0,0]);
  player.volume=0;
  adapter.syncVolume();
  assert.equal(adapter.active.muted,false);
  player.volume=0.4;
  adapter.syncVolume();
  player.volume=0;
  adapter.syncVolume();
  adapter.restore();
  assert.equal(writes.at(-1),0.4);
});

test('manual preparation starts a direct stream if disk is busy without waiting for a full download', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const previous = globalThis.Audio;
  t.after(() => { globalThis.Audio = previous; });
  let audio;
  globalThis.Audio = class {
    constructor() { audio=this; }
    canPlayType(){return '';}
    play(){} pause(){} load(){} removeAttribute(){}
  };
  const {adapter,writes}=setup(0.63);
  adapter.active=null;
  adapter.cache={get:()=>null,load:assert.fail,persistent:{get:()=>new Promise(()=>{})}};
  const audioUrl='https://example.test/cold';
  const pending=adapter.preload({audioUrl},{manual:true});
  t.mock.timers.tick(80);
  await pending;
  assert.equal(audio.src,audioUrl);
  assert.equal(audio.muted,true);
  assert.deepEqual(writes,[]);
  const session=await adapter.open(audioUrl,new AbortController().signal);
  await session.start();
  assert.equal(adapter.active,audio);
  session.dispose();
});

test('default adapter restores on pause and never writes to a new Connect target',()=>{
  const writes=[], device={isLocal:true,isActive:true};
  const player={playing:true,level:0.81,isPlaying(){return this.playing;},getProgress:()=>1000,
    getVolume(){return this.level;},setVolume(v){writes.push(v);this.level=v;}};
  const adapter=new BrowserAdapter({Player:player,Platform:{ConnectAPI:{state:{activeDevice:device}}}});
  const audio=adapter.active={muted:true,currentTime:1,paused:false,pause(){this.paused=true;},play(){this.paused=false;}};
  adapter.sync();
  assert.equal(audio.volume,0.81);assert.equal(audio.muted,false);
  player.playing=false;adapter.sync();
  assert.equal(audio.muted,true);assert.equal(player.level,0.81);
  player.playing=true;adapter.sync();
  assert.equal(audio.muted,false);
  device.isLocal=false;adapter.restore();
  adapter.prepareMute();adapter.sync();
  assert.deepEqual(writes,[0,0.81,0]);
  assert.equal(audio.muted,true);
});

test('confirmed disk miss skips lookup, but a pending download still wins',async()=>{
  const {adapter}=setup(.81);
  const pending=new Map();
  adapter.cache={get:()=>null,pending,persistent:{mayHave:()=>false,get:assert.fail}};
  assert.equal(await adapter.quickLookup('track'),null);
  const blob=new Blob(['music']);
  pending.set('track',Promise.resolve(blob));
  assert.equal(await adapter.quickLookup('track'),blob);
});

test('personal blob is warmed silently without reading or writing the caches',async t=>{
  const previous=globalThis.Audio;
  t.after(()=>{globalThis.Audio=previous;});
  let created=0;
  globalThis.Audio=class {
    constructor(){created++;}
    play(){} pause(){} removeAttribute(){} load(){}
  };
  const {adapter}=setup(.81);
  adapter.cache={get:assert.fail,load:assert.fail};
  const record={audioUrl:'blob:personal',cacheAudio:false};
  await adapter.preload(record,{manual:true});
  assert.equal(adapter.prepared.ready,true);
  const ctrl=new AbortController();
  const session=await adapter.open(record.audioUrl,ctrl.signal,false);
  assert.equal(created,1);
  assert.equal(session.audio.muted,true);
  ctrl.abort();
});

test('pending play is audible only after local silence and loses gain on restore or abort',async t=>{
  const previous=globalThis.Audio;
  t.after(()=>{globalThis.Audio=previous;});
  let finish;
  globalThis.Audio=class {
    play(){return new Promise(resolve=>{finish=resolve;});}
    pause(){this.paused=true;} load(){} removeAttribute(){}
  };
  const {adapter,player}=setup(.81);
  adapter.active=null;
  player.setVolume=()=>{};
  adapter.prepareMute();
  const controller=new AbortController();
  const session=adapter.createSession('blob:early',controller.signal,null);
  const pending=session.start();
  assert.equal(session.audio.muted,true);
  player.volume=0;adapter.syncVolume();
  assert.equal(session.audio.muted,false);
  assert.equal(session.audio.volume,.81);
  adapter.canWriteVolume=()=>false;adapter.syncVolume();
  assert.equal(session.audio.muted,true);
  adapter.canWriteVolume=()=>true;adapter.syncVolume();
  assert.equal(session.audio.muted,false);
  adapter.restore();assert.equal(session.audio.muted,true);
  controller.abort();finish();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(adapter.starting,null);
  assert.equal(session.audio.paused,true);
});

test('Connect keeps the original silent from a paused start through repeated Space toggles',async()=>{
  const {adapter,player,writes}=setup(.81,false);
  adapter.holdOnPause=()=>true;
  adapter.mute();
  for(let i=0;i<6;i++){
    player.playing=!player.playing;
    adapter.sync();
    await Promise.resolve();
    assert.equal(player.volume,0);
    assert.equal(adapter.active.paused,!player.playing);
    assert.equal(adapter.active.muted,!player.playing);
  }
  assert.deepEqual(writes,[0]);
  adapter.restore();
  assert.deepEqual(writes,[0,.81]);
});

test('Connect leaves a user mute intact and restores the selected pause level on exit',()=>{
  const {adapter,player,writes}=setup(0,false);
  adapter.holdOnPause=()=>true;
  adapter.mute();
  assert.deepEqual(writes,[]);
  player.volume=.48;
  adapter.syncVolume();
  assert.equal(adapter.saved,.48);
  adapter.restore();
  assert.deepEqual(writes,[0,.48]);
});

test('a frozen replacement is detected despite repeated drift corrections',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {adapter:a,player}=setup(.7);
  let elapsed=0,failures=0;
  player.getProgress=()=>elapsed;
  a.onFailure=()=>{failures++;a.restore();};
  a.sync();
  for(let i=0;i<35;i++){
    t.mock.timers.tick(100);elapsed+=100;a.sync();
  }
  assert.equal(failures,1);
  assert.equal(player.volume,.7);
  assert.equal(a.active.muted,true);
});

test('pause and deliberate seeking restart the stall deadline',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {adapter:a,player}=setup(.7);
  a.onFailure=assert.fail;
  a.sync();player.playing=false;a.sync();
  t.mock.timers.tick(8000);player.playing=true;a.sync();
  t.mock.timers.tick(3400);player.getProgress=()=>30000;a.sync();
  t.mock.timers.tick(500);a.active.currentTime=30.5;a.sync();
  assert.equal(a.active.muted,false);
});
