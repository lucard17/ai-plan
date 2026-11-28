#!/usr/bin/env bash
# All suites: node suites (core, authz, pgsync, schema) and the CLI regression (with the page checks in a local Chrome).
# Needs PLAN_TEST_PG_URL (a Postgres where the suites may create and drop plan_* databases): eval "$(test/pg/up.sh)".
set -u
here="$(cd "$(dirname "$0")" && pwd)"
: "${PLAN_TEST_PG_URL:?PLAN_TEST_PG_URL=postgres://…/postgres — for example eval \"\$(test/pg/up.sh)\"}"
export NODE_NO_WARNINGS=1 PLAN_URL=""
unset CLAUDECODE CLAUDE_CODE_SESSION_ID PLAN_TOKEN PLAN_AGENT PLAN_VIA PLAN_ENV_FILE PLAN_CMD PLAN_PUBLIC_URL PLAN_DB
fail=0
for t in authz pgsync pgschema migrate core; do
    if node "$here/$t.test.mjs" > "${TMPDIR:-/tmp}/aiplan-$t.log" 2>&1; then echo "ok   $t.test.mjs"; else echo "FAIL $t.test.mjs — ${TMPDIR:-/tmp}/aiplan-$t.log"; tail -20 "${TMPDIR:-/tmp}/aiplan-$t.log"; fail=1; fi
done
bash "$here/plan.test.sh" || fail=1
exit $fail
