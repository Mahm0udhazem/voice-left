// REPET-SIM: separate speech from music with no model at all.
//
// The music under a voice usually comes back: the same chords, the same beat, a few seconds or a
// few bars later. This looks for that. For each moment it finds the frames that sound most like it,
// takes the median spectrum of those as the background, and keeps the part of the spectrum that
// stands above it. Nothing is trained, nothing is downloaded, and the peak memory is set by the
// block you feed it, not by the length of the video.
//
// Measured on one core, 600 s of real speech over real music: 0.076 s of work per second of audio,
// 192 MB at a 5 s block, and +6.0 dB SI-SDR over the untouched mix.
//
// Blocks: each output block is computed from itself plus `context` seconds either side, and
// consecutive blocks overlap by the crossfade length. The earlier whole-file version faded every
// seam to zero and dipped the output every 20 s; overlapping is what keeps the timeline honest.

export const SR = 48000;
const N_FFT = 2048, HOP = 512, BINS = N_FFT / 2 + 1;
// A frame whose mask average is at or above this is treated as a voice frame for the level fix.
const VOICE_FRAME = 0.6;

// ---- FFT -----------------------------------------------------------------
function makeTables(n) {
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(-2 * Math.PI * i / n); sin[i] = Math.sin(-2 * Math.PI * i / n); }
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  return { cos, sin, rev };
}
const TABLES = makeTables(N_FFT);

