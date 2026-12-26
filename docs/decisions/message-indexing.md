# Making chat messages searchable

**Problem.** The AI sees only recent messages. Older ones must be findable, and short
messages such as "yes, Friday" mean little on their own.

**Choices.**
- **Waiting list in MongoDB.** A new text message is saved with `indexPending`. A worker in the
  backend sends waiting messages in batches of 16 and marks them `indexedAt`. Nothing is lost
  when the AI service is down or the server restarts. A queue in memory would lose work.
- **One point per message**, with up to two messages before and after it. The ID is built from
  company, group and message, so sending it again replaces it. A new message also re-sends the
  two before it, so their context includes it. The message itself is embedded first, because
  the model reads only the first 256 tokens.
- **Same Qdrant collection as documents**, told apart by `sourceType`. Every read and write
  filters by company and group. Document search excludes messages, so answers do not change yet.
- **Own thread and model copy** in the AI service. That alone was not enough: measured on 16
  cores, nonstop indexing took 32 document chunks from 0.8 to 1.3 s and a question's search
  from 10 to 65 ms. So message batches are refused while a document is being processed. The
  cost to a question is small next to the model's answer time.
- Only text messages typed by people. AI answers would be quoted back to the AI.

**Payload fields.** `orgId`, `groupId`, `sourceType` (`"message"`), `messageId`, `senderName`,
`senderRole` (group role when sent), `sentAt`, `content`.

**Trade-offs.** The extra model copy takes more memory. Indexing still shares the processor.
Each message is embedded about three times. Every server instance sweeps on its own.
Message text is now stored in Qdrant as well as in MongoDB.
Steady uploads delay indexing. Waiting messages are taken oldest first, so during a backfill
new messages become searchable only after the older ones.

**Revisit when** there are several server instances, or messages can be edited or deleted
(their points must then change too).
