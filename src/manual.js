// Spotify Desktop can render search rows without track links or data-testid.
export const renderedTitles = new WeakMap();
export function rowTrack(row) {
  const link = row.querySelector('a[href*="/track/"]');
  const id = /\/track\/([a-zA-Z0-9]{22})(?:[?#/]|$)/.exec(link?.getAttribute('href'))?.[1];
  const artists = Array.from(row.querySelectorAll('a[href*="/artist/"]'),
    a => a.textContent.trim()).filter(Boolean);
  const lines = (row.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
  const title = link?.textContent.trim() || lines[/^\d+$/.test(lines[0]) ? 1 : 0];
  const rendered = renderedTitles.get(row);
  return {id, title:rendered?.value === title && rendered?.node?.data === title &&
    row.contains?.(rendered.node) ? rendered.text.trim() : title, artists};
}

export function manualWarmup(root, resolve, adapter) {
  let timer, target, until = 0;
  function cancel() {
    if (timer != null) clearTimeout(timer);
    target = null;
    until = 0;
  }
  function intent(event) {
    const row = event.target?.closest?.('[role="row"],[data-testid="tracklist-row"]');
    if (!row) return;
    const immediate = event.type === 'pointerdown' || event.type === 'keydown';
    if (event.type === 'keydown' && event.key !== 'Enter') return;
    if (row === target && !immediate) return;
    if (timer != null) clearTimeout(timer);
    target = row;
    const prepare = () => {
      if (!row.isConnected || target !== row) return;
      const record = resolve(rowTrack(row));
      if (!record || (record.cacheAudio === false && !record.audioUrl?.startsWith('blob:'))) return;
      until = Date.now() + 5000;
      adapter.preload(record, {manual:true});
    };
    if (immediate) prepare();
    else timer = setTimeout(prepare, 160);
  }
  function leave(event) {
    if (target && target.contains(event.target) &&
        (!event.relatedTarget?.nodeType || !target.contains(event.relatedTarget))) {
      clearTimeout(timer);
      target = null;
    }
  }
  const handlers = {pointerover:intent, pointerdown:intent, focusin:intent,
    keydown:intent, pointerout:leave, focusout:leave};
  for (const [name, fn] of Object.entries(handlers)) root?.addEventListener(name, fn, true);
  return {
    cancel,
    pending: () => !!adapter.prepared && Date.now() < until,
    stop() {
      cancel();
      for (const [name, fn] of Object.entries(handlers)) root?.removeEventListener(name, fn, true);
    }
  };
}
