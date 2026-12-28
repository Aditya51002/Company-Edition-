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

**Deleting the search data.**
- Only while AI is off, by an owner or admin, after typing the workspace URL. It removes every point of the company, chat and files. Messages and files stay in MongoDB and file storage.
- The filter is `orgId` alone. An empty one is refused in the AI service, both by the request check and by the function itself.
- The request is stored on the company (`searchDeletionAskedAt`) before anything is deleted. If it fails, a sweep tries again each minute and the settings page says it is not finished. AI cannot be turned on until it is.
- **A batch still running cannot put data back.** Asking for the deletion raises `aiRun`. Every write carries the number it started with, and the AI service refuses one that is older than the deletion. It checks before each batch, under a lock per company.
- The backend looks at `isCurrent()` once more after marking a message or file as indexed, and takes the mark back if a deletion came in between.
- Afterwards everything counts as not indexed, so turning AI on indexes all of it again.

**Trade-offs.** One small database read before and after each AI call. Work already sent to the AI service finishes there. With several servers, streamed text on another server stops at the end of the answer instead of at once.

A company with many messages needs time to be indexed again. Points from before `orgId` was stored are not found by the filter: run `ai-service/scripts/backfill_org_id.py` first.

**Revisit when** there are several servers or several copies of the AI service: the lock and the last deletion are kept in memory.
