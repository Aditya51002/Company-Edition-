"""Message indexing, against Qdrant's in-process mode so the filters really run. The embedding model is faked."""
import asyncio
import unittest
from unittest.mock import patch

import httpx
from qdrant_client import QdrantClient, models

from app import message_index, qdrant_store, rag_store
from app.config import settings
from app.main import app

VECTOR = [1.0] + [0.0] * 383


def _item(message_id, text, **extra):
    return {"messageId": message_id, "senderName": "Asha", "senderRole": "admin", "sentAt": "2026-01-05T10:00:00.000Z", "text": text, **extra}


class MessageIndexTests(unittest.TestCase):
    def setUp(self):
        client = QdrantClient(":memory:")
        client.create_collection("test_messages", vectors_config=models.VectorParams(size=384, distance=models.Distance.COSINE))
        self.client = client
        self.embedded = []

        def embed(texts):
            self.embedded.extend(texts)
            return [VECTOR for _ in texts]

        for patcher in (
            patch.object(qdrant_store, "_require_qdrant_settings", return_value=("u", "k", "test_messages")),
            patch.object(qdrant_store, "get_qdrant_client", return_value=client),
            patch.object(message_index, "_embed", embed),
            patch.object(settings, "ai_service_token", "token"),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def post(self, body, token="token"):
        async def call():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
                return await http.post("/index-messages", json=body, headers={"X-AI-Service-Token": token})

        return asyncio.run(call())

    def search(self, org, group):
        return [r["payload"] for r in qdrant_store.search_group_messages(org_id=org, group_id=group, query_vector=VECTOR, limit=20, score_threshold=0.1)]

    def test_payload_context_and_stable_ids(self):
        body = {"orgId": "o1", "groupId": "g1", "messages": [
            _item("m2", "yes, Friday", before=[{"senderName": "Ben", "text": "release this week? " + "x" * 500}], after=[{"senderName": "Ben", "text": "great"}]),
        ]}
        for _ in range(2):  # a retry stores nothing new
            self.assertEqual(self.post(body).json(), {"indexed": 1})
        [payload] = self.search("o1", "g1")
        self.assertEqual(
            {key: payload[key] for key in ("orgId", "groupId", "sourceType", "messageId", "senderName", "senderRole", "sentAt")},
            {"orgId": "o1", "groupId": "g1", "sourceType": "message", "messageId": "m2", "senderName": "Asha", "senderRole": "admin", "sentAt": "2026-01-05T10:00:00.000Z"},
        )
        self.assertEqual(payload["content"], "Ben: release this week? " + "x" * 181 + "\nAsha: yes, Friday\nBen: great")
        # The model reads only the start of a long text, so the message itself goes first.
        self.assertTrue(self.embedded[0].startswith("Asha: yes, Friday\n"))

    def test_search_never_crosses_company_or_group(self):
        for org, group, message_id in (("o1", "g1", "mine"), ("o1", "g2", "other-group"), ("o2", "g1", "other-company")):
            self.assertEqual(self.post({"orgId": org, "groupId": group, "messages": [_item(message_id, "secret plan")]}).status_code, 200)
        self.assertEqual([p["messageId"] for p in self.search("o1", "g1")], ["mine"])
        self.assertEqual(self.search("o3", "g1"), [])
        for org, group in (("", "g1"), ("o1", "")):
            with self.assertRaises(ValueError):
                self.search(org, group)

    def test_document_answers_never_receive_messages(self):
        self.post({"orgId": "o1", "groupId": "g1", "messages": [_item("m1", "chat")]})
        qdrant_store.upsert_document_chunks(org_id="o1", group_id="g1", document_id="d1", chunks=[{"chunkIndex": 0, "content": "doc", "sourceType": "document"}], embeddings=[VECTOR])
        # Points written before sourceType existed must still be found.
        qdrant_store.upsert_document_chunks(org_id="o1", group_id="g1", document_id="old", chunks=[{"chunkIndex": 0, "content": "old doc"}], embeddings=[VECTOR])
        found = qdrant_store.search_group_chunks(org_id="o1", group_id="g1", query_vector=VECTOR, limit=20, score_threshold=0.1)
        self.assertEqual(sorted(r["payload"]["content"] for r in found), ["doc", "old doc"])

    def test_token_and_input_are_checked(self):
        good = {"orgId": "o1", "groupId": "g1", "messages": [_item("m1", "hi")]}
        self.assertEqual(self.post(good, token="wrong").status_code, 401)
        for bad in ({**good, "orgId": ""}, {**good, "groupId": ""}, {**good, "messages": []}, {**good, "messages": [_item("m1", "")]}, {**good, "messages": [_item("m", "hi")] * 65}):
            self.assertEqual(self.post(bad).status_code, 422, str(bad)[:60])
        self.assertEqual(self.search("o1", "g1"), [])

    def test_a_second_batch_is_told_to_wait(self):
        with patch.object(message_index, "_busy", True):
            reply = self.post({"orgId": "o1", "groupId": "g1", "messages": [_item("m1", "hi")]})
        self.assertEqual((reply.status_code, reply.json()["detail"]), (503, {"code": "BUSY"}))

    def test_documents_come_first(self):
        with patch.object(rag_store, "_active", {"d1"}):
            reply = self.post({"orgId": "o1", "groupId": "g1", "messages": [_item("m1", "hi")]})
        self.assertEqual(reply.status_code, 503)
        self.assertEqual(self.embedded, [])


if __name__ == "__main__":
    unittest.main()
