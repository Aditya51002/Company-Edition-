# Collix Client

## Local development

From the repository root, configure the local API URLs and install dependencies:

```bash
cd Client
cp .env.example .env
npm ci
npm run dev
```

Vite serves the app at `http://localhost:5173`. The default API URL is
`http://localhost:5000/api/v1`; Socket.IO connects to `http://localhost:5000`.
Set `VITE_API_URL` and `VITE_SOCKET_URL` in `.env` only if you use different
local ports. Restart Vite after editing `.env`.
