# External references: find a plan, stage or card by the id of the thing outside that it came from

## Why

An agent that turns a chat thread into a plan (or a stage, or a board card) must be able to retry safely. Today, if it creates
the plan and crashes before it stores the back link, a retry creates a second plan: there is no way to ask "is there already a plan
for this thread?". The Kaiten card mirror solves this for its own cards (`cards (source, ext_id)` unique), but nothing general exists.

## What changes

- A new append-only journal `ext_refs`: `(kind, ext_id) → target` where the target is a plan, a stage or a K-card, by uid.
  One external id points to at most one target, forever (unique index on `(kind, ext_id)`).
- `init`, `add` and `kcard add` take `--ref <kind>:<ext_id>`. If the reference already exists and points to a target of the same type,
  the command does nothing and returns the existing object with `existed: true`; otherwise it creates the object and the reference
  in one transaction.
- `ref <kind>:<ext_id>` — look up the target; `ref add <target> <kind>:<ext_id>` — attach a reference to an existing object;
  `ref ls <target>` — references of an object.
- REST: `GET /api/refs/<kind>/<ext_id>`, `POST /api/refs`, `ref` in the bodies of plan, stage and card creation.
- `export` and `sync` carry the references.

## Out of scope

- Removing or re-pointing a reference (a mistake is fixed by a new external id; the target can still be removed).
- Any call to an external system: the service only stores the id it is given.
