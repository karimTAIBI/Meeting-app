"""
Whisper transcription service (singleton).

Wraps faster-whisper's WhisperModel with:
  - lazy loading (model loads on first use or at startup)
  - thread-safe inference
  - structured output matching our schema
  - confidence normalisation (log-prob → [0, 1])
"""
from __future__ import annotations

import logging
import math
import threading
import time
from pathlib import Path
from typing import Generator

import numpy as np

from app.core.config import get_settings
from app.models.schemas import SpeakerSegment
from app.utils.audio_utils import audio_duration, compute_rms, is_silent

logger = logging.getLogger(__name__)
settings = get_settings()

# Module-level singleton
_model_instance: "WhisperService | None" = None
_model_lock = threading.Lock()


def get_whisper_service() -> "WhisperService":
    """Return the process-wide WhisperService, creating it on first call."""
    global _model_instance
    if _model_instance is None:
        with _model_lock:
            if _model_instance is None:
                _model_instance = WhisperService()
    return _model_instance


class WhisperService:
    """
    Thin, thread-safe wrapper around faster-whisper's WhisperModel.

    The model is loaded once and reused across all requests.  For concurrent
    requests, callers acquire `_infer_lock` so the underlying CTranslate2
    model is always accessed from one thread at a time.  If you need higher
    throughput, increase `NUM_WORKERS` in config (faster-whisper supports
    parallel batch inference natively with num_workers > 1).
    """

    def __init__(self) -> None:
        self._model = None
        self._infer_lock = threading.Lock()
        self._loaded = threading.Event()
        self._load_error: Exception | None = None

    # ── Lifecycle ─────────────────────────────────────────────────────────────

    def load(self) -> None:
        """Load the Whisper model.  Safe to call multiple times."""
        if self._loaded.is_set():
            return

        logger.info(
            "Loading Whisper model: size=%s device=%s compute_type=%s",
            settings.WHISPER_MODEL,
            settings.DEVICE,
            settings.COMPUTE_TYPE,
        )
        t0 = time.perf_counter()
        try:
            from faster_whisper import WhisperModel  # type: ignore

            self._model = WhisperModel(
                model_size_or_path=settings.WHISPER_MODEL.value,
                device=settings.DEVICE.value,
                compute_type=settings.COMPUTE_TYPE.value,
                cpu_threads=settings.CPU_THREADS,
                num_workers=settings.NUM_WORKERS,
                download_root=settings.MODELS_DIR,
            )
            elapsed = time.perf_counter() - t0
            logger.info("Whisper model loaded in %.2f s", elapsed)
            self._loaded.set()
        except Exception as exc:
            self._load_error = exc
            logger.exception("Failed to load Whisper model: %s", exc)
            raise

    def wait_until_ready(self, timeout: float = 120.0) -> bool:
        """Block until the model is loaded or timeout expires."""
        return self._loaded.wait(timeout=timeout)

    @property
    def is_ready(self) -> bool:
        return self._loaded.is_set()

    # ── Transcription ─────────────────────────────────────────────────────────

    def transcribe(
        self,
        audio: np.ndarray,
        language: str | None = None,
        initial_prompt: str | None = None,
    ) -> tuple[list[dict], str | None]:
        """
        Transcribe a float32 16 kHz mono audio array.

        Returns
        -------
        segments : list of raw segment dicts
            keys: text, start, end, avg_logprob, no_speech_prob
        detected_language : str or None
        """
        if not self.is_ready:
            raise RuntimeError("Whisper model is not loaded yet.")

        rms = compute_rms(audio)
        duration = audio_duration(audio)
        logger.debug("transcribe: duration=%.2fs rms=%.5f", duration, rms)

        if is_silent(audio):
            logger.debug("transcribe: skipping silent audio (rms=%.5f)", rms)
            return [], None

        lang = None if (language or settings.LANGUAGE) == "auto" else (language or settings.LANGUAGE)

        vad_params: dict = {}
        if settings.VAD_FILTER:
            vad_params = {
                "vad_filter": True,
                "vad_parameters": {
                    "min_silence_duration_ms": settings.VAD_MIN_SILENCE_MS,
                },
            }

        with self._infer_lock:
            try:
                segments_iter, info = self._model.transcribe(
                    audio,
                    language=lang,
                    initial_prompt=initial_prompt,
                    beam_size=5,
                    best_of=5,
                    temperature=0.0,
                    condition_on_previous_text=True,
                    word_timestamps=False,
                    **vad_params,
                )
                # Materialise the generator while lock is held
                raw_segments = list(segments_iter)
            except ValueError as exc:
                logger.debug("transcribe: VAD produced no segments (rms=%.5f): %s", rms, exc)
                return [], None

        detected_lang = getattr(info, "language", None)
        result = [
            {
                "text": seg.text.strip(),
                "start": seg.start,
                "end": seg.end,
                "avg_logprob": seg.avg_logprob,
                "no_speech_prob": seg.no_speech_prob,
            }
            for seg in raw_segments
            if seg.text.strip()
        ]
        return result, detected_lang

    def transcribe_to_segments(
        self,
        audio: np.ndarray,
        speaker_labels: list[str] | None = None,
        language: str | None = None,
    ) -> tuple[list[SpeakerSegment], str | None]:
        """
        High-level helper: returns typed SpeakerSegment objects.

        `speaker_labels` must have the same length as the returned Whisper
        segments if provided (used when batch diarization ran first).
        """
        raw, detected_lang = self.transcribe(audio, language=language)
        segments: list[SpeakerSegment] = []

        for i, seg in enumerate(raw):
            speaker = (
                speaker_labels[i]
                if speaker_labels and i < len(speaker_labels)
                else "SPEAKER_00"
            )
            confidence = _logprob_to_confidence(seg["avg_logprob"])
            segments.append(
                SpeakerSegment(
                    speaker_id=speaker,
                    text=seg["text"],
                    start=round(seg["start"], 3),
                    end=round(seg["end"], 3),
                    confidence=confidence,
                    language=detected_lang,
                )
            )

        return segments, detected_lang

    def transcribe_streaming(
        self,
        audio: np.ndarray,
        language: str | None = None,
    ) -> Generator[dict, None, None]:
        """
        Generator that yields raw segment dicts one by one.
        Useful for streaming WebSocket responses without buffering the full result.
        """
        if not self.is_ready:
            raise RuntimeError("Whisper model is not loaded yet.")

        rms = compute_rms(audio)
        logger.debug("transcribe_streaming: duration=%.2fs rms=%.5f", audio_duration(audio), rms)

        if is_silent(audio):
            logger.debug("transcribe_streaming: skipping silent audio (rms=%.5f)", rms)
            return

        lang = None if (language or settings.LANGUAGE) == "auto" else (language or settings.LANGUAGE)

        vad_params: dict = {}
        if settings.VAD_FILTER:
            vad_params = {
                "vad_filter": True,
                "vad_parameters": {"min_silence_duration_ms": settings.VAD_MIN_SILENCE_MS},
            }

        try:
            with self._infer_lock:
                segments_iter, info = self._model.transcribe(
                    audio,
                    language=lang,
                    beam_size=5,
                    temperature=0.0,
                    **vad_params,
                )
                for seg in segments_iter:
                    if seg.text.strip():
                        yield {
                            "text": seg.text.strip(),
                            "start": seg.start,
                            "end": seg.end,
                            "avg_logprob": seg.avg_logprob,
                            "language": getattr(info, "language", None),
                        }
        except ValueError as exc:
            logger.debug("transcribe_streaming: VAD produced no segments (rms=%.5f): %s", rms, exc)


# ── Helpers ────────────────────────────────────────────────────────────────────


def _logprob_to_confidence(avg_logprob: float) -> float:
    """
    Map Whisper's average log-probability to a [0, 1] confidence score.
    avg_logprob is typically in [-2, 0]; we clip and rescale.
    """
    # Clamp to a sensible range before exp
    clamped = max(-5.0, min(0.0, avg_logprob))
    # exp(0)=1.0, exp(-5)≈0.007
    raw = math.exp(clamped)
    # Rescale: exp(-5) → 0, exp(0) → 1
    low = math.exp(-5.0)
    return round((raw - low) / (1.0 - low), 4)
