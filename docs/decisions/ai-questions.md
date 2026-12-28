# Questions put to the AI

**Problem.** A question asked with @AI was never stored, so the group saw an answer without its question.

**Options.** Keep the question only inside the answer's metadata, or store it as an ordinary message.

**Choice.** An ordinary message from the person who asked, marked `askedAi` by the server, with the answer linked to it by `replyTo`.

- Stored only after the membership, limit and policy checks. A refused question is seen only by the person who asked.
- `clientMessageId` makes a repeat count once: an answered question returns the stored answer, an unanswered one is tried again, and one still running is turned away.
- Left out of the search index, so a search finds answers in the chat and not the same question again.

**Trade-off.** The "still running" list is in memory, which is right for one server only.

**Revisit when** the backend runs on more than one server.
