import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
for(const [codec,version,hash] of [
  ['aac','1.6.0','4EdPNlHkFstqlfZhMC1pER+SKKldh1ZubD2VaxLAxSPH8fLA6upwVCVyMnqZ41PD6XTBrvf87aRZ0aPQTb4eiw=='],
  ['mp4','1.3.1','t0EhxlrR7WFzk40SGjgXpi+Y8xUzkGKouw4wwsfii0S2iKvMbZwA5NAx2ZcZbWRzl4zWwzitll6XTek54RHT5A==']
]){
  const name='decode-'+codec;
  const res=await fetch('https://registry.npmjs.org/@audio/'+name+'/-/'+name+'-'+version+'.tgz');
  if(!res.ok) throw Error(name+' HTTP '+res.status);
  const input=Buffer.from(await res.arrayBuffer());
  if(createHash('sha512').update(input).digest('base64')!==hash) throw Error(name+' integrity');
  const dest='src/vendor/'+codec;
  mkdirSync(dest,{recursive:true});
  execFileSync('tar',['-xzf','-','--strip-components=1','-C',dest],{input});
}
import {copyFileSync} from 'node:fs'; copyFileSync('scripts/COPYING','src/vendor/aac/COPYING');
