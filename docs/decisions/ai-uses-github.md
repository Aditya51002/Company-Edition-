# The AI reads GitHub issues

**Problem.** An answer such as "why is the release delayed?" often needs an issue, not only the chat. The gateway can read GitHub, but it does not know who is in which group.

**Who chooses the repo.** One repo per group, set or removed only by a company owner or admin, and recorded in the audit log.
- Option: group owners choose, as for the other group settings. Not taken: employees can create groups, so any employee could make one, choose any repo the gateway can read, and read its issues.
- Everyone in the group can ask about the repo, also without access to it on GitHub. The screen says so.
- Trade-off: a group owner has to ask an admin. An admin who is not in the group can set the repo over the API, but the screen is inside the group.

**The pass.** The backend signs one for each question, last of all: after the membership, limit and AI checks. It is valid for 2 minutes, for one company, group, person and repo, and for the two read actions. No repo means no pass.
- It goes to the AI service in a header. A body can end up in an error text or a log; a header does not.
- Apps work only for the company in `GATEWAY_ORG_ID`, and only with all three settings. A secret that is short or the same as `JWT_SECRET` stops the server at startup.
- After a repo is removed, the next question gets no pass. A question already running keeps its pass until it ends, at most 2 minutes.
