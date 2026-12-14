# Basis of a record: what a journal entry stands on

## Why

A stage moved by a coordinating agent ("done", "start", "accept", a changed date) records who acted, but not which confirmation
the action stands on: the message in which a person said "ok", the answer to a question. A month later nobody can tell a
person's word from the agent's own guess. The agent has to be able to attach the confirmation to the entry it writes.

## What changes

- Every journal event may carry an optional **basis**: a short reference to the confirmation it stands on — a link to a chat
  message, a post id, an id of a question or an answer (text, 1–500 chars). Without it nothing changes; old events have none.
- CLI: `--basis "<link or id>"` on the commands that record an event (`start`, `done`, `log`, `accept`, `reject`, `promise`,
  `park`, `unpark`, `mr`, `deployed`, `ask`/`answer` where they take flags like `--why`).
- REST: the event body takes `basis`; `rows`, `show`, `export`/`import`/`sync` and the journal carry it back.
- Page: the journal line of the stage panel shows the basis as a link when it looks like a URL, otherwise as text.

## Out of scope

- The service does not open the link or check that the message exists or who wrote it: it stores the string.
- Requiring a basis (by role or plan setting) — a separate decision.
- The draft fingerprint (gap Р7) — a separate change.
