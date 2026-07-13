#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker was not found. Install Docker Desktop from https://www.docker.com/products/docker-desktop/"
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose is not available. Update Docker Desktop and try again."
  exit 1
fi

cd "${ROOT}"
echo "PULSEGRID will be available at http://127.0.0.1:4173/digital-mixer/"
docker compose up --build
