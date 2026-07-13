#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
URL="http://127.0.0.1:4173/digital-mixer/"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This launcher is for macOS. Use ./scripts/start-docker.sh on Windows or Linux."
  exit 1
fi

if command -v brew >/dev/null 2>&1 && brew --prefix node@22 >/dev/null 2>&1; then
  export PATH="$(brew --prefix node@22)/bin:${PATH}"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Run ./scripts/setup-macos.sh first."
  read -r -p "Press Return to close..." _
  exit 1
fi

if [[ ! -x "${ROOT}/.venv/bin/python" ]]; then
  echo "The PULSEGRID Python environment is not ready. Run ./scripts/setup-macos.sh first."
  read -r -p "Press Return to close..." _
  exit 1
fi

cd "${ROOT}"
(sleep 2; open "${URL}") &
exec node digital-mixer/server.mjs
