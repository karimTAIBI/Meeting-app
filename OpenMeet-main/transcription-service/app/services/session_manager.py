"""
WebSocket session management for real-time streaming transcription.

Each connected client gets a Session object that holds:
  - an audio ring-buffer  (accumulates incoming PCM chunks)
  - a SimpleDiarizer      (tracks speakers within the session)
  - a sequence counter    (for ordered WebSocket messages)

The SessionManager is a process-wide singleton accessed via get_session_manager().
"""
from __future__ import annotations

import asyncio
import logging
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import Callable

import numpy as np

from app.core.config import get_settings
from app.models.schemas import SpeakerSegment, WSTranscriptionChunk
from app.services.diarization import SimpleDiarizer
from app.services.whisper_service import _logprob_to_confidence, get_whisper_service
from app.utils.audio_utils import TARGET_SR, bytes_to_float32, audio_duration

logger = logging.getLogger(__name__)
settings = get_settings()

# Type alias for the callback used to push results back to the WebSocket
ChunkCallback = Callable[[WSTranscriptionChunk], None]


@dataclass
class Session:
    session_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    language: str | None = None
    sample_rate: int = TARGET_SR
    # Note: session_id can be overridden at construction time

    # Audio accumulation buffer (float32 samples)
    _buffer: np.ndarray = field(default_factory=lambda: np.array([], dtype=np.float32))
    _overlap: np.ndarray = field(default_factory=lambda: np.array([], dtype=np.float32))
    _sequence: int = 0
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _diarizer: SimpleDiarizer = field(default_factory=SimpleDiarizer)
    _created_at: float = field(default_factory=time.time)

    def push_audio(self, chunk: np.ndarray) -> None:
        with self._lock:
            self._buffer = np.concatenate([self._buffer, chunk])

    def pop_window(self) -> np.ndarray | None:
        """
        Return a chunk_s window of audio (with overlap prepended) if the
        buffer has accumulated enough, then advance the buffer.
        Returns None if not enough audio yet.
        """
        chunk_samples = int(settings.STREAM_CHUNK_S * TARGET_SR)
        overlap_samples = int(settings.STREAM_OVERLAP_S * TARGET_SR)

        with self._lock:
            if len(self._buffer) < chunk_samples:
                return None

            window = np.concatenate([self._overlap, self._buffer[:chunk_samples]])
            # Keep the last overlap_samples as the next window's prefix
            self._overlap = self._buffer[chunk_samples - overlap_samples : chunk_samples]
            self._buffer = self._buffer[chunk_samples:]
            return window

    def drain(self) -> np.ndarray | None:
        """Return remaining buffered audio (call on disconnect)."""
        with self._lock:
            if len(self._buffer) == 0:
                return None
            audio = np.concatenate([self._overlap, self._buffer])
            self._buffer = np.array([], dtype=np.float32)
            self._overlap = np.array([], dtype=np.float32)
            return audio

    def next_sequence(self) -> int:
        with self._lock:
            seq = self._sequence
            self._sequence += 1
            return seq

    @property
    def diarizer(self) -> SimpleDiarizer:
        return self._diarizer

    @property
    def age_s(self) -> float:
        return time.time() - self._created_at


class SessionManager:
    """Process-wide registry of active streaming sessions."""

    def __init__(self) -> None:
        self._sessions: dict[str, Session] = {}
        self._lock = threading.Lock()

    def create(
        self,
        session_id: str | None = None,
        language: str | None = None,
        sample_rate: int = TARGET_SR,
    ) -> Session:
        session = Session(
            session_id=session_id or str(uuid.uuid4()),
            language=language,
            sample_rate=sample_rate,
        )
        with self._lock:
            self._sessions[session.session_id] = session
        logger.info("Session created: %s", session.session_id)
        return session

    def get(self, session_id: str) -> Session | None:
        return self._sessions.get(session_id)

    def remove(self, session_id: str) -> None:
        with self._lock:
            self._sessions.pop(session_id, None)
        logger.info("Session removed: %s", session_id)

    @property
    def active_count(self) -> int:
        return len(self._sessions)


# Process-wide singleton
_session_manager: SessionManager | None = None
_sm_lock = threading.Lock()


def get_session_manager() -> SessionManager:
    global _session_manager
    if _session_manager is None:
        with _sm_lock:
            if _session_manager is None:
                _session_manager = SessionManager()
    return _session_manager


# ── Async worker ───────────────────────────────────────────────────────────────


async def process_session_audio(
    session: Session,
    callback: ChunkCallback,
    is_final: bool = False,
) -> None:
    """
    Drain audio windows from the session buffer, transcribe, diarize,
    and invoke `callback` with each WSTranscriptionChunk.

    Runs in a thread pool via asyncio.to_thread so it doesn't block the
    event loop.
    """
    whisper = get_whisper_service()

    async def _run_window(audio: np.ndarray, final: bool) -> None:
        if audio_duration(audio) < 0.3:  # skip silences / tiny slivers
            return

        try:
            # Identify speaker for the whole window
            speaker_id = await asyncio.to_thread(session.diarizer.identify, audio)

            # Transcribe in thread pool
            raw_segs, detected_lang = await asyncio.to_thread(
                whisper.transcribe, audio, session.language
            )

            if not raw_segs:
                return

            typed_segs = [
                SpeakerSegment(
                    speaker_id=speaker_id,
                    text=seg["text"],
                    start=round(seg["start"], 3),
                    end=round(seg["end"], 3),
                    confidence=_logprob_to_confidence(seg["avg_logprob"]),
                    language=detected_lang,
                )
                for seg in raw_segs
            ]

            chunk = WSTranscriptionChunk(
                type="final" if final else "partial",
                session_id=session.session_id,
                sequence=session.next_sequence(),
                segments=typed_segs,
                is_final=final,
            )
            callback(chunk)

        except Exception as exc:
            logger.exception("Error processing audio window in session %s: %s", session.session_id, exc)
            callback(
                WSTranscriptionChunk(
                    type="error",
                    session_id=session.session_id,
                    sequence=session.next_sequence(),
                    error=str(exc),
                )
            )

    if is_final:
        # Drain everything remaining
        leftover = session.drain()
        if leftover is not None:
            await _run_window(leftover, final=True)
    else:
        # Process as many full windows as are available
        while True:
            window = session.pop_window()
            if window is None:
                break
            await _run_window(window, final=False)
