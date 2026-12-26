# One send, one message

**Problem.** When the reply to a send was lost, pressing send again posted the message twice.

**Options.** (1) Guess duplicates by text and time: it drops real repeats such as "ok", "ok".
(2) The sender's app gives each message an ID and the database keeps it unique.

**Choice.** (2). `clientMessageId` (8 to 64 characters), unique per company, group and sender.
Messages without it are left out of the index, so old messages and old apps work as before.
A repeat returns the first saved message (HTTP 200 instead of 201) and tells nobody else.

**Trade-off.** A repeat with different text returns the first text. The ID lives only as long
as the message box, so closing the page and typing the same text again posts a new message.
The server builds the index before it starts listening.

**Revisit when** messages are queued offline, or a second client sends messages.
