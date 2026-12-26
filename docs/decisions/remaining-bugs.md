# Read position, file deletion, emails and the document list

**Problem.** The read position could move back. A failed file deletion lost the record of the file. Email addresses reached everyone in a group. The document list loaded every file at once.

**Options.**
- For deletion: fail the request and let the person try again, or keep a waiting record and retry on the server.
- For the document list: page numbers, or "older than the oldest file on screen".

**Choice.**
- The read position is changed by one database update that only accepts a newer message. Older messages still get their read receipt.
- A file is marked `deletionPending` first. It then cannot be downloaded or indexed. The server removes its search data, then the stored file, then the record, and retries every 5 minutes, also after a restart. A file already gone from storage counts as removed. The audit entry is written when deletion is asked for.
- Only company owners and admins receive other people's email addresses.
- Searching users for a group needs membership of it, unless you are a company admin.
- "Load more" asks for files older than the oldest one on screen, because page numbers shift when files are added or removed. Search and filters on screen cover loaded files only; the AI searches all of them.
- CSV cells that look like formulas get a leading apostrophe. Password columns are never changed.

**Trade-off.** A waiting file stays in the list and in the group's count. The read position relies on message ids rising over time, which holds for one server.

**Revisit when** a second server instance is added, or people need to search file names across pages.
