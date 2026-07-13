#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This setup script is for macOS. Use ./scripts/start-docker.sh on Windows or Linux."
  exit 1
fi

if ! command -v brew >/dev/null 2>&1; then
  echo "Homebrew is required. Install it from https://brew.sh and run this script again."
  exit 1
fi

packages=(node@22 python@3.11 ffmpeg rubberband uv)
for package in "${packages[@]}"; do
  if ! brew list --versions "${package}" >/dev/null 2>&1; then
    echo "Installing ${package}..."
    brew install "${package}"
  fi
done

export PATH="$(brew --prefix node@22)/bin:${PATH}"
python_bin="$(brew --prefix python@3.11)/bin/python3.11"

cd "${ROOT}"
uv sync --frozen --python "${python_bin}"

echo
echo "PULSEGRID setup is complete."
echo "Start it with: ./scripts/start-macos.command"
