# Design: co-owners

## Options

| | What | Parity | Cost | Verdict |
| --- | --- | --- | --- | --- |
| A | co-owner journal per plan | full | one journal, one predicate | **recommended** |
| B | drafts visible to the source's owner | no: second person only proposes | privacy of drafts, still one editor | rejected as the answer; may be added later as "share a draft" |
| C | wait for spaces (`PM` role) | by space, not by plan | the whole spaces change | later; not a reason to block the epic |
| D | transfer of ownership | one at a time | tiny | does not give two editors |

## Data

Migration `002_co_owners.sql` (the baseline is 001):

    plan_owner_marks(uid, plan_uid, account_id, op, actor_user_id, via, actor_agent, at, recorded_at, why)   -- op: grant | revoke

The current co-owners of a plan are the accounts whose last entry is `grant`. The journal is append-only and replicates with the
database (backup, dump). An empty table changes nothing. `schema version` goes 1 → 2; `PLAN_MIGRATE=auto` and `plan migrate`
apply it; an old client against a new server keeps working (it never reads the table).

## Rights

    isPlanOwner(plan, actor) = no owner  ||  plan.owner_user_id === actor.id  ||  actor.id ∈ coOwners(plan)

`coOwners(plan)` is loaded with the plan row (`planRow`) and memoised per request like `smemo`. Replaced sites:
`visible()`, the four `plan.owner_user_id === actor.id` branches in `authorize` (questions, pilots, cards, fix-event), the structure
check at its end, `ownDraft` (a co-owner of the *source* applies; a draft's own owner is still its author), the page's `owner`
and `own` flags (`core.mjs` plan view and plan list), `owns` in `whoami`, and the name-conflict check of an import.

`owner add|rm` themselves: the primary owner, a co-owner, or `admin`. A co-owner cannot revoke the primary owner (it is not in the
journal), so a plan always keeps its primary owner.

A plan without an owner keeps "everyone may" and takes no co-owners (there is nobody to share with).

## Interfaces

- CLI: `aiplan owner add <plan> <person> --why "…"`, `owner rm …`, `owner list <plan>`. `<person>` is a key, an email or an
  account id of the directory (`people`), like `--who`.
- REST: `GET /api/plans/<plan>/owners`, `POST …/owners` (grant), `POST …/owners/rm` (revoke); the gateway headers decide the actor as before.
- Page: the plan header shows the owner and co-owners; "+" for those who may grant.
- Mattermost plugin: no change; accounts are the same opaque ids.

## Tests

`test/authz` — a table of (actor: owner / co-owner / revoked / stranger, command) → allow or refuse, over structure, questions,
pilots, cards, fix-event, draft apply and private visibility. `test/cli` — a two-account epic: both add stages, one revokes the
other, the primary owner cannot be removed. A schema test for 001 → 002. Mutation: reverting `isPlanOwner` to the single-owner
check must fail the table.

## Decisions for the maintainer

1. Co-owners as designed (A) instead of waiting for spaces (C).
2. A co-owner may add more co-owners (full parity) — recommended; the alternative is "only the primary owner and an admin".
3. Co-owners see and act on a private plan (yes, required for an epic of two).
