import {renderedTitles} from './manual.js';
import {normalize,sameRecordingMetadata} from './matching.js';

export function displayTitle(track, rules) {
  const candidates = rules.filter(r => normalize(r.spotify_title) === normalize(track.title) &&
    (track.id ? track.id === r.spotify_id : sameRecordingMetadata(track,{title:r.spotify_title,artists:r.artists})));
  const names = new Set(candidates.map(r=>r.display_title));
  return names.size === 1 ? candidates[0].display_title : null;
}

export function titleLabel(text, rule) {
  if (!text || !rule) return text;
  const index = text.toLowerCase().indexOf(rule.spotify_title.toLowerCase());
  if (index < 0 || text.slice(index).toLowerCase().startsWith(rule.display_title.toLowerCase())) return text;
  const end = index + rule.spotify_title.length;
  if (/[\p{L}\p{N}]/u.test((text[index-1] || '') + (text[end] || ''))) return text;
  return text.slice(0,index) + rule.display_title + text.slice(end);
}

export function installTitles(root, rules, currentId, route = () => '', queue = () => []) {
  if (!root?.body || !rules.length) return () => {};
  const changed = new Map();
  const byId = new Map(rules.filter(r=>r.spotify_id).map(r=>[r.spotify_id,r]));
  const singles = new Map(rules.filter(r=>r.single_id).map(r=>[r.single_id,r]));
  const single = url => singles.get(/(?:\/album\/|spotify:album:)([a-zA-Z0-9]{22})(?:[/?#]|$)/.exec(url)?.[1]);
  const trackRules = rules.filter(r=>r.spotify_id).sort((a,b)=>b.spotify_title.length-a.spotify_title.length);
  const attrs = ['aria-label','title','alt'];
  const rowSelector = '[role="row"],[data-testid="tracklist-row"]';
  const trackId = url => /(?:\/track\/|spotify:track:)([a-zA-Z0-9]{22})/.exec(url)?.[1];
  const read = (node,key) => key ? node.getAttribute(key) : node.data;
  function write(node,key,value) {
    if (key) node.setAttribute(key,value);
    else node.data = value;
  }
  function original(node,key) {
    const old = changed.get(node)?.get(key);
    const value = read(node,key);
    return old && old.value === value ? old.text : value;
  }
  let generation = 0;
  function patch(node,key,rule,embedded=false) {
    const text = original(node,key);
    if (!text || (!embedded && normalize(text)!==normalize(rule.spotify_title))) return;
    const value = titleLabel(text,rule);
    if (text === value) return;
    if (!changed.has(node)) changed.set(node,new Map());
    changed.get(node).set(key,{text,value,generation});
    if (read(node,key)!==value) write(node,key,value);
    if (!key) {
      const row = node.parentElement?.closest(rowSelector);
      if (row) renderedTitles.set(row,{node,text,value});
    }
  }
  function restore() {
    for (const [node,fields] of changed) {
      for (const [key,old] of fields) if (old.generation!==generation) {
        if (read(node,key)===old.value) write(node,key,old.text);
        fields.delete(key);
      }
      if (!fields.size) changed.delete(node);
    }
  }
  function labels(box,rule) {
    if (!box?.hasAttribute || !rule) return;
    for (const e of [box,...box.querySelectorAll('[aria-label],[title],[alt]')]) {
      if (e.closest('a[href*="/artist/"]')) continue;
      for (const key of attrs) if (e.hasAttribute(key)) patch(e,key,rule,true);
    }
  }
  function visit(box,rule,embedded=false) {
    if (!box || !rule) return;
    const walker = root.createTreeWalker(box,4);
    for (let node; (node=walker.nextNode());) {
      if (node.parentElement?.closest('a[href*="/artist/"],input,textarea,[contenteditable=true],.LyricsContainer .line')) continue;
      patch(node,'',rule,embedded);
    }
    labels(box,rule);
  }
  function refresh() {
    generation++;
    const playing = byId.get(currentId());
    const path = route();
    const release = single(path);
    const page = byId.get(trackId(path)) || release;
    for (const link of root.querySelectorAll('a[href*="/album/"],[data-uri^="spotify:album:"]')) {
      const rule = single(link.getAttribute('href') || link.dataset?.uri);
      if (!rule) continue;
      visit(link,rule);
      const card = link.closest('[data-testid="card-container"],[data-testid="top-result-card"]');
      if (card && !card.querySelector('a[href*="/track/"]')) visit(card,rule);
    }
    for (const box of root.querySelectorAll('[data-testid="context-item-link"],a[href*="/track/"],[data-uri^="spotify:track:"]')) {
      const id = trackId(box.getAttribute('href') || box.dataset?.uri);
      const context = box.dataset?.testid === 'context-item-link';
      let rule = id ? byId.get(id) : context && playing;
      // Player state and the footer can commit different tracks for a few frames.
      // Prefer the visible credits while the previous title remains mounted.
      if (context && !id) {
        const widget = box.closest('[data-testid^="now-playing-widget"]');
        const credits = Array.from(widget?.querySelectorAll('a[href*="/artist/"]') ?? [],a=>a.textContent.trim());
        const label = widget && original(widget,'aria-label');
        const visible = rules.find(r=>{
          if (label && titleLabel(label,r)!==label &&
              r.artists.every(a=>normalize(label).includes(normalize(a)))) return true;
          return credits.length && sameRecordingMetadata({title:r.spotify_title,artists:credits},
            {title:r.spotify_title,artists:r.artists}) &&
            [r.display_title,r.spotify_title].some(t=>normalize(t)===normalize(box.textContent));
        });
        rule = visible || rule;
      }
      if (!rule) continue;
      visit(box,rule);
      const row = box.closest(rowSelector);
      if (row) labels(row,rule);
      const card = box.closest('[data-testid="card-container"],[data-testid="top-result-card"],[role="listitem"]');
      if (card && card.querySelectorAll('a[href*="/track/"]').length === 1)
        visit(card,rule);
    }
    for (const row of root.querySelectorAll(rowSelector)) {
      if (row.querySelector('a[href*="/track/"]')) continue;
      if (!trackRules.some(r=>row.textContent.toLowerCase().includes(r.spotify_title.toLowerCase()) ||
          row.textContent.includes(r.display_title))) continue;
      const artist = row.querySelector('a[href*="/artist/"]');
      const box = artist?.closest('[role="gridcell"]') || row.querySelector('[role="group"]') || row;
      if (!row.contains(box)) continue;
      const artists = Array.from(box.querySelectorAll('a[href*="/artist/"]'),a=>a.textContent.trim());
      const play = row.querySelector('button[aria-label]');
      const label = play && original(play,'aria-label');
      const candidates = trackRules.filter(r=> {
        if (artists.length) return sameRecordingMetadata({title:r.spotify_title,artists},{title:r.spotify_title,artists:r.artists});
        if (!label || !/трек|play /i.test(label)) return false;
        return titleLabel(label,r)!==label && normalize(label).endsWith(' '+normalize(r.artists.join(' ')));
      });
      for (const candidate of candidates) {
        if (displayTitle({title:candidate.spotify_title,artists:candidate.artists},rules)!==candidate.display_title) continue;
        const txt = candidate.spotify_title.toLowerCase();
        if (!box.textContent.toLowerCase().includes(txt) && !box.textContent.includes(candidate.display_title) &&
            !label?.toLowerCase().includes(txt)) continue;
        if (!Array.from(box.querySelectorAll('div,span,a,p')).some(el=>!el.children.length &&
            [candidate.spotify_title,candidate.display_title].includes(el.textContent.trim())) &&
            ![candidate.spotify_title,candidate.display_title].includes(box.textContent.trim()) &&
            !label?.includes('«'+candidate.spotify_title+'»')) continue;
        visit(box,candidate);
        labels(row,candidate);
      }
    }
    // The compact Next in queue card can have neither a track link nor artist links.
    const next=queue()?.[0];
    const nextId=trackId((next?.contextTrack ?? next)?.uri);
    const nextRule=byId.get(nextId);
    if(nextRule) {
      for(const list of root.querySelectorAll('ul.TZ1Do7f2JmngCP5ChcjK,[data-testid="now-playing-view"] ul,[data-testid="next-in-queue"],section [class*="legacy-list-row__header"]')) {
        const row=list.querySelector('li,[role="row"]') || list;
        const link=row.querySelector('a[href*="/track/"]');
        if(link && trackId(link.getAttribute('href'))!==nextId) continue;
        const credits=normalize(row.textContent);
        if(!link && !nextRule.artists.every(a=>credits.includes(normalize(a)))) continue;
        visit(row,nextRule);
      }
    }
    if (playing) {
      for (const box of root.querySelectorAll('[data-testid^="now-playing-widget"],[data-testid="now-playing-view"] a[href*="/album/"],[class*="SpicyLyrics_NPV"] a[href*="/album/"],.SpicyRenderer .SongName,.SpicyRenderer .SongTitle,[data-testid="fullscreen-track-title"],[data-testid="lyrics-track-name"]'))
        visit(box,playing);
      for (const box of root.querySelectorAll('[role="status"]')) {
        if (/^(сейчас играет|now playing)/i.test(box.textContent.trim())) visit(box,playing,true);
      }
      const title = root.querySelector?.('head title');
      if (title && playing.artists.every(a=>normalize(title.textContent).includes(normalize(a))))
        visit(title,playing,true);
    }
    if (page) {
      for (const box of root.querySelectorAll('[data-testid="entityTitle"],[data-testid="topbar-content"],[data-testid="entity-header"] h1')) visit(box,page);
      for (const box of root.querySelectorAll('[data-testid="entity-header"],[data-testid="action-bar-row"],[data-testid="topbar-content-wrapper"]')) labels(box,page);
      if (release) {
        for (const main of root.querySelectorAll('main[aria-label]')) patch(main,'aria-label',release,true);
        for (const button of root.querySelectorAll('[data-testid="album-page"] button[aria-label]'))
          if (!button.closest(rowSelector)) patch(button,'aria-label',release,true);
      }
    }
    restore();
    observer?.takeRecords();
  }
  // React frequently keeps the same text node. Handle its new value before paint.
  const win = root.defaultView;
  const names = [...new Set(rules.map(r=>r.spotify_title.toLowerCase()))];
  const relevant = text => {
    if (!text) return false;
    const lower = text.toLowerCase();
    return names.some(name=>lower.includes(name));
  };
  const observer = win?.MutationObserver && new win.MutationObserver(events => {
    const update = events.some(({target,type,attributeName,addedNodes})=>{
      if (target.closest?.('[data-anti-volume],[data-testid="volume-bar"]')) return false;
      if (type==='characterData') return changed.has(target) || relevant(target.data);
      if (type==='attributes') {
        const value = target.getAttribute(attributeName);
        if (attributeName==='href' || attributeName==='data-uri')
          return byId.has(trackId(value)) || single(value) || target.matches('[data-testid="context-item-link"]');
        return changed.has(target) || relevant(value);
      }
      return Array.from(addedNodes).some(n=>relevant(n.textContent) ||
        n.nodeType===1 && n.matches('[data-testid="context-item-link"],[data-testid="entityTitle"]'));
    });
    if (update) refresh();
  });
  observer?.observe(root.body,{childList:true,subtree:true,characterData:true,
    attributes:true,attributeFilter:[...attrs,'href','data-uri']});
  const timer = setInterval(refresh,observer ? 3500 : 450);
  refresh();
  return () => {
    observer?.disconnect();
    clearInterval(timer);
    generation++;
    restore();
    observer?.takeRecords();
  };
}
