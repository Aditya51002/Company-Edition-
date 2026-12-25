# Collix RAG Implementation

This document describes the active RAG implementation in `ai-service/` and
the backend calls that connect it to the app.

## Architecture

| Component | Active implementation |
|---|---|
| Text extraction | `pypdf` for PDFs, `docx2txt` for Word, UTF-8 for text |
| Cleaning and chunking | Strip extracted text; `RecursiveCharacterTextSplitter`, 1,000 characters with 150 overlap |
| Embeddings | `sentence-transformers/all-MiniLM-L6-v2` through `HuggingFaceEmbeddings`; normalized 384D vectors |
| Vector database | Qdrant Cloud collection `collix_vectors` |
| Distance | Cosine |
| LLM | Groq through LangChain `ChatGroq` |
| Orchestration | LangGraph, prompt token budgeting, JSON and SSE responses |

The active implementation uses Qdrant Cloud. FAISS is not part of the active
pipeline.

## Ingestion

1. The frontend uploads files to `POST /api/v1/groups/:groupId/documents`.
2. The Express backend validates the user and group membership, stores the
   source file with its configured storage provider, creates MongoDB document
   metadata, and queues processing.
3. The backend calls the AI service's `POST /ingest` with a shared
   `AI_SERVICE_TOKEN`, the group and document IDs, and the source URL.
4. The AI service downloads the source, extracts text, strips empty
   whitespace, splits it into overlapping chunks, and embeds each chunk with
   MiniLM. Each vector is checked for exactly 384 finite values.
5. Each point has a deterministic UUIDv5 ID based on `groupId`, `documentId`,
   `chunkIndex`, and a content hash. Payload includes `groupId`, `documentId`,
   `chunkIndex`, `content`, source/filename, MIME type, and page when present.
6. Qdrant receives points in bounded batches. If the complete upsert
   succeeds, obsolete points for that same group and document are deleted.
   Stable IDs allow safe retries; a failed upload leaves old points available
   and a later retry can clean up partial new points.
7. The backend stores vector IDs and processing metadata and moves the
   document to `ready`; failures set `failed` with an error message.

## Retrieval and response generation

1. A user asks the group's AI. The Express backend verifies the authenticated
   user's membership in the MongoDB group before calling the AI service.
2. The backend sends the authorized group ID, question, recent group messages,
   and workspace prompt over the authenticated service-to-service API.
3. The AI service embeds the question with the same model and queries
   `collix_vectors` using a required exact-match filter on `groupId`. It
   applies the existing candidate limit and similarity threshold, then
   returns the top context chunks.
4. The existing LangGraph prompt builder combines global and workspace
   instructions, recent messages, and retrieved document context. It trims
   to the configured model budget and retries once after reducing context if
   the provider rejects an oversized prompt.
5. Groq generates the answer. The AI service returns answer text, confidence,
   sources, and metadata (or streams thinking, deltas, and completion events).
   The backend applies response policy, stores the AI reply as a group
   message, and broadcasts it through Socket.IO.

## Tenant isolation and authorization

- The browser never receives `QDRANT_API_KEY` or `AI_SERVICE_TOKEN`.
- The AI HTTP endpoints used by the backend require the shared
  `X-AI-Service-Token` header.
- The Express backend checks group membership before every AI query.
- Every Qdrant retrieval query includes `groupId` in a mandatory filter; an
  empty tenant is rejected by the vector service.
- Document vector deletion includes both `groupId` and `documentId` in its
  Qdrant filter. The backend authorizes the deleting user before requesting
  deletion.
- The Qdrant `groupId` keyword payload index must have `is_tenant=true`.
  This improves tenant-specific locality; the query filter remains required
  for logical isolation.

## Qdrant Cloud collection

The configured collection must use a single unnamed dense vector:

- Name: `collix_vectors`
- Dimension: `384`
- Distance: cosine
- Datatype: float32
- Payload tenant field: keyword `groupId`, with `is_tenant=true`
- Payload document field: keyword `documentId`

At startup, the AI service inspects the existing `collix_vectors` collection,
creates any missing required payload index (`groupId` or `documentId`) without
recreating the collection or deleting existing vectors, and then validates
Qdrant credentials, connectivity, vector dimension, distance, datatype, and
both payload indexes. `GET /ready` reports Qdrant readiness.
It does not create or replace the collection.

Required `ai-service/.env` values:

```dotenv
QDRANT_URL=https://your-cluster-id.region.cloud.qdrant.io
QDRANT_API_KEY=your-qdrant-api-key
QDRANT_COLLECTION=collix_vectors
EMBEDDING_MODEL=sentence-transformers/all-MiniLM-L6-v2
AI_SERVICE_TOKEN=shared-random-secret
```

Set the same `AI_SERVICE_TOKEN` in `Server/.env`. Keep Qdrant credentials
server-side and out of source control.

## Fresh Qdrant data

The Qdrant collection starts with no imported vectors. New document uploads
are extracted, chunked, embedded, and indexed into Qdrant. There is no legacy
vector import step; existing source documents can be uploaded again through
the application when needed.

## Document lifecycle limitations

- Reprocessing one document replaces its Qdrant chunks after a successful
  upload.
- Document deletion requests scoped Qdrant deletion before removing MongoDB
  metadata. If Qdrant is unavailable, the backend keeps the document record
  and returns an error so stale vectors are not silently orphaned.
- Group deletion is not implemented in the backend. If group deletion is
  added, it must delete that group's Qdrant points before deleting the group.
- Source file storage still uses the configured ImageKit provider; Qdrant
  migration does not change file storage.
