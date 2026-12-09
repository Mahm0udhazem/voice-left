// Enhance: 48 kHz, 960-point STFT with 480-sample hop, DPDFNet2 48k HR in the
// offscreen document via onnxruntime-web.
//
// Why the audio thread does the transforms: the model runs in the offscreen
// page (AudioWorklet cannot load WASM from a URL). The worklet does analysis
// and synthesis itself and only ships 481 complex bins per 10 ms frame over
// the port, which measured 0.17 ms p50 earlier. The two sides then run in
// parallel: FFT on the audio thread, inference on the page.
//
// Delay: the model emits its enhanced spectrum 4 frames behind the input frame
// it belongs to (2 frames of mask buffer + 2 frames of deep-filter lookahead,
// measured, not read off a diagram). The playhead therefore waits for a
// buffer of frames before it starts, and every frame it plays is a frame the
// model has already returned. Whatever the buffer is set to is real latency:
// it is counted and reported, not hidden.

const NFFT = 960, HOP = 480, BINS = 481, NB_DF = 96;
const START_FRAMES = 6;   // 60 ms of jitter buffer on top of the model's 40 ms

// ---- 960-point DFT by Bluestein (960 = 2^6 * 15, so no radix-2) ----
const M = 2048;
const chirpR = new Float64Array(NFFT), chirpI = new Float64Array(NFFT);
for (let n = 0; n < NFFT; n++) {
  const a = Math.PI * ((n * n) % (2 * NFFT)) / NFFT;
  chirpR[n] = Math.cos(a); chirpI[n] = Math.sin(a);
}
const kr = new Float64Array(M), ki = new Float64Array(M);
for (let n = 0; n < NFFT; n++) {
  kr[n] = chirpR[n]; ki[n] = chirpI[n];
  if (n) { kr[M - n] = chirpR[n]; ki[M - n] = chirpI[n]; }
}
fft(kr, ki);   // kernel spectrum, computed once

function fft(re, im) {                     // in place, radix-2, length a power of 2
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const ur = re[i + k], ui = im[i + k];
        const xr = re[i + k + half], xi = im[i + k + half];
        const vr = xr * cr - xi * ci, vi = xr * ci + xi * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + half] = ur - vr; im[i + k + half] = ui - vi;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}
function ifft(re, im) {
  for (let i = 0; i < re.length; i++) im[i] = -im[i];
  fft(re, im);
  const n = re.length;
  for (let i = 0; i < n; i++) { re[i] /= n; im[i] = -im[i] / n; }
}

const ar = new Float64Array(M), ai = new Float64Array(M);
function bluestein(xr, xi, outR, outI) {   // DFT of a length-NFFT complex signal
  ar.fill(0); ai.fill(0);
  for (let n = 0; n < NFFT; n++) {
    outR[n] = xr[n] * chirpR[n] + xi[n] * chirpI[n];
    outI[n] = xi[n] * chirpR[n] - xr[n] * chirpI[n];
    ar[n] = outR[n]; ai[n] = outI[n];
  }
  fft(ar, ai);
  for (let i = 0; i < M; i++) {
    const r = ar[i] * kr[i] - ai[i] * ki[i];
    const q = ar[i] * ki[i] + ai[i] * kr[i];
    ar[i] = r; ai[i] = q;
  }
  ifft(ar, ai);
  for (let k = 0; k < NFFT; k++) {
    const cr = ar[k], ci = ai[k];
    outR[k] = cr * chirpR[k] + ci * chirpI[k];
    outI[k] = ci * chirpR[k] - cr * chirpI[k];
  }
}
const xr = new Float64Array(NFFT), xi = new Float64Array(NFFT);
const soR = new Float64Array(NFFT), soI = new Float64Array(NFFT);
function ibluestein(inR, inI, outR, outI) { // inverse DFT, real part is the signal
  for (let n = 0; n < NFFT; n++) { xr[n] = inR[n]; xi[n] = -inI[n]; }
  bluestein(xr, xi, outR, outI);
  for (let n = 0; n < NFFT; n++) { outR[n] /= NFFT; outI[n] = -outI[n] / NFFT; }
}

