import asyncio
import base64
import io
import os
import tempfile
import threading
import time
import zipfile
from array import array
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from urllib.parse import urlparse

import docx2txt
import httpx
from langchain_huggingface import HuggingFaceEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter
from pypdf import PdfReader

from app.config import settings
from app.qdrant_store import VECTOR_DIMENSION, upsert_document_chunks


MAX_PAGES = 500
MAX_TEXT_CHARS = 2_000_000
MAX_CHUNKS = 3000
MAX_DOCX_UNPACKED_BYTES = 50 * 1024 * 1024
INGEST_TIMEOUT_SECONDS = 240  # the backend waits 280 s
MAX_FILES_AT_ONCE = 2
EMBED_BATCH = 32


class FileRejected(ValueError):
    """This file can never be processed. The message is shown to the person."""


class IngestBusy(RuntimeError):
    """No free place, or this file is already being processed. Try later."""


# Files are parsed and embedded on their own threads, so questions keep being answered.
_workers = ThreadPoolExecutor(max_workers=MAX_FILES_AT_ONCE, thread_name_prefix="ingest")
_active: set[str] = set()


def _model() -> HuggingFaceEmbeddings:
    return HuggingFaceEmbeddings(
        model_name=settings.embedding_model,
        encode_kwargs={"normalize_embeddings": True},
    )


@lru_cache(maxsize=1)
def get_embeddings() -> HuggingFaceEmbeddings:
    return _model()


# A second copy for files: a question never waits behind a file. The tokenizer is not safe to share between threads.
@lru_cache(maxsize=1)
def get_ingest_embeddings() -> HuggingFaceEmbeddings:
    return _model()


_ingest_lock = threading.Lock()
_query_lock = threading.Lock()

# The vectors of decision statements, by text: about 2 KB each, so 10 MB when full.
MAX_STATEMENTS = 5000
STATEMENT_BATCH = 16  # another question waits for one batch at most
_statements: OrderedDict[str, array] = OrderedDict()
_statements_lock = threading.Lock()


def _check_dimensions(vector: list[float]) -> list[float]:
    if len(vector) != VECTOR_DIMENSION:
        raise ValueError(
            f"Embedding model returned {len(vector)} dimensions; expected {VECTOR_DIMENSION}"
        )
    return vector


def embed_texts(texts: list[str]) -> list[list[float]]:
    with _ingest_lock:
        vectors = get_ingest_embeddings().embed_documents(texts)
    return [_check_dimensions(vector) for vector in vectors]


def embed_query(text: str) -> list[float]:
    with _query_lock:
        vector = get_embeddings().embed_query(text)
    return _check_dimensions(vector)


def embed_statements(texts: list[str]) -> list[array]:
    """For comparing with a question, so with the question's copy of the model. A text is embedded once and then remembered."""
    with _statements_lock:
        known = {text: _statements[text] for text in texts if text in _statements}
    new = [text for text in dict.fromkeys(texts) if text not in known]
    for start in range(0, len(new), STATEMENT_BATCH):
        batch = new[start : start + STATEMENT_BATCH]
        with _query_lock:
            vectors = get_embeddings().embed_documents(batch)
        known.update((text, array("f", _check_dimensions(vector))) for text, vector in zip(batch, vectors))
        time.sleep(0.001)  # lets a waiting question take the lock
    with _statements_lock:
        for text in known:
            _statements[text] = known[text]
            _statements.move_to_end(text)
        while len(_statements) > MAX_STATEMENTS:
            _statements.popitem(last=False)  # the one not used for the longest time
    return [known[text] for text in texts]


def _http_client() -> httpx.AsyncClient:
    # No redirects: a redirect could leave the allowlisted host (SSRF).
    return httpx.AsyncClient(timeout=30.0, follow_redirects=False)


def _check_size(size: int) -> None:
    if size > settings.max_ingest_bytes:
        limit = settings.max_ingest_bytes / (1024 * 1024)
        raise FileRejected(f"This file is larger than the {limit:g} MB limit (MAX_INGEST_BYTES)")


async def _fetch_bytes(storage_url: str | None, content_base64: str | None) -> bytes:
    if content_base64:
        raw = base64.b64decode(content_base64)
        _check_size(len(raw))
        return raw
    if not storage_url:
        raise ValueError("Either storageUrl or contentBase64 is required")
    parsed = urlparse(storage_url)
    if parsed.scheme != "https":
        raise ValueError("storageUrl must be an https URL")
    if (parsed.hostname or "").lower() not in settings.storage_allowed_host_list:
        raise ValueError("storageUrl host is not in STORAGE_ALLOWED_HOSTS")

    received = bytearray()
    async with _http_client() as client:
        async with client.stream("GET", storage_url) as resp:
            resp.raise_for_status()
            async for chunk in resp.aiter_bytes():
                received.extend(chunk)
                _check_size(len(received))  # stop as soon as the cap is crossed
    return bytes(received)


def _check_time(deadline: float) -> None:
    if time.monotonic() >= deadline:
        raise FileRejected(f"This file took too long to process (limit {INGEST_TIMEOUT_SECONDS} seconds)")


def _check_text(total: int) -> None:
    if total > MAX_TEXT_CHARS:
        raise FileRejected(f"This file has more than {MAX_TEXT_CHARS:,} characters of text")


def _pdf_pages(raw_bytes: bytes, deadline: float) -> list[tuple[str, int | None]]:
    if b"%PDF-" not in raw_bytes[:1024]:
        raise FileRejected("This file is not a real PDF")
    reader = PdfReader(io.BytesIO(raw_bytes))
    if len(reader.pages) > MAX_PAGES:
        raise FileRejected(f"This PDF has more than {MAX_PAGES} pages")
    pages, total = [], 0
    for idx, page in enumerate(reader.pages, start=1):
        _check_time(deadline)
        text = (page.extract_text() or "").strip()
        if text:
            total += len(text)
            _check_text(total)
            pages.append((text, idx))
    return pages


