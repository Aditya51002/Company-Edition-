"""The AI service for Server/benchmark/run.js: the real one, except that Groq is asked only once and every request to it is reported on stdout.

    python -m scripts.benchmark_service PORT [--fake]

--fake answers in place of Groq, to try the rest without using it up.
"""
import json
import sys
from functools import partial

import httpx
import uvicorn

from app import graph
from app.config import settings
from app.main import app

COLLECTION = "collix_test_messages"


def report(**event) -> None:
    print("GROQ " + json.dumps(event), flush=True)


async def sent(_request: httpx.Request) -> None:
    report(sent=True)


async def received(response: httpx.Response) -> None:
    report(status=response.status_code, retryAfter=response.headers.get("retry-after"))


def fake(_request: httpx.Request) -> httpx.Response:
    message = {"role": "assistant", "content": "There is no such thing here [Source 1]."}
    return httpx.Response(200, json={"id": "fake", "object": "chat.completion", "created": 0, "model": "fake", "choices": [{"index": 0, "finish_reason": "stop", "message": message}],
                                     "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}})


if __name__ == "__main__":
    if settings.qdrant_collection != COLLECTION:
        sys.exit(f"QDRANT_COLLECTION must be {COLLECTION}")
    transport = httpx.MockTransport(fake) if "--fake" in sys.argv else None
    client = httpx.AsyncClient(transport=transport, event_hooks={"request": [sent], "response": [received]})
    graph.ChatGroq = partial(graph.ChatGroq, max_retries=0, http_async_client=client)
    uvicorn.run(app, host="127.0.0.1", port=int(sys.argv[1]), log_level="warning")
