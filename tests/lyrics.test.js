import test from 'node:test';
import assert from 'node:assert/strict';
import {attachLyricsClock} from '../src/lyrics.js';

test('lyrics follow external position in both polling modes without altering native state',async()=>{
  const native={_state:{positionAsOfTimestamp:0,isPaused:true},
    _contextPlayer:{getPositionState:async()=>({position:0n,timestamp:15})}};
  const platform={PlayerAPI:native};
  let pos=3000, lyrics=false;
  const detach=attachLyricsClock(platform,()=>pos,()=>lyrics);
  assert.equal(platform.PlayerAPI,native);
  lyrics=true;
  const view=platform.PlayerAPI;
  assert.equal(view._state.positionAsOfTimestamp,3000);
  assert.equal(native._state.positionAsOfTimestamp,0);
  pos=37500;
  assert.deepEqual(await view._contextPlayer.getPositionState({}),{position:37500n,timestamp:15});
  const pending=view._contextPlayer.getPositionState({});
  detach();
  assert.equal((await pending).position,0n);
  assert.equal(platform.PlayerAPI,native);
  assert.equal(view._state,native._state);
});
test('a new player and nonconfigurable properties survive cleanup',()=>{
  const platform={PlayerAPI:{}};
  const detach=attachLyricsClock(platform,()=>0,()=>true);
  const replacement={};
  platform.PlayerAPI=replacement;
  detach();
  assert.equal(platform.PlayerAPI,replacement);
  Object.freeze(platform);
  attachLyricsClock(platform,()=>1,()=>true)();
  assert.equal(platform.PlayerAPI,replacement);
});

import {manualLyricsScroll} from '../src/lyrics.js';
test('manual wheel suspends scripted scroll only inside lyrics and restores it',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  class Pane {
    get scrollTop(){return this.y;}
    set scrollTop(y){this.y=y;}
    scrollTo(x,y){this.y=y;}
  }
  const pane=new Pane(), events={};
  const off=manualLyricsScroll({defaultView:{Element:Pane},
    addEventListener(k,f){events[k]=f;},removeEventListener(k){delete events[k];}});
  pane.y=120;
  events.wheel({target:{closest:()=>pane}});
  pane.scrollTop=0;pane.scrollTo(0,0);
  assert.equal(pane.scrollTop,120);
  t.mock.timers.tick(5500);
  pane.scrollTo(0,40);
  assert.equal(pane.scrollTop,40);
  off();
  assert.deepEqual(events,{});
});

test('clicking a lyric row forwards once to its first word and holds scroll until seek settles',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  class Pane {
    get scrollTop(){return this.y;}
    set scrollTop(y){this.y=y;}
  }
  const events={}, pane=new Pane();
  const off=manualLyricsScroll({defaultView:{Element:Pane},
    addEventListener(k,f){events[k]=f;},removeEventListener(k){delete events[k];}});
  let hits=0;
  const closest=s=>s.endsWith('.line')?line:pane;
  const word={closest,click(){hits++;events.click({type:'click',target:word});}};
  const line={closest,querySelector:()=>word};
  pane.y=4000;
  events.pointerdown({type:'pointerdown',target:line});
  events.click({type:'click',target:line,stopImmediatePropagation(){}});
  assert.equal(hits,1);
  pane.scrollTop=0;
  assert.equal(pane.scrollTop,4000);
  t.mock.timers.tick(900);
  pane.scrollTop=4200;
  assert.equal(pane.scrollTop,4200);
  off();
});

test('a single click on transliteration activates the timed line once without a word span',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const events={};
  const off=manualLyricsScroll({addEventListener(k,f){events[k]=f;},removeEventListener(k){delete events[k];}});
  let seeks=0;
  const closest=s=>s.endsWith('.line')?line:null;
  const line={closest,contains:n=>!!n,querySelector:()=>null,click(){
    events.click({type:'click',target:line});seeks++;
  }};
  const caption={closest};
  let stopped=0;
  events.click({type:'click',target:caption,stopImmediatePropagation(){stopped++;}});
  assert.equal(seeks,1);
  assert.equal(stopped,1);
  off();
});

test('repeated lyric seeks reach the replacement even at identical native time',()=>{
  const native=[], external=[];
  const platform={PlayerAPI:{seekTo:ms=>native.push(ms)}};
  const off=attachLyricsClock(platform,()=>1000,()=>true,ms=>external.push(ms));
  const view=platform.PlayerAPI;
  view.seekTo(57900);view.seekTo(57900);
  off();view.seekTo(500);
  assert.deepEqual(native,[57900,57900,500]);
  assert.deepEqual(external,[57900,57900]);
});

test('recover a persistently empty viewport without overriding visible lyrics or manual scroll',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  class Pane {
    get scrollTop(){return this.y;}
    set scrollTop(y){this.y=y;}
  }
  const events={},active={getBoundingClientRect:()=>({top:-300,bottom:-260,height:40})};
  const lines=[active,{getBoundingClientRect:()=>({top:110,bottom:150,height:40})}];
  const pane=Object.assign(new Pane(),{y:900,clientHeight:400,querySelector:()=>active,
    querySelectorAll:()=>lines,getBoundingClientRect:()=>({top:100,bottom:500})});
  const off=manualLyricsScroll({defaultView:{Element:Pane},querySelector:()=>pane,
    addEventListener(k,f){events[k]=f;},removeEventListener(k){delete events[k];}});
  const tick=()=>{t.mock.timers.tick(1100);off.check();};
  tick();tick();assert.equal(pane.y,900);
  lines.pop();
  events.wheel({target:{closest:()=>pane}});
  tick();tick();tick();tick();tick();assert.equal(pane.y,900);
  tick();assert.equal(pane.y,320);
  off();
});

test('continuous wheel input extends the hold and releases a detached lyrics panel',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  class Pane {
    get scrollTop(){return this.y;}
    set scrollTop(value){this.y=value;}
  }
  const pane=new Pane(),events={};
  pane.isConnected=true;pane.scrollTop=55;
  const off=manualLyricsScroll({defaultView:{Element:Pane},
    addEventListener(k,f){events[k]=f;},removeEventListener(k){delete events[k];}});
  const e={target:{closest:()=>pane}};
  events.wheel(e);
  const setter=Object.getOwnPropertyDescriptor(pane,'scrollTop').set;
  t.mock.timers.tick(5100);
  events.wheel(e);
  assert.equal(Object.getOwnPropertyDescriptor(pane,'scrollTop').set,setter);
  t.mock.timers.tick(600);
  pane.scrollTop=120;
  assert.equal(pane.scrollTop,55);
  pane.isConnected=false;
  off.check();
  pane.scrollTop=120;
  assert.equal(pane.scrollTop,120);
  off();
});
