// Bounded in-memory audio cache. Only cache authorized audio sources.
export class AudioCache {
 constructor({maxBytes=64*1024*1024,fetcher=fetch,persistent=null}={}){this.persistent=persistent;this.maxBytes=maxBytes;this.fetcher=fetcher;this.entries=new Map();this.pending=new Map();this.reads=new Map();this.bytes=0;this.epoch=0;}
 get(url){const b=this.entries.get(url);if(b){this.entries.delete(url);this.entries.set(url,b);}return b;}
 remember(url,blob) {
   if (!blob?.size || blob.size>this.maxBytes) return;
   const old=this.entries.get(url);
   if(old){this.entries.delete(url);this.bytes-=old.size;}
   while(this.bytes+blob.size>this.maxBytes){
     const key=this.entries.keys().next().value;
     this.bytes-=this.entries.get(key).size;
     this.entries.delete(key);
   }
   this.entries.set(url,blob);
   this.bytes+=blob.size;
 }
 readDisk(url) {
   if(this.reads.has(url)) return this.reads.get(url);
   const epoch=this.epoch;
   const task=Promise.resolve().then(()=>this.persistent?.get(url)).catch(()=>undefined).then(blob=>{
     if(epoch!==this.epoch) return;
     if(blob && !this.entries.has(url)) this.remember(url,blob);
     return this.get(url);
   }).finally(()=>{if(this.reads.get(url)===task)this.reads.delete(url);});
   this.reads.set(url,task);
   return task;
 }
 async load(url,{fresh=false}={}) {
   const hit=!fresh && this.get(url);
   if(hit) return hit;
   if(this.pending.has(url)) return this.pending.get(url);
   const controller=new AbortController();
   const task=this.download(url,fresh,controller.signal,this.epoch,this.persistent?.epoch);
   task.controller=controller;
   this.pending.set(url,task);
   try { return await task; }
   finally { if(this.pending.get(url)===task) this.pending.delete(url); }
 }

 async download(url,fresh,abort,epoch,diskEpoch) {
   const stored=!fresh && await this.readDisk(url);
   abort.throwIfAborted();
   if(stored) return stored;
   const signal=AbortSignal.any([abort,AbortSignal.timeout(15000)]);
   const res=await this.fetcher(url,{...(fresh?{cache:'no-store'}:{}),signal});
   const type=res.headers.get('content-type') || 'audio/mpeg';
   if(!res.ok || res.status===206 || !res.body || /^(text\/(?:html|xml)|application\/(?:json|xml))/i.test(type)) {
     await res.body?.cancel().catch(()=>{});
     throw Error('Invalid audio HTTP '+res.status+' '+type);
   }
   const reader=res.body.getReader(),chunks=[];
   let size=0;
   try {
     while(true) {
       const {done,value}=await reader.read();
       if(done) break;
       size+=value.byteLength;
       if(size>this.maxBytes) throw Error('Audio exceeds cache limit');
       chunks.push(value);
     }
   } finally { await reader.cancel().catch(()=>{}); }
   if(!size) throw Error('Empty audio');
   const blob=new Blob(chunks,{type});
   if(epoch===this.epoch) {
     this.remember(url,blob);
     try { await this.persistent?.put(url,blob,diskEpoch); }
     catch { /* The in-memory copy remains playable. */ }
   }
   return blob;
 }
 clear(){this.epoch++;this.reads.clear();for(const task of this.pending.values())task.controller.abort();this.pending.clear();this.entries.clear();this.bytes=0;return this.persistent?.clear();}
}
