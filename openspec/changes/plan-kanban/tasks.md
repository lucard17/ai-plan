> No code yet, upstream or here: this change is specs only.

## 0. Decisions (together with spaces)
- [ ] 0.1 the open questions of proposal.md — together with the spaces model

## 1. Core, CLI, REST
- [ ] 1.1 `boards`, `board_marks`, `board_moves`; folding of columns and scope
- [ ] 1.1a `board_move_fixes`, the fold with fixes, the card history; builds on `fix-event`
- [ ] 1.2 computing a stage's column (falling back to the default column when the status changes past the board)
- [ ] 1.3 `aiplan board add|set|move|ls|show`, REST, rights (from the space and the stage event)
- [ ] 1.4 tests

## 2. The "Boards" window
- [ ] 2.1 columns, cards, filters, dragging (mouse and keyboard), the effect form
- [ ] 2.2 browser tests, security review
