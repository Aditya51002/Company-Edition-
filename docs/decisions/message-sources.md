# Chat messages as sources

**Problem.** Answers built on chat listed no sources, so nobody could check who had said what.

**Choice.**
- The AI service returns only message ids. The backend loads sender, role, date and text from MongoDB, limited to the company and group of the question, and drops ids that match nothing.
- A search hit is a short stretch of chat, so each message in it is listed under its own sender.
- Recent messages are numbered too, and listed when the answer cites them. The numbers are the ones the model was given.
- The app, not the model, says "Based on chat messages, not a confirmed decision": when a chat source is listed, or when there are no document sources and there was recent chat.
- Confidence uses the best matches of documents and chat. HIGH from 0.60, MEDIUM from 0.45.

**Trade-offs.** The label can appear on an answer that did not use the chat. What a source shows is copied when the answer is written.

**Revisit when** messages can be edited or deleted: load source text when it is shown instead.
