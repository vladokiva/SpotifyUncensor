import test from 'node:test';import assert from 'node:assert/strict';import {match} from '../src/matching.js';import {validate} from '../src/database.js';import {Replacement} from '../src/audio.js';
const r={spotifyId:'a',title:'Example song',artists:['Artist'],audioUrl:'https://example.org/a.mp3'};
test('ID wins',()=>assert.equal(match({id:'a'},[r]),r));
test('fuzzy title',()=>assert.equal(match({id:'b',title:'Example s*ng',artists:['Artist']},[r]),r));
test('wrong artist',()=>assert.equal(match({id:'b',title:r.title,artists:['Other']},[r]),null));
test('ambiguous',()=>assert.equal(match({id:'b',title:r.title,artists:r.artists},[r,{...r,spotifyId:'c',audioUrl:'https://example.org/b'}]),null));
test('duplicate rejected',()=>assert.throws(()=>validate([r,r])));
test('valid index',()=>assert.deepEqual(validate([r]),[r]));
test('retry then restore',async()=>{let calls=0,restores=0;const player=new Replacement({open:async()=>{calls++;throw Error('offline')},restore:()=>restores++,mute:()=>assert.fail()});assert.equal(await player.play(r),false);assert.equal(calls,2);assert.ok(restores>=2);});
