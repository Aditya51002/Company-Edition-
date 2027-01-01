# Collix AI Service

FastAPI RAG service for document ingestion and group-scoped retrieval. It
uses `sentence-transformers/all-MiniLM-L6-v2` to create normalized 384D
vectors, stores chunk vectors and payloads in Qdrant Cloud, and uses Groq for
response generation.

## Architecture

```text
Backend (after verifying the requesting user's group membership)
  ├── POST /ingest          → parse, clean, chunk, embed, Qdrant upsert
  ├── POST /ask             → group-filtered Qdrant search → prompt → Groq
  ├── POST /delete-document → group + document filtered Qdrant delete
  ├── POST /index-messages  → embed chat messages with their neighbours, Qdrant upsert
  └── POST /workspace-prompt → Groq structured output
```

All backend-to-AI requests require the shared `AI_SERVICE_TOKEN`. The AI
service never receives Qdrant credentials from the frontend. The Qdrant key
is held only by this Python service.

The collection must be named `collix_vectors`, use one unnamed dense vector
of 384 `float32` dimensions and cosine distance, and have two keyword payload
indexes:

- `groupId` (`KEYWORD`, `is_tenant=true`)
- `documentId` (`KEYWORD`)

At startup, `initialize_qdrant()` inspects the existing collection schema,
creates any missing required payload index (`groupId` or `documentId`) without
recreating the collection or deleting existing vectors, and then validates the
collection dimensions, distance, datatype, and both indexes. Qdrant's tenant
index improves tenant locality, while the mandatory `groupId` query filter
enforces application-level isolation.

## Ingestion and retrieval

Ingestion preserves the current parser and splitter: PDF/DOCX/TXT content is
extracted, stripped, split into 1,000-character chunks with 150-character
overlap, and embedded with the configured MiniLM model. Each Qdrant point
stores `groupId`, `documentId`, `chunkIndex`, `content`, `source`/filename,
and available MIME type and page metadata. UUIDv5 point IDs are derived from
the group, document, chunk index, and content hash. Chunks are uploaded in
batches. Reprocessing upserts new stable points and removes obsolete points
for only that group and document after the upload succeeds.

For every AI question, the backend first checks membership in MongoDB. The
AI service embeds the question with the same model and queries Qdrant with a
mandatory exact `groupId` filter, the configured candidate limit, and the
existing similarity threshold. Retrieved payload content and metadata feed
the existing prompt budget, citation, Groq, and SSE response pipeline.

## Configuration

Copy `ai-service/.env.example` to `ai-service/.env` and set:

- `QDRANT_URL`, `QDRANT_API_KEY`, and `QDRANT_COLLECTION=collix_vectors`
- `AI_SERVICE_TOKEN` — the same secret value configured in `Server/.env`
- `GROQ_API_KEY`

For GitHub issues nothing is set here: the backend sends the address of the
gateway and a short pass with each question (`app/apps.py`).

The server calls the Python service at `AI_SERVICE_URL=http://localhost:8000`.
Keep the Qdrant URL and API key out of the frontend and source control.

## Local development

From the repository root:

```bash
cp -n ai-service/.env.example ai-service/.env
```

Configure the values above. Generate a backend-to-AI token, for example with
`openssl rand -hex 32`, and put the same value in `Server/.env` and
`ai-service/.env` as `AI_SERVICE_TOKEN`.

Install and start the service:

```bash
cd ai-service
python3.12 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
# Linux x86_64, Python 3.12: the exact tested versions. Elsewhere use -r requirements.txt
.venv/bin/pip install --require-hashes --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.lock
.venv/bin/uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

After changing `requirements.txt`, rebuild the lock with the command at the top of
`requirements.lock` (it needs `uv`) and commit both.

Liveness: `http://localhost:8000/health`

Readiness (including Qdrant): `http://localhost:8000/ready`

## Fresh vector data

The configured Qdrant collection is used as the only vector store. New
document uploads populate it from scratch; there is no vector import step.
If documents need to be indexed, upload them through the application after
the AI service is ready.

Run the unit suite with:

```bash
.venv/bin/python -m unittest discover -s tests -v
```

To also run a Qdrant Cloud integration round-trip, first configure the Qdrant
environment values, then run:

```bash
QDRANT_INTEGRATION=1 .venv/bin/python -m unittest discover -s tests -v
```

The integration test writes a temporary tenant/document and removes its
points afterward.

## Routes

- `GET /health` — process liveness
- `GET /ready` — Qdrant connectivity and collection readiness
- `POST /ingest` — authenticated backend ingestion
- `POST /ask` — authenticated backend RAG query; JSON or SSE
- `POST /delete-document` — authenticated scoped vector deletion
- `POST /index-messages` — authenticated chat message indexing: `orgId`, `groupId`, up to 64 `messages`, each with `messageId`, `senderName`, `senderRole`, `sentAt`, `text` and up to two `before`/`after` lines (`senderName`, `text`). Answers 503 `BUSY` while another batch or a document is being processed. Points carry `sourceType: "message"` and are left out of document search
- `POST /workspace-prompt` — authenticated backend persona generation
