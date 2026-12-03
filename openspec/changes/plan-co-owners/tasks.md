# Tasks

- [x] 1. Migration `002_co_owners.sql`, schema version 2, a schema test for 001 → 002.
- [x] 2. `coOwners(plan)` in `planRow`, `isPlanOwner` in `authz.mjs`; replace the owner checks (list in design.md).
- [x] 3. Core: `owner add|rm|list` with journal entries, reason required, rights as designed.
- [x] 4. CLI `aiplan owner …` and REST `/api/plans/<plan>/owners`; reference.md.
- [ ] 5. Page: owner and co-owners in the plan header, "+" for those who may grant (UI change: reviewed diff, D12).
- [x] 6. Tests: authz table, two-account CLI epic, mutation of `isPlanOwner`; model.md, glossary.md.
