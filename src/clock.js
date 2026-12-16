// Spotify owns transport. Keep local gain separate from its temporary mute.
export class ConnectClock {
  constructor(pilot,adapter,root=globalThis.document) {
    this.pilot=pilot;
    this.adapter=adapter;
    adapter.resolveLevel=v=>{
      const f=this.hold;
      if(!this.enabled || !f || Date.now()>f.until || !v) return v;
      return f.sent.some(step=>Math.abs(step-v)<.002) ? f.level : v;
    };
    this.root=root;
    this.icons=new Map();
    this.rememberIcon();
    adapter.beforeSilence=()=>{ if(this.enabled) this.paint(); };
    this.handle=e=>this.input(e);
    this.events=['pointerover','pointerdown','pointermove','pointerup','pointercancel','click','keydown','wheel','input'];
    for(const type of this.events) root?.addEventListener?.(type,this.handle,{capture:true,passive:false});
  }

  owns() {
    const a=this.adapter;
    return this.enabled && a.saved!==null && a.canWriteVolume() && a.player.getVolume()===0;
  }

  input(e) {
    const bar=e.target?.closest?.('[data-testid="volume-bar"]');
    if(bar && (e.type==='pointerover' || e.type==='pointerdown' || e.type==='wheel' || e.type==='keydown' || e.type==='input' || e.type==='click') || this.drag && e.type==='pointermove') {
      if(!this.tipFrame && this.root?.defaultView?.requestAnimationFrame)
        this.tipFrame=this.root.defaultView.requestAnimationFrame(()=>{this.tipFrame=null;this.percentage();});
    }
    if(e.type==='pointerover') return;
    if(bar && this.owns() && ['pointerdown','keydown','wheel','input','click'].includes(e.type)) this.hold=null;
    if(!this.owns()) {
      if(bar && ['pointerdown','keydown','wheel','input','click'].includes(e.type)) {
        this.nativeFade=this.hold=null;
        this.paint();
      }
      return;
    }
    const button=e.target?.closest?.('button');
    const a=this.adapter;
    let level=a.saved;
    if(this.drag && this.drag.id===e.pointerId && e.type!=='click') {
      if(e.type==='pointercancel') { this.drag=null; return; }
    } else if(!bar) return;
    else if(e.type==='wheel') level-=Math.sign(e.deltaY)*0.05;
    else if(button && e.type==='click') level=level ? 0 : this.last || 0.5;
    else if(button) return;
    else if(e.type==='keydown') {
      const target={ArrowUp:level+.05,ArrowRight:level+.05,ArrowDown:level-.05,ArrowLeft:level-.05,Home:0,End:1};
      if(!Object.hasOwn(target,e.key)) return;
      level=target[e.key];
    } else if(e.type==='input') level=Number(e.target.value);
    else if(e.type==='pointerdown' && e.button===0) {
      const rect=bar.querySelector('.progress-bar')?.getBoundingClientRect();
      if(!rect?.width) return;
      this.drag={id:e.pointerId,rect};
    } else if(e.type!=='click') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if(this.drag) {
      const {left,width}=this.drag.rect;
      level=(e.clientX-left)/width;
      if(e.type==='pointerup') this.drag=null;
    }
    if(!Number.isFinite(level)) return;
    if(a.saved>0) this.last=a.saved;
    a.saved=Math.min(1,Math.max(0,level));
    a.syncStarting?.();
    this.gains();
    this.paint();
  }

  band(v) {
    return v===0 ? 0 : v<1/3 ? 1 : v<2/3 ? 2 : 3;
  }

  rememberIcon() {
    if(this.icons.size===4) return;
    const svg=this.root?.querySelector?.('[data-testid="volume-bar"] button svg');
    if(!svg) return;
    const api=globalThis.Spicetify;
    // Render the installed client's icon component without changing player volume.
    try {
      let node=svg[Object.keys(svg).find(key=>key.startsWith('__reactFiber'))];
      for(let i=0;i<8 && node;i++,node=node.return) {
        const props=node.memoizedProps;
        if(props?.id!=='volume-icon' || typeof props.volume!=='number') continue;
        for(const [band,volume] of [0,.2,.5,.9].entries()) {
          const element=api.React.createElement(node.type,{...props,volume});
          const markup=api.ReactDOMServer.renderToStaticMarkup(element);
          const template=this.root.createElement('template');
          template.innerHTML=markup;
          const icon=template.content.querySelector('svg');
          if(icon?.childElementCount) this.icons.set(band,icon);
        }
        break;
      }
    } catch {}
  }

