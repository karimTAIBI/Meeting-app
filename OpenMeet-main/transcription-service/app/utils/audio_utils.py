"""
Audio format conversion utilities.

All paths ultimately produce a float32 numpy array at SAMPLE_RATE (16 kHz)
mono, which is what faster-whisper expects.
"""
from __future__ import annotations

import io
import logging
import struct
import wave
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    pass

logger = logging.getLogger(__name__)

TARGET_SR = 16_000  # Hz — Whisper requirement


# ── Public helpers ─────────────────────────────────────────────────────────────


def bytes_to_float32(
    audio_bytes: bytes,
    fmt: str = "wav",
    source_sr: int | None = None,
) -> np.ndarray:
    """
    Convert raw audio bytes → float32 numpy array at 16 kHz mono.

    Supported formats: wav, webm, ogg, mp3, pcm (raw 16-bit LE).
    Falls back to soundfile for anything else.
    """
    fmt = fmt.lower().strip(".")

    if fmt == "pcm":
        return _pcm_to_float32(audio_bytes, source_sr or TARGET_SR)
    if fmt == "wav":
        return _wav_to_float32(audio_bytes)

    # For WebM, OGG, MP3, etc. — decode with PyAV (av) then resample
    return _av_to_float32(audio_bytes, fmt)


def float32_to_pcm16(audio: np.ndarray) -> bytes:
    """Encode float32 array → 16-bit signed PCM bytes."""
    clipped = np.clip(audio, -1.0, 1.0)
    return (clipped * 32767).astype(np.int16).tobytes()


def resample(audio: np.ndarray, orig_sr: int, target_sr: int = TARGET_SR) -> np.ndarray:
    """Simple linear-interpolation resample (scipy used when available)."""
    if orig_sr == target_sr:
        return audio
    try:
        from scipy.signal import resample_poly
        from math import gcd

        g = gcd(orig_sr, target_sr)
        return resample_poly(audio, target_sr // g, orig_sr // g).astype(np.float32)
    except ImportError:
        # Fallback: numpy linear interpolation
        ratio = target_sr / orig_sr
        new_len = int(len(audio) * ratio)
        return np.interp(
            np.linspace(0, len(audio) - 1, new_len),
            np.arange(len(audio)),
            audio,
        ).astype(np.float32)


def audio_duration(audio: np.ndarray, sr: int = TARGET_SR) -> float:
    """Return duration in seconds."""
    return len(audio) / sr


def compute_rms(audio: np.ndarray) -> float:
    """Return RMS amplitude of a float32 audio array."""
    if len(audio) == 0:
        return 0.0
    return float(np.sqrt(np.mean(audio ** 2)))


def is_silent(audio: np.ndarray, threshold: float = 0.001) -> bool:
    """Return True if the audio is below the RMS silence threshold."""
    return compute_rms(audio) < threshold


def extract_mfcc(audio: np.ndarray, sr: int = TARGET_SR, n_mfcc: int = 13) -> np.ndarray:
    """
    Compute mean MFCC feature vector for a mono float32 audio array.
    Used by the diarization service for speaker embedding.
    Returns shape (n_mfcc,).
    """
    try:
        import librosa  # type: ignore

        mfcc = librosa.feature.mfcc(y=audio, sr=sr, n_mfcc=n_mfcc)
        return np.mean(mfcc, axis=1).astype(np.float32)
    except ImportError:
        # Minimal DFT-based fallback (no librosa)
        return _naive_mfcc(audio, sr, n_mfcc)


# ── Internal helpers ───────────────────────────────────────────────────────────


def _pcm_to_float32(raw: bytes, source_sr: int) -> np.ndarray:
    """Decode raw 16-bit signed little-endian PCM."""
    n_samples = len(raw) // 2
    audio = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if source_sr != TARGET_SR:
        audio = resample(audio, source_sr)
    return audio


def _wav_to_float32(wav_bytes: bytes) -> np.ndarray:
    """Decode WAV bytes using stdlib wave module (no extra deps)."""
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())

    # Decode sample width
    if sampwidth == 2:
        dtype = np.int16
        scale = 32768.0
    elif sampwidth == 4:
        dtype = np.int32
        scale = 2**31
    elif sampwidth == 1:
        dtype = np.uint8
        scale = 128.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth}")

    audio = np.frombuffer(raw, dtype=dtype).astype(np.float32) / scale

    # Mix down to mono
    if n_channels > 1:
        audio = audio.reshape(-1, n_channels).mean(axis=1)

    # Resample if needed
    if framerate != TARGET_SR:
        audio = resample(audio, framerate)

    return audio


def _av_to_float32(data: bytes, fmt: str) -> np.ndarray:
    """
    Decode any container format (WebM, OGG, MP3, …) using PyAV.
    Returns float32 mono array at TARGET_SR.
    """
    try:
        import av  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "PyAV is required to decode non-WAV audio. "
            "Install it via: pip install av"
        ) from exc

    frames: list[np.ndarray] = []
    source_sr: int | None = None

    with av.open(io.BytesIO(data), format=fmt if fmt != "pcm" else None) as container:
        for stream in container.streams.audio:
            source_sr = stream.rate
            break

        resampler = av.AudioResampler(
            format="fltp",  # planar float
            layout="mono",
            rate=TARGET_SR,
        )

        for packet in container.demux(audio=0):
            for frame in packet.decode():
                for resampled in resampler.resample(frame):
                    arr = resampled.to_ndarray()  # shape: (1, samples)
                    frames.append(arr[0])

        # Flush resampler
        for resampled in resampler.resample(None):
            frames.append(resampled.to_ndarray()[0])

    if not frames:
        raise ValueError("No audio frames decoded from input data.")

    return np.concatenate(frames).astype(np.float32)


def _naive_mfcc(audio: np.ndarray, sr: int, n_mfcc: int) -> np.ndarray:
    """
    Bare-minimum MFCC substitute when librosa is absent.
    Returns energy in n_mfcc log-spaced frequency bands.
    """
    n_fft = 512
    hop = n_fft // 2
    frames = [
        audio[i : i + n_fft]
        for i in range(0, len(audio) - n_fft, hop)
    ]
    if not frames:
        return np.zeros(n_mfcc, dtype=np.float32)

    spectrum = np.array([np.abs(np.fft.rfft(f * np.hanning(len(f)))) for f in frames])
    freqs = np.fft.rfftfreq(n_fft, 1 / sr)
    bands = np.logspace(np.log10(80), np.log10(sr / 2), n_mfcc + 1)

    features = np.zeros(n_mfcc, dtype=np.float32)
    for i in range(n_mfcc):
        mask = (freqs >= bands[i]) & (freqs < bands[i + 1])
        features[i] = spectrum[:, mask].mean() if mask.any() else 0.0

    return features
