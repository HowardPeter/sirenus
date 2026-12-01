#!/usr/bin/env bash
# Render the owner's wireframes (Claude Design HTML bundle, needs JavaScript)
# to docs/images/wireframes/<id>.png + <id>.md + README.md, so Kiro can read
# them without a browser. Run again after every change to the HTML.
#
# Usage: scripts/wireframe-shots.sh [input.html] [output-dir] [readme-title]
#   e.g. scripts/wireframe-shots.sh docs/images/virtual-light-phone-wireframes.html \
#          docs/images/light-phone-wireframes "Virtual light and phone wireframes"
# Chrome: $CHROME_PATH, else Chrome for Testing in ~/.cache/chrome (installed
# there on first run). Runs in the devcontainer; nothing is installed on the host.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
here="$root/scripts/wireframe-shots"
input="${1:-$root/docs/images/control-room-wireframes.html}"
out="${2:-$root/docs/images/wireframes}"
title="${3:-Control room wireframes}"
cache="${CHROME_CACHE:-$HOME/.cache/chrome}"

[[ -f "$input" ]] || { echo "input not found: $input" >&2; exit 1; }

if [[ ! -d "$here/node_modules/puppeteer-core" ]]; then
  (cd "$here" && npm install --no-audit --no-fund --silent)
fi

chrome="${CHROME_PATH:-}"
if [[ -z "$chrome" ]]; then
  chrome="$(ls -d "$cache"/chrome/*/chrome-linux64/chrome 2>/dev/null | sort -V | tail -1 || true)"
fi
if [[ -z "$chrome" ]]; then
  echo "Installing Chrome for Testing into $cache" >&2
  npx --yes @puppeteer/browsers install chrome@stable --path "$cache" >&2
  chrome="$(ls -d "$cache"/chrome/*/chrome-linux64/chrome | sort -V | tail -1)"
fi

if ! node "$here/shots.mjs" "$chrome" "$input" "$out" "$title"; then
  cat >&2 <<'EOF'
Rendering failed. If Chrome could not start, its shared libraries or fonts are missing (devcontainer only):
  sudo apt-get install -y libnspr4 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 \
    libxkbcommon0 libasound2t64 libgbm1 libxcomposite1 libxdamage1 libxrandr2 libpango-1.0-0 \
    libcairo2 fonts-liberation fonts-noto-core fonts-noto-color-emoji
EOF
  exit 1
fi
