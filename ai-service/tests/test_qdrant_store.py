import unittest
from types import SimpleNamespace
from unittest.mock import patch

from qdrant_client import models
from qdrant_client.http.exceptions import UnexpectedResponse

from app import qdrant_store


def _make_collection_info(
    *,
    size=384,
    distance=models.Distance.COSINE,
    datatype=None,
    payload_schema=None,
):
    if payload_schema is None:
        payload_schema = {
            "groupId": SimpleNamespace(
                data_type="keyword",
                params=SimpleNamespace(keyword_index_params=SimpleNamespace(is_tenant=True)),
            ),
            "documentId": SimpleNamespace(data_type="keyword", params=None),
            "orgId": SimpleNamespace(data_type="keyword", params=None),
            "sourceType": SimpleNamespace(data_type="keyword", params=None),
        }
    return SimpleNamespace(
        config=SimpleNamespace(
            params=SimpleNamespace(
                vectors=SimpleNamespace(size=size, distance=distance, datatype=datatype)
            )
        ),
        payload_schema=payload_schema,
    )


class QdrantStoreTests(unittest.TestCase):
    def setUp(self):
        self.real_require = qdrant_store._require_qdrant_settings
        self.config = patch.object(
            qdrant_store,
            "_require_qdrant_settings",
            return_value=("https://qdrant.example", "test-key", "collix_vectors"),
        )
        self.config.start()
        self.addCleanup(self.config.stop)

    def test_missing_cloud_credentials_fail_configuration(self):
        with (
            patch.object(qdrant_store, "_require_qdrant_settings", self.real_require),
            patch.object(qdrant_store.settings, "qdrant_url", ""),
            patch.object(qdrant_store.settings, "qdrant_api_key", ""),
        ):
            with self.assertRaisesRegex(qdrant_store.QdrantConfigurationError, "QDRANT_URL"):
                qdrant_store._require_qdrant_settings()

    def test_validates_collection_dimensions_distance_and_indexes(self):
        info = _make_collection_info()
        client = SimpleNamespace(get_collection=lambda **_: info)

        qdrant_store.validate_collection(client)

    def test_rejects_incompatible_collection_dimensions(self):
        info = _make_collection_info(size=768)
        client = SimpleNamespace(get_collection=lambda **_: info)

        with self.assertRaisesRegex(qdrant_store.QdrantConfigurationError, "expected 384"):
            qdrant_store.validate_collection(client)

    def test_missing_document_id_index_fails_validation(self):
        info = _make_collection_info(
            payload_schema={
                "groupId": SimpleNamespace(
                    data_type="keyword",
                    params=SimpleNamespace(keyword_index_params=SimpleNamespace(is_tenant=True)),
                )
            }
        )
        client = SimpleNamespace(get_collection=lambda **_: info)

        with self.assertRaisesRegex(qdrant_store.QdrantConfigurationError, "documentId"):
            qdrant_store.validate_collection(client)

    def test_initialize_creates_missing_document_id_index_without_recreating_collection(self):
        schema = {
            "groupId": SimpleNamespace(
                data_type="keyword",
                params=SimpleNamespace(keyword_index_params=SimpleNamespace(is_tenant=True)),
            )
        }

        class FakeClient:
            created = []

            def get_collection(self, **_):
                return _make_collection_info(payload_schema=dict(schema))

            def create_payload_index(self, **kwargs):
                self.created.append(kwargs)
                schema[kwargs["field_name"]] = SimpleNamespace(data_type="keyword", params=None)

        client = FakeClient()
        qdrant_store.initialize_qdrant(client)

        self.assertEqual([item["field_name"] for item in client.created], ["documentId", "orgId", "sourceType"])
        self.assertEqual(client.created[0]["field_schema"], models.PayloadSchemaType.KEYWORD)
        self.assertTrue(client.created[0]["wait"])

    def test_existing_indexes_are_not_unnecessarily_recreated(self):
        class FakeClient:
            created = []

            def get_collection(self, **_):
                return _make_collection_info()

            def create_payload_index(self, **kwargs):
                self.created.append(kwargs)

        client = FakeClient()
        qdrant_store.initialize_qdrant(client)
        self.assertEqual(client.created, [])

    def test_incorrect_document_id_index_type_fails_validation(self):
        info = _make_collection_info(
            payload_schema={
                "groupId": SimpleNamespace(
                    data_type="keyword",
                    params=SimpleNamespace(keyword_index_params=SimpleNamespace(is_tenant=True)),
                ),
                "documentId": SimpleNamespace(data_type="integer", params=None),
            }
        )
        client = SimpleNamespace(get_collection=lambda **_: info)

        with self.assertRaisesRegex(qdrant_store.QdrantConfigurationError, "documentId payload index must be keyword"):
            qdrant_store.validate_collection(client)

    def test_missing_group_id_index_fails_validation(self):
        info = _make_collection_info(
            payload_schema={
                "documentId": SimpleNamespace(data_type="keyword", params=None),
            }
        )
        client = SimpleNamespace(get_collection=lambda **_: info)

        with self.assertRaisesRegex(qdrant_store.QdrantConfigurationError, "groupId"):
            qdrant_store.validate_collection(client)

    def test_incorrect_group_id_tenant_configuration_fails_validation(self):
        info = _make_collection_info(
            payload_schema={
                "groupId": SimpleNamespace(
                    data_type="keyword",
                    params=SimpleNamespace(keyword_index_params=SimpleNamespace(is_tenant=False)),
                ),
                "documentId": SimpleNamespace(data_type="keyword", params=None),
            }
        )
        client = SimpleNamespace(get_collection=lambda **_: info)

        with self.assertRaisesRegex(qdrant_store.QdrantConfigurationError, "is_tenant"):
            qdrant_store.validate_collection(client)

    def test_failed_index_creation_raises_configuration_error(self):
        class FakeClient:
            def get_collection(self, **_):
                return _make_collection_info(payload_schema={})

            def create_payload_index(self, **_):
                raise RuntimeError("permission denied")

        with self.assertRaisesRegex(qdrant_store.QdrantConfigurationError, "Failed to create"):
            qdrant_store.initialize_qdrant(FakeClient())

    def test_qdrant_400_missing_index_is_classified_as_configuration_error(self):
        class FakeClient:
            def scroll(self, **_):
                raise UnexpectedResponse(
                    status_code=400,
                    reason_phrase="Bad Request",
                    content=b'Index required but not found for "documentId"',
                    headers={},
                )

        with patch.object(qdrant_store, "get_qdrant_client", return_value=FakeClient()):
            with self.assertRaises(qdrant_store.QdrantConfigurationError):
                qdrant_store.delete_document_vectors(org_id="org-a", group_id="group-a", document_id="doc-a")

    def test_retrieval_always_filters_by_requested_group(self):
        expected_payload = {"groupId": "group-a", "content": "Only A"}

        class FakeClient:
            def query_points(self, **kwargs):
                self.kwargs = kwargs
                tenant = kwargs["query_filter"].must[1].match.value
                points = [SimpleNamespace(payload=expected_payload, score=0.91)] if tenant == "group-a" else []
                return SimpleNamespace(points=points)

        client = FakeClient()
        with patch.object(qdrant_store, "get_qdrant_client", return_value=client):
            results = qdrant_store.search_group_chunks(
                org_id="org-a", group_id="group-a",
                query_vector=[0.0] * 384,
                limit=10,
                score_threshold=0.5,
            )

        self.assertEqual([item["payload"]["groupId"] for item in results], ["group-a"])
        conditions = [(item.key, item.match.value) for item in client.kwargs["query_filter"].must]
        self.assertEqual(conditions, [("orgId", "org-a"), ("groupId", "group-a")])

    def test_search_rejects_missing_tenant(self):
        with self.assertRaisesRegex(ValueError, "org_id and group_id are required"):
            qdrant_store.search_group_chunks(
                org_id="org-a", group_id="",
                query_vector=[0.0] * 384,
                limit=5,
                score_threshold=0.5,
            )

    def test_empty_qdrant_results_are_returned_as_empty_context(self):
        class FakeClient:
            def query_points(self, **_):
                return SimpleNamespace(points=[])

        with patch.object(qdrant_store, "get_qdrant_client", return_value=FakeClient()):
            results = qdrant_store.search_group_chunks(
                org_id="org-a", group_id="group-empty",
                query_vector=[0.0] * 384,
                limit=5,
                score_threshold=0.5,
            )
        self.assertEqual(results, [])

    def test_rejects_wrong_embedding_dimension(self):
        with self.assertRaisesRegex(ValueError, "expected 384"):
            qdrant_store._validate_vector([0.0] * 383)

    def test_connection_failure_is_reported_as_unavailable(self):
        class BrokenClient:
            def get_collection(self, **_):
                raise TimeoutError("timed out")

        with self.assertRaises(qdrant_store.QdrantUnavailableError):
            qdrant_store.validate_collection(BrokenClient())

    def test_deterministic_point_ids_change_when_chunk_content_changes(self):
        first = qdrant_store.point_id_for_chunk("o", "g", "d", 0, "first")
        retry = qdrant_store.point_id_for_chunk("o", "g", "d", 0, "first")
        changed = qdrant_store.point_id_for_chunk("o", "g", "d", 0, "changed")
        other_org = qdrant_store.point_id_for_chunk("o2", "g", "d", 0, "first")
        self.assertEqual(first, retry)
        self.assertNotEqual(first, changed)
        self.assertNotEqual(first, other_org)

    def test_successful_document_ingestion_upserts_payload(self):
        class FakeClient:
            uploaded = []

            def scroll(self, **_):
                return ([], None)

            def upsert(self, **kwargs):
                self.uploaded.extend(kwargs["points"])

            def delete(self, **_):
                raise AssertionError("delete should not be called when no stale points exist")

        client = FakeClient()
        chunk = {
            "groupId": "group-a",
            "documentId": "doc-a",
            "chunkIndex": 0,
            "content": "hello world",
            "source": "doc.md",
        }
        with patch.object(qdrant_store, "get_qdrant_client", return_value=client):
            point_ids = qdrant_store.upsert_document_chunks(
                org_id="org-a", group_id="group-a",
                document_id="doc-a",
                chunks=[chunk],
                embeddings=[[0.1] * 384],
            )

        self.assertEqual(len(point_ids), 1)
        self.assertEqual(client.uploaded[0].payload["orgId"], "org-a")
        self.assertEqual(client.uploaded[0].payload["groupId"], "group-a")
        self.assertEqual(client.uploaded[0].payload["documentId"], "doc-a")

    def test_delete_is_scoped_to_both_group_and_document(self):
        class FakeClient:
            scroll_args = None
            delete_args = None

            def scroll(self, **kwargs):
                self.scroll_args = kwargs
                return ([SimpleNamespace(id="point-a")], None)

            def delete(self, **kwargs):
                self.delete_args = kwargs

        client = FakeClient()
        with patch.object(qdrant_store, "get_qdrant_client", return_value=client):
            deleted = qdrant_store.delete_document_vectors(org_id="org-a", group_id="group-a", document_id="doc-a")

        self.assertEqual(deleted, 1)
        scroll_conditions = client.scroll_args["scroll_filter"].must
        delete_conditions = client.delete_args["points_selector"].filter.must
        expected = [("orgId", "org-a"), ("groupId", "group-a"), ("documentId", "doc-a")]
        self.assertEqual([(item.key, item.match.value) for item in scroll_conditions], expected)
        self.assertEqual([(item.key, item.match.value) for item in delete_conditions], expected)

    def test_reindex_upserts_stable_points_then_removes_old_chunk_ids(self):
        class FakeClient:
            deleted = None
            uploaded = []

            def scroll(self, **_):
                return ([SimpleNamespace(id="old-point")], None)

            def upsert(self, **kwargs):
                self.uploaded.extend(kwargs["points"])

            def delete(self, **kwargs):
                self.deleted = kwargs["points_selector"].points

        client = FakeClient()
        chunk = {
            "groupId": "group-a",
            "documentId": "doc-a",
            "chunkIndex": 0,
            "content": "current text",
            "source": "notes.txt",
        }
        with patch.object(qdrant_store, "get_qdrant_client", return_value=client):
            point_ids = qdrant_store.upsert_document_chunks(
                org_id="org-a", group_id="group-a",
                document_id="doc-a",
                chunks=[chunk],
                embeddings=[[0.0] * 384],
            )

        self.assertEqual(client.uploaded[0].payload["groupId"], "group-a")
        self.assertEqual(client.uploaded[0].payload["documentId"], "doc-a")
        self.assertEqual(client.uploaded[0].payload["content"], "current text")
        self.assertEqual(client.deleted, ["old-point"])
        self.assertEqual(point_ids, [client.uploaded[0].id])

    def test_failed_reindex_preserves_existing_vectors(self):
        class FakeClient:
            deleted = False

            def scroll(self, **_):
                return ([SimpleNamespace(id="existing-point")], None)

            def upsert(self, **_):
                raise TimeoutError("qdrant timeout")

            def delete(self, **_):
                self.deleted = True

        client = FakeClient()
        chunk = {
            "groupId": "group-a",
            "documentId": "doc-a",
            "chunkIndex": 0,
            "content": "new text",
            "source": "notes.txt",
        }
        with patch.object(qdrant_store, "get_qdrant_client", return_value=client):
            with self.assertRaises(qdrant_store.QdrantUnavailableError):
                qdrant_store.upsert_document_chunks(
                    org_id="org-a", group_id="group-a",
                    document_id="doc-a",
                    chunks=[chunk],
                    embeddings=[[0.0] * 384],
                )

        self.assertFalse(client.deleted)


if __name__ == "__main__":
    unittest.main()
