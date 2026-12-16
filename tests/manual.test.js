import test from 'node:test';
import assert from 'node:assert/strict';
import {manualWarmup,rowTrack} from '../src/manual.js';

function setup(cacheAudio = true) {
  const row = {
    isConnected:true, innerText:'1\nчёрный шёлк\nE\n3umph, dope17\n1:57',
    querySelector:()=>null, querySelectorAll:()=>['3umph','dope17'].map(textContent=>({textContent})),
    closest:()=>row, contains:el=>el===row
  };
  const handlers = {}, loads = [];
  const root = {addEventListener(k,fn){handlers[k]=fn;}, removeEventListener(k){delete handlers[k];}};
  const manual = manualWarmup(root, track=>({...track,cacheAudio}), {preload:r=>loads.push(r)});
  return {row, handlers, loads, manual};
}
test('manual rows without links respect dwell, credit list, cancellation and cleanup', t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {row,handlers,loads,manual}=setup();
  assert.deepEqual(rowTrack(row),{title:'чёрный шёлк',id:undefined,artists:['3umph','dope17']});
  handlers.pointerover({target:row});
  t.mock.timers.tick(150);
  handlers.pointerout({target:row});
  t.mock.timers.tick(50);
  assert.equal(loads.length,0);
  handlers.focusin({target:row});
  t.mock.timers.tick(160);
  assert.equal(loads.length,1);
  manual.stop();
  assert.deepEqual(handlers,{});
});
test('manual click cancels dwell timer and skips disallowed cache', t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for (const allowed of [true,false]) {
    const {row,handlers,loads,manual}=setup(allowed);
    handlers.pointerover({target:row});
    handlers.pointerdown({type:'pointerdown',target:row});
    assert.equal(loads.length,Number(allowed));
    t.mock.timers.tick(300);
    assert.equal(loads.length,Number(allowed));
    manual.stop();
  }
});
