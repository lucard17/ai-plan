# Design draft: aiplan as a Mattermost plugin

Status: **decided 2026-11-28** (who posts: A; delivery: DM + slash command). The proof (`poc/mm-embed`) answered "can it live inside Mattermost" with yes.
This draft describes the production plugin. Facts marked *(to verify)* have not been checked on a server yet.

## Decided

1. **One point in Mattermost.** aiplan's server plugin and the future ai-most edge as a plugin ("version 2") are one mechanism,
   kept as one point. Both are trusted gateways in front of their services, and both draw their UI in the same webapp.
2. **Identity.** Behind Mattermost, an aiplan person is a Mattermost user (account id = user id), and agents are ai-most role
   bots (the bot's owner is the agent's owner). The interim "the connection's owner account" layer goes away, and an answer is
   written by the person who pressed.
3. **Where questions are answered.** On aiplan's Questions page inside Mattermost (no right-hand panel: it would take the
   thread's place, where the discussion is). A bot post is a notification with a
   link, and its buttons stay so that the phone works too (mobile apps do not run plugin web code).
4. **The chat link** (questions ↔ chat) is part of aiplan: `integrations/aimost` here, configured by the team.

## The plugin

| Part | What | Where it comes from |
| --- | --- | --- |
| Gateway (server, Go) | `/plugins/ai-plan/plan/*` → `aiplan serve --shared` with `x-service-key` + `x-acting-*` (+ `x-acting-user-locale`); strips client identity headers; buffers bodies (RPC has no Content-Length); a canceled browser request (a dead RPC response stream, whose `Header()` is nil) is answered quietly and never panics the plugin process | `mattermost/server` |
| Page tickets | `/plugins/ai-plan/token`: a 10-minute HMAC ticket for the session user, the page's bearer | proof |
| Product page | product switcher entry → `/plan/…`, deep links | proof |
| App Bar button | App Bar icon → the Questions page (centre; no right-hand panel) | proof |
| Theme | Mattermost theme → `--bg --text --accent --warn` (+ panel/line/muted/hi) | proof + D6 |
| Settings | service URL, service key (secret); later the access list switch | proof |
| People sync | Mattermost display name/email → `x-acting-*` on every request; system admin → `admin` | proof |
| Bot answers | button presses on aiplan questions → `POST /api/plans/<plan>/questions/<q>/answer` **as the presser** (`x-acting-*` of the presser, `x-plan-via: chat`) | `mattermost/server/answer.go`; checked end to end by `poc/mm-embed/answer-check.sh` |
| Personal settings | Settings → Plugin preferences → aiplan: theme (follow Mattermost / aiplan's own dark), language (as in Mattermost / English / Russian; the gateway sends it as `x-acting-user-locale`), who you are in aiplan, a CLI token button with revoke (`POST /plugins/ai-plan/prefs/cli-token`, `/prefs/cli-revoke`, a Mattermost session only). Kept by Mattermost as the person's preferences `pp_ai-plan`/`theme`, `language` | `mattermost/webapp/main.js`, `mattermost/server/prefs.go`; `poc/mm-embed/prefs-check.sh`, `shot.mjs prefs prefs-theme` |
| Slash command | `/plan questions`, `/plan answer <plan>/Q-<n> [<part>] <option>`, `/plan token` | `mattermost/server/commands.go`, `cli.go`; `poc/mm-embed/cli-token-check.sh` |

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

### The button contract (A)

ai-most posts the question; its answer sink `plan` (`integrations/aimost`) supplies the buttons. Each button is a Mattermost
interactive message action:

```json
{ "id": "o1", "name": "Option 1",
  "integration": { "url": "/plugins/ai-plan/actions/answer",
                   "context": { "v": 1, "q": "<plan>/Q-<n>", "part": 1, "option": 1 } } }
```

- A plugin-relative action URL is served by Mattermost itself, so the plugin gets the presser as `Mattermost-User-Id`, and the
  request body carries `user_id`, `post_id`, `channel_id` and `context`. No outside call and no secret in the post.
- The plugin writes `POST /api/plans/<plan>/questions/Q-<n>/answer {part, option}` as the presser. A refusal (already answered, no rights)
  comes back as an ephemeral text, and the post is not changed.
- On success the plugin updates the post by **merging** into its props (they hold ai-most's own `<prefix>_ask`, `agent` and
  others) the answer mark in ai-most's format: `<prefix>_answers = { "<part>": { "option": 1, "by": "<username>",
  "user_id": "<id>", "at": <ms>, "done": "ai-plan" } }`. `<prefix>` is a plugin setting (default `aimost`, ai-most's `names.P`).
- ai-most already reads `<prefix>_answers` on its posts: it wakes the asking session with an answer event and counts the
  question as answered. `"done": "ai-plan"` (the plugin's id) tells it the answer is already in aiplan, so it does not call the sink again.
  The mark is a property a bot can patch, so ai-most counts a `done` answer only after it asks the plugin back:
  `GET /plugins/ai-plan/answer?post=<post id>&part=<n>` (a logged-in session that can read the channel, in practice the role bot's
  token) answers `{"recorded": true, "user_id": "<id of the presser>", "option": N, "q": "<plan>/Q-<n>"}` when the plugin itself recorded that answer
  (a record in the plugin's key-value store, written before the mark; a repeat press never changes who is in it), else `{"recorded": false}`. The bridge checks `user_id`
  against the people allowed to answer. The owner of the machine adds `ai-plan` to ai-most's `api-plugins` list.
- What the plugin checks before writing (anyone can post attachments with any buttons, and anyone logged in can call the
  action URL directly): the presser can read the post's channel; the post's author is a **bot**; its `<prefix>_ask.ref` is the
  question; the pressed `{q, part, option}` is one of the buttons kept in `<prefix>_ask.parts[part-1].actions`. All refusals
  read the same, so they tell nothing about posts the presser cannot see.
- The mark is merged under a per-post lock (plugin KV, atomic), so presses on two parts at once both stay. A part already
  marked with the same option is not marked again (a new `at` would wake the session twice). When aiplan refuses because it
  already holds exactly this answer (a press after a failed mark), the plugin marks the post anyway.
- ai-most's side (v0.1.3): the sink's `buttons(spec, part) -> [action] | None` (part from 1; `q` comes from `spec["ref"]`;
  an action is `{name, integration: {url, context}}`, the core sets `id` and `type`). The buttons are kept in
  `<prefix>_ask.parts[i].actions` (the server hides `integration` from the API's attachments). The post must come from the
  connection's bot. ai-most redraws the post after a `done` mark. When the mark completes the question (every part answered)
  the plugin draws the card as answered in the same update (the answer instead of the buttons, in the layout of ai-most's
  `questions.render`), so the card changes at the press and not when the bridge's pass redraws it; a redraw the bridge asks
  for afterwards is refused as an edit, and the answer event and the registry record are already written. A part of a
  multi-part question is not drawn by the plugin: the card keeps its content (a card edited by the plugin would no longer
  pass ai-most's "unedited" check, which its declining, deadline closing and "ask about" still need while the question is
  open) and the bridge redraws it on its pass.
- **Own answer** (`custom`): the sink's buttons end with one more action, `"✍️ own answer"`, context
  `{"v": 1, "q": "<plan>/Q-<n>", "part": N, "custom": true}` (no option). The press opens an interactive dialog (plugin API
  `OpenInteractiveDialog`, trigger from the action request) that submits to the plugin route `/plugins/<plugin id>/answer-dialog`;
  the dialog's state is a one-time random token kept in the plugin KV (`dlg:<token>`, one hour), holding the question part, the
  post and the person it was opened for — only that person's submission is taken. The text is written as
  `{parts: [{n, text}]}` as the person, recorded and marked like an option press (the mark carries `text` instead of `option`,
  the record answers `text` to the bridge's question), and the card is drawn as answered: `✅ **«text»** — @who`.
- "Open in aiplan" is a link to the panel (`/plan/questions?q=<plan>/Q-<n>`), not an action.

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
