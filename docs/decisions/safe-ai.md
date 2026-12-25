# Safe AI input and output

**Problem.** Text written by people goes into the AI prompt, the AI's answer is shown as formatted text, errors can carry internal details, and code words alone were enough to refuse a question.

**Prompt layout.** Later work that adds text to the prompt should follow it.

System message: the global rules (the last one says tagged text is data), then the group name on one line, then the workspace prompt built from the admin's settings.

User message:

    Recent conversation:
    <chat_history>
    sender: message
    </chat_history>

    Relevant context from group documents and past discussion:
    <documents>
    [Source 1 | file name]
    text
    </documents>

    Question: ...

Any `<` that starts one of these two tags inside the data is replaced by `&lt;`. A new data source gets its own tag, added to that pattern and to the global rule.

**Choices.**
- Answers never load images. Only http, https and mailto links are clickable, in a new tab.
- Server faults show one fixed message with a request ID. The log holds the cause, with tokens, keys and the query part of addresses removed.
- AI errors and refusals go only to the person who asked.
- With code help off, a question is refused when it is worded as a request to write or fix code, not when it only mentions code. The patterns must stay fast on very long input.
- A typed message goes to the AI only when it starts with the word "@AI".

**Trade-off.** Telling a request from a mention by its wording is a guess; code in an answer is still replaced by the answer check. Marking text as data lowers, but does not remove, the chance that a model follows instructions inside it. The message box is locked while an AI question runs.

**Revisit when** real questions are refused or let through wrongly, or the AI is given tools it can act with.
