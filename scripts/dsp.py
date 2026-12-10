"""The STFT the separator works in. Lifted verbatim from the spike so the committed copy has no
dependency on onnxruntime, which the separator does not use.
"""
import numpy as np

def hann(n):
    return np.hanning(n+1)[:-1].astype(np.float32)

def stft(x, n_fft, hop, center=True):
    if center:
        x = np.pad(x, ((0,0),(n_fft//2, n_fft//2)), mode='reflect')
    win = hann(n_fft)
    fr = np.lib.stride_tricks.sliding_window_view(x, n_fft, axis=-1)[:, ::hop]
    S = np.fft.rfft(fr*win, axis=-1)          # [ch,T,bins]
    return S.transpose(0,2,1).astype(np.complex64), win

def istft(S, n_fft, hop, length, win):
    fr = np.fft.irfft(S.transpose(0,2,1), n=n_fft, axis=-1).astype(np.float32)  # [ch,T,n]
    fr *= win
    ch, T, n = fr.shape
    out = np.zeros((ch, (T-1)*hop+n))
    wsum = np.zeros((T-1)*hop+n, dtype=np.float32)
    w2 = win*win
    for i in range(T):
        out[:, i*hop:i*hop+n] += fr[:, i]
        wsum[i*hop:i*hop+n] += w2
    out /= np.maximum(wsum, 1e-9)
    return out[:, n_fft//2: n_fft//2+length]
