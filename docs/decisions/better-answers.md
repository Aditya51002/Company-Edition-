# Better answers from the chat

**Problem.** The AI saw names but no roles or dates, searched documents only, and searched with the latest question alone, so "and who decided that?" found nothing.

**Choice.**
- Recent messages carry role and time, shown in the asker's time zone (`tzdata` supplies names such as `Asia/Calcutta`).
- A follow-up is rewritten into a full question before searching, only when it points back to something. The rewrite is used for searching only; company and group always come from the backend's request.
- The rewrite has 5 seconds, inside the backend's time limit for the question. If it fails or is slow, the question is searched as asked.
- Chat messages and documents are searched separately, with their own similarity limits. Text already in the recent messages is left out.
- Chat text is data: it sits inside markers it cannot close, and further lines are indented.

- A message found through both of its index entries counts once, with the better score.
- Results that overlap are merged, in the order of the chat, so the four places go to different parts of it. A merged result has at most 2,000 characters (about 500 tokens). What does not fit gets a place only if one is still free.

**Trade-offs.** A follow-up costs a second model call. Dates use the asker's zone, though the whole group reads the answer. Sources are still listed for documents only.

**Revisit when** message sources get links, or follow-ups are often missed.

## Similarity limit

Measured with `ai-service/scripts/search_test.py`: made-up data, real embedding model and search, top 4 results. "Noise" is how many questions without an answer still got text.

| Limit | Chat found (of 16) | Chat noise (of 4) | Documents found (of 8) | Documents noise (of 4) |
|---|---|---|---|---|
| 0.20 | 15 | 4 | 8 | 2 |
| 0.25 | 14 | 2 | 8 | 0 |
| 0.30 | 13 | 1 | 8 | 0 |
| **0.35** | **13** | **0** | **8** | **0** |
| 0.40 | 10 | 0 | 8 | 0 |
| 0.50 (before) | 6 | 0 | 4 | 0 |

0.35 is used for both. Missed there: "Why did our cloud costs go up so much?", "Has a second designer been hired?", "Who receives the first test release?": all use words far from the message. The set is small, so treat one question either way as noise.

## Two entries per message, and merging

The same test without rewriting follow-ups (`--no-rewrite`), before and after. Documents did not change.

| Limit | Chat found before (of 16) | after | Chat noise before (of 4) | after |
|---|---|---|---|---|
| 0.20 | 12 | 13 | 4 | 4 |
| 0.25 | 11 | 12 | 2 | 2 |
| 0.30 | 10 | 12 | 1 | 1 |
| **0.35** | **10** | **11** | **0** | **0** |
| 0.40 | 7 | 11 | 0 | 0 |
| 0.50 | 4 | 6 | 0 | 0 |
