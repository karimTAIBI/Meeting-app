# OpenMeet — Transcription Microservice

Real-time Speech-to-Text with speaker diarization, built with **faster-whisper** and **FastAPI**.

```
POST  /transcribe            → upload audio, get full transcript (HTTP)
WS    /ws/transcribe/{id}    → stream audio chunks, receive partial transcripts
GET   /health                → liveness + readiness probe
```

---

## Features

| Feature | Detail |
|---|---|
| **STT Engine** | [faster-whisper](https://github.com/SYSTRAN/faster-whisper) (CTranslate2 backend) |
| **Models** | `tiny` → `large-v3` — switchable via env var |
| **Device** | CPU (int8 quantized) or CUDA GPU (float16) |
| **VAD** | Built-in Silero VAD filters out silence before transcription |
| **Diarization** | MFCC + cosine similarity (streaming) / KMeans clustering (batch) |
| **Streaming** | WebSocket with sliding window + overlap to avoid boundary artifacts |
| **Formats** | WAV, WebM, OGG, MP3, raw PCM (16-bit LE) |
| **Output** | `speaker_id`, `text`, `start`, `end`, `confidence`, `language` |

---

## Quick Start (Local Python)

### Prerequisites

- Python 3.11+
- `ffmpeg` in PATH (for WebM / OGG / MP3 decoding)
- CUDA 12.1 + cuDNN 8 (GPU only)

### Install & Run

```bash
cd transcription-service

# Create a virtual environment
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate

# Install dependencies
pip install -r requirements.txt

# Configure (copy and edit)
cp .env.example .env

# Start the server
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

The first run downloads the Whisper model (~140 MB for `base`) into `./models/`.

### Test it

```bash
# Health check
curl http://localhost:8000/health

# Transcribe a WAV file
curl -X POST http://localhost:8000/transcribe \
  -F "audio=@your_file.wav;type=audio/wav" \
  -F "language=auto" \
  -F "fmt=wav" \
  -F "max_speakers=2"
```

---

## Docker

### CPU (default)

```bash
# Build
docker build --target cpu -t openmeet-transcription:cpu .

# Run
docker run -p 8010:8000 \
  -v whisper_cache:/app/models \
  -e WHISPER_MODEL=base \
  openmeet-transcription:cpu
```

### GPU

```bash
docker build --target gpu -t openmeet-transcription:gpu .

docker run --gpus all -p 8010:8000 \
  -v whisper_cache:/app/models \
  -e WHISPER_MODEL=medium \
  -e COMPUTE_TYPE=float16 \
  openmeet-transcription:gpu
```

### Docker Compose

```bash
# CPU (default)
docker compose --profile cpu up

# GPU
docker compose --profile gpu up

# Scale CPU workers (note: each worker loads its own model copy)
docker compose --profile cpu up --scale transcription-cpu=2
```

---

## Configuration

All settings are environment variables. Copy `.env.example` to `.env`.

| Variable | Default | Description |
|---|---|---|
| `WHISPER_MODEL` | `base` | Model size: `tiny`, `base`, `small`, `medium`, `large-v3` |
| `DEVICE` | `cpu` | `cpu` or `cuda` |
| `COMPUTE_TYPE` | `int8` | Quantization: `int8` (CPU), `float16` (GPU), `float32` |
| `CPU_THREADS` | `4` | CTranslate2 CPU threads |
| `LANGUAGE` | `auto` | Language code (`en`, `fr`, `ar`, …) or `auto` |
| `VAD_FILTER` | `true` | Enable built-in silence filtering |
| `VAD_MIN_SILENCE_MS` | `500` | Min silence duration for VAD |
| `STREAM_CHUNK_S` | `3.0` | Audio window size for streaming (seconds) |
| `STREAM_OVERLAP_S` | `0.5` | Overlap between consecutive windows (seconds) |
| `ENABLE_DIARIZATION` | `true` | Enable speaker diarization |
| `MAX_SPEAKERS` | `10` | Maximum tracked speakers per session |
| `SPEAKER_SIMILARITY_THRESHOLD` | `0.82` | Cosine similarity cutoff for speaker re-identification |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, `ERROR` |

### Model Selection Guide

| Model | Size | Speed (CPU) | Speed (GPU) | Accuracy |
|---|---|---|---|---|
| `tiny` | 75 MB | ~10× real-time | ~80× | Low |
| `base` | 145 MB | ~7× real-time | ~60× | Fair |
| `small` | 483 MB | ~4× real-time | ~30× | Good |
| `medium` | 1.5 GB | ~2× real-time | ~15× | Very good |
| `large-v3` | 3 GB | ~1× real-time | ~8× | Best |

---

## API Reference

### `GET /health`

```json
{
  "status": "healthy",
  "model_loaded": true,
  "device": "cpu",
  "model_size": "base",
  "version": "1.0.0"
}
```

---

### `POST /transcribe`

**Form fields**

| Field | Type | Default | Description |
|---|---|---|---|
| `audio` | file | required | Audio file |
| `language` | string | `"auto"` | Language code or `"auto"` |
| `fmt` | string | `"wav"` | `wav`, `webm`, `ogg`, `mp3`, `pcm` |
| `max_speakers` | int | `2` | Expected speaker count (1–10) |

**Response**

```json
{
  "status": "ok",
  "session_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "duration": 12.34,
  "language": "en",
  "full_text": "Hello world. How are you today?",
  "segments": [
    {
      "speaker_id": "SPEAKER_00",
      "text": "Hello world.",
      "start": 0.0,
      "end": 1.5,
      "confidence": 0.94,
      "language": "en"
    },
    {
      "speaker_id": "SPEAKER_01",
      "text": "How are you today?",
      "start": 2.1,
      "end": 3.8,
      "confidence": 0.91,
      "language": "en"
    }
  ],
  "processing_time_ms": 420.5
}
```

---

### `WS /ws/transcribe/{session_id}`

#### Client → Server

**Binary frames:** raw audio bytes (default: PCM 16-bit LE, 16 kHz mono).

**Text frames (JSON control messages):**

```json
// Configure session
{"action": "start", "language": "fr", "sample_rate": 16000}

// Ping (keep-alive)
{"action": "ping"}

// Stop and flush remaining audio
{"action": "stop"}
```

#### Server → Client (JSON text frames)

```json
// Partial result (more chunks coming)
{
  "type": "partial",
  "session_id": "abc-123",
  "sequence": 0,
  "is_final": false,
  "segments": [
    {
      "speaker_id": "SPEAKER_00",
      "text": "Bonjour",
      "start": 0.0,
      "end": 0.8,
      "confidence": 0.93,
      "language": "fr"
    }
  ]
}

// Final flush on disconnect
{"type": "final", "session_id": "abc-123", "sequence": 5, "is_final": true, "segments": [...]}

// Pong response
{"type": "pong", "session_id": "abc-123", "sequence": 1}

// Error
{"type": "error", "session_id": "abc-123", "sequence": 2, "error": "...message..."}
```

#### JavaScript Client Example

```javascript
const sessionId = crypto.randomUUID();
const ws = new WebSocket(`ws://localhost:8010/ws/transcribe/${sessionId}`);

ws.onopen = () => {
  // Configure language
  ws.send(JSON.stringify({ action: "start", language: "auto", sample_rate: 16000 }));

  // Start capturing microphone audio and send PCM chunks
  navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
    const ctx = new AudioContext({ sampleRate: 16000 });
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);

    processor.onaudioprocess = (e) => {
      const float32 = e.inputBuffer.getChannelData(0);
      // Convert float32 → int16 PCM
      const int16 = new Int16Array(float32.length);
      for (let i = 0; i < float32.length; i++) {
        int16[i] = Math.max(-32768, Math.min(32767, float32[i] * 32768));
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(int16.buffer);
      }
    };

    source.connect(processor);
    processor.connect(ctx.destination);
  });
};

