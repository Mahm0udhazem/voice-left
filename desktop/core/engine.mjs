// The path with no ffmpeg anywhere: the engine inside the app reads the audio, the model
// cleans it, and the result goes out in a container he can open. With a picture in the file the
// original video samples are copied through and Opus is added; without one, the answer is a WAV,
// because that is the only sound format every desktop opens with nothing installed.
//
// `media` is supplied by main.js and is the hidden renderer window: it is the only place
// Chromium's decoders and WebCodecs exist.
import { runModel, runRepet } from './process-file.mjs';
import { muxOpus } from './opus.mjs';
import { writeWav } from './wav.mjs';

export async function processWithEngine({ input, output, media, onProgress = () => {},
                                          shouldStop = () => false, modelDir, workletDir, vendorDir,
                                          bitrate = 96000, separator = 'model', sliceSeconds }) {
  // Ask Chromium's own demuxer whether there is a picture, before any work: it decides what the
  // output is, and a file with no picture must not be sent down the muxing path.
  let info = { hasVideo: true };
  try { info = await media.inspect(input); } catch { /* unknown: assume a picture, the muxer will say */ }

  const decoded = await media.decode(input);
  if (!decoded.seconds) throw new Error('no audio track was found in that file');

  // Two ways to do the work. 'repet' needs no model at all: nothing to download, nothing to
  // check, and it cannot fail because a file is missing. 'model' is the one that ships today.
  const r = separator === 'repet'
    ? runRepet(decoded.pcm, { onProgress: (p) => onProgress(p * decoded.seconds, decoded.seconds),
                              ...(sliceSeconds ? { sliceSeconds } : {}) })
    : await runModel(decoded.pcm, { onProgress, shouldStop, modelDir, workletDir, vendorDir });
  const which = r.separator || 'model';

  if (!info.hasVideo) {
    const w = writeWav(output, r.pcm, 24000);
    return {
      seconds: r.seconds, wall: r.wall, frames: r.frames, modelMsPerFrame: r.modelMsPerFrame,
      realtime: r.wall / r.seconds, engine: true, audioOnly: true, outSeconds: w.seconds, separator: which,
    };
  }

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
    engine: true, separator: which, mux,
  };
}
