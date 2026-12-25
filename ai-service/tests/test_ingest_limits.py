import asyncio
import base64
import io
import threading
import time
import unittest
import zipfile
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from pypdf import PdfWriter

from app import graph, main, qdrant_store, rag_store
from app.config import settings

VECTOR = [0.0] * 384


def docx(text: str) -> bytes:
    body = f'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>'
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", body)
    return out.getvalue()


def blank_pdf(pages: int) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=72, height=72)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def ingest(data: bytes, filename: str, document_id: str = "d1"):
    return rag_store.ingest_document(
        document_id=document_id, org_id="o", group_id="g", filename=filename,
        content_base64=base64.b64encode(data).decode(),
    )


def fake_model(embed=lambda texts: [VECTOR] * len(texts)):
    return patch.multiple(rag_store, embed_texts=embed, upsert_document_chunks=lambda **kw: ["p"] * len(kw["chunks"]))


class LimitTests(unittest.IsolatedAsyncioTestCase):
    async def rejected(self, data, filename, reason):
        with fake_model(), self.assertRaisesRegex(rag_store.FileRejected, reason):
            await ingest(data, filename)

    async def test_each_limit_is_named(self):
        await self.rejected(blank_pdf(501), "a.pdf", "500 pages")
        with patch.object(rag_store, "MAX_TEXT_CHARS", 100):
            await self.rejected(b"word " * 100, "a.txt", "characters")
        with patch.object(rag_store, "MAX_CHUNKS", 2):
            await self.rejected(b"word " * 2000, "a.txt", "chunks")
        with patch.object(settings, "max_ingest_bytes", 4):
            await self.rejected(b"too large", "a.txt", "MB")
        with patch.object(rag_store, "INGEST_TIMEOUT_SECONDS", 0):
            await self.rejected(b"some text", "a.txt", "too long")
        self.assertEqual((rag_store.MAX_PAGES, rag_store.MAX_TEXT_CHARS, rag_store.MAX_CHUNKS), (500, 2_000_000, 3000))
        self.assertEqual(settings.max_ingest_bytes, 10 * 1024 * 1024)

    async def test_docx_unpacked_size_is_checked_before_reading(self):
        with patch.object(rag_store, "MAX_DOCX_UNPACKED_BYTES", 1000), patch.object(rag_store.docx2txt, "process") as read:
            await self.rejected(docx("x" * 5000), "a.docx", "unpacked")
        read.assert_not_called()

    async def test_wrong_empty_or_broken_files_are_rejected(self):
        await self.rejected(b"not a pdf", "a.pdf", "not a real PDF")
        await self.rejected(b"%PDF-1.4 broken", "a.pdf", "damaged")
        await self.rejected(b"not a zip", "a.docx", "not a real DOCX")
        await self.rejected(b"A\x00B", "a.txt", "not a text file")
        await self.rejected(b"old word", "a.doc", "DOC files")
        await self.rejected(b"   ", "a.txt", "No text")

    async def test_a_server_problem_is_not_blamed_on_the_file(self):
        with fake_model(), patch.object(rag_store.docx2txt, "process", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                await ingest(docx("hello"), "a.docx")

    async def test_a_real_docx_is_read(self):
        with fake_model():
            self.assertEqual((await ingest(docx("hello"), "a.docx"))["chunkCount"], 1)


class SlotTests(unittest.IsolatedAsyncioTestCase):
    async def test_two_files_at_once_and_never_the_same_one_twice(self):
        release = threading.Event()

        def slow(texts):
            release.wait(5)
            return [VECTOR] * len(texts)

        with fake_model(slow):
            first = asyncio.create_task(ingest(b"one", "a.txt", "d1"))
            await asyncio.sleep(0.05)
            with self.assertRaises(rag_store.IngestBusy):
                await ingest(b"one", "a.txt", "d1")
            second = asyncio.create_task(ingest(b"two", "a.txt", "d2"))
            await asyncio.sleep(0.05)
            with self.assertRaises(rag_store.IngestBusy):
                await ingest(b"three", "a.txt", "d3")
            # A caller that gives up does not free the place while the work still runs.
            first.cancel()
            await asyncio.sleep(0.05)
            with self.assertRaises(rag_store.IngestBusy):
                await ingest(b"one", "a.txt", "d1")
            release.set()
            await second
            await asyncio.sleep(0.05)
            await ingest(b"one", "a.txt", "d1")


    async def test_the_place_is_free_as_soon_as_the_work_ends(self):
        release, finished = threading.Event(), threading.Event()

        def slow(texts):
            release.wait(5)
            return [VECTOR] * len(texts)

        def stored(**kwargs):
            finished.set()
            return ["p"]

        with patch.multiple(rag_store, embed_texts=slow, upsert_document_chunks=stored):
            task = asyncio.create_task(ingest(b"one", "a.txt", "d1"))
            await asyncio.sleep(0.05)
            release.set()
            # The event loop is held here, so only the worker thread can have freed the place.
            self.assertTrue(finished.wait(5))
            time.sleep(0.1)
            self.assertNotIn("d1", rag_store._active)
            await task
            await ingest(b"one", "a.txt", "d1")


class ResponsivenessTests(unittest.IsolatedAsyncioTestCase):
    async def client(self):
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://t", headers={"X-AI-Service-Token": "t"})

    async def test_ask_answers_while_a_file_is_processed(self):
        async def answer(_state):
            return {"answer": "ok"}

        def slow(texts):
            time.sleep(1.5)
            return [VECTOR] * len(texts)

        body = {"documentId": "d9", "orgId": "o", "groupId": "g", "filename": "a.txt", "contentBase64": base64.b64encode(b"text").decode()}
        with fake_model(slow), patch.object(settings, "ai_service_token", "t"), patch.object(main.rag_graph, "ainvoke", answer):
            async with await self.client() as client:
                started = time.monotonic()
                working = asyncio.create_task(client.post("/ingest", json=body))
                await asyncio.sleep(0.1)
                reply = await client.post("/ask", json={"orgId": "o", "groupId": "g", "question": "q"})
                self.assertEqual(reply.json()["answer"], "ok")
                self.assertLess(time.monotonic() - started, 1.0)
                self.assertEqual((await working).status_code, 200)

    async def test_search_for_a_streamed_answer_does_not_block(self):
        def slow_search(state):
            time.sleep(0.5)
            raise RuntimeError("stop after the search")

        ticks = 0

        async def tick():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.02)
                ticks += 1

        with patch.object(graph, "retrieve_node", slow_search):
            ticker = asyncio.create_task(tick())
            with self.assertRaises(RuntimeError):
                async for _ in graph.stream_rag_ask({}):
                    pass
            ticker.cancel()
        self.assertGreater(ticks, 10)

    async def test_rejected_and_busy_have_their_own_answers(self):
        body = {"documentId": "d", "orgId": "o", "groupId": "g", "filename": "a.txt"}
        for error, status, detail in (
            (rag_store.FileRejected("This PDF has more than 500 pages"), 422, {"code": "FILE_REJECTED", "message": "This PDF has more than 500 pages"}),
            (rag_store.IngestBusy(), 503, {"code": "BUSY"}),
        ):
            async def fail(**_kwargs):
                raise error

            with patch.object(settings, "ai_service_token", "t"), patch.object(main, "ingest_document", fail):
                async with await self.client() as client:
                    reply = await client.post("/ingest", json=body)
            self.assertEqual((reply.status_code, reply.json()["detail"]), (status, detail))


