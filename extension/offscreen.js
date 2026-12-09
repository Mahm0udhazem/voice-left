// One process, one product: capture the tab, enhance it, play it back.
// The model (DPDFNet2 48k HR, ONNX) runs here in the offscreen page, one
// 10 ms frame at a time with its state vector carried between frames. The
// worklet does the STFT/ISTFT on the audio thread, so the two run in parallel.
let ctx = null, captureNode = null, enhanceNode = null, stream = null;
let sess = null, stateTensor = null, queue = [], busy = false;
let lastStats = null;
// How deep the playout buffer has to be is decided from the machine's own speed, once, in the
// first second of audio. After that the worklet runs a fixed schedule: the depth never grows
// under load, because growing it mid-stream is exactly how the sound slides off the picture.
const QUEUE_MAX = 24;            // frames of backlog tolerated before the oldest are dropped
let inferMs = [], depthSent = false, droppedBacklog = 0, playhead = -1, lastForward = 0;

const BINS = 481;

async function loadModel() {
  if (sess) return;
  const ort = self.ort;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  // absolute URL: a bare 'vendor/' is not a resolvable module specifier in a browser
  ort.env.wasm.wasmPaths = new URL('vendor/', location.href).href;
  sess = await ort.InferenceSession.create('models/dpdfnet2_48khz_hr.onnx',
                                          { executionProviders: ['wasm'] });
  const init = await (await fetch('models/dpdfnet_state_init.json')).json();
  const st = new Float32Array(init.state_size);
  st.set(init.erb_norm_init, 0);
  st.set(init.spec_norm_init, init.erb_norm_init.length);
  stateTensor = new ort.Tensor('float32', st, [init.state_size]);
}

async function pump() {
  if (busy || !sess) return;
  busy = true;
  const ort = self.ort;
  try {
    while (queue.length) {
      const d = queue.shift();
      const t0 = performance.now();
      const spec = new Float32Array(BINS * 2);
      for (let i = 0; i < BINS; i++) { spec[2 * i] = d.re[i]; spec[2 * i + 1] = d.im[i]; }
      const inSpec = new ort.Tensor('float32', spec, [1, 1, BINS, 2]);
      const r = await sess.run({ spec: inSpec, state_in: stateTensor });
      // copy: onnxruntime-web reuses its output buffers between runs
      stateTensor.data.set(new Float32Array(r.state_out.data));
      const o = r.spec_e.data;
      const re = new Float32Array(BINS), im = new Float32Array(BINS);
      for (let i = 0; i < BINS; i++) { re[i] = o[2 * i]; im[i] = o[2 * i + 1]; }
      enhanceNode.port.postMessage({ seq: d.seq, re, im }, [re.buffer, im.buffer]);
      // measure, then tell the worklet once how far ahead of the playhead to run
      inferMs.push(performance.now() - t0);
      if (!depthSent && inferMs.length >= 40) {
        depthSent = true;
        const sorted = inferMs.slice().sort((a, b) => a - b);
        const p95 = sorted[Math.floor(sorted.length * 0.95)] || sorted[sorted.length - 1];
        const depth = Math.max(4, Math.min(40, Math.ceil((p95 * 2.5) / 10) + 4));
        window.__depth = { p95, depth };
        enhanceNode.port.postMessage({ depth });
      }
    }
  } catch (e) {
    window.__error = String(e);
    console.error('model loop', e);
  }
  busy = false;
}

async function start(streamId) {
  stop();
  inferMs = []; depthSent = false; droppedBacklog = 0; playhead = -1; lastForward = 0;
  ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
  // an offscreen document's context can start suspended; without this the
  // pipeline runs and plays nothing
  if (ctx.state === 'suspended') { await ctx.resume().catch(() => {}); }
  window.__ctxState = ctx.state;
  await loadModel();
  await ctx.audioWorklet.addModule('worklet.js');
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  const src = ctx.createMediaStreamSource(stream);
  enhanceNode = new AudioWorkletNode(ctx, 'enhance', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
  });
  enhanceNode.port.onmessage = (e) => {
    const d = e.data;
    if (d && d.stats) {
      const sorted = inferMs.length > 30 ? inferMs.slice(-200).sort((a, b) => a - b) : [];
      lastStats = { ...d.stats, modelMs: sorted.length ? +sorted[Math.floor(sorted.length * 0.5)].toFixed(1) : null,
                    modelP95: sorted.length ? +sorted[Math.floor(sorted.length * 0.95)].toFixed(1) : null };
      window.__stats = lastStats;
      if (typeof d.stats.playhead === 'number') playhead = d.stats.playhead;
      // forward to the service worker, twice a second at most, so the toolbar tooltip can show
      // the machine's own numbers
      const nowMs = Date.now();
      if (nowMs - lastForward > 2000) {
        lastForward = nowMs;
        try { chrome.runtime.sendMessage({ target: 'worker', type: 'stats', payload: lastStats }); } catch {}
      }
      return;
    }
    if (d && d.re) {
      // A backlog that only grows is latency that only grows. Past the cap the oldest frames
      // are dropped, because they would be played late anyway.
      queue.push(d);
      while (queue.length > QUEUE_MAX) { queue.shift(); droppedBacklog++; }
      pump();
    }
  };
  src.connect(enhanceNode);
  enhanceNode.connect(ctx.destination);
  window.__ready = true;
}

function stop() {
  try { captureNode && captureNode.disconnect(); } catch {}
  try { enhanceNode && enhanceNode.disconnect(); } catch {}
  try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
  try { ctx && ctx.close(); } catch {}
  captureNode = enhanceNode = stream = ctx = null;
  queue = []; busy = false;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.target !== 'offscreen') return;
  if (msg.type === 'start') start(msg.streamId);
  if (msg.type === 'stop') stop();
  if (msg.type === 'stats') window.__replyStats && window.__replyStats(lastStats);
});
