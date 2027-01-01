import asyncio
import json
import secrets
from contextlib import asynccontextmanager
from typing import Any, Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, SecretStr, field_validator

from app.apps import AppAccess, AppDetails
from app.catch_up import CatchUpFailed, catch_up
from app.config import settings
from app.errors import public_message, redact
from app.graph import answer_with_progress, name_keys, rag_graph, stream_rag_ask
from app.message_index import index_messages
from app.rag_store import FileRejected, IngestBusy, get_embeddings, ingest_document
from app.qdrant_store import (
    QdrantConfigurationError,
    QdrantUnavailableError,
    check_qdrant_ready,
    close_qdrant_client,
    delete_company_vectors,
    delete_document_vectors,
    initialize_qdrant,
    VECTOR_DIMENSION,
)
from app.workspace_prompt import generate_workspace_prompt


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if not settings.ai_service_token:
        raise RuntimeError("AI_SERVICE_TOKEN must be configured")
    initialize_qdrant()
    probe_vector = get_embeddings().embed_query("Collix embedding dimension check")
    if len(probe_vector) != VECTOR_DIMENSION:
        raise RuntimeError(
            f"Embedding model returned {len(probe_vector)} dimensions; expected {VECTOR_DIMENSION}"
        )
    try:
        yield
    finally:
        close_qdrant_client()


app = FastAPI(title="Collix AI RAG Service", version="1.0.0", lifespan=lifespan)


def require_backend_token(x_ai_service_token: str | None = Header(default=None)):
    expected = settings.ai_service_token
    if not expected:
        raise HTTPException(status_code=503, detail="AI service authentication is not configured")
    if not x_ai_service_token or not secrets.compare_digest(x_ai_service_token, expected):
        raise HTTPException(status_code=401, detail="Unauthorized AI service request")


class IngestRequest(BaseModel):
    documentId: str
    orgId: str = Field(min_length=1)
    groupId: str
    filename: str
    mimeType: str = ""
    storageUrl: str | None = None
    contentBase64: str | None = None
    aiRun: int = 0


class AskOptions(BaseModel):
    """Bounded generation/retrieval settings; anything out of range is rejected with 422."""

    model: str | None = None
    temperature: float | None = Field(default=None, ge=0, le=1)
    maxTokens: int | None = Field(default=None, ge=1, le=4096)
    similarityThreshold: float | None = Field(default=None, ge=0, le=1)
    messageSimilarityThreshold: float | None = Field(default=None, ge=0, le=1)
    candidateLimit: int | None = Field(default=None, ge=1, le=50)
    contextChunkLimit: int | None = Field(default=None, ge=1, le=12)

    @field_validator("model")
    @classmethod
    def model_must_be_allowed(cls, value: str | None) -> str | None:
        if value is not None and value not in settings.allowed_model_list:
            raise ValueError("model is not in ALLOWED_MODELS")
        return value


class DecisionItem(BaseModel):
    id: str = Field(min_length=1)
    status: Literal["active", "replaced", "withdrawn"]
    statement: str = Field(min_length=1, max_length=500)
    confirmedBy: str = ""
    confirmedAt: str
    writtenBy: str = ""
    writtenAt: str
    original: str = Field(default="", max_length=400)  # the start of the chat message it was made from
    replaces: str = Field(default="", max_length=500)
    replacedBy: str = Field(default="", max_length=500)
    withdrawnBy: str = ""
    withdrawReason: str = Field(default="", max_length=500)
    changedAt: str = ""


class DecisionTotals(BaseModel):
    """How many the group has, which can be more than were sent."""

    current: int = Field(default=0, ge=0)
    past: int = Field(default=0, ge=0)


class AskRequest(BaseModel):
    orgId: str = Field(min_length=1)
    groupId: str
    question: str
    groupName: str = ""
    workspacePrompt: str = ""
    recentMessages: list[dict[str, Any]] = Field(default_factory=list)
    memberNames: list[str] = Field(default_factory=list)
    decisions: list[DecisionItem] = Field(default_factory=list, max_length=500)
    decisionTotals: DecisionTotals = Field(default_factory=DecisionTotals)
    timeZone: str = Field(default="UTC", max_length=64)
    stream: bool = False
    progress: bool = False  # events for what is happening, then the whole answer at once
    apps: AppDetails | None = None
    githubNotConnected: bool = False  # the group has a repo, but the backend knows it cannot be read
    options: AskOptions = Field(default_factory=AskOptions)


