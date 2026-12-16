import test from 'node:test';
import assert from 'node:assert/strict';
import {displayTitle} from '../src/titles.js';
import {readFileSync} from 'node:fs';
const rules=JSON.parse(readFileSync('data/remote.json')).sources.flatMap(s=>s.bindings??[]).filter(r=>r.display_title);

test('original titles use exact editions or unambiguous artist credits',()=>{
  for (const id of ['3kkA5knVG6LY5SsicXkNL1','2H2ekprtLWD4djsHw7Aa2Q'])
    assert.equal(displayTitle({id,title:'your love'},rules),'Narcotic');
  const track={title:'Your Love',artists:['9mice']};
  assert.equal(displayTitle(track,rules),'Narcotic');
  assert.equal(displayTitle({...track,id:'other'},rules),null);
  assert.equal(displayTitle({...track,artists:['other']},rules),null);
  assert.equal(displayTitle({title:'В этой оу е',artists:['Серёга Пират']},rules),'В этой траве');
});

import {installTitles} from '../src/titles.js';
test('virtualized track links restore on reuse and preserve Spotify edits on stop',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  let id='3kkA5knVG6LY5SsicXkNL1';
  const node={data:'your love'};
  const box={getAttribute:()=>'/track/'+id,closest:()=>null};
  const root={body:{},querySelectorAll:s=>s.includes('context-item-link')?[box]:[],
    createTreeWalker(){let first=true;return {nextNode(){if(first){first=false;return node;}}};}};
  const off=installTitles(root,rules,()=>null);
  assert.equal(node.data,'Narcotic');
  id='z'.repeat(22);t.mock.timers.tick(450);
  assert.equal(node.data,'your love');
  id='2H2ekprtLWD4djsHw7Aa2Q';t.mock.timers.tick(450);
  assert.equal(node.data,'Narcotic');
  node.data='another song';off();
  assert.equal(node.data,'another song');
});

import {titleLabel} from '../src/titles.js';
test('button labels preserve the surrounding text and reject partial words',()=>{
  const rule=rules.find(r=>r.display_title==='Narcotic');
  assert.equal(titleLabel('Play «Your Love» by 9mice',rule),'Play «Narcotic» by 9mice');
  assert.equal(titleLabel('Your Lover',rule),'Your Lover');
});

test('now-playing text and accessibility labels restore after a track change',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  let id='4FC3B2ogUmH7TJVo9gHNZC';
  const text='Сейчас играет: В этой оу е (СЕРЕГА ПИРАТ)';
  const node={data:text};
  const status={textContent:text,label:text,closest:()=>null,querySelectorAll:()=>[],
    hasAttribute:k=>k==='aria-label',getAttribute(){return this.label;},
    setAttribute(k,v){this.label=v;}};
  const root={body:{},querySelectorAll:s=>s==='[role="status"]'?[status]:[],
    createTreeWalker(){let first=true;return {nextNode(){if(first){first=false;return node;}}};}};
  const off=installTitles(root,rules,()=>id);
  assert.equal(status.label,'Сейчас играет: В этой траве (СЕРЕГА ПИРАТ)');
  assert.equal(node.data,status.label);
  id=null;t.mock.timers.tick(450);
  assert.equal(node.data,text);
  assert.equal(status.label,text);
  off();
});

test('single headings and recycled text nodes update before the next paint',()=>{
  let notify, settings, stopped=false;
  class Observer {
    constructor(fn){notify=fn;}
    observe(root,options){settings=options;}
    takeRecords(){}
    disconnect(){stopped=true;}
  }
  const node={data:'your love'};
  const box={};
  let route='/album/5J6ZJjNjEQgqjE2qzft6Ub';
  const root={body:{},defaultView:{MutationObserver:Observer},
    querySelectorAll:s=>s.includes('entityTitle')?[box]:[],
    createTreeWalker(){let first=true;return {nextNode(){if(first){first=false;return node;}}};}};
  const off=installTitles(root,rules,()=>null,()=>route);
  try {
    assert.equal(settings.characterData,true);
    assert.equal(node.data,'Narcotic');
    const rewrite=text=>{
      node.data=text;
      notify([{type:'characterData',target:node}]);
    };
    rewrite('your love');
    assert.equal(node.data,'Narcotic');
    route='/album/0LAPvszu3cMDMY4pfbsBFJ';
    rewrite('В этой оу е');
    assert.equal(node.data,'В этой траве');
    route='/album/'+'x'.repeat(22);
    rewrite('your love');
    assert.equal(node.data,'your love');
  } finally {off();}
  assert.ok(stopped);
});

test('Arizona title stays stable across repeated label refreshes',()=>{
  const rule={spotify_title:'Аризона',display_title:'Аризона-бошки'};
  const label=titleLabel('Слушать «Аризона»',rule);
  assert.equal(label,'Слушать «Аризона-бошки»');
  assert.equal(titleLabel(label,rule),label);
});

test('next up compact card uses queue ID and credits, restores on reuse',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const rule=rules.find(r=>r.spotify_title==='В этой оу е');
  let id=rule.spotify_id;
  const text={data:rule.spotify_title};
  const row={querySelector:()=>null,get textContent(){return text.data+' СЕРЕГА ПИРАТ';}};
  const list={querySelector:()=>row};
  const root={body:{},querySelectorAll:q=>q.startsWith('ul.')?[list]:[],
    createTreeWalker(){let first=true;return {nextNode(){if(first){first=false;return text;}}};}};
  const off=installTitles(root,rules,()=>null,()=>'',()=>[{contextTrack:{uri:'spotify:track:'+id}}]);
  assert.equal(text.data,rule.display_title);
  id='a'.repeat(22);t.mock.timers.tick(3500);
  assert.equal(text.data,rule.spotify_title);off();
});

import {match as matchEdition} from '../src/matching.js';
test('Arizona editions keep separate labels and never borrow TIMPLUSH audio',()=>{
  const config=JSON.parse(readFileSync('data/remote.json'));
  const ids=new Set(config.exactAudioIds);
  const editions=config.titles.filter(r=>ids.has(r.spotify_id));
  assert.equal(new Set(editions.map(r=>r.display_title)).size,4);
  const remix={spotifyId:'5GQViVq4ZvQ0ifnvttLJJt',title:'Аризона',artists:['Badcurt'],audioUrl:'https://example.org/remix'};
  for(const r of editions) {
    const track={id:r.spotify_id,title:r.spotify_title,artists:r.artists};
    assert.equal(displayTitle(track,editions),r.display_title);
    assert.equal(matchEdition(track,[remix],ids),track.id===remix.spotifyId ? remix : null);
  }
});

test('Next up section with an Encore header, explicit badge and no links',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const rule=rules.find(r=>r.spotify_title==='В этой оу е');
  const text={data:rule.spotify_title};
  let artist='СЕРЕГА ПИРАТ';
  const header={querySelector:()=>null,get textContent(){return text.data+'E'+artist;}};
  const root={body:{},querySelectorAll:q=>q.includes('legacy-list-row__header')?[header]:[],
    createTreeWalker(){let first=true;return {nextNode(){if(first){first=false;return text;}}};}};
  const stop=installTitles(root,rules,()=>null,()=>'',()=>[{uri:'spotify:track:'+rule.spotify_id}]);
  assert.equal(text.data,'В этой траве');
  artist='Другой исполнитель';t.mock.timers.tick(3500);
  assert.equal(text.data,rule.spotify_title);
  stop();
});
