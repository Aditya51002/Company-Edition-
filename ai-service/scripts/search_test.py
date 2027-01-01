"""Fixed search test: does the search find the right text, at which similarity limit?

A made-up group chat and handbook, the real embedding model and search code, and an index in memory.
Follow-ups are rewritten by the real model, so GROQ_API_KEY is needed unless --no-rewrite is given.

    python -m scripts.search_test [--no-rewrite]
"""
import asyncio
import sys
from unittest.mock import patch

from qdrant_client import QdrantClient, models

from app import graph, message_index, qdrant_store
from app.config import settings
from app.rag_store import embed_query, embed_texts

LIMITS = [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5]
TOP = 4  # how many of each kind the model is given

CHAT = [
    ("Asha", "Morning all, quick round of updates please."),
    ("Ravi", "The login page redesign is done and waiting for review."),
    ("Meera", "I will review it after lunch."),
    ("Asha", "We decided to move the product launch to 14 March."),
    ("Ravi", "Noted, I will tell the printers."),
    ("Kabir", "The staging server ran out of disk space last night."),
    ("Kabir", "I cleared the old logs and it is running again."),
    ("Meera", "Can someone book the big meeting room for Thursday?"),
    ("Asha", "Booked. Room 4, 11 to 1."),
    ("Dev", "The payment provider raised their fee from 2 percent to 2.4 percent."),
    ("Asha", "That is too much. Dev, please compare two other providers."),
    ("Dev", "Will do by next week."),
    ("Meera", "Lunch order closes at 11:30 today."),
    ("Ravi", "Maybe we should rewrite the mobile app in Flutter?"),
    ("Kabir", "Just a thought, but I would rather keep React Native."),
    ("Asha", "No decision yet on the mobile app, we will discuss it in April."),
    ("Meera", "The client from Nimbus wants the demo in Hindi as well as English."),
    ("Ravi", "I can prepare the Hindi slides."),
    ("Dev", "Invoices for February have all been sent."),
    ("Kabir", "New joiners get their laptops from me, on the second floor."),
    ("Asha", "Priya starts on Monday as our second designer."),
    ("Meera", "Welcome kit for her is ready."),
    ("Ravi", "The crash on Android 14 was caused by the old camera library."),
    ("Ravi", "Upgrading it fixed the crash."),
    ("Dev", "Our hosting bill doubled because the backups were never deleted."),
    ("Kabir", "I set backups to expire after 30 days."),
    ("Asha", "Ship the beta to ten customers first, not everyone."),
    ("Meera", "Which ten? I suggest the ones who answered our survey."),
    ("Asha", "Agreed, use the survey list."),
    ("Dev", "The accountant needs travel receipts by the 5th of each month."),
    ("Kabir", "Office wifi password changes this Friday."),
    ("Meera", "The logo will stay blue, the green version was rejected."),
    ("Ravi", "Code freeze for the launch starts on 7 March."),
    ("Asha", "Thanks everyone."),
]

# (question, text that answers it or None, earlier messages for a follow-up)
CHAT_QUESTIONS = [
    ("When is the product launch?", "move the product launch to 14 March", []),
    ("Who is going to tell the printers?", "I will tell the printers", []),
    ("What happened to the staging server?", "ran out of disk space", []),
    ("Which room is booked on Thursday?", "Room 4, 11 to 1", []),
    ("What fee does the payment provider charge now?", "from 2 percent to 2.4 percent", []),
    ("What caused the Android 14 crash?", "old camera library", []),
    ("Why did our cloud costs go up so much?", "hosting bill doubled", []),
    ("Has a second designer been hired?", "Priya starts on Monday", []),
    ("What languages does the customer want for the presentation?", "demo in Hindi as well as English", []),
    ("How long are old copies of our data kept?", "expire after 30 days", []),
    ("Which colour did we pick for our brand mark?", "logo will stay blue", []),
    ("Who receives the first test release?", "ten customers first", []),
    ("and who is comparing other ones?", "compare two other providers", [("Dev", "The payment provider raised their fee to 2.4 percent.")]),
    ("when does it start?", "Code freeze for the launch starts on 7 March", [("Ravi", "Remember there is a code freeze before launch.")]),
    ("what did we decide about that?", "No decision yet on the mobile app", [("Meera", "People keep asking about the mobile app rewrite.")]),
    ("and where do they collect it?", "laptops from me, on the second floor", [("Asha", "Priya will need a laptop.")]),
    ("What is the company's parental leave policy?", None, []),
    ("Who won the cricket match yesterday?", None, []),
    ("What is our revenue target for next year?", None, []),
    ("Which database does the Nimbus client use?", None, []),
]

