# Design — spaces

## Data (migrations add only new tables and columns)

- `spaces (uid pk, key, parent_uid, title, note, visibility check in ('open','closed') default 'open', owner_user_id, created_at,
  removed_at, removed_key)` — the key is unique among living siblings; the address is the keys from the root joined by `/`. The
  root is `root` (parent null).
- `space_grants (id, uid unique, space_uid, person_uid, role, ev check in ('grant','revoke'), why, at, recorded_at, actor_user_id, via,
  actor_agent)` — the journal of role grants, append-only; a person's current role in a space is the last entry.
- `space_marks (id, uid unique, space_uid, ev check in ('close','open','rename','move','remove'), value, why, at, recorded_at, …)` — the
  journal of changes of a space (visibility, name, parent, removal): "who closed it and why" is visible.
- `plans.space_uid` — a reference; the migration creates `root` and puts all plans into it (except drafts — they take the space of
  their source).

## Rights

- `RIGHTS` — flags: `read`, `log`, `ask`, `event`, `plan-create`, `card-move`, `structure`, `history`, `board`, `subspace`, `grant`,
  `space-admin`. `ROLES` — `reader ⊂ DEV ⊂ PM ⊂ writer ⊂ admin` as sets of flags (one table in `src/authz.mjs`).
- The actor's current role in a space: the maximum along the path to the root from `space_grants`; plus `admin` in `root` for the
  gateway role `admin`; in an open space without a role — `DEV`. An agent has its owner's role.
- `authorize(actor, cmd, plan, ctx)` takes the role from the plan's space: `STRUCT_CMDS` — the plan owner or `structure`; events —
  `event`; `log` — `log`; `ask` — `ask`; an answer to a question — the addressee, the plan owner or `PM`; `fix-event` (fixes) — the
  author, the plan owner or `history`. New space commands — by their own flags.
- Visibility: a plan is visible if its space is visible (open, or the actor has a role on the path) or the actor is the plan owner,
  and the plan itself is not someone else's private plan. The invisible is a 404.
- Moving a plan (`aiplan move`) — a `PM` of the source and of the target, or the plan owner with a role ≥ `DEV` in the target.
  Locally, rights are not checked.
- A cache of current roles per request (the tree is small): a walk along the path, not over all grants.

## Views and commands

- CLI: `aiplan space ls [<address>]`, `aiplan space add <address> --title …`, `aiplan space show <address>` (roles, plans, journal),
  `aiplan space grant <address> <person> <role> --why`, `revoke`, `close|open|rename|move|rm`, `aiplan move <plan> <address>`;
  `init --space`; `plans --space <address>`; `publish --space`.
- REST `/api/spaces…`; plan responses carry `space` (the address) and `can` by flags.
- UI: a tree of spaces in "All plans", a filter, the address in the plan header; managing roles — the space window (a UI group,
  after a security review).

## Transfer, mirror

- `export` carries the space address (text); `import`/`publish` — into `--space`, or by the address if it exists and the actor has
  `plan-create` there.
- A mirror keeps the source's space address as text for display; a mirror's rights are as today (a read-only copy).

## Risks

- A regression of rights: every existing rights test must pass unchanged (all plans in the open `root`, no roles → `DEV` = today).
- Closing a space hides plans from dependencies too: links between plans (`after`) through a closed space behave as with a private
  plan (`reachable`).
