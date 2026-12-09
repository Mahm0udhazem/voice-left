// The hidden window that does the two jobs the main process cannot: decode audio with the
// engine Chromium already carries, and encode Opus with WebCodecs. The model keeps running in
// the main process; this window only moves samples across.
//
// nodeIntegration is on for this window and it loads nothing but local files.
const fs = require('node:fs');
const { ipcRenderer } = require('electron');

const log = (s) => { const el = document.getElementById('log'); if (el) el.textContent = String(s).slice(0, 400); };

async function decodeToPcm(file) {
  const buf = fs.readFileSync(file);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const probe = new OfflineAudioContext(2, 48000, 48000);
  const audio = await probe.decodeAudioData(ab);           // demux + decode, the engine's own work
  const frames = Math.ceil(audio.duration * 48000);
  // Render two channels and average them here rather than letting the graph downmix: the
  // engine's own stereo-to-mono is 3 dB quieter than ffmpeg's 0.5*(L+R), and the ffmpeg path
  // is the one the measurements were taken on.
  const off = new OfflineAudioContext(2, frames, 48000);
  const src = off.createBufferSource();
  src.buffer = audio;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  const L = rendered.getChannelData(0), R = rendered.getChannelData(1);
  const mono = new Float32Array(frames);
  // 0.5*(L+R) is the textbook average, but ffmpeg's -ac 1 sums the two channels here, and the
  // model's measurements (SI-SDR 20.99 dB) were taken on that level. Matching it keeps the
  // engine path as loud as the build people already have instead of 3 dB quieter.
  const G = Math.SQRT1_2;
  for (let i = 0; i < frames; i++) mono[i] = G * (L[i] + R[i]);
  return { pcm: mono, seconds: rendered.duration };
}

async function encodeOpus(pcm, bitrate = 96000) {
  const packets = [];
  const enc = new AudioEncoder({
    output: (chunk) => {
      const d = new Uint8Array(chunk.byteLength);
      chunk.copyTo(d);
      packets.push(d);
    },
    error: (e) => { throw e; },
  });
  enc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate });
  const N = 960;                                            // 20 ms at 48 kHz
  for (let i = 0; i < pcm.length; i += N) {
    const frame = new Float32Array(N);
    frame.set(pcm.subarray(i, Math.min(i + N, pcm.length)));
    enc.encode(new AudioData({
      format: 'f32-planar', sampleRate: 48000, numberOfFrames: N, numberOfChannels: 1,
      timestamp: Math.round((i / 48000) * 1e6), data: frame,
    }));
    if (i % (N * 200) === 0) await new Promise((r) => setTimeout(r, 0));
  }
  await enc.flush();
  enc.close();
  // one buffer across IPC instead of a thousand small ones
  const total = packets.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  const lengths = new Int32Array(packets.length);
  let o = 0;
  packets.forEach((p, i) => { out.set(p, o); lengths[i] = p.length; o += p.length; });
  return { bytes: out.buffer, lengths: Array.from(lengths), duration: 960 };
}

// Chromium's own demuxer answers "is there a picture in this file", which decides whether the
// result is a video with new sound or a sound file on its own.
async function inspectFile(file) {
  const buf = fs.readFileSync(file);
  const url = URL.createObjectURL(new Blob([buf]));
  const v = document.createElement('video');
  v.muted = true; v.preload = 'metadata'; v.src = url;
  const ok = await new Promise((res) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; res(r); } };
    v.onloadedmetadata = () => finish(true);
    v.onerror = () => finish(false);
    setTimeout(() => finish(false), 5000);
  });
  const hasVideo = !!(ok && v.videoWidth > 0);
  const seconds = Number.isFinite(v.duration) ? v.duration : 0;
  try { v.removeAttribute('src'); v.load(); } catch {}
  URL.revokeObjectURL(url);
  return { hasVideo, seconds };
}

ipcRenderer.on('inspect', async (_e, { id, file }) => {
  try { ipcRenderer.send('inspected', { id, ok: true, ...(await inspectFile(file)) }); }
  catch (err) { ipcRenderer.send('inspected', { id, ok: false, error: String(err && err.message || err) }); }
});

ipcRenderer.on('decode', async (_e, { id, file }) => {
  try {
    const { pcm, seconds } = await decodeToPcm(file);
    log(`decoded ${seconds.toFixed(2)} s`);
    ipcRenderer.send('decoded', { id, ok: true, seconds, pcm: pcm.buffer }, [pcm.buffer]);
  } catch (err) {
    ipcRenderer.send('decoded', { id, ok: false, error: String(err && err.message || err) });
  }
});

ipcRenderer.on('encode', async (_e, { id, pcm, bitrate }) => {
  try {
    const r = await encodeOpus(new Float32Array(pcm), bitrate);
    log(`encoded ${r.lengths.length} packets`);
    ipcRenderer.send('encoded', { id, ok: true, ...r }, [r.bytes]);
  } catch (err) {
    ipcRenderer.send('encoded', { id, ok: false, error: String(err && err.message || err) });
  }
});

log('ready');
