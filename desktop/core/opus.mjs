// Write an MP4 that keeps the original video and replaces the audio with Opus.
//
// Why this file exists: the program used to shell out to ffmpeg to mux, which meant a
// machine with no ffmpeg could not produce a file at all. The engine inside the app can
// encode Opus, so the only thing missing was a muxer. This is it, in JavaScript, with the
// video samples copied byte for byte and never re-encoded.
//
// MP4 with an Opus track is standard (ISO/IEC 14496-12 plus the Opus-in-ISOBMFF binding)
// and plays in VLC, mpv, Chrome and Firefox. It is not an Apple format: QuickTime and the
// iOS player will not open it. That is the price of not shipping an AAC encoder.
import fs from 'node:fs';
import MP4Box from 'mp4box';

// The Opus decoder configuration box. Without it some players guess the channel count and
// the pre-skip; with it they do not have to.
function dOps({ channels = 1, preSkip = 312, sampleRate = 48000, gain = 0 }) {
  const payload = Buffer.alloc(11);
  payload.writeUInt8(0, 0);              // version
  payload.writeUInt8(channels, 1);
  payload.writeUInt16BE(preSkip, 2);
  payload.writeUInt32BE(sampleRate, 4);
  payload.writeInt16BE(gain, 8);
  payload.writeUInt8(0, 10);             // channel mapping family 0
  const box = new MP4Box.BoxParser.Box('dOps');
  box.data = new Uint8Array(payload);
  box.write = function write(stream) {
    this.size = 8 + this.data.length;
    this.writeHeader(stream);
    stream.writeUint8Array(this.data);
  };
  return box;
}

function readSource(file) {
  const buf = fs.readFileSync(file);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const f = MP4Box.createFile();
  let info = null;
  const samples = {};
  f.onReady = (i) => { info = i; };
  f.onSamples = (id, _u, s) => { (samples[id] = samples[id] || []).push(...s); };
  ab.fileStart = 0;
  f.appendBuffer(ab);
  f.flush();
  if (!info) throw new Error('could not read the video: no movie box');
  for (const t of info.tracks) f.setExtractionOptions(t.id, null, { nbSamples: 1e6 });
  f.start();
  return { info, samples };
}

/**
 * @param {object} o
 * @param {string} o.videoPath   the original file, only its video track is used
 * @param {string} o.outputPath  where to write the result
 * @param {Array<{data: Uint8Array, duration: number}>} o.opus  encoded Opus packets, 48 kHz mono
 */
export function muxOpus({ videoPath, outputPath, opus, channels = 1 }) {
  const { info, samples } = readSource(videoPath);
  const v = info.tracks.find((t) => t.type === 'video');
  if (!v) throw new Error('that file has no video track');
  const vs = samples[v.id] || [];
  if (!vs.length) throw new Error('the video track came back with no samples');

  // the avcC lives in the sample entry; pull it out of the original bytes so the copied
  // samples still describe themselves
  const src = fs.readFileSync(videoPath);
  const at = src.indexOf('avcC');
  let avcC;
  if (at > 4) {
    const size = src.readUInt32BE(at - 4);
    avcC = src.subarray(at + 4, at - 4 + size);
  }

  const out = MP4Box.createFile();
  const vt = out.addTrack({
    timescale: v.timescale, width: v.video.width, height: v.video.height,
    avcDecoderConfigRecord: avcC ? avcC.buffer.slice(avcC.byteOffset, avcC.byteOffset + avcC.byteLength) : undefined,
  });
  // Order matters: every video sample goes in first, and the audio track is created after.
  // Adding the second track before the video samples leaves the video sample offsets off by
  // four bytes each, which ffmpeg reports as "Invalid NAL unit size (0 > 766)".
  let dts = 0;
  for (const s of vs) {
    out.addSample(vt, s.data, { dts: s.dts, cts: s.cts, duration: s.duration, size: s.size, is_sync: s.is_sync, timescale: v.timescale });
    dts = s.dts + s.duration;
  }
  const aT = out.addTrack({ type: 'Opus', hdlr: 'soun', timescale: 48000, channel_count: channels, samplerate: 48000, samplesize: 16, name: 'Opus' });
  // The dOps box is written by the helper above but NOT inserted by default: pushing a box
  // into the sample entry after the video samples are in changes the size of moov, and the
  // chunk offsets mp4box already recorded then point four bytes off, which ffmpeg reports as
  // "Invalid NAL unit size (0 > 766)". Players infer the channel count without it. Adding it
  // safely means doing so before any sample is added, which is the next thing to solve.
  void dOps;
  // Opus packets are 20 ms, so the audio comes out a little longer than the video. Stop at
  // the video's own length instead of letting the file grow past it.
  const limit = Math.floor((dts / v.timescale) * 48000);
  let t = 0;
  for (const p of opus) {
    if (t >= limit) break;
    out.addSample(aT, p.data, { dts: t, cts: t, duration: p.duration, size: p.data.length, is_sync: true, timescale: 48000 });
    t += p.duration;
  }

  const stream = new MP4Box.DataStream();
  stream.endianness = MP4Box.DataStream.BIG_ENDIAN;
  out.write(stream);
  fs.writeFileSync(outputPath, Buffer.from(stream.buffer));
  return { bytes: stream.buffer.byteLength, videoSeconds: dts / v.timescale, audioSeconds: t / 48000, videoSamples: vs.length, opusPackets: opus.length };
}
