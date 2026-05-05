"""
Pydantic v2 schemas for all API request/response payloads.
"""
from __future__ import annotations

from enum import Enum
from typing import Literal

from pydantic import BaseModel, Field


# ── Enums ─────────────────────────────────────────────────────────────────────


class AudioFormat(str, Enum):
    WAV = "wav"
    WEBM = "webm"
    OGG = "ogg"
    MP3 = "mp3"
    PCM = "pcm"   # raw 16-bit PCM, 16 kHz, mono


class TranscriptionStatus(str, Enum):
    OK = "ok"
    ERROR = "error"
    PARTIAL = "partial"  # still streaming, more to come


# ── Shared building blocks ─────────────────────────────────────────────────────


class SpeakerSegment(BaseModel):
    """One continuous speech segment from a single speaker."""

    speaker_id: str = Field(
        description="Opaque speaker label, e.g. 'SPEAKER_00'",
        examples=["SPEAKER_00"],
    )
    text: str = Field(description="Transcribed text for this segment.")
    start: float = Field(description="Segment start time in seconds.", ge=0)
    end: float = Field(description="Segment end time in seconds.", ge=0)
    confidence: float = Field(
        description="Mean token-level log-probability mapped to [0, 1].",
        ge=0.0,
        le=1.0,
    )
    language: str | None = Field(
        default=None,
        description="Detected language code (ISO 639-1), e.g. 'en'.",
    )


# ── HTTP endpoints ─────────────────────────────────────────────────────────────


class TranscriptionResponse(BaseModel):
    """Response for POST /transcribe."""

    status: TranscriptionStatus
    session_id: str | None = None
    duration: float = Field(description="Audio duration in seconds.", ge=0)
    language: str | None = Field(default=None, description="Auto-detected language.")
    segments: list[SpeakerSegment] = Field(default_factory=list)
    full_text: str = Field(
        default="",
        description="Concatenation of all segment texts.",
    )
    processing_time_ms: float = Field(
        description="Wall-clock time spent in transcription (ms).", ge=0
    )
    error: str | None = None


# ── WebSocket messages ─────────────────────────────────────────────────────────


class WSClientMessage(BaseModel):
    """JSON envelope the client may send over the WebSocket for control."""

    action: Literal["start", "stop", "ping"] = "ping"
    language: str | None = None     # override per-session language
    sample_rate: int | None = None  # client-declared PCM sample rate


class WSTranscriptionChunk(BaseModel):
    """Partial result pushed to the client while streaming."""

    type: Literal["partial", "final", "error", "pong"] = "partial"
    session_id: str
    sequence: int = Field(description="Monotonically increasing chunk counter.")
    segments: list[SpeakerSegment] = Field(default_factory=list)
    is_final: bool = False
    error: str | None = None


# ── Health ────────────────────────────────────────────────────────────────────


class HealthResponse(BaseModel):
    status: Literal["healthy", "degraded", "starting"] = "healthy"
    model_loaded: bool
    device: str
    model_size: str
    version: str = "1.0.0"
