# Rate limits

**Problem.** AI questions, messages, uploads and new groups need limits that hold whether a request comes over HTTP or the live connection, and a shared login limit must not let a stranger lock a person out easily.

**Options.**
- Limit each HTTP route and socket event separately, or keep one counter per action that both use.
- Store counters in memory, or in a shared store such as Redis.

**Choice.**
- One counter per action. The AI limit sits in the orchestrator, which every question passes through.
- Counters in memory, using the store that ships with express-rate-limit.
- Login counts only failures: a strict limit per account and address, and a higher one per account.
- Questions running at once are capped per user (2), per company (10) and for the server (25), so one company cannot take every place.
- Each user also has 100 questions per 24 hours, counted from the first one. It is checked last, so a question refused by another limit does not use it up.
- Saving AI settings is limited to 20 an hour per user.
- An invalid limit variable stops the server at startup. Unset or empty means the default.
- All logins per address are limited to 50 per 15 minutes, above the 10 failures allowed per account and address.

**Trade-off.** Counters, including the daily one, reset on restart and are not shared between servers. Three companies at their running cap can still fill the server.

**Revisit when** a second server instance is added (move counters to a shared store).
