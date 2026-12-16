import test from 'node:test';
import assert from 'node:assert/strict';
import {PausedPilot} from '../src/paused.js';
import {BrowserAdapter} from '../src/player.js';
const flush = () => new Promise(resolve=>setImmediate(resolve));

function setup(t) {
  const old = globalThis.Audio;
  t.after(()=>{ globalThis.Audio = old; });
  globalThis.Audio = class {
    currentTime = 0;
    duration = 117;
    paused = true;
    async play(){ this.paused=false; }
    pause(){ this.paused=true; }
    removeAttribute(){}
    load(){}
  };
  const id='x'.repeat(22), uri='spotify:track:'+id;
  const events={}, calls=[];
  const root={
    addEventListener(k,f){events[k]=f;},
    removeEventListener(k){delete events[k];},
    querySelector(){return null;}
  };
  const p = {
    data:{item:{uri}}, volume:0.63, position:0, playing:false,
    getProgress(){return this.position;}, getVolume(){return this.volume;},
    setVolume(){assert.fail('native level must not change');},
    isPlaying(){return this.playing;}, pause(){this.playing=false;},
    seek(ms){this.position=ms;}, play(){this.playing=true;},
    next(){calls.push('next');}
  };
  const original = async (context,origin,opts)=>{calls.push(opts);};
  const origin={play:original}, device={isLocal:true};
  const api={Player:p,Platform:{PlayerAPI:origin,ConnectAPI:{state:{activeDevice:device}}}};
  const adapter=new BrowserAdapter(api,{});
  const pilot=new PausedPilot(api,adapter,target=>target===uri,root);
  pilot.enter({audioUrl:'https://example.test/track',cacheAudio:false});
  t.after(()=>pilot.stop());
  return {pilot,api,p,uri,origin,original,calls,events,device};
}

test('direct play starts paused, control button and Space toggle independent audio, seek and volume follow Spotify',async t=>{
  const {pilot,api,p,uri,origin,calls,events,original}=setup(t);
  assert.equal(pilot.audio,null);
  api.Player={...p};
  p.data=null;
  await origin.play({uri},{},{seekTo:0});
  await flush();
  assert.equal(calls[0].paused,true);
  assert.equal(api.Player.isPlaying(),false);
  assert.equal(pilot.audio.muted,false);
  const e={preventDefault(){},stopImmediatePropagation(){}};
  events.click({...e,type:'click',target:{closest:()=>true}});
  assert.equal(pilot.audio.paused,true);
  events.keydown({...e,type:'keydown',code:'Space'});
  await flush();
  assert.equal(pilot.audio.paused,false);
  api.Player.position=37000;
  api.Player.volume=0.34;
  pilot.sync();
  assert.equal(pilot.audio.currentTime,37);
  assert.equal(pilot.audio.volume,0.34);
  api.Player.volume=0;
  pilot.sync();
  assert.ok(pilot.audio.muted);
  const audio=pilot.audio;
  pilot.stop();
  assert.equal(audio.paused,true);
  assert.equal(origin.play,original);
  assert.deepEqual(events,{});
});

test('pause confirmed before external sound, remote handoff stops local audio',async t=>{
  const {pilot,p,device}=setup(t);
  p.playing=true;
  pilot.sync();
  assert.equal(p.playing,false);
  assert.equal(pilot.audio,null);
  pilot.sync();
  await flush();
  const audio=pilot.audio;
  assert.equal(audio.muted,false);
  device.isLocal=false;
  pilot.sync();
  assert.equal(audio.paused,true);
  assert.equal(pilot.record,null);
});

test('other tracks and intentional pauses pass through, errors restore original at the last position',async t=>{
  const {pilot,uri,p,origin,calls}=setup(t);
  await origin.play({uri:'spotify:track:other'},{},{});
  await origin.play({uri},{},{paused:true});
  assert.deepEqual(calls,[{},{paused:true}]);
  assert.equal(pilot.audio,null);
  pilot.toggle();
  await flush();
  pilot.audio.currentTime=11;
  pilot.audio.error=Error('decode');
  pilot.sync();
  await flush();
  assert.equal(pilot.audio.currentTime,11);
  assert.equal(p.playing,false);
  pilot.audio.error=Error('second decode failure');
  pilot.sync();
  assert.equal(p.playing,true);
  assert.equal(p.position,11000);
  assert.equal(pilot.record,null);
});

