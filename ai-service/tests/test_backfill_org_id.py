import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from scripts import backfill_org_id


class BackfillOrgIdTests(unittest.TestCase):
    def setUp(self):
        self.client = MagicMock()
        self.client.count.return_value = SimpleNamespace(count=3)

    def test_sets_org_id_per_group_filter_and_ensures_index(self):
        with patch.object(backfill_org_id, "ensure_payload_indexes") as ensure:
            counts = backfill_org_id.backfill({"g1": "o1", "g2": "o2"}, self.client, "c")
        self.assertEqual(counts, {"g1": 3, "g2": 3})
        calls = self.client.set_payload.call_args_list
        self.assertEqual([call.kwargs["payload"] for call in calls], [{"orgId": "o1"}, {"orgId": "o2"}])
        self.assertEqual(
            [call.kwargs["points"].must[0].match.value for call in calls],
            ["g1", "g2"],
        )
        ensure.assert_called_once_with(self.client)

    def test_dry_run_only_counts(self):
        with patch.object(backfill_org_id, "ensure_payload_indexes") as ensure:
            backfill_org_id.backfill({"g1": "o1"}, self.client, "c", dry_run=True)
        self.client.set_payload.assert_not_called()
        ensure.assert_not_called()


if __name__ == "__main__":
    unittest.main()
