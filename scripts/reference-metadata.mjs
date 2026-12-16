import {readFile,writeFile} from 'node:fs/promises';
import {Database} from '../src/database.js';
import {decodeReference} from '../src/sources.js';

const file=new URL('../data/remote.json',import.meta.url);
const original=await readFile(file,'utf8'); const config=JSON.parse(original);
const base=new Database({sources:config.sources.filter(s=>s.format==='yandex-v2')});
await base.refresh();
const known=new Set(base.records.map(r=>r.spotifyId));
const decode=s=>s.replace(/&(?:amp|quot|apos|lt|gt|#x27|#39);/g,m=>({
  '&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>','&#x27;':"'",'&#39;':"'"
})[m]).trim();
async function metadata(id) {
  const res=await fetch('https://music.yandex.ru/track/'+id,{signal:AbortSignal.timeout(10000)});
  if(!res.ok) throw Error('HTTP '+res.status);
  const html=await res.text();
  const meta=Object.fromEntries([...html.matchAll(/<meta property="og:(title|description|url)" content="([^"]*)"/g)].map(m=>[m[1],decode(m[2])]));
  const artists=meta.description?.split(' • ')[0].split(', ');
  if(!meta.title || !meta.description?.includes(' • Трек') || !meta.url?.endsWith('/track/'+id) ||
      artists.length!==(html.match(/<meta name="music:musician"/g)||[]).length) throw Error('ambiguous metadata');
  return {title:meta.title,artists};
}
for(const source of config.sources.filter(s=>['liberty-map','ym-storage'].includes(s.format))){
  const index=await (await base.request(source.url)).json();
  const {ids}=decodeReference(source.format,index);
  const entries={};
  for(const key of ids){
    if(known.has(key))continue;
    const id=key.slice(3);
    try {
      if (source.format==='liberty-map') {
        const url='https://huggingface.co/datasets/naloz/YMliberty/resolve/main/tracks/'+id+'.mp3';
        if (index.tracks[id]!==url) continue;
        const res=await fetch(url,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(10000)});
        const size=Number(res.headers.get('x-linked-size')??res.headers.get('content-length'));
        if (res.status===404 || (size>0 && size<65536)) continue;
        if (!res.ok && res.status!==302) throw Error('HTTP '+res.status);
      }
      entries[id]=source.metadata?.[id]??await metadata(id);
    }
    catch(e){ throw Error(source.name+' '+id+': '+e.message); }
  }
  console.log(source.name,Object.keys(entries).length);
  if(!Object.keys(entries).length)throw Error('No metadata, keeping configuration');
  source.metadata=entries;
}
if(await readFile(file,'utf8')!==original)throw Error('Configuration changed, retry');
await writeFile(file,JSON.stringify(config,null,2)+'\n');
