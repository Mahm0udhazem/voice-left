# The light path (REPET-SIM): what it wins, and the one thing it breaks

Measured 11 Dec 2026, at head 38160f76. Numbers are SI-SDR against the clean speech for music-backed
material and against the input for speech-only material, on one core.

## What it wins

Music-backed video, real speech over real music, 45 s of a public-domain Chopin recording 20 dB over
the voice: **+7.86 dB** over the untouched mix, music in the quiet frames **-23.16 dB**, voice
-2.85 dB. On a varied 600 s fixture the harness puts it at **+3.0 to +6.0 dB** depending on block
length, with flat memory (192 MB at a 5 s block, 443 MB at 20 s) and 0.24 s of work per second of
audio.

## What it breaks

**A video with no music in it comes out damaged.** 90 s of real speech, nothing else:
- **-3.13 dB** SI-SDR against the input, level **-11.14 dB**.
The separator keeps only what does not repeat, and sustained vowels repeat, so with no music it
removes speech instead. The level drop is what a person notices first.

## Two fixes tried and rejected, with the numbers

1. **Whole-file level restore** (one gain, input energy over output energy).
   Speech-only: level back to -0.00 dB, SI-SDR still -3.13.
   Music-backed: the input's energy is mostly the music that was removed, so restoring it restored
   the music: music in the quiet frames went from -23.16 dB to -3.16 dB. Wrong instrument.
2. **Voice-referenced restore** (gain measured only over frames the mask left at 0.6 or above,
   applied only to those frames).
   Speech-only: -11.14 dB -> -11.10 dB. Music-backed: unchanged.
   It does nothing, because on speech-only the mask does not keep a set of high frames and lower
   their level; it removes broadly. The damage is removed content, not a level on kept frames.

## The guard that was proposed, and why it does not work

"Measure how much was removed; if almost nothing was removed, pass the audio through." Speech-only
removes **11 dB**, so the guard never fires. Removal magnitude does not separate the two cases.

The second idea, the shape of the removal across frames, also fails. Removal is concentrated on the
quiet frames in every case:

| case | removal on loud frames | removal on quiet frames | difference | corr(removal, output level) |
| --- | --- | --- | --- | --- |
| speech only, no music | +8.92 dB | +21.17 dB | -12.25 dB | -0.601 |
| music 20 dB over speech | +18.13 dB | +35.79 dB | -17.65 dB | -0.956 |
| varied, real speech + music | +14.44 dB | +29.24 dB | -14.80 dB | -0.802 |

The ranges overlap and the ordering is the same in all three, so no threshold on this signal can
say "there was no music here".

## Where that leaves it

The light path needs a real music-versus-speech detector before it can be the default, not a
threshold bolted onto the mask. Until then the model path is the default (it does not damage a
speech-only video) and the light path is opt-in through `VOICE_LEFT_SEPARATOR=repet`.

The bar for switching the default back: **a speech-only input comes out at or above where it went
in**, with the music-backed gain held.
