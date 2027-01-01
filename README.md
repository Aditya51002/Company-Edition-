# Collix

Collix is a group chat platform with a group scoped AI assistant. It runs as
four components: MongoDB Cloud, a FastAPI AI service, an Express and
Socket.IO backend, and a React/Vite frontend. RAG vectors live in Qdrant
Cloud collection `collix_vectors`.

## Local addresses

| Component | Local address |
|---|---|
| Frontend | `http://localhost:5173` |
| Backend REST API | `http://localhost:5000/api/v1` |
| Backend health check | `http://localhost:5000/api/v1/health` |
| Backend Socket.IO | `http://localhost:5000` |
| AI service | `http://localhost:8000` |
| AI health check | `http://localhost:8000/health` |
| AI readiness check | `http://localhost:8000/ready` |
| MongoDB | MongoDB Cloud cluster from `MONGODB_URI` in `Server/.env` |

Vite prints its local URL when it starts. Keep the default ports below so the
frontend and backend CORS settings match. If Vite reports another port, use
the shown URL and update `CLIENT_URL` in `Server/.env` to match.

## Requirements

- Node.js 20.19 or newer and npm
- Python 3.12
- A MongoDB Cloud cluster and its connection string
- A Groq API key for AI responses and document processing
- ImageKit credentials for document upload and storage

## First time setup

Open a terminal at the repository root and create the three local environment
files:

```bash
cp -n Server/.env.example Server/.env
cp -n Client/.env.example Client/.env
cp -n ai-service/.env.example ai-service/.env
```

Edit `ai-service/.env` and set `GROQ_API_KEY`, `QDRANT_URL`, and
`QDRANT_API_KEY`. The Qdrant collection must be `collix_vectors`, with one
384-dimensional cosine vector and a `groupId` keyword tenant index enabled
with `is_tenant=true`. Generate a shared service secret with
`openssl rand -hex 32`; set the resulting value as `AI_SERVICE_TOKEN` in
both `Server/.env` and `ai-service/.env`. Set the three ImageKit values in
`Server/.env` (`IMAGEKIT_PUBLIC_KEY`,
`IMAGEKIT_PRIVATE_KEY`, and `IMAGEKIT_URL_ENDPOINT`) to enable document
uploads. The frontend and AI endpoint URLs in the examples are already set
for local development. Keep `.env` files private; they are ignored by Git.

Install Node dependencies:

```bash
cd Server && npm ci
cd ../Client && npm ci
```

Create the Python environment and install the AI service dependencies:

```bash
cd ai-service
python3.12 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
# Linux x86_64, Python 3.12: the exact tested versions. Elsewhere use -r requirements.txt
.venv/bin/pip install --require-hashes --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.lock
cd ..
```

## Start the services

Set `MONGODB_URI` in `Server/.env` to your MongoDB Cloud connection string,
including the database name, and ensure the cluster allows connections from
your current IP. Then run each app component in its own terminal from the
repository root.

**Terminal 1 — AI service:**

```bash
cd ai-service
.venv/bin/uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Check it at `http://localhost:8000/health`.

**Terminal 2 — backend:**

```bash
cd Server
npm run dev
```

Check it at `http://localhost:5000/api/v1/health`.

**Terminal 3 — frontend:**

```bash
cd Client
npm run dev
```

Open `http://localhost:5173` in your browser and choose **Create your company**.
That creates the company workspace and your owner account in one step.

## Company accounts

Collix is company-only. There is no public registration.

1. A visitor creates a company on `/signup`. This sets the company name, the
   workspace URL (for example `acme`) and the owner account.
2. Owners and admins create employee accounts in the Admin console. Each
   account has a login ID and a temporary password.
3. Employees sign in on `/login` with **workspace + login ID + password**. They
   must change the temporary password the first time they sign in.
4. Groups are private (invite only), department, or company-wide.
5. Departments are managed in **Admin console → Departments**. Every company
   starts with **General**, whose `#General` group is company-wide, and every
   new employee joins it. Each department has a default `#<name>` group that
   its members join and leave automatically. Department managers can create
   groups for the departments they manage and change those departments'
   members.
6. Admins can add many employees at once with **Import CSV** on the Employees
   page. The header row is `name,loginId,email,orgRole,departments`;
   departments are separated by `;`, and missing ones are created. The
   temporary passwords are offered once, as a CSV download made in the
   browser. They are never stored on the server.

