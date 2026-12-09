// What this machine can decode, and what we are allowed to ship.
//
// Voice Left does not bundle an ffmpeg with H.264 and AAC in it. Those two are
// patent-encumbered and we are not going to be the distributor of a decoder for
// them, so decoding is the machine's job: the ffmpeg the user already has, or
// the operating system's own decoders. This module finds out what is there and
// says so in plain words when nothing is.
import { execFile } from 'node:child_process';

const run = (cmd, args) => new Promise((res) => {
  execFile(cmd, args, { timeout: 5000 }, (err, stdout) => res(err ? null : String(stdout)));
});

export async function probeCodecs() {
  const bin = process.env.FFMPEG || 'ffmpeg';
  const version = await run(bin, ['-version']);
  if (!version) {
    return {
      ok: false, ffmpeg: false, h264: false, aac: false, vp9: false, opus: false,
      message: 'Voice Left needs ffmpeg on this machine to read video, and could not find it. ' +
        'It is not bundled on purpose: we do not ship a decoder for H.264 or AAC. ' +
        'Install ffmpeg with your package manager and open Voice Left again.',
    };
  }
  const decoders = (await run(bin, ['-hide_banner', '-decoders'])) || '';
  const has = (name) => new RegExp('\\b' + name + '\\b').test(decoders);
  const h264 = has('h264');
  const aac = has('aac');
  const vp9 = has('vp9') || has('vp8');
  const opus = has('opus');

  const mp4 = h264 && aac;          // H.264 video in, AAC audio out
  const webm = vp9 && opus;         // VP8/VP9 video in, Opus audio out
  let message;
  if (mp4 && webm) {
    message = 'Decoding uses the ffmpeg already installed on this machine. Voice Left ships no decoder of its own.';
  } else if (mp4) {
    message = 'This ffmpeg can read MP4 but has no VP8/VP9 or Opus, so WebM files will not open here. MP4 files will.';
  } else if (webm) {
    message = 'This ffmpeg has no H.264 or AAC decoder, so MP4 files will not open here. WebM files will.';
  } else {
    message = 'This ffmpeg has no decoder Voice Left can use: no H.264, no AAC, no VP8/VP9, no Opus. ' +
      'MP4 and WebM files will both fail on this machine. A distribution ffmpeg without the patent-encumbered ' +
      'codecs looks like this; the full build from ffmpeg.org or your distribution\'s non-free package will work.';
  }
  return { ok: mp4 || webm, ffmpeg: true, h264, aac, vp9, opus, mp4, webm, message };
}

// For --process and for anyone scripting the app: print the verdict and exit 1 when
// nothing can be decoded, so a batch run fails loudly instead of writing empty files.
if (process.argv[1] && process.argv[1].endsWith('codecs.mjs')) {
  const r = await probeCodecs();
  console.log(JSON.stringify(r, null, 1));
  process.exit(r.ok ? 0 : 1);
}