class WorkspacePromptRequest(BaseModel):
    aiConfiguration: dict[str, Any] = Field(default_factory=dict)


class DeleteDocumentRequest(BaseModel):
    documentId: str
    orgId: str = Field(min_length=1)
    groupId: str


class DeleteCompanyRequest(BaseModel):
    orgId: str = Field(min_length=1)
    aiRun: int = Field(ge=1)


class ContextLine(BaseModel):
    messageId: str = ""
    senderName: str = ""
    text: str = Field(max_length=10000)


class MessageItem(BaseModel):
    messageId: str = Field(min_length=1)
    senderName: str = ""
    senderRole: str = ""
    sentAt: str
    text: str = Field(min_length=1, max_length=10000)
    before: list[ContextLine] = Field(default_factory=list, max_length=2)
    after: list[ContextLine] = Field(default_factory=list, max_length=2)


class IndexMessagesRequest(BaseModel):
    orgId: str = Field(min_length=1)
    groupId: str = Field(min_length=1)
    messages: list[MessageItem] = Field(min_length=1, max_length=64)
    aiRun: int = 0


class CatchUpMessage(BaseModel):
    messageId: str = Field(min_length=1)
    senderName: str = ""
    senderRole: str = ""
    sentAt: str
    message: str = Field(min_length=1, max_length=11000)
    recorded: bool = False  # already a decision in the app's records


class CatchUpRequest(BaseModel):
    messages: list[CatchUpMessage] = Field(min_length=1, max_length=1000)  # oldest first
    memberNames: list[str] = Field(default_factory=list)
    timeZone: str = Field(default="UTC", max_length=64)
    options: AskOptions = Field(default_factory=AskOptions)


@app.get("/health")
def health():
    return {"status": "ok", "model": settings.groq_model}


@app.get("/ready")
def ready():
    if not check_qdrant_ready():
        raise HTTPException(status_code=503, detail="Qdrant is not ready")
    return {"status": "ready", "vectorStore": "qdrant"}


@app.post("/ingest")
async def ingest(req: IngestRequest, _auth: None = Depends(require_backend_token)):
    try:
        return await ingest_document(
            document_id=req.documentId,
            org_id=req.orgId,
            group_id=req.groupId,
            filename=req.filename,
            mime_type=req.mimeType,
            storage_url=req.storageUrl,
            content_base64=req.contentBase64,
            ai_run=req.aiRun,
        )
    except FileRejected as exc:
        raise HTTPException(status_code=422, detail={"code": "FILE_REJECTED", "message": str(exc)}) from exc
    except IngestBusy as exc:
        raise HTTPException(status_code=503, detail={"code": "BUSY"}) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=redact(str(exc))) from exc
    except QdrantConfigurationError as exc:
        raise HTTPException(status_code=500, detail=public_message()) from exc
    except QdrantUnavailableError as exc:
        raise HTTPException(status_code=503, detail=public_message()) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=public_message()) from exc


@app.post("/index-messages")
async def index_chat_messages(req: IndexMessagesRequest, _auth: None = Depends(require_backend_token)):
    try:
        indexed = await index_messages(req.orgId, req.groupId, [message.model_dump() for message in req.messages], req.aiRun)
        return {"indexed": indexed}
    except IngestBusy as exc:
        raise HTTPException(status_code=503, detail={"code": "BUSY"}) from exc
    except QdrantConfigurationError as exc:
        raise HTTPException(status_code=500, detail=public_message()) from exc
    except QdrantUnavailableError as exc:
        raise HTTPException(status_code=503, detail=public_message()) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=public_message()) from exc