test('queue transition advances once, disposes old audio and waits for a real pause', async t=>{
  t.mock.timers.enable({apis:['Date'], now:10000});
  const {pilot,p,origin,calls}=setup(t);
  pilot.toggle();
  await flush();
  const old=pilot.audio;
  old.ended=true;
  old.paused=true;
  pilot.sync();
  pilot.sync();
  assert.deepEqual(calls,['next']);
  pilot.leave();
  p.data.item.uri='spotify:track:'+'b'.repeat(22);
  p.playing=true;
  let attempts=0;
  origin.pause=async()=>{if (++attempts===2) p.playing=false;};
  pilot.enter({audioUrl:'https://example.test/second',cacheAudio:false});
  pilot.sync();
  assert.equal(attempts,1);
  assert.equal(pilot.audio,null);
  t.mock.timers.tick(240);
  pilot.sync();
  pilot.sync();
  await flush();
  assert.equal(attempts,2);
  assert.equal(p.playing,false);
  assert.equal(old.paused,true);
  assert.notEqual(pilot.audio,old);
  assert.equal(pilot.audio.muted,false);
});

test('failed Spotify pause keeps the original running without starting a second stream', t=>{
  t.mock.timers.enable({apis:['Date'], now:10000});
  const {pilot,p,origin}=setup(t);
  let attempts=0;
  origin.pause=()=>{attempts++;};
  p.playing=true;
  for(let i=0;i<40;i++){pilot.sync(); t.mock.timers.tick(100);}
  assert.equal(attempts,6);
  assert.equal(pilot.record,null);
  assert.equal(pilot.audio,null);
  assert.equal(p.playing,true);
  assert.equal(pilot.error,'Spotify pause timeout');
});

test('a play intent never restarts the outgoing audio during a manual switch',async t=>{
  const {pilot,p,origin,uri}=setup(t);
  pilot.leave();
  p.data.item.uri='spotify:track:'+'b'.repeat(22);
  pilot.enter({audioUrl:'https://example.test/b',cacheAudio:false});
  await origin.play({uri},{},{});
  assert.equal(pilot.audio,null);
  pilot.leave();
  p.data.item.uri=uri;
  pilot.enter({audioUrl:'https://example.test/a',cacheAudio:false});
  await flush();
  assert.equal(pilot.audio.muted,false);
  assert.equal(p.playing,false);
});

test('Space on focused controls toggles once and ignores editors',async t=>{
  const {pilot,events}=setup(t);
  const e={type:'keydown',code:'Space',preventDefault(){},stopImmediatePropagation(){},
    target:{closest:s=>s.includes('button')}};
  events.keydown(e);
  events.keydown({...e,repeat:true});
  events.keyup({...e,type:'keyup'});
  events.keydown({...e,target:{closest:()=>true}});
  await flush();
  assert.equal(pilot.audio.paused,false);
  events.keydown(e);
  assert.equal(pilot.audio.paused,true);
});

test('stalled seek recovers once and respects user pause',async t=>{
  t.mock.timers.enable({apis:['Date'],now:10000});
  const {pilot,p}=setup(t);
  pilot.toggle();await flush();
  const old=pilot.audio;
  p.position=49000;pilot.sync();
  t.mock.timers.tick(3600);pilot.sync();await flush();
  assert.notEqual(pilot.audio,old);
  assert.equal(pilot.audio.currentTime,49);
  pilot.toggle();t.mock.timers.tick(5000);pilot.sync();
  assert.equal(p.playing,false);
  assert.equal(pilot.audio.paused,true);
});