def _docx_text(raw_bytes: bytes) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as archive:
            entries = archive.infolist()
    except zipfile.BadZipFile as exc:
        raise FileRejected("This file is not a real DOCX") from exc
    if not any(entry.filename == "word/document.xml" for entry in entries):
        raise FileRejected("This file is not a real DOCX")
    # zipfile never reads past the size an entry declares, so the declared sizes can be trusted.
    if sum(entry.file_size for entry in entries) > MAX_DOCX_UNPACKED_BYTES:
        limit = MAX_DOCX_UNPACKED_BYTES // (1024 * 1024)
        raise FileRejected(f"This DOCX is larger than {limit} MB when unpacked")

    with tempfile.NamedTemporaryFile(suffix=".docx", delete=False) as tmp:
        tmp.write(raw_bytes)
        tmp_path = tmp.name
    try:
        return (docx2txt.process(tmp_path) or "").strip()
    finally:
        os.unlink(tmp_path)


def _extract_pages(
    raw_bytes: bytes, filename: str, mime_type: str, deadline: float = float("inf")
) -> list[tuple[str, int | None]]:
    lower_name = (filename or "").lower()
    lower_mime = (mime_type or "").lower()

    if lower_name.endswith(".doc") or lower_mime == "application/msword":
        raise FileRejected("DOC files are no longer supported. Save the file as DOCX or PDF")

    try:
        if "pdf" in lower_mime or lower_name.endswith(".pdf"):
            return _pdf_pages(raw_bytes, deadline)
        if "officedocument" in lower_mime or lower_name.endswith(".docx"):
            text = _docx_text(raw_bytes)
        elif b"\x00" in raw_bytes:
            raise FileRejected("This file is not a text file. Save it as UTF-8 text")
        else:
            text = raw_bytes.decode("utf-8", errors="replace").strip()
    except (FileRejected, OSError, MemoryError):  # OSError and MemoryError are the server's trouble
        raise
    except Exception as exc:  # whatever the parser raises, the file will not get better
        raise FileRejected("This file is damaged or password protected and cannot be read") from exc

    _check_text(len(text))
    return [(text, None)] if text else []


# shortcut: a thread cannot be stopped, so the time limit is checked between pages and batches;
# use a separate process if one page can ever hang the parser.
def _index_document(
    raw_bytes: bytes, deadline: float, document_id: str, org_id: str, group_id: str, filename: str, mime_type: str, ai_run: int = 0
) -> dict:
    _check_time(deadline)
    pages = _extract_pages(raw_bytes, filename, mime_type, deadline)
    if not pages:
        raise FileRejected("No text could be read from this file")

    splitter = RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=150)
    chunks: list[dict] = []

    for page_text, page_num in pages:
        _check_time(deadline)
        for chunk in splitter.split_text(page_text):
            if not chunk.strip():
                continue
            meta = {
                "orgId": str(org_id),
                "groupId": str(group_id),
                "documentId": str(document_id),
                "sourceId": str(document_id),
                "sourceType": "document",
                "filename": filename,
                "source": filename,
                "mimeType": mime_type,
                "chunkIndex": len(chunks),
            }
            if page_num is not None:
                meta["page"] = page_num
            chunks.append({**meta, "content": chunk})
        if len(chunks) > MAX_CHUNKS:
            raise FileRejected(f"This file splits into more than {MAX_CHUNKS} chunks")

    if not chunks:
        raise FileRejected("No text could be read from this file")

    vectors: list[list[float]] = []
    for start in range(0, len(chunks), EMBED_BATCH):
        _check_time(deadline)
        vectors.extend(embed_texts([chunk["content"] for chunk in chunks[start : start + EMBED_BATCH]]))
    _check_time(deadline)
    vector_ids = upsert_document_chunks(
        org_id=str(org_id),
        group_id=str(group_id),
        document_id=str(document_id),
        chunks=chunks,
        embeddings=vectors,
        ai_run=ai_run,
    )

    return {
        "documentId": str(document_id),
        "chunkCount": len(chunks),
        "vectorIds": vector_ids,
        "embeddingVersion": settings.embedding_model,
    }


def _index_and_free(key: str, *args) -> dict:
    # Freed here, on the worker thread: a done callback may run only after the caller has the result.
    try:
        return _index_document(*args)
    finally:
        _active.discard(key)


async def ingest_document(
    *,
    document_id: str,
    org_id: str,
    group_id: str,
    filename: str,
    mime_type: str = "",
    storage_url: str | None = None,
    content_base64: str | None = None,
    ai_run: int = 0,
) -> dict:
    key = str(document_id)
    if key in _active or len(_active) >= MAX_FILES_AT_ONCE:
        raise IngestBusy()
    _active.add(key)
    try:
        deadline = time.monotonic() + INGEST_TIMEOUT_SECONDS
        raw_bytes = await _fetch_bytes(storage_url, content_base64)
        work = asyncio.get_running_loop().run_in_executor(
            _workers, _index_and_free, key, raw_bytes, deadline, document_id, org_id, group_id, filename, mime_type, ai_run
        )
    except BaseException:
        _active.discard(key)
        raise
    # If the caller stops waiting, a later error is still collected here, not dumped unredacted by asyncio.
    work.add_done_callback(lambda done: done.cancelled() or done.exception())
    return await asyncio.shield(work)
