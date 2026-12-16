import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../src/database.js';
import {match} from '../src/matching.js';
import {decodeSpotifyMap, fetchSource, mergeSources} from '../src/sources.js';
import {decodeYandex} from '../src/yandex.js';

const row = {spotifyId: 'ym:12', title: 'Тёмная ночь', artists: ['Первый', 'Второй'],
  audioUrl: 'https://example.test/12'};
const mirror = {...row, audioUrl: 'https://mirror.test/12'};

test('separates Spotify ID and Yandex metadata and checks the full artist set', () => {
  const id = 'a'.repeat(22), otherId = 'b'.repeat(22);
  const spotify = decodeSpotifyMap({tracks: {[id + ', ' + otherId]: row.audioUrl, 12: row.audioUrl}});
  assert.equal(spotify.length, 2);
  assert.equal(match({id: otherId}, spotify), spotify[1]);
  assert.equal(match({id: row.spotifyId}, [row]), null);
  const candidate = {id, title: 'ТЕМНАЯ н*чь', artists: ['Второй', 'Первый']};
  assert.equal(match(candidate, [row]), row);
  assert.equal(match({...candidate, artists: ['Первый', 'Другой']}, [row]), null);
  assert.equal(match(candidate, [row, {...mirror, spotifyId: 'ym:13'}]), null);
});

test('parses Markdown and HTML metadata, track IDs, version and protocol-less templates', () => {
  const index = {sources: [{tracksStorages: [{
    trackIds: [{id: 12, v: 5}, 99],
    tracks: {13: {}},
    urlTemplate: 'raw.githubusercontent.com/example/catalog/main/%%'
  }]}]};
  const docs = [
    '| | [Тёмная ночь](https://music.yandex.ru/track/12) | [Первый](https://music.yandex.ru/artist/1), [Второй](https://music.yandex.ru/artist/2) |',
    '<tr><td><a href="https://music.yandex.ru/track/13">A &amp; B</a></td><td><a href="https://music.yandex.ru/artist/1">Первый</a></td></tr>'
  ].join('\n');
  const records = decodeYandex(index, docs);
  assert.equal(records.length, 2);
  assert.equal(records.find(record => record.spotifyId === 'ym:12').audioUrl,
    'https://raw.githubusercontent.com/example/catalog/main/12?v=5');
  assert.equal(records.find(record => record.spotifyId === 'ym:13').title, 'A & B');
});

test('priority suppresses unverified alternatives and preserves real top-priority conflicts', () => {
  const extra = {...mirror, spotifyId: 'ym:14'};
  const primary = {name: 'main', priority: 10, records: [row, row]};
  const fallback = {name: 'backup', records: [mirror, extra]};
  const merged = mergeSources([fallback, primary]);
  assert.equal(merged.tracks.length, 2);
  assert.deepEqual(merged.tracks.find(track => track.spotifyId === row.spotifyId).sources, ['main']);
  assert.equal(merged.alternatives[0].rows[0].source, 'backup');
  const conflict = mergeSources([fallback, {...primary, records: [row, mirror]}]);
  assert.equal(conflict.tracks.length, 1);
  assert.equal(conflict.conflicts.length, 1);
});

test('loads only approved sources and restores the last successful snapshot offline', async () => {
  const values = new Map();
  const storage = {get: key => values.get(key), set: (key, value) => values.set(key, value)};
  const sources = [{name: 'approved', approved: true, url: 'https://example.test/index'},
    {name: 'disabled', url: 'https://disabled.test/index'}];
  let fails = false;
  const fetcher = async url => {
    assert.equal(url, sources[0].url);
    if (fails) throw Error('offline');
    return Response.json([row]);
  };
  const db = new Database({storage, fetcher, sources});
  await db.refresh();
  assert.equal(db.records[0].cacheAudio, false);
  fails = true;
  await assert.rejects(db.refresh(), /offline/);
  assert.equal(db.records.length, 1);
  const restarted = new Database({storage, fetcher, sources});
  restarted.start();
  try {
    assert.equal(restarted.records.length, 1);
    await assert.rejects(restarted.refresh(), /offline/);
  } finally { restarted.stop(); }
  const revoked = new Database({storage, fetcher, sources: []});
  revoked.start();
  try { assert.equal(revoked.records.length, 0); }
  finally { revoked.stop(); }
});

