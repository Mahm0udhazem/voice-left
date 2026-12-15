// The live demo: the extension's own worklet and model, running in an ordinary page, driven by the
// real audio clock. Press play and the music comes out as it plays; both sides are captured so the
// visitor can compare them afterwards. No extension APIs, nothing uploaded, nothing installed.
const SR = 48000, BINS = 481;
const $ = (id) => document.getElementById(id);
const ASSETS = 'https://github.com/Mahm0udhazem/voice-left/releases/download/demo-assets-1/';
let sess = null, state = null, queue = [], pumping = false;

async function bootModel(status) {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  ort.env.wasm.wasmPaths = ASSETS;
  sess = await ort.InferenceSession.create(ASSETS + 'dpdfnet2_48khz_hr.onnx', { executionProviders: ['wasm'] });
  const init = await (await fetch(ASSETS + 'dpdfnet_state_init.json')).json();
  const st = new Float32Array(init.state_size);
  st.set(init.erb_norm_init, 0);
  st.set(init.spec_norm_init, init.erb_norm_init.length);
  state = new ort.Tensor('float32', st, [init.state_size]);
}

// One model run per frame the worklet asks for, answered on the same port.
async function pump(node, stats) {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length) {
      const d = queue.shift();
      const spec = new Float32Array(BINS * 2);
      for (let i = 0; i < BINS; i++) { spec[2 * i] = d.re[i]; spec[2 * i + 1] = d.im[i]; }
      const t0 = performance.now();
      const r = await sess.run({ spec: new ort.Tensor('float32', spec, [1, 1, BINS, 2]), state_in: state });
      stats.ms.push(performance.now() - t0);
      state.data.set(new Float32Array(r.state_out.data));   // onnxruntime-web reuses its buffers
      const o = r.spec_e.data;
      const re = new Float32Array(BINS), im = new Float32Array(BINS);
      for (let i = 0; i < BINS; i++) { re[i] = o[2 * i]; im[i] = o[2 * i + 1]; }
      node.port.postMessage({ seq: d.seq, re, im });
      // tell the worklet once, after it has seen real numbers, how far ahead of the playhead to run
      if (stats.ms.length === 40 && !stats.depthSent) {
        stats.depthSent = true;
        const s = stats.ms.slice().sort((a, b) => a - b);
        const p95 = s[Math.floor(s.length * 0.95)] || s[s.length - 1];
        node.port.postMessage({ depth: Math.max(4, Math.min(40, Math.ceil((p95 * 2.5) / 10) + 4)) });
      }
    }
  } finally { pumping = false; }
}

async function play() {
  const btn = $('go'), status = $('status');
  btn.disabled = true;
  status.className = 'status';
  try {
    if (!sess) {
      status.textContent = $('lang').dataset.lang === 'ar'
        ? 'بننزّل الموديل، حوالي ٢٦ ميجا مرة واحدة وبعدها بيتخزن...'
        : 'Loading the model, about 26 MB once, then it is cached...';
      await bootModel(status);
    }
    const buf = await (await fetch('demo/sample.wav')).arrayBuffer();
    const ac = new AudioContext({ sampleRate: SR });
    await ac.audioWorklet.addModule('demo/worklet.js');
    const node = new AudioWorkletNode(ac, 'enhance', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    const decoded = await ac.decodeAudioData(buf.slice(0));
    const src = ac.createBufferSource();
    src.buffer = decoded;
    const outStream = ac.createMediaStreamDestination();
    src.connect(node);
    node.connect(ac.destination);
    node.connect(outStream);
    const rec = new MediaRecorder(outStream.stream, { mimeType: 'audio/webm' });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };

    const stats = { ms: [] };
    node.port.onmessage = (e) => {
      const d = e.data;
      if (d && d.re) { queue.push(d); pump(node, stats).catch(() => {}); }
    };

    status.textContent = $('lang').dataset.lang === 'ar'
      ? 'شغّال. الموسيقى بتطلع وهي بتشتغل.'
      : 'Playing. The music is coming out as it plays.';
    rec.start();
    src.start();
    await new Promise((r) => setTimeout(r, (decoded.duration + 1.5) * 1000));
    rec.stop();
    src.stop();
    await new Promise((r) => { rec.onstop = r; });
    $('audio-after').src = URL.createObjectURL(new Blob(chunks, { type: 'audio/webm' }));
    $('audio-before').src = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    const s = stats.ms.slice().sort((a, b) => a - b);
    const p95 = s.length ? s[Math.floor(s.length * 0.95)] : 0;
    const slow = p95 > 9.5;
    status.className = 'status ' + (slow ? 'slow' : 'good');
    const ar = $('lang').dataset.lang === 'ar';
    status.textContent = slow
      ? (ar ? `الجهاز ده مش لاحق: ${p95.toFixed(1)} مللي شغل لكل ١٠ مللي صوت، فالنتيجة هتقطّع. البرنامج بيقول كده بدل ما يدّعي غير كده.`
            : `This machine could not keep up: ${p95.toFixed(1)} ms of work for every 10 ms of sound, so the result will stutter. The program says so rather than pretending.`)
      : (ar ? `خلص: ${p95.toFixed(1)} مللي شغل لكل ١٠ مللي صوت. شغّل الاتنين وقارن.`
            : `Done: ${p95.toFixed(1)} ms of work for every 10 ms of sound. Play both and compare.`);
    await ac.close();
  } catch (e) {
    status.className = 'status slow';
    status.textContent = 'The demo could not run here: ' + (e && e.message ? e.message : String(e));
  } finally { btn.disabled = false; }
}

$('go').addEventListener('click', play);
