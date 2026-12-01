#!/usr/bin/env bash
# Screenshot the control room in fixture mode for the visual check of
# .kiro/steering/ui.md: web/screenshots/<screen>-<scenario>-<width>.png and a
# README.md that pairs each one with its wireframe PNG. No MCP needed.
# Also shoots the virtual light window (web/virtual/beacon/) as light-<state>-420.png when that
# page exists, paired with docs/images/light-phone-wireframes/ (filter: `light`).
#
# Usage: scripts/ui-shots.sh [filter]   (filter: only shots whose name contains it)
# Starts `npm run dev:fixture` on port 5174 if nothing is listening there and stops
# it afterwards. Chrome: $CHROME_PATH, else Chrome for Testing in ~/.cache/chrome.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
here="$root/scripts/wireframe-shots"
out="$root/web/screenshots"
port=5174
base="http://localhost:$port"
cache="${CHROME_CACHE:-$HOME/.cache/chrome}"

if [[ ! -d "$here/node_modules/puppeteer-core" ]]; then
  (cd "$here" && npm install --no-audit --no-fund --silent)
fi
chrome="${CHROME_PATH:-}"
[[ -n "$chrome" ]] || chrome="$(ls -d "$cache"/chrome/*/chrome-linux64/chrome 2>/dev/null | sort -V | tail -1 || true)"
if [[ -z "$chrome" ]]; then
  echo "Installing Chrome for Testing into $cache" >&2
  npx --yes @puppeteer/browsers install chrome@stable --path "$cache" >&2
  chrome="$(ls -d "$cache"/chrome/*/chrome-linux64/chrome | sort -V | tail -1)"
fi

server_pid=""
# The server runs in its own process group so npx and vite stop together.
cleanup() { [[ -n "$server_pid" ]] && kill -- "-$server_pid" 2>/dev/null || true; }
trap cleanup EXIT

if ! curl -s -o /dev/null "$base/"; then
  setsid bash -c 'cd "$0/web" && exec npx vite --mode fixture --port "$1" --strictPort' "$root" "$port" >/dev/null 2>&1 &
  server_pid=$!
  for _ in $(seq 1 60); do curl -s -o /dev/null "$base/" && break; sleep 0.5; done
  curl -s -o /dev/null "$base/" || { echo "fixture server did not start on $port" >&2; exit 1; }
fi

node "$here/app.mjs" "$chrome" "$base" "$out" "${1:-}"
