"""Build a varied test mix from two recordings you already have. No audio ships with this repo.

Takes a speech recording and a music recording, cuts them into 20 s slices, gives every slice its
own offset into both and cycles the music through 20/15/10/6/20/12/18/8 dB over the speech, so a
test is not one loop tiled to length. Writes <prefix>.wav (the mix) and <prefix>.npy (the speech
at the mix's own gain, for score.py).

What it measures: nothing. It makes the material that the other two scripts measure on.
Good number: not applicable; the useful property is that no slice repeats a level or an offset.
Usage: make_varied_fixture.py --speech speech.wav --music music.wav --prefix /tmp/varied
"""
import argparse, wave
import numpy as np

SR = 48000


def rd(path):
    w = wave.open(path)
    n, ch, sr = w.getnframes(), w.getnchannels(), w.getframerate()
    a = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        a = a.reshape(-1, ch).mean(axis=1)
    w.close()
    if sr != SR:
        raise SystemExit('%s is %d Hz; convert it to %d Hz first' % (path, sr, SR))
    return a


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument('--speech', required=True); p.add_argument('--music', required=True)
    p.add_argument('--prefix', default='varied'); p.add_argument('--slices', type=int, default=30)
    a = p.parse_args()
    sp, mu = rd(a.speech), rd(a.music)
    sl = int(20 * SR)
    n = sl * a.slices
    levels = [20, 15, 10, 6, 20, 12, 18, 8]
    sp_rms = np.sqrt((sp ** 2).mean()); mu_rms = np.sqrt((mu ** 2).mean())
    mix = np.zeros(n, dtype=np.float32); clean = np.zeros(n, dtype=np.float32)
    for i in range(a.slices):
        s = np.take(sp, (np.arange(int(i * 7.3 * SR), int(i * 7.3 * SR) + sl)) % len(sp))
        m = np.take(mu, (np.arange(int(i * 13.1 * SR), int(i * 13.1 * SR) + sl)) % len(mu))
        m = m * (sp_rms / mu_rms) * 10 ** (levels[i % len(levels)] / 20)
        mix[i * sl:(i + 1) * sl] = s + m
        clean[i * sl:(i + 1) * sl] = s
    g = 0.89 / np.abs(mix).max()
    mix *= g; clean *= g
    w = wave.open(a.prefix + '.wav', 'wb')
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes(np.clip(mix * 32768, -32768, 32767).astype(np.int16).tobytes())
    w.close()
    np.save(a.prefix + '.npy', clean)
    print('%s.wav %.0f s, levels %s dB over speech' % (a.prefix, n / SR, levels))


main()