test('crossfade uses the prepared queue entry and keeps incoming position on advance',async t=>{
  const {pilot,p,api,calls}=setup(t);
  api.Platform.SettingsAPI={playback:{audioCrossfade:{value:true},audioCrossfadeMs:{value:3000}}};
  const uri='spotify:track:'+'n'.repeat(22);
  const record={audioUrl:'https://example.test/next'};
  api.Queue={nextTracks:[{uri}]};
  pilot.queued={uri,record};
  pilot.adapter.cache.load=async()=>null;
  pilot.toggle();await flush();
  await pilot.adapter.preload(record);
  pilot.audio.currentTime=114;pilot.sync();await flush();
  const incoming=pilot.mix.audio;
  incoming.currentTime=1.5;pilot.audio.currentTime=115.5;pilot.sync();
  assert.equal(incoming.volume,0.315);
  assert.equal(pilot.audio.volume,0.315);
  pilot.toggle();pilot.sync();
  assert.ok(incoming.paused && pilot.audio.paused);
  pilot.toggle();await flush();pilot.sync();
  assert.equal(pilot.mix.audio,incoming);
  assert.ok(!incoming.paused && !pilot.audio.paused);
  pilot.audio.ended=true;pilot.sync();pilot.sync();
  assert.deepEqual(calls,['next']);
  p.data.item.uri=uri;
  pilot.leave(record);pilot.enter(record);await flush();
  assert.equal(pilot.audio,incoming);
  assert.equal(incoming.currentTime,1.5);
  assert.equal(incoming.paused,false);
  assert.equal(incoming.volume,0.63);
});

test('explicit replay after failure reopens a released session even without songchange',async t=>{
  const {pilot,p,uri,origin}=setup(t);
  const record=pilot.record;
  pilot.toggle();await flush();
  pilot.fail(Error('audio unavailable'));
  assert.equal(pilot.record,null);
  pilot.onReplay=()=>pilot.enter(record);
  p.playing=false;
  await origin.play({uri},{},{});
  await flush();
  assert.equal(pilot.audio.paused,false);
  assert.equal(pilot.error,null);
});

test('early songchange consumes a pending play once, late resolution cannot rewind it',async t=>{
  const {pilot,p,uri}=setup(t);
  const record=pilot.record;
  pilot.stop();
  let ack;
  const api={Player:p,Platform:{PlayerAPI:{play:()=>new Promise(resolve=>{ack=resolve;})}}};
  const next=new PausedPilot(api,pilot.adapter,()=>true,pilot.root);
  t.after(()=>next.stop());
  const pending=api.Platform.PlayerAPI.play({uri},{},{});
  next.enter(record);
  await flush();
  assert.equal(next.audio.paused,false);
  next.audio.currentTime=2;
  ack();await pending;
  assert.equal(next.audio.currentTime,2);
});

test('ended advances to a paused queue target without a crossfade',async t=>{
  const {pilot,p,api}=setup(t);
  const uri='spotify:track:'+'x'.repeat(21)+'y';
  api.Queue={nextTracks:[{contextTrack:{uri}}]};
  pilot.toggle();await flush();
  pilot.audio.ended=true;pilot.sync();pilot.leave();
  p.data.item.uri=uri;
  pilot.enter({audioUrl:'https://example.test/b',cacheAudio:false});
  await flush();
  assert.equal(pilot.audio.paused,false);
  assert.equal(p.playing,false);
});

test('native Space without DOM keydown pauses and resumes once per confirmed command',async t=>{
  t.mock.timers.enable({apis:['Date'],now:10000});
  const {pilot,p,origin}=setup(t);
  pilot.toggle();await flush();
  pilot.audio.currentTime=14;
  t.mock.timers.tick(800);
  origin.pause=()=>{};
  p.playing=true;
  pilot.sync();pilot.sync();
  assert.equal(pilot.wanted,false);
  p.playing=false;
  pilot.sync();
  assert.equal(pilot.audio.paused,true);
  t.mock.timers.tick(1000);
  p.playing=true;pilot.sync();
  p.playing=false;pilot.sync();await flush();
  assert.equal(pilot.audio.paused,false);
  assert.equal(pilot.audio.currentTime,14);
});

test('late native resume after DOM Space cannot undo the pause',async t=>{
  const {pilot,p,events}=setup(t);
  pilot.toggle();await flush();
  events.keydown({type:'keydown',code:'Space',preventDefault(){},stopImmediatePropagation(){}});
  p.playing=true;pilot.sync();pilot.sync();
  assert.equal(pilot.wanted,false);
  assert.equal(pilot.audio.paused,true);
});

