"""
OpenMeet — Transcription Microservice
======================================
FastAPI application exposing:

  GET  /health                        → service liveness & model status
  POST /transcribe                    → upload audio file, get full transcript
  WS   /ws/transcribe/{session_id}    → real-time streaming transcription

Audio pipeline
--------------
  Raw bytes  →  audio_utils (decode + resample to 16 kHz mono float32)
             →  whisper_service (faster-whisper)
             →  diarization_service (MFCC + cosine clustering)
             →  SpeakerSegment[]  →  JSON response / WS push
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import (
    FastAPI,
    File,
    Form,
    HTTPException,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import get_settings
from app.core.logging_config import configure_logging
from app.models.schemas import (
    AudioFormat,
    HealthResponse,
    TranscriptionResponse,
    TranscriptionStatus,
    WSClientMessage,
    WSTranscriptionChunk,
)
from app.services.diarization import BatchDiarizer
from app.services.session_manager import get_session_manager, process_session_audio
from app.services.whisper_service import get_whisper_service
from app.utils.audio_utils import audio_duration, bytes_to_float32

configure_logging()
logger = logging.getLogger(__name__)
settings = get_settings()


# ── Lifespan ───────────────────────────────────────────────────────────────────


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Load the Whisper model on startup; clean up on shutdown."""
    logger.info(
        "Starting transcription service | model=%s device=%s",
        settings.WHISPER_MODEL,
        settings.DEVICE,
    )
    # Load model in a thread pool so the event loop stays unblocked
    whisper = get_whisper_service()
    try:
        await asyncio.to_thread(whisper.load)
    except Exception as exc:
        logger.critical("Cannot start: Whisper model failed to load. %s", exc)
        # Allow the server to start anyway — /health will report degraded
    yield
    logger.info("Transcription service shutting down.")


# ── App ────────────────────────────────────────────────────────────────────────


