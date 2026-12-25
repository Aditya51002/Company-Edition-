"""Every Qdrant call built by qdrant_store must carry BOTH the orgId and the groupId condition."""
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from app import qdrant_store


def _conditions(qdrant_filter):
    return {(item.key, item.match.value) for item in qdrant_filter.must}


class QdrantOrgScopeTests(unittest.TestCase):
    def setUp(self):
        patcher = patch.object(
            qdrant_store,
            "_require_qdrant_settings",
            return_value=("https://qdrant.example", "key", "collix_vectors"),
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        self.client = MagicMock()
        self.client.scroll.return_value = ([SimpleNamespace(id="old")], None)
        self.client.query_points.return_value = SimpleNamespace(points=[])
        client_patcher = patch.object(qdrant_store, "get_qdrant_client", return_value=self.client)
        client_patcher.start()
        self.addCleanup(client_patcher.stop)

    def assert_scoped(self, qdrant_filter):
        conditions = _conditions(qdrant_filter)
        self.assertIn(("orgId", "org-a"), conditions)
        self.assertIn(("groupId", "group-a"), conditions)

    def test_search_upsert_scroll_and_delete_all_scope_by_org_and_group(self):
        qdrant_store.search_group_chunks(org_id="org-a", group_id="group-a", query_vector=[0.0] * 384, limit=3, score_threshold=0.1)
        qdrant_store.upsert_document_chunks(
            org_id="org-a",
            group_id="group-a",
            document_id="doc-a",
            chunks=[{"chunkIndex": 0, "content": "x"}],
            embeddings=[[0.0] * 384],
        )
        qdrant_store.delete_document_vectors(org_id="org-a", group_id="group-a", document_id="doc-a")

        self.assert_scoped(self.client.query_points.call_args.kwargs["query_filter"])
        for call in self.client.scroll.call_args_list:
            self.assert_scoped(call.kwargs["scroll_filter"])
        filter_deletes = [
            call.kwargs["points_selector"].filter
            for call in self.client.delete.call_args_list
            if hasattr(call.kwargs["points_selector"], "filter")
        ]
        self.assertTrue(filter_deletes)
        for qdrant_filter in filter_deletes:
            self.assert_scoped(qdrant_filter)
        for call in self.client.upsert.call_args_list:
            for point in call.kwargs["points"]:
                self.assertEqual(point.payload["orgId"], "org-a")
                self.assertEqual(point.payload["groupId"], "group-a")

    def test_filter_refuses_missing_org(self):
        with self.assertRaises(ValueError):
            qdrant_store._tenant_document_filter("", "group-a")
        with self.assertRaises(ValueError):
            qdrant_store.search_group_chunks(org_id="", group_id="group-a", query_vector=[0.0] * 384, limit=3, score_threshold=0.1)


if __name__ == "__main__":
    unittest.main()
