import hashlib
import logging
import math
import threading
import uuid
from collections import defaultdict
from contextlib import contextmanager
from functools import lru_cache
from typing import Any

from qdrant_client import QdrantClient, models

from app.config import settings

logger = logging.getLogger("collix")

VECTOR_DIMENSION = 384
TENANT_FIELD = "groupId"
# Company scope. Normal keyword index; groupId stays the is_tenant index.
ORG_FIELD = "orgId"
DOCUMENT_FIELD = "documentId"
# "message" for chat messages; document points carry "document" (the oldest ones nothing).
SOURCE_FIELD = "sourceType"
BATCH_SIZE = 64


class QdrantConfigurationError(RuntimeError):
    pass


class QdrantUnavailableError(RuntimeError):
    pass


class CompanyDataDeleted(RuntimeError):
    """The company deleted its search data after this work began."""


# Work that began before a deletion must not write after it. ai_run is the company's counter in the backend: a deletion
# raises it, and later work carries the new number. A lock per company, so a long deletion holds up nobody else.
# shortcut: known to this process only, keep it in a shared store if several copies of this service ever run.
# A restart forgets it, but also ends the work it guards against.
_company_locks: defaultdict[str, threading.Lock] = defaultdict(threading.Lock)
_deleted_at_run: dict[str, int] = {}


@contextmanager
def _writing(org_id: str, ai_run: int):
    with _company_locks[str(org_id)]:
        if ai_run < _deleted_at_run.get(str(org_id), 0):
            raise CompanyDataDeleted("The company deleted its search data")
        yield


def _classify_qdrant_error(exc: Exception, action: str) -> None:
    if isinstance(exc, (ValueError, QdrantConfigurationError, QdrantUnavailableError)):
        raise exc
    status_code = getattr(exc, "status_code", None)
    msg = str(exc).lower()
    if status_code in (400, 401, 403, 404, 422) or any(
        token in msg for token in ("index required", "bad request", "not found")
    ):
        raise QdrantConfigurationError(f"{action}: {exc}") from exc
    raise QdrantUnavailableError(f"{action}: {exc}") from exc


def _require_qdrant_settings() -> tuple[str, str, str]:
    if not settings.qdrant_url or not settings.qdrant_api_key:
        raise QdrantConfigurationError("QDRANT_URL and QDRANT_API_KEY must be configured")
    if not settings.qdrant_collection:
        raise QdrantConfigurationError("QDRANT_COLLECTION must be configured")
    return settings.qdrant_url, settings.qdrant_api_key, settings.qdrant_collection


@lru_cache(maxsize=1)
def get_qdrant_client() -> QdrantClient:
    url, api_key, _ = _require_qdrant_settings()
    try:
        return QdrantClient(url=url, api_key=api_key, timeout=10.0)
    except Exception as exc:  # configuration/client construction errors
        raise QdrantConfigurationError(f"Could not configure Qdrant client: {exc}") from exc


def _collection_dimensions(collection_info: Any) -> tuple[int | None, str | None, str | None]:
    vectors = collection_info.config.params.vectors
    if isinstance(vectors, dict):
        # Qdrant Cloud may serialize an unnamed vector as a map with an empty
        # key. Accept only that representation; named or multiple vectors are
        # incompatible with this service's unnamed-vector queries.
        if len(vectors) != 1 or "" not in vectors:
            raise QdrantConfigurationError("Qdrant collection must use one unnamed dense vector")
        vectors = vectors[""]
    size = getattr(vectors, "size", None)
    distance = getattr(vectors, "distance", None)
    datatype = getattr(vectors, "datatype", None)
    distance_name = str(getattr(distance, "value", distance)).lower().split(".")[-1]
    datatype_name = str(getattr(datatype, "value", datatype)).lower().split(".")[-1] if datatype else None
    return size, distance_name, datatype_name


def _validate_keyword_index(
    payload_schema: dict[str, Any],
    field_name: str,
    collection_name: str,
    *,
    require_tenant: bool = False,
) -> None:
    index_info = payload_schema.get(field_name)
    if index_info is None:
        raise QdrantConfigurationError(
            f"Collection '{collection_name}' needs a keyword payload index on {field_name}"
        )
    data_type = str(getattr(index_info, "data_type", "")).lower().split(".")[-1]
    if data_type != "keyword":
        raise QdrantConfigurationError(f"{field_name} payload index must be keyword type")
    if require_tenant:
        index_params = getattr(index_info, "params", None)
        keyword_params = getattr(index_params, "keyword_index_params", None) or index_params
        is_tenant = getattr(keyword_params, "is_tenant", None)
        if is_tenant is not True:
            raise QdrantConfigurationError(f"{field_name} payload index must enable is_tenant")


