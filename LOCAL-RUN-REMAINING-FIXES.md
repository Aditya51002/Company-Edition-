# Remaining fixes for a complete local run

The app uses MongoDB Cloud and Qdrant Cloud with local services at:

| Component | Local address |
|---|---|
| React/Vite client | http://localhost:5173 |
| Express REST API | http://localhost:5000/api/v1 |
| Backend Socket.IO | http://localhost:5000 |
| FastAPI AI service | http://localhost:8000 |

## Remaining issues

- [ ] **Reject or support legacy .doc files.** The upload allowlist accepts
  .doc files, but the AI parser uses docx2txt, which only reads .docx. Legacy
  .doc uploads can be stored but will fail or produce unusable text during
  indexing.

## Already fixed or confirmed

- [x] MongoDB Cloud connection: the backend starts and connects successfully.
- [x] Backend-to-AI authentication: the same generated AI_SERVICE_TOKEN is
  present in Server/.env and ai-service/.env.
- [x] ImageKit credentials: the required values are configured in Server/.env.
- [x] Local URLs: the client points to backend port 5000, and the backend points
  to AI port 8000.
- [x] Vite entry point: removed Client/public/index.html, which could collide
  with the actual Client/index.html.
- [x] Backend environment load order: dotenv loads before modules capture
  settings from process.env.
- [x] Workspace prompt cache keys now include nested capability and metadata
  settings instead of colliding across different workspace configurations.
- [x] The frontend production build succeeds.
- [x] The backend starts on port 5000.
- [x] Qdrant schema validation and a real group-filtered vector query succeed.
- [x] The AI service starts and reports ready after loading MiniLM.
- [x] An authenticated AI RAG request returned an answer using Groq model
  openai/gpt-oss-20b; workspace prompt generation also succeeded.
- [x] The configured Llama model was retired for this account, so the AI
  service defaults and local env now use openai/gpt-oss-20b.

## Non-blocking incomplete features

These are not used by the current core chat, group, document, and AI workflow:

- The refresh-token endpoint is not implemented; tokens expire after
  `JWT_EXPIRES_IN`. Logout (`POST /auth/logout`) ends every session of that
  user (it bumps `tokenVersion`).
- Group update and deletion handlers are unimplemented and have no routes.
- Notification preference endpoints exist in the backend but are not wired
  into the client.
- Rate limits (login, company sign-up, password change) are kept in memory,
  so they are per backend instance. The same applies to the company cache,
  the account-status cache, presence and the prompt cache. All are marked
  `shortcut:` in the code; move them to Redis before running more than one
  backend.
- There are no client buttons yet for removing a group member, archiving a
  group or transferring group ownership. The API endpoints exist
  (`DELETE /groups/:id/members/:userId`, `POST /groups/:id/archive`,
  `POST /groups/:id/transfer-ownership`).

## Remaining end-to-end checks

1. Start the AI service and confirm http://localhost:8000/ready reports ready.
2. Start the backend and confirm http://localhost:5000/api/v1/health responds.
3. Start the frontend at http://localhost:5173 and confirm the login page loads.
4. Create a company on /signup, create a group, and send messages. Existing
   databases must be migrated first (see "Upgrading an existing database to
   companies" in README.md); everyone signs in again afterwards.
5. Upload a PDF, DOCX, TXT, or Markdown file and confirm it reaches ready. The
   ImageKit account must allow private files. Check that opening the document
   from the document list works; it uses a signed link.
6. Ask the group AI a question and confirm a saved reply with document citations.
7. In the Admin console, add an employee, sign in as them with the temporary
   password, change it, and import a small CSV of employees.

Use the commands in README.md to start the services. No local MongoDB server is
required; the backend uses the MongoDB Cloud URI in Server/.env.
