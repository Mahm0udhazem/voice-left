// The path with no ffmpeg anywhere: the engine inside the app reads the audio, the model
// cleans it, the engine encodes Opus, and core/opus.mjs writes the file with the original
// video samples copied through.
//
// `media` is supplied by main.js and is the hidden renderer window: it is the only place
// Chromium's decoders and WebCodecs exist.
import { runModel } from './process-file.mjs';
import { muxOpus } from './opus.mjs';

export async function processWithEngine({ input, output, media, onProgress = () => {}, modelDir, workletDir, vendorDir, bitrate = 96000 }) {
  const decoded = await media.decode(input);
  if (!decoded.seconds) throw new Error('no audio track was found in that file');

  const r = await runModel(decoded.pcm, { onProgress, modelDir, workletDir, vendorDir });

  // a copy, so the IPC transfer does not carry the whole backing buffer
  const pcm = new Float32Array(r.pcm.length);
  pcm.set(r.pcm);
  const enc = await media.encodeOpus(pcm.buffer, bitrate);

  const bytes = new Uint8Array(enc.bytes);
  const packets = [];
  let off = 0;
  for (const len of enc.lengths) {
    packets.push({ data: bytes.subarray(off, off + len), duration: enc.duration });
    off += len;
  }
  const mux = muxOpus({ videoPath: input, outputPath: output, opus: packets });
  return {
    seconds: r.seconds, wall: r.wall, frames: r.frames,
    modelMsPerFrame: r.modelMsPerFrame, realtime: r.wall / r.seconds,
    engine: true, mux,
  };
}