ws.onmessage = (event) => {
  const data = JSON.parse(event.data);
  if (data.type === "partial" || data.type === "final") {
    data.segments.forEach(seg => {
      console.log(`[${seg.speaker_id}] ${seg.text}  (${seg.start}s – ${seg.end}s)`);
    });
  }
};
```

---

## Project Structure

```
transcription-service/
├── app/
│   ├── main.py                  # FastAPI app, routes, WebSocket handler
│   ├── core/
│   │   ├── config.py            # Pydantic-settings (all env vars)
│   │   └── logging_config.py   # Structured logging setup
│   ├── models/
│   │   └── schemas.py           # Pydantic v2 request/response models
│   ├── services/
│   │   ├── whisper_service.py   # faster-whisper singleton wrapper
│   │   ├── diarization.py       # SimpleDiarizer (streaming) + BatchDiarizer (HTTP)
│   │   └── session_manager.py   # WebSocket session lifecycle + async audio worker
│   └── utils/
│       └── audio_utils.py       # Format conversion, resampling, MFCC extraction
├── models/                      # Whisper weight cache (mounted as Docker volume)
├── Dockerfile                   # Multi-stage: cpu + gpu targets
├── docker-compose.yml           # cpu / gpu profiles
├── requirements.txt
├── .env.example
└── README.md
```

---

## Diarization Details

### Streaming (WebSocket)

Uses `SimpleDiarizer` — an online speaker tracker:

1. Extracts 13-coefficient MFCC feature vector from each audio window.
2. Computes cosine similarity against all known speaker profiles.
3. If the best match exceeds `SPEAKER_SIMILARITY_THRESHOLD`, the segment is assigned to that speaker and its profile embedding is updated with a running mean.
4. Otherwise, a new `SPEAKER_XX` profile is created (up to `MAX_SPEAKERS`).

### Batch (HTTP upload)

Uses `BatchDiarizer` with scikit-learn KMeans:

1. Extracts MFCC embeddings for every Whisper segment boundary.
2. Runs KMeans with `max_speakers` clusters.
3. Maps cluster indices back to `SPEAKER_00`, `SPEAKER_01`, etc.

> **Tip:** For production-grade diarization (e.g., 10+ speakers, overlapping speech), replace `SimpleDiarizer` with [pyannote.audio](https://github.com/pyannote/pyannote-audio) or [resemblyzer](https://github.com/resemble-ai/Resemblyzer). The interface in `session_manager.py` is designed to make this a drop-in swap.

---

## Performance Tuning

### CPU

```bash
WHISPER_MODEL=tiny COMPUTE_TYPE=int8 CPU_THREADS=8 STREAM_CHUNK_S=2.0
```

- `int8` quantization gives ~4× speedup vs `float32` with minimal accuracy loss.
- `tiny` model transcribes ~10× faster than real-time on a modern CPU.

### GPU (CUDA)

```bash
DEVICE=cuda WHISPER_MODEL=medium COMPUTE_TYPE=float16 STREAM_CHUNK_S=1.5
```

- `float16` is the sweet spot on modern NVIDIA cards (Ampere / Ada).
- `medium` with float16 transcribes ~15× faster than real-time on RTX 3080.

---

## Troubleshooting

| Problem | Solution |
|---|---|
| `Model failed to load` | Check `MODELS_DIR` permissions; ensure internet access for first download |
| `libgomp.so.1 not found` | Install `libgomp1` (Debian/Ubuntu) or `libgomp` (Alpine) |
| `av module not found` | Run `pip install av` — required for WebM/OGG/MP3 |
| GPU: `CUDA out of memory` | Switch to a smaller model or `COMPUTE_TYPE=int8_float16` |
| Transcription too slow | Use a smaller model, increase `CPU_THREADS`, or enable GPU |
| All speech → SPEAKER_00 | Lower `SPEAKER_SIMILARITY_THRESHOLD` (try 0.70–0.75) |
| Too many speaker splits | Raise `SPEAKER_SIMILARITY_THRESHOLD` (try 0.88–0.92) |
