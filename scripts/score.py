#!/usr/bin/env python3
"""Score a separated signal against the clean reference.

One job, done once, correctly: find the true delay by normalized cross-correlation over the
whole file, then report SI-SDR and the two level numbers. Reference is always the clean speech
scaled to the mix's own gain (least squares), so no gain the pipeline applied can flatter it.
Deterministic: same inputs give the same numbers, and the caller is expected to run it twice.

  score.py OUT.wav MIX.wav CLEAN.npy [--rate 48000] [--window 30 --positions 5]

Without --window it scores the whole file, as it always has. With --window it scores N evenly
spaced windows of that many seconds, reading only those windows from disk, so a ten minute file
can be scored without holding it in memory three times over.
"""
import sys
import numpy as np
import wave
from scipy.signal import resample_poly, fftconvolve

SR = 48000


def read_wav(path):
    w = wave.open(path)
    n, ch, sr = w.getnframes(), w.getnchannels(), w.getframerate()
    a = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float64) / 32768.0
    if ch > 1:
        a = a.reshape(-1, ch).mean(axis=1)
    return a, sr


def to_rate(x, sr, target=SR):
    if sr == target:
        return x
    g = np.gcd(int(sr), target)
    return resample_poly(x, target // g, sr // g)


def si_sdr(est, ref):
    est = est - est.mean()
    ref = ref - ref.mean()
    a = np.dot(est, ref) / (np.dot(ref, ref) + 1e-12)
    t = a * ref
    return float(10 * np.log10((np.sum(t ** 2) + 1e-12) / (np.sum((est - t) ** 2) + 1e-12)))


def read_wav_slice(path, start_s, dur_s):
    w = wave.open(path)
    sr, ch = w.getframerate(), w.getnchannels()
    a = max(0, int(start_s * sr))
    b = min(w.getnframes(), a + int(dur_s * sr))
    w.setpos(a)
    x = np.frombuffer(w.readframes(b - a), dtype=np.int16).astype(np.float64) / 32768.0
    if ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    w.close()
    return x, sr


def wav_seconds(path):
    w = wave.open(path)
    d = w.getnframes() / w.getframerate()
    w.close()
    return d


def score_arrays(y, mix, clean):
    """The original whole-file measurement: true delay, then SI-SDR, speech left, music in gaps."""
    n = min(len(y), len(mix), len(clean))
    y, mix, clean = y[:n], mix[:n], clean[:n]

    c = fftconvolve(y, mix[::-1], mode='full')
    ac = np.abs(c)
    max_lag = int(0.5 * SR)
    zero = len(mix) - 1
    lo_ok, hi_ok = max(0, zero - max_lag), min(len(ac), zero + max_lag)
    peak = lo_ok + int(np.argmax(ac[lo_ok:hi_ok]))
    lo = max(0, peak - 1)
    hi = min(len(ac) - 1, peak + 1)
    denom = (ac[lo] - 2 * ac[peak] + ac[hi])
    frac = 0.5 * (ac[lo] - ac[hi]) / denom if denom != 0 else 0.0
    lag = peak - (len(mix) - 1) + float(np.clip(frac, -0.5, 0.5))

    i0 = int(np.floor(lag))
    d = lag - i0
    if abs(d) > 1e-6:
        half = 16
        taps = np.arange(-half + 1, half + 1)
        h = np.sinc(taps - d) * np.hanning(2 * half)
        h /= h.sum()
        y = np.convolve(y, h, mode='same')
    lag = i0
    if lag >= 0:
        est, ref0, m = y[lag:], clean[:n - lag], mix[:n - lag]
    else:
        est, ref0, m = y[:n + lag], clean[-lag:], mix[-lag:]
    k = min(len(est), len(ref0))
    est, ref0, m = est[:k], ref0[:k], m[:k]

    gain = np.dot(m, ref0) / (np.dot(ref0, ref0) + 1e-12)
    ref = ref0 * gain

    fl, hop = 2048, 1024
    env = np.sqrt(np.lib.stride_tricks.sliding_window_view(ref, fl)[::hop] ** 2).mean(axis=1)
    act = np.repeat(env > env.max() * 10 ** (-35 / 20), hop)[:k]
    act = np.concatenate([act, np.zeros(k - len(act), bool)])
    quiet = ~act
    return {
        'delay_ms': 1000.0 * (lag + d) / SR,
        'out': si_sdr(est, ref),
        'mix': si_sdr(m, ref),
        'speech_left': 10 * np.log10((np.sum(est[act] ** 2) + 1e-12) / np.sum(ref[act] ** 2)),
        'music_quiet': 10 * np.log10((np.sum(est[quiet] ** 2) + 1e-12) / np.sum(m[quiet] ** 2)) if quiet.any() else float('nan'),
    }


def report(label, r):
    print(f"{label}delay {r['delay_ms']:+.2f} ms | SI-SDR out {r['out']:+.2f} dB  mix {r['mix']:+.2f} dB | "
          f"speech left {r['speech_left']:+.2f} dB | music in quiet frames {r['music_quiet']:+.2f} dB")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    opts = {}
    argv = sys.argv[1:]
    for i, a in enumerate(argv):
        if a.startswith('--') and i + 1 < len(argv):
            opts[a[2:]] = argv[i + 1]
    out_path, mix_path, clean_path = args[:3]
    win = float(opts.get('window', 0) or 0)
    pos = int(opts.get('positions', 5))

    if win <= 0:
        y, sr_y = read_wav(out_path)
        mix, sr_m = read_wav(mix_path)
        clean = np.load(clean_path).astype(np.float64)
        y, mix = to_rate(y, sr_y), to_rate(mix, sr_m)
        if len(clean) != len(mix):
            n = min(len(clean), len(mix))
            clean, mix = clean[:n], mix[:n]
        report('', score_arrays(y, mix, clean))
        return

    dur = min(wav_seconds(out_path), wav_seconds(mix_path))
    clean_mm = np.load(clean_path, mmap_mode='r')
    dur = min(dur, len(clean_mm) / SR)
    starts = [max(0.0, (dur - win) * i / max(1, pos - 1)) for i in range(pos)]
    rows = []
    for s in starts:
        y, sr_y = read_wav_slice(out_path, s, win)
        mix, sr_m = read_wav_slice(mix_path, s, win)
        y, mix = to_rate(y, sr_y), to_rate(mix, sr_m)
        c0 = int(round(s * SR))
        clean = np.asarray(clean_mm[c0:c0 + min(len(y), len(mix))]).astype(np.float64)
        r = score_arrays(y, mix, clean)
        rows.append(r)
        report(f"t={s:6.1f}s  ", r)
    keys = ['out', 'mix', 'speech_left', 'music_quiet']
    means = {k: float(np.mean([r[k] for r in rows])) for k in keys}
    means['delay_ms'] = float(np.mean([r['delay_ms'] for r in rows]))
    report('mean      ', means)
    print(f"gain over the mix {means['out'] - means['mix']:+.2f} dB over {len(rows)} windows of {win:g} s")


main()
