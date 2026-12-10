# Tasks

- [x] 1. Migration `006_ext_refs.sql`, CODE_VERSION 6, schema and migration tests (`pgschema`, `migrate`).
- [x] 2. Core: `refFind`, `refAdd`, `refList`; `ref` option in `initPlan`, `addItemTx`, K-card creation; `existed: true`; tests in `core.test.mjs`.
- [x] 3. CLI `plan ref …`, `--ref` on `init`, `add`, `kcard add`; REST `/api/refs`, `ref` in creation bodies; `plan.test.sh`.
- [x] 4. `export` / `sync` carry references; docs: `docs/reference.md`, `docs/model.md`.