Documents are stored as **private** ImageKit files under
`/collix/<companyId>/<groupId>/`. The browser asks the backend for a link
signed for 5 minutes, and only group members get one. The AI service
downloads files with a link signed for 10 minutes. It only accepts https
links to hosts in `STORAGE_ALLOWED_HOSTS`, up to `MAX_INGEST_BYTES`.

Companies are fully isolated. Users, groups, messages, documents,
notifications, AI prompts and vectors are scoped by company. A link to another
company's resource returns 404.

## Upgrading an existing database to companies

A database from before company accounts must be migrated once. Stop the
backend, then run the steps in this order:

```bash
# 1. Mongo: move every user, group, message, document, notification and prompt
#    into one company (LEGACY_ORG_NAME / LEGACY_ORG_SLUG / LEGACY_OWNER_EMAIL in
#    Server/.env). Preview first with --dry-run; the real run is idempotent.
cd Server
node scripts/migrate-to-orgs.js --dry-run
node scripts/migrate-to-orgs.js            # writes ./org-backfill-map.json

# 2. Qdrant: stamp orgId onto existing vectors and create the orgId index.
cd ../ai-service
.venv/bin/python -m scripts.backfill_org_id ../Server/org-backfill-map.json --dry-run
.venv/bin/python -m scripts.backfill_org_id ../Server/org-backfill-map.json

# 3. ImageKit: re-upload legacy public files as private files in the company
#    folder and delete the public copies. Resumable: re-run until it reports
#    no failures. Until this runs, legacy files keep working through their old
#    public URL.
cd ../Server
node scripts/migrate-private-files.js --dry-run
node scripts/migrate-private-files.js
```

The migration also creates the **General** department and its `#General`
group, and puts every existing user in both.
Existing users get a login ID equal to their lowercased username. The script
prints any login IDs it had to change. Everyone must **sign in again** after
the deploy, because old tokens are no longer accepted.

## Making old messages searchable

New messages are indexed by the running server. For messages written before that, start the AI
service and the new server once, then run from `Server/`:

```bash
node scripts/backfill-message-index.js --dry-run   # counts per group, changes nothing
node scripts/backfill-message-index.js
```

It is safe to stop and to run again.

## URLs used by the app

`Client/.env` points the browser to the backend:

```dotenv
VITE_API_URL=http://localhost:5000/api/v1
VITE_SOCKET_URL=http://localhost:5000
```

`Server/.env` points the backend to MongoDB, the frontend origin, and the AI
service. `JWT_SECRET` signs the login tokens: it must be at least 32 characters
and not the example value, or the server will not start. Generate one with
`openssl rand -hex 32`. When `NODE_ENV` is `production`, only the addresses in
`CLIENT_URL` may call the API (no automatic localhost).

```dotenv
MONGODB_URI=<your MongoDB Cloud connection string>
JWT_SECRET=<at least 32 random characters>
CLIENT_URL=http://localhost:5173
AI_SERVICE_URL=http://localhost:8000
JWT_EXPIRES_IN=12h
```

To let `@AI` read GitHub issues, run the hosted gateway and set these in
`Server/.env`. Without both, apps are off and everything else works. A company
owner or admin then connects GitHub in the admin console, under "Integrations",
and chooses one of its repos in a group's "GitHub issues" card. See
[the notes](docs/decisions/integrations-page.md), also for the order of updates.

```dotenv
GATEWAY_URL=http://127.0.0.1:8200/mcp
GATEWAY_PASS_SECRET=<at least 32 random characters, not JWT_SECRET, the same as in the gateway>
```

GitHub tokens are sent to `GATEWAY_URL`. It must start with `https`, unless the
gateway is on this computer or a private network.

`ai-service/.env` can restrict which models the backend may request with
`ALLOWED_MODELS` (comma-separated; empty means only `GROQ_MODEL`).

The AI service listens on port `8000`; its endpoints include `/health`,
`/ready`, `/ask`, `/ingest`, `/delete-document`, and `/workspace-prompt`.
The browser only calls the backend API; the backend makes authenticated
requests to the AI service.

## Project layout

- `Client/` — React and Vite frontend
- `Server/` — Express API and Socket.IO backend
- `ai-service/` — FastAPI document ingestion and RAG service
- `SRS.md`, `FLOW.md`, `CHAT-IMPLEMENTATION.md`, `RAG-IMPLEMENTATION.md` —
  project requirements and design notes
- `LOCAL-RUN-REMAINING-FIXES.md` — remaining local setup and feature fixes
