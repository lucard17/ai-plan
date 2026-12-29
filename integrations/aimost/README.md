# aiplan-aimost — aiplan questions in Mattermost through ai-most

An [ai-most](https://github.com/lucard17/ai-most) plugin (entry point `aimost.plugins`, name `plan`): an agent asks a
decider with `aiplan ask`, posts the question with buttons with `aimost post --ask <spec>.json --sink plan --ref <plan>/Q-<n>`,
and the button press is written back with `aiplan answer`. aiplan's open questions to the owner also show up in ai-most's
"Waiting for you" pin.

```bash
pip install ./integrations/aimost          # next to ai-most, in the same environment
# in the ai-most connection: PLUGINS=plan, and aiplan's settings for this connection:
#   PLAN_URL=https://chat.example.com/plugins/ai-plan/plan  PLAN_TOKEN=<personal access token>   (or PLAN_DB for a local base)
#   PLAN_BIN=/path/to/aiplan   (default: aiplan on PATH)
```

Peer turns (a session answering somebody else in the chat): the plugin registers a read rule for `aiplan` (and the
`plan` wrapper): lists, views, reports, searches, a card or board view, a calendar or log list pass; writes and unknown
commands are refused by the bridge.

Tests: `python3 -m unittest discover -s tests -t .` (no aiplan, no ai-most needed).

With aiplan behind its Mattermost plugin, set `PLAN_PLUGIN=ai-plan` in the bridge's environment (or the connection): the
question's buttons then call the plugin, which writes the answer **as the person who pressed**, marks the post and draws the
card as answered at once, so the bridge does not call `aiplan answer` (docs/design-mattermost.md, "The button contract"; needs
ai-most 0.1.3+). Each option gets a button, and after them "✍️ own answer": that button opens a dialog for a free text, which
the plugin writes to aiplan the same way (the button needs the plugin with the own-answer dialog, the plugin of ai-plan
0.7.0; with an older plugin it answers with an error). Without the plugin, the answer is written under the connection's
account, and the text names the person who pressed the button.
