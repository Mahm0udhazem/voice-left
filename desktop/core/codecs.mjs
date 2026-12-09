// What this machine can decode, and what we are allowed to ship.
//
// Voice Left does not bundle an ffmpeg with H.264 and AAC in it. Those two are
// patent-encumbered and we are not going to be the distributor of a decoder for
// them, so decoding is the machine's job: the ffmpeg the user already has, or
// the operating system's own decoders. This module finds out what is there and
// says so in plain words when nothing is.
import { execFile } from 'node:child_process';

const run = (cmd, args) => new Promise((res) => {
  execFile(cmd, args, { timeout: 5000, windowsHide: true }, (err, stdout) => res(err ? null : String(stdout)));
});

// Said once, plainly, and not as a warning: this is what the program does, not a limitation.
const DECODE_NOTE = 'Voice Left decodes the video itself. Nothing to install.';

export async function probeCodecs() {
  const bin = process.env.FFMPEG || 'ffmpeg';
  const version = await run(bin, ['-version']);
  const has = (name, decoders) => new RegExp('\\b' + name + '\\b').test(decoders);
  if (!version) {
    // No ffmpeg is not a problem any more: the program decodes the video with the decoder inside the
    // runtime it is built on, and there is nothing for anyone to install. ffmpeg is only the fallback
    // for a file the engine cannot open, so this is a quiet state, not a warning.
    return { ok: false, ffmpeg: false, h264: false, aac: false, vp9: false, opus: false, mp4: false, webm: false, message: DECODE_NOTE };
  }
  const decoders = (await run(bin, ['-hide_banner', '-decoders'])) || '';
  const h264 = has('h264', decoders);
  const aac = has('aac', decoders);
  const vp9 = has('vp9', decoders) || has('vp8', decoders);
  const opus = has('opus', decoders);
  const mp4 = h264 && aac;
  const webm = vp9 && opus;
  // Same here: whether this ffmpeg is complete changes nothing the person has to do, so the window
  // stays quiet. The program does the decoding itself.
  return { ok: mp4 || webm, ffmpeg: true, h264, aac, vp9, opus, mp4, webm, message: DECODE_NOTE };
}

// For --process and for anyone scripting the app: print the verdict and exit 1 when
// nothing can be decoded, so a batch run fails loudly instead of writing empty files.
if (process.argv[1] && process.argv[1].endsWith('codecs.mjs')) {
  const r = await probeCodecs();
  console.log(JSON.stringify(r, null, 1));
  process.exit(r.ok ? 0 : 1);
}
