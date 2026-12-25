---
name: ai-plan
description: Bring the aiplan record in line with this session's current work — find the stage of the work, create and start it if missing, log what was done, close it with its effect (or mark what it waits for), or say the plan is already up to date. Use on "/ai-plan", "/ai-plan <hint>", "update the plan", "record this in the plan".
---

# /ai-plan — the plan matches the work

Without an argument `/ai-plan` means: **fill in or update the plan for the work this session is doing**. The plan is
the record other people and sessions read; it should say what the work is, whether it has started, what is done and
what it waits for. The session knows that from the conversation — the plan does not, until it is written.

`aiplan` is the CLI of this repository (`bin/aiplan`). Use the connection the session already has (`PLAN_URL`,
`PLAN_ENV_FILE` or `~/.config/aiplan/env`); do not change it here.

## Steps

1. **The work.** From the conversation: what the task is, what is done (commits, PRs/MRs — sha and numbers taken from
   command output, not from memory), what remains, what it waits for. Several separate pieces of work — handle each.
2. **The plan.** Which plan holds this work: the project's own accounting rule (its `CLAUDE.md`, the work home's
   `context.md`) wins; otherwise the plan the stage is already in, or `aiplan plans`. Not clear — ask the person one
   question naming the candidates; do not guess and do not create a plan.
3. **The stage.** Look before writing: `aiplan find "<words>" [--plan P]`, `aiplan hanging --mine`,
   `aiplan show <key> --plan P`. Found — read its status and the last events.
4. **Act by the table:**

   | what the session sees | what /ai-plan does |
   | --- | --- |
   | the work is going, no stage | `aiplan add <key> <track> "<title>" <days> --plan P --note "What: … Why: … Done when: …"`, then `aiplan start <key> --plan P` |
   | the stage exists, not started | `aiplan start <key> --plan P` |
   | started, a piece is done since the last record | `aiplan log "<what was done, sha / repo!N>" --item P/<key>` |
   | the work is finished | `aiplan done <key> --plan P --effect "<what changed for whom>" [--mr repo!N]` |
   | finished, but the effect is not there yet / it waits for someone | `aiplan wait <key> --plan P --why "<what and whom it waits for>"` |
   | everything is already recorded | write nothing; say "plan is up to date: P/<key> "<title>" — <status>" |

5. **Rules.**
   - One fact — one record. Do not repeat a log line that is already there; do not invent progress.
   - `done` needs a real effect (what changed for whom). No effect yet — `wait` with the reason, not `done`.
   - A stage that names a check (`--check`) does not close on `done` — it reports; acceptance is the checker's.
   - Structure (`add`, tracks) — only where the session has the right; a refusal is reported to the person, not worked around.
   - Someone else's work is not recorded under this session.
6. **Report** — one line to the person: what was written (`P/<key> "<title>"` — the command and the new status), or
   "plan is up to date". A stage key is always given with its title.

## With an argument

The argument is a hint that narrows or overrides step 4, for example:
- `/ai-plan close` — finish the current stage (`done` with the effect, or `wait` if there is none);
- `/ai-plan stage P/<key>` — the work belongs to this stage; use it instead of searching;
- `/ai-plan wait <reason>` — the work waits for something;
- `/ai-plan <text>` — what to record, in the person's words.
