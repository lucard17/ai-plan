# The gateway interface

`aiplan serve --shared` does not log people in. It sits behind a **trusted gateway**: a proxy that already knows who the
person is (a chat server, an SSO proxy, your web app), and passes the identity on in headers. The shared secret
`PLAN_SERVICE_KEY` is the trust boundary. Identity headers count only together with that key. The service is not reachable
from outside: publish no port and route only through the gateway.

```
browser / CLI ──► gateway (knows the person) ──► aiplan serve --shared ──► Postgres
                  sets x-service-key + x-acting-*      (no published port)
```

## Headers the gateway sets

| Header | Required | Meaning |
| --- | --- | --- |
| `x-service-key` | yes | `PLAN_SERVICE_KEY`, 32 characters or more, compared in constant time |
| `x-acting-user-id` | yes | the account id, `[A-Za-z0-9_-]{1,64}`, opaque to aiplan and stable for the person |
| `x-acting-user-name` | no | display name, percent-encoded (UTF-8) |
| `x-acting-user-email` | no | email; the chat bridge finds people by it |
| `x-acting-roles` | no | comma list; `admin` gives admin rights (people directory, calendar, access list); `bot` marks a bot acting for its lead (below) |
| `x-acting-user-locale` | no | the person's language (`ru`, `ru-RU`, `en` …): the page is Russian for a Russian locale, otherwise English (the Mattermost plugin sends the language the person chose in its settings, else their Mattermost language) |

For a bot (`x-acting-roles` contains `bot`), the `x-acting-user-*` headers name the bot and three more name its lead:

| Header | Required | Meaning |
| --- | --- | --- |
| `x-acting-lead-id` | yes, for a bot | the lead's account id, same format as `x-acting-user-id`; without a valid one the bot has no identity (401) |
| `x-acting-lead-name` | no | the lead's display name, percent-encoded |
| `x-acting-lead-email` | no | the lead's email |

A bot's right is the lower of its own and its lead's in every space, and the service drops `admin` from a bot's roles. The
gateway is responsible for the pairing: it must send a lead only for a bot it has verified, and the lead must be an active person.

The gateway must **remove** these headers from incoming requests before it sets its own. Otherwise a client could claim any
identity.

Two headers come from the aiplan client, and the gateway passes them through **unchanged**:

| Header | Meaning |
| --- | --- |
| `x-plan-via` | `cli` or `agent` (absent means `ui`); the gateway sets `chat` for an answer from a chat button |
| `x-plan-agent` | the short name of an agent acting for the account; recorded as `<account key>.<name>` |

Without these two headers, an agent's write looks like a person's write made through the page.

On the first request from an account, the service creates a row for it in the people directory. The key is the part of the
email before `@`, and a suffix is added on collision.

## Responses

Errors are `{ "error": { "code", "message" } }`. The codes are `bad_request` 400, `forbidden` 403, `not_found` 404,
`conflict` 409 and `invalid` 422. A body over 1 MB gets 413, and an unexpected exception gets 500 with no text.
`GET /healthz` needs no key and does not touch the database.

## Access list (optional)

By default everyone the gateway lets through is let in. An admin can switch on a list:
`aiplan access on --why "…"`, `aiplan access add <account id>… --why "…"`. When the list is on, accounts that are not on it
get 403 before any route runs. Admins are always let in.

## The chat bridge key (optional)

`PLAN_BRIDGE_KEY` is a second key, for a chat bridge that answers questions on a person's behalf (the answer sink of
[ai-most](https://github.com/lucard17/ai-most)). It is **not** a gateway key:
- the bridge sends `x-bridge-key` and `x-bridge-user-email`;
- the identity is the person in the directory with that email, and roles are never taken from the bridge;
- only the question routes are open (`BRIDGE_ROUTES` in `src/shared.mjs`), and writes are recorded with `via = chat`.

## The CLI through the gateway

The CLI sends `Authorization: Bearer $PLAN_TOKEN` to `PLAN_URL`. Both come from the environment or from
`~/.config/aiplan/env`. The gateway checks the token and resolves the person. With Mattermost as the gateway, the token is
a CLI token the plugin gives with `/plan token` (or a Mattermost personal access token). For development and tests, direct key mode is available:
`PLAN_SERVICE_KEY` + `PLAN_REMOTE_ACTOR='{"id":"…","name":"…","roles":[…]}'`.

## Reference gateway: Mattermost

A Mattermost server plugin is the reference gateway. `poc/mm-embed` proves the approach. It maps `Mattermost-User-Id` to
`x-acting-*`, makes system admins and the `PlanAdmins` usernames `admin`, and serves the page inside Mattermost. See [install-mattermost.md](install-mattermost.md).