test('pairs verified artist aliases and featured credits while keeping numbered editions distinct', () => {
  assert.equal(match({title: 'Song (feat. Скриптонит)', artists: ['A', 'Skryptonite']},
    [{...row, title: 'Song', artists: ['A', 'Скриптонит']}])?.spotifyId, row.spotifyId);
  assert.equal(match({title: 'Long song name III', artists: ['A']},
    [{...row, title: 'Long song name II', artists: ['A']}]), null);
});

test('Kochan29k uses approved audio URLs only for the exact reviewed Spotify and Yandex pair', async () => {
  const spotifyId = 'a'.repeat(22), otherId = 'b'.repeat(22);
  const mapping = {spotify_id: spotifyId, yandex_id: '12', spotify_title: 'Трек', artists: ['Исполнитель']};
  const permission = {
    spotifyId, yandexId: '12', audioUrl: 'https://authorized.test/12.mp3',
    basis: 'license', evidence: 'https://authorized.test/license', credit: 'Исполнитель',
    stream: true, cacheAudio: false
  };
  const source = {
    name: 'Kochan29k', format: 'kochan-matches', url: 'https://example.test/matches',
    approved: true, cacheAudio: true, permissions: [permission]
  };
  let mappings = [
    {...mapping, url: 'https://upstream.test/12.mp3'},
    {...mapping, spotify_id: otherId}
  ];
  let requests = 0;
  const fetcher = async url => {
    assert.equal(url, source.url);
    requests++;
    return Response.json(mappings);
  };
  const db = new Database({sources: [source], fetcher});
  await db.refresh();
  assert.equal(db.records.length, 1);
  const track = match({id: spotifyId}, db.records);
  assert.equal(track.audioUrl, permission.audioUrl);
  assert.equal(track.cacheAudio, false);
  assert.equal(track.rights.evidence, permission.evidence);
  assert.equal(match({id: otherId, title: mapping.spotify_title, artists: mapping.artists}, db.records), null);

  mappings.push({...mapping, yandex_id: '13'});
  await db.refresh();
  assert.equal(db.records.length, 0);

  const empty = new Database({sources: [{...source, permissions: []}], fetcher});
  await empty.refresh();
  assert.equal(empty.records.length, 0);
  assert.equal(requests, 2);

  const invalid = new Database({
    sources: [{...source, permissions: [{...permission, stream: false}]}], fetcher
  });
  await assert.rejects(invalid.refresh(), /Invalid or duplicate playback permission/);
  assert.equal(invalid.records.length, 0);
});

test('reviewed Yandex source requires the catalog ID and never takes its audio URL', async () => {
  const spotifyId = 'd'.repeat(22);
  const config = {
    name: 'FkCensorData', format: 'yandex-v2-reviewed', url: 'https://catalog.test/index',
    localMatches: [{spotify_id: spotifyId, yandex_id: '13', spotify_title: 'Песня', artists: ['Исполнитель']}],
    permissions: [{
      spotifyId, yandexId: '13', audioUrl: 'https://permitted.test/13.ogg',
      basis: 'license', evidence: 'license-13', credit: 'Исполнитель', stream: true
    }]
  };
  let trackIds = [13];
  const fetcher = async url => {
    assert.equal(url, config.url);
    return Response.json({sources: [{
      tracks: {13: {title: 'Песня', artists: [{name: 'Исполнитель'}]}},
      tracksStorages: [{trackIds, urlTemplate: 'https://catalog.test/audio/%%'}]
    }]});
  };
  const [record] = await fetchSource(config, fetcher);
  assert.equal(record.audioUrl, config.permissions[0].audioUrl);
  assert.equal(record.cacheAudio, false);
  trackIds = [14];
  assert.deepEqual(await fetchSource(config, fetcher), []);
  assert.deepEqual(await fetchSource({...config, permissions: []}, assert.fail), []);
});

