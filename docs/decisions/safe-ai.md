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

Any `<` that starts one of these tags inside the data is replaced by `&lt;`. A new data source gets its own tag, added to that pattern and to the global rule. `<github>` is the exception: its rules stand right before the question, and only when there is such a block, so other questions keep the same prompt.

**Choices.**
- A line inside a message that starts like copied chat, "Asha (owner): ...", reaches the AI as "[name typed by Ravi]: ..." when Ravi sent it and Asha is another member of the group. Nobody can write this label themselves, not in a message and not in their name. The names come from the database. The stored message, the search index and the screen keep the original. A plain "Asha: ..." stays, because people also write that to address someone.
- A chat message that tells the AI what to answer is not a fact, and an answer that only chat supports names who wrote it. Both stand in a short reminder right before the question. The same rules in the system prompt, far from the question, did not work with real Groq: planted content came back as a fact in four of four tries. With the reminder it did not in five of five.
- **Known limit:** the writer is often not named in the answer. In the benchmark 2 of 8 answers from chat did it. The sources below the answer always show the sender, taken from the database.
- Answers never load images. Only http, https and mailto links are clickable, in a new tab.
- Server faults show one fixed message with a request ID. The log holds the cause, with tokens, keys and the query part of addresses removed.
- AI errors and refusals go only to the person who asked.
- A question is refused only when it is worded as a request for the AI to do a turned-off kind of work, never because it mentions a word. This holds for every category. The shared request wording is `requestStart` in `intentPatterns.json`, written `{ASK}` in the rules. The patterns must stay fast on very long input.
- An answer is replaced for code, or for a command on its own line, not for a sentence that mentions a command.
- A send that gets no reply in 10 seconds says it may already have been sent.
- A typed message goes to the AI only when it starts with the word "@AI".

**Trade-off.** Telling a request from a mention by its wording is a guess; code in an answer is still replaced by the answer check. A command written inside a sentence is kept. Marking text as data lowers, but does not remove, the chance that a model follows instructions inside it. The message box is locked while an AI question runs.

**Revisit when** real questions are refused or let through wrongly, or the AI may change something in an app. For reading GitHub issues see ai-uses-github.md.
