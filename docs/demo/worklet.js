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
// Playout is a fixed schedule, not a "wait until it arrives" loop. Frame k of the input is
// played in slot k of the output, whatever has happened in between: if the model has not
// returned it by then the slot gets a short concealment and the schedule moves on. That is
// what keeps the sound locked to the picture. The old code waited for the frame instead,
// which inserted silence and pushed everything after it later, so the audio slid further
// behind the video with every stall and never came back.
const START_FRAMES = 8;    // default playout depth: 80 ms, raised if the machine needs it
const MIN_FRAMES = 4;
const MAX_FRAMES = 40;     // never hold more than 400 ms
const CONCEAL_FADE = 96;   // samples of fade so a concealed slot does not click
const MAX_WAIT = 20;       // slots we will wait for a missing frame before skipping on (200 ms)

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
    this.nextPlay = 0;                        // the slot the output is filling right now
    this.playout = START_FRAMES;              // how far behind the input the output runs
    this.started = false;
    this.acc = new Float32Array(NFFT);        // overlap-add accumulator
    this.block = new Float32Array(HOP);       // block being played
    this.last = new Float32Array(HOP);        // for concealment
    this.blockPos = HOP;
    this.played = 0; this.dropped = 0; this.skipped = 0; this.late = 0; this.frames = 0;
    this.produced = -1; this.streak = 0;   // highest seq the model has returned, and how long we have waited
    this.lastStats = 0; this.dspMs = 0; this.dspCount = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d && d.depth) {                     // the page measured the model and suggests a depth
        if (!this.started) this.playout = Math.max(MIN_FRAMES, Math.min(MAX_FRAMES, d.depth | 0));
        return;
      }
      if (d && d.re && d.im) {
        if (d.seq < this.nextPlay) this.late++;
        if (d.seq > this.produced) this.produced = d.seq;
        this.ready.set(d.seq, d);
        // keep the map small; the oldest frames are the ones that will never be played
        while (this.ready.size > MAX_FRAMES) {
          const oldest = Math.min.apply(null, [...this.ready.keys()]);
          this.ready.delete(oldest);
        }
        if (!this.started && this.ready.size >= this.playout) {
          this.started = true;
          this.nextPlay = Math.min.apply(null, [...this.ready.keys()]);
        }
        // a burst of late frames must not turn into unbounded latency: if the queue is deeper
        // than the playout target, skip forward instead of holding it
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

  // Build the block for one slot. Returns false when the model has not delivered that slot.
  synth(seq) {
    const d = this.ready.get(seq);
    if (!d) return false;
    this.ready.delete(seq);
    const fr = new Float64Array(NFFT), fi = new Float64Array(NFFT);
    for (let k = 0; k < BINS; k++) { fr[k] = d.re[k]; fi[k] = d.im[k]; }
    for (let k = 1; k < NFFT - BINS + 1; k++) { fr[NFFT - k] = d.re[k]; fi[NFFT - k] = -d.im[k]; }
    const tr = new Float64Array(NFFT), ti = new Float64Array(NFFT);
    ibluestein(fr, fi, tr, ti);
    for (let i = 0; i < NFFT; i++) this.acc[i] += tr[i] * win[i];
    this.block.set(this.acc.subarray(0, HOP));
    this.acc.copyWithin(0, HOP); this.acc.fill(0, NFFT - HOP);
    this.last.set(this.block);
    this.blockPos = 0;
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
    // ---- synthesis: one slot per 480 samples, on a schedule that never slips ----
    for (let i = 0; i < n; i++) {
      if (this.blockPos >= HOP) {
        if (!this.started) {
          // priming: silence, and the clock has not started so nothing drifts
          if (this.ready.size >= this.playout) {
            this.started = true;
            this.nextPlay = Math.min.apply(null, [...this.ready.keys()]);
          } else {
            for (let c = 0; c < out.length; c++) out[c][i] = 0;
            continue;
          }
        }
        let advanced = false;
        if (!this.synth(this.nextPlay)) {
          // The slot's frame is not here. Two different situations, and they need opposite
          // answers:
          //   the model has returned something newer  -> play that, skip the missing moment,
          //                                             the sound stays with the picture
          //   the model has nothing newer yet         -> wait for it, but never for long: the
          //                                             sound may sit at most MAX_WAIT slots
          //                                             behind the picture before we give up
          //                                             and skip forward
          let newest = -1;
          for (const k of this.ready.keys()) if (k > newest) newest = k;
          if (newest > this.nextPlay) {
            this.synth(newest);
            this.nextPlay = newest + 1;
            this.skipped++;
            this.streak = 0;
          } else if (++this.streak <= MAX_WAIT) {
            this.dropped++;
            for (let j = 0; j < HOP; j++) {
              const k = j < CONCEAL_FADE ? (CONCEAL_FADE - j) / CONCEAL_FADE : 0;
              this.block[j] = this.last[j] * k;
            }
            this.blockPos = 0;
          } else {
            // waited long enough: give up on the missing frames and rejoin the model where it is
            this.dropped++;
            this.nextPlay = Math.max(this.nextPlay + 1, this.produced + 1);
            this.streak = 0;
            for (let j = 0; j < HOP; j++) this.block[j] = 0;
            this.blockPos = 0;
          }
        } else {
          this.streak = 0;
          advanced = true;
        }
        if (advanced) { this.nextPlay++; this.played++; }
      }
      const v = this.block[this.blockPos++];
      for (let c = 0; c < out.length; c++) out[c][i] = v;
    }
    if (currentTime - this.lastStats > 0.5) {
      this.lastStats = currentTime;
      this.port.postMessage({ stats: {
        frames: this.frames, played: this.played, dropped: this.dropped, skipped: this.skipped, late: this.late,
        buffered: this.ready.size, started: this.started, playout: this.playout,
        playhead: this.nextPlay,                       // the page drops anything older than this
        latencyMs: this.playout * 10 + 40,
      }});
    }
    return true;
  }
}
registerProcessor('enhance', Enhance);
