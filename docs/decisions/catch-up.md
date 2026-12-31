# What did I miss?

A member can ask what they missed in a group. The answer goes only to that person, in the HTTP response.

## Routes

- `GET /api/v1/groups/:groupId/read-state` gives `{ lastReadMessageId, unreadCount }`. Opening a group moves the last-read
  message, so a client asks for this before it loads the messages, and keeps the answer.
- `POST /api/v1/groups/:groupId/catch-up` takes `{ after: messageId }` or `{ period: "24h" | "7d" | "all" }`, and an optional `timeZone`.

A person's own messages, questions to the AI and its answers do not count as unread. The end of the range is the newest message when
the request starts. A member of a group may read its whole history, so a new member may ask for `all`.

## Records first, AI second

Decisions and mentions come from the database. They are complete without the AI, so they are shown even when the summary is missing.
`summary.status` is `ready`, `nothing_new` (the AI was not asked) or `missing`, with a `reason`: `AI_OFF`, `RATE_LIMIT_EXCEEDED`,
`AI_BUSY` or `AI_FAILED`. A missing summary is not an HTTP error, because the rest of the answer is still right.

## What the AI may say

The AI returns points, tasks and questions, each with the numbers of its messages. It never decides who wrote something:

- The server keeps only ids of messages that it loaded itself for this group and period. An item without one is dropped.
- Names, roles, times and quotes come from the stored messages.
- A task is `offered` only when the person who offers it is the writer of its message. Everything else is `asked`, and names a person only
  if the message does. "Ravi should call the bank" from Meera is Meera asking, not Ravi promising.
- The AI does not report decisions. When a message or the AI's text talks of a decision and there is no record, the server sets
  `unconfirmed` and shows a quote with the name of its real writer instead of the AI's sentence. In a trial the model turned a message that
  only claimed to be from the owner into "the owner confirmed". This looks at English words, so in other languages only the AI's own
  "(unconfirmed)" remains.
- The AI must say of each task whether it is done and of each question whether it is answered, and code leaves those out. When it was only
  asked to leave them out, it listed a task that was done.

A task is left out when nobody is named, a point already shows its message, and the message plainly is only a remark. In a trial "the payment
test failed" came back as a task of the person who reported it. A task for the whole group stays. The saved results of the real AI are in
`Server/tests/helpers/catchUpResults.js`, to check such rules without asking it again.

The other way round, a point whose messages are all shown as tasks is left out too, unless it is marked as not confirmed.

In trials with made-up chats the model still made mistakes that code cannot see: it listed a remark as a task, and a question that had been
answered. So show the messages next to each item, and never act on an item by itself.

The texts are plain text written by a model. Show them as text, never as Markdown or HTML.

## Limits

Groq's free plan allows 8,000 tokens in a minute, for all requests together. Three requests in one minute share those 8,000, and each
repeats the instructions, so they would read less chat than one full request. With `CATCH_UP_TOKENS_PER_MINUTE=8000` a long catch-up
therefore also uses one request. With a higher value it is read in up to `CATCH_UP_MAX_REQUESTS` parts, side by side, and code joins
the results. A fourth request to combine them would cost more and could mix up the sources.

The newest messages are read first. `messagesRead` and `messagesNotRead` always add up to all messages of the range. A very long message is
cut, and `messagesShortened` says how many were. A refused request is not sent again.

## Kept for 10 minutes

The same person asking for the same messages again gets the same AI result, and two tabs asking together share one request. It is kept in
memory, by company, group, person and range, and not used after AI was turned off. Account, membership and the AI switch are checked again
each time, after the AI has answered.

The AI's result is not saved to the database, sent over the socket or written to a log. When something fails, only the kind of error is logged,
because error texts of Groq and of the validation can quote the chat.

## The screen

`CatchUpPanel` opens from "What did I miss?" in the group's header, and asks only when the person presses its button. `useCatchUp` asks for the
read state first and holds the messages back until it has the answer, or for 5 seconds at most. The starting point and the result live in the
memory of that page. The page is made anew for another group and for another person, so a late answer has nowhere to appear.

Each decision also carries `source`, its original message, because its statement may be worded differently.
