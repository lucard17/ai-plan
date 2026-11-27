## ADDED Requirements

### Requirement: A column is a substatus inside a base status
A board column SHALL belong to one base status; Gantt, Hanging and reports SHALL NOT depend on columns.

#### Scenario: a move inside a status
- **WHEN** a stage in progress is moved from "in progress" to "review" (both — progress)
- **THEN** only the change of column on this board is recorded, there are no stage events

#### Scenario: a move across a status boundary
- **WHEN** a stage in "review" is moved to "done" with the effect "pilot accepted"
- **THEN** the event `done --effect` is recorded, and the stage is in "done" on the board; without an effect — refused

#### Scenario: the status changed past the board
- **WHEN** a stage is in "review" on board A, and `deployed` is recorded from the CLI
- **THEN** on board A the stage is in the default column of "deployed"

#### Scenario: several boards
- **WHEN** a stage stands on a team board in "review" and on a personal board in "today" (both — progress)
- **THEN** each board shows its own column
