# Design draft: aiplan as a Mattermost plugin

Status: **decided 2026-11-28** (who posts: A; delivery: DM + slash command). The proof (`poc/mm-embed`) answered "can it live inside Mattermost" with yes.
This draft describes the production plugin. Facts marked *(to verify)* have not been checked on a server yet.

## Decided

1. **One point in Mattermost.** aiplan's server plugin and the future ai-most edge as a plugin ("version 2") are one mechanism,
   kept as one point. Both are trusted gateways in front of their services, and both draw their UI in the same webapp.
2. **Identity.** Behind Mattermost, an aiplan person is a Mattermost user (account id = user id), and agents are ai-most role
   bots (the bot's owner is the agent's owner). The interim "the connection's owner account" layer goes away, and an answer is
   written by the person who pressed.
3. **Where questions are answered.** In aiplan's right-hand panel inside Mattermost. A bot post is a notification with a
   link, and its buttons stay so that the phone works too (mobile apps do not run plugin web code).
4. **The chat link** (questions ↔ chat) is part of aiplan: `integrations/aimost` here, configured by the team.

## The plugin

| Part | What | Where it comes from |
| --- | --- | --- |
| Gateway (server, Go) | `/plugins/ai-plan/plan/*` → `aiplan serve --shared` with `x-service-key` + `x-acting-*` (+ `x-acting-user-locale`); strips client identity headers; buffers bodies (RPC has no Content-Length) | `poc/mm-embed/plugin/server`, as is |
| Page tickets | `/plugins/ai-plan/token`: a 10-minute HMAC ticket for the session user, the page's bearer | proof |
| Product page | product switcher entry → `/plan/…`, deep links | proof |
| Right-hand panel | App Bar icon → Questions; later Hanging for "mine" | proof |
| Theme | Mattermost theme → `--bg --text --accent --warn` (+ panel/line/muted/hi) | proof + D6 |
| Settings | service URL, service key (secret); later the access list switch | proof |
| People sync | Mattermost display name/email → `x-acting-*` on every request; system admin → `admin` | proof |
| Bot answers | button presses on aiplan questions → `POST /api/questions/<id>/answer` **as the presser** (`x-acting-*` of the presser) | new |
| Slash command | `/plan` → see "Delivery" | new, option |

Packaging: a released `ai-plan.tar.gz` (server binaries for linux-amd64/arm64 + webapp), built in CI. The service ships as an
image (`Dockerfile`), and the bootstrap is `docs/install-mattermost.md`.

## Answers as the presser

Today a button press reaches the **ai-most bridge** on the owner's machine (the edge → the owner's bridge → the sink → `aiplan
answer` under the connection's account). With the plugin in place, a press on an aiplan question can be answered **inside
Mattermost**. The plugin's own post action (`/plugins/ai-plan/actions/answer`) receives the presser's `Mattermost-User-Id`
and writes the answer to aiplan as that person. ai-most then only needs to know the question was answered (a reaction or a
props update on its post), so the asking session is woken as today.

Which side posts the question (decided: **A**):
- **(A) ai-most posts** (as now, from the asking session's bot). The buttons' action URL points to the aiplan plugin.
  Smallest change; ai-most must allow a sink to provide the button URL.
- **(B) the aiplan plugin posts** (a bot of the plugin, `aiplan ask` triggers it). aiplan becomes independent of the ai-most
  bridge for questions; ai-most only routes the "answered" event to the session.

Decision: **(A)**. It reuses what works and keeps one way of asking. (B) can come with ai-most "version 2" when the edge itself
is a plugin.

## Delivery of questions

| Option | How | Phone | Effort |
| --- | --- | --- | --- |
| DM from a bot | the question as a DM from the asking role's bot (ai-most already posts DMs), buttons + link to the panel | yes | none, exists |
| Slash command | `/plan` (or `/ai-plan`): `/plan questions` lists mine with buttons (ephemeral), `/plan answer <id> …` | yes (slash works on mobile) | small: plugin `RegisterCommand` + aiplan REST |
| Channel digest | a daily post "waiting for you" per person in a chosen channel | yes | small |
| Mattermost AI agent | the Mattermost Agents plugin calls tools; aiplan as a tool (MCP server or plugin bridge) answers "what is waiting for me", "answer Q-3 with option 2" *(to verify: tool calling from the Agents plugin to an MCP server on this edition)* | yes | medium |

Decision: the first version has the DM from a bot and the slash command (both work on the phone, both small). The channel
digest and the AI agent are not planned; the AI agent needs a check of what the Agents plugin of the target version can call.

## Not in scope of the plugin

- The Gantt on the phone: mobile apps do not run plugin web code. The page itself works in a mobile browser (`/plan/…`).
- Kanban: a screen of the page (openspec `plan-kanban`), and it arrives in Mattermost with the page.
