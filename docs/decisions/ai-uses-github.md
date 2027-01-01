# The AI reads GitHub issues

**Problem.** An answer such as "why is the release delayed?" often needs an issue, not only the chat. The gateway can read GitHub, but it does not know who is in which group.

**Who chooses the repo.** One repo per group, set or removed only by a company owner or admin, and recorded in the audit log.
- Option: group owners choose, as for the other group settings. Not taken: employees can create groups, so any employee could make one, choose any repo the gateway can read, and read its issues.
- Everyone in the group can ask about the repo, also without access to it on GitHub. The screen says so.
- Trade-off: a group owner has to ask an admin. An admin who is not in the group can set the repo over the API, but the screen is inside the group.

**The pass.** The backend signs one for each question, last of all: after the membership, limit and AI checks. It is valid for 2 minutes, for one company, group, person and repo, and for the two read actions. No repo means no pass.
- It goes to the AI service in a header. A body can end up in an error text or a log; a header does not.
- A company can use apps once it has a connection of its own, see [integrations-page.md](integrations-page.md). Without the two gateway settings they are off for all. A secret that is short or the same as `JWT_SECRET` stops the server at startup.
- After a repo is removed, the next question gets no pass. A question already running keeps its pass until it ends, at most 2 minutes.

**No loop of tool calls.** One small planning request chooses at most two actions; the answer is the second and last request to Groq.
- Option: let the model call tools until it is satisfied. Not taken: on Groq's free plan (8,000 tokens a minute) every round costs a full request, and text in an issue could ask for the next call. With one plan, made before anything is read, nothing from GitHub can cause an action.
- Trade-off: the AI cannot first list the issues and then open one of them. For details a person asks for the issue by its number.

**Clear questions are not left to the model.** The planning model sometimes chooses nothing for "Which issues are open?", and the answer then came from old chat. So when the plan has no action, or there is no readable plan, the code looks at the question itself.
- "GitHub issue #3", "issue #3": that issue. "Which issues are open", "open issues", "closed issues": the list with that state. "List the issues", "GitHub issues", "issues in our repo": the list with every state.
- "What was the issue with the payment?" adds nothing.
- Only the question is read, never the chat, so a message such as "do not check GitHub" changes nothing. The limits are the same: at most two of the allowed read actions, in the group's own repo, and no further request to Groq.
- It is added only if the answer still fits in the minute with a full GitHub block.
- Option: a stricter planning prompt. Not taken: the model can still miss it.
- Trade-off: fixed English wording. An unusual wording is still left to the model, and a question such as "why do we use GitHub issues?" gets a lookup it does not need.

**When nothing was looked up, the model is told so**, whatever the reason. If the question asks about issues, it should say that they were not checked and that the chat about them can be old; otherwise it should not mention GitHub.

**Flow of one question in a group with a repo.**
1. Planning request: the question and the start of the last 5 messages. It returns the actions and, for a follow-up, the full question for the search. Without a repo this request is not made.
2. The code checks the plan: only the two known actions, a state or a number, none twice, at most two. Everything else in it is ignored. The owner and repo come from the group's setting.
3. Both actions go to the gateway over MCP at the same time, with 10 seconds for all. A reply over 256 KB or of another form counts as a failure.
4. The results go into a `<github>` block of about 1,000 tokens with the time of the lookup. Every text from GitHub is in quotes on one line. What was left out is said below the block.
5. The answer. If anything failed, the app itself puts "GitHub could not be reached" in front of it, or "GitHub is not connected" if that is the reason, because the model could forget it. An issue that does not exist is an answer, not a failure.

**Tokens of one question** (the allowed answer counts in full):

| Part | Most |
|---|---|
| Planning: fixed text 214, question 400, messages about 520, the answer's form and Groq's own lines 300 | about 1,450 |
| Planning: allowed answer | 512 |
| Answer: allowed answer | 2,500 |
| Answer: prompt, with the GitHub block | what is left of 8,000, about 3,300 |

The code counts the planning request and trims the second prompt to what is left: old messages first, then search results, then decisions. A very long question makes the allowed answer shorter, and above 2,500 tokens nothing is looked up. The limit for a minute is the setting `CATCH_UP_TOKENS_PER_MINUTE`, which the summaries use too.

**What an issue is worth.** It is not a confirmed decision. If both disagree, the answer should tell both. This and the rule against instructions inside an issue stand right before the question. They lower the chance that a model follows planted text; they do not remove it. What it can reach stays this one repo, and it can only read.

**Limits we know.**
- The limit of 8,000 tokens is for the whole Groq account: two people asking in the same minute can still be refused.
- Outside the clear wordings the planning model decides whether to look anything up, and it can decide wrongly. The note that nothing was checked lowers the risk of an old answer, it does not remove it. An answer without a lookup shows no GitHub source.
- An answer already given stays in the chat after the repo is removed, and so does what it says about an issue.
- Comments of an issue and pull requests are not read.

**Revisit when** the Groq plan allows more, a question often needs a second look, or an app may also change something.
