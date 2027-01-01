"""Indexes chat messages for search, on its own thread and model copy. Documents come first: both need the processor."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

from app import rag_store
from app.qdrant_store import upsert_messages
from app.rag_store import IngestBusy, _check_dimensions, _model

NEIGHBOUR_CHARS = 200

_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="messages")
_busy = False


@lru_cache(maxsize=1)
def _embeddings():
    return _model()


def _embed(texts: list[str]) -> list[list[float]]:
    # shortcut: the model reads only the first 256 tokens, split long messages if their ends are never found.
    return [_check_dimensions(vector) for vector in _embeddings().embed_documents(texts)]


def chat_line(name: str, text: str) -> str:
    """One message as "Name: text". The name stays on one line and further lines are indented, so typed text cannot pass for another person's message."""
    name = " ".join(str(name or "").split()) or "User"
    return f"{name}: " + "\n    ".join(str(text).splitlines())  # every kind of line break


def _line(entry: dict) -> str:
    return chat_line(entry["senderName"], entry["text"])


def _index(org_id: str, group_id: str, messages: list[dict], ai_run: int) -> None:
    items, windows, alone = [], [], []
    for message in messages:
        before = [_line({**n, "text": n["text"][:NEIGHBOUR_CHARS]}) for n in message["before"]]
        after = [_line({**n, "text": n["text"][:NEIGHBOUR_CHARS]}) for n in message["after"]]
        own = _line(message)
        # Stored in the order it was said; embedded with the message itself first.
        windows.append("\n".join([own, *before, *after]))
        # Neighbours about something else water down what a message says, so it is also found by its own words.
        alone.append(own)
        items.append({
            "messageId": message["messageId"],
            "senderName": message["senderName"],
            "senderRole": message["senderRole"],
            "sentAt": message["sentAt"],
            "content": "\n".join([*before, own, *after]),
            # In the order of the lines above, so each can be shown as a source under its real sender.
            "messageIds": [*(n.get("messageId", "") for n in message["before"]), message["messageId"], *(n.get("messageId", "") for n in message["after"])],
        })
    vectors = _embed(windows + alone)
    upsert_messages(org_id=org_id, group_id=group_id, items=items, embeddings=vectors[:len(items)], alone=vectors[len(items):], ai_run=ai_run)


async def index_messages(org_id: str, group_id: str, messages: list[dict], ai_run: int = 0) -> int:
    global _busy
    if _busy or rag_store._active:  # while a file is processed, messages wait
        raise IngestBusy()
    _busy = True

    def done(_):
        global _busy
        _busy = False

    work = asyncio.get_running_loop().run_in_executor(_worker, _index, org_id, group_id, messages, ai_run)
    work.add_done_callback(lambda finished: finished.cancelled() or finished.exception())
    work.add_done_callback(done)
    await asyncio.shield(work)
    return len(messages)
