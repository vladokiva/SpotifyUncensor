// IndexedDB storage; transactions serialize eviction and writes.
export class PersistentCache {
 constructor(limit=512*1024*1024){this.limit=limit;this.db=null;this.ready=this.open().catch(()=>null);this.chain=Promise.resolve();this.epoch=0;
   this.enqueue(()=>this.transaction((store,done)=>{
     const keys=store.getAllKeys();
     keys.onsuccess=()=>done(new Set(keys.result));
   })).then(keys=>{this.keys=keys;}).catch(()=>{});
 }
 // Unknown until IndexedDB is ready. Only a confirmed miss skips the transaction.
 mayHave(url){return !this.keys || this.keys.has(url);}
 open(){return new Promise((resolve,reject)=>{if(!globalThis.indexedDB)return reject(Error('IndexedDB unavailable'));const r=indexedDB.open('AntiCensorPlusAudio',1);r.onupgradeneeded=()=>r.result.createObjectStore('audio',{keyPath:'url'});r.onsuccess=()=>{this.db=r.result;resolve(this.db);};r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('IndexedDB blocked'));});}
 async transaction(fn){const db=await this.ready;if(!db)return;return new Promise((resolve,reject)=>{const tx=db.transaction('audio','readwrite');let result;tx.oncomplete=()=>resolve(result);tx.onerror=tx.onabort=()=>reject(tx.error);fn(tx.objectStore('audio'),v=>{result=v;});});}
 enqueue(fn){const p=this.chain.then(fn);this.chain=p.catch(()=>{});return p;}
 get(url){return this.enqueue(()=>this.transaction((s,done)=>{const r=s.get(url);r.onsuccess=()=>{const v=r.result;if(v){v.used=Date.now();s.put(v);done(v.blob);}};})).catch(()=>undefined);}
 put(url,blob,epoch=this.epoch){if(blob.size>this.limit)return Promise.resolve();this.keys?.add(url);return this.enqueue(()=>{if(epoch!==this.epoch)return;return this.transaction(s=>{const r=s.getAll();r.onsuccess=()=>{const rows=r.result.filter(v=>v.url!==url).sort((a,b)=>a.used-b.used);let size=rows.reduce((n,v)=>n+v.blob.size,0)+blob.size;for(const v of rows){if(size<=this.limit)break;s.delete(v.url);this.keys?.delete(v.url);size-=v.blob.size;}this.keys?.add(url);s.put({url,blob,used:Date.now()});};});}).catch(e=>console.warn('[AntiCensor+] Disk cache write failed',e));}
 clear(){this.epoch++;this.keys?.clear();return this.enqueue(()=>this.transaction(s=>s.clear()));}
}

// Separate metadata storage so existing audio stores need no schema migration.
export class WarmMetadata {
  constructor() {
    this.ready=new Promise((resolve,reject)=>{
      const request=globalThis.indexedDB.open('AntiCensorPlusHints',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('tracks');
      request.onsuccess=()=>resolve(request.result);
      request.onerror=request.onblocked=()=>reject(request.error);
    }).catch(()=>null);
  }

  async read() {
    const db=await this.ready;
    if(!db) return [];
    return new Promise((resolve,reject)=>{
      const r=db.transaction('tracks').objectStore('tracks').get('recent');
      r.onsuccess=()=>resolve(r.result ?? []);
      r.onerror=()=>reject(r.error);
    });
  }

  async write(rows) {
    const db=await this.ready;
    if(!db) return;
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('tracks','readwrite');
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error);
      tx.objectStore('tracks').put(rows.slice(-128),'recent');
    });
  }
}