@app.post("/ask")
async def ask(req: AskRequest, _auth: None = Depends(require_backend_token), x_gateway_pass: str | None = Header(default=None)):
    if not req.question.strip():
        raise HTTPException(status_code=400, detail="question is required")

    opts = req.options
    initial_state = {
        "org_id": req.orgId,
        "group_id": req.groupId,
        "question": req.question.strip(),
        "group_name": req.groupName,
        "workspace_prompt": req.workspacePrompt,
        "recent_messages": req.recentMessages,
        "member_names": name_keys(req.memberNames),
        "decisions": [decision.model_dump() for decision in req.decisions],
        "decision_totals": req.decisionTotals.model_dump(),
        "time_zone": req.timeZone,
        "model": opts.model or settings.groq_model,
        "temperature": settings.ai_temperature if opts.temperature is None else opts.temperature,
        "max_tokens": opts.maxTokens or settings.ai_max_tokens,
        "similarity_threshold": settings.ai_similarity_threshold if opts.similarityThreshold is None else opts.similarityThreshold,
        "message_threshold": settings.ai_message_similarity_threshold if opts.messageSimilarityThreshold is None else opts.messageSimilarityThreshold,
        "candidate_limit": opts.candidateLimit or settings.ai_candidate_limit,
        "context_chunk_limit": opts.contextChunkLimit or settings.ai_context_chunk_limit,
    }

    if req.githubNotConnected:
        initial_state["github_off"] = True
    elif req.apps and x_gateway_pass:
        initial_state["apps"] = AppAccess(**req.apps.model_dump(), gatewayPass=SecretStr(x_gateway_pass))

    def reply(result: dict[str, Any]) -> dict[str, Any]:
        return {
            "answer": result.get("answer", ""),
            "confidence": result.get("confidence", {"level": "LOW", "score": 0}),
            "sources": result.get("citations", []),
            "model": initial_state["model"],
            "provider": "groq",
            "promptVersion": settings.prompt_version,
            "contextTrimmed": bool(result.get("was_trimmed")),
            "retryAttempts": result.get("retry_attempts", 0),
            "usage": result.get("usage", {}),
        }

    async def progress():
        async for item in answer_with_progress(initial_state):
            yield {"event": "complete", "data": reply(item["data"])} if item["event"] == "complete" else item

    if req.stream or req.progress:
        async def event_stream():
            try:
                async for item in stream_rag_ask(initial_state) if req.stream else progress():
                    yield f"event: {item['event']}\ndata: {json.dumps(item['data'])}\n\n"
            except Exception:
                yield f"event: error\ndata: {json.dumps({'message': public_message()})}\n\n"

        return StreamingResponse(event_stream(), media_type="text/event-stream")

    try:
        result = await rag_graph.ainvoke(initial_state)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=redact(str(exc))) from exc
    except QdrantConfigurationError as exc:
        raise HTTPException(status_code=500, detail=public_message()) from exc
    except QdrantUnavailableError as exc:
        raise HTTPException(status_code=503, detail=public_message()) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=public_message()) from exc
    return reply(result)


@app.post("/catch-up")
async def read_catch_up(req: CatchUpRequest, _auth: None = Depends(require_backend_token)):
    try:
        return await catch_up([message.model_dump() for message in req.messages], req.timeZone, req.options.model or settings.groq_model, name_keys(req.memberNames))
    except CatchUpFailed as exc:
        raise HTTPException(status_code=503, detail={"code": "BUSY" if exc.busy else "FAILED"}) from exc


@app.post("/workspace-prompt")
async def workspace_prompt(req: WorkspacePromptRequest, _auth: None = Depends(require_backend_token)):
    return await generate_workspace_prompt(req.aiConfiguration)


@app.post("/delete-document")
async def delete_document(req: DeleteDocumentRequest, _auth: None = Depends(require_backend_token)):
    try:
        deleted_count = await asyncio.to_thread(
            delete_document_vectors,
            org_id=req.orgId,
            group_id=req.groupId,
            document_id=req.documentId,
        )
        return {"documentId": req.documentId, "deletedCount": deleted_count}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=redact(str(exc))) from exc
    except QdrantConfigurationError as exc:
        raise HTTPException(status_code=500, detail=public_message()) from exc
    except QdrantUnavailableError as exc:
        raise HTTPException(status_code=503, detail=public_message()) from exc


@app.post("/delete-company")
async def delete_company(req: DeleteCompanyRequest, _auth: None = Depends(require_backend_token)):
    try:
        await asyncio.to_thread(delete_company_vectors, org_id=req.orgId, ai_run=req.aiRun)
        return {"deleted": True}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=redact(str(exc))) from exc
    except QdrantConfigurationError as exc:
        raise HTTPException(status_code=500, detail=public_message()) from exc
    except QdrantUnavailableError as exc:
        raise HTTPException(status_code=503, detail=public_message()) from exc
