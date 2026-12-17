# Delta AEGIS - single container: FastAPI serves the API and the built dashboard.
# Used by Render (render.yaml) but works on any Docker host:
#   docker build -t delta-aegis . && docker run -p 8000:8000 delta-aegis

# ---- 1. build the dashboard ------------------------------------------------
FROM node:24-slim AS web
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---- 2. python runtime -----------------------------------------------------
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PORT=8000 \
    AEGIS_ORDER_MODE=dry_run
WORKDIR /app

COPY requirements.txt ./
RUN pip install -r requirements.txt

COPY . .
COPY --from=web /app/frontend/dist ./frontend/dist

# run as an unprivileged user; data/ holds the SQLite audit log
RUN useradd --create-home aegis && chown -R aegis /app/data
USER aegis

EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn backend.app.main:app --host 0.0.0.0 --port ${PORT}"]
