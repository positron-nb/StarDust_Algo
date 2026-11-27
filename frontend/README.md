# Delta AEGIS dashboard

React 19 + TypeScript + Vite + Tailwind CSS v4 + Recharts. Seven screens talk to the FastAPI backend over `/api` (REST) and `/ws/stream` (WebSocket status push with reconnect and REST polling fallback).

```bash
npm install
npm run dev     # http://localhost:5173, proxies /api and /ws to the backend on :8000
npm run lint    # oxlint
npm run build   # production bundle in dist/ (served by the backend at http://localhost:8000)
```

No API keys or secrets live in the frontend. See the root [README](../README.md).
