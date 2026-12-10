"""REPET-SIM separation with streaming I/O: the file is never held whole, in or out.

Each output block is computed from itself plus `context` seconds either side, so the spectrogram
and the similarity matrix stay the size of the block, not the size of the video. Consecutive
blocks overlap by the crossfade length so the blended stretch is the same audio in both and no
samples are lost; the earlier version faded each seam to zero and dipped every block boundary.

What it measures: nothing by itself. Run score.py on the output to get the numbers.
Good number: faster than real time (under 1.0 s of work per second of audio) and a positive
SI-SDR gain over the mix from score.py. Measured on one core: 0.076 s per second of audio,
192 MB peak at a 5 s block, 443 MB at 20 s.
"""
import argparse, resource, time, wave
import numpy as np
from dsp import stft, istft, hann


def mask_region(x1d, k=20, sim_thresh=0.3, n_fft=2048, hop=512):
    x = np.atleast_2d(x1d)
    S, _ = stft(x, n_fft, hop)
    mag = np.abs(S).mean(axis=0)
    nrm = mag / (np.linalg.norm(mag, axis=0, keepdims=True) + 1e-9)
    sim = nrm.T @ nrm
    np.fill_diagonal(sim, -1)
    M = np.empty_like(mag)
    for t in range(mag.shape[1]):
        col = sim[:, t]
        idx = np.argsort(col)[-k:]
        idx = idx[col[idx] > sim_thresh]
        B = np.median(mag[:, idx], axis=1) if len(idx) else mag[:, t]
        m = np.clip((mag[:, t] - B) / (mag[:, t] + 1e-9), 0, 1)
        M[:, t] = m / (1.0 + np.exp(-12 * (m - 0.35)))
    y = istft(S * M[None, :, :], n_fft, hop, x.shape[1], hann(n_fft))
    return y[0, :x.shape[1]]


def run(src, dst, slice_s=5.0, context_s=3.0, k=20):
    w = wave.open(src)
    sr, ch, n = w.getframerate(), w.getnchannels(), w.getnframes()
    o = wave.open(dst, 'wb')
    o.setnchannels(1); o.setsampwidth(2); o.setframerate(sr)
    sl, ctx = int(slice_s * sr), int(context_s * sr)
    fade = int(0.25 * sr)
    step = sl - fade

    def read(a, b):
        w.setpos(a)
        x = np.frombuffer(w.readframes(b - a), dtype=np.int16).astype(np.float32) / 32768.0
        if ch > 1:
            x = x.reshape(-1, ch).mean(axis=1)
        return x

    def put(x):
        o.writeframes(np.clip(x * 32768, -32768, 32767).astype(np.int16).tobytes())

    tail, st = None, 0
    while st < n:
        en = min(st + sl, n)
        a, b = max(0, st - ctx), min(n, en + ctx)
        seg = mask_region(read(a, b), k=k)[st - a:st - a + (en - st)]
        L = len(seg)
        last = en >= n
        hold = 0 if last else min(fade, L // 2)
        if tail is not None:
            f = min(len(tail), L)
            if f > 0:
                rise = np.linspace(0, 1, f, dtype=np.float32)
                put(tail[:f] * (1.0 - rise) + seg[:f] * rise)
        put(seg[f:L - hold] if tail is not None else seg[:L - hold])
        tail = None if last else seg[L - hold:]
        st += step
    o.close(); w.close()


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument('src'); p.add_argument('dst')
    p.add_argument('--slice', type=float, default=5.0, help='block length in seconds (default 5)')
    p.add_argument('--context', type=float, default=3.0, help='context either side in seconds (default 3)')
    p.add_argument('--k', type=int, default=20, help='similar frames per frame (default 20)')
    a = p.parse_args()
    t0 = time.perf_counter()
    run(a.src, a.dst, a.slice, a.context, a.k)
    dt = time.perf_counter() - t0
    w = wave.open(a.src); dur = w.getnframes() / w.getframerate(); w.close()
    print('%s -> %s | audio %.1f s | %.1f s work | %.3f s per s of audio | peak rss %d MB'
          % (a.src, a.dst, dur, dt, dt / dur, resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024))
