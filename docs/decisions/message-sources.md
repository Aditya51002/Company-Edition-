# Chat messages as sources

**Problem.** Answers built on chat listed no sources, so nobody could check who had said what.

**Choice.**
- The AI service returns only message ids. The backend loads sender, role, date and text from MongoDB, limited to the company and group of the question, and drops ids that match nothing.
- A search hit is a short stretch of chat, so each message in it is listed under its own sender.
- Several messages can share one number, so the list shows how each one begins, after its sender.
- Recent messages are numbered too, and listed when the answer cites them. The numbers are the ones the model was given.
- The app, not the model, says "Based on chat messages, not a confirmed decision": when a chat source is listed, or when recent chat was sent and the answer cites none of the listed sources.
- Confidence uses the best matches of documents and chat. HIGH from 0.60, MEDIUM from 0.45.
- A source opens in a window with the five messages before and after it, so an old one needs one request and the chat keeps its place. The server checks company and group membership on each opening. Everything else that points at a message calls the same `openMessage(groupId, messageId)`.

**GitHub.** What was read there has its own block and its own source shape, see [app-sources.md](app-sources.md).

**Trade-offs.** The label can appear on an answer that did not use the chat. One label too many is better than one missing. An answer that cites a file and also used recent chat without citing it has no label: the app sees citations, not what the model read. What a source shows is copied when the answer is written.

**Revisit when** messages can be edited or deleted: load source text when it is shown instead.
