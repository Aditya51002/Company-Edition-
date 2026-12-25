# Document processing

**Problem.** Reading and embedding a file is heavy work. It must not stop questions being answered, one company must not hold up another, and a failed file must end in a clear state.

**Limits.** 10 MB per file, 500 PDF pages, 2 million characters of text, 3000 chunks, 50 MB for a DOCX when unpacked, 240 seconds per file. The message names the limit that was reached.

**How the background work runs.**
- The backend keeps a queue in memory with one lane per company. Lanes take turns. It sends at most 2 files at once.
- The AI service runs parsing and embedding on 2 worker threads and answers "busy" when both are taken, or when that file is already being worked on. The backend waits and asks again, so a file is never processed twice at the same time.
- Files have their own copy of the embedding model, so a question never waits behind a file.
- The backend waits 280 seconds: longer than the AI service works, and under the 300 seconds built into Node's fetch.
- A wrong or over-limit file is not retried. Other failures get 3 tries, 30 seconds and then 2 minutes apart. Members are told once, after the last try.
- A failed upload removes the search data it added, and the backend removes it again after the last failure or if the file was deleted meanwhile.
- After a restart, the backend queues every file that was not finished.

**Trade-off.** The queue lives in one backend process: a second instance would queue the same files again. A thread cannot be stopped, so the time limit is checked between pages and batches. The second model uses more memory.

**Revisit when** a second backend instance is added (use a shared queue), or large files reach the time limit on the real server.