def ensure_payload_indexes(client: QdrantClient | None = None) -> None:
    _, _, collection_name = _require_qdrant_settings()
    qdrant = client or get_qdrant_client()
    try:
        info = qdrant.get_collection(collection_name=collection_name)
    except Exception as exc:
        _classify_qdrant_error(exc, f"Qdrant collection '{collection_name}' is unavailable")

    payload_schema = getattr(info, "payload_schema", None) or {}

    if payload_schema.get(TENANT_FIELD) is None:
        try:
            qdrant.create_payload_index(
                collection_name=collection_name,
                field_name=TENANT_FIELD,
                field_schema=models.KeywordIndexParams(
                    type=models.KeywordIndexType.KEYWORD,
                    is_tenant=True,
                ),
                wait=True,
            )
        except Exception as exc:
            raise QdrantConfigurationError(
                f"Failed to create tenant payload index '{TENANT_FIELD}' on '{collection_name}': {exc}"
            ) from exc

    for field_name in (DOCUMENT_FIELD, ORG_FIELD, SOURCE_FIELD):
        if payload_schema.get(field_name) is not None:
            continue
        try:
            qdrant.create_payload_index(
                collection_name=collection_name,
                field_name=field_name,
                field_schema=models.PayloadSchemaType.KEYWORD,
                wait=True,
            )
        except Exception as exc:
            raise QdrantConfigurationError(
                f"Failed to create payload index '{field_name}' on '{collection_name}': {exc}"
            ) from exc


def validate_collection(client: QdrantClient | None = None) -> None:
    _, _, collection_name = _require_qdrant_settings()
    qdrant = client or get_qdrant_client()
    try:
        info = qdrant.get_collection(collection_name=collection_name)
    except Exception as exc:
        _classify_qdrant_error(exc, f"Qdrant collection '{collection_name}' is unavailable")

    size, distance, datatype = _collection_dimensions(info)
    if size != VECTOR_DIMENSION:
        raise QdrantConfigurationError(
            f"Collection '{collection_name}' has vector size {size}; expected {VECTOR_DIMENSION}"
        )
    if distance != "cosine":
        raise QdrantConfigurationError(
            f"Collection '{collection_name}' uses {distance}; expected cosine distance"
        )
    if datatype not in (None, "float32"):
        raise QdrantConfigurationError(
            f"Collection '{collection_name}' uses {datatype}; expected float32 vectors"
        )

    payload_schema = getattr(info, "payload_schema", None) or {}
    _validate_keyword_index(payload_schema, TENANT_FIELD, collection_name, require_tenant=True)
    _validate_keyword_index(payload_schema, DOCUMENT_FIELD, collection_name, require_tenant=False)
    _validate_keyword_index(payload_schema, ORG_FIELD, collection_name, require_tenant=False)
    _validate_keyword_index(payload_schema, SOURCE_FIELD, collection_name, require_tenant=False)


def initialize_qdrant(client: QdrantClient | None = None) -> None:
    ensure_payload_indexes(client)
    validate_collection(client)


def close_qdrant_client() -> None:
    if get_qdrant_client.cache_info().currsize:
        get_qdrant_client().close()
        get_qdrant_client.cache_clear()


def check_qdrant_ready() -> bool:
    try:
        validate_collection()
        return True
    except (QdrantConfigurationError, QdrantUnavailableError):
        return False


def point_id_for_chunk(org_id: str, group_id: str, document_id: str, chunk_index: int, content: str) -> str:
    content_hash = hashlib.sha256(content.encode("utf-8")).hexdigest()
    identity = f"collix:{org_id}:{group_id}:{document_id}:{chunk_index}:{content_hash}"
    return str(uuid.uuid5(uuid.NAMESPACE_URL, identity))


def _validate_vector(vector: list[float]) -> list[float]:
    if len(vector) != VECTOR_DIMENSION:
        raise ValueError(
            f"Embedding dimension mismatch: got {len(vector)}, expected {VECTOR_DIMENSION}"
        )
    if not all(math.isfinite(value) for value in vector):
        raise ValueError("Embedding contains a non-finite value")
    return [float(value) for value in vector]


