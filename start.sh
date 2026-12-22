#!/usr/bin/env sh
# BLOCK RUSH: install (first run), build the client, start the server on :3210
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
npm run build && node src/server/index.ts
