# Decisions

Decisions taken before any code was moved. Each entry says what was decided, why, and what it rules out.

## D1. Open source under MIT, history starts fresh — 2026-11-28

ai-plan is the author's own work tracker. It was written from 2026-11-03 and used in production by a team. It is
published as the original, and the team keeps a fork.

- License: **MIT**, the same as ai-most.
- The public history starts fresh. No internal hostnames, people, accounts, data, or company-specific logic go into code,
  docs or history.

## D2. Name `ai-plan`, command `aiplan`, environment stays `PLAN_*` — 2026-11-28

The repository is `ai-plan`, next to `ai-most`. The command is `aiplan`, because `plan` is too generic for a `PATH`.
The upstream command `plan` becomes a one-line alias that people may add themselves.

Environment variables keep the upstream `PLAN_*` names (`PLAN_DB`, `PLAN_URL`, `PLAN_SERVICE_KEY`, …). They are already
namespaced, the team's fork switches over without renaming its units, and the port stays "as is".

Rejected: `AIPLAN_*`. ai-most renamed `CHAT_*`, but `CHAT_` was a real collision risk and `PLAN_` with these suffixes is not.

## D3. Language and runtime: Node.js, no install-time dependencies — 2026-11-28

The code is ported with cleanup, not rewritten.
- Node.js ≥ 22 ES modules, the same as upstream. Upstream production runs 22.14, and development here runs 24.
- No npm dependencies at install time. The Postgres driver (`postgres` 3.4.9, Unlicense) stays vendored in `vendor/postgres`,
  unchanged. The page's libraries (marked, DOMPurify, mermaid) stay vendored in `ui/vendor`, unchanged, with versions and
  checksums in `ui/vendor/README.md`.
- No bundler. The page is still glued from `ui/*.js` by `renderPage`.

Rejected: TypeScript or a bundler. Either would be a rewrite of 14k lines, which this port is not.

## D4. Text is English; the vocabulary is fixed in a glossary — 2026-11-28

All upstream messages, page labels, docs and comments are Russian. In the port every user-visible string is translated, and
the terms are fixed once in [glossary.md](glossary.md), so that the CLI, the page and the docs say the same thing.

Message *structure* stays as upstream: the same exit codes, the same fields, and the same order of lines. Tests compare the
English strings.

Locale-specific behaviour becomes a setting:
- The day boundary and "today" were Moscow time. They are now `PLAN_TZ`, an IANA zone with default `UTC`. Upstream's
  behaviour is `PLAN_TZ=Europe/Moscow`.
- Dates in texts stay ISO (`YYYY-MM-DD`). Weekday names and month names come from `Intl` in English.

## D5. Identity comes from a trusted gateway; accounts are opaque strings — 2026-11-28

Upstream sat behind one product's login gateway. That gateway checked the session, stripped incoming identity headers, and
set its own. The shared service trusted only requests that carried the service key. The port keeps this exact contract as
**the gateway interface** ([gateway.md](gateway.md)):

| Header | Meaning |
| --- | --- |
| `x-service-key` | the shared secret `PLAN_SERVICE_KEY`, 32 characters or more |
| `x-acting-user-id` | account id, opaque, `[\w-]{1,64}` |
| `x-acting-user-name`, `x-acting-user-email` | for the people directory |
| `x-acting-roles` | comma list; `admin` grants admin rights |
| `x-plan-via`, `x-plan-agent` | the client's own headers, which the gateway passes through as is |

This port changes the following:
- Account ids are opaque strings, not positive integers. The product-named user id column of `people` becomes `people.account_id`. The
  access list (`access_grants`) takes ids of the same form. With integer ids, Mattermost user ids, which are 26 characters,
  could not be granted.
- Only `admin` is an admin role. The product-specific `super_admin` is dropped.
- The CLI's login through the product gateway (an email and a password posted to its login route) is replaced with a bearer
  token. That token is `PLAN_TOKEN` or the file `${XDG_CONFIG_HOME}/aiplan/token`, mode 0600. With Mattermost as the gateway,
  the token is a Mattermost personal access token, and the plugin resolves the user from it. Direct key mode
  (`PLAN_SERVICE_KEY` + `PLAN_REMOTE_ACTOR`) stays for development and tests.
