# GitHub sources below an answer

**Problem.** An answer can mix chat, decisions, files and GitHub issues. A reader must see which fact came from where, and must not take what a model wrote for a checked source.

**The shape.** Stored with the answer in `aiMetadata.sources`, beside the other sources:

```json
{ "sourceType": "github_issue", "app": "github", "repo": "tea/web", "number": 3, "title": "Dark mode", "state": "open",
  "url": "https://github.com/tea/web/issues/3", "checkedAt": "2027-01-01T10:00:00.000Z" }
{ "sourceType": "github_lookup", "app": "github", "repo": "tea/web", "url": "https://github.com/tea/web/issues", "checkedAt": "2027-01-01T10:00:00.000Z" }
```

- `github_issue`: an issue that was shown to the model and that the answer names as "GitHub issue #3" (also "GitHub issues #3 and #4"). A "#3" alone gives nothing, because it can come from the chat. A number the model made up gives nothing.
- `github_lookup`: GitHub was read, but the answer names none of the issues shown, for example "there are no open issues". One for the whole answer.
  Its link leads to the issues of the repo. Lookups saved before it was added have no `url` and are shown without a link.
- No lookup, or only failed ones: no GitHub source.
- They have no `n`: the model is told to name an issue by its own number, not by a source number. Older answers have none of these entries and are shown as before.

**Who makes what.** The model's text only decides which of the shown issues are listed. Number, title, state and time come from the gateway's checked reply. The backend checks them again: the repo must be the one the pass was signed for, the number a positive whole number, the state open or closed, the title text of at most 200 characters on one line. It builds the link itself and keeps no other field.
- Option: let the model return its sources. Not taken: it can make them up.
- Option: list every issue that was looked up. Not taken: up to 20 lines below an answer that is about one of them.

**An issue number is not a source number.** With the real model an answer said "GitHub issue #4 ... [Source 4]", and source 4 was a chat message about something else. The rule against it was already in the prompt. So the code removes such a label when it has the number of an issue named before it on the same line, and the line speaks of no member and no decision.
- Trade-off: a correct label can be lost if the line names nobody, and a wrong one stays if it does. The note about chat stays in both cases.
- A label "[Source github]" is removed too: it names a block of the prompt, not a source.

**The screen.** A block of its own, "From GitHub (repo), as it was when checked". The state stands with the time of the check, never as if it were live. Titles are plain text. The confidence badge is hidden, as for decisions: it measures only the search in chat and files.

**The note about chat.** Next to a GitHub source it says "The answer may also use chat messages", whenever chat was sent along: the app knows what the model was given, not what it used. Without any chat there is no note. "Based on chat messages" stays for answers without a decision or GitHub source.

**"Checking GitHub..."** The backend asks the AI service for progress events. They say what is running and carry no text; the answer comes whole at the end and is checked before anyone sees it. The event goes only to the person who asked, with the id of the question, so another tab does not show it. The page shows it between the start and the end of the lookup, and drops it when the request ends in any way, the connection is lost or AI is switched off.

**Limits we know.**
- The list shows what the answer names, not that the answer read the issue right.
- A title, state or link is not updated later. The link leads to the issue as it is now, and only for people who may see the repo on GitHub.

**Revisit when** a second app is added: then `github_` in the names and the block's title should come from the app.