test('local pairs still require playback permission and agree with any upstream pair', async () => {
  const spotifyId = 'c'.repeat(22);
  const localMatch = {spotify_id: spotifyId, yandex_id: '13', spotify_title: 'Трек', artists: ['Исполнитель']};
  const config = {
    name: 'Kochan29k', format: 'kochan-matches', url: 'https://example.test/matches',
    approved: true, cacheAudio: false, localMatches: [localMatch], permissions: []
  };
  let upstream = [];
  const fetcher = async () => Response.json(upstream);
  const disabled = new Database({sources: [config], fetcher});
  await disabled.refresh();
  assert.equal(disabled.records.length, 0);

  const enabled = new Database({sources: [{...config, permissions: [{
    spotifyId, yandexId: '13', audioUrl: 'https://authorized.test/13.ogg',
    basis: 'rightsholder-permission', evidence: 'permission-13', credit: 'Исполнитель', stream: true
  }]}], fetcher});
  await enabled.refresh();
  assert.equal(match({id: spotifyId}, enabled.records)?.cacheAudio, false);

  upstream = [{...localMatch, yandex_id: '14'}];
  await enabled.refresh();
  assert.equal(match({id: spotifyId}, enabled.records), null);
});

test('FkCensorData: цена requires the exact Spotify pair and consistent metadata without caching', async () => {
  const {readFile} = await import('node:fs/promises');
  const {sources} = JSON.parse(await readFile(new URL('../data/remote.json', import.meta.url), 'utf8'));
  const source = sources.find(s => s.name === 'FkCensorData');
  const spotifyId = '0mXuEBzTaqYmzIovJhx20u', yandexId = '135266727';
  assert.ok(['yandex-v2-reviewed', 'yandex-v2'].includes(source.format));
  assert.equal(typeof source.cacheAudio, "boolean");
  const permission = {
    spotifyId, yandexId, audioUrl: 'https://example.test/test.ogg', stream: true,
    cacheAudio: false, basis: 'license', evidence: 'mock', credit: 'test'
  };
  const config = {...source, format:'yandex-v2-reviewed', indexMetadata:false, approved: true, permissions: [permission]};
  const storage = {trackIds: [{id: yandexId}], urlTemplate: 'https://example.test/catalog/%%'};
  const index = {sources: [{tracksStorages: [storage]}]};
  const fetcher = async url => {
    if (url === source.url) return Response.json(index);
    assert.equal(url, source.catalogUrl);
    return new Response('| [ЦЕНА](https://music.yandex.ru/track/135266727) | [паранойя](https://music.yandex.ru/artist/1), [madk1d](https://music.yandex.ru/artist/2) |');
  };
  const db = new Database({sources: [config], fetcher});
  await db.refresh();
  const record = match({id: spotifyId}, db.records);
  assert.equal(record.audioUrl, permission.audioUrl);
  assert.equal(record.cacheAudio, false);
  assert.equal(match({id: 'x'.repeat(22), title: 'цена', artists: record.artists}, db.records), null);
  for (const [title, names] of [['цена', ['madk1d']], ['цена (live)', ['madk1d', 'паранойя']]]) {
    index.sources[1] = {tracksStorages: [storage], tracks: {
      [yandexId]: {title, artists: names.map(name => ({name}))}
    }};
    await db.refresh();
    assert.equal(db.records.length, 0);
  }
});

test('reviewed mode: чёрный шёлк has a catalog pair only, болен rejects a namesake', async () => {
  const {readFile} = await import('node:fs/promises');
  const {sources} = JSON.parse(await readFile(new URL('../data/remote.json', import.meta.url), 'utf8'));
  const source = sources.find(s => s.name === 'FkCensorData');
  const id = '2yjrm0IPgEdGNHJLSNNDWh';
  assert.equal(source.localMatches.find(p => p.spotify_id === id)?.yandex_id, '141807397');
  const db = new Database({sources: [{...source, format:'yandex-v2-reviewed', indexMetadata:false, approved:true, permissions:[]}]});
  await db.refresh();
  assert.equal(match({id}, db.records), null);
  assert.equal(match({id:'4DRv5Ob8G3woSjW42W1Hez', title:'болен', artists:['dope17','mapt0v']},
    [{spotifyId:'ym:118942790', title:'Болен', artists:['Распад личности'], audioUrl:'https://example.test/b'}]), null);
});

