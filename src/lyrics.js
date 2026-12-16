// Spicy Lyrics polls either the paused state or the local position service.
// Supply a view only to that reader. Never emit playback events or seek the original.
export function attachLyricsClock(platform, clock, reader = () =>
  /(?:https:\/\/(?:[\w-]+\.)*spicylyrics\.org\/|\/spicy-lyrics[@/])/i.test(new Error().stack || ''), onSeek) {
  const saved = platform && Object.getOwnPropertyDescriptor(platform, 'PlayerAPI');
  const native = saved?.value;
  if (!saved?.configurable || !native || !saved.writable) return () => {};
  let installed = true;
  const now = () => installed ? clock() : null;
  const view = Object.create(native);
  if (onSeek && typeof native.seekTo === 'function') {
    Object.defineProperty(view,'seekTo',{value(ms,...args) {
      if (installed && Number.isFinite(ms)) onSeek(ms);
      return native.seekTo(ms,...args);
    }});
  }
  Object.defineProperty(view, '_state', {get() {
    const state = native._state, position = now();
    return state && Number.isFinite(position) ? {...state, positionAsOfTimestamp:position} : state;
  }});
  const ctx = native._contextPlayer;
  if (ctx?.getPositionState) {
    const local = Object.create(ctx);
    Object.defineProperty(local, 'getPositionState', {value:async (...args) => {
      const result = await ctx.getPositionState(...args);
      const position = now();
      if (!Number.isFinite(position) || result?.position == null) return result;
      return {...result, position:typeof result.position === 'bigint' ? BigInt(position) : position};
    }});
    Object.defineProperty(view, '_contextPlayer', {value:local});
  }
  const get = () => reader() ? view : native;
  Object.defineProperty(platform, 'PlayerAPI', {
    configurable:true, enumerable:saved.enumerable, get,
    set(value) {
      installed = false;
      Object.defineProperty(platform, 'PlayerAPI', {...saved,value});
    }
  });
  return () => {
    installed = false;
    if (Object.getOwnPropertyDescriptor(platform, 'PlayerAPI')?.get === get)
      Object.defineProperty(platform, 'PlayerAPI', saved);
  };
}

// Let native wheel/touch scrolling win over scripted recentering in this pane only.
export function manualLyricsScroll(root) {
  let release, timer, nextCheck = 0, blankPane, heldPane;
  function check() {
    const now = Date.now();
    if (heldPane?.isConnected === false) resume();
    if (release || now < nextCheck) return;
    nextCheck = now + 1000;
    const pane = root.querySelector?.('.LyricsContainer .simplebar-content-wrapper');
    const active = pane?.querySelector('.line.Active');
    if (!active || !pane.clientHeight) { blankPane = null; return; }
    const bounds = pane.getBoundingClientRect();
    for (const line of pane.querySelectorAll('.line')) {
      const rect = line.getBoundingClientRect();
      if (rect.height && rect.bottom > bounds.top && rect.top < bounds.bottom) {
        blankPane = null;
        return;
      }
    }
    // Give virtual rows a render cycle before correcting an empty viewport.
    if (blankPane !== pane) { blankPane = pane; return; }
    blankPane = null;
    const rect = active.getBoundingClientRect();
    if (rect.height) pane.scrollTop += rect.top - bounds.top - (pane.clientHeight - rect.height)/2;
  }
  function resume() {
    clearTimeout(timer);
    release?.();
    release = null;
    heldPane = null;
  }
  function hold(event) {
    const pane = event.target?.closest?.('.LyricsContainer .simplebar-content-wrapper');
    if (!pane) return;
    if (pane === heldPane) {
      clearTimeout(timer);
      timer = setTimeout(resume,5500);
      return;
    }
    resume();
    blankPane = null;
    const proto = root.defaultView?.Element?.prototype;
    const top = proto && Object.getOwnPropertyDescriptor(proto,'scrollTop');
    if (!top?.get || !top.set || !Object.isExtensible(pane)) return;
    const undo = [];
    for (const key of ['scrollTop','scrollTo','scroll','scrollBy']) {
      if (Object.hasOwn(pane,key)) continue;
      const noop = () => {};
      const descriptor = key === 'scrollTop' ? {get:top.get,set:noop} : {value:noop,writable:true};
      Object.defineProperty(pane,key,{...descriptor,configurable:true});
      undo.push(() => {
        const current = Object.getOwnPropertyDescriptor(pane,key);
        if (current?.set === noop || current?.value === noop) delete pane[key];
      });
    }
    heldPane = pane;
    release = () => undo.forEach(fn => fn());
    timer = setTimeout(resume,5500);
  }
  const options = {capture:true,passive:true};
  for (const name of ['wheel','touchmove']) root.addEventListener(name,hold,options);
  function select(event) {
    const line = event.target?.closest?.('.LyricsContainer .line');
    if (!line) {
      if (event.type === 'pointerdown') resume();
      return;
    }
    // Keep the virtualized row mounted until the seek reaches the audio clock.
    hold(event);
    if (event.type !== 'click') return;
    clearTimeout(timer);
    timer = setTimeout(resume,850);
    if (event.button > 0 || event.altKey || event.metaKey || event.ctrlKey) return;
    const target = event.target;
    if (target !== line && line.contains?.(target.closest('a,button,input,textarea,[contenteditable=true]'))) return;
    // Spicy Lyrics resolves timestamps on the exact event target. A romanized
    // caption is a child of the timed line, but carries no time of its own.
    const word = target !== line && target.closest('.word');
    const timed = word && line.contains?.(word) ? word : line.querySelector('.word') || line;
    if (target === timed) return;
    event.stopImmediatePropagation();
    timed.click();
  }
  root.addEventListener('pointerdown',select,true);
  root.addEventListener('click',select,true);
  function detach() {
    resume();
    for (const name of ['wheel','touchmove']) root.removeEventListener(name,hold,true);
    root.removeEventListener('pointerdown',select,true);
    root.removeEventListener('click',select,true);
  }
  detach.check = check;
  return detach;
}
