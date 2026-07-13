#!/usr/bin/env bash
set -euo pipefail

cd /app
exec node digital-mixer/server.mjs
