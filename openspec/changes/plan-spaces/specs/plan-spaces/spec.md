# plan-spaces

## ADDED Requirements

### Requirement: Spaces — a tree with addresses, existing plans in the root
#### Scenario: Migration
- **WHEN** new code opens a base without spaces
- **THEN** there is `root`, all plans (except drafts) are in `root`, rights and views are as before the migration

### Requirement: Roles and inheritance
#### Scenario: A PM changes someone else's plan in the subtree
- **WHEN** an account has the role `PM` in `root/team`, and plan `x` in `root/team/back` belongs to someone else
- **THEN** `aiplan add x/…` passes; in `root/other` it is refused with "no rights: add in plan x is for the owner or a PM"

#### Scenario: reader
- **WHEN** an account has the role `reader` in a space
- **THEN** it sees plans, writes log entries and questions; events — 403

#### Scenario: No role in an open space
- **WHEN** an account has no roles and the space is open
- **THEN** its rights are as today (`DEV`)

#### Scenario: The strongest on the path
- **WHEN** `reader` in `root/team`, `PM` in `root/team/back`
- **THEN** in `root/team/back/api` the role `PM` applies

### Requirement: A closed space
#### Scenario: Invisible without a role
- **WHEN** an `admin` closed `root/team/hr`, and the account has no role there or above
- **THEN** the space and its plans are a 404 in all views (plans, Hanging, Feed, Gantt, search)

### Requirement: Admin of the root
#### Scenario: A root grant or the gateway role admin
- **WHEN** an account has a grant `admin` in `root` or the gateway role `admin`
- **THEN** it may do anything in any space

### Requirement: Journals of roles and of the space
#### Scenario: Grants and revocations are visible
- **WHEN** a role was granted and revoked, and the space was closed
- **THEN** `aiplan space show` shows who, when and why; the journals are append-only
