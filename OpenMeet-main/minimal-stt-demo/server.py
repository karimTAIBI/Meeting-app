"""
Minimal FastAPI WebSocket transcription server.
Receives raw 16-bit PCM (16 kHz mono) from the browser, runs faster-whisper
on 2-second windows, and pushes back JSON {"text": "...", "is_final": true}
for each segment. Each emitted window is a finalized transcription, so
is_final is always true here.

Run:
    pip install -r requirements.txt
    uvicorn server:app --host 0.0.0.0 --port 8000
"""
from __future__ import annotations

import asyncio
import logging

import numpy as np
from faster_whisper import WhisperModel
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
log = logging.getLogger("stt")

SAMPLE_RATE = 16_000
WINDOW_SECONDS = 2.0
WINDOW_SAMPLES = int(SAMPLE_RATE * WINDOW_SECONDS)
RMS_SILENCE_THRESHOLD = 0.001

log.info("Loading Whisper model (base, int8 cpu)...")
model = WhisperModel("base", device="cpu", compute_type="int8")
log.info("Model ready.")

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _transcribe(audio: np.ndarray) -> list[str]:
    """Blocking call — run inside a thread."""
    rms = float(np.sqrt(np.mean(audio ** 2))) if len(audio) else 0.0
    duration = len(audio) / SAMPLE_RATE
    log.debug("transcribe: duration=%.2fs rms=%.5f", duration, rms)

    if rms < RMS_SILENCE_THRESHOLD:
        log.debug("transcribe: silent audio, skipping (rms=%.5f)", rms)
        return []

    try:
        segments, _info = model.transcribe(
            audio,
            beam_size=1,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 400},
        )
        return [s.text.strip() for s in segments if s.text.strip()]
    except ValueError as exc:
        log.debug("transcribe: VAD produced no segments (rms=%.5f): %s", rms, exc)
        return []


@app.websocket("/ws/transcribe/{session_id}")
async def ws_transcribe(websocket: WebSocket, session_id: str) -> None:
    await websocket.accept()
    log.info("[%s] connected", session_id)

    buffer = np.zeros(0, dtype=np.float32)

    try:
        while True:
            msg = await websocket.receive()

            if msg.get("text"):
                # Control frames ({"action": "start", ...}) — just acknowledge
                log.info("[%s] control: %s", session_id, msg["text"][:80])
                continue

            raw = msg.get("bytes")
            if not raw:
                continue

            # 16-bit signed little-endian PCM → float32 in [-1, 1]
            pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
            buffer = np.concatenate([buffer, pcm])

            while len(buffer) >= WINDOW_SAMPLES:
                window = buffer[:WINDOW_SAMPLES]
                buffer = buffer[WINDOW_SAMPLES:]

                texts = await asyncio.to_thread(_transcribe, window)
                for text in texts:
                    log.info("[%s] -> %s", session_id, text)
                    await websocket.send_json({"text": text, "is_final": True})

    except WebSocketDisconnect:
        log.info("[%s] disconnected", session_id)
    except Exception as exc:
        log.exception("[%s] error: %s", session_id, exc)
