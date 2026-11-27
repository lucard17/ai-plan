# Embedding the page in a host app

The shared service serves its page under `/ui/…` (the Gantt chart, Hanging, Done, Feed, Questions, Pilots, Goals). A host app
(the Mattermost plugin, or your own web app) shows that page in an **iframe on the same origin**. The host and the page talk
through two small `postMessage` protocols. The page does not know what hosts it. The guest side lives in `src/ui/shell.js`
and in the boot script of `renderPage` (`src/core.mjs`).

Same origin is required. The page's CSP has `frame-ancestors 'self'`, and every message is checked against `location.origin`
and `window.parent`.

## 1. Token: `tool-token-request` / `tool-token`

The page reads its data with a bearer token that the **host** gives it. The page never reads the host's cookies or storage.

| Direction | Message | When |
| --- | --- | --- |
| page → host | `{ type: "tool-token-request" }` | at start, and again after any 401 |
| host → page | `{ type: "tool-token", token: "<bearer>" }` | in reply; the page retries the request with it |

The token is whatever the gateway accepts as `Authorization: Bearer …` on `/ui/…` and `/api/…`. The Mattermost proof uses a
short-lived HMAC ticket from the plugin's `/token` route.

## 2. Navigation: protocol `aiplan-host` v1

Every message carries `{ protocol: "aiplan-host", version: 1, type, … }`.

| Direction | `type` | Fields | Meaning |
| --- | --- | --- | --- |
| page → host | `hello` | — | the page has loaded |
| host → page | `context` | `requestId`, `context: { shellBase? }` | the host's address for outward links (for example `/plan`) |
| page → host | `ready` | `requestId`, `route` | reply to `context`, with the current route |
| page → host | `route.changed` | `route` | the page navigated by itself; the host updates its own address |
| host → page | `navigate.to` | `route` | the host's address changed (back button, deep link); the page goes there |

A route is the path after `<service>/ui` together with the query and the `#key`: `/p/hash?who=x#t3b`, `/questions?state=all`,
`/all`, `/`. Browser history belongs to the host. The page never pushes, and its `pushState` becomes `replaceState`.
Navigation inside the page is soft. The document stays the same, and the view comes from the route table in `src/ui/route.mjs`.
Echo is suppressed: a route that both sides already know is not sent back.

The host may ignore the navigation protocol. Then the page works as a plain iframe.

## 3. Theme

The page draws only from CSS variables on its root element `.pg`. To inherit the host's theme, the host (same origin) sets
them on every `.pg` element in the frame, and sets `color-scheme` on the document. It repeats this whenever the theme changes.

| Variable | Meaning |
| --- | --- |
| `--bg` | page background |
| `--text` | main text |
| `--panel`, `--line`, `--muted`, `--hi` | panels, lines, secondary text, emphasis (derived from `--bg`/`--text` when not set) |
| `--accent` | links and selection tints |
| `--warn` | warnings, the "today" line |

The Mattermost plugin maps its theme variables onto these (`poc/mm-embed/plugin/webapp/main.js`, `themeOf`).

## 4. Language

The page is English or Russian. The server decides per request: the gateway's `x-acting-user-locale` (the Mattermost plugin
sends the user's locale), otherwise `PLAN_LANG` of the service. A Russian locale gives `<html lang="ru">` and `PLAN_LANG = "ru"`
in the boot script, and the page's own texts come from the catalog `src/ui/i18n.js`. Texts that come from the server's views
(the CLI's status words, refusals, the plan's data) stay as they are.

## 5. Time zone

The server puts `PLAN_TZ` into the page's boot script. The page shows times in the plan time zone, not the viewer's.
