# Draft fingerprint: apply only what was asked about

## Why

A reviewer reads version 1 of a draft and answers "ok". Meanwhile the author edits the draft (version 2). Today `draft apply`
applies the current draft with an "ok" that belonged to the previous one: the person approved one thing, another was applied.

## What changes

- `draft diff` (CLI, REST `…/diff`) and a dry-run `draft apply` print and return the draft's **fingerprint**: a short hash of the
  draft's structure as `apply` would send it (16 hex characters, the same for the same content, any change of a stage, a track, a
  date, a link changes it).
- `draft apply … --expect <fingerprint>` (REST `apply` body field `expect`) refuses with `conflict` — "draft changed after the
  question" — when the current fingerprint differs; nothing is applied and the draft stays open.
- Without `--expect` everything works as before. Whoever asks the reviewer (an agent) puts the fingerprint into the question text
  and passes it back when applying.

## Out of scope

- Storing the fingerprint in the question itself (a schema change touching every question path) — a separate decision, if needed.
- Automatic re-asking: the agent asks again by itself.