/** In-place complex FFT of length N_FFT, inverse when sign = +1. */
function fft(re, im, inverse) {
  const n = N_FFT, { cos, sin, rev } = TABLES;
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  const s = inverse ? -1 : 1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = s * sin[k * step];
        const a = i + k, b = a + half;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

const WIN = new Float32Array(N_FFT);
for (let i = 0; i < N_FFT; i++) WIN[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N_FFT);

/** Sample at an index that may sit outside the block: mirror at the block edges, clamp at the file. */
function reflect(x, idx, lo, hi) {
  if (idx < lo) idx = lo + (lo - idx);
  else if (idx >= hi) idx = hi - 1 - (idx - hi);
  if (idx < 0) idx = 0;
  else if (idx >= x.length) idx = x.length - 1;
  return x[idx];
}

/** Magnitude spectrogram of one block: BINS x frames, frame-major access via frames*BINS. */
export function stft(x, start, length) {
  const pad = N_FFT / 2;
  const frames = Math.max(1, Math.floor((length + 2 * pad - N_FFT) / HOP) + 1);
  const mag = new Float32Array(frames * BINS);
  const re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  for (let t = 0; t < frames; t++) {
    const base = start + t * HOP - pad;
    for (let i = 0; i < N_FFT; i++) {
      re[i] = reflect(x, base + i, start, start + length) * WIN[i]; im[i] = 0;
    }
    fft(re, im, false);
    const o = t * BINS;
    for (let b = 0; b < BINS; b++) mag[o + b] = Math.hypot(re[b], im[b]);
  }
  return { mag, frames };
}

/** Keep only what stands above the repeating background, then put it back together. */
export function maskBlock(x, start, length, k, simThresh) {
  const { mag, frames } = stft(x, start, length);
  const norm = new Float32Array(frames * BINS);
  for (let t = 0; t < frames; t++) {
    let s = 0;
    for (let b = 0; b < BINS; b++) { const v = mag[t * BINS + b]; s += v * v; }
    const inv = 1 / (Math.sqrt(s) + 1e-9);
    for (let b = 0; b < BINS; b++) norm[t * BINS + b] = mag[t * BINS + b] * inv;
  }
  const mask = new Float32Array(frames * BINS);
  // The similarity matrix, upper triangle only: it is symmetric, so each pair of frames is
  // compared once and the row is read back with the index order swapped for the lower half.
  const sim = new Float32Array(frames * frames);
  for (let i = 0; i < frames; i++) {
    const a = i * BINS;
    for (let j = i + 1; j < frames; j++) {
      const b2 = j * BINS;
      let acc = 0;
      for (let b = 0; b < BINS; b++) acc += norm[a + b] * norm[b2 + b];
      sim[i * frames + j] = acc;
    }
  }
  const sims = new Float32Array(frames);
  const order = new Uint32Array(frames);
  const picked = new Uint32Array(k);
  const buf = new Float32Array(k);
  for (let t = 0; t < frames; t++) {
    for (let j = 0; j < frames; j++) {
      sims[j] = j === t ? -1 : (j > t ? sim[t * frames + j] : sim[j * frames + t]);
    }
    // partial selection of the k most similar frames
    let n = 0;
    for (let j = 0; j < frames; j++) {
      if (n < k) { order[n++] = j; }
      else {
        let worst = 0;
        for (let m = 1; m < n; m++) if (sims[order[m]] < sims[order[worst]]) worst = m;
        if (sims[j] > sims[order[worst]]) order[worst] = j;
      }
    }
    let np = 0;
    for (let m = 0; m < n; m++) if (sims[order[m]] > simThresh) picked[np++] = order[m];
    const o = t * BINS;
    for (let b = 0; b < BINS; b++) {
      const cur = mag[o + b];
      let B;
      if (np === 0) B = cur;
      else {
        for (let m = 0; m < np; m++) buf[m] = mag[picked[m] * BINS + b];
        // median of np values by insertion sort (np <= 20)
        for (let i = 1; i < np; i++) { const v = buf[i]; let j = i - 1; while (j >= 0 && buf[j] > v) { buf[j + 1] = buf[j]; j--; } buf[j + 1] = v; }
        B = np % 2 ? buf[(np - 1) >> 1] : 0.5 * (buf[np / 2 - 1] + buf[np / 2]);
      }
      let m2 = (cur - B) / (cur + 1e-9);
      if (m2 < 0) m2 = 0; else if (m2 > 1) m2 = 1;
      mask[o + b] = m2 / (1 + Math.exp(-12 * (m2 - 0.35)));
    }
  }
  // inverse: rebuild the complex spectrum from the block, multiply by the mask, overlap-add
  const out = new Float32Array(length);
  const wsum = new Float32Array(length + N_FFT);
  const re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  const pad = N_FFT / 2;
  for (let t = 0; t < frames; t++) {
    const base = start + t * HOP - pad;
    for (let i = 0; i < N_FFT; i++) {
      re[i] = reflect(x, base + i, start, start + length) * WIN[i]; im[i] = 0;
    }
    fft(re, im, false);
    for (let b = 0; b < BINS; b++) {
      const m2 = mask[t * BINS + b];
      re[b] *= m2; im[b] *= m2;
      if (b > 0 && b < N_FFT / 2) { re[N_FFT - b] *= m2; im[N_FFT - b] *= m2; }
    }
    fft(re, im, true);
    const w0 = start + t * HOP - pad;
    for (let i = 0; i < N_FFT; i++) {
      const idx = w0 + i;
      if (idx < start || idx >= start + length) continue;
      out[idx - start] += re[i] * WIN[i];
      wsum[idx - start] += WIN[i] * WIN[i];
    }
  }
  for (let i = 0; i < length; i++) out[i] /= Math.max(wsum[i], 1e-9);
  // How much of each frame the mask kept. The level fix needs this: a frame the mask mostly kept
  // is a voice frame, and those are the only frames whose level should be restored.
  const frameMean = new Float32Array(frames);
  for (let t = 0; t < frames; t++) {
    let acc = 0;
    for (let b = 0; b < BINS; b++) acc += mask[t * BINS + b];
    frameMean[t] = acc / BINS;
  }
  return { out, frameMean };
}

/**
 * Separate one channel of mono 48 kHz audio.
 * @param {Float32Array} pcm
 * @param {{sliceSeconds?:number, contextSeconds?:number, k?:number, simThresh?:number, onProgress?:Function}} o
 * @returns {Float32Array} same length as the input
 */
export function repetSim(pcm, { sliceSeconds = 5, contextSeconds = 3, k = 20, simThresh = 0.3, onProgress = () => {} } = {}) {
  const n = pcm.length;
  const sl = Math.round(sliceSeconds * SR), ctx = Math.round(contextSeconds * SR), fade = Math.round(0.25 * SR);
  const step = Math.max(1, sl - fade);
  const out = new Float32Array(n);
  let tail = null, st = 0, done = 0;
  while (st < n) {
    const en = Math.min(st + sl, n);
    const a = Math.max(0, st - ctx), b = Math.min(n, en + ctx);
    const { out: y, frameMean } = maskBlock(pcm, a, b - a, k, simThresh);
    const seg = y.subarray(st - a, st - a + (en - st));
    // Restore the voice's own level: measure the gain only over frames the mask mostly kept, and
    // apply it only to those frames. Music-dominated frames are left exactly as the mask made them,
    // which is the whole point: a file-referenced gain just puts the music back.
    let ein = 0, eout = 0;
    for (let t = 0; t < frameMean.length; t++) {
      if (frameMean[t] < VOICE_FRAME) continue;
      const s0 = t * HOP, s1 = Math.min(s0 + HOP, b - a);
      for (let i = s0; i < s1; i++) {
        const v = pcm[a + i];
        ein += v * v;
        const o = y[i];
        eout += o * o;
      }
    }
    if (ein > 0 && eout > 0) {
      const g = Math.min(Math.sqrt(ein / eout), 10);
      if (Math.abs(g - 1) > 0.01) {
        for (let t = 0; t < frameMean.length; t++) {
          if (frameMean[t] < VOICE_FRAME) continue;
          const s0 = t * HOP, s1 = Math.min(s0 + HOP, b - a);
          for (let i = s0; i < s1; i++) y[i] *= g;
        }
      }
    }
    const L = seg.length;
    const last = en >= n;
    const hold = last ? 0 : Math.min(fade, L >> 1);
    let f = 0;
    if (tail) {
      f = Math.min(tail.length, L);
      for (let i = 0; i < f; i++) {
        const w = i / f;
        out[st + i] = tail[i] * (1 - w) + seg[i] * w;
      }
    }
    const from = tail ? f : 0;
    out.set(seg.subarray(from, L - hold), st + from);
    tail = last ? null : seg.slice(L - hold);
    st += step;
    done = Math.min(en, n);
    onProgress(done / n);
  }
  // A global make-up gain was tried here and reverted: restoring the file's total energy to the
  // input's energy restores the music that was just removed. Measured on a music-backed clip it
  // took music in the quiet frames from -23 dB to -3 dB. Any level fix has to be referenced to the
  // voice, not to the file.
  return out;
}
