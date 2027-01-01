import os
import unittest
import uuid

from qdrant_client import models

from app.config import settings
from app.qdrant_store import (
    delete_document_vectors,
    get_qdrant_client,
    initialize_qdrant,
    search_group_chunks,
    search_group_messages,
    upsert_document_chunks,
    upsert_messages,
)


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

    @unittest.skipIf(settings.qdrant_collection == "collix_vectors", "set QDRANT_COLLECTION to an existing test collection")
    def test_messages_are_found_only_in_their_company_and_group(self):
        initialize_qdrant()
        org_id, group_id = f"collix-test-org-{uuid.uuid4()}", f"collix-test-{uuid.uuid4()}"
        vector = [1.0] + [0.0] * 383
        search = {"query_vector": vector, "limit": 5, "score_threshold": 0.5}
        try:
            upsert_messages(org_id=org_id, group_id=group_id, items=[{"messageId": "m1", "content": "sentinel"}], embeddings=[vector], alone=[vector])
            self.assertEqual([r["payload"]["messageId"] for r in search_group_messages(org_id=org_id, group_id=group_id, **search)], ["m1"])
            self.assertEqual(search_group_messages(org_id=org_id, group_id=f"{group_id}-other", **search), [])
            self.assertEqual(search_group_messages(org_id=f"{org_id}-other", group_id=group_id, **search), [])
            self.assertEqual(search_group_chunks(org_id=org_id, group_id=group_id, **search), [])
        finally:
            get_qdrant_client().delete(
                collection_name=settings.qdrant_collection,
                points_selector=models.FilterSelector(filter=models.Filter(must=[
                    models.FieldCondition(key="orgId", match=models.MatchValue(value=org_id)),
                ])),
                wait=True,
            )


if __name__ == "__main__":
    unittest.main()
