"""Stamp orgId onto existing Qdrant points, one group at a time.

Usage (from ai-service/, after Server/scripts/migrate-to-orgs.js wrote the mapping):
    python -m scripts.backfill_org_id ../Server/org-backfill-map.json [--dry-run]

The mapping file is JSON: {"<groupId>": "<orgId>", ...}. Safe to re-run: set_payload is idempotent.
"""
import json
import sys

from qdrant_client import models

from app.qdrant_store import ORG_FIELD, TENANT_FIELD, ensure_payload_indexes, get_qdrant_client
from app.config import settings


def _group_filter(group_id: str) -> models.Filter:
    return models.Filter(must=[models.FieldCondition(key=TENANT_FIELD, match=models.MatchValue(value=str(group_id)))])


def backfill(mapping: dict[str, str], client, collection: str, dry_run: bool = False) -> dict[str, int]:
    counts: dict[str, int] = {}
    for group_id, org_id in mapping.items():
        counts[group_id] = client.count(collection_name=collection, count_filter=_group_filter(group_id), exact=True).count
        if not dry_run:
            client.set_payload(
                collection_name=collection,
                payload={ORG_FIELD: str(org_id)},
                points=_group_filter(group_id),
                wait=True,
            )
    if not dry_run:
        ensure_payload_indexes(client)  # creates the orgId keyword index if it is missing
    return counts


def main(argv: list[str]) -> int:
    args = [arg for arg in argv if not arg.startswith("--")]
    if len(args) != 1:
        print(__doc__)
        return 2
    with open(args[0], encoding="utf-8") as handle:
        mapping = json.load(handle)
    dry_run = "--dry-run" in argv
    counts = backfill(mapping, get_qdrant_client(), settings.qdrant_collection, dry_run=dry_run)
    for group_id, count in counts.items():
        print(f"group {group_id}: {count} point(s) -> orgId {mapping[group_id]}")
    print(f"{'Would update' if dry_run else 'Updated'} {sum(counts.values())} point(s) in {len(counts)} group(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
