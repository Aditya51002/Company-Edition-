# The AI uses confirmed decisions

**Problem.** The AI knew only chat and files, so it could answer with an old plan, or report a suggestion as decided.

**Choice.**
- The backend reads the group's decisions from MongoDB after the membership check. They are not in the search index, so a replaced one can never be found there as if it were valid.
- They get their own block in the prompt, apart from chat: the statement, who confirmed it, who wrote the message, both dates, and what it replaced.
- The block gets about 1,500 tokens, because Groq's free plan allows 8,000 a minute. All decisions are compared with the question by the local embedding model and the best ones go in. Comparing 200 took 0.3 seconds.
- The AI is told how many were left out, so it does not claim there are no others.
- Replaced and withdrawn ones go along only when the question is about a change ("what changed", "why", "still", "before"). They are marked as no longer valid, and current ones get at most 1,000 tokens then, so both fit.
- A statement, a reason and a name are data. They stay on one line with their quotes escaped, and nobody can write the markers of the block, not even in a group name.
- A decision outranks chat, also newer chat, until someone replaces or withdraws it. The AI says "confirmed by X, from a message by Y".

**What the app shows itself.**
- A cited decision is a source of its own type. The backend loads it again by id, company and group, with its status at that moment.
- "Based on a confirmed decision" appears only when the answer cites one that is valid when the answer is saved.
- The chat label appears next to it when the answer cites chat too.

**Trade-offs.**
- The words that ask for history are English. In another language the current decision still says what it replaced.
- With more than 300 current or 100 past decisions, the oldest are counted but not compared.
- If an answer cites a decision and uses chat without citing it, the chat label is missing: the app sees citations, not what the model read.
- The labels say what was true when the answer was written. They do not change when the decision is replaced later.

**Revisit when** groups ask in other languages, or a group has more than 300 current decisions.
