"""
Lightweight speaker diarization service.

Strategy
--------
We keep a per-session registry of known speaker embeddings (MFCC mean vectors).
For every new audio segment we compute its embedding, then find the closest
existing speaker via cosine similarity.  If the closest speaker is below the
similarity threshold, the segment is assigned to a new speaker.

This avoids pyannote.audio's HuggingFace token requirement while still
delivering useful multi-speaker output for up to ~5–6 concurrent speakers.
For production use-cases with many speakers, swap this class for a pyannote
or Resemblyzer backend without touching the rest of the code.
"""
from __future__ import annotations

import logging
import threading
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

from app.core.config import get_settings
from app.utils.audio_utils import extract_mfcc

logger = logging.getLogger(__name__)
settings = get_settings()

_UNKNOWN = "SPEAKER_UNKNOWN"


@dataclass
class _SpeakerProfile:
    speaker_id: str
    # Running mean of all MFCC vectors seen for this speaker
    embedding: np.ndarray
    sample_count: int = 1


class SimpleDiarizer:
    """
    Session-scoped speaker tracker.
    Thread-safe via a simple lock (one diarizer per WebSocket session).
    """

    def __init__(
        self,
        max_speakers: int | None = None,
        similarity_threshold: float | None = None,
    ) -> None:
        self._max_speakers = max_speakers or settings.MAX_SPEAKERS
        self._threshold = similarity_threshold or settings.SPEAKER_SIMILARITY_THRESHOLD
        self._speakers: list[_SpeakerProfile] = []
        self._lock = threading.Lock()

    # ── Public API ─────────────────────────────────────────────────────────────

    def identify(self, audio: np.ndarray, sr: int = 16_000) -> str:
        """
        Given a mono float32 audio segment, return the closest speaker ID.
        Creates a new speaker profile if none is similar enough.
        """
        if not settings.ENABLE_DIARIZATION:
            return "SPEAKER_00"

        embedding = extract_mfcc(audio, sr)
        if embedding is None or np.all(embedding == 0):
            return _UNKNOWN

        with self._lock:
            return self._assign(embedding)

    def reset(self) -> None:
        """Clear all known speakers (call when a new meeting starts)."""
        with self._lock:
            self._speakers.clear()

    @property
    def num_speakers(self) -> int:
        return len(self._speakers)

    # ── Internal ───────────────────────────────────────────────────────────────

    def _assign(self, embedding: np.ndarray) -> str:
        if not self._speakers:
            return self._new_speaker(embedding)

        similarities = [
            _cosine_similarity(embedding, sp.embedding)
            for sp in self._speakers
        ]
        best_idx = int(np.argmax(similarities))
        best_sim = similarities[best_idx]

        logger.debug(
            "Speaker match: best=%.3f threshold=%.3f known_speakers=%d",
            best_sim,
            self._threshold,
            len(self._speakers),
        )

        if best_sim >= self._threshold:
            # Update running mean for the matched speaker
            sp = self._speakers[best_idx]
            sp.embedding = _running_mean(sp.embedding, embedding, sp.sample_count)
            sp.sample_count += 1
            return sp.speaker_id

        if len(self._speakers) >= self._max_speakers:
            # Fallback to closest when we've hit the cap
            logger.warning(
                "Max speakers (%d) reached; assigning to closest speaker.",
                self._max_speakers,
            )
            return self._speakers[best_idx].speaker_id

        return self._new_speaker(embedding)

    def _new_speaker(self, embedding: np.ndarray) -> str:
        idx = len(self._speakers)
        speaker_id = f"SPEAKER_{idx:02d}"
        self._speakers.append(_SpeakerProfile(speaker_id=speaker_id, embedding=embedding))
        logger.info("New speaker registered: %s", speaker_id)
        return speaker_id


# ── Standalone diarizer for HTTP (stateless, single-pass) ─────────────────────


class BatchDiarizer:
    """
    Segment a full recording into speaker-labelled chunks.
    Used by the POST /transcribe endpoint where the entire audio is available.
    Uses K-Means clustering on MFCC features of fixed-length frames.
    """

    def __init__(self, n_speakers: int = 2) -> None:
        self._n_speakers = max(1, n_speakers)

    def diarize(
        self,
        audio: np.ndarray,
        segment_boundaries: list[tuple[float, float]],
        sr: int = 16_000,
    ) -> list[str]:
        """
        Assign a speaker label to each (start, end) segment.

        Parameters
        ----------
        audio:               full mono float32 audio at `sr`
        segment_boundaries:  list of (start_s, end_s) from Whisper output
        sr:                  sample rate

        Returns
        -------
        List of speaker ID strings, one per segment.
        """
        if not settings.ENABLE_DIARIZATION or len(segment_boundaries) == 0:
            return ["SPEAKER_00"] * len(segment_boundaries)

        embeddings = []
        for start, end in segment_boundaries:
            s = int(start * sr)
            e = int(end * sr)
            chunk = audio[s:e] if e > s else np.zeros(512, dtype=np.float32)
            embeddings.append(extract_mfcc(chunk, sr))

        X = np.array(embeddings, dtype=np.float32)

        # Decide how many clusters to try
        n_clusters = min(self._n_speakers, len(segment_boundaries))

        if n_clusters == 1 or len(segment_boundaries) == 1:
            return ["SPEAKER_00"] * len(segment_boundaries)

        try:
            from sklearn.cluster import KMeans  # type: ignore
            from sklearn.preprocessing import normalize  # type: ignore

            X_norm = normalize(X)
            km = KMeans(n_clusters=n_clusters, n_init=10, random_state=42)
            labels = km.fit_predict(X_norm)
            return [f"SPEAKER_{i:02d}" for i in labels]

        except ImportError:
            logger.warning("scikit-learn not installed; skipping batch diarization.")
            return ["SPEAKER_00"] * len(segment_boundaries)
        except Exception as exc:
            logger.error("Batch diarization failed: %s", exc)
            return ["SPEAKER_00"] * len(segment_boundaries)


# ── Math helpers ──────────────────────────────────────────────────────────────


def _cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    denom = (np.linalg.norm(a) * np.linalg.norm(b)) + 1e-9
    return float(np.dot(a, b) / denom)


def _running_mean(
    current: np.ndarray, new: np.ndarray, n: int
) -> np.ndarray:
    """Incremental mean update: mean_n+1 = (n * mean_n + x) / (n + 1)."""
    return (current * n + new) / (n + 1)
