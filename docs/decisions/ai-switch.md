# Turning AI off for a company

**Problem.** Questions send chat text to outside services. A company must be able to refuse, at once and for every AI feature.

**Choices.**
- `settings.aiEnabled` on the company, on by default. Only owners and admins change it. Each change is in the audit log.
- **One shared check**, `startAiWork(orgId)` in `aiSwitch.service.js`. It returns nothing when AI is off. Otherwise it returns an object whose `isCurrent()` says, after the AI service answered, whether the result may still be used. Every later AI feature must use it.
- The switch is read from the database each time. A cached value would let some calls through.
- `aiRun` goes up each time AI is turned off. Work that started before does not count, even if AI is on again by the time it ends.
- **Messages of a company with AI off leave the waiting list** (`indexPending`). Otherwise the indexer would read past them for every other company. A message without `indexedAt` is still known to be missing, so turning AI on puts it back.
- **Files keep the status "uploaded"** and are queued when AI is turned on.
- `aiResume` marks a company whose waiting work must be picked up. A sweep each minute repeats it after a failure or a restart.
- AI settings of a group saved while AI is off get their prompt at the first question afterwards.
- The switch has its own button. In the form next to it, an old page saving a new name would turn AI back on.

**Trade-offs.** One small database read before and after each AI call. Work already sent to the AI service finishes there. With several servers, streamed text on another server stops at the end of the answer instead of at once.

**Revisit when** there are several servers.
