# Co-owners of a plan

## Why

A plan has exactly one owner (`plans.owner_user_id`, the author of `init`), and only the owner changes its structure: `add`, `set`,
`drop`, `apply`, `rebaseline`, estimates. Two people who run one epic together cannot both plan it. The other person can only
write stage events and `log`, take a stage with `--take --why`, or propose structure through a draft.

The draft route does not work between two people: a draft is private to its author, so the owner of the source never sees it
and cannot `draft apply` it. Making drafts visible to the source's owner would leak "what if" copies the author meant to keep
private, and still leaves the second person unable to edit.

## What changes

- A plan may have **co-owners**: other accounts with the owner's rights on that plan, equal in everything except that the
  primary owner (`owner_user_id`) cannot be removed by a co-owner.
- Co-owners are a journal `plan_owner_marks` (grant / revoke, who, when, why), append-only like `access_grants`; the current set is
  each account's last entry. No existing plan changes: with an empty journal every rule is exactly today's.
- One function, `isPlanOwner(plan, actor)`, replaces the seven `owner_user_id === actor.id` checks in `authz.mjs` and their copies in
  `core.mjs` (private visibility, own draft, the page's "owner" flag, fixes of events, name conflicts on import).
- A co-owner sees a private plan, applies a draft of it (`draft apply` is "the right of the source's owner"), answers its
  questions as the fallback addressee, closes pilots, links cards, fixes events — all as the owner.
- CLI `aiplan owner add|rm|list <plan> <person>`, REST `POST /api/plans/<plan>/owners`, and an owner chip on the plan page.
- Who may grant and revoke: the primary owner, any co-owner (parity) and an `admin`. Every change carries a reason.

## Not changing

- Drafts stay private. Events never go to a source through a draft.
- Mirrors and `publish` do not carry co-owners: they are a server-side right, like the access list.
- A default question address "the plan owner" stays the primary owner's account; a co-owner may answer it.
- Spaces (`plan-spaces`) are a different axis: a role by place in a tree. A co-owner is a right by plan. Both end in the same
  check and can coexist; this change does not wait for spaces and does not block them.

## Out of scope

- Transfer of the primary owner (a separate, one-line change if wanted).
- Roles below "owner" (editor of estimates only): that is the role model of spaces.
