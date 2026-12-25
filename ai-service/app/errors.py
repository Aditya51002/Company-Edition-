"""One friendly error for callers; the details stay in the log, without secrets."""

import logging
import re
import traceback
import uuid

from app.config import settings

logger = logging.getLogger("collix")

_RULES = [
    (re.compile(r"(https?://[^\s'\"?#]+)[?#][^\s'\"]*", re.IGNORECASE), r"\1?[redacted]"),
    (re.compile(r"\bBearer\s+[^\s'\",]+", re.IGNORECASE), "Bearer [redacted]"),
    (re.compile(r"\beyJ[\w-]+\.[\w-]+\.[\w-]+"), "[redacted]"),
    (re.compile(r"\bgsk_\w+"), "[redacted]"),
    (re.compile(r"//[^\s'\"/@]+:[^\s'\"/@]+@"), "//[redacted]@"),
]


def redact(text: str) -> str:
    for pattern, replacement in _RULES:
        text = pattern.sub(replacement, text)
    for secret in (settings.ai_service_token, settings.groq_api_key, getattr(settings, "qdrant_api_key", "")):
        if secret and len(secret) >= 8:
            text = text.replace(secret, "[redacted]")
    return text


def public_message() -> str:
    """Call inside an except block: logs the exception and returns what the caller may see."""
    request_id = str(uuid.uuid4())
    logger.error(redact(f"Request {request_id} failed: {traceback.format_exc()}"))
    return f"AI service error. Request ID: {request_id}"
