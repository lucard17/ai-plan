#!/usr/bin/env bash
# Start the disposable test Postgres and print the PLAN_TEST_PG_URL to export.
set -euo pipefail
cd "$(dirname "$0")"
docker compose up -d --wait >&2
echo "export PLAN_TEST_PG_URL=postgres://postgres:aiplan-test@127.0.0.1:${AIPLAN_TEST_PG_PORT:-55440}/postgres"
