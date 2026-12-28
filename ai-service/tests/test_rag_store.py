import unittest
from unittest.mock import AsyncMock, Mock, patch

from app import rag_store


class IngestionTests(unittest.IsolatedAsyncioTestCase):
    async def test_ingestion_embeds_chunks_and_persists_group_document_payload(self):
        vector = [0.0] * 384
        with (
            patch.object(rag_store, "_fetch_bytes", new=AsyncMock(return_value=b"raw")),
            patch.object(rag_store, "_extract_pages", return_value=[("A short document.", 1)]),
            patch.object(rag_store, "embed_texts", return_value=[vector]) as embed,
            patch.object(rag_store, "upsert_document_chunks", return_value=["point-1"]) as upsert,
        ):
            result = await rag_store.ingest_document(
                document_id="document-1",
                org_id="org-1",
                group_id="group-1",
                filename="notes.txt",
                mime_type="text/plain",
                content_base64="cmF3",
            )

        chunk_payload = upsert.call_args.kwargs["chunks"][0]
        self.assertEqual(embed.call_args.args[0], ["A short document."])
        self.assertEqual(chunk_payload["orgId"], "org-1")
        self.assertEqual(upsert.call_args.kwargs["org_id"], "org-1")
        self.assertEqual(chunk_payload["groupId"], "group-1")
        self.assertEqual(chunk_payload["documentId"], "document-1")
        self.assertEqual(chunk_payload["chunkIndex"], 0)
        self.assertEqual(chunk_payload["content"], "A short document.")
        self.assertEqual(chunk_payload["source"], "notes.txt")
        self.assertEqual(result["vectorIds"], ["point-1"])


class StatementCacheTests(unittest.TestCase):
    def setUp(self):
        rag_store._statements.clear()
        self.addCleanup(rag_store._statements.clear)
        self.model = Mock()
        self.model.embed_documents.side_effect = lambda texts: [[float(len(text))] * 384 for text in texts]
        patcher = patch.object(rag_store, "get_embeddings", return_value=self.model)
        patcher.start()
        self.addCleanup(patcher.stop)

    def embedded(self):
        return [text for call in self.model.embed_documents.call_args_list for text in call.args[0]]

    def test_each_text_is_embedded_once_and_keeps_its_own_vector(self):
        self.assertEqual([v[0] for v in rag_store.embed_statements(["a", "bbb", "a"])], [1, 3, 1])
        self.assertEqual([v[0] for v in rag_store.embed_statements(["cc", "bbb"])], [2, 3])
        self.assertEqual(self.embedded(), ["a", "bbb", "cc"])

    def test_the_memory_has_a_limit_and_drops_what_was_not_used_for_longest(self):
        with patch.object(rag_store, "MAX_STATEMENTS", 2):
            rag_store.embed_statements(["a", "bb"])
            rag_store.embed_statements(["a"])
            rag_store.embed_statements(["ccc"])
            self.assertEqual(list(rag_store._statements), ["a", "ccc"])
            many = ["x" * n for n in range(1, 40)]  # more than fit, in several batches: all still answered
            self.assertEqual([v[0] for v in rag_store.embed_statements(many)], [float(n) for n in range(1, 40)])
            self.assertEqual(len(rag_store._statements), 2)


if __name__ == "__main__":
    unittest.main()
