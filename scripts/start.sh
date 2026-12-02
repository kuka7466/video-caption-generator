#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "=============================================================================="
echo "          AI Video Caption Generator - Linux/macOS Launcher"
echo "=============================================================================="

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 20+ is required." >&2
  exit 1
fi

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "[WARNING] ffmpeg/ffprobe not found in PATH. Install ffmpeg (e.g. brew install ffmpeg / apt install ffmpeg)."
fi

if [ ! -d "$ROOT_DIR/backend/.venv" ]; then
  echo "[1/3] Creating Python virtual environment and installing backend packages..."
  cd "$ROOT_DIR/backend"
  [ -f .env ] || [ ! -f .env.example ] || cp .env.example .env
  if command -v uv >/dev/null 2>&1; then
    uv venv --python 3.12 --seed .venv
    uv pip install -r requirements.txt
  elif command -v python3.12 >/dev/null 2>&1; then
    python3.12 -m venv .venv
    .venv/bin/pip install --upgrade pip -q
    .venv/bin/pip install -r requirements.txt
  elif command -v python3 >/dev/null 2>&1; then
    python3 -m venv .venv
    .venv/bin/pip install --upgrade pip -q
    .venv/bin/pip install -r requirements.txt
  else
    echo "[ERROR] Python 3.11-3.13 or uv is required." >&2
    exit 1
  fi
fi

if [ ! -d "$ROOT_DIR/frontend/node_modules" ]; then
  echo "[2/3] Installing frontend npm dependencies..."
  cd "$ROOT_DIR/frontend"
  [ -f .env ] || [ ! -f .env.example ] || cp .env.example .env
  npm install
fi

echo "[3/3] Ensuring Prisma SQLite schema is synced..."
cd "$ROOT_DIR/frontend"
npx prisma generate >/dev/null
DATABASE_URL="file:./data/captions.db" npx prisma db push --skip-generate >/dev/null

cleanup() {
  echo ""
  echo "Shutting down servers..."
  kill "${BACKEND_PID:-}" "${FRONTEND_PID:-}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "Starting Backend on http://localhost:5000 ..."
cd "$ROOT_DIR/backend"
.venv/bin/python app.py &
BACKEND_PID=$!

echo "Starting Frontend on http://localhost:3000 ..."
cd "$ROOT_DIR/frontend"
DATABASE_URL="file:./data/captions.db" npm run dev &
FRONTEND_PID=$!

echo "App running at http://localhost:3000 (Ctrl+C to stop)"
wait