// Vorbis window, the one DPDFNet was trained on.
const win = new Float32Array(NFFT);
for (let i = 0; i < NFFT; i++) {
  win[i] = Math.sin(0.5 * Math.PI * Math.sin(0.5 * Math.PI * (i + 0.5) / HOP) ** 2);
}

class Enhance extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frameBuf = new Float32Array(NFFT);   // last 960 input samples (mono)
    this.pend = new Float32Array(HOP);
    this.pendFill = 0;
    this.seq = 0;                             // next frame to send
    this.ready = new Map();                   // seq -> {re, im}
    this.nextPlay = 0;
    this.started = false;
    this.acc = new Float32Array(NFFT);        // overlap-add accumulator
    this.block = new Float32Array(HOP);       // block being played
    this.blockPos = HOP;
    this.underruns = 0; this.frames = 0; this.lastStats = 0;
    this.dspMs = 0; this.dspCount = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d && d.re && d.im) {
        this.ready.set(d.seq, d);
        if (!this.started && this.ready.size >= START_FRAMES) {
          this.started = true;
          this.nextPlay = Math.min.apply(null, [...this.ready.keys()]);
        }
      }
    };
  }

  send(frame) {
    const re = new Float32Array(BINS), im = new Float32Array(BINS);
    for (let i = 0; i < NFFT; i++) { xr[i] = frame[i] * win[i]; xi[i] = 0; }
    bluestein(xr, xi, soR, soI);
    for (let k = 0; k < BINS; k++) { re[k] = soR[k]; im[k] = soI[k]; }
    this.port.postMessage({ seq: this.seq++, re, im }, [re.buffer, im.buffer]);
    this.frames++;
  }

  synth() {
    const d = this.ready.get(this.nextPlay);
    if (!d) return false;
    this.ready.delete(this.nextPlay);
    const fr = new Float64Array(NFFT), fi = new Float64Array(NFFT);
    for (let k = 0; k < BINS; k++) { fr[k] = d.re[k]; fi[k] = d.im[k]; }
    for (let k = 1; k < NFFT - BINS + 1; k++) { fr[NFFT - k] = d.re[k]; fi[NFFT - k] = -d.im[k]; }
    const tr = new Float64Array(NFFT), ti = new Float64Array(NFFT);
    ibluestein(fr, fi, tr, ti);
    for (let i = 0; i < NFFT; i++) this.acc[i] += tr[i] * win[i];
    this.block.set(this.acc.subarray(0, HOP));
    this.acc.copyWithin(0, HOP); this.acc.fill(0, NFFT - HOP);
    this.blockPos = 0;
    this.nextPlay++;
    return true;
  }

  process(inputs, outputs) {
    const input = inputs[0], out = outputs[0];
    const n = out[0].length;
    // ---- analysis: mono downmix, 480-sample frames ----
    for (let i = 0; i < n; i++) {
      let v = 0;
      if (input && input.length) {
        v = input.length > 1 ? 0.5 * (input[0][i] + input[1][i]) : input[0][i];
      }
      this.pend[this.pendFill++] = v;
      if (this.pendFill === HOP) {
        this.frameBuf.copyWithin(0, HOP);
        this.frameBuf.set(this.pend, NFFT - HOP);
        this.send(this.frameBuf);
        this.pendFill = 0;
      }
    }
    // ---- synthesis: play what the model has returned, silence when it has not ----
    for (let i = 0; i < n; i++) {
      if (this.blockPos >= HOP) {
        if (!this.started || !this.synth()) {
          this.underruns++;
          for (let c = 0; c < out.length; c++) out[c][i] = 0;
          continue;
        }
      }
      const v = this.block[this.blockPos++];
      for (let c = 0; c < out.length; c++) out[c][i] = v;
    }
    if (currentTime - this.lastStats > 0.5) {
      this.lastStats = currentTime;
      this.port.postMessage({ stats: {
        frames: this.frames, played: this.nextPlay, underruns: this.underruns,
        buffered: this.ready.size, started: this.started,
        latencyMs: START_FRAMES * 10 + 40,
      }});
    }
    return true;
  }
}
registerProcessor('enhance', Enhance);
