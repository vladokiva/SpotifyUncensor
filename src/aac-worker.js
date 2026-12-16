// Worker only. Decode off the Spotify UI thread, then hand HTMLAudio a seekable PCM WAV.
function wave({sampleRate, channelData}) {
  const channels = channelData.length, frames = channelData[0]?.length;
  const size = frames * channels * 2;
  if (!frames || ![1,2].includes(channels) || !sampleRate || size > 128 * 1024 ** 2)
    throw Error('Invalid or oversized PCM');
  const buffer = new ArrayBuffer(44 + size);
  const view = new DataView(buffer);
  const u32 = (i, n) => view.setUint32(i, n, true);
  const u16 = (i, n) => view.setUint16(i, n, true);
  const tag = (i, s) => [...s].forEach((c,j) => view.setUint8(i+j, c.charCodeAt(0)));
  tag(0,'RIFF'); u32(4,36+size); tag(8,'WAVE'); tag(12,'fmt ');
  u32(16,16); u16(20,1); u16(22,channels); u32(24,sampleRate);
  u32(28,sampleRate*channels*2); u16(32,channels*2); u16(34,16);
  tag(36,'data'); u32(40,size);
  let offset = 44;
  for (let i=0; i<frames; i++) for (const channel of channelData) {
    view.setInt16(offset, Math.max(-32768, Math.min(32767, channel[i]*32768)), true);
    offset += 2;
  }
  return buffer;
}

self.onmessage = async ({data}) => {
  try {
    const bytes = new Uint8Array(await data.arrayBuffer());
    const mp4 = String.fromCharCode(...bytes.subarray(4,8)) === 'ftyp';
    const adts = bytes[0] === 255 && (bytes[1] & 246) === 240;
    if (!mp4 && !adts) throw Error('Unknown audio format');
    const pcm = wave(await (mp4 ? decode(bytes) : aacModule.decode(bytes)));
    self.postMessage({pcm}, [pcm]);
  } catch (error) { self.postMessage({error: String(error)}); }
};
