#!/usr/bin/env bash
# Stop the disposable test Postgres; its data is in tmpfs and goes with it.
set -euo pipefail
cd "$(dirname "$0")"
docker compose down -v
