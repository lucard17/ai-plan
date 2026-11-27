# Port map

Every file of the working version (upstream, private) and where it goes. **core** — ported with cleanup; **generic** —
ported, product binding replaced by the general interface; **docs** — becomes documentation; **dropped** — not ported
(reason given). Lines — upstream size at the freeze point `d1e2995` (2026-11-27, D8). ✅ — ported, tests green, mutation checked.

**Status 2026-11-28:** all code, tests and docs below are ported ✅. `bash test/run.sh` is green: node suites, and the CLI
regression with the page checks (2548 checks, the same count as upstream, which also had 1 SKIP for the dropped old-code
scenario). A mutation per module is caught (core, authz, pgsync, migrate, schema, tz, and the CLI-level
modules shared, remote, session, kaiten, the host bridge). Left from D10: splitting `test/plan.test.sh` by area.

## Code (`bin/plan.d/` upstream → `src/` here)

| Upstream | Lines | Target | Notes |
| --- | ---: | --- | --- |
| `plan` (bash shim) | 4 | core | `bin/aiplan` (D2) |
| `plan.d/pgsync.mjs` | 344 | core | synchronous Postgres adapter over a worker thread |
| `plan.d/migrate.mjs` | 132 | core | `aiplan migrate`, `checkSchema`, `PLAN_MIGRATE=auto` |
| `plan.d/migrations/001–005` | 391 | generic | one baseline `001_base.sql` = schema after 005, the product-named user id column → `account_id` (D5, D9) |
| `plan.d/authz.mjs` | 95 | generic | admin role = `admin` only (D5) |
| `plan.d/session.mjs` | 47 | core | agent name from the Claude Code session title |
| `plan.d/core.mjs` | 6939 | core, generic | the whole model; `todayMsk` → `PLAN_TZ` (D4); account ids opaque (D5); MR URL without default (D7); `migrate-identity` maps people to gateway accounts |
| `plan.d/plan.mjs` | 2520 | core | CLI + local `serve` |
| `plan.d/shared.mjs` | 714 | generic | `serve --shared`: the gateway interface (D5), bridge key, access list |
| `plan.d/remote.mjs` | 198 | generic | product login → bearer token `PLAN_TOKEN` / token file (D5); `PLAN_URL` from env or `${XDG_CONFIG_HOME}/aiplan/env` |
| `plan.d/kaiten.mjs` | 170 | generic | no default API address (D7) |
| `plan.d/ui/route.mjs` | 86 | core | routes shared by server and page |
| `plan.d/ui/frame.js` | 739 | core | frame, shared UI; colors → CSS variables (D6) |
| `plan.d/ui/gantt.js` | 674 | core | Gantt canvas; colors → CSS variables (D6) |
| `plan.d/ui/panel.js` | 594 | core | stage panel |
| `plan.d/ui/lists.js` | 1072 | core | Hanging, Done, Feed, Questions, Pilots, Goals |
| `plan.d/ui/shell.js` | 82 | generic | host bridge, protocol documented in `docs/embedding.md` (D6) |
| `plan.d/ui/vendor/*` | 5.5 MB | core | unchanged (D3) |
| `plan.d/vendor/postgres` | 116 KB | core | unchanged (D3) |
| `plan.d/example/*` | — | core | example data for `import` |
| `plan.d/tools/sqlite-to-pg.mjs`, `db-inventory.mjs` | — | dropped | upstream's SQLite → Postgres move (D9) |
| `plan-key-title` (python) | 192 | open | Claude Code Stop hook — see decisions, Open |

## Deployment

| Upstream | Target | Notes |
| --- | --- | --- |
| `plan.d/Dockerfile` | generic | public base image, regression stage kept (D13) |
| `plan.d/deploy/compose.yml` | generic | example `plan` + `plan-db`, no external networks |
| `plan.d/deploy/plan-pg-backup.{sh,service,timer}` | generic | host `pg_dump` backup example |
| `plan.d/deploy/README.md` | docs | `docs/install.md` |
| `plan.d/deploy/switch-to-pg.sh` | dropped | SQLite move (D9) |
| CI job `plan-image` | dropped | GitHub Actions later (D13) |

## Tests

| Upstream | Lines | Target | Notes |
| --- | ---: | --- | --- |
| `plan.test.sh` | 4035 | `test/cli/*.sh` | split by area, strings in English (D10) |
| `plan.test.d/*` | ~2.5k | `test/cli/lib/`, `test/browser/` | helpers: tmp Postgres DBs, clock, gate, CSP check, headless Chrome |
| `plan.core.test.mjs` | 3447 | `test/core.test.mjs` | |
| `plan.authz.test.mjs` | 156 | `test/authz.test.mjs` | |
| `plan.pgsync.test.mjs` | 251 | `test/pgsync.test.mjs` | |
| `plan.pgschema.test.mjs` | 116 | `test/schema.test.mjs` | |
| `plan.pgmigrate.test.mjs` | 300 | `test/migrate.test.mjs` | the migrate runner: versions, additive, races (the old-code-through-git scenario lived in the bash suite, dropped by D9) |
| `plan.pgcopy.test.mjs` | 461 | dropped | SQLite copy (D9) |
| `plan-key-title.test.sh` | 69 | with the hook | |

## Docs

| Upstream | Target | Notes |
| --- | --- | --- |
| `plan.d/MODEL.md` | `docs/model.md` | why it works this way |
| `plan.d/README.md` | `docs/reference.md` | commands, env, screens; reports examples with generic data |
| `plan.d/CLAUDE.md` | `docs/agents.md` | protocol for agent sessions; workspace-specific rules (temp homes, team plans) generalised |
| `openspec/changes/plan-postgres` | folded into `docs/model.md` | landed upstream |
| `openspec/changes/plan-cards` | folded into `docs/model.md` ("Cards") | landed upstream |
| `ui/vendor/README.md` | core | translated |

## Order

1. Base: package layout, `bin/aiplan`, vendor, baseline migration, `pgsync`, `migrate`, test Postgres — with their tests.
2. `authz`, `session`, then `core` (by sections: storage, calendar, roll-up, writes, views, questions, pilots, goals, cards,
   access, feed, reports) with `core.test`.
3. CLI `plan.mjs` with the CLI regression.
4. `shared`, `remote`, `kaiten` with their CLI suites.
5. UI with the browser checks; colors → variables.
6. Docs, Dockerfile, compose, install guide (`docs/install-mattermost.md` from `poc/mm-embed`).
