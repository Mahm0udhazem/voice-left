# The model

Voice Left runs DPDFNet2 48 kHz, a causal single-channel speech enhancement
model, exported to ONNX. It is 10.5 MB and it is the only reason the release zip
is 13 MB.

## Why the weights are not in this repository

Two reasons, both deliberate:

1. They are not ours. They are Apache-2.0 from CEVA's DPDFNet. Keeping them out
   of the git history keeps the licence boundary obvious: this repository is MIT,
   the weights are Apache-2.0, and the two are shipped side by side in the
   release instead of mixed into one tree.
2. They are a 10.5 MB binary that changes only when the model changes. Git
   history is a poor place for that.

They are inside every release zip, so the download works with no extra step.

## Getting them for a local build

The upstream repository asks for a Hugging Face account, so the download is not
anonymous. Either:

- take `models/` straight out of a release zip (fastest), or
- install the upstream package and let it fetch the model:
  `pip install dpdfnet` then `dpdfnet download dpdfnet2_48khz_hr`, then copy the
  ONNX file and the state-init JSON into `models/`.

Then `node tools/build.mjs`.

## If the model is ever replaced

The streaming loop in `extension/worklet.js` expects:

- 48 kHz audio, 960-sample frames (20 ms window, 10 ms hop), 481 frequency bins
- a state tensor with the layout in `dpdfnet_state_init.json`
  (`erb_norm_init` followed by `spec_norm_init`)
- an output that lags its input by four frames. The worklet plays frames in
  order, so the lag is delay, not a bug. Do not score output frame by frame
  against the input frame.