test('metadata search works without audio and survives a failed refresh', async () => {
  const source = {format:'yandex-v2-reviewed', name:'catalog', approved:true,
    indexMetadata:true, permissions:[], url:'https://example.test/index'};
  let online = true;
  const db = new Database({sources:[source], fetcher: async () => {
    if (!online) throw Error('offline');
    return Response.json({sources:[{tracksStorages:[{trackIds:[1,1,2,3],urlTemplate:'https://example.test/%%'}],
      tracks:{1:{title:'чёрный шёлк',artists:[{name:'3umph'},{name:'dope17'}]},
              2:{title:'duplicate',artists:[{name:'a'}]},3:{title:'duplicate',artists:[{name:'a'}]}}}]});
  }});
  await db.refresh();
  assert.equal(db.metadataRows.length, 3);
  assert.equal(db.records.length, 0);
  assert.ok(db.metadataRows.every(row => !('audioUrl' in row)));
  assert.equal(match({title:'черный шелк',artists:['dope17','3umph']},db.metadataRows)?.spotifyId,'ym:1');
  assert.equal(match({title:'duplicate',artists:['a']},db.metadataRows),null);
  online = false;
  await db.refresh();
  assert.equal(db.metadataError,'offline');
  assert.equal(db.metadataRows.length,3);
  assert.equal(db.error,null);
});

test('direct yandex-v2 matches чёрный шёлк by both artists without local pairs', async () => {
  const source = {name:'FkCensorData', format:'yandex-v2', approved:true,
    url:'https://example.test/index', cacheAudio:false};
  const db = new Database({sources:[source], fetcher:async () => Response.json({sources:[{
    tracksStorages:[{trackIds:[141807397], urlTemplate:'https://example.test/audio/%%'}],
    tracks:{141807397:{title:'чёрный шёлк', artists:[{name:'3umph'},{name:'dope17'}]}}
  }]})});
  await db.refresh();
  const track = {id:'2yjrm0IPgEdGNHJLSNNDWh',title:'черный шелк',artists:['3umph','dope17']};
  assert.equal(match(track,db.records)?.audioUrl,'https://example.test/audio/141807397');
  assert.equal(match({...track,artists:['3umph']},db.records), null);
});

test('edition bindings stay scoped to the source, ID, title and artists',async()=>{
  const id='a'.repeat(22);
  const source={format:'yandex-v2',url:'https://example.test/index',
    bindings:[{spotify_id:id,yandex_id:'12',catalog_title:'your love',spotify_title:'your love',artists:['9mice']}]};
  const read=(title,name)=>fetchSource(source,async()=>Response.json({sources:[{
    tracksStorages:[{trackIds:[12],urlTemplate:'https://example.test/audio/%%'}],
    tracks:{12:{title,artists:[{name}]}}
  }]}));
  assert.equal(match({id},await read('Your Love','9mice')).catalogId,'ym:12');
  assert.equal(match({id},await read('Narcotic','9mice')),null);
  assert.equal(match({id},await read('Your Love','other')),null);
});

test('producer credits do not hide an exact title or combine numbered editions',()=>{
  const record={...row,title:'ALASKA PUFFER (prod. by A, B)'};
  assert.equal(match({...row,title:'ALASKA PUFFER'},[record]),record);
  assert.equal(match({...row,title:'ALASKA PUFFER 2'},[record]),null);
});

test('psiblades resolves by Spotify ID without waiting for artist credits',async()=>{
  const {readFileSync}=await import('node:fs');
  const source=JSON.parse(readFileSync('data/remote.json')).sources.find(s=>s.name==='FkCensorData');
  const db=new Database({sources:[{...source,approved:true,catalogUrl:null}],fetcher:async()=>Response.json({sources:[{
    tracksStorages:[{trackIds:[92075105],urlTemplate:'https://example.test/audio/%%'}],
    tracks:{92075105:{title:'psiblades',artists:[{name:'shadowraze'},{name:'babyswishh1'}]}}
  }]})});
  await db.refresh();
  const record=match({id:'3auzaPW4fXa8oI4KbTalAU'},db.records);
  assert.equal(record.catalogId,'ym:92075105');
  assert.equal(record.exactOnly,true);
  assert.equal(match({id:'92075105'},db.records),null);
});

