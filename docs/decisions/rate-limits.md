# Rate limits

**Problem.** AI questions, messages, uploads and new groups need limits that hold whether a request comes over HTTP or the live connection, and a shared login limit must not let a stranger lock a person out easily.

**Options.**
- Limit each HTTP route and socket event separately, or keep one counter per action that both use.
- Store counters in memory, or in a shared store such as Redis.

**Choice.**
- One counter per action. The AI limit sits in the orchestrator, which every question passes through.
- Counters in memory, using the store that ships with express-rate-limit.
- Login counts only failures: a strict limit per account and address, and a higher one per account.
- The limit on questions running at once (25) is above two per-user windows (10 each), so one person cannot fill it.

**Trade-off.** Counters reset on restart and are not shared between servers.

**Revisit when** a second server instance is added (move counters to a shared store).