def _tenant_document_filter(org_id: str, group_id: str, document_id: str | None = None) -> models.Filter:
    """Every Qdrant read, scroll and delete goes through here: always company AND group."""
    if not org_id or not group_id:
        raise ValueError("org_id and group_id are required for tenant-scoped Qdrant access")
    conditions = [
        models.FieldCondition(key=ORG_FIELD, match=models.MatchValue(value=str(org_id))),
        models.FieldCondition(key=TENANT_FIELD, match=models.MatchValue(value=str(group_id))),
    ]
    if document_id is not None:
        conditions.append(
            models.FieldCondition(key="documentId", match=models.MatchValue(value=str(document_id)))
        )
    return models.Filter(must=conditions)


def _scroll_point_ids(client: QdrantClient, org_id: str, group_id: str, document_id: str) -> list[str | int]:
    _, _, collection_name = _require_qdrant_settings()
    point_ids: list[str | int] = []
    offset = None
    while True:
        points, offset = client.scroll(
            collection_name=collection_name,
            scroll_filter=_tenant_document_filter(org_id, group_id, document_id),
            limit=256,
            offset=offset,
            with_payload=False,
            with_vectors=False,
        )
        point_ids.extend(point.id for point in points)
        if offset is None:
            return point_ids


def _remove_added(client: QdrantClient, collection_name: str, added: list[str]) -> None:
    """A failed upload leaves nothing half indexed. If Qdrant is down, the retry or the backend removes it."""
    try:
        client.delete(collection_name=collection_name, points_selector=models.PointIdsList(points=added), wait=True)
    except Exception:
        logger.warning("Could not remove the points of a failed upload")


def upsert_document_chunks(
    *,
    org_id: str,
    group_id: str,
    document_id: str,
    chunks: list[dict[str, Any]],
    embeddings: list[list[float]],
    ai_run: int = 0,
) -> list[str]:
    if not org_id or not group_id or not document_id:
        raise ValueError("org_id, group_id and document_id are required for vector insertion")
    if len(chunks) != len(embeddings):
        raise ValueError("Chunk and embedding counts do not match")

    _, _, collection_name = _require_qdrant_settings()
    point_ids: list[str] = []
    points: list[models.PointStruct] = []

    for chunk, vector in zip(chunks, embeddings):
        content = str(chunk["content"])
        index = int(chunk["chunkIndex"])
        point_id = point_id_for_chunk(org_id, group_id, document_id, index, content)
        point_ids.append(point_id)
        payload = {
            **chunk,
            "orgId": str(org_id),
            "groupId": str(group_id),
            "documentId": str(document_id),
            "content": content,
        }
        points.append(
            models.PointStruct(id=point_id, vector=_validate_vector(vector), payload=payload)
        )

    # Upload in bounded batches. Stable IDs make retries safe after a partial upload.
    client, old_ids, sent = None, None, 0
    try:
        client = get_qdrant_client()
        old_ids = set(_scroll_point_ids(client, org_id, group_id, document_id))
        for start in range(0, len(points), BATCH_SIZE):
            with _writing(org_id, ai_run):
                client.upsert(
                    collection_name=collection_name,
                    points=points[start : start + BATCH_SIZE],
                    wait=True,
                )
            sent = start + BATCH_SIZE
        stale_ids = old_ids.difference(point_ids)
        if stale_ids:
            client.delete(
                collection_name=collection_name,
                points_selector=models.PointIdsList(points=list(stale_ids)),
                wait=True,
            )
    except Exception as exc:
        if sent:  # the batch that failed may have been stored too
            added = [i for i in point_ids[: sent + BATCH_SIZE] if i not in old_ids]
            if added:
                _remove_added(client, collection_name, added)
        _classify_qdrant_error(exc, "Qdrant document upsert failed")
    return point_ids


def delete_document_vectors(*, org_id: str, group_id: str, document_id: str) -> int:
    if not org_id or not group_id or not document_id:
        raise ValueError("org_id, group_id and document_id are required for vector deletion")
    _, _, collection_name = _require_qdrant_settings()
    try:
        client = get_qdrant_client()
        old_ids = _scroll_point_ids(client, org_id, group_id, document_id)
        if old_ids:
            client.delete(
                collection_name=collection_name,
                points_selector=models.FilterSelector(
                    filter=_tenant_document_filter(org_id, group_id, document_id)
                ),
                wait=True,
            )
        return len(old_ids)
    except Exception as exc:
        _classify_qdrant_error(exc, "Qdrant document deletion failed")