  restoreIcon() {
    const state=this.iconState;
    if(state && state.svg.innerHTML===state.applied) state.svg.innerHTML=state.original;
    this.iconState=null;
  }

  percentage() {
    const bar=this.root?.querySelector?.('[data-testid="volume-bar"]');
    const line=bar?.querySelector?.('.progress-bar');
    if(!line?.getBoundingClientRect || !this.root.body) return;
    const level=this.displayLevel() ?? this.adapter.player.getVolume?.();
    if(!Number.isFinite(level) || level<0 || level>1) return;
    if(!this.tip) {
      const tip=this.tip=this.root.createElement('span');
      tip.setAttribute('aria-hidden','true');
      tip.dataset.antiVolume='true';
      tip.style.cssText='position:fixed;z-index:9999;pointer-events:none;transform:translate(-50%,-100%);padding:4px 8px;background:#282828;color:white;border-radius:5px;font-family:inherit;font-size:12px;font-weight:600;line-height:16px;font-variant-numeric:tabular-nums;box-shadow:0 3px 10px #0005';
      this.root.body.appendChild(tip);
    }
    const box=line.getBoundingClientRect();
    this.tip.style.left=box.left+box.width/2+'px';
    this.tip.style.top=box.top-10+'px';
    this.tip.textContent=Math.round(level*100)+'%';
    this.tip.hidden=false;
    if(this.tipTimer) clearTimeout(this.tipTimer);
    this.tipTimer=setTimeout(()=>{if(this.tip)this.tip.hidden=true;},1100);
  }

  displayLevel() {
    const a=this.adapter;
    if(!this.enabled || !a.canWriteVolume()) return null;
    if(a.saved!=null) return a.saved;
    if(this.nativeFade) return this.nativeFade.level;
    const f=this.hold;
    if(f) {
      const v=a.player.getVolume();
      if(Date.now()<f.until && v>0 &&
         f.sent.some(step=>Math.abs(step-v)<.002)) return f.level;
      this.hold=null;
    }
    return null;
  }

  // Only undo attributes still owned by this view. Spotify can replace the SVG
  // or update the same nodes while volume acknowledgements are in flight.
  patch(node,key,value) {
    if(!node) return;
    const current=node.getAttribute(key);
    let item=this.patches.find(x=>x.node===node && x.key===key);
    if(!item) {
      item={node,key,original:current};
      this.patches.push(item);
    } else if(current!==item.value) item.original=current;
    item.value=value;
    if(current!==value) node.setAttribute(key,value);
  }

  buttonLabel(v) {
    const key=v>0 ? 'playback-control.mute' : 'playback-control.unmute';
    const localized=globalThis.Spicetify?.Locale?.get?.(key);
    if(localized && localized!==key) return localized;
    const ru=(this.root.documentElement?.lang || globalThis.navigator?.language || 'ru').startsWith('ru');
    return v>0 ? (ru?'Выключить звук':'Mute') : (ru?'Включить звук':'Unmute');
  }

  releaseBar() {
    this.observer?.disconnect();
    this.observer=null;
    this.restoreIcon();
    for(const {node,key,original,value} of this.patches ?? []) {
      if(node.getAttribute(key)!==value) continue;
      if(original===null) node.removeAttribute(key);
      else node.setAttribute(key,original);
    }
    this.patches=[];
    this.bar=this.drag=null;
  }

  paint() {
    const level=this.displayLevel();
    const visible=Number.isFinite(level);
    if(!visible && !this.bar) return;
    const bar=visible ? this.root?.querySelector?.('[data-testid="volume-bar"]') : this.bar;
    if(!visible || bar!==this.bar) this.releaseBar();
    if(!bar) return;
    if(visible && !this.bar) {
      this.rememberIcon();
      this.bar=bar;
      if(globalThis.MutationObserver) {
        this.observer=new MutationObserver(()=>this.paint());
        this.observer.observe(bar,{subtree:true,childList:true,attributes:true,
          attributeFilter:['style','d','aria-label','value','aria-valuetext']});
      }
    }
    const v=visible ? level : this.adapter.player.getVolume();
    if(!Number.isFinite(v) || v<0 || v>1) return;
    const range=bar.querySelector('input[type=range]');
    const style=bar.querySelector('.progress-bar')?.style;
    const width=v*100+'%';
    if(style && style.getPropertyValue('--progress-bar-transform')!==width)
      style.setProperty('--progress-bar-transform',width);
    if(range && Math.abs(Number(range.value)-v)>.05) range.value=String(v);
    const button=bar.querySelector('[data-testid="volume-bar-toggle-mute-button"]');
    if(!visible) {
      if(button && this.adapter.canWriteVolume()) button.setAttribute('aria-label',this.buttonLabel(v));
      return;
    }
    this.patches=this.patches.filter(x=>x.node.isConnected!==false);
    const percent=Math.round(v*100)+'%';
    this.patch(range,'aria-valuetext',percent);
    const svg=button?.querySelector('svg');
    if(!svg) return;
    this.patch(button,'aria-label',this.buttonLabel(v));
    const icon=this.icons.get(this.band(v));
    if(!icon) return;
    this.patch(svg,'aria-label',icon.getAttribute('aria-label'));
    // Keep Spotify's separate paths, fill rules and any future SVG children intact.
    if(this.iconState?.svg!==svg) this.restoreIcon();
    if(!this.iconState || svg.innerHTML!==this.iconState.applied)
      this.iconState={svg,original:svg.innerHTML};
    if(svg.innerHTML!==icon.innerHTML) svg.innerHTML=icon.innerHTML;
    this.iconState.applied=svg.innerHTML;
  }