test('Mac Space uses the existing play button only while focus is free',t=>{
  const {pilot}=setup(t);
  const doc=pilot.root;
  doc.body={};
  doc.defaultView={navigator:{platform:'MacIntel'}};
  doc.hasFocus=()=>true;
  const button={focus(options){assert.ok(options.preventScroll);doc.activeElement=this;},
    blur(){doc.activeElement=doc.body;}};
  const input={};
  doc.activeElement=input;
  pilot.routeSpace(button);
  assert.equal(doc.activeElement,input);
  doc.activeElement=doc.body;
  doc.querySelectorAll=()=>[{getClientRects:()=>[{}],getBoundingClientRect:()=>({width:100})}];
  pilot.routeSpace(button);
  assert.equal(doc.activeElement,doc.body);
  doc.querySelectorAll=()=>[{getClientRects:()=>[]}];
  pilot.routeSpace(button);
  assert.equal(doc.activeElement,button);
  pilot.leave();
  assert.equal(doc.activeElement,doc.body);
});

test('Mac Space leaves keyboard navigation and pointer gestures alone, then routes a clicked link',t=>{
  const {pilot,events}=setup(t);
  const doc=pilot.root;
  doc.body={};
  doc.defaultView={navigator:{platform:'MacIntel'}};
  doc.hasFocus=()=>true;
  doc.querySelectorAll=()=>[];
  const link={matches:s=>s.includes('a[href]')};
  const button={focus(){doc.activeElement=this;},blur(){doc.activeElement=doc.body;}};
  doc.activeElement=link;
  events.keydown({type:'keydown',key:'Tab'});
  pilot.routeSpace(button);
  assert.equal(doc.activeElement,link);
  events.pointerdown({type:'pointerdown'});
  pilot.routeSpace(button);
  assert.equal(doc.activeElement,link);
  events.pointerup({type:'pointerup'});
  pilot.routeSpace(button);
  assert.equal(doc.activeElement,button);
  pilot.stop();
  assert.deepEqual(events,{});
});

test('same track deep link restarts a new playback session, same session Space still pauses',async t=>{
  t.mock.timers.enable({apis:['Date'],now:10000});
  const {pilot,p,origin}=setup(t);
  origin._state={playbackId:'first'};
  pilot.toggle();await flush();
  pilot.audio.currentTime=50;
  t.mock.timers.tick(1000);
  origin._state.playbackId='second';
  p.playing=true;
  pilot.sync();pilot.sync();await flush();
  assert.equal(pilot.audio.currentTime,0);
  assert.equal(pilot.audio.paused,false);
  assert.equal(p.playing,false);
  t.mock.timers.tick(1000);
  p.playing=true;pilot.sync();pilot.sync();
  assert.equal(pilot.audio.paused,true);
});

test('pause during startup survives a late native play and a keyboard-generated click',async t=>{
  const {pilot,p,events}=setup(t);
  pilot.toggle();
  const e={preventDefault(){},stopImmediatePropagation(){},target:{closest:s=>s.includes('control-button')}};
  events.keydown({...e,type:'keydown',code:'Space'});
  events.keyup({...e,type:'keyup',code:'Space'});
  events.click({...e,type:'click',detail:0});
  p.playing=true;pilot.sync();pilot.sync();await flush();
  assert.equal(pilot.wanted,false);
  assert.equal(pilot.audio.paused,true);
  events.click({...e,type:'click',detail:1});await flush();
  assert.equal(pilot.audio.paused,false);
});

test('discard a suspended preview when the queue changes before resume',async t=>{
  const {pilot,api}=setup(t);
  api.Platform.SettingsAPI={playback:{audioCrossfade:{value:true},audioCrossfadeMs:{value:3000}}};
  const uri='spotify:track:'+'n'.repeat(22),record={audioUrl:'https://example.test/next'};
  api.Queue={nextTracks:[{uri}]};
  pilot.queued={uri,record};
  pilot.adapter.cache.load=async()=>null;
  pilot.toggle();await flush();await pilot.adapter.preload(record);
  pilot.audio.currentTime=115;pilot.sync();await flush();
  const mix=pilot.mix;
  pilot.toggle();
  api.Queue.nextTracks=[];
  pilot.toggle();await flush();
  assert.equal(mix.controller.signal.aborted,true);
  assert.equal(mix.audio.paused,true);
  assert.equal(pilot.mix,null);
  assert.equal(pilot.audio.paused,false);
});

