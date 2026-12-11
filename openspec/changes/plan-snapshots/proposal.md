# Named plan snapshots and their difference

## Why

A plan's structure (stages, durations, "waits", tracks) is edited in place; only events and records are journals. So "what did the plan
look like at the start, and what does it look like now" cannot be answered: the baseline keeps only the dates of one reference version,
and a "rows at time T" read would mix today's structure with yesterday's facts. People and agents need to fix the plan as it is at a
moment, under a name, many times, and compare any two such moments or a moment with now.

## What changes

- `snap <plan>[,<plan>…] "<name>" [--why "…"]` — a named, immutable snapshot of each listed plan at this moment: its structure
  (tracks, stages with their uids, durations, who, "waits", "not before") and the computed rows (start, end, slack, critical, status).
  Several plans in one command make one snapshot per plan with the same name and moment; a snapshot always belongs to one plan.
- Cross-plan links are kept as their nature: the stage waits for `<other plan uid>/<stage uid>` (with the address at the moment), not a
  copy of the other plan. A picture across plans is assembled later from the plans' own snapshots.
- `snap ls <plan>`, `snap show <plan> "<name>"` (the Gantt rows of the snapshot), `snap diff <plan> "<a>" ["<b>"|now]`: stages added,
  removed, renamed; duration, who, track and links changed; start and end moved by N working days; status changes.
- REST: `GET /api/plans/<plan>/snaps`, `GET …/snaps/<name>`, `GET …/snaps/diff?a=&b=`, `POST …/snaps`.
- The baseline stays as it is: slip is still counted from it; a snapshot moves nothing.

## Out of scope

- Reconstructing the plan at an arbitrary past moment (`rows?at=`): only what was snapped is reproduced exactly.
- One snapshot object over several plans.
- Page UI (a later change); deleting or renaming a snapshot (a name is unique per plan, forever).
