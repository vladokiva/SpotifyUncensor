export async function decodeUnsupported(url, cached, signal) {
  signal.throwIfAborted();
  const timeout = AbortSignal.timeout(15000);
  const stop = AbortSignal.any([signal, timeout]);
  const limit = 24 * 1024 ** 2;
  let blob = cached;
  if (!blob) {
    const response = await fetch(url, {signal: stop, cache: 'no-store', credentials: 'omit'});
    if (!response.ok) throw Error('Audio HTTP ' + response.status);
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw Error('AAC exceeds input limit');
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(()=>{}); }
    blob = new Blob(chunks);
  }
  if (blob.size > limit) throw Error('AAC exceeds input limit');
  stop.throwIfAborted();
  const bytes = Uint8Array.from(atob(aacCode), c => c.charCodeAt(0));
  const script = URL.createObjectURL(new Blob([bytes], {type:'text/javascript'}));
  let worker, abort;
  try {
    worker = new Worker(script);
    return await new Promise((resolve, reject) => {
      abort = () => reject(stop.reason);
      stop.addEventListener('abort', abort, {once:true});
      worker.onerror = e => reject(Error(e.message || 'AAC worker failed'));
      worker.onmessage = ({data}) => data.error ? reject(Error(data.error)) :
        resolve(new Blob([data.pcm], {type:'audio/wav'}));
      worker.postMessage(blob);
    });
  } finally {
    if (abort) stop.removeEventListener('abort', abort);
    worker?.terminate();
    URL.revokeObjectURL(script);
  }
}
