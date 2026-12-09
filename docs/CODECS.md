# Codecs: what we ship, what the machine has to do

Voice Left processes audio. It does not ship a decoder for H.264 or AAC, and this
file is the reasoning, so the next person does not have to reconstruct it.

## What is in our binaries

- ONNX Runtime Web (MIT) and the DPDFNet2 weights (Apache-2.0). That is the model.
- Our own DSP, our own UI, our own icons. Nothing else.

There is no media codec of ours in the package. `desktop/core/codecs.mjs` asks the
machine what it can decode and reports the answer in the app window and on the
command line.

## What ffmpeg is doing today

Four jobs, and this is the part that makes "just use the operating system's
decoders" harder than it sounds:

1. Demux: open the container and find the streams.
2. Decode the audio track to PCM.
3. Encode the processed PCM back to AAC.
4. Mux: write the new audio next to the original video stream, copied without
   re-encoding.

Only step 2 is a decoder. Replacing it with Media Foundation on Windows or
AVFoundation on macOS still leaves steps 1, 3 and 4 needing a demuxer, an encoder
and a muxer. Those are native code, one implementation per platform, and they are
not written yet. That is the honest size of the remaining work: it is a port, not a
setting.

## The decision

- No H.264 or AAC decoder ships in a public release, on any platform.
- Windows and macOS should decode through the operating system. Not built yet.
- Our own format path is WebM with VP9 video and Opus audio. Both are royalty-free,
  so we could ship a decoder for them, and a file the user gets out of Voice Left
  can be WebM with no licence question attached.
- A Linux machine with no usable codecs gets a plain sentence saying so and a
  program that refuses to start, rather than a half-processed file.

## What the user sees

`probeCodecs()` returns `ok` plus the four decoder flags and one sentence:

- nothing at all: how to install ffmpeg, and why we do not bundle it.
- ffmpeg without H.264/AAC: MP4 will not open, WebM will.
- ffmpeg with only H.264/AAC: MP4 will, WebM will not.
- ffmpeg with neither: both fail, and the sentence says a distribution build
  without the patent-encumbered codecs looks exactly like this.

`--process` prints the same sentence and exits 1, so a batch run fails loudly.

## Measured, 9 December: the engine can decode, we do not need ffmpeg to read

Inside the packaged app, with no ffmpeg call anywhere:

- the audio track of an H.264 MP4 decoded to PCM in 47 ms for 20.00 s of audio, peak 0.33
- `canPlayType` reports H.264 and AAC as playable ("probably")
- WebCodecs: AAC decode yes, Opus decode yes, Opus encode yes, VP9 encode yes, AAC encode no
- MediaRecorder can write WebM with VP9 and Opus

So the "install ffmpeg" requirement comes from this program's own file pipeline, not from
the machine. The plan that follows from that measurement replaces the native-decoder idea:

1. demux the container ourselves (mp4box.js), keeping the video samples untouched
2. decode the audio with the engine
3. encode the processed audio as Opus, which is royalty-free
4. mux the original video samples with the new Opus track

## Where the mux stands

Tested in Node against mp4box.js 0.5.3 with a 20 s 640x360 H.264 + AAC file:

- demux works: 500 video samples (avc1.64001e, timescale 12800), 863 audio samples
- a new MP4 written with the video samples copied and the avcC carried over reads back as
  h264, 20.000 s, so the video path is sound
- mp4box.js cannot write an Opus track. `addTrack({codec:'opus'})` returns a track id but the
  track comes out as a second video track, and the sample entry is wrong. The library has no
  Opus sample entry.

What that leaves, in order of preference:

- write the Opus sample entry and its `dOps` box ourselves and hand mp4box the box, which is
  small and keeps MP4 output that players already open
- or write WebM (VP9 + Opus) and re-encode the video, which costs quality and time and is
  worse for a 20 s clip than it sounds
- or ship the processed audio as a separate .opus/.m4a file next to the untouched video, the
  least useful of the three for someone who wants one file back

AAC encoding is not available in the engine, so an MP4 with AAC audio means shipping an
encoder, which is the thing this project decided not to do.
