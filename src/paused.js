import {attachLyricsClock,manualLyricsScroll} from './lyrics.js';
// Local experiment. Keep Spotify's real session paused and let HTMLAudio own the clock.
export class PausedPilot {
  constructor(api, adapter, available, root = globalThis.document) {
    this.api = api;
    this.adapter = adapter;
    this.audio = this.controller = this.record = null;
    this.root = root;
    this.uri = null;
    this.origin = api.Platform?.PlayerAPI;
    if (!this.origin?.play || !root) return;
    this.enabled = true;
    const original = this.origin.play;
    this.original = original;
    this.play = async (context, origin, options = {}) => {
      const seq = ++this.generation;
      this.intent = null;
      this.advance = null;
      const uri = options?.skipTo?.uri || context?.uri;
      const direct = /^spotify:track:[a-zA-Z0-9]{22}$/.test(uri) &&
        !options?.paused && !this.remote() && available(uri);
      if (!direct) return original.call(this.origin, context, origin, options);
      const request = {uri, expires:Date.now()+10000, position:options?.seekTo ?? 0};
      // songchange can precede the play promise. Only the target may consume this request.
      this.intent = request;
      let result;
      try { result = await original.call(this.origin, context, origin, {...options, paused:true}); }
      catch (error) {
        if (this.intent === request) this.intent = null;
        throw error;
      }
      if (!this.enabled || this.generation !== seq) return result;
      if (this.intent !== request) return result;
      // A failed session may have released its record without a songchange.
      if (!this.record && this.player.data?.item?.uri === uri) this.onReplay?.();
      this.sync();
      return result;
    };
    this.origin.play = this.play;
    this.generation = 0;
    const settings = api.Platform.SettingsAPI?.playback;
    this.unsubs = [];
    for (const key of ['audioCrossfade','audioCrossfadeMs']) {
      try {
        const off = settings?.[key]?.subValue?.(() => {});
        if (typeof off === 'function') this.unsubs.push(off);
      } catch {}
    }
    this.navigation = event => {
      if (event.type === 'pointerdown') {
        this.keyboardNavigation = false;
        this.pointerHeld = true;
      } else this.pointerHeld = false;
    };
    for (const name of ['pointerdown','pointerup','pointercancel'])
      root.addEventListener(name,this.navigation,true);
    this.control = event => {
      if (event.type === 'keydown' && /^(Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End)$/.test(event.key))
        this.keyboardNavigation = true;
      if (!this.owns()) return;
      if (event.type === 'keydown' && this.audio && !event.altKey && !event.metaKey &&
          !event.ctrlKey && !event.shiftKey && !event.isComposing &&
          ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key) &&
          event.target?.matches?.('[data-testid="playback-progressbar"] input[type="range"]')) {
        const max = Math.floor(this.audio.duration*1000);
        if (!(max > 0 && Number.isFinite(max))) return;
        const step = Number(event.target.step) || 5000;
        const delta = ['ArrowLeft','ArrowDown'].includes(event.key) ? -step : step;
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? max :
          Math.round(this.audio.currentTime*1000)+delta;
        const ms = Math.max(0,Math.min(max,target));
        event.preventDefault();
        event.stopImmediatePropagation();
        this.requestedSeek = {ms,until:Date.now()+1500};
        this.seekReplacement(ms);
        this.player.seek(ms);
        return;
      }
      if (event.type === 'keydown' || event.type === 'keyup') {
        if ((event.code !== 'Space' && event.key !== ' ') || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
            event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]')) return;
      } else if (!event.target?.closest?.('[data-testid="control-button-playpause"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'click' && event.detail === 0 && Date.now() < this.ignoreSpaceClickUntil) return;
      if (event.type === 'keydown' || event.type === 'keyup') this.ignoreSpaceClickUntil = Date.now()+150;
      if (!event.repeat && event.type !== 'keyup') this.toggle();
    };
    root.addEventListener('click', this.control, true);
    this.keys = root.defaultView || root;
    this.windowFocus = () => {
      this.pointerHeld = false;
      if (this.owns() && this.audio) this.routeSpace(this.root.querySelector('[data-testid="control-button-playpause"]'));
    };
    root.defaultView?.addEventListener?.('focus',this.windowFocus);
    this.keys.addEventListener('keydown',this.control,true);
    this.keys.addEventListener('keyup',this.control,true);
  }

  get player() { return this.api.Player; }

  remote() {
    const connect = this.api.Platform?.ConnectAPI;
    if (!connect) return false;
    const device = connect.state?.activeDevice;
    // Connect can temporarily clear activeDevice while transferring playback.
    return device?.isLocal !== true || device.isActive === false || device.isConnecting === true;
  }

  owns() {
    return this.enabled && this.record && !this.remote() && this.player.data?.item?.uri === this.uri;
  }

  enter(record) {
    this.uri = this.player.data?.item?.uri;
    this.id = this.uri?.split(':')[2];
    this.record = record;
    this.playbackId = this.origin._state?.playbackId;
    this.error = null;
    this.nativeToggleAfter = Infinity;
    this.userPaused = false;
    this.ignoreSpaceClickUntil = 0;
    this.requestedSeek = null;
    this.lastPaint = 0;
    this.retried = false;
    this.lastTime = null;
    this.fadeTried = false;
    if (this.advance && this.advance.uri === this.uri && Date.now() < this.advance.expires)
      this.wanted = true;
    this.advance = null;
    if (this.transfer) {
      const mix = this.transfer;
      this.transfer = null;
      this.controller = mix.controller;
      this.audio = this.adapter.active = mix.audio;
      this.intent = null;
      this.wanted = true;
      this.nativeToggleAfter = Date.now()+400;
    }
    this.position = this.player.getProgress() || 0;
    this.anchor = this.position;
    this.sync();
  }

  toggle() {
    this.nativeToggleAfter = Date.now()+400;
    this.intent = null;
    this.userPaused = !!this.wanted;
    if (this.wanted) {
      if (this.mix?.audio && !this.mix.advancing) {
        this.mix.audio.pause();
        this.mix.suspended = true;
      } else this.cancelMix();
      this.lastTime = null;
      this.wanted = false;
      if (this.audio) {
        this.audio.pause();
        this.position = this.audio.currentTime * 1000;
      }
    } else {
      this.wanted = true;
      this.pausing = false;
      if (this.mix?.suspended) {
        const entry = this.api.Queue?.nextTracks?.[0];
        if (!this.fadeMs() || this.player.getRepeat?.() === 2 ||
            (entry?.contextTrack || entry)?.uri !== this.mix.uri) this.cancelMix();
      }
      const mix = this.mix;
      if (mix?.suspended) {
        mix.suspended = false;
        mix.resuming = true;
        Promise.resolve(mix.audio.play()).catch(()=>{
          if (this.mix === mix) this.cancelMix();
        }).finally(()=>{mix.resuming=false;});
      }
    }
    this.sync();
  }

  requestPause() {
    // A skip can acknowledge a pause against the outgoing track before the new
    // playback session is ready. Verify the actual state on the next ticks.
    const now = Date.now();
    if (!this.pausing) {
      // The macOS client can consume Space before the window gets a key event.
      // Its play/pause command then resumes the paused original on this same URI.
      const playbackId = this.origin._state?.playbackId;
      if (this.audio && playbackId && this.playbackId && playbackId !== this.playbackId) {
        // A deep link can start a new session without changing the track URI.
        this.wanted = true;
        this.fadeTried = false;
        this.lastTime = null;
        this.position = this.player.getProgress() || 0;
        this.audio.currentTime = this.position / 1000;
      } else if (this.audio && now >= this.nativeToggleAfter && !this.mix?.advancing &&
          !this.audio.ended && !this.audio.seeking && !this.intent) {
        this.wanted = !this.wanted;
        this.position = this.audio.currentTime*1000;
        this.lastTime = null;
      } else if (!this.audio && !this.userPaused) this.wanted = true;
      this.pausing = true;
      this.deadline = now + 3200;
      this.pauseAttempts = 0;
      this.retryAt = now;
    }
    if (now > this.deadline) {
      this.error = 'Spotify pause timeout';
      this.leave();
      return;
    }
    if (now < this.retryAt || this.pauseAttempts >= 6) return;
    this.retryAt = now + [240,450,600,700,800,800][this.pauseAttempts++];
    if (this.pauseAttempts >= 4 && this.origin._contextPlayer?.pause) {
      Promise.resolve(this.origin._contextPlayer.pause({})).catch(() => {});
    } else if (this.origin.pause) {
      Promise.resolve(this.origin.pause()).catch(() => {}); // Confirm via isPlaying, not the RPC result.
    } else this.player.pause();
  }

  seekReplacement(ms) {
    this.cancelMix();
    this.fadeTried = false;
    this.lastTime = null;
    this.position = ms;
    if (this.audio) this.audio.currentTime = ms/1000;
    this.lastPaint = 0;
  }

  sync() {
    if (!this.owns()) {
      if (this.record && this.remote()) this.leave();
      return;
    }
    const p = this.player;
    if (this.intent?.uri === this.uri) {
      this.userPaused = false;
      this.requestedSeek = null;
      this.cancelMix();
      if (Date.now() <= this.intent.expires) {
        this.position = this.intent.position;
        this.wanted = true;
        if (this.audio) this.audio.currentTime = this.position / 1000;
      }
      this.intent = null;
    }
    if (this.advance && this.advance.uri === this.uri && this.audio?.ended &&
        this.origin._state?.playbackId && this.origin._state.playbackId !== this.playbackId) {
      this.advance = null;
      this.audio.currentTime = 0;
      this.position = 0;
      this.wanted = true;
      this.fadeTried = false;
      this.lastTime = null;
      this.nativeToggleAfter = Date.now()+400;
    }
    if (p.isPlaying()) {
      this.cancelMix();
      if (this.audio) {
        this.audio.muted = true;
        this.audio.pause();
      }
      this.requestPause();
      return;
    }
    this.playbackId = this.origin._state?.playbackId || this.playbackId;
    const progress = p.getProgress();
    if (this.pausing) {
      this.pausing = false;
      this.nativeToggleAfter = Date.now()+400;
      this.anchor = progress;
      this.lastTime = null;
      if (!this.audio) this.position = progress || 0;
    } else if (Number.isFinite(progress) && Math.abs(progress-this.anchor) > 20) {
      const seek = this.requestedSeek;
      this.anchor = progress;
      // A delayed acknowledgement must not rewind audio already playing from the lyric.
      if (!seek || Date.now() > seek.until || Math.abs(progress-seek.ms)>100)
        this.seekReplacement(progress);
      this.requestedSeek = null;
    }
    if (this.wanted && !this.controller) void this.start();
    if (this.controller && !this.audio && Date.now() > this.loadDeadline)
      return this.recover(Error('Audio preparation timeout'));
    const audio = this.audio;
    if (!audio) return;
    if (audio.error) return this.recover(audio.error);
    if (!this.wanted || audio.currentTime !== this.lastTime) {
      this.lastTime = audio.currentTime;
      this.lastMovement = Date.now();
    } else if (!audio.ended && Date.now() - this.lastMovement > 3500) {
      return this.recover(Error('Playback stalled'));
    }
    if (!this.detachLyrics && (globalThis._spicy_lyrics || globalThis.SpicyLyrics)) {
      this.resumeScroll = manualLyricsScroll(this.root);
      this.detachLyrics = attachLyricsClock(this.api.Platform, () =>
        this.owns() && this.audio === audio ? Math.round(audio.currentTime*1000) : null, undefined, ms => {
          if (!this.owns() || this.audio !== audio || ms < 0 || !(ms < audio.duration*1000)) return;
          this.requestedSeek = {ms,until:Date.now()+1500};
          this.seekReplacement(ms);
        });
    }
    if (!audio.ended) this.resumeScroll?.check();
    if (audio.ended && this.wanted) {
      if (p.getRepeat?.() === 2) {
        audio.currentTime = 0;
        this.position = 0;
      }
      else {
        this.wanted = false;
        if (!this.mix?.audio) this.cancelMix();
        if (this.mix?.audio) {
          this.mix.advancing = true;
          this.mix.audio.muted = true;
          this.mix.audio.pause();
        }
        this.paint();
        // The native clock is paused, so only the external ended event advances the queue.
        const session = this.controller;
        const entry = this.api.Queue?.nextTracks?.[0];
        this.advance = {uri:(entry?.contextTrack || entry)?.uri,expires:Date.now()+5000};
        const advance = this.origin.skipToNext ? this.origin.skipToNext() : p.next();
        Promise.resolve(advance).catch(error => {
          if (this.controller === session) {
            this.advance = null;
            this.cancelMix();
            this.error = error.message;
          }
        });
        return;
      }
    }
    if (!this.mix?.advancing && !this.mix?.suspended && !this.mix?.resuming) this.blend(audio);
    this.syncVolume();
    if (!this.wanted && !audio.paused) audio.pause();
    if (this.wanted && audio.paused && !this.resuming) {
      this.resuming = true;
      audio.play().catch(error => { if (audio === this.audio && this.wanted) this.recover(error); })
        .finally(() => { if (audio === this.audio) this.resuming = false; });
    }
    this.paint();
  }

  fadeMs() {
    const settings = this.api.Platform?.SettingsAPI?.playback;
    const ms = settings?.audioCrossfadeMs?.value;
    return settings?.audioCrossfade?.value === true && Number.isFinite(ms) ? Math.max(0,Math.min(ms,12000)) : 0;
  }

  cancelMix() {
    this.mix?.controller.abort();
    this.mix = null;
  }

  blend(audio,wanted=this.wanted,activeUri=this.uri) {
    const seconds = this.fadeMs()/1000;
    const remaining = audio.duration - audio.currentTime;
    if (!this.mix && (!wanted || !seconds || !(remaining>0 && remaining<=seconds))) return;
    const entry = this.api.Queue?.nextTracks?.[0];
    const uri = (entry?.contextTrack || entry)?.uri;
    const url = this.queued?.record.audioUrl;
    if (!wanted || !seconds || !(remaining > 0 && remaining <= seconds) ||
        !uri || uri !== this.queued?.uri || uri === activeUri || this.player.getRepeat?.() === 2 ||
        audio.seeking || (this.mix && (this.mix.uri !== uri || this.mix.url !== url))) {
      this.cancelMix();
      return;
    }
    if (!this.mix && !this.fadeTried && this.adapter.prepared?.ready && this.adapter.prepared.url === url) {
      this.fadeTried = true;
      const controller = new AbortController();
      const mix = this.mix = {uri,url,controller};
      this.adapter.open(url,controller.signal).then(async session => {
        await session.start({position:0,preview:true});
        if (this.mix !== mix) return session.dispose();
        mix.session = session;
        mix.audio = session.audio;
        mix.length = audio.duration - audio.currentTime;
      }).catch(() => { if (this.mix === mix) this.cancelMix(); });
    }
    const incoming = this.mix?.audio;
    if (!incoming) return;
    if (incoming.error || incoming.ended || incoming.paused || !(this.mix.length > 0) ||
        Math.abs(this.mix.length - remaining - incoming.currentTime) > 0.6) return this.cancelMix();
  }

  // Volume notifications can arrive during a seek, transfer or native pause.
  // Never treat them as playback commands or write volume back to Connect.
  syncVolume() {
    const audio = this.audio;
    if (!audio || !this.owns()) return;
    const level = this.adapter.outputLevel(this.player.getVolume());
    const valid = Number.isFinite(level) && level >= 0 && level <= 1;
    const mix = this.mix;
    const incoming = mix?.audio;
    const gain = incoming && !mix.advancing && mix.length > 0 ?
      Math.max(0,Math.min(1,incoming.currentTime/mix.length)) : 0;
    const muted = !valid || !this.wanted || level === 0 || this.pausing || this.player.isPlaying();
    if (valid) audio.volume = level*(1-gain);
    audio.muted = muted;
    if (incoming) {
      if (valid) incoming.volume = level*gain;
      incoming.muted = muted || !!mix.advancing || !!mix.suspended;
    }
  }

  recover(error) {
    if (this.retried || !this.owns() || !this.wanted) return this.fail(error);
    this.retried = true;
    if (this.audio) this.position = Math.round(this.audio.currentTime*1000);
    this.cancelMix();
    this.resumeScroll?.();
    this.resumeScroll = null;
    this.detachLyrics?.();
    this.detachLyrics = null;
    this.controller?.abort();
    this.audio = this.controller = this.lastTime = null;
    this.resuming = false;
    void this.start();
  }

  async start() {
    this.loadDeadline = Date.now()+16000;
    const controller = this.controller = new AbortController();
    const {signal} = controller;
    const record = this.record;
    for (let attempt = Number(this.retried); attempt < 2; attempt++) {
      let session;
      try {
        signal.throwIfAborted();
        session = await this.adapter.open(record.audioUrl, signal, record.cacheAudio !== false, this.retried);
        signal.throwIfAborted();
        await session.start({position:this.position});
        if (signal.aborted || !this.owns()) { session.dispose(); return; }
        this.audio = session.audio;
        this.nativeToggleAfter = Date.now()+400;
        if (!this.wanted) this.audio.pause();
        if (Math.abs(this.audio.currentTime*1000-this.position)>450)
          this.audio.currentTime = this.position/1000;
        this.sync();
        return;
      } catch (error) {
        session?.dispose();
        if (signal.aborted) return;
        if (attempt) return this.fail(error);
        this.retried = true;
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }
  }

  fail(error) {
    this.error = error?.message || 'Playback error';
    const resume = this.wanted && this.owns();
    const position = this.audio ? this.audio.currentTime*1000 : this.position;
    this.leave();
    if (resume) {
      this.player.seek(Math.round(position));
      this.player.play();
    }
  }

  routeSpace(button) {
    const doc = this.root;
    // macOS handles Space outside the renderer when nothing has keyboard focus.
    const active = doc.activeElement;
    if (!button || !/Mac/i.test(doc.defaultView?.navigator?.platform ?? '') ||
        !doc.hasFocus() || this.pointerHeld || active === button || doc.body.isContentEditable ||
        (active !== doc.body && (this.keyboardNavigation || active?.isContentEditable ||
          !active?.matches?.('a[href],[role="link"],[role="row"],[role="gridcell"],[role="listitem"],[role="grid"],[role="treegrid"]'))) ||
        Array.from(doc.querySelectorAll('[role="dialog"],[role="menu"],[aria-modal="true"]'))
          .some(el=>el.getClientRects().length && el.getBoundingClientRect().width > 0) ||
        doc.getSelection?.()?.isCollapsed === false) return;
    button.focus({preventScroll:true});
    if (doc.activeElement === button) this.spaceButton = button;
  }

  paint() {
    if (!this.root || !this.audio) return;
    const now = Date.now();
    if (this.lastPaint && now-this.lastPaint < 100 && this.lastWanted === this.wanted &&
        this.lastSecond === Math.floor(this.audio.currentTime)) return;
    this.lastPaint = now;
    this.lastWanted = this.wanted;
    this.lastSecond = Math.floor(this.audio.currentTime);
    const button = this.root.querySelector('[data-testid="control-button-playpause"]');
    this.routeSpace(button);
    const icon = button?.querySelector('svg path');
    const time = this.root.querySelector('[data-testid="playback-position"] span');
    const bar = this.root.querySelector('[data-testid="playback-progressbar"] .progress-bar');
    if (!this.ui || this.ui.icon !== icon || this.ui.time !== time || this.ui.bar !== bar) {
      this.resetUI();
      this.ui = {icon, time, bar, button, label:button?.getAttribute('aria-label'),
        path:icon?.getAttribute('d'), text:time?.textContent,
        progress:bar?.style.getPropertyValue('--progress-bar-transform')};
    }
    const u = this.ui;
    if (icon && u.path) {
      const path = this.wanted ? 'M3 2h3v12H3zM10 2h3v12h-3z' : u.path;
      if (icon.getAttribute('d') !== path) icon.setAttribute('d',path);
      const label = this.wanted ? (/^[А-Яа-я]/.test(u.label) ? 'Пауза' : 'Pause') : u.label;
      if (u.label && button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
    }
    const seconds = Math.floor(this.audio.currentTime);
    const text = Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    if (time && time.textContent !== text) time.textContent = text;
    const end = this.root.querySelector('[data-testid="playback-duration"] span');
    if (end && Number.isFinite(this.audio.duration) && /^[-−]/.test(end.textContent)) {
      const left = Math.max(0,Math.ceil(this.audio.duration-this.audio.currentTime));
      const value = end.textContent[0]+Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
      if (end.textContent !== value) {
        if (u.end !== end) {u.end=end; u.originalEnd=end.textContent;}
        end.textContent = u.lastEnd = value;
      }
    }
    if (bar && this.audio.duration > 0 && !bar.matches(':active'))
      bar.style.setProperty('--progress-bar-transform', Math.min(100,100*this.audio.currentTime/this.audio.duration)+'%');
  }

  resetUI() {
    const u = this.ui;
    if (!u) return;
    if (u.path && u.icon.getAttribute('d') === 'M3 2h3v12H3zM10 2h3v12h-3z') {
      u.icon.setAttribute('d',u.path);
      if (u.label) u.button.setAttribute('aria-label',u.label);
    }
    if (u.end && u.end.textContent === u.lastEnd) u.end.textContent = u.originalEnd;
    if (this.player.data?.item?.uri === this.uri) {
      const seconds = Math.floor(this.anchor/1000);
      if (u.time) u.time.textContent = Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
      const duration = this.player.getDuration?.();
      u.bar?.style.setProperty('--progress-bar-transform', duration > 0 ? 100*this.anchor/duration+'%' : u.progress);
    }
    this.ui=null;
  }

  leave(next) {
    if (this.spaceButton && this.root.activeElement === this.spaceButton) this.spaceButton.blur();
    this.spaceButton = null;
    if (this.mix?.advancing && this.mix.uri === this.player.data?.item?.uri &&
        !this.remote() && this.mix.url === next?.audioUrl) {
      this.transfer = this.mix;
      this.mix = null;
    }
    this.cancelMix();
    this.resumeScroll?.();
    this.resumeScroll = null;
    this.detachLyrics?.();
    this.detachLyrics = null;
    this.controller?.abort();
    this.controller = this.record = this.audio = null;
    this.pausing = this.wanted = this.resuming = false;
    this.resetUI();
  }

  stop() {
    this.leave();
    if (!this.enabled) return;
    this.enabled = false;
    if (this.origin.play === this.play) this.origin.play = this.original;
    for (const name of ['pointerdown','pointerup','pointercancel'])
      this.root.removeEventListener(name,this.navigation,true);
    this.root.removeEventListener('click',this.control,true);
    this.root.defaultView?.removeEventListener?.('focus',this.windowFocus);
    this.keys.removeEventListener('keydown',this.control,true);
    this.keys.removeEventListener('keyup',this.control,true);
    for (const off of this.unsubs) off();
  }
}
