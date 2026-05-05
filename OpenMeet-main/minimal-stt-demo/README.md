# Minimal mic → Whisper demo

A 3-file, ~200-line working integration:

- `server.py` — FastAPI WebSocket that accepts raw 16-bit PCM and returns `{"text": "..."}` per segment.
- `index.html` — Single page that captures the mic, streams 1-second PCM chunks, and logs transcripts.
- `requirements.txt` — Python deps.

## Run it

### 1. Start the server

```bash
cd minimal-stt-demo
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
uvicorn server:app --host 0.0.0.0 --port 8000
```

First run downloads `~145 MB` of Whisper `base` weights.

### 2. Open the page

The browser blocks microphone access on `file://`, so serve the HTML over HTTP:

```bash
# In a second terminal
cd minimal-stt-demo
python -m http.server 5500
```

Then open <http://localhost:5500/index.html>, click **Start**, allow mic
access, and speak.

You'll see transcripts appear in the page and in the browser console:

```
[transcript] hello world this is a test
[transcript] the quick brown fox jumps over the lazy dog
```

The server logs every segment too:

```
2026-05-05 00:21:14 | INFO | [a8f3...] -> hello world this is a test
```

## Wire format

| Direction | Frame type | Payload |
|---|---|---|
| Browser → Server | text | `{"action":"start","sample_rate":16000}` (sent once on open) |
| Browser → Server | binary | Raw 16-bit signed LE PCM, mono, 16 kHz, ~1 s chunks |
| Server → Browser | text JSON | `{"text":"transcribed segment"}` per segment |

## Notes

- Whisper runs on CPU with `int8` quantization. ~1.5 s end-to-end caption delay
  on a modern laptop; switch to GPU + `compute_type=float16` for sub-second.
- The server uses 2-second windows internally for accuracy. Lower
  `WINDOW_SECONDS` in `server.py` if you want faster output (cost: more
  hallucinations on short utterances).
- VAD (voice-activity detection) is enabled so silence doesn't waste GPU/CPU
  time and doesn't produce phantom transcripts.
- The HTML client also speaks the OpenMeet transcription-service format
  (`{"segments":[...]}`), so you can point it at `ws://localhost:8010/ws/transcribe/...`
  and it will work unchanged.
