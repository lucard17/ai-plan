# Proof: plan inside Mattermost

Question: can plan's web UI (a large Gantt, lists, later a kanban) live inside Mattermost, with Mattermost as the only login?
**Answer: yes** (2026-11-28, Mattermost Team Edition 12.1.0, plan's UI unchanged).

## What is shown

| Check | Result |
| ---- | ---- |
| Full-screen page (product switcher entry, like Boards/Playbooks) at `/plan/...` | plan's own page in an iframe, 1550×823 at a 1600×1000 window, Gantt and lists work, deep links (`/plan/p/<plan>`) |
| Right-hand panel from the App Bar icon | plan's "Questions" view, Mattermost's own expand button works |
| plan knows the Mattermost user | `x-acting-*` set by the plugin from `Mattermost-User-Id`; "who" filter lists the user's full name |
| Writes carry the Mattermost user | a log written from the page's token: `actor = alice (human)`, `via = ui` |
| Forged identity | no login, forged ticket, client-sent `x-acting-*`/`x-service-key` → 401 |
| Theme | Mattermost theme switch repaints the page live (no reload); plan's colour variables are fed from Mattermost's |

Screenshots: `shots/` (not committed; `node shot.mjs <cookiejar> full dark light rhs` reproduces them; `prefs prefs-theme` — the personal settings section).

## How it works

```
browser ── Mattermost (session cookie) ── plugin server (Go) ──x-service-key + x-acting-*──► plan service ──► plan's Postgres
   │                                         ▲
   └─ plugin webapp: iframe /plugins/ai-plan/plan/ui/...  (same origin)
```

- plan's shared service already expects a trusted gateway in front of it (`x-service-key` + `x-acting-*`). The plugin is that gateway;
  plan's code is not changed.
- plan's page asks its host for a token (`tool-token-request`) and sends it as `Authorization: Bearer`. The plugin mints a
  10-minute HMAC ticket for the Mattermost session user (`/plugins/ai-plan/token`) and accepts it on the way back.
  Mattermost passes a bearer it does not recognise through without a user, so the ticket is what identifies the request.
- Theme: the iframe is same-origin, so the webapp sets plan's CSS variables (`--bg --panel --line --muted --text --hi --warn`) from
  Mattermost's (`--center-channel-bg`, `--center-channel-color`, `--button-bg`, `--link-color`, `--away-indicator`) on every theme change.

## Found along the way (input for the port)

- **Theme was partial on light themes:** plan was built dark-only, with ~190 literal colours across `ui/*.js`; on light themes the
  nav column stayed dark. **Fixed in the port** (D6): the literals now derive from `--bg/--text/--accent`, both themes follow Mattermost.
- Mattermost 12 puts plugin channel-header buttons into the **App Bar** (right edge), not the channel header.
- Plugin request bodies arrive over RPC without a usable `Content-Length`: the proxy buffers the body (capped at 2 MB).
- Plugin bundle: Mattermost extracts without `MkdirAll` — every directory needs its own tar entry; plugin tmpfs must allow `exec`.
- Mobile apps do not run plugin web code (known Mattermost limit; out of scope).

## Bootstrap (= `up.sh`, in this order)

1. Postgres for plan.
2. plan service: `PLAN_DB`, `PLAN_SERVICE_KEY` (32+ chars), `plan migrate`; no published port — only Mattermost reaches it.
3. Mattermost plugin: upload, set *plan service URL* and *plan service key*, enable.
4. Admins: Mattermost system admins get plan's `admin` role through the gateway.
5. (Later) agents = ai-most role bots.

Run: `PLAN_SRC=<repo>/src ./up.sh`, open http://127.0.0.1:8077 (`alice` / `Alice-poc-1!`), `./check.sh` for the HTTP checks (`./prefs-check.sh` — the personal settings),
`./down.sh` wipes everything (all data is in tmpfs).