test('reference catalogs isolate audio URLs, synthetic IDs and failed refreshes',async()=>{
  const formats=['liberty-map','ym-storage','ym-aggregate'];
  const sources=formats.map((format,i)=>({name:format,format,catalogOnly:true,approved:false,
    url:'https://example.org/'+i,...(i===2?{extraUrl:'https://example.org/3'}:{})}));
  const storage={sources:[{tracksStorages:[{trackIds:[42,{id:'42'}],urlTemplate:'https://example.org/%%'}]}]};
  const data=[{tracks:{42:'https://example.org/audio'}},storage,
    {schemaVersion:1,tracks:[{kind:'local_synthetic',id:'30'},{kind:'yandex_candidate',id:'42'}]},
    {sources:[{tracks:{55:{title:'Song',artists:[{name:'Artist'}]}},tracksStorages:[{trackIds:[{id:'55'}]}]}]}];
  const db=new Database({sources,fetcher:async url=>Response.json(data[Number(url.at(-1))])});
  await db.refresh();
  assert.deepEqual(db.references.map(r=>[...r.ids]),[['ym:42'],['ym:42'],['ym:42','ym:55']]);
  assert.deepEqual(db.references[2].rows,[{spotifyId:'ym:55',title:'Song',artists:['Artist']}]);
  assert.deepEqual(db.records,[]);
  data[0]={tracks:{'bad-id':'invalid'}};
  data[1]={sources:[{tracksStorages:[{trackIds:[56]}]}]};
  await db.refresh();
  assert.match(db.references[0].error,/Invalid Yandex/);
  assert.deepEqual([...db.references[0].ids],['ym:42']);
  assert.deepEqual([...db.references[1].ids],['ym:56']);
  assert.equal(db.error,null);
  assert.deepEqual(db.records,[]);
});

for (const format of ['liberty-map','ym-storage','ym-aggregate']) {
  test(format+' honors approved, catalogOnly, exact URLs and per-record caching',async()=>{
    const spotifyId='x'.repeat(22), yandexId='42', audioUrl='https://example.org/42';
    const permission={spotifyId,yandexId,audioUrl,stream:true,basis:'license',evidence:'fixture',credit:'Artist',cacheAudio:true};
    const storage={sources:[{tracksStorages:[{urlTemplate:'https://example.org/%%',trackIds:[42]}],
      tracks:{42:{title:'Song',artists:[{name:'Artist'}]}}}]};
    const index=format==='liberty-map'?{tracks:{42:audioUrl}}:format==='ym-storage'?storage:
      {schemaVersion:1,tracks:[{kind:'yandex_candidate',id:'42'}]};
    async function run(opts) {
      const config={name:format,format,url:'https://example.org/index',approved:true,catalogOnly:false,
        cacheAudio:true,permissions:[permission],localMatches:[{spotify_id:spotifyId,yandex_id:yandexId,
          spotify_title:'Song',artists:['Artist']}],...opts};
      if(format==='ym-aggregate')config.extraUrl='https://example.org/extra';
      let calls=0;
      const db=new Database({sources:[config],fetcher:async url=>{
        calls++;return Response.json(url===config.url?index:storage);
      }});
      await db.refresh();
      assert.ok(calls<=(config.extraUrl?2:1));
      assert.equal(db.references[0]?.error??null,null);
      return db.records;
    }
    const [track]=await run({});
    assert.equal(track.audioUrl,audioUrl);
    assert.equal(track.spotifyId,spotifyId);
    assert.equal(track.cacheAudio,true);
    assert.equal(track.exactOnly,true);
    assert.equal((await run({cacheAudio:false}))[0].cacheAudio,false);
    assert.equal((await run({permissions:[{...permission,cacheAudio:false}]}))[0].cacheAudio,false);
    for(const opts of [{approved:false},{catalogOnly:true},{permissions:[]},
      {permissions:[{...permission,audioUrl:audioUrl+'-mirror'}]}])
      assert.deepEqual(await run(opts),[]);
  });
}

