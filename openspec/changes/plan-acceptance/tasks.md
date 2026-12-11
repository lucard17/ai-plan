# Tasks

- [ ] 1. Migration `010_acceptance.sql` (items columns `check_kind`, `checker`, `checker_uid`, `check_set_at`), CODE_VERSION 10; tests `pgschema`, `migrate`.
- [ ] 2. Core: structure fields on `add`/`set`; events `accept`/`reject`; the status fold of design.md; rights; hanging `check` row,
      "For me"; reports count `reported`/`verified`; tests in `core.test.mjs` (fold, rights incl. assignee refused, unchanged plans).
- [ ] 3. CLI `accept`/`reject`, `--check`/`--checker` on `add`/`set`; REST event bodies; `export`/`import`/`sync`; `plan.test.sh`.
- [ ] 4. Page: status chip, evidence in the stage panel, "accepted by"; browser test.
- [ ] 5. Docs: `docs/model.md`, `docs/reference.md`, glossary.
