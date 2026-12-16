import test from 'node:test';import assert from 'node:assert/strict';import {merge} from '../scripts/merge.mjs';
const r={spotifyId:'a',title:'Song',artists:['Artist'],audioUrl:'https://example.org/a'};
test('merge deduplicates and retains provenance',()=>{const x=merge([{name:'a',records:[r]},{name:'b',records:[r]}]);assert.equal(x.tracks.length,1);assert.deepEqual(x.tracks[0].sources,['a','b']);});
test('conflicting audio excluded',()=>{const x=merge([{name:'a',records:[r]},{name:'b',records:[{...r,audioUrl:'https://example.org/b'}]}]);assert.equal(x.tracks.length,0);assert.equal(x.conflicts.length,1);});