test('slider arrows step from replacement time and a late seek ack does not rewind playback',async t=>{
  const {pilot,p,events}=setup(t);
  pilot.toggle();await flush();
  pilot.audio.currentTime=41;
  let requested;
  p.seek=ms=>{requested=ms;};
  const e={type:'keydown',key:'ArrowRight',target:{step:'5000',matches:()=>true},preventDefault(){},stopImmediatePropagation(){}};
  events.keydown(e);
  assert.equal(requested,46000);
  assert.equal(pilot.audio.currentTime,46);
  pilot.audio.currentTime=46.3;p.position=requested;pilot.sync();
  assert.equal(pilot.audio.currentTime,46.3);
  pilot.toggle();
  events.keydown({...e,key:'ArrowLeft'});
  assert.equal(pilot.audio.currentTime,41.3);
  assert.equal(pilot.audio.paused,true);
  events.keydown({...e,key:'Home',metaKey:true});
  assert.equal(requested,41300);
  events.keydown({...e,key:'Home'});
  assert.equal(pilot.audio.currentTime,0);
});

test('Connect transfer and missing device stop playback and never intercept remote play',async t=>{
  const {pilot,origin,api,uri,calls}=setup(t);
  const state=api.Platform.ConnectAPI.state;
  for (const device of [null,{}, {isLocal:false}, {isLocal:true,isActive:false},
      {isLocal:true,isConnecting:true}]) {
    state.activeDevice={isLocal:true,isActive:true};
    if (!pilot.record) pilot.enter({audioUrl:'https://example.test/track',cacheAudio:false});
    pilot.toggle();await flush();
    const audio=pilot.audio;
    assert.equal(audio.paused,false);
    state.activeDevice=device;
    pilot.sync();
    assert.equal(audio.paused,true);
    assert.equal(pilot.record,null);
    await origin.play({uri},{},{});
    assert.deepEqual(calls.at(-1),{});
    assert.equal(pilot.intent,null);
  }
});

test('local volume events only adjust gain and respect zero and pause without seeking',async t=>{
  const {pilot,p,api}=setup(t);
  api.Platform.ConnectAPI.state.devices=[{isLocal:false,volume:0}];
  pilot.toggle();await flush();
  const audio=pilot.audio;
  audio.currentTime=41;
  p.position=12000;
  p.volume=0;pilot.syncVolume();
  assert.equal(audio.muted,true);
  assert.equal(audio.currentTime,41);
  assert.equal(pilot.wanted,true);
  p.volume=0.81;pilot.syncVolume();
  assert.equal(audio.volume,0.81);
  assert.equal(audio.muted,false);
  assert.equal(audio.currentTime,41);
  pilot.toggle();
  p.volume=0.5;pilot.syncVolume();
  assert.equal(audio.paused,true);
  assert.equal(audio.muted,true);
  assert.equal(audio.volume,0.5);
});

test('crossfade keeps both gains proportional and mutes both streams immediately',async t=>{
  const {pilot,p,api,device}=setup(t);
  api.Platform.SettingsAPI={playback:{audioCrossfade:{value:true},audioCrossfadeMs:{value:3000}}};
  const uri='spotify:track:'+'n'.repeat(22),record={audioUrl:'https://example.test/next'};
  api.Queue={nextTracks:[{uri}]};
  pilot.queued={uri,record};
  pilot.adapter.cache.load=async()=>null;
  pilot.toggle();await flush();await pilot.adapter.preload(record);
  const outgoing=pilot.audio;
  outgoing.currentTime=114;pilot.sync();await flush();
  const incoming=pilot.mix.audio;
  incoming.currentTime=1.5;outgoing.currentTime=115.5;
  p.volume=0.8;pilot.syncVolume();
  assert.deepEqual([outgoing.volume,incoming.volume],[0.4,0.4]);
  p.volume=0;pilot.syncVolume();
  assert.ok(outgoing.muted && incoming.muted);
  device.isLocal=false;pilot.sync();
  assert.ok(outgoing.paused && incoming.paused);
});
