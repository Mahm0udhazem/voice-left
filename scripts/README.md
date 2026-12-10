# Measurement scripts

These produce every quality and speed number quoted for the separator. They ship no audio: every
one of them takes paths to recordings you already have.

- **score.py** - scores a separated file against the clean speech: true delay, SI-SDR for the
  output and for the untouched mix, how much voice was left, how much music survived in the gaps.
  `--window 30 --positions 5` scores windows instead of the whole file, which is the only way to
  score anything long without holding it in memory three times over.
  *Good number:* a positive SI-SDR gain over the mix, delay within a fraction of a millisecond,
  voice left within about 1 dB, and music in the gaps well below 0 dB.
- **repet_sim.py** - the separator itself, streaming, block by block.
  *Good number:* under 1.0 s of work per second of audio, and a positive gain from score.py.
- **make_varied_fixture.py** - builds a varied mix from a speech file and a music file, so a test
  is not one loop tiled to length. *Good number:* not applicable.
- **dsp.py** - the STFT the separator works in. Not run on its own.

A whole-file variant of the separator existed and is deliberately not here: it faded every block
seam to zero and dipped the output every 20 s. If you find a copy, it is the wrong one.
