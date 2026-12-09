// 48 kHz mono float in, 24 kHz 16-bit PCM WAV out.
//
// The result of the audio-only path is a sound file he opens by double-clicking it, so it is
// the one format every desktop plays with nothing installed. Speech is the only thing left in
// the signal after the model, so 24 kHz halves the file and costs nothing he can hear.
import fs from 'node:fs';

export function writeWav(path, pcm, rate = 24000, srcRate = 48000) {
  const down = Math.max(1, Math.round(srcRate / rate));
  const n = Math.floor(pcm.length / down);
  const taps = 33, fc = 0.45 / down;                 // cutoff relative to the source rate
  const h = new Float32Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const m = i - (taps - 1) / 2;
    const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1));   // Hamming
    h[i] = sinc * w;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;

  const out = Buffer.alloc(44 + n * 2);
  const byteRate = rate * 2;
  out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVE', 8);
  out.write('fmt ', 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(byteRate, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(n * 2, 40);
  let o = 44;
  const half = (taps - 1) / 2;
  for (let k = 0; k < n; k++) {
    const c = k * down;
    let acc = 0;
    for (let i = 0; i < taps; i++) {
      const j = c + i - half;
      if (j >= 0 && j < pcm.length) acc += pcm[j] * h[i];
    }
    const v = acc > 1 ? 1 : acc < -1 ? -1 : acc;
    out.writeInt16LE(Math.round(v * 32767), o);
    o += 2;
  }
  fs.writeFileSync(path, out);
  return { path, seconds: n / rate, bytes: out.length };
}
