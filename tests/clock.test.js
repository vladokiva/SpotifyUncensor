import test from 'node:test';
import assert from 'node:assert/strict';
import {ConnectClock} from '../src/clock.js';
import {BrowserAdapter} from '../src/player.js';
import {Replacement} from '../src/audio.js';

function setup(){
  const writes=[],device={isLocal:true,isActive:true};
  const player={level:0,getVolume(){return this.level;},setVolume(v){writes.push(v);this.level=v;},
    isPlaying:()=>true,getProgress:()=>0,seek:v=>writes.push(['seek',v])};
  const a=new BrowserAdapter({Player:player,Platform:{ConnectAPI:{state:{activeDevice:device}}}});
  a.saved=.81;
  const record={audioUrl:'next'};
  const pilot={queued:{uri:'spotify:track:b',record},fadeMs:()=>3000,
    cancelMix(){this.mix?.controller.abort();this.mix=null;}};
  const c=new ConnectClock(pilot,a);
  c.enabled=true;
  return {c,a,writes,device,player,pilot,record};
}

test('Connect restores owned silence locally on return and never pauses transport',()=>{
  const {c,a,writes,device,player}=setup();
  device.isLocal=false;
  c.leaveDevice();a.restore();c.returnDevice(true);
  assert.deepEqual(writes,[]);
  device.isLocal=true;c.returnDevice(true);
  assert.equal(a.saved,.81);
  assert.deepEqual(writes,[]);
  device.isLocal=false;c.leaveDevice();a.restore();
  device.isLocal=true;player.level=.39;c.returnDevice(false);
  assert.deepEqual(writes,[]);
  player.level=0;c.returnDevice(false);
  assert.deepEqual(writes,[]);
});

test('Connect promotes the same preview and aligns Spotify once without rewinding it',async()=>{
  const {c,a,writes,pilot,record}=setup();
  const engine=new Replacement(a);
  const audio={currentTime:2.8,paused:false,muted:false};
  pilot.mix={audio,url:'next',uri:pilot.queued.uri,controller:new AbortController(),session:{dispose(){}}};
  c.transition(engine,record,pilot.queued.uri);
  await engine.play(record);
  a.sync();
  assert.equal(a.active,audio);
  assert.equal(audio.currentTime,2.8);
  assert.deepEqual(writes,[['seek',2800]]);
  engine.stop();
});

test('Connect slider and mute scale both tracks without writing to Spotify',()=>{
  const {c,a,pilot,writes}=setup();
  a.active={muted:false};
  pilot.mix={length:3,audio:{currentTime:1.5}};
  const click=()=>c.input({type:'click',target:{closest:()=>true},preventDefault(){},stopImmediatePropagation(){}});
  click();assert.equal(a.active.volume,0);assert.equal(pilot.mix.audio.volume,0);
  click();assert.equal(a.active.volume,.405);assert.equal(pilot.mix.audio.volume,.405);
  assert.deepEqual(writes,[]);
});

test('Connect keeps the incoming audio alive across a late songchange but not after seeking back',()=>{
  const {c,a,pilot,player}=setup();
  a.active={ended:true,currentTime:117,duration:117};
  player.getDuration=()=>117000;
  player.getProgress=()=>116980;
  pilot.mix={audio:{paused:false}};
  assert.equal(c.waitingForChange(),true);
  player.getProgress=()=>5000;
  assert.equal(c.waitingForChange(),false);
  player.getProgress=()=>117000;
  pilot.mix.deadline=Date.now()-1;
  assert.equal(c.waitingForChange(),false);
});

test('ordinary tracks fade briefly and restore volume, respecting a user change and remote transfer',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {c,a,player,device,writes}=setup();
  a.saved=null;player.level=.81;
  c.beginSwitch({},null);
  for(let i=0;i<6;i++){t.mock.timers.tick(50);c.nativeStep();}
  assert.equal(player.level,.81);
  assert.deepEqual(writes,[.81*.72,.81*.88,.81]);
  c.beginSwitch({},null);player.level=.46;
  c.nativeStep(true);assert.equal(player.level,.46);
  c.beginSwitch({},null);device.isLocal=false;
  const n=writes.length;c.leaveDevice();assert.equal(writes.length,n);
  device.isLocal=true;player.level=0;
  c.beginSwitch({},null);assert.equal(writes.length,n);
});

test('manual Connect skip overlaps two replacements for 300 ms and releases the old session',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {c,a,record,writes}=setup();
  const old=a.active={volume:.81},abort=new AbortController();
  c.beginSwitch({session:{audio:old},abort},record);
  a.active={muted:false,seeking:true};c.gains();assert.equal(a.active.volume,0);a.active.seeking=false;
  t.mock.timers.tick(150);c.gains();
  assert.equal(old.volume,.405);assert.equal(a.active.volume,.405);
  t.mock.timers.tick(150);c.gains();
  assert.ok(abort.signal.aborted);assert.equal(a.active.volume,.81);
  assert.deepEqual(writes,[]);
});

