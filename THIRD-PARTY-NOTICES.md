# Third-party notices

## DPDFNet2 48 kHz model weights

`models/dpdfnet2_48khz_hr.onnx` is the 48 kHz fullband model from CEVA's DPDFNet
family (DPDFNet: Boosting DeepFilterNet2 via Dual-Path RNN, Rika, Sapir and Gus,
2025, arXiv:2512.16420).

- Source: https://huggingface.co/Ceva-IP/DPDFNet
- Licence: Apache License 2.0. The model card in that repository declares
  `license: apache-2.0`, and the code repository
  (https://github.com/ceva-ip/DPDFNet) carries the same licence.
- Unmodified. Voice Left does not retrain, fine-tune or alter the weights.
- `models/dpdfnet_state_init.json` is derived from the model's own initial
  state tensors, exported so the streaming loop can start from the same state.

A copy of the Apache License 2.0 is at https://www.apache.org/licenses/LICENSE-2.0

## ONNX Runtime Web 1.31.1

Copyright (c) Microsoft Corporation. MIT licensed.
https://github.com/microsoft/onnxruntime

## Nothing else

The Bluestein FFT, the overlap-add and the worklet glue in `extension/worklet.js`
are part of this project, under the MIT licence above. No AGPL or GPL code is
used anywhere in this repository or in the release.
