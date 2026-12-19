#!/bin/bash
# Serve web/ with python3 -m http.server, pick a free port (8000-8010),
# print URLs and open the default browser. Cleans up on INT/TERM/HUP.
set -u

# Resolve the directory this script lives in, so it works from anywhere.
SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
WEB_DIR="$SCRIPT_DIR/web"

if [ ! -d "$WEB_DIR" ]; then
    echo "error: $WEB_DIR not found" >&2
    exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
    echo "error: python3 not found in PATH" >&2
    exit 1
fi

SERVER_PID=""

cleanup() {
    if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
        kill -TERM "$SERVER_PID" 2>/dev/null
        wait "$SERVER_PID" 2>/dev/null
        # Force-kill if it somehow survived SIGTERM.
        if kill -0 "$SERVER_PID" 2>/dev/null; then
            kill -KILL "$SERVER_PID" 2>/dev/null
            wait "$SERVER_PID" 2>/dev/null
        fi
    fi
    exit 0
}
trap cleanup INT TERM HUP

# Find the first free port in 8000..8010.
PORT=""
for p in $(seq 8000 8010); do
    if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then
        PORT="$p"
        break
    fi
done
if [ -z "$PORT" ]; then
    echo "error: no free port in 8000-8010" >&2
    exit 1
fi

# Start the server.
python3 -m http.server "$PORT" --directory "$WEB_DIR" >/dev/null 2>&1 &
SERVER_PID=$!

# Wait until the server actually answers (up to ~5s).
for _ in $(seq 1 50); do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        echo "error: server process died during startup" >&2
        exit 1
    fi
    if curl -s -o /dev/null "http://localhost:$PORT/"; then
        break
    fi
    sleep 0.1
done

if ! curl -s -o /dev/null "http://localhost:$PORT/"; then
    echo "error: server did not answer on port $PORT" >&2
    cleanup
fi

URL="http://localhost:$PORT/"
echo "Serving $WEB_DIR at:"
echo "  $URL"
echo "  ${URL}#street"
echo "  ${URL}#street,night"

open "$URL"

# Block until the server exits or a signal is trapped.
wait "$SERVER_PID"