  // Native Spotify exposes one output. Shape the level without pausing or seeking.
  nativeStep(finish=false) {
    const f=this.nativeFade;
    if(!f) return;
    const a=this.adapter,p=a.player;
    if(!a.canWriteVolume() || a.saved!==null) {
      this.nativeFade=null;
      return;
    }
    const level=p.getVolume();
    // A late volume notification can still report an earlier step.
    if(!level || !f.sent.some(v=>Math.abs(level-v)<.002)) {
      this.nativeFade=null;
      return;
    }
    const elapsed=Date.now()-f.start;
    const end=finish || !p.isPlaying() || elapsed>=300;
    const gain=end ? 1 : elapsed<135 ? .72 : .88;
    if(end) {
      this.nativeFade=null;
      this.hold={level:f.level,sent:f.sent,until:Date.now()+650};
    }
    if(gain===f.gain) return;
    f.gain=gain;
    const target=f.level*gain;
    f.sent.push(target);
    this.paint();
    p.setVolume(target);
  }

  endSwitch() {
    this.nativeStep(true);
    this.short?.abort?.abort();
    this.short=null;
  }

  beginSwitch(engine,next) {
    const a=this.adapter,p=a.player;
    if(!this.enabled || !a.canWriteVolume() || !p.isPlaying()) return;
    const old=a.active;
    if(next) {
      if(old && engine.session?.audio===old && !old.paused && !old.muted && !old.ended && this.owns()) {
        const f=this.short={};
        Object.assign(f,{audio:old,abort:engine.abort,start:Date.now(),level:old.volume});
        engine.abort=engine.session=engine.retry=null;
        a.active=null;
      }
    } else {
      // Leaving a replacement already restores the native level once.
      if(a.saved!==null || engine.abort) return;
      const level=a.resolveLevel(p.getVolume());
      if(!(level>0 && level<=1)) return;
      this.nativeFade={level,start:Date.now(),sent:[level]};
      this.paint();

      if(p.getVolume()>0) this.nativeStep();
    }
  }

  switchGain() {
    const f=this.short,a=this.adapter;
    if(!f) return 1;
    if(!a.canWriteVolume() || !a.player.isPlaying() || (a.active?.seeking && f.incoming!=null) || !this.enabled) {
      this.endSwitch();
      return 1;
    }
    const now=Date.now();
    if(f.audio) {
      const remaining=Math.max(0,1-(now-f.start)/300);
      f.audio.volume=Math.min(f.level,a.outputLevel(a.saved ?? 0))*remaining;
      if(!remaining || !this.owns()) {
        f.abort.abort();
        f.audio=null;
      }
    }
    if(!a.active || a.active.muted) {
      if(!f.audio && !a.preparing && !a.active) this.short=null;
      return 1;
    }
    f.incoming ??= now;
    const gain=Math.min(1,(now-f.start)/300);
    if(gain===1) this.endSwitch();
    return gain;
  }

  leaveDevice() {
    this.endSwitch();
    this.hold=null;
    this.paint();
    if(this.adapter.saved!==null) this.pending=this.adapter.saved;
    this.cancel();
  }

  returnDevice(replacing) {
    const a=this.adapter;
    if(this.pending==null || !a.canWriteVolume()) return;
    const level=this.pending;
    this.pending=null;
    if(a.player.getVolume()!==0 || !level) return;
    if(replacing && a.player.isPlaying()) a.saved=level;
    else a.player.setVolume(level);
  }

