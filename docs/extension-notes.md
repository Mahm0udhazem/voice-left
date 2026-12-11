# Extension: where it stands, and what is waiting on a real browser

Written 11 Dec 2026, at head 76dae00d. The extension is parked until it can be tried in a real
Chrome session on his machine; everything below is either a decision already taken or a measurement
that needs that session.

## What the panel says

- Running: "Music removed, voice kept." with the work numbers folded into Details.
- Cannot keep up (10 ms of work or more per 10 ms of sound): the success line is hidden and replaced
  with what it means and what to do about it. Never both at once.
- A video that has been saved before: "This video is saved already, from earlier today" (or N days).

## Two ideas for surviving a weak machine, neither measured

1. **Do less per frame.** The live loop runs the model over every 10 ms frame with a fixed cost.
   Options that change the cost rather than the code around it: a shorter FFT, fewer frames by
   processing every other frame and interpolating the mask, or capping the model's input width.
   Measure: ms of work per 10 ms of sound, and SI-SDR against the same clip, on the same machine,
   before and after. A change that buys speed at more than about 0.5 dB of SI-SDR is not a win.

2. **Drop frames deliberately, with a short crossfade.** Today, when the loop falls behind, the
   buffer grows and the sound drifts further behind the picture. Dropping a frame with a 5 ms
   crossfade keeps the timing honest and costs a click at most. Measure: ms behind the picture over
   a five minute run, and the count of audible gaps, against the current behaviour.

Both need a real Chrome session to measure; neither is worth changing blind.

## Reuse of a saved result: correct only, no "prepare" mode

The store keeps a recording of a session, from the point he pressed record to where he stopped, not
a prepared copy of the whole video. Replaying it is only correct at the position it was recorded
from, so each entry now stores the player's position when the recording began (the content script
answers with the video's current time). Reuse must stay inside that: a saved copy is a bonus for a
video he has already watched, never a new mode, because the button has to keep meaning "remove it
from what is playing now, including a live stream".

## Test build

`voice-left-0.1.17-test.zip`, built from head 76dae00d, manifest 0.1.17 (the number exists only in
the build, not in the repo, so it cannot be confused with the released 0.1.16). Verified: the store
against a real IndexedDB, the panel rendered and read in the running, saved and cannot-keep-up
states, every file syntax checked. Not verified: tab capture, the model in a live tab, and the
recorder's save, all of which need a real browser.

## First things to watch when it is tried

1. Does the button appear next to the volume control, and does one press turn it on for that tab.
2. Does the panel say "Music removed, voice kept." and do the numbers in Details look sane (work per
   10 ms of sound, gaps, jumps, ms behind the picture).
3. Save a recording, then come back to the same video: does the panel say it is saved already.
4. On a slow machine: does the panel switch to "This machine cannot keep up" rather than claiming
   success.
