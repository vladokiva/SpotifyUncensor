import {decodeUnsupported} from './aac.js';
export class BrowserAdapter {
  constructor(api, cache) {
    this.trimDb = 0;
    this.player = api.Player;
    this.canWriteVolume = () => {
      const device = api.Platform?.ConnectAPI?.state?.activeDevice;
      return !api.Platform?.ConnectAPI ? !globalThis.document :
        device?.isLocal === true && device.isActive !== false && !device.isConnecting;
    };
    this.cache = cache;
    this.unsupported = new Set();
    this.muteRetried = false;
    this.prepared = null;
    this.saved = null;
    this.muteRequestedAt = null;
    this.earlyTimer = null;
    this.active = null;
    this.resuming = false;
    this.preparing = false;
  }

  // Only scale HTML audio. saved and the native slider stay in Spotify units.
  outputLevel(level) {
    return level * 10 ** (this.trimDb / 20);
  }

  dropPrepared() {
    this.prepared?.controller.abort();
    this.prepared = null;
  }

  async quickLookup(url) {
    const hit = this.cache.get(url);
    if (hit) return hit;
    const pending = this.cache.pending?.get(url);
    if (pending) return pending.catch(() => null);
    if (!this.cache.persistent || this.cache.persistent.mayHave?.(url)===false) return null;
    // A busy IndexedDB transaction must not stall a manual stream.
    let timer;
    try {
      return await Promise.race([
        this.cache.readDisk ? this.cache.readDisk(url) : this.cache.persistent.get(url),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 80); })
      ]);
    } catch { return null; }
    finally { clearTimeout(timer); }
  }

  preload(record, {manual = false} = {}) {
    const local=record?.audioUrl?.startsWith('blob:');
    const url = (local || record?.cacheAudio !== false) && record?.audioUrl;
    if (url && this.prepared?.url === url) return this.prepared.task;
    this.dropPrepared();
    if (!url) return;
    const controller = new AbortController();
    const slot = {url, controller};
    this.prepared = slot;
    const warm = async () => {
      const blob=local ? null : this.cache.get?.(url) ??
        await (manual ? this.quickLookup(url) : this.cache.load(url));
      controller.signal.throwIfAborted();
      const session = this.createSession(url, controller.signal, blob);
      if (session.audio.readyState===0 && session.audio.src) session.audio.load();
      await session.prime();
      slot.ready = true;
      return session;
    };
    slot.task = warm().catch(() => {
      controller.abort();
      if (this.prepared === slot) this.prepared = null;
      return null;
    });
    return slot.task;
  }

  async open(url, signal, cacheAudio = true, recovery = false) {
    if (recovery && cacheAudio) {
      const blob = await this.cache.load(url,{fresh:true});
      signal.throwIfAborted();
      return this.createSession(url, signal, blob);
    }
    signal.throwIfAborted();
    if ((cacheAudio || url.startsWith('blob:')) && this.prepared?.url === url) {
      const slot = this.prepared;
      this.prepared = null;
      signal.addEventListener('abort', () => slot.controller.abort(), {once:true});
      const session = await slot.task;
      signal.throwIfAborted();
      if (session) return session;
    }
    const blob = cacheAudio ? await this.quickLookup(url) : null;
    signal.throwIfAborted();
    return this.createSession(url, signal, blob, cacheAudio);
  }

  createSession(url, signal, blob, cacheAudio = true) {
    let objectUrl = blob ? URL.createObjectURL(blob) : null;
    const audio = new Audio();
    audio.preload = 'auto';
    audio.muted = true;
    let disposed = false, decoded = false;
    audio.addEventListener?.('error', () => {
      if (!disposed && !decoded && audio.error?.code === 4) this.unsupported.add(url);
    });
    if (!this.unsupported.has(url)) audio.src = objectUrl || url;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      signal.removeEventListener('abort', dispose);
      if (this.active === audio) this.active = null;
      if (this.watch?.audio === audio) this.watch = null;
      if (this.starting === audio) this.starting = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    signal.addEventListener('abort', dispose, {once: true});
    let independent, primed = false;
    const play = async () => {
      const position = (independent?.position ?? this.player.getProgress() ?? 0) / 1000;
      if (position > 0.4) audio.currentTime = position;
      if (!independent && !this.player.isPlaying()) return;
      if (!independent && this.preparing) {
        this.starting=audio;
        this.syncStarting();
      }
      let timer;
      try {
        await Promise.race([
          audio.play(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('Playback timeout')), 5000);
          })
        ]);
      } finally { clearTimeout(timer); }
    };
    const convert = async () => {
      let wav;
      try {
        // AAC needs the whole encoded file. Share it with prefetch and future plays.
        const input = blob || (cacheAudio && this.cache.load ? await this.cache.load(url) : null);
        signal.throwIfAborted();
        wav = await decodeUnsupported(url, input, signal);
      } catch (error) {
        if (!signal.aborted) this.unsupported.delete(url);
        throw error;
      }
      signal.throwIfAborted();
      decoded = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(wav);
      audio.src = objectUrl;
    };
    const prime = async () => {
      // Detect unsupported AAC in a cached MP4 before Spotify switches tracks.
      if (blob && !this.unsupported.has(url) && audio.canPlayType?.('audio/mp4; codecs="mp4a.40.2"') === '') {
        const header = new Uint8Array(await blob.slice(0,8).arrayBuffer());
        signal.throwIfAborted();
        if (String.fromCharCode(...header.slice(4)) === 'ftyp') this.unsupported.add(url);
      }
      if (this.unsupported.has(url)) await convert();
      primed=true;
    };
    return {
      dispose, audio, prime,
      start: async options => {
        independent = options;
        signal.throwIfAborted();
        if (!primed && !decoded && (blob || this.unsupported.has(url))) await prime();
        signal.throwIfAborted();
        try {
          await play();
        } catch (error) {
          if (decoded || (error.name !== 'NotSupportedError' && audio.error?.code !== 4)) throw error;
          this.unsupported.add(url);
          await convert();
          await play();
        }
        signal.throwIfAborted();
        if (!independent && !this.player.isPlaying()) audio.pause();
        if (this.starting===audio) this.starting=null;
        if (!options?.preview) this.active = audio;
      }
    };
  }

  // The renderer can deliver the playing event well after the first samples.
  // Arm only a confirmed local session, and revoke it before restoring Spotify.
  syncStarting() {
    const audio=this.starting;
    if(!audio) return;
    const ready=this.preparing && this.saved!==null && this.canWriteVolume() &&
      this.player.isPlaying() && this.player.getVolume()===0;
    if(ready) audio.volume=this.outputLevel(this.saved)*(this.startGain?.() ?? 1);
    audio.muted=!ready;
  }

  cancelEarlyTimer() {
    if (this.earlyTimer !== null) clearTimeout(this.earlyTimer);
    this.earlyTimer = null;
  }

  retrySilence() {
    if (this.muteRetried || Date.now() - this.muteRequestedAt < 300) return;
    this.requestSilence(true);
  }

  requestSilence(retry = false) {
    this.muteRetried = retry;
    if (this.canWriteVolume()) {
      this.beforeSilence?.();
      this.player.setVolume(0);
    }
  }

  prepareMute() {
    if (!this.canWriteVolume()) return;
    this.cancelEarlyTimer();
    if (!this.player.isPlaying()) {
      this.restore();
      this.preparing = true;
      return;
    }
    this.preparing = true;
    const volume = this.player.getVolume();
    if (Number.isFinite(volume) && volume > 0 && volume <= 1 &&
        (this.muteRequestedAt === null || volume !== this.saved)) {
      this.saved = this.resolveLevel?.(volume) ?? volume;
      this.muteRequestedAt = Date.now();
      this.requestSilence();
    }
    // Bound silence even when IndexedDB or the network stalls.
    if (this.saved !== null) {
      this.earlyTimer = setTimeout(() => this.restore(), 2800);
    }
  }

  mute() {
    if (!this.canWriteVolume()) {
      if (this.active) this.active.muted = true;
      return;
    }
    if (!this.player.isPlaying()) {
      if (this.active) this.active.muted = true;
      // Restoring here makes the native stream audible before the resume event.
      if (this.active && this.holdOnPause?.()) {
        this.cancelEarlyTimer();
        this.preparing=false;
        const level=this.player.getVolume();
        if(level===0) this.muteRequestedAt=null;
        else if(this.muteRequestedAt===null && level>0 && level<=1) {
          this.saved=this.resolveLevel?.(level) ?? level;
          this.muteRequestedAt=Date.now();
          this.requestSilence();
        }
        return;
      }
      this.restore();
      return;
    }
    this.preparing = false;
    this.cancelEarlyTimer();
    const player = this.player;
    const volume = player.getVolume();
    if (this.saved !== null) {
      if (this.active.muted || !this.managedGain?.()) this.active.volume = this.outputLevel(this.saved);
      if (volume === 0) {
        this.muteRequestedAt = null;
        this.active.muted = false;
        return;
      }
    }
    // Spicetify can report the previous volume for several ticks after setVolume.
    if (this.muteRequestedAt !== null) {
      if (Date.now() - this.muteRequestedAt > 3000) throw Error('Spotify mute timeout');
      if ((this.resolveLevel?.(volume) ?? volume) === this.saved) {
        if (player.isPlaying()) this.retrySilence();
        return;
      }
    }
    // Zero can be a user mute or a device transition. Never take ownership of it.
    if (!Number.isFinite(volume) || volume <= 0 || volume > 1 || !player.isPlaying()) return;
    this.saved = this.resolveLevel?.(volume) ?? volume;
    this.active.muted = true;
    this.active.volume = this.outputLevel(this.saved);
    this.muteRequestedAt ??= Date.now();
    this.requestSilence();
    if (player.getVolume() === 0) {
      this.muteRequestedAt = null;
      this.active.muted = false;
    }
  }

  restore() {
    this.preparing = false;
    this.syncStarting();
    this.cancelEarlyTimer();
    if (this.saved === null) return;
    // A slider change may have arrived since the last sync.
    const current = this.player.getVolume();
    const saved = this.saved;
    const restore = current === 0 || (this.muteRequestedAt !== null && current === saved);
    this.muteRequestedAt = null;
    this.saved = null;
    if (restore && this.canWriteVolume()) this.player.setVolume(saved);
  }

  syncVolume() {
    this.syncStarting();
    const audio = this.active;
    if (!audio) {
      if (!this.preparing) return;
      if (!this.player.isPlaying()) {
        if (this.saved !== null && !this.holdOnPause?.()) {
          this.restore();
          this.preparing = true;
        }
        return;
      }
      const volume = this.player.getVolume();
      if (volume === 0) this.muteRequestedAt = null;
      else if ((this.resolveLevel?.(volume) ?? volume) === this.saved && this.muteRequestedAt !== null) this.retrySilence();
      else if (volume > 0 && volume <= 1 && this.muteRequestedAt === null) {
        if (this.saved === null) this.prepareMute();
        else {
          // Spotify may reset the device volume while buffering. Keep the original deadline.
          this.saved = this.resolveLevel?.(volume) ?? volume;
          this.muteRequestedAt = Date.now();
          this.requestSilence();
        }
      }
      return;
    }
    if (this.saved !== null || this.muteRequestedAt !== null || this.player.getVolume() > 0) this.mute();
  }

  // A resolved play() does not guarantee that the media clock keeps moving.
  // Compare before drift correction so a seek issued here cannot fake progress.
  stalled(audio, position) {
    if (!this.player.isPlaying() || audio.muted || !Number.isFinite(position)) {
      this.watch = null;
      return false;
    }
    const now = Date.now(), last = this.watch;
    if (last?.audio !== audio || Math.abs(position-last.position)>1.5 ||
        (!audio.seeking && !audio.paused && audio.currentTime > last.time+.01)) {
      this.watch = {audio,time:audio.currentTime,position,since:now};
      return false;
    }
    last.position = position;
    return now-last.since >= 3500;
  }

  sync() {
    const audio = this.active;
    if (!audio) return this.syncVolume();
    if (!this.canWriteVolume()) {
      this.watch = null;
      audio.muted = true;
      audio.pause();
      return;
    }
    const player = this.player;
    if (audio.error || audio.ended) {
      this.onFailure?.(audio.error || Error('Replacement ended'));
      return;
    }
    this.syncVolume();
    const time = player.getProgress() / 1000;
    if (this.stalled(audio,time)) {
      audio.muted=true;
      this.onFailure?.(Error('Replacement playback stalled'));
      return;
    }
    if (Math.abs(audio.currentTime-time)<=.45) this.alignUntil=0;
    if (!(this.alignUntil>Date.now()) && !audio.seeking && (audio.readyState == null || audio.readyState >= 3) &&
        Number.isFinite(time) && Math.abs(audio.currentTime - time) > 0.45) {
      audio.currentTime = time;
      if (this.watch) this.watch.time = time;
    }
    if (!player.isPlaying()) { if (!audio.paused) audio.pause(); }
    else if (audio.paused && this.resuming !== audio) {
      this.resuming = audio;
      Promise.resolve(audio.play()).catch(error => {
        if (error?.name==='AbortError' && audio.paused && !player.isPlaying()) return;
        if (this.active === audio) this.onFailure?.(error);
      }).finally(() => {
        if (this.resuming === audio) this.resuming = false;
      });
    }
  }
}
