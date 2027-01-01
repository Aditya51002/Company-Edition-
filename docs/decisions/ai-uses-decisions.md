# The AI uses confirmed decisions

**Problem.** The AI knew only chat and files, so it could answer with an old plan, or report a suggestion as decided.

**Choice.**
- The backend reads the group's decisions from MongoDB after the membership check. They are not in the search index, so a replaced one can never be found there as if it were valid.
- They get their own block in the prompt, apart from chat: the statement, who confirmed it, who wrote the message, both dates, and what it replaced.
- The start of the original message (300 characters) goes along, so the AI can answer "why". It is marked as chat by its writer, not confirmed and not part of the decision, and typed names are hidden in it. It is left out when the message is deleted or says the same as the statement. It counts toward the budget below, so fewer decisions may fit.
- The block gets about 1,500 tokens, because Groq's free plan allows 8,000 a minute. All decisions are compared with the question by the local embedding model and the best ones go in.
- The AI is told how many were left out, so it does not claim there are no others.
- Replaced and withdrawn ones go along only when the question is about a change ("what changed", "why", "still", "before"). They are marked as no longer valid, and current ones get at most 1,000 tokens then, so both fit.
- A statement, a reason and a name are data. They stay on one line with their quotes escaped, and nobody can write the markers of the block, not even in a group name.
- A decision outranks chat, also newer chat, until someone replaces or withdraws it. The AI says "confirmed by X, from a message by Y".

**What the app shows itself.**
- A cited decision is a source of its own type. The backend loads it again by id, company and group, with its status at that moment.
- Under the answer the app shows what each cited decision really says: its number, its statement and "Confirmed by X, from a message by Y". At most three current and three ended ones, then "and N more". Ended ones are marked "Replaced" or "Withdrawn".
- There is no "Based on a confirmed decision" label. The app knows which decision was cited, not whether it fits. A false sentence that cites an unrelated decision would have got that label. Showing the statement lets the reader see the difference.
- A cited decision does not remove the chat note when recent chat was sent, because the answer may use chat without citing it.
- The confidence number is hidden next to a decision. It measures only the search.

**Speed.** The vector of each statement stays in memory (at most 5,000, about 10 MB, longest unused dropped first), so a statement is embedded once. New ones go in batches of 16, so another question waits for one batch, not for all.

| Decisions | Before | First time after | Again after | Another question waited, before | after |
|---|---|---|---|---|---|
| 10 | 37 ms | 51 ms | 1 ms | 46 ms | 84 ms |
| 100 | 199 ms | 282 ms | 3 ms | 232 ms | 39 ms |
| 400 | 754 ms | 956 ms | 7 ms | 830 ms | 71 ms |

**Trade-offs.**
- The words that ask for history are English. In another language the current decision still says what it replaced.
- With more than 300 current or 100 past decisions, the oldest are counted but not compared.
- The chat note can appear on an answer that used no chat. One note too many is better than one missing.
- A shown decision has the status it had when the answer was written. It does not change when the decision is replaced later.

**Revisit when** groups ask in other languages, or a group has more than 300 current decisions.