class CleanupTests(unittest.TestCase):
    def test_a_failed_upload_removes_what_it_added(self):
        deleted = []

        class Client:
            calls = 0

            def scroll(self, **_kwargs):
                return [SimpleNamespace(id="old-point")], None

            def upsert(self, **_kwargs):
                self.calls += 1
                if self.calls == 2:
                    raise RuntimeError("connection lost")

            def delete(self, *, points_selector, **_kwargs):
                deleted.extend(points_selector.points)

        chunks = [{"content": f"c{i}", "chunkIndex": i} for i in range(qdrant_store.BATCH_SIZE + 1)]
        with patch.object(qdrant_store, "get_qdrant_client", lambda: Client()), patch.object(settings, "qdrant_url", "u"), patch.object(settings, "qdrant_api_key", "k"):
            with self.assertRaises(qdrant_store.QdrantUnavailableError):
                qdrant_store.upsert_document_chunks(org_id="o", group_id="g", document_id="d", chunks=chunks, embeddings=[VECTOR] * len(chunks))
        self.assertEqual(len(deleted), len(chunks))
        self.assertNotIn("old-point", deleted)


class DefaultTests(unittest.TestCase):
    def test_answers_get_2500_tokens(self):
        self.assertEqual(type(settings).model_fields["ai_max_tokens"].default, 2500)


if __name__ == "__main__":
    unittest.main()