- The chat bridge (`PLAN_BRIDGE_KEY`: answers to questions from a chat, identity from the person's email) stays. It is the
  answer sink of ai-most.

The Mattermost plugin is the reference gateway. It came out of `poc/mm-embed`, and its design is the next step after the port.

## D6. Embedding: a host bridge with a documented protocol — 2026-11-28

Upstream's page ran in a tab of a product web app. `ui/shell.js` spoke that app's guest protocol (hello, context, ready,
route.changed, navigate.to). The page also asked its parent for a bearer token with `tool-token-request` and `tool-token`.
The port keeps both protocols unchanged and documents them in [embedding.md](embedding.md). The product names go, and the
page stays unaware of what hosts it. The Mattermost plugin is the first host.

Theme: the page draws only from CSS variables. On a light theme, upstream's ~190 color literals in `ui/*.js` left the
navigation column dark, as `poc/mm-embed` found. Routing those colors through the variables is the one UI change the port
allows. Without it the host's theme cannot be inherited, and inheriting it was one of the gate's conditions.

## D7. Kaiten cards stay, with no default server — 2026-11-28

The card adapter (`kaiten.mjs`, a card mirror, a webhook, and a back link written by the person with their own key) is
generic Kaiten API. It stays in the open repository as a built-in adapter. The upstream default API address belonged to one
company, so the port has no default. `PLAN_KAITEN_URL` is required to use cards, and without it the card commands refuse with
a hint. Merge request links work the same way: the template `PLAN_MR_URL` has no default, and without it a merge request is
printed as `repo!N` without a link.

## D8. Freeze point and upstream flow — 2026-11-28

The port starts from upstream `main` at `d1e2995` (2026-11-27), the last change under the tool's directory. Unmerged
upstream branches (`spaces`, roles in a space; `kanban`, specs only) are ported after main, each as its own change.
Upstream changes that land later are ported by hand, until the team's fork switches over.

## D9. One schema baseline; the SQLite past is not ported — 2026-11-28

Upstream has five migrations and a set of tools for its move from SQLite to Postgres: a copy tool, an inventory, a switch
script, and tests that migrate from old code through git. A new installation has no such past. The port therefore starts
from **one baseline migration** `001_base.sql`, which is the upstream schema after `005` with `account_id` (D5). `plan
migrate`, the schema version check and `PLAN_MIGRATE=auto` stay. Later migrations are numbered from `002`.

Rejected: porting 001–005 as they are. They only replay upstream history, and they carry the product's column name.

## D10. Tests: the upstream suites are the oracle, ported as suites — 2026-11-28

Upstream has 4k lines of CLI regression in bash, 3.4k lines of core tests in node, and suites for rights, the Postgres
adapter and the schema, plus 2k lines of headless-browser checks of the page. They are ported **as suites** and keep their
structure, with expected strings in English (D4):
- `test/cli/*.sh` holds the bash regression, split by area. The upstream file is one script of 4k lines.
- `test/*.test.mjs` holds the core, authz, pgsync and schema tests on `node:test`.
- `test/browser/` holds the page checks, which run in a local Chrome and SKIP without one.
- Postgres for tests comes from a disposable container (`test/pg/compose.yaml`, tmpfs, 127.0.0.1) or from any server given
  in `PLAN_TEST_PG_URL`.

Before a module counts as ported, the upstream suite's cases for that module pass against the port. Every module's tests are
also checked against a mutation: when the code is broken, a test must fail.

Rejected: rewriting the bash regression in node, as ai-most rewrote its shell tests in Python. Here the bash suite exercises
the real CLI end to end and is the larger part of the oracle. Rewriting it would trade proven checks for new ones.

## D11. Behaviour is documented in the model and the reference; OpenSpec is for changes — 2026-11-28

Upstream has no capability specs. Its behaviour lives in `MODEL.md` (why it works this way), `README.md` (commands, screens,
environment) and `CLAUDE.md` (the agent protocol). They become `docs/model.md`, `docs/reference.md` and `docs/agents.md`.
The two landed upstream changes (Postgres, cards) are folded into those docs. OpenSpec is set up for what comes next: spaces,
kanban, and the Mattermost gateway.

## D12. UI and vendor changes need a reviewed diff — 2026-11-28

This upstream rule is kept as a contributing rule. The page runs on the host's origin without a sandbox, and any participant
can write markdown. So any change to `ui/*.js`, `ui/vendor/`, `renderPage`, `cspOf` or a server's HTML responses is merged only
after a security review of the diff (DOMPurify, CSP, the token bridge). A green test run is not enough. The CSP is never
loosened for a library or a feature.

## D13. Deployment: container image and compose, host backup by timer — 2026-11-28

The port keeps the image (two stages, the regression runs inside the build), `/healthz`, stop on SIGTERM, and a `pg_dump`
backup timer on the host. All of these become generic: a public base image `node:22-alpine`, no registry, no network names, an
example compose with `plan` and `plan-db`. CI: GitHub Actions later; upstream's CI job is not ported.

## D14. Colors are #hex only — 2026-11-28

A track's or a person's color goes into the page's style attributes. The REST routes already accepted only `#hex`, but the
local CLI, the import and a mirror wrote any string, so `red;background:url(…)` could restyle the page for every viewer or
make it fetch an outside address (script cannot run: the CSP forbids it). The core now refuses a non-hex color on every write
path, and a row written before the check is shown with the default color. This is a deviation from "port as is" for the
safety of a public repo; upstream is told the same.

## D15. Questions in Mattermost: ai-most posts, the plugin takes the answer — 2026-11-28

The question post comes from the asking role's bot through ai-most (one way of asking). Its buttons call the aiplan plugin,
which writes the answer as the person who pressed. Delivery in the first version: the DM and the `/plan` slash command. See
[design-mattermost.md](design-mattermost.md).

## D16. Personal settings live in Mattermost's Plugin preferences — 2026-11-30

aiplan's own Settings entry, inside Mattermost, is a section under Settings → Plugin preferences: theme (follow Mattermost or
aiplan's own dark one), language (as in Mattermost, English, Russian), who you are in aiplan, and a CLI token button with
revoke. Mattermost keeps the choices as the person's preferences, so no settings table is added to aiplan. The Gantt chart
has no zoom yet, so a default zoom is left for later. The aiplan admin list stays in the System Console for now.

## Open

- The tracker key enforcer (`plan-key-title`, a Claude Code Stop hook that appends titles to bare keys) is a harness piece.
  It belongs with ai-most's Claude Code plugin or here as an optional hook. To be decided when the agent protocol doc is ported.