def delete_company_vectors(*, org_id: str, ai_run: int) -> None:
    """Everything of one company, chat and files. The only filter without a group, so it is built here and nowhere else."""
    org_id = str(org_id or "").strip()
    if not org_id:
        raise ValueError("org_id is required: without it this would delete other companies' data")
    _, _, collection_name = _require_qdrant_settings()
    only_company = models.Filter(must=[models.FieldCondition(key=ORG_FIELD, match=models.MatchValue(value=org_id))])
    with _company_locks[org_id]:
        _deleted_at_run[org_id] = max(ai_run, _deleted_at_run.get(org_id, 0))
        try:
            get_qdrant_client().delete(
                collection_name=collection_name, points_selector=models.FilterSelector(filter=only_company), wait=True
            )
        except Exception as exc:
            _classify_qdrant_error(exc, "Qdrant company deletion failed")


def _is_message() -> models.FieldCondition:
    return models.FieldCondition(key=SOURCE_FIELD, match=models.MatchValue(value="message"))


def upsert_messages(*, org_id: str, group_id: str, items: list[dict[str, Any]], embeddings: list[list[float]], alone: list[list[float]], ai_run: int = 0) -> None:
    """Two entries for each message: embedded with its neighbours, and alone. Both carry the same payload and are written in one call."""
    if not org_id or not group_id:
        raise ValueError("org_id and group_id are required for vector insertion")
    if not len(items) == len(embeddings) == len(alone):
        raise ValueError("Message and embedding counts do not match")
    _, _, collection_name = _require_qdrant_settings()
    points = [
        models.PointStruct(
            # Fixed for each message and kind: indexing it again replaces both.
            id=str(uuid.uuid5(uuid.NAMESPACE_URL, f"collix:{kind}:{org_id}:{group_id}:{item['messageId']}")),
            vector=_validate_vector(vector),
            payload={**item, "orgId": str(org_id), "groupId": str(group_id), "sourceType": "message"},
        )
        for kind, vectors in (("message", embeddings), ("message-alone", alone))
        for item, vector in zip(items, vectors)
    ]
    try:
        with _writing(org_id, ai_run):
            get_qdrant_client().upsert(collection_name=collection_name, points=points, wait=True)
    except Exception as exc:
        _classify_qdrant_error(exc, "Qdrant message upsert failed")


def _search(query_filter: models.Filter, query_vector: list[float], limit: int, score_threshold: float) -> list[dict[str, Any]]:
    _, _, collection_name = _require_qdrant_settings()
    try:
        client = get_qdrant_client()
        response = client.query_points(
            collection_name=collection_name,
            query=_validate_vector(query_vector),
            query_filter=query_filter,
            limit=limit,
            score_threshold=score_threshold,
            with_payload=True,
            with_vectors=False,
        )
    except Exception as exc:
        _classify_qdrant_error(exc, "Qdrant group search failed")

    return [
        {"payload": point.payload or {}, "score": float(point.score)}
        for point in response.points
    ]


def search_group_chunks(
    *, org_id: str, group_id: str, query_vector: list[float], limit: int, score_threshold: float
) -> list[dict[str, Any]]:
    """Document chunks only: chat messages do not feed answers yet."""
    scoped = _tenant_document_filter(org_id, group_id)
    return _search(models.Filter(must=scoped.must, must_not=[_is_message()]), query_vector, limit, score_threshold)


def search_group_messages(
    *, org_id: str, group_id: str, query_vector: list[float], limit: int, score_threshold: float
) -> list[dict[str, Any]]:
    """The best `limit` different messages. One found through both of its entries counts once, with the better score."""
    scoped = _tenant_document_filter(org_id, group_id)
    entries = _search(models.Filter(must=[*scoped.must, _is_message()]), query_vector, 2 * limit, score_threshold)
    best: dict[Any, dict[str, Any]] = {}
    for entry in entries:  # best first
        best.setdefault(entry["payload"].get("messageId"), entry)
    return list(best.values())[:limit]
