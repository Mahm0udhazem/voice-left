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
  const version = await run(process.env.FFMPEG || 'ffmpeg', ['-version']);
  if (!version) {
    return {
      ok: false,
      ffmpeg: false,
      message: 'Voice Left needs ffmpeg on this machine to read video, and could not find it. ' +
        'It is not bundled on purpose: we do not ship a decoder for H.264 or AAC. ' +
        'Install ffmpeg with your package manager and open Voice Left again.',
    };
  }
  const decoders = (await run(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-decoders'])) || '';
  const has = (name) => new RegExp('\\b' + name + '\\b').test(decoders);
  const h264 = has('h264'), aac = has('aac'), vp9 = has('vp9') || has('vp8'), opus = has('opus');
  return {
    ok: true,
    ffmpeg: true,
    h264, aac, vp9, opus,
    message: h264 || aac
      ? 'Decoding uses the ffmpeg already installed on this machine. Voice Left ships no decoder of its own.'
      : 'This ffmpeg cannot read H.264 or AAC, so MP4 files will fail. WebM and Opus files will work.',
  };
}