  cancel() {
    this.pilot.cancelMix();
    this.pilot.fadeTried=false;
    this.tail?.abort.abort();
    this.tail=null;
  }

  transition(engine,next,uri,changed=false) {
    this.endSwitch();
    const a=this.adapter,p=this.pilot,m=p.mix,old=a.active;
    this.tail?.abort.abort();
    this.tail=null;
    a.alignUntil=0;
    p.fadeTried=false;
    const valid=next && next.cacheAudio!==false && this.owns() && a.player.isPlaying() &&
      p.fadeMs()>0 && a.player.getRepeat?.()!==2 && p.queued?.uri===uri &&
      p.queued.record.audioUrl===next.audioUrl;
    if(valid && m?.audio && !m.audio.paused && !m.audio.ended && !m.audio.seeking && !m.audio.error && m.uri===uri && m.url===next.audioUrl) {
      p.mix=null;
      a.dropPrepared();
      const pos=Math.round(m.audio.currentTime*1000);
      if(pos-a.player.getProgress()>450 && a.player.getProgress()<500) {
        a.alignUntil=Date.now()+1400;
        try { Promise.resolve(a.player.seek(pos)).catch(()=>{}); } catch {}
      }
      a.prepared={url:m.url,controller:m.controller,ready:true,task:Promise.resolve({
        audio:m.audio, dispose:m.session.dispose, start:()=>{a.active=m.audio;}
      })};
      return;
    }
    p.cancelMix();
    // Some clients announce the new URI at the start of the overlap.
    const left=old?.duration-old?.currentTime;
    if(valid && engine.session?.audio===old && old && !old.paused && !old.seeking &&
       left>0 && left<=p.fadeMs()/1000+.15 && a.prepared?.ready && a.prepared.url===next.audioUrl) {
      this.tail={audio:old,abort:engine.abort,left};
      engine.abort=engine.session=engine.retry=null;
      a.active=null;
    } else if(changed) this.beginSwitch(engine,next);
  }

  gains() {
    const ramp=this.switchGain();
    const a=this.adapter, audio=a.active;
    const incoming=this.pilot.mix?.audio;
    const tail=this.tail;
    if(!audio || !this.owns() || audio.muted || !a.player.isPlaying()) {
      if(incoming) incoming.muted=true;
      if(tail) tail.audio.muted=true;
      return;
    }
    const output=a.outputLevel(a.saved);
    if(tail) {
      const old=tail.audio;
      const left=old.duration-old.currentTime;
      if(old.error || old.ended || old.paused || !(left>0) || Math.abs(tail.left-left-audio.currentTime)>.6) {
        tail.abort.abort();
        this.tail=null;
      } else {
        old.muted=false;
        old.volume=output*Math.min(1,left/tail.left);
        audio.volume=output-old.volume;
        return;
      }
    }
    const length=this.pilot.mix?.length;
    const gain=incoming && length>0 && Number.isFinite(incoming.currentTime) ?
      Math.max(0,Math.min(1,incoming.currentTime/length)) : 0;
    audio.volume=output*(1-gain)*ramp;
    if(incoming) {
      incoming.volume=output*gain;
      incoming.muted=false;
    }
  }

  waitingForChange() {
    const a=this.adapter,m=this.pilot.mix;
    if(!m?.audio || !a.active || !this.owns() || !a.player.isPlaying() ||
       m.audio.error || m.audio.ended || m.audio.seeking || m.audio.paused || a.active.seeking ||
       a.active.duration-a.active.currentTime>.35 ||
       a.player.getDuration()-a.player.getProgress()>500) return false;
    m.deadline ??= Date.now()+1100;
    return Date.now()<m.deadline;
  }

  sync() {
    this.nativeStep();
    const a=this.adapter;
    if(!this.owns() || !a.active || !a.player.isPlaying() || a.active.seeking) this.cancel();
    else if(!this.tail && !this.waitingForChange()) this.pilot.blend(a.active,true,a.player.data?.item?.uri);
    this.gains();
    this.paint();
  }

  stop() {
    if(this.tipTimer) clearTimeout(this.tipTimer);
    if(this.tipFrame) this.root?.defaultView?.cancelAnimationFrame?.(this.tipFrame);
    this.tip?.remove();
    this.tip=null;
    this.endSwitch();
    if(this.enabled) this.cancel();
    this.adapter.beforeSilence=this.adapter.resolveLevel=null;
    this.enabled=false;
    this.paint();
    for(const type of this.events) this.root?.removeEventListener?.(type,this.handle,true);
  }
}
