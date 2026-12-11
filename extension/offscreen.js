// One process, one product: capture the tab, enhance it, play it back.
// The model (DPDFNet2 48k HR, ONNX) runs here in the offscreen page, one
// 10 ms frame at a time with its state vector carried between frames. The
// worklet does the STFT/ISTFT on the audio thread, so the two run in parallel.
let ctx = null, captureNode = null, enhanceNode = null, stream = null;
let sess = null, stateTensor = null, queue = [], busy = false;
let starting = false, stopping = false, lastError = null, captureEnded = false;
let depthOverride = null;   // the delay the user picked, in frames; null means measure it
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
      const took = performance.now() - t0;
      if (took > 1000) {
        // One frame taking a second means the session is gone, not slow. Rebuild it, because a
        // dead session is silence for good and looks exactly like a quiet video.
        lastError = `model frame took ${Math.round(took)} ms, rebuilding`;
        tellWorker('error', { message: lastError, stage: 'model' });
        sess = null; stateTensor = null; queue = [];
        try { await loadModel(); } catch (e) { lastError = 'model reload failed: ' + e; tellWorker('error', { message: lastError, stage: 'model' }); }
        break;
      }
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
        const depth = depthOverride != null ? depthOverride
          : Math.max(4, Math.min(40, Math.ceil((p95 * 2.5) / 10) + 4));
        window.__depth = { p95, depth };
        enhanceNode.port.postMessage({ depth });
      }
    }
  } catch (e) {
    lastError = e && e.message ? e.message : String(e);
    window.__error = lastError;
    tellWorker('error', { message: lastError, stage: 'model' });
    console.error('model loop', e);
  }
  busy = false;
}

function tellWorker(type, payload) {
  try { chrome.runtime.sendMessage({ target: 'worker', type, payload }); } catch {}
}

async function start(streamId) {
  if (starting) return;
  starting = true;
  lastError = null; captureEnded = false;
  try {
    await startInner(streamId);
  } catch (e) {
    // A start that dies halfway leaves the tab captured and silent, so it has to be visible
    // rather than a console line nobody reads.
    lastError = e && e.message ? e.message : String(e);
    window.__error = lastError;
    tellWorker('error', { message: lastError, stage: 'start' });
    stop();
  } finally {
    starting = false;
  }
}

async function startInner(streamId) {
  stop();
  inferMs = []; depthSent = false; droppedBacklog = 0; playhead = -1; lastForward = 0;
  ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
  // an offscreen document's context can start suspended; without this the
  // pipeline runs and plays nothing
  if (ctx.state === 'suspended') { await ctx.resume().catch(() => {}); }
  window.__ctxState = ctx.state;
  try {
    const got = await chrome.storage.local.get('depthFrames');
    depthOverride = got && got.depthFrames ? Math.max(4, Math.min(40, got.depthFrames | 0)) : null;
  } catch { depthOverride = null; }
  await loadModel();
  await ctx.audioWorklet.addModule('worklet.js');
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  const src = ctx.createMediaStreamSource(stream);
  captureNode = src;
  // Chrome can end a tab capture on its own: tab closed, capture revoked, some navigations.
  // Without this the extension sits at ON with nothing to play and no way back but a toggle.
  for (const t of stream.getTracks()) {
    t.addEventListener('ended', () => {
      if (stopping) return;               // our own stop() ends the track too; that is not a hang
      captureEnded = true;
      tellWorker('capture-ended', {});
      stop();
    });
  }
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
  stopping = true;
  try { captureNode && captureNode.disconnect(); } catch {}
  try { enhanceNode && enhanceNode.disconnect(); } catch {}
  try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
  try { ctx && ctx.close(); } catch {}
  captureNode = enhanceNode = stream = ctx = null;
  queue = []; busy = false;
  setTimeout(() => { stopping = false; }, 0);   // the ended events fire synchronously above
}


// Capture-to-file. Same tab capture, no model in the path: the audio goes out as one file the
// desktop app can take. The tab is silent while this runs, because tabCapture diverts its sound.
let rec = null, recChunks = [], recStream = null, recName = null;

async function recordStart(streamId, filename, cacheKey, anchorSeconds) {
  recKey = cacheKey || '';
  recAnchor = typeof anchorSeconds === 'number' ? anchorSeconds : null;
  await recordStop();
  recName = filename || 'voice-left.webm';
  recStream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  // 128 kbps: this file is the separator's input, so it stays well above speech quality and is
  // deleted once the desktop app has used it. Only the finished speech is kept small.
  rec = new MediaRecorder(recStream, { mimeType: mime, audioBitsPerSecond: 128000 });
  recChunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  rec.onstop = () => finishRecording();
  // Chrome can end a tab capture on its own. Save what we have rather than lose the lot.
  recStream.getTracks().forEach((t) => t.addEventListener('ended', () => {
    if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch {} }
  }));
  rec.start(2000);
}

function finishRecording() {
  const type = (rec && rec.mimeType) || 'audio/webm';
  const blob = new Blob(recChunks, { type });
  recChunks = [];
  const bytes = blob.size;
  try { recStream && recStream.getTracks().forEach((t) => t.stop()); } catch {}
  recStream = null; rec = null;
  if (!bytes) { tellWorker('error', { message: 'nothing was recorded', stage: 'record' }); return; }
  // Keep the result for this video, so the next time it is opened it does not have to be done
  // again. Failing to store must never break the save, so it is fire and forget.
  if (recKey && self.VLCache) {
    self.VLCache.put(recKey, blob, { anchorSeconds: recAnchor })
      .then(() => self.VLCache.trim(12)).catch(() => {});
  }
  const url = URL.createObjectURL(blob);
  try {
    chrome.runtime.sendMessage({ target: 'worker', type: 'save-file',
                                 payload: { url, filename: recName, bytes } });
  } catch (e) {}
  // the download reads the blob; keep it alive long enough, then let it go
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch {} }, 120000);
}

async function recordStop() {
  if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch {} }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.target !== 'offscreen') return;
  if (msg.type === 'start') start(msg.streamId);
  if (msg.type === 'stop') stop();
  if (msg.type === 'record-start') {
    recordStart(msg.streamId, msg.filename, msg.cacheKey, msg.anchorSeconds).catch((e) => {
      lastError = 'record: ' + (e && e.message ? e.message : String(e));
      tellWorker('error', { message: lastError, stage: 'record' });
    });
  }
  if (msg.type === 'record-stop') recordStop();
  if (msg.type === 'stats') window.__replyStats && window.__replyStats(lastStats);
  if (msg.type === 'state') {
    const reply = {
      ready: !!window.__ready, ctxState: window.__ctxState || null,
      stats: lastStats, error: lastError, captureEnded, depth: window.__depth || null,
    };
    try { chrome.runtime.sendMessage({ target: 'worker', type: 'state', payload: reply }); } catch {}
  }
});
