# Decision records (step 3.1)

**What it is.** A group's owner or admin marks a message as a decision. The record keeps the wording, a link to the message, who wrote the message and who confirmed it.

**Choices**
- `decidedBy` and `decidedAt` come from the saved message. `confirmedBy` is the logged-in person. The client sends only a message id and a statement, everything else in the request is ignored. So a message that pretends to quote someone else is still recorded under the person who typed it.
- Only the group's own role counts (`MANAGE_GROUP`). A company owner who is not in the group cannot read or change its decisions.
- Records are never deleted or reworded. The fields that say what was decided are marked immutable in the model. New wording means a replacement, which may link to the same message.
- A replaced or withdrawn decision stays that way. Its message can be confirmed again, as a new record.

**What the database enforces**
- A unique index on `message` for active records: one active decision per message. The person who confirms second gets the first one's record (200 instead of 201), with the first one's wording.
- A unique index on `replaces`: a decision has at most one replacement.
- Replacing runs in a transaction and only touches a record that is still active. When two people replace at once, MongoDB makes one of them start again, and they get "This decision was already replaced".
- The server builds these indexes when it starts, and does not start without them.

**What the screens get.** `meta.canBeDecision` on a message uses the same rule the server checks when confirming. `meta.decisionId` names the active decision a message is; one query finds them for a whole page. `replaces` and `replacedBy` carry the wording of the other decision, which may be on another page of the list. The past list is sorted by the last change.

**Live updates.** One event, `decision:changed`, with every record that changed, sent only to the group's room. It is sent after the change is stored. The audit log gets ids only, never the wording or the reason.

**Trade-offs.** Transactions need MongoDB as a replica set, which MongoDB Cloud always is. On a single plain server replacing fails and changes nothing; there is no fallback, because that could leave two halves.

**No AI.** Decisions make no AI call and work while AI is off.

## The screens

- The text is always "Confirmed by Asha, from a message by Ravi". The person who wrote the message is not shown as the one who decided.
- The browser keeps one list of records, sorted by the last change. News from the live connection and answers from the server go into the same list, and the newest copy of a record wins. So late news cannot undo a change.
- The badge comes from the message itself, corrected by the records in that list. No extra request per message is needed.
- After every join of the live room (also after a lost connection) the list is loaded again.
- Buttons are hidden for people who may not use them, but the server checks every request.
- An active decision has no "edit" button. A wording changes by replacing it, or by withdrawing it and marking the message again, so the history stays true.
