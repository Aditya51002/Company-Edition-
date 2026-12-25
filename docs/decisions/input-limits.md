# Input limits

**Problem.** Message mentions, attachments, reply targets, email addresses and AI settings need size and shape limits, and some groups and users were saved before these limits existed.

**Options.**
- Put the limits in the database models, or in the validators that run when something is saved.
- Refuse a message that mentions a non-member, or drop that mention and send the message.

**Choice.**
- Message and AI setting limits live in the validators, applied only on save.
- A mention of anyone who is not an active member of the group is dropped without an error.
- Unknown capability and metadata keys in AI settings are dropped, because capability names are written into the AI prompt.

**Trade-off.** Old records stay readable, but an old group with over-limit AI settings must shorten them before it can save again. A sender is not told that a mention was dropped, so they learn nothing about other people.

**Revisit when** attachments are uploaded through the app (check the storage host, not only https), or a new AI setting or capability is added to the client.
