import base64
import io
import os
import tempfile
from functools import lru_cache
from urllib.parse import urlparse

import docx2txt
import httpx
from langchain_huggingface import HuggingFaceEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter
from pypdf import PdfReader

from app.config import settings
from app.qdrant_store import VECTOR_DIMENSION, upsert_document_chunks


@lru_cache(maxsize=1)
def get_embeddings() -> HuggingFaceEmbeddings:
    return HuggingFaceEmbeddings(
        model_name=settings.embedding_model,
        encode_kwargs={"normalize_embeddings": True},
    )


def embed_texts(texts: list[str]) -> list[list[float]]:
    vectors = get_embeddings().embed_documents(texts)
    for vector in vectors:
        if len(vector) != VECTOR_DIMENSION:
            raise ValueError(
                f"Embedding model returned {len(vector)} dimensions; expected {VECTOR_DIMENSION}"
            )
    return vectors


def embed_query(text: str) -> list[float]:
    vector = get_embeddings().embed_query(text)
    if len(vector) != VECTOR_DIMENSION:
        raise ValueError(
            f"Embedding model returned {len(vector)} dimensions; expected {VECTOR_DIMENSION}"
        )
    return vector


def _http_client() -> httpx.AsyncClient:
    # No redirects: a redirect could leave the allowlisted host (SSRF).
    return httpx.AsyncClient(timeout=30.0, follow_redirects=False)


def _check_size(size: int) -> None:
    if size > settings.max_ingest_bytes:
        raise ValueError(f"Document exceeds MAX_INGEST_BYTES ({settings.max_ingest_bytes} bytes)")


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


def _extract_pages(raw_bytes: bytes, filename: str, mime_type: str) -> list[tuple[str, int | None]]:
    lower_name = (filename or "").lower()
    lower_mime = (mime_type or "").lower()

    if "pdf" in lower_mime or lower_name.endswith(".pdf"):
        reader = PdfReader(io.BytesIO(raw_bytes))
        pages = []
        for idx, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            if text:
                pages.append((text, idx))
        return pages

    if "word" in lower_mime or "officedocument" in lower_mime or lower_name.endswith((".docx", ".doc")):
        with tempfile.NamedTemporaryFile(suffix=".docx", delete=False) as tmp:
            tmp.write(raw_bytes)
            tmp_path = tmp.name
        try:
            text = (docx2txt.process(tmp_path) or "").strip()
        finally:
            os.unlink(tmp_path)
        return [(text, None)] if text else []

    text = raw_bytes.decode("utf-8", errors="replace").strip()
    return [(text, None)] if text else []


async def ingest_document(
    *,
    document_id: str,
    org_id: str,
    group_id: str,
    filename: str,
    mime_type: str = "",
    storage_url: str | None = None,
    content_base64: str | None = None,
) -> dict:
    raw_bytes = await _fetch_bytes(storage_url, content_base64)
    pages = _extract_pages(raw_bytes, filename, mime_type)
    if not pages:
        raise ValueError("Document parser returned no text content")

    splitter = RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=150)
    chunks: list[dict] = []
    chunk_idx = 0

    for page_text, page_num in pages:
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
                "chunkIndex": chunk_idx,
            }
            if page_num is not None:
                meta["page"] = page_num
            chunks.append({**meta, "content": chunk})
            chunk_idx += 1

    if not chunks:
        raise ValueError("No non-empty chunks produced from document")

    vectors = embed_texts([chunk["content"] for chunk in chunks])
    vector_ids = upsert_document_chunks(
        org_id=str(org_id),
        group_id=str(group_id),
        document_id=str(document_id),
        chunks=chunks,
        embeddings=vectors,
    )

    return {
        "documentId": str(document_id),
        "chunkCount": len(chunks),
        "vectorIds": vector_ids,
        "embeddingVersion": settings.embedding_model,
    }
