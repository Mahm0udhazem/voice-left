#!/usr/bin/env node
// Voice Left desktop: take the music out of a local video file.
//
// The DSP is the same code the extension runs. worklet.js is loaded with the
// AudioWorklet globals shimmed, so the STFT, the model loop and the overlap-add
// are byte-identical to what the browser executes.
//
// Two ways in and out:
//   runModel()      pure: mono 48 kHz Float32Array in, processed Float32Array out.
//                   Used by the app's engine path, where Chromium decodes and encodes.
//   processFile()   convenience for the command line and for tests: ffmpeg reads the
//                   file and writes the result. Needs ffmpeg on PATH.
//
//   node desktop/core/process-file.mjs in.mp4 out.mp4

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { ort, kind } from './ort.mjs';
import { repetSim } from './repet.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
export const SR = 48000;
const QUANTUM = 128, BINS = 481;

function ffmpegPath() {
  return process.env.FFMPEG || 'ffmpeg';
}

// ---- the worklet, hosted outside a browser ------------------------------
async function loadWorklet(workletFile) {
  const queue = [];
  let Proc = null;
  globalThis.sampleRate = SR;
  globalThis.currentTime = 0;
  globalThis.AudioWorkletProcessor = class {
    constructor() {
      this.port = { onmessage: null, postMessage: (m) => { if (m && m.re) queue.push(m); } };
    }
  };
  globalThis.registerProcessor = (_n, cls) => { Proc = cls; };
  vm.runInThisContext(fs.readFileSync(workletFile, 'utf8'), { filename: workletFile });
  if (!Proc) throw new Error('worklet.js did not register a processor');
  return { proc: new Proc(), queue };
}

async function makeSession(modelFile, stateFile) {
  // The provider name is not the same on both runtimes: the native build has no wasm backend at
  // all, and asking it for one is what produced "no available backend found" on the first run.
  let opts;
  if (kind === 'wasm') {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
    if (!ort.env.wasm.wasmPaths) ort.env.wasm.wasmPaths = path.join(ROOT, 'vendor') + path.sep;
    opts = { executionProviders: ['wasm'] };
  } else {
    opts = { executionProviders: ['cpu'], intraOpNumThreads: 1, interOpNumThreads: 1 };
  }
  const sess = await ort.InferenceSession.create(modelFile, opts);
  const init = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const st = new Float32Array(init.state_size);
  st.set(init.erb_norm_init, 0);
  st.set(init.spec_norm_init, init.erb_norm_init.length);
  return { sess, state: new ort.Tensor('float32', st, [init.state_size]) };
}

/**
 * Run the model over mono 48 kHz audio and give the processed audio back.
 * @param {Float32Array} pcm
 * @returns {Promise<{pcm: Float32Array, seconds: number, wall: number, frames: number, modelMsPerFrame: number}>}
 */
export async function runModel(pcm, { onProgress = () => {}, shouldStop = () => false, modelDir, workletDir, vendorDir } = {}) {
  const models = modelDir || path.join(ROOT, 'models');
  const ext = workletDir || path.join(ROOT, 'extension');
  if (vendorDir && kind === 'wasm') ort.env.wasm.wasmPaths = path.join(vendorDir) + path.sep;
  const { proc, queue } = await loadWorklet(path.join(ext, 'worklet.js'));
  const { sess, state } = await makeSession(
    path.join(models, 'dpdfnet2_48khz_hr.onnx'),
    path.join(models, 'dpdfnet_state_init.json'),
  );

  const total = pcm.length + 40 * QUANTUM;                 // 40 quanta of silence to flush the tail
  const out = new Float32Array(total);
  const L = new Float32Array(QUANTUM), R = new Float32Array(QUANTUM);
  const outL = new Float32Array(QUANTUM), outR = new Float32Array(QUANTUM);
  let written = 0, frames = 0, modelMs = 0;
  const t0 = Date.now();

  async function quantum() {
    const o = [outL, outR];
    proc.process([[L, R]], [o]);
    while (queue.length) {
      const d = queue.shift();
      const spec = new Float32Array(BINS * 2);
      for (let i = 0; i < BINS; i++) { spec[2 * i] = d.re[i]; spec[2 * i + 1] = d.im[i]; }
      const ts = performance.now();
      const r = await sess.run({ spec: new ort.Tensor('float32', spec, [1, 1, BINS, 2]), state_in: state });
      modelMs += performance.now() - ts;
      frames++;
      state.data.set(new Float32Array(r.state_out.data));   // ORT reuses its output buffers
      const src = r.spec_e.data;
      const re = new Float32Array(BINS), im = new Float32Array(BINS);
      for (let i = 0; i < BINS; i++) { re[i] = src[2 * i]; im[i] = src[2 * i + 1]; }
      proc.port.onmessage({ data: { seq: d.seq, re, im } });
    }
    out.set(outL.subarray(0, Math.min(QUANTUM, total - written)), written);
    written += QUANTUM;
    globalThis.currentTime += QUANTUM / SR;
    if (written % (SR * 5) < QUANTUM) onProgress(Math.min(written / SR, pcm.length / SR), pcm.length / SR);
  }

  for (let off = 0; off < pcm.length; off += QUANTUM) {
    if (shouldStop()) { const e = new Error('cancelled'); e.code = 'cancelled'; throw e; }
    for (let i = 0; i < QUANTUM; i++) { const v = off + i < pcm.length ? pcm[off + i] : 0; L[i] = v; R[i] = v; }
    await quantum();
  }
  for (let k = 0; k < 40; k++) {
    if (shouldStop()) { const e = new Error('cancelled'); e.code = 'cancelled'; throw e; }
    L.fill(0); R.fill(0); await quantum();
  }

  const wall = (Date.now() - t0) / 1000;
  return {
    pcm: out.subarray(0, Math.min(written, total)),
    seconds: pcm.length / SR, wall, frames,
    modelMsPerFrame: modelMs / Math.max(1, frames),
  };
}

