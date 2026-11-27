#!/usr/bin/env bash
# One-command local start for Delta AEGIS (macOS / Linux / Git Bash).
#   ./start.sh
# Creates the venv and installs dependencies on first run, builds the dashboard,
# then serves API + dashboard on http://localhost:8000 (DEMO mode, no API key needed).
set -euo pipefail
cd "$(dirname "$0")"

if [ -x .venv/Scripts/python.exe ]; then PY=.venv/Scripts/python.exe; else PY=.venv/bin/python; fi
if [ ! -x "$PY" ]; then
  echo "Creating Python virtual environment..."
  python3 -m venv .venv || python -m venv .venv
  if [ -x .venv/Scripts/python.exe ]; then PY=.venv/Scripts/python.exe; else PY=.venv/bin/python; fi
  "$PY" -m pip install --upgrade pip
  "$PY" -m pip install -r requirements.txt
fi

if [ ! -f frontend/dist/index.html ]; then
  echo "Building dashboard..."
  (cd frontend && { [ -d node_modules ] || npm install; } && npm run build)
fi

echo "Delta AEGIS -> http://localhost:8000  (API docs: http://localhost:8000/docs)"
exec "$PY" -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
