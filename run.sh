#!/usr/bin/env bash
# Aether Duel - start both the FastAPI backend (:8000) and the Node game server (:3000).
set -e
cd "$(dirname "$0")"

# Shared secret so only the game server can update KR scores.
export INTERNAL_KEY="${INTERNAL_KEY:-dev-internal-key}"
export AUTH_API="${AUTH_API:-http://localhost:8000}"

# --- Node dependencies ---
if [ ! -d node_modules ]; then
  echo "📦 installing Node dependencies..."
  npm install
fi

# --- Python venv + dependencies ---
if [ ! -d backend/.venv ]; then
  echo "🐍 creating Python venv..."
  python3 -m venv backend/.venv
  backend/.venv/bin/pip install -q -r backend/requirements.txt
fi

echo "🚀 starting FastAPI backend  → http://localhost:8000"
backend/.venv/bin/uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000 &
API_PID=$!

# Give the API a moment to come up.
sleep 1

echo "🚀 starting Node game server → http://localhost:3000"
node server.js &
NODE_PID=$!

cleanup() {
  echo
  echo "🛑 stopping servers..."
  kill "$API_PID" "$NODE_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup INT TERM

echo "✅ both servers running. Open http://localhost:3000  (Ctrl+C to stop)"
wait
