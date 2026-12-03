> Code exists upstream on a branch based on the pre-Postgres code; it is ported when it lands upstream (docs/decisions.md D8).

## 0. Decisions
- [x] 0.1 an entity with rights; roles, visibility, admin
- [x] 0.2 moving a plan, the owner in a closed space, log entries for `reader`, the local base

## 1. Core (small tasks)
- [x] 1.1 `spaces`, `space_grants`, `space_marks`, `plans.space_uid`, the migration into `root`; folding of the tree and of roles
- [x] 1.2 `RIGHTS`/`ROLES` in `src/authz.mjs`, the current role, `authorize` by flags; all existing rights tests unchanged
- [x] 1.3 visibility of a closed space in all views
- [ ] 1.4 CLI `aiplan space …`, `aiplan move`, `init/plans/publish --space`; REST
- [ ] 1.5 transfer, mirror; tests "spaces: …"

## 2. UI (security review)
- [ ] 2.1 the tree and the filter in "All plans", the address in the plan header
- [ ] 2.2 the space window: roles, journal, close/open

## 3. Docs and rollout
- [x] 3.1 `docs/model.md` "Spaces and roles", `docs/reference.md` (agents.md: later)
- [ ] 3.2 a rehearsal of the migration on a copy of a production base; grants for the root admin after rollout