test('display stays at user level through delayed fade acknowledgement and releases remote controls',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {c,a,player,device}=setup();
  a.saved=null;player.level=.81;
  c.beginSwitch({},null);
  for(let i=0;i<6;i++){
    t.mock.timers.tick(50);c.nativeStep();
    assert.equal(c.displayLevel(),.81);
  }
  player.level=.81*.88;
  assert.equal(c.displayLevel(),.81);
  device.isLocal=false;
  assert.equal(c.displayLevel(),null);
  device.isLocal=true;
  player.level=.42;
  assert.equal(c.displayLevel(),null);
});

test('speaker, mute and volume scale follow the replacement, then release native SVG',()=>{
  const {c,a}=setup();
  const node=()=>{const data=new Map();return {
    getAttribute:k=>data.get(k)??null,setAttribute:(k,v)=>data.set(k,v),removeAttribute:k=>data.delete(k)
  };};
  const button=node(),svg=node(),path=node(),range=node();
  svg.innerHTML='original';
  button.querySelector=()=>svg;svg.querySelectorAll=()=>[path];
  let width='';
  const style={getPropertyValue:()=>width,setProperty:(k,v)=>{width=v;}};
  const bar={querySelector:q=>q==='.progress-bar'?{style}:q.startsWith('input')?range:q.startsWith('[')?button:null};
  c.root={querySelector:()=>bar};
  for(let i=0;i<4;i++) c.icons.set(i,{innerHTML:`<path d='M0 ${i}'/><path d='M1 1'/>`,getAttribute:()=>String(i)});
  const icons=new Set();
  for(const level of [.81,.5,.12,0]){
    a.saved=level;c.paint();
    icons.add(svg.innerHTML);
    assert.equal(svg.innerHTML,c.icons.get(c.band(level)).innerHTML);
    assert.equal(width,level*100+'%');
    assert.equal(svg.getAttribute('aria-label'),String(c.band(level)));
  }
  assert.equal(icons.size,4);
  c.stop();assert.equal(svg.innerHTML,'original');
});

test('late native fade does not become the replacement level, leaving restores once',()=>{
  const {c,a,player,writes}=setup();
  a.saved=null;player.level=.81;
  c.beginSwitch({},null);c.endSwitch();
  player.level=.81*.72;
  a.prepareMute();
  assert.equal(a.saved,.81);
  c.beginSwitch({abort:new AbortController()},null);
  a.restore();
  assert.deepEqual(writes,[.81*.72,.81,0,.81]);
});

test('slow incoming stream starts at selected volume after the old one has faded',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {c,a,record}=setup();
  const old=a.active={volume:.81},abort=new AbortController();
  c.beginSwitch({session:{audio:old},abort},record);
  t.mock.timers.tick(440);
  a.active={muted:false};c.gains();
  assert.ok(abort.signal.aborted);
  assert.equal(a.active.volume,.81);
});

test('Windows trim applies once from startup through mix and leaves slider and native gain alone',()=>{
  const {a,c,pilot,writes}=setup();
  const audio={muted:true};
  a.trimDb=-6;
  a.starting=audio;
  a.preparing=true;
  a.syncStarting();
  const expected=.81*10**(-6/20);
  assert.equal(audio.volume,expected);
  a.active=audio;
  a.syncVolume();
  assert.equal(audio.volume,expected);
  pilot.mix={length:4,audio:{currentTime:2}};
  c.gains();
  assert.equal(audio.volume,expected/2);
  assert.equal(pilot.mix.audio.volume,expected/2);
  assert.equal(c.displayLevel(),.81);
  assert.equal(a.saved,.81);
  assert.deepEqual(writes,[]);
  a.saved=0;c.gains();
  assert.equal(audio.volume+pilot.mix.audio.volume,0);
  a.saved=.81;a.trimDb=0;c.gains();
  assert.equal(audio.volume+pilot.mix.audio.volume,.81);
});

test('ended or seeking previews cannot take over the new track',()=>{
  for(const flag of ['ended','seeking']){
    const {a,c,pilot,record}=setup();
    const controller=new AbortController();
    pilot.mix={audio:{[flag]:true,paused:false},uri:pilot.queued.uri,url:record.audioUrl,controller};
    c.transition(new Replacement(a),record,pilot.queued.uri);
    assert.equal(controller.signal.aborted,true);
    assert.equal(a.prepared,null);
  }
});

test('invalid overlap timing never writes NaN or drops the primary level',()=>{
  const {a,c,pilot}=setup();
  a.active={muted:false};
  pilot.mix={audio:{currentTime:0},length:0};
  c.gains();
  assert.equal(a.active.volume,.81);
  assert.equal(pilot.mix.audio.volume,0);
});

test('retry loses ownership on transfer and cannot open a remote track',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {a,device}=setup();
  let opens=0;
  a.open=async()=>{opens++;throw Error('network');};
  const engine=new Replacement(a);
  const play=engine.play({audioUrl:'test'});
  await Promise.resolve();
  device.isLocal=false;
  t.mock.timers.tick(1200);
  assert.equal(await play,false);
  assert.equal(opens,1);
  engine.stop();
});

test('skip cancels retry immediately without waiting for the delay',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {a}=setup();
  a.open=async()=>{throw Error('network');};
  const engine=new Replacement(a);
  const play=engine.play({audioUrl:'test'});
  await Promise.resolve();
  engine.stop();
  assert.equal(await play,false);
});
