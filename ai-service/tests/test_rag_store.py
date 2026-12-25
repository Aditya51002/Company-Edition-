import unittest
from unittest.mock import AsyncMock, patch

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


if __name__ == "__main__":
    unittest.main()
