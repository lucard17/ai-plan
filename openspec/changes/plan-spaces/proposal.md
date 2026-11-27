# Spaces above plans

Groundwork for the kanban change (`plan-kanban`: boards belong to a space; the "edit history" right).

## Why

Today rights have one level: a plan's structure is changed by its owner, everything else by anyone who can see the plan; only
drafts are private. There is no place above a plan (a team's work and someone's personal plans are one heap, and an area is just
a text label), no role of a lead (PM) who changes other people's plans of the team and their history, and no way to close a group
of plans from everyone else.

## What changes

- **A space** is a node of a tree with an address `root/team/…`: an owner, a title, a visibility, people's roles. The root is
  `root`; all existing plans move into it, and nothing in their rights or visibility changes.
- **Five roles, modelled on Kaiten's:**
  - `reader` — sees, writes log entries and asks questions;
  - `DEV` — plus stage events, own plans, moving cards;
  - `PM` — plus the structure of any plan in the subtree, "edit history" (fixes of events and of moves), boards;
  - `writer` — plus subspaces;
  - `admin` — plus granting roles, closing and removing the space.
- **Inheritance downwards:** a role in a space applies to the whole subtree; the strongest role on the path to the root applies.
- **Visibility:** a space is open by default — an account without a role in it acts as `DEV` (as today); an `admin` may close it —
  then the space and its plans are seen only by people with a role in it or above (the invisible is a 404, as with a private plan).
- **Admin of the root** — accounts granted `admin` in `root` and accounts with the gateway role `admin`. A subspace is created by a
  `writer` or `admin` of the parent.
- **A plan owner** keeps their rights (the structure of their own plan); a `PM` of the subtree is a second way.
- **Extensible:** a right is a separate flag, a role is a set of flags, a grant stores the role's name. A new role or another set
  is an edit of the role table in the code (later, a table of its own), not of the model or of the grants already given.
- CLI `aiplan space …`, REST, a tree in the "All plans" window, a filter by space.

## Decided

1. **Moving a plan between spaces** — a `PM` of both spaces, or the plan owner with a role ≥ `DEV` in the target.
2. **A closed space** — the owner always sees and changes their own plan, even without a role in the space.
3. **`reader`** writes log entries and asks questions (like comments in Kaiten).
4. **Local base** — the same tree (root `root`), rights are not checked; `publish --space` (default `root`).

## Out of scope

- Boards — `plan-kanban`. Custom roles (a role editor) — later.
- **Granting roles to groups** — the next step after people: the grant model (`space_grants.person_uid`) is extended with a
  "group" subject without changing its meaning.
- Rights on the directories (people, calendar) — as today.
