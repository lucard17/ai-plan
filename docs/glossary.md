# Glossary

These are the words the CLI, the page and the docs use. Each Russian term in the upstream code is translated into one fixed
English word. Code identifiers are already English and stay as they are.

| Term | Meaning | Identifiers | Upstream |
| --- | --- | --- | --- |
| plan | a body of work with its own owner, tracks, stages and journals; addressed by name (`hash`) | `plans` | план |
| program | a plan for a larger body of work, as opposed to a personal or inbox plan | — | программа |
| track | a row group inside a plan (`<plan>:<track>`) | `tracks` | дорожка, трек |
| stage | a unit of planned work with a duration in working days (`<plan>/<key>`) | `items` | этап |
| key | the changeable address of a stage, track or person; identity is the `uid` | `key` | ключ |
| assignee | the person responsible for a stage (`--who`) | `who` | исполнитель |
| plan owner | the account that may change a plan's structure | `owner` | владелец плана |
| board | a kanban board in a space with its own columns (any set, any order, optional WIP) | `boards`, `board_marks` | доска |
| board card | `K-<n>`, a work card of a board (title, body, assignee, due, labels, comments); not a plan stage | `kcards`, `kcard_marks` | карточка |
| space | a node of the tree above plans (`root/team/sub`); carries roles and visibility (open/closed) | `spaces`, `space_grants` | пространство |
| space role | `reader` ⊂ `DEV` ⊂ `PM` ⊂ `writer` ⊂ `admin` on a space, inherited downwards; only narrows rights | `space_grants` | роль в пространстве |
| co-owner | an account granted the owner's rights on one plan (journal, revocable; the primary owner stays) | `plan_owner_marks` | совладелец плана |
| account | an identity given by the gateway (`x-acting-user-id`) | `account_id` | учётка |
| agent | a non-human writer acting for an account; shown as "agent X · for Y" | `kind = 'agent'`, `owner_key` | агент · хозяин |
| event | an append-only journal entry of a stage: start, review, wait, mr, deployed, done, shift, drop, hitch | `events` | событие |
| log entry | a small done thing recorded without a stage, or against one (`L-<n>`) | `logs` | мелочь |
| hitch | a complication on the way that does not change status (`--cost`) | `hitch` | осложнение |
| fix | a correction of a past event: annul it or move its date | `event_fixes` | поправка |
| unplanned | a stage that was not in the baseline, recorded with a reason | `unplanned` | внеплановое |
| baseline | the agreed snapshot that slip is measured against (`rebaseline`) | `baselines` | исходный план, базовая линия |
| slip | the forecast against the baseline | `slip` | отставание |
| milestone | the plan's target point: slack and the critical path are counted up to it | `milestone` | веха |
| slack | working days between the forecast and the milestone | — | запас |
| critical path | the chain of stages that sets the end date | — | критический путь |
| waits | a dependency on another stage, which may be in another plan (`--waits`) | `waits` | ждёт |
| parked | without dates for now (`park`/`unpark`) | `plan_parks` | без срока |
| closed | a finished or abandoned plan (`close`/`reopen`) | `plan_closes` | закрыт |
| question | a question to a decider with options, a recommendation and a cost (`<plan>/Q-<n>`) | `questions` | вопрос владельцу |
| remaining | what is left of a stage in progress, with a date (`now`) | `item_now` | осталось |
| pilot | a partial rollout inside a stage with checks and an outcome (`P-<n>`) | `pilots` | пилот |
| goal | a measured outcome above plans (`G-<n>`), with points and units | `outcomes` | цель |
| card | a mirror of a Kaiten card linked to stages | `cards` | карточка |
| draft | a private copy of a plan to try changes in (`<plan>~<key>`) | `draft` | черновик |
| mirror | a local read-only copy of a shared plan | `mirror` | зеркало |
| local base / shared service | the two places a plan can live in: `PLAN_DB` or `PLAN_URL` | — | локальная база / общий сервис |
| area | a short label that groups plans | `plans.area` | область |
| Hanging | the screen and command that list what needs attention | `hanging` | Висит |
| Done | the screen of finished stages and log entries for a period | — | Сделано |
| Feed | the screen of all writes by time | `feed` | Лента |
| Load | people's load across plans | — | Загрузка |
| via | the channel a write came through: `ui`, `cli`, `agent`, `chat`, `legacy` | `via` | via |
| legacy | a write from before authors were recorded ("before the move") | `legacy` | до переезда |

Statuses on the page: `plan` → *planned*, `progress` → *in progress*, `observe` → *deployed*, `done` → *done*, dropped →
*dropped*. Waiting splits into *waits for a decision* (an open question) and *waits for something external* (`wait`).
