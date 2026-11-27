# One-command local start for Delta AEGIS (Windows PowerShell).
#   powershell -ExecutionPolicy Bypass -File .\start.ps1
# Creates the Python venv and installs dependencies on first run, builds the dashboard,
# then serves API + dashboard together on http://localhost:8000 (DEMO mode, no API key needed).
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path ".venv\Scripts\python.exe")) {
  Write-Host "Creating Python virtual environment..."
  python -m venv .venv
  .\.venv\Scripts\python.exe -m pip install --upgrade pip
  .\.venv\Scripts\python.exe -m pip install -r requirements.txt
}

if (-not (Test-Path "frontend\dist\index.html")) {
  Write-Host "Building dashboard..."
  Push-Location frontend
  if (-not (Test-Path "node_modules")) { npm install }
  npm run build
  Pop-Location
}

Write-Host "Delta AEGIS -> http://localhost:8000  (API docs: http://localhost:8000/docs)"
.\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