/**
 * The light path: no model, no download, nothing to install. Same shape of answer as runModel so
 * the caller does not care which one ran.
 * @param {Float32Array} pcm mono 48 kHz
 * @returns {{pcm: Float32Array, seconds: number, wall: number, frames: number, modelMsPerFrame: number, separator: string}}
 */
export function runRepet(pcm, { onProgress = () => {}, sliceSeconds = 5, contextSeconds = 3 } = {}) {
  const t0 = Date.now();
  const out = repetSim(pcm, { sliceSeconds, contextSeconds, onProgress });
  return {
    pcm: out, seconds: pcm.length / SR, wall: (Date.now() - t0) / 1000,
    frames: 0, modelMsPerFrame: 0, separator: 'repet',
  };
}

/** ffmpeg reads the file, ffmpeg writes the result. The command-line path. */
export async function processFile(input, output, { onProgress = () => {}, modelDir, workletDir, vendorDir } = {}) {
  const chunks = [];
  const decode = spawn(ffmpegPath(), ['-v', 'error', '-i', input, '-map', '0:a:0',
    '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let decodeErr = '';
  decode.stderr.on('data', (d) => { decodeErr += d.toString(); });
  // Attach the close handler before reading: a 20 s clip is 3.8 MB, far more than a pipe
  // buffer, so waiting for the process to exit before draining its stdout deadlocks.
  const decoded = new Promise((res, rej) => decode.on('close', (c) => (c === 0 ? res() : rej(new Error('ffmpeg could not read the audio: ' + decodeErr.slice(0, 300))))));
  for await (const c of decode.stdout) chunks.push(c);
  await decoded;
  const buf = Buffer.concat(chunks);
  const pcm = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

  const separator = (process.env.VOICE_LEFT_SEPARATOR || 'model').toLowerCase();
  const slice = Number(process.env.VOICE_LEFT_SLICE_SECONDS || 0);
  const r = separator === 'repet'
    ? runRepet(pcm, { onProgress, ...(slice > 0 ? { sliceSeconds: slice } : {}) })
    : await runModel(pcm, { onProgress, modelDir, workletDir, vendorDir });

  const encode = spawn(ffmpegPath(), ['-v', 'error', '-y', '-i', input, '-f', 'f32le',
    '-ar', String(SR), '-ac', '1', '-i', '-', '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output],
    { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  let encodeErr = '';
  encode.stderr.on('data', (d) => { encodeErr += d.toString(); });
  const done = new Promise((res, rej) => encode.on('close', (c) => (c === 0 ? res() : rej(new Error('ffmpeg mux failed: ' + encodeErr.slice(0, 400))))));
  encode.stdin.end(Buffer.from(r.pcm.buffer, r.pcm.byteOffset, r.pcm.byteLength));
  await done;
  return { seconds: r.seconds, wall: r.wall + 0, modelMsPerFrame: r.modelMsPerFrame, frames: r.frames, realtime: r.wall / r.seconds, separator: r.separator || 'model' };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) { console.error('usage: process-file.mjs in.mp4 out.mp4'); process.exit(2); }
  const r = await processFile(input, output, {
    onProgress: (s) => process.stderr.write(`\r${s.toFixed(0)} s of audio`),
  });
  console.log(JSON.stringify({ ...r, out: output }, null, 1));
}
