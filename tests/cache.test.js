import test from 'node:test';import assert from 'node:assert/strict';import {AudioCache} from '../src/cache.js';
test('cache deduplicates downloads and clears',async()=>{let calls=0;const c=new AudioCache({maxBytes:10,fetcher:async()=>{calls++;return new Response('abc')}});await Promise.all([c.load('a'),c.load('a')]);assert.equal(calls,1);assert.equal(c.bytes,3);await c.load('a');assert.equal(calls,1);c.clear();assert.equal(c.bytes,0);assert.equal(c.get('a'),undefined);});
test('evicts least recently used',async()=>{const c=new AudioCache({maxBytes:5,fetcher:async()=>new Response('abc')});await c.load('a');await c.load('b');assert.equal(c.get('a'),undefined);assert.equal(c.bytes,3);});
test('partial HTTP responses cannot poison the audio cache',async()=>{
  const c=new AudioCache({fetcher:async()=>new Response('abc',{status:206})});
  await assert.rejects(c.load('a'),/206/);
  assert.equal(c.bytes,0);
});
test('recovery bypasses both cached copies and replaces one entry without counting twice',async()=>{
  let disk=new Blob(['bad']),requests=0;
  const c=new AudioCache({persistent:{get:async()=>disk,put:async(_,blob)=>{disk=blob;}},fetcher:async(_,opts)=>{
    assert.equal(opts.cache,'no-store');
    requests++;
    return new Response('fixed');
  }});
  c.entries.set('track',disk);c.bytes=disk.size;
  await Promise.all([c.load('track',{fresh:true}),c.load('track',{fresh:true})]);
  assert.equal(requests,1);
  assert.equal(await disk.text(),'fixed');
  assert.equal(await c.get('track').text(),'fixed');
  assert.equal(c.bytes,5);
});

test('disk hits share a read, promote into RAM and obey eviction without any network',async()=>{
  let reads=0;
  const c=new AudioCache({maxBytes:5,persistent:{get:async()=>{reads++;return new Blob(['abc']);}},fetcher:assert.fail});
  await Promise.all([c.readDisk('a'),c.load('a')]);
  assert.equal(reads,1);
  assert.equal(c.get('a').size,3);
  await c.load('b');
  assert.equal(c.get('a'),undefined);
  assert.equal(c.bytes,3);
});
test('clearing during disk warmup cannot refill the memory cache',async()=>{
  let finish;
  const c=new AudioCache({persistent:{get:()=>new Promise(resolve=>finish=resolve),clear(){}}});
  const task=c.readDisk('a');
  await c.clear();
  finish(new Blob(['abc']));
  await task;
  assert.equal(c.bytes,0);
});

test('HTML and JSON error pages with status 200 never enter either cache',async()=>{
  for(const type of ['text/html; charset=UTF-8','application/json']){
    let writes=0;
    const cache=new AudioCache({persistent:{get(){},put(){writes++;}},
      fetcher:async()=>new Response('error',{headers:{'content-type':type}})});
    await assert.rejects(cache.load('track'),/Invalid audio/);
    assert.equal(writes,0);
    assert.equal(cache.bytes,0);
    assert.equal(cache.pending.size,0);
  }
});
test('storage errors still allow network and RAM playback',async()=>{
  const broken=()=>{throw Error('storage unavailable');};
  const cache=new AudioCache({persistent:{get:broken,put:broken},fetcher:async()=>new Response('sound')});
  const blob=await cache.load('track');
  assert.equal(cache.get('track'),blob);
});
