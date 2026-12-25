# ai-plan

A work tracker for people and AI agents. A plan holds tracks and stages with durations in working days, dependencies, a
milestone and a baseline. Stage events, log entries, questions, pilots and goals go into **append-only journals**, and each
record carries its author: a person, or an agent acting for a person. Status, forecast dates, slack and the critical path are
computed from those journals. The page draws a large Gantt chart and the screens For me (the first page), Hanging, Done, Feed, Questions, Pilots,
Goals and kanban Boards. It is built to live **inside Mattermost**, next to [ai-most](https://github.com/lucard17/ai-most), the bridge between
Claude Code sessions and Mattermost.

**Status:** being ported from the author's working version, which a team has used daily since November 2026. The code, the
CLI, the shared service and the page are ported, and the whole regression is green. The page inside Mattermost is proven
(`poc/mm-embed`); the production plugin is next ([docs/design-mattermost.md](docs/design-mattermost.md)). See
[docs/port-map.md](docs/port-map.md).

## How the pieces fit

```
aiplan CLI ─┬─► local base (Postgres, PLAN_DB)                 personal plans, drafts, mirrors
            └─► PLAN_URL ─► gateway ─► aiplan serve --shared ─► Postgres      team plans
                           (Mattermost plugin, SSO proxy …: sets x-acting-*)
browser ─► host app (Mattermost) ─► iframe /ui/… ─► the same shared service
```

- One plan lives in exactly one place, and a command goes where the plan is.
- The shared service trusts only its gateway ([docs/gateway.md](docs/gateway.md)).
- The page is embedded by a host app through a small protocol ([docs/embedding.md](docs/embedding.md)). It takes the host's theme.

## Quick start (local base)

Needs Node.js 22 or newer and a Postgres 16 you can create a database in.

```bash
createdb plan
export PLAN_DB=postgres://localhost:5432/plan PLAN_PG_URL=$PLAN_DB PLAN_TZ=Europe/Berlin
bin/aiplan migrate
bin/aiplan import src/example/plan.json --plan demo --events src/example/events.jsonl
bin/aiplan ls --plan demo
bin/aiplan serve            # http://127.0.0.1:7400
```

## Shared service

`docker build -t ai-plan .` builds the image. The regression runs inside the build. For the service and its Postgres, see
[deploy/compose.yml](deploy/compose.yml), and for the Mattermost setup step by step, see
[docs/install-mattermost.md](docs/install-mattermost.md).

## Claude Code plugin

The repository is also a Claude Code plugin with the `/ai-plan` skill: a session brings the plan in line with its
current work (finds or creates the stage, starts it, logs progress, closes it with its effect, or says the plan is up
to date). Install: `/plugin marketplace add lucard17/ai-plan`, then `/plugin install ai-plan@ai-plan`. The skill is
[skills/ai-plan/SKILL.md](skills/ai-plan/SKILL.md).

## Docs

| Doc | What |
| --- | --- |
| [docs/reference.md](docs/reference.md) | commands, environment, screens |
| [docs/model.md](docs/model.md) | why the model works this way |
| [docs/agents.md](docs/agents.md) | how an agent session keeps its plan |
| [docs/gateway.md](docs/gateway.md), [docs/embedding.md](docs/embedding.md) | the trust boundary and the host page protocol |
| [docs/decisions.md](docs/decisions.md), [docs/glossary.md](docs/glossary.md) | decisions of the port, the vocabulary |

## Development

```bash
eval "$(test/pg/up.sh)"          # disposable Postgres on 127.0.0.1:55440 (Docker)
bash test/run.sh                 # all suites; page checks need Chrome, SKIP without it
```

UI and vendor changes are merged only after a security review of the diff (D12): the page runs on the host's origin.

## License

MIT
