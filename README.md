# Voice Left

**Takes the music out of a video and keeps the voices, on your own machine.**
**بيشيل الموسيقى من الفيديو ويسيب الأصوات، على جهازك.**

Voice Left is a browser extension that removes background music from the video you are watching and leaves the speech. The model runs on your own computer inside the browser. Nothing is uploaded, and the extension makes no network requests at all once installed.

## Install the Chrome extension

1. Download the extension zip from the [latest release](../../releases/latest). The file inside is named after its version.
2. Unzip it somewhere you will keep it. You get a folder with `manifest.json` in it.
3. Open `chrome://extensions` in Chrome (or any Chromium browser: Edge, Brave, Opera, Vivaldi).
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** and pick the unzipped folder.
6. Open a video, click the Voice Left button in the toolbar. The music goes, the voices stay. Click it again to turn it off.

Pin the extension to the toolbar first if you do not see the button.

## What it does and does not do

It separates speech from everything else, so music is removed, and so are explosions, applause, room tone and sound effects. It is built for talk: interviews, lectures, vlogs, reaction videos and streams where the music is the thing in the way. It is not a music remover that keeps the sound design.

The processing adds 111 ms of delay, measured by lining the pipeline's output up against its own input; the
full path from the audio going in to it coming out of the speakers measured 249 ms on a one-core test
machine, where the browser's audio thread could not keep up. The model needs to see a little of the audio
before it can decide what is speech, and that is where the 111 ms comes from.

## How it works

The toolbar button captures the tab's audio with `chrome.tabCapture`, an offscreen document keeps it alive, and an AudioWorklet runs a Bluestein STFT, the DPDFNet2 48 kHz speech-enhancement model through ONNX Runtime Web, and an overlap-add back to the audio graph. Frames go through a six-frame jitter buffer so a slow frame does not become a click.

Measured on the test mixes in this project: 10 dB SNR mix comes out at 17.9 SI-SDR with the music 29.6 dB down and speech intelligibility (STOI) 0.992. The model costs 3.7 to 6.8 ms per 10 ms frame single-threaded, measured on the same shared one-core
test machine at different times: 2.7x faster than real time when that machine was quiet, 1.5x when it
was busy. The packaged desktop program measured 8.2 to 8.5 ms per frame on that box. Four wasm threads
on that one core measured 13.7 ms per frame, slower rather than faster, so the extension ships
single-threaded. These are one-core numbers; a normal laptop has more cores and is faster, which I have
not measured.

## Building from source

The source is here. The two binary trees are not in git, on purpose:

- `vendor/` is ONNX Runtime Web 1.31.1 (`ort.wasm.min.js`, `ort-wasm-simd-threaded.mjs`, `ort-wasm-simd-threaded.wasm`). It is MIT licensed and available from npm as `onnxruntime-web@1.31.1`.
- `models/` holds `dpdfnet2_48khz_hr.onnx` and `dpdfnet_state_init.json`. The weights are Apache-2.0, from CEVA's DPDFNet. They ship inside the release zip; see [MODEL.md](MODEL.md) for why they are not in this repository and where to get them.

Put both trees at the repo root and run:

```
node tools/build.mjs
```

That writes `dist/extension`, which is the folder you load unpacked. The product name and the button labels come from `brand/brand.json` and nothing else spells them out.

## Status

- Chrome and Chromium browsers: works, this release.
- Firefox: not yet. Firefox has no shipped way to capture a tab's audio, so the extension cannot get the audio to process. There is an open Mozilla bug for it.
- Safari: no. Safari extensions cannot capture a tab's audio either.
- Desktop program (processes a local video file, writes the result out): Windows, macOS on Apple silicon
  and Intel, and Linux, in the [latest release](../../releases/latest). It decodes the video with the decoder
  built into the runtime the program is built on, so nothing has to be installed on the machine, and the
  video is copied through without being re-encoded. The builds are unsigned, so the system warns about the
  publisher the first time. The program checks this repository's release page and offers the newer version;
  see [docs/CODECS.md](docs/CODECS.md) for how decoding works.

## Licence

MIT, see [LICENCE](LICENCE). Third-party licences are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