test('direct additional catalogs match metadata, skip foreign URLs and respect cache settings',async()=>{
  const [liberty,additional,mag]=['liberty-map','ym-storage','ym-aggregate'].map(format=>({
    name:format,format,url:'https://example.org/'+format,approved:true,direct:true,catalogOnly:false,cacheAudio:true
  }));
  mag.extraUrl='https://example.org/extra';
  const storage=(repo,id,suffix='')=>({sources:[{tracksStorages:[{trackIds:[id],
    urlTemplate:'raw.githubusercontent.com/'+repo+'/refs/heads/main/tracks/%%'+suffix}]}]});
  const extra=storage('Mag1c3R/Yandex-Music-UnCensored-Tracks',55,'.mp3');
  extra.sources[0].tracks={55:{title:'Song',artists:[{name:'Artist'}]}};
  const meta=title=>({title,artists:['Artist']});
  const inputs=new Map([[liberty.url,{tracks:{42:'https://huggingface.co/datasets/naloz/YMliberty/resolve/main/tracks/42.mp3',
    43:'https://example.org/43.mp3'}}],[additional.url,storage('seuyh/FckCensorDataAdditional',44)],
    [mag.url,{schemaVersion:1,tracks:[]}],[mag.extraUrl,extra]]);
  const db=new Database({sources:[{...liberty,metadata:{42:meta('Liberty'),43:meta('Wrong')}},
    {...additional,cacheAudio:false,metadata:{44:meta('Additional')}},mag],
    fetcher:async url=>Response.json(inputs.get(url))});
  await db.refresh();
  assert.equal(db.records.length,3);
  assert.equal(match(meta('Song'),db.records).source,mag.name);
  assert.equal(match(meta('Additional'),db.records).cacheAudio,false);
  assert.equal(match(meta('Liberty'),db.records).spotifyId,'ym:42');
  assert.equal(match(meta('Wrong'),db.records),null);
  assert.equal(match({title:'Song',artists:['Other']},db.records),null);
  assert.deepEqual(await fetchSource({...liberty,catalogOnly:true},async url=>Response.json(inputs.get(url))),[]);
});

test('failed primary keeps last good rows while another index updates, then recovers',async()=>{
  const sources=['first','second'].map(name=>({name,approved:true,url:'https://test.example/'+name}));
  let fail=false, version=1;
  const storage=new Map();
  const db=new Database({sources,storage,fetcher:async url=>{
    const name=url.split('/').pop();
    if(fail && name==='first') throw Error('offline');
    return Response.json([{...row,spotifyId:name,title:name+version}]);
  }});
  await db.refresh();
  fail=true;version++;
  await db.refresh();
  assert.deepEqual(db.records.map(r=>r.title),['first1','second2']);
  assert.deepEqual(db.sourceErrors,[{name:'first',error:'offline'}]);
  const restart=new Database({sources,storage,fetcher:db.fetcher});
  version++;
  restart.start();
  try {
    await assert.rejects(restart.pending,/offline/);
    assert.deepEqual(restart.records.map(r=>r.title),['first1','second2']);
    fail=false;
    await restart.refresh();
    assert.deepEqual(restart.records.map(r=>r.title),['first3','second3']);
    assert.deepEqual(restart.sourceErrors,[]);
  } finally {restart.stop();}
});

test('approved catalog-only pairs load once and never enter audio without permissions',async()=>{
  let calls=0;
  const id='x'.repeat(22);
  const db=new Database({sources:[{name:'catalog',url:'https://example.test/map',format:'kochan-matches',
    approved:true,catalogOnly:true,permissions:[]}],fetcher:async()=>{
      calls++;return Response.json([{spotify_id:id,yandex_id:'12'}]);
    }});
  await db.refresh();
  assert.equal(calls,1);
  assert.equal(db.catalog.get(id),'12');
  assert.deepEqual(db.records,[]);
});
