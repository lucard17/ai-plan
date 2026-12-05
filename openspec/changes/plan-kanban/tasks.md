## 0. Decisions
- [x] 0.1 a card is its own entity; the board's own columns; priorities: CLI/agents, the familiar Kaiten kit, filters and search, dragging, a page (maintainer, 2026-12-03)

## 1. Core (migration 004)
- [ ] 1.1 `boards`, `board_marks`, `kcards`, `kcard_marks`, `kcard_comments`, schema tests (pgschema, migrate CODE_VERSION 4)
- [ ] 1.2 core: board add/show/ls/set and columns; card add/set/move/comment/link/archive; the fold; ranks; rights (space role, flag `board`)
- [ ] 1.3 views: `boardView` with filters and search, `kcardShow`; closed spaces hide boards
- [ ] 1.4 tests "boards: …" (core, authz, refusals write nothing)

## 2. CLI and REST
- [ ] 2.1 `aiplan board …`, `aiplan card …`, REST `/api/boards`, `/api/cards`; plan.test.sh piece; docs reference/model/glossary

## 3. Page (diff review, D12)
- [ ] 3.1 the boards list and the board: columns, cards, filters, search
- [ ] 3.2 dragging (mouse and keyboard), card panel, comments; browser tests; security review
