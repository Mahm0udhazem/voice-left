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

// The Opus decoder configuration box (dOps). Without it a player has to guess the channel
// count and the pre-skip, and a strict one refuses the file outright.
//
// It cannot be pushed into the sample entry through mp4box: adding a box to the sample entry
// after the samples are in grows the moov, and the chunk offsets mp4box already wrote then
// point the wrong way (ffmpeg: "Invalid NAL unit size (0 > 766)"). So the file is written
// first and the box is spliced in afterwards, with every enclosing box size and every chunk
// offset corrected by the same number of bytes. Splicing before the mdat is safe precisely
// because we fix the offsets ourselves.
function dOpsBytes({ channels = 1, preSkip = 312, sampleRate = 48000, gain = 0 }) {
  const box = Buffer.alloc(19);
  box.writeUInt32BE(19, 0);
  box.write('dOps', 4, 'latin1');
  box.writeUInt8(0, 8);                 // version
  box.writeUInt8(channels, 9);
  box.writeUInt16BE(preSkip, 10);       // samples at 48 kHz the decoder drops at the start
  box.writeUInt32BE(sampleRate, 12);    // rate the audio was captured at
  box.writeInt16BE(gain, 16);           // Q7.8 dB
  box.writeUInt8(0, 18);                // channel mapping family 0: mono or stereo
  return box;
}

// Find the 'Opus' sample entry: the one occurrence of the tag that sits inside a box whose
// reserved field and data-reference index look like a sample entry.
function findOpusEntry(buf) {
  for (let i = 4; i + 36 < buf.length; i++) {
    if (buf.toString('latin1', i, i + 4) !== 'Opus') continue;
    const start = i - 4;
    const size = buf.readUInt32BE(start);
    if (size < 36 || start + size > buf.length) continue;
    let zero = true;
    for (let k = i + 4; k < i + 10; k++) if (buf[k] !== 0) { zero = false; break; }
    if (zero && buf.readUInt16BE(i + 10) === 1) return start;
  }
  return -1;
}

// The containers that have to grow when bytes are added inside them. The sample entry is not
// one of them: its own size is bumped separately.
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd']);

// Every box that encloses `target`, outermost first. Walked on the original bytes, before the
// splice, so the sizes still agree with each other; the boundary case matters here, because the
// insertion point is exactly the end of the sample entry and of the stsd.
function ancestorsOf(buf, target) {
  const path = [];
  const walk = (from, to) => {
    let p = from;
    while (p + 8 <= to) {
      let size = buf.readUInt32BE(p);
      const type = buf.toString('latin1', p + 4, p + 8);
      let header = 8;
      if (size === 1) { size = Number(buf.readBigUInt64BE(p + 8)); header = 16; }
      else if (size === 0) size = to - p;
      if (size < header || p + size > to) return false;
      if (p <= target && target <= p + size) {
        if (!CONTAINERS.has(type)) return true;
        path.push(p);
        return walk(p + header + (type === 'stsd' ? 8 : 0), p + size);
      }
      p += size;
    }
    return false;
  };
  const moov = buf.indexOf('moov') - 4;
  if (moov >= 4) walk(moov, buf.length);
  return path;
}

// Every chunk offset that points past the splice has to move with it.
function shiftChunkOffsets(buf, from, n) {
  let fixed = 0;
  for (const [type, width] of [['stco', 4], ['co64', 8]]) {
    let i = 0;
    while ((i = buf.indexOf(type, i, 'latin1')) !== -1) {
      const p = i - 4;
      const size = buf.readUInt32BE(p);
      if (size < 16 || p + size > buf.length) { i += 4; continue; }
      const count = buf.readUInt32BE(i + 8);
      for (let k = 0; k < count; k++) {
        const at = i + 12 + k * width;
        if (at + width > p + size) break;
        const off = width === 4 ? buf.readUInt32BE(at) : Number(buf.readBigUInt64BE(at));
        if (off >= from) {
          if (width === 4) buf.writeUInt32BE(off + n, at);
          else buf.writeBigUInt64BE(BigInt(off + n), at);
          fixed++;
        }
      }
      i += 4;
    }
  }
  return fixed;
}

export function insertDops(buf, opts = {}) {
  const entry = findOpusEntry(buf);
  if (entry < 0) return { buf, inserted: false, reason: 'no Opus sample entry in the file' };
  if (buf.indexOf('dOps', 0, 'latin1') !== -1) return { buf, inserted: false, reason: 'already there' };
  const at = entry + 36;                       // end of the audio sample entry header
  const box = dOpsBytes(opts);
  const path = ancestorsOf(buf, at);
  if (!path.length) return { buf, inserted: false, reason: 'could not find the boxes around the entry' };
  const out = Buffer.concat([buf.subarray(0, at), box, buf.subarray(at)]);
  for (const p of path) out.writeUInt32BE(buf.readUInt32BE(p) + box.length, p);
  out.writeUInt32BE(buf.readUInt32BE(entry) + box.length, entry);
  const fixed = shiftChunkOffsets(out, at, box.length);
  return { buf: out, inserted: true, bytes: box.length, offsetsFixed: fixed };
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
  // The dOps box cannot go in through mp4box here (see insertDops), so it is spliced into the
  // sample entry after the file is written. It is what tells a player the channel count and the
  // pre-skip instead of leaving it to guess.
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
  const patched = insertDops(Buffer.from(stream.buffer), { channels });
  fs.writeFileSync(outputPath, patched.buf);
  return { bytes: stream.buffer.byteLength, videoSeconds: dts / v.timescale, audioSeconds: t / 48000, videoSamples: vs.length, opusPackets: opus.length };
}
