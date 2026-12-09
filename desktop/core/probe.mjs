// What is inside the file, before any work is done on it.
//
// The point is to say something useful before a long wait, not after it. The engine decodes
// H.264, VP8, VP9 and AV1 video; a phone that records HEVC (H.265) makes a file this program
// may not open, and the person deserves to hear that in the first second, not after the
// progress bar has crawled across.
import fs from 'node:fs';
import MP4Box from 'mp4box';

const OK_VIDEO = ['avc1', 'avc3', 'vp08', 'vp09', 'av01'];
const NICE = {
  avc1: 'H.264', avc3: 'H.264', vp08: 'VP8', vp09: 'VP9', av01: 'AV1',
  hvc1: 'HEVC (H.265)', hev1: 'HEVC (H.265)', dvh1: 'Dolby Vision', dvhe: 'Dolby Vision',
  mp4a: 'AAC', Opus: 'Opus', 'ac-3': 'AC-3', 'ec-3': 'E-AC-3', alac: 'ALAC', flac: 'FLAC',
};

export function probeContainer(file) {
  let info = null;
  try {
    const buf = fs.readFileSync(file);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const f = MP4Box.createFile();
    f.onError = () => {};
    f.onReady = (i) => { info = i; };
    ab.fileStart = 0;
    f.appendBuffer(ab);
    f.flush();
  } catch {
    return { ok: true, warning: '', video: '', audio: '' };   // say nothing rather than guess
  }
  if (!info) return { ok: true, warning: '', video: '', audio: '' };
  const v = (info.tracks || []).find((t) => t.type === 'video');
  const a = (info.tracks || []).find((t) => t.type === 'audio');
  const video = (v && v.codec) || '';
  const audio = (a && a.codec) || '';
  const vShort = video.split('.')[0];
  let warning = '';
  if (v && !OK_VIDEO.includes(vShort)) {
    const name = NICE[vShort] || vShort || 'this kind of video';
    warning = `This video is ${name}. Voice Left decodes H.264, VP8, VP9 and AV1 itself, so this file may not open. ` +
      'If it fails, save it again as an H.264 MP4 and try that.';
  }
  if (!warning && !a) {
    warning = 'This file has no sound track, so there is nothing for Voice Left to remove.';
  }
  return {
    ok: !warning,
    warning,
    video: NICE[vShort] || video,
    audio: NICE[audio.split('.')[0]] || audio,
  };
}