HANDBOOK = [
    "Leave. Every employee gets 24 days of paid leave a year. Unused days up to 8 carry over to the next year.",
    "Expenses. Claims under 2000 rupees need no prior approval. Submit the receipt within 30 days.",
    "Remote work. Staff may work from home two days a week after agreeing the days with their manager.",
    "Security. Laptops must use disk encryption. Report a lost device to the IT desk within one hour.",
    "Notice period. After probation the notice period is 60 days for both sides.",
    "Working hours. The core hours are 11 am to 4 pm. The rest of the day is flexible.",
    "Learning. Each person has a yearly budget of 30000 rupees for courses and books.",
    "Meals. Lunch is provided on Tuesdays and Thursdays.",
]

DOCUMENT_QUESTIONS = [
    ("How many days of holiday do I get?", "24 days of paid leave", []),
    ("Can I work from home?", "work from home two days a week", []),
    ("What should I do if my laptop is stolen?", "Report a lost device", []),
    ("How much notice must I give before quitting?", "notice period is 60 days", []),
    ("Is there money for training?", "30000 rupees for courses", []),
    ("By when do I have to hand in a receipt?", "within 30 days", []),
    ("On which days is lunch free?", "Tuesdays and Thursdays", []),
    ("What time should I be at work?", "core hours are 11 am to 4 pm", []),
    ("Does the company pay for a gym?", None, []),
    ("What is the dress code?", None, []),
    ("How do I apply for a company car?", None, []),
    ("Who won the cricket match yesterday?", None, []),
]

SCOPE = {"org_id": "search-test-org", "group_id": "search-test-group"}


def fill_index() -> None:
    line = lambda i: {"senderName": CHAT[i][0], "text": CHAT[i][1]}
    # The same two neighbours on each side that the backend sends.
    message_index._index(*SCOPE.values(), [
        {"messageId": str(i), "senderRole": "member", "sentAt": "2026-02-01T09:00:00Z", **line(i),
         "before": [line(j) for j in range(max(0, i - 2), i)], "after": [line(j) for j in range(i + 1, min(len(CHAT), i + 3))]}
        for i in range(len(CHAT))
    ], ai_run=0)
    chunks = [{"content": text, "chunkIndex": i, "filename": "handbook.txt"} for i, text in enumerate(HANDBOOK)]
    qdrant_store.upsert_document_chunks(**SCOPE, document_id="handbook", chunks=chunks, embeddings=embed_texts(HANDBOOK))


def search_chat(*, limit: int, **search) -> list[dict]:
    """As the app does it: overlapping results are merged before the places are given out."""
    found = qdrant_store.search_group_messages(**search, limit=settings.ai_candidate_limit)
    return [{"payload": {"content": place["text"]}} for place in graph.chat_places(found, [], limit)]


async def search_text(question: str, history: list, rewrite: bool) -> str:
    if not history or not rewrite:
        return question
    recent = [{"senderName": name, "message": text} for name, text in history]
    query = (await graph.rewrite_node({"question": question, "recent_messages": recent}))["search_query"]
    print(f"  rewritten: {question!r} -> {query!r}")
    return query


async def measure(title: str, questions: list, search, rewrite: bool) -> None:
    queries = [embed_query(await search_text(question, history, rewrite)) for question, _, history in questions]
    answerable = sum(1 for _, wanted, _ in questions if wanted)
    print(f"\n{title}: {answerable} questions with an answer, {len(questions) - answerable} without")
    print("limit  found  unanswerable that still got text  texts per question")
    for limit in LIMITS:
        found, noise, total, missed = 0, 0, 0, []
        for (question, wanted, _), vector in zip(questions, queries):
            hits = search(**SCOPE, query_vector=vector, limit=TOP, score_threshold=limit)
            total += len(hits)
            if wanted is None:
                noise += bool(hits)
            elif any(wanted in hit["payload"]["content"] for hit in hits):
                found += 1
            else:
                missed.append(question)
        print(f"{limit:<6} {found}/{answerable:<4} {noise}/{len(questions) - answerable:<31} {total / len(questions):.1f}")
        if limit in (settings.ai_message_similarity_threshold, settings.ai_similarity_threshold):
            for question in missed:
                print(f"       missed: {question}")


async def main() -> None:
    rewrite = "--no-rewrite" not in sys.argv
    memory = QdrantClient(":memory:")
    memory.create_collection("search_test", vectors_config=models.VectorParams(size=qdrant_store.VECTOR_DIMENSION, distance=models.Distance.COSINE))
    # Never the real index: the client is replaced before anything is written.
    with patch.object(qdrant_store, "get_qdrant_client", lambda: memory), \
            patch.multiple(settings, qdrant_url="memory", qdrant_api_key="memory", qdrant_collection="search_test"):
        fill_index()
        await measure("Chat messages", CHAT_QUESTIONS, search_chat, rewrite)
        await measure("Documents", DOCUMENT_QUESTIONS, qdrant_store.search_group_chunks, rewrite)


if __name__ == "__main__":
    asyncio.run(main())
