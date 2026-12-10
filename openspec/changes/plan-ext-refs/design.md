# Design: plan-ext-refs

## Data

Migration `006_ext_refs.sql` (additive; code of the previous version never reads the table):

```sql
create table ext_refs (id bigint generated always as identity primary key, uid text not null, kind text not null, ext_id text not null,
  target_type text not null check (target_type in ('plan', 'stage', 'kcard')), target_uid text not null,
  recorded_at text not null, actor_user_id text, via text, actor_agent text);
create unique index ext_refs_uid on ext_refs (uid);
create unique index ext_refs_ext on ext_refs (kind, ext_id);
create index ext_refs_target on ext_refs (target_uid);
-- append-only triggers and the plan_gen bump trigger, exactly as for the other journals (see 001 and 005)
```

- `kind`: `^[a-z][a-z0-9-]{0,31}$` (for example `mm-post`, `gitlab-issue`). `ext_id`: 1–200 characters, no control characters.
- The address form on the command line is `<kind>:<ext_id>`; the first `:` splits it (`ext_id` may itself contain `:`).
- Target uids: plan — `plans.uid`; stage — the item uid; K-card — the card uid. A removed target stays referenced; lookup returns it with
  its removed state (`removed: true` / closed plan), it does not hide it, so a retry never re-creates something that was deliberately removed.

## Behaviour

- **Create with a reference** (`init`, `add`, `kcard add` with `ref`): inside the same transaction, first look the reference up.
  - Not found → create the object as today, then insert the `ext_refs` row. Every write transaction takes the service's write lock, so
    two concurrent creators are serialised: the lookup is repeated inside the transaction (under the lock), and the second one finds the
    first one's reference and returns its object instead of hitting the unique index.
  - Found, same target type, target visible to the actor → no write; return what the command returns today for that object plus
    `existed: true`. Arguments that differ from the existing object are ignored (not an error): the caller asked "make sure it exists".
  - Found with a different target type → `conflict` ("<kind>:<id> already refers to a <type>").
  - Found but invisible to the actor → `not_found` exactly as for any invisible object (no leak that it exists).
- **ref add <target> <ref>**: right to change the target (structure right for a plan or stage — the same check as `rename`/`set`;
  the card edit right for a K-card). Existing reference to the same target → no-op, `existed: true`; to another target → `conflict`.
- **ref <ref>**: `{ kind, ext_id, type, uid, plan, key?, card?, removed?, recorded_at, author }`; visibility as for `show`.
- **ref ls <target>**: list of `{ kind, ext_id, recorded_at, author }`.
- Author fields (`actor_user_id`, `via`, `actor_agent`) are filled as for every other journal write.

## Reading

- `exportPlan`: a `refs` array with the plan's and its stages' references. `syncPlan`: rows of `ext_refs` after the cursor `x` for this
  plan's targets; a mirror stores them by their own uid, so `ref` works on a mirror too. File `import` does not carry references. K-card references go with the board export if one exists; otherwise only through `ref`.

## Tests

- Core: create-with-ref twice returns the same uid and `existed: true`, one row in `ext_refs`; different type → conflict;
  invisible → not_found; `ref add` rights; ext_id with `:`; bad kind refused; append-only triggers refuse update and delete.
- Migration: CODE_VERSION 6, applied list includes `ext_refs`, 005 → 006 on a populated base.
- CLI/REST: one round trip per command, through the real tool (`test/plan.test.sh`), not a stub.
