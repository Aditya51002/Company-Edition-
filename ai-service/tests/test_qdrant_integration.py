import os
import unittest
import uuid

from app.qdrant_store import delete_document_vectors, initialize_qdrant, search_group_chunks, upsert_document_chunks


@unittest.skipUnless(os.getenv("QDRANT_INTEGRATION") == "1", "set QDRANT_INTEGRATION=1 to use Qdrant Cloud")
class QdrantCloudIntegrationTests(unittest.TestCase):
    def test_upsert_tenant_isolation_retrieval_and_delete(self):
        initialize_qdrant()
        org_id = f"collix-test-org-{uuid.uuid4()}"
        group_id = f"collix-test-{uuid.uuid4()}"
        other_group_id = f"collix-test-{uuid.uuid4()}"
        document_id = str(uuid.uuid4())
        chunks = [
            {
                "groupId": group_id,
                "documentId": document_id,
                "chunkIndex": 0,
                "content": "qdrant integration sentinel text",
                "source": "integration-test.txt",
            }
        ]
        vector = [1.0] + [0.0] * 383

        try:
            point_ids = upsert_document_chunks(
                org_id=org_id, group_id=group_id,
                document_id=document_id,
                chunks=chunks,
                embeddings=[vector],
            )
            self.assertEqual(len(point_ids), 1)
            own_results = search_group_chunks(
                org_id=org_id, group_id=group_id,
                query_vector=vector,
                limit=5,
                score_threshold=0.5,
            )
            other_results = search_group_chunks(
                org_id=org_id, group_id=other_group_id,
                query_vector=vector,
                limit=5,
                score_threshold=0.5,
            )

            self.assertEqual([result["payload"]["documentId"] for result in own_results], [document_id])
            self.assertEqual(other_results, [])
            other_org_results = search_group_chunks(
                org_id=f"collix-test-org-{uuid.uuid4()}", group_id=group_id,
                query_vector=vector,
                limit=5,
                score_threshold=0.5,
            )
            self.assertEqual(other_org_results, [])
            self.assertEqual(delete_document_vectors(org_id=org_id, group_id=group_id, document_id=document_id), 1)
            after_delete = search_group_chunks(
                org_id=org_id, group_id=group_id,
                query_vector=vector,
                limit=5,
                score_threshold=0.5,
            )
            self.assertEqual(after_delete, [])
        finally:
            delete_document_vectors(org_id=org_id, group_id=group_id, document_id=document_id)


if __name__ == "__main__":
    unittest.main()
