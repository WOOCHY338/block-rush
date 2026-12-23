#!/usr/bin/env sh
# BLOCK RUSH: install (first run) and run the client with Vite on :5173.
# Rooms (공방) are peer-to-peer, so there is no game server to start.
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
exec npx vite --port 5173 "$@"
