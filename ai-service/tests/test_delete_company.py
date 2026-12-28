"""Deleting one company's search data, against Qdrant's in-process mode so the filters really run."""
import asyncio
import unittest
from unittest.mock import patch

import httpx
from qdrant_client import QdrantClient, models

from app import message_index, qdrant_store
from app.config import settings
from app.main import app

VECTOR = [1.0] + [0.0] * 383


class DeleteCompanyTests(unittest.TestCase):
    def setUp(self):
        self.client = QdrantClient(":memory:")
        self.client.create_collection("test_company", vectors_config=models.VectorParams(size=384, distance=models.Distance.COSINE))
        for patcher in (
            patch.object(qdrant_store, "_require_qdrant_settings", return_value=("u", "k", "test_company")),
            patch.object(qdrant_store, "get_qdrant_client", return_value=self.client),
            patch.object(message_index, "_embed", lambda texts: [VECTOR for _ in texts]),
            patch.object(settings, "ai_service_token", "token"),
            patch.dict(qdrant_store._deleted_at_run, clear=True),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        for org in ("a", "b"):
            for group in ("g1", "g2"):
                self.file(org, group)
                self.message(org, group)

    def file(self, org, group, ai_run=0, chunks=1, name="d"):
        qdrant_store.upsert_document_chunks(
            org_id=org, group_id=group, document_id=name, ai_run=ai_run, embeddings=[VECTOR] * chunks,
            chunks=[{"chunkIndex": i, "content": f"{group} {i}", "sourceType": "document"} for i in range(chunks)])

    def message(self, org, group, ai_run=0):
        qdrant_store.upsert_messages(org_id=org, group_id=group, items=[{"messageId": "m", "content": "hi"}], embeddings=[VECTOR], ai_run=ai_run)

    def left(self, org):
        points, _ = self.client.scroll("test_company", limit=1000)
        return sum(point.payload["orgId"] == org for point in points)

    def post(self, path, body, token="token"):
        async def call():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
                return await http.post(path, json=body, headers={"X-AI-Service-Token": token})

        return asyncio.run(call()).status_code

    def test_only_that_company_loses_its_chat_and_files(self):
        self.assertEqual(self.post("/delete-company", {"orgId": "a", "aiRun": 1}, token="wrong"), 401)
        self.assertEqual(self.left("a"), 4)
        self.assertEqual(self.post("/delete-company", {"orgId": "a", "aiRun": 1}), 200)
        self.assertEqual((self.left("a"), self.left("b")), (0, 4))

    def test_an_empty_company_is_refused(self):
        for org in ("", "  ", None):
            self.assertIn(self.post("/delete-company", {"orgId": org, "aiRun": 1}), (400, 422))
            with self.assertRaises(ValueError):
                qdrant_store.delete_company_vectors(org_id=org, ai_run=1)
        self.assertEqual((self.left("a"), self.left("b")), (4, 4))

    def test_work_from_before_cannot_put_data_back(self):
        message = {"messageId": "late", "sentAt": "2026-01-05T10:00:00.000Z", "text": "late"}
        late = {"orgId": "a", "groupId": "g1", "messages": [message], "aiRun": 2}
        self.assertEqual(self.post("/index-messages", late), 200)
        self.assertEqual(self.post("/delete-company", {"orgId": "a", "aiRun": 3}), 200)
        self.assertEqual(self.post("/index-messages", late), 503)
        with self.assertRaises(RuntimeError):
            self.file("a", "g1", ai_run=2)
        self.message("b", "g1")
        self.assertEqual((self.left("a"), self.left("b")), (0, 4))

        self.assertEqual(self.post("/index-messages", {**late, "aiRun": 3}), 200, "AI was turned on again")
        self.file("a", "g1", ai_run=3)
        self.assertEqual(self.left("a"), 2)

    def test_a_deletion_stops_a_file_between_two_batches(self):
        upsert, batches = self.client.upsert, []

        def deletion_asked_now(**kwargs):
            batches.append(1)
            qdrant_store._deleted_at_run["a"] = 1
            return upsert(**kwargs)

        with patch.object(self.client, "upsert", deletion_asked_now), self.assertRaises(RuntimeError):
            self.file("a", "g1", chunks=qdrant_store.BATCH_SIZE * 2, name="big")
        self.assertEqual((len(batches), self.left("a")), (1, 4), "the first batch was taken out again")


if __name__ == "__main__":
    unittest.main()
