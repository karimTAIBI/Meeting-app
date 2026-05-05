# ────────────────────────────────────────────────────────────────────────────
# OpenMeet — Transcription Service
# Multi-stage Dockerfile supporting both CPU and GPU (CUDA) targets.
#
# Build for CPU:
#   docker build --target cpu -t openmeet-transcription:cpu .
#
# Build for GPU (requires NVIDIA Container Toolkit on the host):
#   docker build --target gpu -t openmeet-transcription:gpu .
# ────────────────────────────────────────────────────────────────────────────

# ── Shared base ───────────────────────────────────────────────────────────────
FROM python:3.11-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# System dependencies for audio processing (libsndfile, ffmpeg for av)
RUN apt-get update && apt-get install -y --no-install-recommends \
        ffmpeg \
        libsndfile1 \
        libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python deps first (layer-cached until requirements change)
COPY requirements.txt .
RUN pip install --upgrade pip && \
    pip install -r requirements.txt

# Copy application source
COPY app/ ./app/

# Models directory — mount a volume here for persistent model caching
RUN mkdir -p /app/models

# Non-root user for security
RUN groupadd --gid 1001 appgroup && \
    useradd --uid 1001 --gid appgroup --shell /bin/bash --create-home appuser && \
    chown -R appuser:appgroup /app

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD python -c "import httpx; r=httpx.get('http://localhost:8000/health'); r.raise_for_status()"

# ── CPU target (default) ──────────────────────────────────────────────────────
FROM base AS cpu

ENV DEVICE=cpu \
    COMPUTE_TYPE=int8 \
    WHISPER_MODEL=base \
    WORKERS=1

CMD ["uvicorn", "app.main:app", \
     "--host", "0.0.0.0", \
     "--port", "8000", \
     "--workers", "1", \
     "--log-level", "info"]

# ── GPU target ────────────────────────────────────────────────────────────────
# Based on CUDA 12.1 + cuDNN 8 which matches CTranslate2 wheels on PyPI
FROM nvidia/cuda:12.1.0-cudnn8-runtime-ubuntu22.04 AS gpu-base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3.11 \
        python3.11-dev \
        python3-pip \
        ffmpeg \
        libsndfile1 \
        libgomp1 \
    && rm -rf /var/lib/apt/lists/* \
    && update-alternatives --install /usr/bin/python3 python3 /usr/bin/python3.11 1 \
    && update-alternatives --install /usr/bin/python python python3 1

WORKDIR /app

COPY requirements.txt .
RUN pip install --upgrade pip && \
    pip install -r requirements.txt

COPY app/ ./app/
RUN mkdir -p /app/models

RUN groupadd --gid 1001 appgroup && \
    useradd --uid 1001 --gid appgroup --shell /bin/bash --create-home appuser && \
    chown -R appuser:appgroup /app

USER appuser
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=90s --retries=3 \
    CMD python -c "import httpx; r=httpx.get('http://localhost:8000/health'); r.raise_for_status()"

FROM gpu-base AS gpu

ENV DEVICE=cuda \
    COMPUTE_TYPE=float16 \
    WHISPER_MODEL=medium \
    WORKERS=1

CMD ["uvicorn", "app.main:app", \
     "--host", "0.0.0.0", \
     "--port", "8000", \
     "--workers", "1", \
     "--log-level", "info"]
