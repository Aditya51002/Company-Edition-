# Connecting GitHub on a page

**Problem.** Until now only the person who runs the gateway could connect a company, with a command, and the backend allowed apps for one company only. An owner or admin should do it on a page, without the token being kept anywhere but in the gateway.

## Routes of the backend

Company owners and admins only, checked on the server for each request. The company comes from the login. All under `/api/v1/org/integrations`, at most 30 requests a minute for each admin.

| Route | Body | Answer |
|---|---|---|
| `GET /github` | | `{ available, connection, usage }`; `available: false` alone if apps are not set up |
| `PUT /github` | `token`, `repos`, `version` | Connects, or replaces the token and the repos: `{ connection }` |
| `PATCH /github` | `repos`, `version` | Changes only the repos, the token stays: `{ connection }` |
| `POST /github/test` | | `{ results: [{ repo, result }] }`, result: `works`, `no_access`, `token_refused` or `unreachable` |
| `DELETE /github` | | Disconnects: `{ connection }` |

- `connection` is `{ status, repos, updatedAt, version }`, status `connected`, `not_connected` or `unreadable` (the gateway cannot open the saved token). No answer holds a token.
- `usage` is `[{ repo, groups: [{ id, name }], hiddenGroups }]`. A private group the admin is not in is only counted.
- Errors: 400 wrong input, 403 no right or apps not set up, 409 changed by someone else or not connected, 429 too often, 503 `GATEWAY_UNAVAILABLE`.
- Audit log: `integration.github_connected`, `integration.github_repos_changed`, `integration.github_disconnected`, with the repos. If the gateway gave no clear answer, the entry has `confirmed: false`, because the change may have been made.
- `PUT /groups/:groupId/github-repo` accepts only a repo from the company's list. `GET /groups/:groupId` also gives `githubStatus`: `active`, `not_connected`, `not_listed` or `unknown`.

## Components

`pages/admin/IntegrationsPage.jsx` (the page, at `/admin/integrations`), `components/groups/GithubRepoCard.jsx` (the choice for one group), `utils/repos.js`, `api/org.api.js`. In the backend: `integration.routes.js`, `integration.controller.js`, `integration.service.js` (groups and audit log), `gateway.service.js` (the only file that talks to the gateway about connections). In the gateway: `manage.py`.

## Choices

**A second kind of pass.** The gateway takes two, both signed with `GATEWAY_PASS_SECRET`. Each has its own audience, so neither works in place of the other.

| | For a question | For a connection |
|---|---|---|
| Audience | `mcp-gateway` | `mcp-gateway-connections` |
| For | One group, person and list of repos | One company and one action: `status`, `connect`, `repos`, `test` or `disconnect` |
| Valid | 2 minutes | 30 seconds; the gateway accepts at most 60 |
| Goes to | The AI service, then the gateway | The gateway only |

- Option: a second secret. Not taken: the backend holds both, so whoever has one has the other.

**The token only passes through the backend.** It is checked for its form and sent on. It is not stored, and the gateway's own error texts are never shown or logged: the backend has its own sentence for each known code. The log filter also knows the forms of GitHub tokens. A body that is not JSON no longer appears in the log.
- `GATEWAY_URL` must be https, unless the gateway is on this computer or in a private network. A name counts as private if it is a single word, or ends in `.internal`. Otherwise the server does not start and says why.

**Two admins at the same time.** Each change names the `version` that the admin saw. If it is no longer the one in the gateway, nothing is saved and the admin is told. Disconnecting needs no version: it should always work.
- Option: the last one wins. Not taken: an old page could bring back a repo or a connection that was just removed.

**What the backend knows before a question.** It asks the gateway for the status and remembers it for 10 seconds. Without a connection, or with a repo that is not in the list, there is no pass and no planning request to Groq. If the question clearly asks for issues, the app puts "GitHub is not connected" before the answer; otherwise only the model is told.
- Option: keep the status in MongoDB. Not taken: a connection changed with the gateway's command would not be seen.
- If the gateway does not say, the lookup is tried, and "could not be reached" is then true.
- Trade-off: with several backend servers, another one can see a change up to 10 seconds late. The gateway itself refuses the repo at once.

**Removing a repo leaves the groups' setting.** They show that it is not active, and it works again if the repo comes back. Nobody has to find the groups first.

## Order of updating

1. **Gateway.** The old backend keeps working with it. Connections made with the command stay.
2. **AI service.** The old backend keeps working with it.
3. **Backend.** `GATEWAY_ORG_ID` has no meaning any more; remove it. With plain http to a public address it does not start.
4. **Client.**

With a new backend and an old gateway, the page says that the gateway refused the request, and groups with a repo still get their lookups.

## Limits we know

- A token of the older kind (`ghp_`) is accepted, although it can do more than read issues. The page explains only the fine-grained one.
- "Works" means that the token could read at that moment. It does not tell what else the token may do, or when it ends.
- A group page that is open shows a change only after it is loaded again.
- After a question with "could not be reached", the cause can also be a repo that GitHub does not show to this token. The test on the page tells them apart.

**Revisit when** a second app is added: the routes, the action names and the page then need the app as a part of them.