app = FastAPI(
    title="OpenMeet Transcription Service",
    description="Real-time speech-to-text with speaker diarization, powered by faster-whisper.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # tighten in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Routes ─────────────────────────────────────────────────────────────────────


@app.get("/health", response_model=HealthResponse, tags=["meta"])
async def health() -> HealthResponse:
    """Liveness + readiness probe."""
    whisper = get_whisper_service()
    return HealthResponse(
        status="healthy" if whisper.is_ready else "starting",
        model_loaded=whisper.is_ready,
        device=settings.DEVICE.value,
        model_size=settings.WHISPER_MODEL.value,
    )


@app.post("/transcribe", response_model=TranscriptionResponse, tags=["transcription"])
async def transcribe_file(
    audio: UploadFile = File(..., description="Audio file (WAV, WebM, OGG, MP3, or raw PCM)"),
    language: str = Form(
        default="auto",
        description="Language code (e.g. 'en', 'fr') or 'auto' for detection.",
    ),
    fmt: AudioFormat = Form(
        default=AudioFormat.WAV,
        description="Audio container format.",
    ),
    max_speakers: int = Form(
        default=2,
        ge=1,
        le=10,
        description="Expected number of speakers (used for batch diarization).",
    ),
) -> TranscriptionResponse:
    """
    Upload an audio file and receive a full transcript with speaker labels.

    The entire file is processed in one shot (not streaming).
    For continuous real-time transcription use the WebSocket endpoint.
    """
    whisper = get_whisper_service()
    if not whisper.is_ready:
        raise HTTPException(503, "Model is still loading. Try again in a few seconds.")

    raw_bytes = await audio.read()
    if not raw_bytes:
        raise HTTPException(400, "Uploaded file is empty.")

    t0 = time.perf_counter()

    try:
        audio_array = await asyncio.to_thread(
            bytes_to_float32, raw_bytes, fmt.value
        )
    except Exception as exc:
        logger.warning("Audio decode failed: %s", exc)
        raise HTTPException(400, f"Could not decode audio: {exc}") from exc

    duration = audio_duration(audio_array)
    if duration > settings.MAX_AUDIO_DURATION_S:
        raise HTTPException(
            413,
            f"Audio too long ({duration:.1f}s). Max is {settings.MAX_AUDIO_DURATION_S}s.",
        )

    lang = None if language == "auto" else language

    # Run Whisper
    try:
        raw_segs, detected_lang = await asyncio.to_thread(
            whisper.transcribe, audio_array, lang
        )
    except Exception as exc:
        logger.exception("Transcription failed: %s", exc)
        raise HTTPException(500, f"Transcription error: {exc}") from exc

    # Batch diarization
    boundaries = [(s["start"], s["end"]) for s in raw_segs]
    diarizer = BatchDiarizer(n_speakers=max_speakers)
    try:
        speaker_labels = await asyncio.to_thread(
            diarizer.diarize, audio_array, boundaries
        )
    except Exception as exc:
        logger.warning("Diarization failed, using single speaker: %s", exc)
        speaker_labels = ["SPEAKER_00"] * len(raw_segs)

    from app.services.whisper_service import _logprob_to_confidence
    from app.models.schemas import SpeakerSegment

    segments = [
        SpeakerSegment(
            speaker_id=speaker_labels[i] if i < len(speaker_labels) else "SPEAKER_00",
            text=seg["text"],
            start=round(seg["start"], 3),
            end=round(seg["end"], 3),
            confidence=_logprob_to_confidence(seg["avg_logprob"]),
            language=detected_lang,
        )
        for i, seg in enumerate(raw_segs)
    ]

    full_text = " ".join(s.text for s in segments)
    processing_ms = (time.perf_counter() - t0) * 1000

    logger.info(
        "Transcribed %.1fs audio → %d segments | lang=%s | %.0fms",
        duration,
        len(segments),
        detected_lang,
        processing_ms,
    )

    return TranscriptionResponse(
        status=TranscriptionStatus.OK,
        session_id=str(uuid.uuid4()),
        duration=round(duration, 3),
        language=detected_lang,
        segments=segments,
        full_text=full_text,
        processing_time_ms=round(processing_ms, 1),
    )


@app.websocket("/ws/transcribe/{session_id}")
async def ws_transcribe(
    websocket: WebSocket,
    session_id: str,
) -> None:
    """
    Real-time streaming transcription over WebSocket.

    Protocol
    --------
    Client → Server:
      • Binary frames:  raw audio bytes (PCM 16-bit LE at 16 kHz mono by default,
                        or any format supported by bytes_to_float32).
      • Text frames:    JSON-encoded WSClientMessage for control (start/stop/ping).

    Server → Client:
      • Text frames:    JSON-encoded WSTranscriptionChunk.
                        type="partial" while streaming, type="final" on disconnect.

    Usage
    -----
    1. Connect to /ws/transcribe/<any-uuid>.
    2. Optionally send {"action":"start","language":"fr"} to configure.
    3. Stream binary audio chunks.
    4. On disconnect the server flushes remaining audio and sends type="final".
    """
    await websocket.accept()
    sm = get_session_manager()
    # Use the URL session_id directly if it's a valid UUID, otherwise generate one
    session = sm.create(session_id=session_id if _is_valid_uuid(session_id) else None)

    logger.info("WS connected: %s", session.session_id)

    # Thread-safe push back to the WS
    send_queue: asyncio.Queue[WSTranscriptionChunk | None] = asyncio.Queue()

    def on_chunk(chunk: WSTranscriptionChunk) -> None:
        try:
            send_queue.put_nowait(chunk)
        except asyncio.QueueFull:
            logger.warning("Send queue full for session %s; dropping chunk.", session.session_id)

    async def sender() -> None:
        """Consume the queue and write to the WebSocket."""
        while True:
            chunk = await send_queue.get()
            if chunk is None:
                break
            try:
                await websocket.send_text(chunk.model_dump_json())
            except Exception:
                break

    sender_task = asyncio.create_task(sender())

    try:
        while True:
            message = await websocket.receive()

            # ── Control message ──────────────────────────────────────────────
            if message.get("text"):
                try:
                    ctrl = WSClientMessage.model_validate_json(message["text"])
                except Exception:
                    ctrl = WSClientMessage(action="ping")

                if ctrl.action == "ping":
                    pong = WSTranscriptionChunk(
                        type="pong",
                        session_id=session.session_id,
                        sequence=session.next_sequence(),
                    )
                    await websocket.send_text(pong.model_dump_json())

                elif ctrl.action == "start":
                    session.language = ctrl.language
                    if ctrl.sample_rate:
                        session.sample_rate = ctrl.sample_rate
                    logger.info(
                        "Session %s configured: lang=%s sr=%d",
                        session.session_id,
                        session.language,
                        session.sample_rate,
                    )

                elif ctrl.action == "stop":
                    break

            # ── Audio data ───────────────────────────────────────────────────
            elif message.get("bytes"):
                raw = message["bytes"]
                try:
                    audio_chunk = await asyncio.to_thread(
                        bytes_to_float32, raw, "pcm", session.sample_rate
                    )
                    session.push_audio(audio_chunk)
                except Exception as exc:
                    logger.warning("Chunk decode error in session %s: %s", session.session_id, exc)
                    continue

                # Process any ready windows without blocking the loop
                await process_session_audio(session, on_chunk, is_final=False)

    except WebSocketDisconnect:
        logger.info("WS disconnected: %s", session.session_id)
    except Exception as exc:
        logger.exception("Unexpected WS error in session %s: %s", session.session_id, exc)
    finally:
        # Flush remaining audio and send final chunk
        await process_session_audio(session, on_chunk, is_final=True)
        await send_queue.put(None)   # signal sender to exit
        await sender_task
        sm.remove(session.session_id)


# ── Helpers ────────────────────────────────────────────────────────────────────


def _is_valid_uuid(value: str) -> bool:
    try:
        uuid.UUID(value)
        return True
    except ValueError:
        return False
