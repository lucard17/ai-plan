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

Tests: `python3 -m unittest discover -s tests -t .` (no aiplan, no ai-most needed).

Interim: the answer is written under the connection's account, and the text names the person who pressed the button. With
aiplan behind its Mattermost plugin, the answer will come from the person who pressed (docs/design-mattermost.md).
