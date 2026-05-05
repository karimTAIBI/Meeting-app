"""
Structured JSON logging for production; coloured text for local dev.
Call configure_logging() once at startup (inside main.py lifespan).
"""
import logging
import sys
from typing import Any

from app.core.config import get_settings

settings = get_settings()

# Fields every log record will carry
_EXTRA_DEFAULTS: dict[str, Any] = {
    "service": "transcription-service",
}


class _ExtraFilter(logging.Filter):
    """Inject default extra fields into every record."""

    def filter(self, record: logging.LogRecord) -> bool:
        for k, v in _EXTRA_DEFAULTS.items():
            if not hasattr(record, k):
                setattr(record, k, v)
        return True


def configure_logging() -> None:
    level = getattr(logging, settings.LOG_LEVEL.upper(), logging.INFO)

    handler = logging.StreamHandler(sys.stdout)
    handler.addFilter(_ExtraFilter())

    fmt = (
        "%(asctime)s | %(levelname)-8s | %(name)s | %(message)s"
        " | service=%(service)s"
    )
    handler.setFormatter(logging.Formatter(fmt, datefmt="%Y-%m-%dT%H:%M:%S"))

    # Replace root logger handlers
    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(level)

    # Quiet noisy third-party loggers
    for noisy in ("httpx", "httpcore", "multipart", "urllib3"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    logging.getLogger(__name__).info(
        "Logging configured | level=%s", settings.LOG_LEVEL
    )
