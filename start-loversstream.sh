#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

DEFAULT_JAVA_HOME="/Users/ykanagaraj/Library/Java/JavaVirtualMachines/temurin-8.jdk/Contents/Home"
if [ -d "$DEFAULT_JAVA_HOME" ]; then
  export JAVA_HOME="$DEFAULT_JAVA_HOME"
elif /usr/libexec/java_home -v 1.8 >/dev/null 2>&1; then
  export JAVA_HOME="$(/usr/libexec/java_home -v 1.8)"
fi

if [ -z "${JAVA_HOME:-}" ] || [ ! -x "$JAVA_HOME/bin/java" ]; then
  echo "ERROR: Java 8 (temurin-8) not found. Install/set JAVA_HOME to JDK 8."
  exit 1
fi

NGROK_DOMAIN="leally-unfooling-michelle.ngrok-free.dev"
NGROK_CFG="$HOME/.config/ngrok/ngrok-personal.yml"
NGROK_LOG="$SCRIPT_DIR/.loversstream-ngrok.log"
NGROK_PID=""

cleanup() {
  echo ""
  echo "Stopping LoversStream..."
  if [ -n "$NGROK_PID" ] && kill -0 "$NGROK_PID" 2>/dev/null; then
    kill "$NGROK_PID" 2>/dev/null || true
    wait "$NGROK_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM EXIT

echo "==> [1/3] Ensuring MySQL is running..."
if command -v brew >/dev/null 2>&1; then
  brew services start mysql >/dev/null 2>&1 || true
fi

if command -v mysqladmin >/dev/null 2>&1; then
  for _ in $(seq 1 20); do
    if mysqladmin ping -u root --silent >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  if ! mysqladmin ping -u root --silent >/dev/null 2>&1; then
    echo "ERROR: MySQL did not respond on localhost. Check 'brew services list'."
    exit 1
  fi
fi

# Stop any previous LoversStream listener on 8080 or personal ngrok tunnel on our domain only
STALE_8080="$(lsof -iTCP:8080 -sTCP:LISTEN -t 2>/dev/null || true)"
if [ -n "$STALE_8080" ]; then
  echo "==> Stopping existing server on port 8080 (PID: $STALE_8080)..."
  echo "$STALE_8080" | xargs kill 2>/dev/null || true
  sleep 2
fi
pkill -f "ngrok.*$NGROK_DOMAIN" 2>/dev/null || true

echo "==> [2/3] Starting personal ngrok tunnel ($NGROK_DOMAIN)..."
if [ -f "$NGROK_CFG" ] && command -v ngrok >/dev/null 2>&1; then
  ngrok http 8080 --config "$NGROK_CFG" --url="$NGROK_DOMAIN" --log=stdout >"$NGROK_LOG" 2>&1 &
  NGROK_PID=$!
  sleep 2
  if ! kill -0 "$NGROK_PID" 2>/dev/null; then
    echo "WARNING: ngrok exited early. Check $NGROK_LOG (local server will still start)."
    NGROK_PID=""
  fi
else
  echo "WARNING: $NGROK_CFG or ngrok not found; starting local-only on http://localhost:8080"
fi

echo "==> [3/3] Starting LoversStream server on port 8080..."
echo ""
echo "  Public URL : https://$NGROK_DOMAIN"
echo "  Local URL  : http://localhost:8080"
echo "  Host Login : admin / LoversStream#2026"
echo "  Stop anytime by closing this window or pressing Ctrl+C."
echo ""

./gradlew bootRun --no-daemon
