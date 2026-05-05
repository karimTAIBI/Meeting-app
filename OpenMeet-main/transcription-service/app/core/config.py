"""
Central configuration — all values come from environment variables.
Pydantic-settings validates and coerces types at startup.
"""
from enum import Enum
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class ModelSize(str, Enum):
    TINY = "tiny"
    BASE = "base"
    SMALL = "small"
    MEDIUM = "medium"
    LARGE_V2 = "large-v2"
    LARGE_V3 = "large-v3"


class Device(str, Enum):
    CPU = "cpu"
    CUDA = "cuda"


class ComputeType(str, Enum):
    # CPU-safe
    INT8 = "int8"
    # GPU-optimized
    FLOAT16 = "float16"
    INT8_FLOAT16 = "int8_float16"
    # Highest precision (slow)
    FLOAT32 = "float32"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
    )

    # ── Server ────────────────────────────────────────────────────────────────
    HOST: str = "0.0.0.0"
    PORT: int = 8000
    LOG_LEVEL: str = "INFO"
    WORKERS: int = 1  # keep at 1; the Whisper model is loaded once in-process

    # ── Model ─────────────────────────────────────────────────────────────────
    WHISPER_MODEL: ModelSize = ModelSize.BASE
    DEVICE: Device = Device.CPU
    COMPUTE_TYPE: ComputeType = ComputeType.INT8
    CPU_THREADS: int = 4       # worker threads for CTranslate2 on CPU
    NUM_WORKERS: int = 1       # parallel model instances (usually 1)

    # ── Language ──────────────────────────────────────────────────────────────
    # "auto" → faster-whisper detects language per segment
    LANGUAGE: str = "auto"

    # ── Audio ─────────────────────────────────────────────────────────────────
    SAMPLE_RATE: int = 16_000          # Whisper expects 16 kHz mono
    MAX_AUDIO_DURATION_S: float = 300.0  # hard cap per HTTP upload (5 min)

    # Streaming: how many seconds to accumulate before transcribing
    STREAM_CHUNK_S: float = 3.0
    # Overlap between consecutive windows to avoid cutting words
    STREAM_OVERLAP_S: float = 0.5

    # ── Diarization ───────────────────────────────────────────────────────────
    ENABLE_DIARIZATION: bool = True
    MAX_SPEAKERS: int = 10
    # Minimum cosine distance before we consider it a new speaker
    SPEAKER_SIMILARITY_THRESHOLD: float = 0.82

    # ── Paths ─────────────────────────────────────────────────────────────────
    MODELS_DIR: str = "/app/models"  # Whisper model weights cache

    # ── VAD (Voice Activity Detection) ────────────────────────────────────────
    # faster-whisper built-in silero VAD parameters
    VAD_FILTER: bool = True
    VAD_MIN_SILENCE_MS: int = 500


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
