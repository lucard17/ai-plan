#!/usr/bin/env bash
# Stop the proof stand and wipe its data (everything lives in tmpfs).
set -euo pipefail
cd "$(dirname "$0")"
docker compose -p aiplan-poc down -v --remove-orphans
