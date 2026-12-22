#!/usr/bin/env node
// aiplan — a work tracker with a Gantt chart. Two places to store: the local base — Postgres (--db / PLAN_DB = postgres://…; not set —
// there is no local place, only the server works) — and the shared service
// PLAN_URL (env or ~/.config/aiplan/env); a plan lives in one of them, a command goes where the plan is (the same name in both places — refusal). The plan — --plan, PLAN_NAME or the only one. The structure (tracks, stages: duration
// in working days, "waits", "not before") is editable; the event journal is append-only (the base forbids UPDATE/DELETE).
// Status, forecast dates, slack and the critical path to the milestone — a fold of the journal over the dependency calculation; the baseline —
// the same calculation without the journal.
//
//   aiplan plans [--all]                               plans of both places marked [local]/[server] (closed — only with --all, "closed <date>")
//   aiplan publish <name>                              move a local plan to the server whole (journal — via=legacy); the local copy is closed
//   aiplan draft <plan> [--as <name>] [--local]          draft: a private copy (structure + journal) — <plan>~<key> in the same place as the plan;
//                                                       --local — a copy of a server plan in the local base (<plan>~local)
//   aiplan draft diff|apply|drop <draft> [--why "…"] [--yes]   difference with the current source · apply (without --yes — the difference;
//                                                       the source's plan owner right) · throw away; after apply/drop the draft is closed
//   aiplan draft share <draft> [--days N] · draft share <draft> --rm   a read-only link to a server draft (<page>/s/<token>): anyone logged in
//                                                       to the server who has it sees the draft's current state; 14 days (--days 1…90);
//                                                       a new link revokes the previous one; --rm revokes; the draft's owner only
//   aiplan mirror [<plan>] · aiplan mirror --rm <plan>    mirror of a server plan in the local base — read-only: refreshed on every
//                                                       read and in serve once a minute; writes go to the server; without arguments — the list
//   aiplan owner ls <plan> · owner add|rm <plan> <person> --why "…"   co-owners of a plan (full rights of the owner; the plan owner, a co-owner or admin grant them)
//   aiplan board ls|show|add|set|col …  ·  kcard add|show|set|move|comment|archive|restore   boards with their own columns and K-<n> cards (filters, search, WIP; a board is <space>/<key>)
//   aiplan ref <kind>:<ext_id> · ref add <target> <kind>:<ext_id> · ref ls <target>   external references: (kind, ext_id) → a plan,
//                                                       a stage or a card (a target: <plan>, <plan>/<key> or K-<n>); --ref on init,
//                                                       add and kcard add creates the object with a reference — a retry returns the
//                                                       existing one; one external id points to one target, forever (a removed target
//                                                       stays referenced; export and sync carry the references)
//   aiplan promise <target> [--hours N] [--due "<when>"] --why "…"   a promise of a plan, a stage (<plan>/<key>) or a question
//                                                       (<plan>/Q-<n>): the effort in hours and a promised deadline (a date, a date
//                                                       with time and zone, ISO with offset); the journal is append-only — the last
//                                                       record is the promise, the earlier ones are its history; a field not given
//                                                       keeps its value, --due none withdraws the due, --hours none the hours;
//                                                       without --hours/--due — the current promise and its history (--json);
//                                                       --hours and --due on init and add, --due on ask and review — the promise
//                                                       at creation ("set at creation"); export, import and sync carry the journal
//   aiplan snap <plan>[,<plan>…] "<name>" [--why "…"]      a named snapshot of the plan (or of each plan) at this moment: the structure
//                                                       and the computed rows under a name — unique per plan forever, "now" is reserved;
//                                                       several plans — one snapshot each, one transaction (the plans live in one place);
//                                                       the right as rebaseline (take) and as show (ls, show, diff)
//   aiplan snap ls <plan> [--json]                        the snapshots of a plan, by the moment
//   aiplan snap show <plan> "<name>" [--json]             the Gantt rows of the snapshot: key, title, start, end, status
//   aiplan snap diff <plan> "<a>" ["<b>"|now] [--json]    the difference of two moments (b defaults to now): + added, - removed,
//                                                       ~ renamed, field changes (dur, who, track, waits, after, title), dates moved
//                                                       in working days, status; the baseline stays as it is — a snapshot moves nothing
//   aiplan space ls|show|add|grant|revoke|close|open|rename|move|rm …   the tree of spaces above plans (roles reader < DEV < PM < writer < admin; a closed space is seen by those with a role)
//   aiplan move <plan> <space> --why "…"               move a plan to a space (PM in both, or the plan owner with DEV in the target) · init … --space <addr>
//   aiplan park <plan>[/<key>] --why "…"              parked: a plan (plan owner) or a stage — without dates, out of "Hanging" (except questions), load
//                                                       and slip; instead of dates — "≈ N work days if started" (chain by estimates)
//   aiplan unpark <plan>[/<key>] [--why "…"]           back to work: dates from today, the baseline — a snapshot of that day; the first start
//                                                       of a parked stage brings it (and the plan) back by itself
//   aiplan close <name> --why "…" [--force]            finish a plan: it leaves plans, hanging, serve tabs, /all; milestones and log entries —
//                                                       in report and "Done". Open stages — refusal with a list; --force — anyway
//   aiplan reopen <name> --why "…"                      bring back a closed plan
//   aiplan off [D [D2]] [--who P] [--why "…"] [--rm D]  days off: common for everyone (without --who) or for a person; list · add · remove
//   aiplan person <key> "<name>" [--color #hex]          assignee (common for all plans); aiplan people — the list; --shared — the server's directory (also for off)
//   aiplan access ls · access add|rm <account_id>… --why "…" · access on|off --why "…" [--local]   access to the shared service: mode and who
//                                                       has it, grant, revoke, "by list" mode on/off — admin of the gateway;
//                                                       the server when PLAN_URL is set, --local — the local base
//   aiplan hanging [--kind check|observe|owner|pilot|goal|card|external|stale|late] [--older-than N] [--overdue] [--plain] [--mine] [--own | --all-agents | --agent K]   (--mine — on the server only your own)
//                                                      in an agent session — this agent's stages and nobody's, others' — a line "agent X has: N";
//                                                      --all-agents — everything; --agent K — only agent K's stages; --own — only the session agent's stages; --plain — the same selection, output as lines for a hook
//                                                      hanging across all plans: waits for a decision, waits for something external, deployed without closing,
//                                                      a report that waits for a check, stale, late.
//                                                      --plain — lines "plan/key<TAB>kind<TAB>date<TAB>title" for hooks and scripts
//   aiplan init <name> "<title>" [--milestone K] [--baseline D] [--shared] [--inbox] [--agent A] [--ref <kind>:<ext_id>] [--hours N] [--due "<when>"]   a new plan locally; --shared — right on the server; --goal — the old name of --milestone
//                                                       --inbox — an "outside programs" plan (a log entry without a stage and without a mark — only in it)
//                                                       --ref — with an external reference: a retry of the same reference returns the plan it already points at
//   aiplan track <key> "<title>" [--color #hex] [--agent A|-]   a track (exists — rename/recolor); aiplan track <key> --rm — delete an empty one
//   aiplan set-plan --agent A|-                         the plan's agent. The agent (--agent of init, set-plan, track, add, set) — whose hands do the
//                                                       work: a short name — an agent of your account (created), <account>.<name> — an existing
//                                                       agent; "-" — remove. The most specific one applies: stage → track → plan; none — the agent
//                                                       of the last start. The assignee (--who) is a person, the agent is separate
//   aiplan add <key> <track> "<title>" <dur> [--note "…"] [--waits a,b] [--after D] [--mr repo!N] [--who P] [--agent A] [--card <id|Kaiten link>] [--ref <kind>:<ext_id>] [--hours N] [--due "<when>"] [--unplanned --why "…" [--from S]] [--check mr|protocol|schema|research|decision] [--checker P]
//                                                       --ref — with an external reference: a retry of the same reference returns the stage it already points at
//                                                       --check — how the result is confirmed, --checker — who accepts it (without a checker the plan
//                                                       owner and co-owners do): a stage that names a check does not close on done, it reports
//                                                       (aiplan accept / reject below)
//                                                       --card — in the same step link the stage to a Kaiten card (aiplan card link; the card
//                                                       is created and linked, the stage is its first stage)
//                                                       --unplanned — the stage is unplanned (only by hand; visible in ls, on the Gantt and in the report): --why no
//                                                       shorter than a question — where it came from, who/what caused it, why it cannot wait;
//                                                       --from — the source: a stage plan/key, MR repo!N, a link or text;
//                                                       <dur> = - — no estimate (only with --unplanned): the measure is the actual, without a baseline and deviation
//                                                       --before K / --after-item K — right into place: before / after stage K of the same track
//   aiplan about "<text>"                              plan description: what the program is, why, how it ends (under the page title)
//   aiplan describe <key> "<text>"                     stage description (visible in the panel and the Gantt tooltip; URLs and repo!N — links)
//   aiplan set <key> [--title "…"] [--dur N|-] [--track T] [--after D|-] [--waits a,b|-] [--mr repo!N] [--who P|-] [--agent A|-] [--check mr|protocol|schema|research|decision|-] [--checker P|-]   edit a stage
//                                                    (--waits: a key of this plan or <plan>/<key> — a stage of another plan in this base)
//                                                    --check / --checker: how the result is confirmed and who accepts it ("-" — remove; a removed
//                                                    check removes the checker with it). A close recorded before the check was set stays a close
//                [--rollout N --unit "…"] [--rollout -]   the stage's rollout target (a number 1…10⁹ and a unit only together; "-" — remove): waves —
//                                                       the stage's pilots (an extension is the same wave), total coverage — the sum of the waves' coverage against the target
//                [--unplanned --why "…" [--from S] | --planned | --unplanned -]   unplanned · planned (removes the "Unmarked" hint) · remove the mark
//                (--dur - — unplanned without an estimate, the measure is the actual; back — --dur N)
//                [--before K | --after-item K]   manual row order: before / after stage K of the same track (--after is taken by the date);
//                (rows inside a track: an input — a stage being waited for — is always above the one waiting; standing before your own input — refusal;
//                before a stage pulled up as an input — stands above the one waiting for it; what "waits" does not tie — by manual order)
//   aiplan rename <plan> <new name>                    rename a plan (the uid is the same; the old name is an alias until it is taken)
//   aiplan rekey <plan>/<key> <new> · aiplan rekey <plan>:<track> <new>   change the key of a stage / track (journal and baseline follow the uid)
//   aiplan person <key> --rekey <new>                  change a person's key (stage assignee, days off, agents follow it)
//   aiplan drop <key> --why "…"                         drop a stage (an event in the journal; it leaves the Gantt and the calculation)
//   aiplan rm <key>                                     erase a stage without events (a typo); with events — drop
//   aiplan milestone <key>                              the plan's milestone (slack and the critical path up to it); goal — the old name (the same, with a warning)
//   aiplan area "<area>" | -                         the area of the plan's program (the page's "Areas" section); "-" — remove; plan owner only
//   aiplan ls [--track T] [--waiting]                   stages: status, forecast, slack, ● critical path
//   aiplan show <key>                                   a stage and its events; aiplan show <uuid> — a plan, stage, track, journal entry or person by uid;
//                                                       no such key — by the key's prefix: one — show it, several — candidates to stderr (code 2);
//                                                       aiplan show <plan name> — the hint aiplan ls --plan <name> to stderr (code 2)
//   aiplan find <text> [--plan P] [--all]              search stages: a case-insensitive substring in the key, title, description and track;
//                                                       open stages of open plans of both places; --plan — one plan; --all — also finished
//                                                       (done, dropped) and closed plans. A line: plan/key · status · dates · title,
//                                                       under it — a fragment of the description if it matched there. Empty — "not found" to stderr, code 1
//   aiplan start|deployed <key> [--at D]                start — also with --now "…" [--by D] [--held "…"]: "remaining" in the same step
//                                                       A session agent does not write to another's stage (the acting agent is a different one): start, mr, deployed,
//                                                       done, wait, now, pilot, check, pilot-close, pilot-pause, pilot-resume, pilot-next,
//                                                       pilot-amend, pilot-reopen — refusal (code 2); --take --why "…" — write
//                                                       and take the stage for yourself (the reason — a log entry of the stage). The agent silent > 24 h — the write passes.
//                                                       A person (without an agent) writes to any stage
//   aiplan now <plan>/<key> "<what remains>" [--by D] [--held "…"]   the stage's "remaining": free text, "when" (a date in the plan time zone) and "what holds it"
//                                                       (<plan>/Q-<n> in the text — a link to the question); aiplan now <key> - — remove. Visible in "Hanging" (by
//                                                       "when"), the panel, the Gantt tooltip, ls, show and the feed (--kind now)
//   aiplan ask <plan>[/<stage>[,<stage>…]] "<question>" [--option "…"]… [--rec "…"] [--cost "…"] [--to <person>|owner] [--due "<when>"]
//            [--part "<point>" [--title "…"] [--option "label[ :: explanation]"]… [--multi] [--rec N[,M]|"…"]]… | --parts-file f.json]
//                                                       a question to a decider: prints the id <plan>/Q-<n>; stages 0..n; options, recommendation, cost
//                                                       of waiting; the default addressee — the agent's owner (an agent asks) or the plan owner
//                                                       (a person asks). Several decisions — as points (1…10): flags after --part belong to it,
//                                                       --parts-file — the same points as a JSON array; in the output "· points N". The stage "waits for a decision"
//                                                       while it has an open question; start/wait do not clear it
//   aiplan answer <plan>/Q-<n> "<answer>" [--option N]   answer (the addressee or the plan owner); clears the stages' waiting. On an answered one —
//                                                       change the answer: a new record, the current is the last, earlier ones — in show; on a dropped one — refusal.
//                                                       By points: --part N [--option M[,K]] ["<text>"]… repeatable (a multi-point one without
//                                                       --part — refusal with a hint); in the output "answered k of n"
//   aiplan drop-question <plan>/Q-<n> --why "…"         drop a question (the asker, the addressee or the plan owner)
//   aiplan reopen-question <plan>/Q-<n> --why "…"       reopen an answered or dropped one (the asker, the addressee or the plan owner): stages
//                                                       again wait for the addressee; the answer — aiplan answer again
//   aiplan redirect <plan>/Q-<n> --to <person>|owner [--why "…"]   redirect (the addressee or the plan owner); the history — in show
//   aiplan questions [--plan P] [--open|--answered|--dropped|--all] [--who K] [--to K|owner] [--mine] [--json]   questions of both places (by default —
//                                                       open ones); show <plan>/Q-<n> or show <uuid> — the whole question; serve /questions — the window
//   aiplan review <key> --why "…" [--due "<when>"]      compatibility: a question to this stage (ask <plan>/<key> "<why>")
//   aiplan pilot <plan>/<key> "<name>" --where "…" --next "YYYY-MM-DD[ HH:MM]" [--criterion "…"] [--target N --unit "…"] [--threshold "<name><op>number"]…   a pilot inside a stage: prints the id
//                                                       <plan>/P-<n>; an open pilot puts the stage under observation (as after deployed). Anyone who
//                                                       can see the plan may create one; the next check — in the plan time zone (a date without a time — until the end of the day).
//                                                       --criterion is required only while the stage has no pilots yet: the next one takes the criterion and
//                                                       thresholds (without --threshold) of the last wave
//   aiplan check <plan>/P-<n> "<result in one line>" [--next "…"] [--covered k[/n]] [--metric name=number]…   a pilot check: a line of history and of the feed;
//                                                       coverage k — against the current target, k/n — sets a new target; metrics — compared with the pilot's thresholds;
//                                                       --next — the next check, without it — "waits for a decision"
//   aiplan pilot-close <plan>/P-<n> --accept|--rollback --why "…" | --extend "<name of the next one>" [--where "…"] [--next "…"] [--why "…"] [--target N --unit "…"] [--threshold …]
//                                                       outcome (the stage's assignee, the creator or the plan owner): accepted · rolled back · extended
//                                                       by the next pilot of the same stage (the same criterion and coverage target; where and the check — as before if not
//                                                       given). The last open one accepted — the hint aiplan done <stage> --effect (does not close)
//   aiplan pilots [--plan P] [--all]                    pilots of both places: open ones by the nearest check; --all — also closed ones;
//                                                       show <plan>/P-<n> or show <uuid> — the whole pilot; serve /pilots — the "Pilots" window
//   aiplan pilot-pause <plan>/P-<n> --why "…"           pause the observation: the check is not overdue, the pilot does not wait for a decision; to lift — pilot-resume.
//   aiplan pilot-resume <plan>/P-<n> --next "…" [--why "…"]  Resume, reschedule and pause — the pilot's check rights; the next check — from --next
//   aiplan pilot-next <plan>/P-<n> --next "…" --why "…" reschedule the next check of an open pilot without recording a check
//   aiplan pilot-amend <plan>/P-<n> [--where "…"] [--criterion "…"] [--target N --unit "…"] [--threshold …]… --why "…"
//                                                       edit the fields of an open pilot (a journal entry; the view — the current fields, the edit history in show;
//                                                       --threshold sets the thresholds whole; past checks are compared against the thresholds at their time)
//   aiplan pilot-reopen <plan>/P-<n> --why "…" [--next "…"]  reopen an accepted/rolled-back one (the pilot outcome rights): a continuation
//                                                       P-m is created with the current fields (the same wave), the reopened one — "accepted · reopened → P-m";
//                                                       an extended one — refusal (it already has a continuation)
//   aiplan goal add "<statement>" --metric <name> --unit "…" --base N[/M] [--base-at D] --target N[/M] --better less|more [--due D] [--every N] [--why "…"]
//   aiplan goal add "<statement>" --metric <name> --units [--unit "…"] [--base-at D] [--due D] [--every N] [--why "…"]
//                                                       a goal above plans with a metric: id G-<n>; lives on the server with PLAN_URL, otherwise in
//                                                       the local base (--local — explicitly local). A ratio — "N/M" (the denominator sets the ratio kind);
//                                                       base = target — refusal; every — days between measurements (7 by default); only the owner edits the goal.
//                                                       --units — a unit-list goal: no base/target numbers, the target is the whole list, a measurement — only --items
//   aiplan goal set G-<n> [--title "…"] [--unit "…"|-] [--why "…"|-] [--base N[/M]] [--base-at D|-] [--target N[/M]] [--due D|-] [--every N] [--units] --reason "…"
//                                                       edit the measure (owner only; --reason is required; "-" removes unit/why/base-at/due;
//                                                       --units — turn the goal into a unit list (there is no way back);
//                                                       the edit history — in show, the view — the current fields)
//   aiplan goal skip G-<n> <key> --why "…" · aiplan goal unskip G-<n> <key> [--why "…"]
//                                                       skip a unit of the last list of a unit-list goal and undo it (goal owner only);
//                                                       a skipped unit is out of N, it lives between measurements by key
//   aiplan goal reach G-<n> [--why "…"]                    the goal is reached (owner; only if the last measurement reached the target — otherwise refusal
//                                                       with the current number); aiplan goal cancel G-<n> --why "…" — the goal is no longer needed
//   aiplan goal pause G-<n> --why "…" · aiplan goal resume G-<n> [--due D] [--why "…"]
//                                                       pause the goal and back (owner; on pause measurements are accepted, the goal does not hang)
//   aiplan goal reopen G-<n> --why "…"                     return to a reached or cancelled goal (owner) — it is set again
//                                                       (there is no goal close any more — a person chooses the transition: reach or cancel)
//   aiplan goal link G-<n> <plan>/<key> · aiplan goal unlink G-<n> <plan>/<key> [--why "…"]
//                                                       the stage works toward the goal (the goal owner or whoever writes events of the stage's plan)
//   aiplan measure G-<n> <number>[/N] [--at "YYYY-MM-DD[ HH:MM]"] --source "…"   a metric measurement (anyone who sees the goal): a ratio — "k/N",
//                                                       the kind must match the goal; the same day, source and value — not a second point
//   aiplan measure G-<n> --items <file.json|-> [--at "…"] --source "…"   a unit-list goal measurement: a JSON array [{ key, title?, status: done|todo,
//                                                       item?: "<plan>/<key>" }] (up to 10 000); the same day, source and the same list — not a second point
//   aiplan goals [--all] [--json] · aiplan show G-<n>   the list of goals (by default set and paused ones; --all — all states,
//                                                       the line shows the state) and the whole goal; serve — the "Goals" window
//   aiplan card link <plan>/<key> <id|Kaiten link> [--move] --why "…"   link a stage to a Kaiten card: the card is read
//                                                       from Kaiten with YOUR key (PLAN_KAITEN_TOKEN / KAITEN_TOKEN — the service
//                                                       has no key, it accepts a ready snapshot) and created (C-<n>) with the link.
//                                                       The stage already has another card — refusal, --move — move it
//                                                       (in the journal — a removal and a new link). The right — as for editing a stage: the stage's
//                                                       holder or the plan owner
//   aiplan card unlink <plan>/<key> --why "…"         remove the stage's link to the card (a new journal entry; earlier ones do not change)
//                                                       On the first active link a back link to the plan is set on the card in Kaiten
//                                                       ("plan: stages", PLAN_PUBLIC_URL), on removing the last one it is removed —
//                                                       also with your key; a Kaiten refusal — a warning, the link in the plan stays,
//                                                       retry — cards refresh
//   aiplan card <C-n|id|Kaiten link> [--json]        a card: the snapshot, stages across visible plans and a summary of them (planned ·
//                                                       in progress · waits · finished); read in the local base and on the server
//   aiplan cards [--open] [--plan P] [--json]          linked cards (--open — the summary is not finished): all visible plans of both places
//                                                       or one plan (--plan)
//   aiplan cards refresh [--limit N]                   re-read linked cards from Kaiten with YOUR key into both places (a snapshot —
//                                                       when fields change; budget — no more than N=50 cards per place per call)
//                                                       and retry failed back links; the service has no timer —
//                                                       an agent re-reads, later Kaiten will send a webhook itself
//   aiplan wait <key> --why "…"                         waits for something external (a queue, another person, a deadline) — not a decision
//   aiplan mr <key> <repo!N>
//   aiplan done <key> --effect "…" [--mr repo!N] [--at D]   the effect is required; a stage that names a check (--check) does not close:
//                                                       it reports ("reported", it waits for a check) — stages that wait for it may start
//   aiplan accept <plan>/<key> --evidence "<text or link>" [--why "…"]   accept a report: the stage's checker (without a checker — the plan
//                                                       owner and co-owners) closes it (done, verified); the evidence goes into the journal
//                                                       (effect, 1…2000). The assignee does not accept its own stage, nor its agent
//   aiplan reject <plan>/<key> --why "…"   the report is not accepted: the stage is back in work (progress), the reason is in the journal;
//                                                       a new done reports again
//   aiplan shift <key> <+N|-N> --why "…"                duration ±N working days
//   aiplan hitch <key> "<what got in the way>" [--cost 0.5d] [--at D]   hitch: a stage event, does not change status; the cost — working days, fractional
//   aiplan fix <plan>/<key> <n> --annul|--restore|--at "YYYY-MM-DD[ HH:MM]" --why "…"   a fix of a stage event: n — the number in the history
//                                                       (aiplan show <plan>/<key> prints with numbers, they are stable); annul — do not count the status
//                                                       by the event, restore — bring it back, at — another time, without breaking the neighbours' order; --why is required
//   aiplan log "<what was done>" [--item P/K | --plan P [--unplanned --why "…" [--from S]]] [--mr repo!N,…] [--who P] [--at D]
//                                                       --item — also with --now "…" [--by D] [--held "…"]: the stage's "remaining" in the same step
//                                                       in a program plan — only against a stage (--item) or unplanned without a stage (--unplanned --why);
//                                                       --plan without them — only an "outside programs" plan (init --inbox; owner)
//                                                       log entry: a record closed at once (L-<n>), without dates and dependencies; the plan — explicitly (outside programs — owner)
//   aiplan log [--since D] [--plan P]                    log entries
//   aiplan feed [--plan P] [--who K] [--via human|agent|ui|cli|legacy] [--ev E|log|park|unpark|ask|answer|reanswer|unask|reopen|redirect|now|pilot|check|accept|reject|rollback|extend] [--kind event|log|park|question|now|pilot] [--since D] [--limit N] [--before C]
//                                                       feed: events, log entries and "parked" (⏸ parked / ▶ unparked) by write time, newest on top —
//                                                       who (an agent — "agent X · owner"), through what, what; kind: event — events, log — log entries, park — parked/unparked
//   aiplan apply <plan.json> [--why "…"] [--yes]         rebuild the plan's structure whole (tracks, stages, milestone): without --yes — only the difference;
//                                                       a stage missing from the file: with events — dropped (drop), without — erased
//   aiplan rebaseline --why "…"                          fix the current forecast as the new baseline (after an agreed rebuild)
//   aiplan check                                         checks of the plan and the journal
//   aiplan slip                                          the forecast against the baseline
//   aiplan report [--since D] [--plan P]                 milestones (closed stages with an effect) and log entries — markdown for a report; without --plan — all plans
//   aiplan report --day [D] | --week [D] [--plan P] [--json] the report of a day (in the plan time zone, today by default) or of the Mon–Sun week that contains D: done ·
//                                                       in progress (what moved) · unplanned · hitches with their cost · time (estimate against actual) ·
//                                                       waits for a decision; log entries — as a folded line under their stage, without a stage — at the end
//   aiplan task-report [--from D --to D] [--area A] [--json]  the task report: per plan of an area over a period (default — this week) —
//                                                       readiness, plan, forecast, indicator, assignee, stage counts, dynamics (markdown table)
//   aiplan build [--out file.html]                       the Gantt as one file (ui/*.js), by default in the current directory: <plan>.gantt.html
//   aiplan serve [--port 7400]                           a local page of all plans (127.0.0.1): a feed of sections and "Hanging",
//                                                       /all — all plans as one Gantt with people's load, /p/<plan>, /hanging, /done — done, /feed — the feed,
//                                                       /questions — questions: the tabs "Open" (?state=open) and "Answered and dropped"
//                                                       (?state=done); answering, changing the answer, reopening from the window — only with the page token,
//                                                       /pilots — pilots: the tabs "Open" (?state=open) and "Closed" (?state=closed), without writes,
//                                                       /s/<uuid> — a permanent link (plan, stage, entry, question, pilot) → the current address,
//                                                       /boards — boards, /b/<space>/<key> — a board: moving, adding, editing and commenting cards — only with the page token
//   aiplan sql "<SQL>"                                   SQL over the base (read-only) + a temporary table state (the fold:
//                                                       status, start, end, base_start, base_end, slack, critical, effect)
//   aiplan import <plan.json> [--events f.jsonl] --plan <name> [--shared]   move a plan from JSON: takes all journals of the file (events,
//                                                       log entries, baseline snapshots, closes, parks, questions, "remaining", pilots, fixes, promises);
//                                                       --events — events also from jsonl (both inputs add up, a repeated uid — refusal);
//                                                       --shared — to the server; the client reads the files
//   aiplan export [--structure]                          the whole plan with all journals — JSON to stdout (a move: the input of aiplan import);
//                                                       --structure — only the structure (the input for apply)
//   aiplan migrate [--dry-run]                           the Postgres schema version (the base — PLAN_PG_URL): apply the missing
//                                                       migrations src/migrations in plan_schema; --dry-run — only the list of what will be applied
//   aiplan migrate-identity --map key=<id>[:<email>][,…] [--owner <key>] [--merge from=to[,…]]   move to the shared service (only the local
//                                                       base, without PLAN_ACTOR): accounts of the gateway for people; --owner — the owner of your plans without
//                                                       an owner; --merge — stages of assignee from → to, from — an agent with owner to
import { readFileSync, writeFileSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "./core.mjs";
import * as kaiten from "./kaiten.mjs";
import * as remote from "./remote.mjs";
import { sessionAgent } from "./session.mjs";
import { todayTz, tzDay, tzMinute } from "./tz.mjs";
import { REMOTE_DENY } from "./authz.mjs";
import { plansParam, areaParam, boardAddr, boardQueryOf, taskReportQueryOf } from "./ui/route.mjs";
import { openPgSync } from "./pgsync.mjs";
import { codeSchemaVersion, migrate as pgMigrate, migrationsIn, schemaVersion as pgSchemaVersion } from "./migrate.mjs";
// output into a pipe — with a blocking write: commands print and call process.exit() right away, and an async write into a pipe then loses the tail
// (2026-11-23: a 34 KB help in the regression's $(…) was cut at 8 KB — a false FAIL; any large output could be cut the same way)
for (const st of [process.stdout, process.stderr]) st._handle?.setBlocking?.(true);

// node writes stdout/stderr into a pipe asynchronously: the start goes into the kernel buffer (8 KiB), the tail stays in the stream's
// queue — and process.exit() throws the queue away, and neither needDrain nor the stream state says so. The regression takes
// output through a pipe ($(...) and `plan | node`): on a loaded machine large outputs (aiplan help, goals --json)
// were cut at the buffer's capacity — broken JSON and help without its tail. For non-tty we make output synchronous, as it already
// is for a tty and a file: writeSync hands the buffer to the kernel whole. We wait for the reader as long as needed — it sets the pace (on
// an overloaded machine node read report --json ~>600 KiB slower than five seconds for the whole output, and a budget
// "for the whole write" cut the tail); we stop writing only if the reader has NOT moved for 5 s (a 0.1 s pause between
// attempts) — otherwise it is hung and the process has nowhere to write; a dead pipe (EPIPE) — we silently write into nowhere, the command does not fail
if (!process.stdout.isTTY || !process.stderr.isTTY) {
    const WAKE = new Int32Array(new SharedArrayBuffer(4));
    for (const out of [process.stdout, process.stderr]) {
        if (out.isTTY) continue;
        const fd = out.fd;
        out.write = (chunk, enc, cb) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === "string" && enc ? enc : "utf8");
            let off = 0;
            let moved = Date.now();
            while (off < buf.length) {
                try {
                    const n = writeSync(fd, buf, off);
                    if (n > 0) moved = Date.now();
                    off += n;
                } catch (e) {
                    if ((e.code !== "EAGAIN" && e.code !== "EWOULDBLOCK" && e.code !== "EBUSY") || Date.now() - moved > 5000) break;
                    Atomics.wait(WAKE, 0, 0, 100);
                }
            }
            const f = typeof enc === "function" ? enc : typeof cb === "function" ? cb : null;
            if (f) queueMicrotask(f);
            return true;
        };
    }
}
// the command's name in what the CLI prints (hints, usage, refusals): PLAN_CMD, when the tool is installed under another name (a
// wrapper "plan" in a team's tools repo). Agents run hints as written, so a hint must name the command they actually have
const CMD_NAME = String(process.env.PLAN_CMD ?? "").trim();
if (CMD_NAME && CMD_NAME !== "aiplan" && /^[A-Za-z0-9_./-]{1,64}$/.test(CMD_NAME)) {
    const re = /(?<![\w./-])aiplan(?=[ \t][a-z-]|:)/g;
    for (const out of [process.stdout, process.stderr]) {
        const w = out.write.bind(out);
        out.write = (chunk, enc, cb) => w(Buffer.isBuffer(chunk) ? chunk : String(chunk).replace(re, CMD_NAME), enc, cb);
    }
}

// CLI: argv → a core function (core.mjs) → print. A core refusal — PlanError: "plan: <text>", exit code 2, a rights refusal — 3.
const { PlanError } = core;

// ── arguments ────────────────────────────────────────────────────────────────────────────────────────────
// flags — anywhere in the line; the command — the first positional argument
const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let n = 0; n < argv.length; n++) {
    if (argv[n].startsWith("--") && argv[n].length > 2) { const k = argv[n].slice(2); const v = argv[n + 1] !== undefined && !argv[n + 1].startsWith("--") ? argv[++n] : true; flags[k] = v; }
    else pos.push(argv[n]);
}
let cmd = pos.shift() ?? (flags.help || flags.h ? "help" : undefined);
// goals (since 2026-11-20): the command is goal/goals; the plan's milestone is only milestone (the old `goal <stage>` — refusal with a hint).
// Inside the CLI the goals command is called outcome (as in the core and the tables); outside there is no such name
// goal states (since 2026-11-21): close stays in the list so that the refusal comes from the core with the hint reach | cancel
const GOAL_SUBS = ["add", "set", "reach", "cancel", "pause", "resume", "reopen", "close", "link", "unlink", "skip", "unskip"];
if (cmd === "outcome" || cmd === "outcomes") { console.error(`aiplan: goals — aiplan ${cmd === "outcome" ? "goal" : "goals"} …`); process.exit(2); }
if (cmd === "goal") {
    if (!GOAL_SUBS.includes(pos[0])) { console.error(`aiplan: goal is for goals: aiplan goal ${GOAL_SUBS.join("|")} …; the plan's milestone — aiplan milestone <stage>`); process.exit(2); }
    cmd = "outcome";
} else if (cmd === "goals") cmd = "outcomes";
function die(m) { console.error(`aiplan: ${m}`); process.exit(2); }
// repeated flags (--threshold, --metric — like ask --option): all values in the given order; an empty flag — refusal; f — parsing by the core (PlanError → "plan: …", code 2)
const repeated = (name, f, usage) => argv.flatMap((x, n) => {
    if (x !== `--${name}`) return [];
    if (argv[n + 1] === undefined || argv[n + 1].startsWith("--")) die(usage ?? `--${name}: a value is needed`);
    try { return [f(String(argv[n + 1]))]; } catch (e) { if (e instanceof PlanError) die(e.message); throw e; }
});
if (!cmd || cmd === "help" || cmd === "-h") {
    const txt = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
    console.log(txt.slice(1, txt.findIndex((l, i) => i >= 1 && !l.startsWith("//"))).map((l) => l.slice(3)).join("\n"));
    process.exit(0);
}
// aiplan migrate — the Postgres schema version: the base — PLAN_PG_URL; does not open the local base (PLAN_DB)
if (cmd === "migrate") {
    const USAGE = "migrate [--dry-run] (the base — PLAN_PG_URL)";
    if (pos.length) die(USAGE);
    if (flags["dry-run"] !== undefined && flags["dry-run"] !== true) die(USAGE);
    const pgUrl = process.env.PLAN_PG_URL;
    if (!pgUrl) die('migrate: a Postgres base is needed — PLAN_PG_URL="postgres://user@host:5432/plan"');
    let pdb = null;
    try {
        pdb = openPgSync(pgUrl);
        if (flags["dry-run"] === true) {
            const cur = pgSchemaVersion(pdb);
            const pending = migrationsIn().filter((f) => f.version > cur);
            console.log(pending.length ? `will be applied: ${pending.map((f) => f.name).join(", ")} (v${cur} → v${codeSchemaVersion()})` : `schema is up to date: v${cur}`);
        } else {
            const r = pgMigrate(pdb);
            console.log(r.applied.length ? `schema: v${r.from} → v${r.to} (${r.applied.join(", ")})` : `schema is up to date: v${r.to}`);
        }
    } catch (e) { die(e.message); } finally { pdb?.close(); }
    process.exit(0);
}
// the local base is Postgres only (--db / PLAN_DB = postgres://…; there is no SQLite engine). A file path —
// refusal with a hint. Not set — there is no local place: commands go to the server (PLAN_URL), and whatever needs the local base
// (an own plan, sql, serve, publish, mirror, draft --local, migrate-identity …) refuses with one line NO_LOCAL (code 2)
// an empty PLAN_DB in the environment is "no local base" (a project's settings clear a stale one this way); an empty --db is a mistake
const DB_PATH = flags.db ?? (process.env.PLAN_DB || null);
if (DB_PATH === true || DB_PATH === "") die("--db postgres://user@host:5432/plan (or PLAN_DB)");
if (DB_PATH != null && !/^postgres(ql)?:\/\//.test(DB_PATH)) die(core.PG_ONLY(DB_PATH));
const LOCAL = DB_PATH != null;
const NO_LOCAL = "no local base: set PLAN_DB=postgres://user@host:5432/plan (without it plan works only with the server — PLAN_URL, env or ~/.config/aiplan/env)";
if (!LOCAL && !remote.URL_) die(NO_LOCAL);
// commands of the local base itself (authz.REMOTE_DENY without build — its server plan is built by the client; mirror and backup) — refusal at once without it
if (!LOCAL && ((REMOTE_DENY.has(cmd) && cmd !== "build") || cmd === "mirror")) die(NO_LOCAL);
// "sql is read-only" — a read-only transaction ("cannot execute … in a read-only transaction"); the text is reduced to the word readonly
const sqlErr = (e) => `sql: ${/in a read-only transaction/i.test(e.message) ? `readonly — ${e.message}` : e.message}`;
// without a local base — a stub store: any access of the core to it is the NO_LOCAL refusal (one line, code 2), not a stack trace
const s = LOCAL ? core.openStore(DB_PATH) : new Proxy({}, { get: (_, k) => (k === "then" || typeof k === "symbol" ? undefined : die(NO_LOCAL)) });
const SESSION = sessionAgent(); // the session agent: PLAN_AGENT or the Claude Code session name (session.mjs)
const VIA = core.VIAS.has(SESSION.via) ? SESSION.via : "cli";
let actorEnv = null;
if (process.env.PLAN_ACTOR) { try { actorEnv = JSON.parse(process.env.PLAN_ACTOR); } catch { die("PLAN_ACTOR is not JSON"); } }
if (actorEnv !== null && (typeof actorEnv !== "object" || Array.isArray(actorEnv) || actorEnv.id == null)) die("PLAN_ACTOR — an object { id, email?, name?, roles? }");
const ctx = { actor: actorEnv && LOCAL ? core.withActor(s, actorEnv) : null, via: VIA };
const MR_URL = String(process.env.PLAN_MR_URL ?? "").trim() || null;
const KAITEN = /https?:\/\/[^\s]*kaiten\.ru\/[^\s]*?(\d{5,})\/?(?=[\s)]|$)/;
const mdMr = (m) => { const [r, n] = m.split("!"); return MR_URL ? `[${m}](${MR_URL.replace("{repo}", r).replace("{n}", n)})` : m; };
const mdKaiten = (...texts) => { for (const x of texts) { const k = x && x.match(KAITEN); if (k) return `[Kaiten ${k[1]}](${k[0]})`; } return "⚠️ none"; };
// the cost of a hitch: 0.5 → "0,5 work days"
const fmtCost = (n) => (n > 0 && n < 0.05 ? "< 0.1 work days" : `${String(Math.round(n * 10) / 10)} work days`);
// --unplanned requires --why: where the stage came from
// manual order of a stage: --before <key> / --after-item <key> (--after is taken by the "not before" date) — a neighbour in the same track of this plan
const orderFlags = (c) => {
    const b = flags.before, a = flags["after-item"];
    if (b !== undefined && a !== undefined) die(`${c}: --before or --after-item, not both`);
    if (b === true || a === true) die(`${c} ${b === true ? "--before" : "--after-item"} <key of a stage in the same track>`);
    return { ...(b !== undefined ? { before: String(b) } : {}), ...(a !== undefined ? { after_item: String(a) } : {}) };
};
// where the stage landed: above / below the anchor stage, when the neighbour is pulled up as the anchor's input (the rule "an input is above the one waiting")
const placed = (key, r) => (r?.placed ? ` — landed ${flags.before !== undefined ? "above" : "below"} ${r.placed.anchor}: ${r.placed.to} is an input of ${r.placed.anchor}, and an input stands above the one waiting` : "");
// "remaining" by flag (start, log --item, now): --now "…" (or "-" — remove), --by D, --held "…"; without --now — null (do not touch)
const nowFlags = (c) => {
    const has = (f) => flags[f] !== undefined;
    if (!has("now")) { if (has("by") || has("held")) die(`${c}: --by and --held go together with --now "<what remains>"`); return null; }
    for (const f of ["now", "by", "held"]) if (flags[f] === true) die(`${c} --now "<what remains>" [--by YYYY-MM-DD] [--held "<what holds it>"] (to remove — --now -)`);
    const text = String(flags.now);
    return text === "-" ? { text: null } : { text, ...(has("by") ? { by: String(flags.by) } : {}), ...(has("held") ? { held: String(flags.held) } : {}) };
};
// the "remaining" line in the output: "text · by dd.mm · held by: …"
const nowLine = (n) => (!n ? "removed" : `${n.text}${n.by ? ` · by ${n.by.slice(8, 10)}.${n.by.slice(5, 7)}` : ""}${n.held ? ` · held by: ${n.held}` : ""}`);
const saidNow = (place, plan, key, r) => console.log(`recorded [${PLACE[place].tag}]: ${r.at} ${plan}/${key} remaining — ${nowLine(r.now)}`);
const unplannedWhy = (c) => (flags.why && flags.why !== true ? String(flags.why) : typeof flags.unplanned === "string" && flags.unplanned !== "-" ? flags.unplanned : die(`${c} --unplanned: --why "where it came from" is needed (to remove the mark — set <key> --unplanned -)`));

// ── two places to store: the local base and the shared service (PLAN_URL) ───────────────────────────────────────────
// A plan lives in exactly one place; a command goes where it is (remote.routeOf). Printing uses the same lines for both places:
// core operations and REST return the same data, only the place of the write and the log entry id differ (local — L-<n>@local, server — L-<n>)
const PLACE = { local: { tag: "local", suffix: "@local" }, remote: { tag: "server", suffix: "" } };
const URL_ = remote.URL_;
// core operation → [method, path, body] of the shared service's REST (shared.mjs); a local plan — the same core operation over its own base
const enc = encodeURIComponent, pp = (n) => `/api/plans/${enc(n)}`;
const qs = (o) => { const e = Object.entries(o).filter(([, v]) => v != null); return e.length ? `?${new URLSearchParams(e.map(([k, v]) => [k, String(v)]))}` : ""; };
const noNull = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
const SINCE0 = "0000-00-00", since = (x) => (x === SINCE0 ? "1970-01-01" : x); // "for all time": the service accepts only a real date
// the card path segment (GET /api/cards/<ref>): C-<n>, uid — as is; a Kaiten link is folded into an id (a segment never has "/")
const cardPathRef = (ref) => (core.CARD_RE.test(ref) || core.UUID_RE.test(String(ref)) ? String(ref).trim() : kaiten.cardRefId(ref));
const REST = {
    listPlans: ({ all } = {}) => ["GET", `/api/plans${qs({ all: all ? 1 : 0 })}`],
    initPlan: (b) => ["POST", "/api/plans", noNull(b)],
    importPlan: (b) => ["POST", "/api/plans", b],
    closePlan: (n, { why, force }) => ["POST", `${pp(n)}/close`, { why, force }],
    reopenPlan: (n, { why }) => ["POST", `${pp(n)}/reopen`, { why }],
    rebaseline: (n, { why }) => ["POST", `${pp(n)}/rebaseline`, { why }],
    ownerList: (n) => ["GET", `${pp(n)}/owners`],
    ownerAdd: (n, b) => ["POST", `${pp(n)}/owners`, b],
    ownerRemove: (n, b) => ["POST", `${pp(n)}/owners/rm`, b],
    boardList: ({ archived } = {}) => ["GET", `/api/boards${qs({ archived: archived ? 1 : null })}`],
    boardView: (a, f = {}) => ["GET", `/api/boards/view${qs({ board: a, assignee: f.assignee, label: f.label, due_before: f.dueBefore, overdue: f.overdue ? 1 : null, q: f.q, archived: f.archived ? 1 : null })}`],
    boardAdd: (b) => ["POST", "/api/boards", noNull(b)],
    boardSet: (a, b) => ["POST", "/api/boards/set", noNull({ ...b, board: a })],
    colAdd: (a, b) => ["POST", "/api/boards/col", noNull({ op: "add", board: a, title: b.title, after: b.after, wip: b.wip })],
    colRename: (a, c, b) => ["POST", "/api/boards/col", { op: "rename", board: a, col: c, title: b.title }],
    colMove: (a, c, b) => ["POST", "/api/boards/col", noNull({ op: "move", board: a, col: c, after: b.after })],
    colWip: (a, c, b) => ["POST", "/api/boards/col", { op: "wip", board: a, col: c, wip: b.wip ?? null }],
    colRemove: (a, c) => ["POST", "/api/boards/col", { op: "rm", board: a, col: c }],
    cardAdd: (a, b) => ["POST", "/api/kcards", noNull({ ...b, board: a })],
    cardShow: (r) => ["GET", `/api/kcards/${enc(r)}`],
    cardSet: (r, b) => ["POST", `/api/kcards/${enc(r)}/set`, Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined))],
    cardMove: (r, b) => ["POST", `/api/kcards/${enc(r)}/move`, noNull(b)],
    cardComment: (r, text) => ["POST", `/api/kcards/${enc(r)}/comment`, { text }],
    cardArchive: (r, b) => ["POST", `/api/kcards/${enc(r)}/archive`, noNull(b)],
    // external references (ext_refs) — the names match the core's exports (executor local): a reference is <kind>:<ext_id>,
    // a target is <plan>, <plan>/<key> or K-<n>; the meaning and the rights are the core's (refFind, refList, refAdd)
    refFind: (ref) => ["GET", `/api/refs${qs({ ref })}`],
    refList: (target) => ["GET", `/api/refs/ls${qs({ target })}`],
    refAdd: (target, ref) => ["POST", "/api/refs", { target, ref }],
    // promise (009) — the names match the core's exports (executor local): one record of the promise journal (promiseSet) and the
    // current promise with its history (promiseShow — GET ?key=|?question=). The body is not noNull: null withdraws a field, an
    // absent one keeps the previous value; the meaning and the rights are the core's (promiseSet, promiseOf, promiseHistory)
    promiseSet: (n, t) => ["POST", `${pp(n)}/promise`, t],
    promiseShow: (n, t) => ["GET", `${pp(n)}/promise${qs(t)}`],
    // named snapshots (plan_snaps) — the names match the core's exports (executor local): a take, the list, one snapshot and
    // the difference of two moments; the meaning, the visibility and the rights are the core's (snapTake, snapList, snapShow, snapDiff)
    snapTake: (plans, name, { why } = {}) => ["POST", "/api/snaps", noNull({ plans, name, why })],
    snapList: (n) => ["GET", `${pp(n)}/snaps`],
    snapShow: (n, name) => ["GET", `${pp(n)}/snaps/${enc(name)}`],
    snapDiff: (n, a, b) => ["GET", `${pp(n)}/snaps-diff${qs({ a, b: b ?? "now" })}`],
    spaceList: () => ["GET", "/api/spaces"],
    spaceShow: (a) => ["GET", `/api/spaces/show${qs({ space: a })}`],
    spaceAdd: (b) => ["POST", "/api/spaces", noNull(b)],
    spaceGrant: (a, b) => ["POST", "/api/spaces/grant", { ...b, space: a }],
    spaceRevoke: (a, b) => ["POST", "/api/spaces/revoke", { ...b, space: a }],
    spaceSetVisibility: (a, v, b) => ["POST", "/api/spaces/visibility", { space: a, visibility: v, why: b.why }],
    spaceRename: (a, b) => ["POST", "/api/spaces/rename", noNull({ ...b, space: a })],
    spaceMove: (a, to, b) => ["POST", "/api/spaces/move", { space: a, to, why: b.why }],
    spaceRemove: (a, b) => ["POST", "/api/spaces/rm", { space: a, why: b.why }],
    planMoveSpace: (n, a, b) => ["POST", `${pp(n)}/move`, { space: a, why: b.why }],
    park: (n, { key, why }) => ["POST", `${key ? `${pp(n)}/items/${enc(key)}` : pp(n)}/park`, noNull({ why })],
    unpark: (n, { key, why }) => ["POST", `${key ? `${pp(n)}/items/${enc(key)}` : pp(n)}/unpark`, noNull({ why })],
    applyStructure: (n, { structure, why, dry }) => ["PUT", `${pp(n)}/structure${qs({ dry: dry ? 1 : 0 })}`, { structure, why }],
    exportPlan: (n, { structure } = {}) => ["GET", `${pp(n)}/export${qs({ structure: structure ? 1 : null })}`],
    planView: (n) => ["GET", pp(n)],
    rows: (n) => ["GET", `${pp(n)}/rows`],
    checkPlan: (n) => ["GET", `${pp(n)}/check`],
    itemView: (n, k) => ["GET", `${pp(n)}/items/${enc(k)}`],
    fixEvent: (n, k, u, b) => ["POST", `${pp(n)}/items/${enc(k)}/events/${enc(u)}/fix`, b],
    patchPlan: (n, f) => ["PATCH", pp(n), f],
    upsertTrack: (n, { key, title, color, agent }, mode) => (mode === "create" ? ["POST", `${pp(n)}/tracks`, { key, title, color, ...(agent != null ? { agent } : {}) }] : ["PATCH", `${pp(n)}/tracks/${enc(key)}`, { title, color, agent }]),
    removeTrack: (n, k) => ["DELETE", `${pp(n)}/tracks/${enc(k)}`],
    addItem: (n, i) => ["POST", `${pp(n)}/items`, i],
    patchItem: (n, k, f) => ["PATCH", `${pp(n)}/items/${enc(k)}`, f],
    removeItem: (n, k) => ["DELETE", `${pp(n)}/items/${enc(k)}`],
    addEvent: (n, k, e) => ["POST", `${pp(n)}/items/${enc(k)}/events`, { ...e, days: e.days == null || Number.isNaN(Number(e.days)) ? e.days : Number(e.days) }],
    addLog: (n, l) => ["POST", `${pp(n)}/logs`, noNull(l)],
    hangingView: ({ mine, agent, only, allAgents } = {}) => ["GET", `/api/hanging${qs({ mine: mine ? 1 : null, agent, for: only, all_agents: allAgents ? 1 : null })}`],
    findView: (o = {}) => ["GET", `/api/find${qs({ q: o.q, prefix: o.prefix, plan: o.plan, all: o.all ? 1 : null })}`],
    doneView: (o = {}) => ["GET", `/api/done${qs({ since: o.since && since(o.since), plan: o.plan })}`],
    reportView: (o = {}) => ["GET", `/api/report${qs({ from: o.from, to: o.to, plan: o.plan })}`],
    taskReportView: (o = {}) => ["GET", `/api/task-report${qs({ from: o.from, to: o.to, area: o.area })}`],
    feedView: (o = {}) => ["GET", `/api/feed${qs({ plan: o.plan, actor: o.actor, via: o.via, ev: o.ev, kind: o.kind, since: o.since, before: o.before, limit: o.limit })}`],
    logList: (o = {}) => ["GET", `/api/logs${qs({ since: o.since && since(o.since), plan: o.plan })}`],
    people: () => ["GET", "/api/people"],
    // access to the service — the names match the core's exports (executor local)
    accessList: () => ["GET", "/api/access"],
    accessGrant: (b) => ["POST", "/api/access/grant", b],
    accessRevoke: (b) => ["POST", "/api/access/revoke", b],
    accessEnable: (b) => ["POST", "/api/access/on", b],
    accessDisable: (b) => ["POST", "/api/access/off", b],
    upsertPerson: ({ key, name, color }) => ["PUT", `/api/people/${enc(key)}`, { name, color }],
    offList: ({ who } = {}) => ["GET", `/api/off${qs({ who })}`],
    setOff: ({ from, to, who, why }) => ["PUT", `/api/off/${enc(from)}${qs({ who })}`, noNull({ to, why })],
    removeOff: ({ day, who }) => ["DELETE", `/api/off/${enc(day)}${qs({ who })}`],
    renamePlan: (n, to) => ["POST", `${pp(n)}/rename`, { name: to }],
    rekeyItem: (n, k, to) => ["POST", `${pp(n)}/items/${enc(k)}/rekey`, { key: to }],
    rekeyTrack: (n, k, to) => ["POST", `${pp(n)}/tracks/${enc(k)}/rekey`, { key: to }],
    rekeyPerson: (k, to) => ["POST", `/api/people/${enc(k)}/rekey`, { key: to }],
    askQuestion: (n, b) => ["POST", `${pp(n)}/questions`, noNull(b)],
    answerQuestion: (n, q, b) => ["POST", `${pp(n)}/questions/${enc(q)}/answer`, noNull(b)],
    dropQuestion: (n, q, b) => ["POST", `${pp(n)}/questions/${enc(q)}/drop`, noNull(b)],
    redirectQuestion: (n, q, b) => ["POST", `${pp(n)}/questions/${enc(q)}/redirect`, noNull(b)],
    reopenQuestion: (n, q, b) => ["POST", `${pp(n)}/questions/${enc(q)}/reopen`, noNull(b)],
    questionView: (n, q) => ["GET", `${pp(n)}/questions/${enc(q)}`],
    questionsView: (o = {}) => ["GET", `/api/questions${qs({ plan: o.plan, state: o.state, who: o.who, to: o.to, mine: o.mine ? 1 : null })}`],
    // text null — remove (the field is required); by and held — only when given
    setNow: (n, k, b) => ["POST", `${pp(n)}/items/${enc(k)}/now`, { text: b.text ?? null, ...noNull({ by: b.by, held: b.held, at: b.at, take: b.take }) }],
    openPilotOn: (n, k, b) => ["POST", `${pp(n)}/items/${enc(k)}/pilots`, noNull(b)],
    checkPilot: (n, p, b) => ["POST", `${pp(n)}/pilots/${enc(p)}/check`, noNull(b)],
    closePilot: (n, p, b) => ["POST", `${pp(n)}/pilots/${enc(p)}/close`, noNull(b)],
    // pilot status operations (since 2026-11-20) — the names match the core's exports (executor local)
    pausePilot: (n, p, b) => ["POST", `${pp(n)}/pilots/${enc(p)}/pause`, noNull(b)],
    resumePilot: (n, p, b) => ["POST", `${pp(n)}/pilots/${enc(p)}/resume`, noNull(b)],
    nextPilot: (n, p, b) => ["POST", `${pp(n)}/pilots/${enc(p)}/next`, noNull(b)],
    amendPilot: (n, p, b) => ["POST", `${pp(n)}/pilots/${enc(p)}/amend`, noNull(b)],
    reopenPilot: (n, p, b) => ["POST", `${pp(n)}/pilots/${enc(p)}/reopen`, noNull(b)],
    pilotOne: (n, p) => ["GET", `${pp(n)}/pilots/${enc(p)}`],
    pilotsView: (o = {}) => ["GET", `/api/pilots${qs({ plan: o.plan, state: o.state })}`],
    // goals (since 2026-11-20) — the names match the core's exports (executor local); G-<n> in the path, a stage — "plan/key" in the body
    outcomeAdd: (b) => ["POST", "/api/outcomes", noNull(b)],
    outcomeView: (id) => ["GET", `/api/outcomes/${enc(id)}`],
    outcomesView: (o = {}) => ["GET", `/api/outcomes${qs({ state: o.state })}`],
    outcomeAmend: (id, b) => ["POST", `/api/outcomes/${enc(id)}/amend`, b],
    outcomeClose: (id, b) => ["POST", `/api/outcomes/${enc(id)}/close`, noNull(b)],
    // goal states (since 2026-11-21): state transitions — the same path as the pilots' transitions
    outcomeReach: (id, b) => ["POST", `/api/outcomes/${enc(id)}/reach`, noNull(b)],
    outcomeCancel: (id, b) => ["POST", `/api/outcomes/${enc(id)}/cancel`, b],
    outcomePause: (id, b) => ["POST", `/api/outcomes/${enc(id)}/pause`, b],
    outcomeResume: (id, b) => ["POST", `/api/outcomes/${enc(id)}/resume`, noNull(b)],
    outcomeReopen: (id, b) => ["POST", `/api/outcomes/${enc(id)}/reopen`, noNull(b)],
    outcomeLink: (id, b) => ["POST", `/api/outcomes/${enc(id)}/link`, b],
    outcomeUnlink: (id, b) => ["POST", `/api/outcomes/${enc(id)}/unlink`, b],
    measure: (id, b) => ["POST", `/api/outcomes/${enc(id)}/points`, noNull(b)],
    // goal units (since 2026-11-20): skipping a unit and undoing it (the goal owner); the unit list — in measure items
    outcomeSkip: (id, b) => ["POST", `/api/outcomes/${enc(id)}/skip`, b],
    outcomeUnskip: (id, b) => ["POST", `/api/outcomes/${enc(id)}/unskip`, noNull(b)],
    // cards (since 2026-11-22) — the names match the core's exports (executor local). Link/unlink — the stage path + /card;
    // the link body — { snap, why, move }: the CLI reads the snapshot from Kaiten with its own key and sends it ready (the service does not go to Kaiten),
    // the response has the back link action, which the CLI performs with the same key and reports the outcome of
    cardLink: (n, k, b) => ["POST", `${pp(n)}/items/${enc(k)}/card`, noNull(b)],
    cardUnlink: (n, k, b) => ["DELETE", `${pp(n)}/items/${enc(k)}/card`, noNull(b)],
    cardView: (ref) => ["GET", `/api/cards/${enc(cardPathRef(ref))}`],
    cardsView: (o = {}) => ["GET", `/api/cards${qs({ open: o.open ? 1 : null, plan: o.plan })}`],
};
// the difference of structures (apply, the publish refusal) — in one form
// renames (the same uid, another key) — as a line, only when there are any
const printDiff = (x, out) => out(`add: ${x.added.join(", ") || "—"}\nchange: ${x.changed.join(", ") || "—"}\ndrop (has events): ${x.toDrop.join(", ") || "—"}\nerase (no events): ${x.toRm.join(", ") || "—"}${
    x.renamed?.length ? `\nrename: ${x.renamed.map((r) => `${r.from} → ${r.to}`).join(", ")}` : ""}${x.renamedTracks?.length ? `\nrename track: ${x.renamedTracks.map((r) => `${r.from} → ${r.to}`).join(", ")}` : ""}${x.reordered ? "\nstage order: changes" : ""}`);
const notFound = (re) => (e) => e instanceof PlanError && e.code === "not_found" && re.test(e.message);
// the executor: the same operations (async) — local → the core, remote → REST. Where REST has no exact twin of a CLI operation — the glue is here
function executor(place) {
    const x = Object.fromEntries(Object.keys(REST).map((op) => [op, place === "local" ? async (...a) => core[op](s, ctx, ...a) : (...a) => remote.request(...REST[op](...a))]));
    if (place === "local") {
        // promiseShow has no single core twin (the core reads it in two: promiseOf and promiseHistory): the local glue returns
        // the same form as the REST GET — { current, history }
        x.promiseShow = async (n, t) => ({ current: await core.promiseOf(s, ctx, n, t), history: await core.promiseHistory(s, ctx, n, t) });
    }
    if (place === "remote") {
        // track: exists — edit, does not — create (REST tells PATCH from POST)
        x.upsertTrack = (n, t) => remote.request(...REST.upsertTrack(n, t, "update")).catch((e) => { if (notFound(/^no track/)(e)) return remote.request(...REST.upsertTrack(n, t, "create")); throw e; });
        x.removeTrack = (n, k) => remote.request(...REST.removeTrack(n, k)).catch((e) => { if (notFound(/^no track/)(e)) return { key: k, removed: false }; throw e; });
        // export without --structure: the service returns the whole journal (the same exportPlan with logs) — the form matches the local one, nothing is cut
    }
    return x;
}
const L = executor("local"), R = executor("remote");
// an implicit unpark (start of a parked stage) — as a following line
const BACK = "dates from today, the baseline — a snapshot of that day";
const said = (place, r) => { console.log(`recorded [${PLACE[place].tag}]: ${r.at} ${r.plan}/${r.key} ${r.ev}`); for (const u of r.unparked ?? []) console.log(`${u.includes("/") ? "stage" : "plan"} ${u} is back in work — ${BACK}`); agentSaid(r); };
// card: the link and unlink lines — the same for both places
const sayCard = (place, r) => { console.log(`recorded [${PLACE[place].tag}]: ${r.at} ${r.plan}/${r.key} · card C-${r.card.n}${r.card.title ? ` «${r.card.title}»` : ""}${r.created ? " (card created)" : ""}${r.noop ? " · already linked" : ""}${r.moved ? ` · moved from C-${r.moved.from}` : ""}${r.snapChanged ? " · snapshot updated" : ""}`); backlinkWarn(r); };
const sayUnlink = (place, r) => { console.log(`recorded [${PLACE[place].tag}]: ${r.at} ${r.plan}/${r.key} · link to C-${r.was}${r.title ? ` «${r.title}»` : ""} removed`); backlinkWarn(r); };
// the back link in Kaiten: the link in the plan is recorded and stays when Kaiten refuses — a warning
// to stderr (a local step, where we set it right away), retry — `aiplan cards refresh`
const backlinkWarn = (r) => {
    if (r?.backlink?.state === "failed") console.error(`aiplan: ⚠️ link in Kaiten not set: ${r.backlink.error}`);
    if (r?.backlinkFrom?.state === "failed") console.error(`aiplan: ⚠️ link in Kaiten not removed from the old card: ${r.backlinkFrom.error}`);
};
// the back link executor for a server plan: the service decided the action (backlink/backlinkFrom in the response of
// link/unlink, f.backlink in the refresh list), the CLI does it in Kaiten with ITS OWN key and reports the outcome with POST
// /api/cards/<C-n>/backlink; when Kaiten refuses — a warning, the link in the plan stays, retry — cards refresh
const kErrText = (e) => String(e?.message ?? e ?? "error").replace(/\s+/g, " ").trim().slice(0, 400);
async function runBacklink(bl) {
    const none = { retried: 0, set: 0, removed: 0, errors: [] };
    if (!bl || (bl.action !== "put" && bl.action !== "remove")) return none;
    let res;
    try {
        if (bl.action === "put") { const lid = await kaiten.addExternalLink(bl.ext_id, { url: bl.url, description: kaiten.BACK_DESC }); res = { state: "set", link_id: lid }; }
        else { await kaiten.removeExternalLink(bl.ext_id, bl.link_id); res = { state: "removed", link_id: bl.link_id }; }
    } catch (e) {
        res = { state: "failed", ...(bl.link_id != null ? { link_id: String(bl.link_id) } : {}), error: kErrText(e) };
    }
    try { await remote.request("POST", `/api/cards/${encodeURIComponent(bl.card)}/backlink`, res); }
    catch (e) { console.error(`aiplan: ⚠️ the back link outcome was not written to the plan (${res.state}): ${kErrText(e)}`); }
    if (res.state !== "failed") return { retried: 1, set: res.state === "set" ? 1 : 0, removed: res.state === "removed" ? 1 : 0, errors: [] };
    return { retried: 1, set: 0, removed: 0, errors: [{ error: res.error, remove: bl.action === "remove" }] };
}
async function sendBacklinks(r) {
    const acc = { retried: 0, set: 0, removed: 0, errors: [] };
    for (const bl of [r?.backlink, r?.backlinkFrom]) {
        const q = await runBacklink(bl);
        acc.retried += q.retried; acc.set += q.set; acc.removed += q.removed; acc.errors.push(...q.errors);
    }
    for (const e of acc.errors) console.error(`aiplan: ⚠️ ${e.remove ? "link in Kaiten not removed" : "link in Kaiten not set"}: ${e.error}`);
    return acc;
}
// the server half of cards refresh: the service returns candidates (cards of visible plans) and the retry actions for failed;
// the CLI reads the candidates with its own key, sends snapshots (written only on change) and retries failed with the same report
async function refreshRemote(limit, acc) {
    const v = await remote.request("POST", "/api/cards/refresh", { limit });
    acc.candidates += (v.candidates ?? []).length;
    for (const c of v.candidates ?? []) {
        try {
            const snap = await kaiten.fetchCard(c.ext_id);
            if ((await remote.request("POST", `/api/cards/${encodeURIComponent(c.id)}/snap`, { snap })).changed) acc.changed++;
            acc.checked++;
        } catch (e) { acc.errors.push({ id: c.id, ext_id: c.ext_id, error: kErrText(e) }); }
    }
    for (const f of v.failed ?? []) {
        const q = await runBacklink(f.backlink);
        acc.retried += q.retried; acc.set += q.set; acc.removed += q.removed; acc.retryErrors.push(...q.errors);
    }
}
// the stage's agent: --take --why "…" (or --take "…") — take another's stage; for wait and pilot-close --why is also the event's reason
const takeOf = () => (flags.take === undefined ? {} : { take: flags.take !== true ? String(flags.take) : flags.why != null && flags.why !== true ? String(flags.why) : die('--take --why "why this agent takes the stage"') });
// after a write: a silent agent (the write passed) and a reassignment
const agentSaid = (r) => { if (r?.agent_note) console.error(`aiplan: ⚠️ ${r.agent_note}`); if (r?.took) console.log(r.took.from ? `stage taken from agent ${r.took.from} — now agent ${r.took.to}` : `stage assigned to agent ${r.took.to}`); };
const AGENT_FROM = { item: "stage", track: "track", plan: "plan", start: "last start" };
const agentTag = (a) => (a ? ` · agent ${a.key}${a.silent_since ? ` (silent since ${a.silent_since.slice(0, 10)})` : ""}` : "");
// --agent <name>|- (remove) → the field value: a name or null; no flag — undefined
const agentFlag = (c) => (flags.agent === undefined ? undefined : flags.agent === true ? die(`${c} --agent <agent name>|- (remove)`) : flags.agent === "-" ? null : String(flags.agent));
// --ref <kind>:<ext_id> (init, add, kcard add): an external reference for the created object — a retry of the same reference
// returns the existing one (the core answers with existed: true, the line says so); null — no flag
const refFlag = (c) => (flags.ref === undefined ? null : flags.ref === true ? die(`${c} --ref <kind>:<ext_id>`) : String(flags.ref));
// --hours N / --due "<when>" (promise, init, add; ask and review — only --due): absent — undefined (the field is not written, promiseSet
// keeps the previous value); "none" — null (withdraw); hours a number > 0 and ≤ 10000, due any string (the core's parseDue reads it)
const hoursFlag = (c) => {
    if (flags.hours === undefined) return undefined;
    if (flags.hours === true) die(`${c} --hours <N> (a number > 0 and ≤ 10000; "none" — withdraw the hours)`);
    const v = String(flags.hours);
    if (v === "none") return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n > 10000) die(`${c} --hours: a number > 0 and ≤ 10000 (got "${v}")`);
    return n;
};
const dueFlag = (c) => {
    if (flags.due === undefined) return undefined;
    if (flags.due === true) die(`${c} --due "<when>" (a date, a date with time and zone, ISO with offset; "none" — withdraw the due)`);
    return String(flags.due);
};
// the promise line of a current promise or a history record: "40 h · by 15.12 18:00 MSK" (by — the label of the moment, due — the ISO one)
const promLine = (p) => [p.hours != null ? `${p.hours} h` : null, p.due ? `by ${p.by ?? p.due}` : null].filter(Boolean).join(" · ") || "—";
// acceptance (010): --check <mr|protocol|schema|research|decision> and --checker <person> on add and set. "-" removes (set only: on add
// there is nothing to remove, it is read as no flag); undefined — the flag is not given and the field is not touched. The kinds are the core's
const checkFlag = (c) => {
    if (flags.check === undefined) return undefined;
    if (flags.check === true) die(`${c} --check <${core.CHECK_KINDS.join("|")}> (- — remove)`);
    const v = String(flags.check);
    if (v === "-") return null;
    if (!core.CHECK_KINDS.includes(v)) die(`${c} --check: ${core.CHECK_KINDS.join(" | ")} (- — remove)`);
    return v;
};
const checkerFlag = (c) => {
    if (flags.checker === undefined) return undefined;
    if (flags.checker === true) die(`${c} --checker <person> (- — none: the plan owner accepts)`);
    return String(flags.checker) === "-" ? null : String(flags.checker);
};
// where the plan is. Without PLAN_URL — local (as before: the core will say "no plan"), but a published copy is written only to the server.
// With PLAN_URL — routeOf by the local row and the server's list: found locally — the list from the cache (60 s) or a live request with a short
// timeout; the server did not answer / is not configured — local, one warning per cache window (the ambiguity is not checked). Not found
// locally — only a live request: refusal, not a fallback
const ROUTE_CHECK_MS = 2000;
// Mirror (aiplan mirror): a read (READ_CMDS) — refresh from the server, then the local copy; a write — to the server (route: a mirror ≠ "exists
// locally"), after it — a refresh. A removed mirror counts for the route as no row. Access lost (the server answered 403/404) — the copy
// only for an explicit ls/show, any other read — refusal
let mirrorWrite = null;
const LOST_READ = new Set(["ls", "show"]);
function lostRead(row, cmd) {
    const how = `to restore or check access again: aiplan mirror ${row.name}`;
    if (!LOST_READ.has(cmd)) throw new PlanError("not_found", `${cmd}: access to mirror ${row.name} lost (${atTz(row.mirror_lost_at)}) — the copy is read only by plan ls/show --plan ${row.name}; ${how}`);
    console.error(`aiplan: ⚠️ mirror as of ${atTz(row.mirror_at)}, access lost ${atTz(row.mirror_lost_at)} — ${how}`);
    return "local";
}
async function placeOf(name, cmd) {
    // without a local base — only the server: no plan has a local row
    let row = LOCAL ? core.planRow(s, name) : null;
    if (row?.mirror_of) {
        if (core.READ_CMDS.has(cmd)) {
            // the refresh may have renamed the copy after the server — the row under the old name is found through the directory
            if (!row.mirror_lost_at) { await refreshForRead(row); row = core.planRow(s, name) ?? core.planRow(s, core.resolvePlan(s, ctx, name)?.name ?? ""); }
            return row.mirror_lost_at ? lostRead(row, cmd) : "local";
        }
        if (!URL_ || row.mirror_of !== URL_) throw new PlanError("conflict", `plan ${name} is a mirror of ${row.mirror_of}: writes go there — set this PLAN_URL (env or ~/.config/aiplan/env)`);
        mirrorWrite = name;
        return "remote";
    }
    if (row?.published_to === core.MIRROR_REMOVED) {
        if (!URL_) throw new PlanError("not_found", `no plan ${name} (the mirror is removed; to bring it back — aiplan mirror ${name} with PLAN_URL)`);
        row = null;
    }
    if (row?.publish_pending && !core.READ_CMDS.has(cmd)) throw new PlanError("conflict", `plan ${name} is being published to ${row.publish_pending} (the outcome is not confirmed) — writes to the local copy are closed; retry: aiplan publish ${name} or abandon: aiplan publish ${name} --abandon --why "…"`);
    if (!URL_) {
        // the core refuses reopen of a copy (always, with a server and without)
        if (row?.published_to && !core.READ_CMDS.has(cmd) && cmd !== "reopen") throw new PlanError("conflict", `plan ${name} is published to ${row.published_to} — writes go there: set PLAN_URL (env or ~/.config/aiplan/env)`);
        return "local";
    }
    const local = !!row && !row.published_to;
    if (local) {
        const c = remote.cachedNames();
        if (c?.down) return "local";
        const names = c?.names ?? await liveNames(ROUTE_CHECK_MS, `plan ${name} found locally`);
        return names ? remote.routeOf(row, names, name) : "local";
    }
    const r = remote.routeOf(row, await remote.remoteNames(), name);
    if (!r) throw new PlanError("not_found", `no plan ${name} (locally: ${row?.published_to ? `the copy is published to ${row.published_to}${row.published_to !== URL_ ? ` — not to the current PLAN_URL` : ""}` : "none"} — ${LOCAL ? core.dbLabel(DB_PATH) : "no local base (PLAN_DB)"}; on the server: none — ${URL_}) · aiplan plans`);
    return r;
}
// a plan address → { name: the current name, place }. The address is a name, a uuid or an old name (rename). The order: own plans and mirrors → own
// aliases → the server's name directory (what was seen in its responses) → the server's live /api/resolve. Found not by the current name —
// a line to stderr with the current address. The directory knows the plan, and the server is unreachable (or PLAN_URL is not set) — "on the server, the server
// is unreachable", not "no such plan"; key — a stage of this plan for the same text ("stage plan/key — on the server…")
const moved = (from, to) => console.error(`aiplan: ${from} — now ${to} (old address)`);
const offline = (e) => e instanceof PlanError && !!e.offline;
async function locate(addr, cmd, { key } = {}) {
    const r = LOCAL ? core.resolvePlan(s, ctx, addr) : null;
    if (r) {
        if (r.by !== "name") moved(addr, r.name);
        const place = await placeOf(r.name, cmd);
        // the mirror refreshed and was renamed after the server — the copy's current name
        const now = core.planRow(s, r.name) ? r.name : core.resolvePlan(s, ctx, r.name)?.name ?? r.name;
        if (now !== r.name) moved(r.name, now);
        return { name: now, place };
    }
    const known = LOCAL ? core.lookupName(s, addr, URL_) : null;
    const it = known && key != null ? core.lookupName(s, `${known.plan}/${key}`, URL_) : null;
    const what = it ? `stage ${it.plan}/${it.key}${it.by === "alias" ? ` (address ${addr}/${key} is old)` : ""}` : known ? `plan ${known.plan}${known.by === "alias" ? ` (${addr} is an old name)` : ""}` : null;
    if (!URL_) {
        if (known) throw new PlanError("not_found", `${what} is on the server ${known.place} (name directory), and PLAN_URL is not set (env or ~/.config/aiplan/env)`);
        return { name: addr, place: await placeOf(addr, cmd) };
    }
    const name = known?.plan ?? addr;
    if (known && name !== addr) moved(addr, name);
    try { return { name, place: await placeOf(name, cmd) }; } catch (e) {
        if (offline(e) && known) throw Object.assign(new PlanError(e.code, `${what} is on the server, the server is unreachable (${e.message})`), { offline: true });
        if (!(e instanceof PlanError && e.code === "not_found")) throw e;
        const x = await remote.request("GET", `/api/resolve/${enc(addr)}`).catch((e2) => { if (e2 instanceof PlanError && e2.code === "not_found") return null; throw e2; });
        if (!x?.plan || x.plan === name) throw e;
        moved(addr, x.plan);
        return { name: x.plan, place: await placeOf(x.plan, cmd) };
    }
}
// the name directory: what the server returned — name ↔ uid ↔ place (a cache; a busy base — skipped)
const seenPlan = (name, uid) => ({ kind: "plan", slug: name, uid });
const seenItem = (planUid, key, uid) => ({ kind: "item", slug: key, scope: planUid, uid });
const observe = (seen) => { if (URL_ && LOCAL) core.observeNames(s, URL_, seen.filter((x) => x.uid && x.slug)); };
// ── mirrors ────────────────────────────────────────────────────────────────────────────────────────────────
const MIRROR_READ_MS = 5000;
// the cursor — without zeros (the server counts them as zeros anyway): a server older than the new journals does not know their keys and would refuse with "extra field"
const fetchSync = (n, opts) => (cur) => remote.request("GET", `${pp(n)}/sync${qs({ after: JSON.stringify(Object.fromEntries(Object.entries(cur).filter(([, v]) => v))) })}`, undefined, opts);
const atTz = (x) => (x ? tzMinute(x) : "—");
// a mirror refresh: false — the server is unreachable (the message — in lost). The server answered 403/404 — the core marks access as lost (here —
// a line to stderr); any other refusal of the service or a failure to write the copy (the response form, the base is busy) — a warning, the old copy is read
const say = (tag, m) => console.error(`plan${tag}: ⚠️ ${m}`);
async function tryRefresh(name, ms, tag = "") {
    let lost = null;
    const info = {};
    try {
        // by the plan's uid (a rename on the server does not break the refresh); the server does not know the uid (404) — by name
        const u = core.planRow(s, name)?.uid;
        const get = async (cur) => { try { return await fetchSync(u ?? name, { timeout: ms })(cur); } catch (e) { if (u && e instanceof PlanError && e.status === 404) return fetchSync(name, { timeout: ms })(cur); throw e; } };
        const ok = await core.refreshMirror(s, name, async (cur) => { try { return await get(cur); } catch (e) { lost = e; throw e; } }, info);
        if (info.lost) say(tag, `mirror ${name}: access lost — ${info.lost}`);
        if (info.skipped) say(tag, `mirror ${name}: records not copied ${info.skipped} — their uid is taken by another plan in the local base`);
        if (info.resynced) say(tag, `mirror ${name}: the server is behind the cursor (restored from a backup?) — refreshed from scratch`);
        if (info.renamed) console.error(`plan${tag}: mirror ${info.renamed.from} — renamed on the server: now ${info.renamed.to}`);
        if (info.renameBlocked) say(tag, `mirror ${name}: on the server it is now ${info.renameBlocked}, and that name is taken by a local plan — the copy stays under the old one`);
        return { ok, lost };
    } catch (e) {
        say(tag, `mirror ${name} not refreshed: ${e?.message ?? e} — the old copy is read`);
        return { ok: true, lost: null };
    }
}
// before a read: the "unreachable" window is open (by anyone) or the refresh failed — the copy, the line "mirror as of …" to stderr once per window
async function refreshForRead(row) {
    if (row.mirror_of !== URL_) { console.error(`aiplan: ⚠️ mirror as of ${atTz(row.mirror_at)}: source ${row.mirror_of}, PLAN_URL ${URL_ ? "is different" : "is not set"} — not refreshed`); return; }
    const down = remote.cachedNames()?.down;
    if (down) { if (remote.oncePerWindow("mirror")) console.error(`aiplan: ⚠️ mirror as of ${atTz(row.mirror_at)} — ${down}; not refreshed for the next minute`); return; }
    const { ok, lost } = await tryRefresh(row.name, MIRROR_READ_MS);
    if (!ok) { remote.markDown(lost.message); remote.oncePerWindow("mirror"); console.error(`aiplan: ⚠️ mirror as of ${atTz(row.mirror_at)} — ${lost.message}; not refreshed for the next minute`); }
}
// the place's executor; a write to a mirrored plan (to the server) — with a mirror refresh after success
function exec(place) {
    const x = executor(place), n = mirrorWrite;
    if (place !== "remote" || !n) return x;
    return Object.fromEntries(Object.entries(x).map(([op, f]) => [op, async (...a) => {
        const r = await f(...a);
        const { ok, lost } = await tryRefresh(n, MIRROR_READ_MS);
        if (!ok) console.error(`aiplan: ⚠️ mirror ${n} not refreshed after the write (${lost.message})`);
        return r;
    }]));
}
// a live list of server names for a decision that has a local answer: network/login failed — null, the "unreachable" window and one warning
async function liveNames(ms, fallback) {
    try { return await remote.remoteNames({ timeout: ms }); } catch (e) {
        if (!(e instanceof PlanError && (e.offline || e.code === "forbidden"))) throw e;
        remote.markDown(e.message);
        console.error(`aiplan: ⚠️ server not checked (${e.message}) — ${fallback}; not checked for the next minute`);
        return null;
    }
}
// the server part of views without a plan: a fresh "unreachable" window — refusal at once; network/login failed — the window opens
// the server is unreachable / not configured / the response is not from the service — not a refusal of the view: the server part is skipped, one warning per window,
// exit code 0; a real refusal of the service (rights, form) — as before. Returns false if there is no server part
async function remotePart(fn) {
    if (remote.cachedNames()?.down) return false;
    try { await fn(); return true; } catch (e) {
        if (!(e instanceof PlanError && e.offline)) throw e;
        remote.markDown(e.message);
        console.error(`aiplan: ⚠️ server part skipped (${e.message}); not requested for the next minute`);
        return false;
    }
}
// commands without a plan (plans, hanging, report, log as a list): first the local, then the server — under the place's header; the server did not answer —
// the local is printed, the refusal follows (code 2/3). print(X, place, hide): hide — mirrors of the answering server — their records are already in the server
// part, they are not repeated locally (the report does not count twice); the server did not answer — mirrors in the local part, with server ids
const mirrorsHere = () => new Set(core.mirrorList(s, URL_).map((r) => r.name));
async function bothPlaces(print) {
    if (!URL_) return print(L, "local", null);
    if (!LOCAL) return print(R, "remote", null); // no local base — only the server, without place headers
    // the server header — only together with its data (printing is buffered: a failure in the middle leaves no half)
    const lines = [];
    const orig = console.log;
    let ok = false, lost = null;
    try { ok = await remotePart(async () => { console.log = (...a) => lines.push(a.join(" ")); try { await print(R, "remote", null); } finally { console.log = orig; } }); } catch (e) { lost = e; }
    console.log("── local ──");
    await print(L, "local", ok ? mirrorsHere() : null);
    if (ok) { console.log("\n── server ──"); for (const l of lines) console.log(l); }
    if (lost) throw lost;
}

try { await main(); } catch (e) {
    if (!(e instanceof PlanError)) throw e;
    console.error(`aiplan: ${e.message}`);
    process.exit(e.code === "forbidden" || e.authz ? 3 : 2);
}

async function main() {
// the session agent: the key is written into the journal of a local write; to the server — with the header x-plan-agent (remote.mjs)
if (SESSION.agent && LOCAL) core.withAgent(s, ctx, SESSION.agent); // lazily: a bad name breaks only the write
if (cmd === "migrate-identity") {
    const USAGE = "migrate-identity --map key=<id>[:<email>][,…] [--owner <key>] [--merge from=to[,…]]";
    // a repeated flag — parsing argv would silently keep the last: refusal, the list — comma-separated
    for (const f of ["map", "merge", "owner"]) if (argv.filter((x) => x === `--${f}`).length > 1) die(`--${f} repeated — list them comma-separated in one --${f}`);
    const list = (f) => (f == null ? [] : f === true ? die(USAGE) : String(f).split(",").map((x) => x.trim()).filter(Boolean));
    const map = list(flags.map).map((x) => {
        const m = x.match(/^([^=]+)=([^:]*)(?::(.*))?$/);
        if (!m) die(`--map ${x}: key=<id>[:<email>]`);
        return { key: m[1], id: m[2], email: m[3] ?? null };
    });
    const merge = list(flags.merge).map((x) => { const m = x.match(/^([^=]+)=(.+)$/); if (!m) die(`--merge ${x}: from=to`); return { from: m[1], to: m[2] }; });
    if (flags.owner === true) die(USAGE);
    const owner = flags.owner == null ? null : String(flags.owner);
    if (!map.length && !merge.length && !owner) die(USAGE);
    const r = core.migrateIdentity(s, ctx, { map, merge, owner });
    const parts = [...r.mapped.map((m) => `${m.key} → ${m.id}${m.email ? ` (${m.email})` : ""}${m.was && m.was !== m.id ? ` (was ${m.was})` : ""}`)];
    for (const m of r.moved) if (m.plans) parts.push(`plans of account ${m.from} → ${m.to} (${m.plans})`);
    if (r.owner) parts.push(`plan owner (${r.owner.key}): ${r.owned.length ? r.owned.join(", ") : "— (all have one already)"}`);
    for (const m of r.merged) parts.push(`merged: ${m.from} → ${m.to} (stages ${m.items}) · ${m.from} is an agent of ${m.to}`);
    console.log(`recorded [local]: ${parts.join(" · ")}`);
    if (r.merged.length) console.log(`  journal records not rewritten: earlier records of ${r.merged.map((m) => m.from).join(", ")} are shown as records of an agent with an owner`);
    process.exit(0);
}
if (cmd === "plans") {
    // a plan's id is its name; a track's — <plan>:<track>; a person's — their key
    await bothPlaces(async (X, place) => {
        const tag = URL_ ? ` [${PLACE[place].tag}]` : "";
        const ps = await X.listPlans({ all: !!flags.all });
        if (place === "remote") observe(ps.map((p) => seenPlan(p.name, p.uid)));
        for (const p of ps)
            console.log(`${p.name.padEnd(16)} stages ${String(p.items).padStart(3)} · events ${String(p.events).padStart(4)} · milestone ${p.milestone ?? p.goal ?? "—"} · ${p.title}${p.area ? ` · area ${p.area}` : ""}${p.parked ? ` · parked since ${p.parked.at}` : ""}${p.draft_of ? ` · draft of ${p.draft_of}` : ""}${p.shared ? ` · shared until ${p.shared.until}` : ""}${p.mirror ? ` · mirror as of ${atTz(p.mirror.at)}${p.mirror.lost ? `, access lost ${atTz(p.mirror.lost)}` : ""}` : ""}${p.closed ? ` · closed ${p.closed.at}` : ""}${tag}`);
        console.log(place === "local" ? `base: ${core.dbLabel(DB_PATH)}` : `server: ${URL_}`);
    });
    process.exit(0);
}
if (cmd === "init") {
    const [name, title] = pos;
    if (!name || !title) die('init <name> "<title>" [--milestone K] [--baseline D] [--shared] [--ref <kind>:<ext_id>] [--hours N] [--due "<when>"]');
    const place = flags.shared ? "remote" : "local";
    // ambiguity is caught at creation: a name taken in the other place is not created
    if (place === "local" && !LOCAL) die(NO_LOCAL);
    const row = LOCAL ? core.planRow(s, name) : null;
    if (place === "remote" && row && !row.published_to) throw new PlanError("conflict", `plan ${name} already exists locally — to move it to the server: aiplan publish ${name}`);
    if (place === "local" && URL_) {
        const c = remote.cachedNames();
        if (c?.down) console.error(`aiplan: ⚠️ name ${name} not checked on the server (${c.down})`);
        const names = c?.down ? null : c?.names ?? await liveNames(ROUTE_CHECK_MS, `plan ${name} is created locally without checking the name on the server`);
        if (names?.includes(name)) throw new PlanError("conflict", `plan ${name} already exists on the server — a local one with the same name would make the name ambiguous`);
    }
    const agent = agentFlag("init");
    const refArg = refFlag("init");
    const h0 = hoursFlag("init"), d0 = dueFlag("init"); // the promise at creation (009): --hours / --due
    if (flags.goal !== undefined) die(`init --goal: the plan's milestone — --milestone ${flags.goal}`);
    const r = await (place === "local" ? L : R).initPlan({ name, title, milestone: flags.milestone, ...(flags.space && flags.space !== true ? { space: String(flags.space) } : {}), baseline: flags.baseline, ...(flags.inbox ? { inbox: true } : {}), ...(agent ? { agent } : {}), ...(refArg ? { ref: refArg } : {}), ...(h0 !== undefined ? { hours: h0 } : {}), ...(d0 !== undefined ? { due: d0 } : {}) });
    if (place === "remote") remote.rememberName(r.name);
    // --ref: a retry of the same reference returns the plan it already points at (the arguments of the retry are ignored)
    console.log(r.existed ? `plan ${r.name} already exists (ref ${refArg})` : place === "local" ? `plan ${r.name} created (${core.dbLabel(DB_PATH)})` : `plan ${r.name} created [server] (${URL_})`);
    process.exit(0);
}
// journal records on a move (publish, import): only the fields of the transfer form — base rows carry id, plan, recorded_at and other service fields,
// and the server's strict schema (shared.mjs B.import / B.publish) rejects an extra field with 400 (import --shared with a raw dump would fail)
const PICK = (o, keys) => noNull(Object.fromEntries(keys.map((k) => [k, o[k]])));
const TRANSFER = {
    events: (e) => PICK(e, ["at", "key", "ev", "mr", "why", "effect", "days", "uid", "item_uid", "cost"]),
    logs: (l) => PICK(l, ["at", "text", "item", "mr", "who", "uid", "item_uid", "unplanned_why", "unplanned_from"]),
    baselines: (b) => PICK(b, ["at", "why", "data", "keymap"]),
    closes: (c) => PICK(c, ["at", "ev", "why", "forced", "uid"]),
};
// import also carries the records' via (the server schema accepts it; publish does not: there the author is not the original, the record is legacy)
const withVia = (f) => (r) => ({ ...f(r), ...(r?.via ? { via: r.via } : {}) });
if (cmd === "import") {
    // the client reads the files; the content goes to the server
    const file = pos[0];
    if (!file || !flags.plan) die("import <plan.json> [--events f.jsonl] --plan <name> [--shared]");
    const src = JSON.parse(readFileSync(file, "utf8"));
    delete src.source_uid; // only publish sets the plan's uid — it is not taken from the file (otherwise it could be used to claim another's plan)
    // events, log entries, baseline snapshots and closes from the dump (aiplan export) — the plan's journals, moved together with it;
    // an old file without these keys — events only through --events, nothing else (as before)
    const fileEvs = Array.isArray(src.events) ? src.events : [];
    delete src.events;
    const logs = Array.isArray(src.logs) ? src.logs : [];
    delete src.logs;
    const baselines = Array.isArray(src.baselines) ? src.baselines : [];
    delete src.baselines;
    const closes = Array.isArray(src.closes) ? src.closes : [];
    delete src.closes;
    const parks = Array.isArray(src.parks) ? src.parks : []; // the parked journal from the dump (aiplan export) — moved together with the plan
    delete src.parks;
    // questions from the dump — also a journal of the plan
    const questions = Array.isArray(src.questions) ? src.questions : [], question_events = Array.isArray(src.question_events) ? src.question_events : [];
    delete src.questions; delete src.question_events;
    // "remaining" from the dump — a journal of the plan
    const nows = Array.isArray(src.nows) ? src.nows : [];
    delete src.nows;
    // pilots from the dump — a journal of the plan (the marks of status operations — together with them)
    const pilots = Array.isArray(src.pilots) ? src.pilots : [], pilot_events = Array.isArray(src.pilot_events) ? src.pilot_events : [], pilot_marks = Array.isArray(src.pilot_marks) ? src.pilot_marks : [];
    delete src.pilots; delete src.pilot_events; delete src.pilot_marks;
    // event fixes from the dump — a journal of the plan (recognized by uid, a repeat does not duplicate)
    const fixes = Array.isArray(src.event_fixes) ? src.event_fixes : [];
    delete src.event_fixes;
    // cards from the dump: links and cards with a snapshot — go as separate fields of the body (in the plan structure
    // the strict schema rejects them, in struct the core does not see them); empty — like an old file: the body without these fields
    const cards = Array.isArray(src.cards) ? src.cards : [], clinks = Array.isArray(src.item_cards) ? src.item_cards : [];
    delete src.cards; delete src.item_cards;
    // external references and named snapshots are not part of the file import: the transfer form has no place for them (the plan
    // structure's strict schema refuses them, like the journals above); a mirror carries them by sync. The keys are dropped from the structure
    delete src.refs; delete src.plan_snaps;
    // promises from the dump — a journal of the plan (009): replayed by uid, the authorship as recorded (like the mirror's rows)
    const prms = Array.isArray(src.promises) ? src.promises : [];
    delete src.promises;
    // --events — the old input (jsonl); it adds up with the file's events, a repeated uid between the inputs — refusal with the record's name
    const evs = [...fileEvs, ...(flags.events ? readFileSync(flags.events, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [])];
    const evSeen = new Set();
    for (const e of evs) {
        if (!e?.uid) continue;
        if (evSeen.has(e.uid)) die(`event ${e.at ?? "?"} ${e.key ?? "?"} ${e.ev ?? "?"}: uid ${e.uid} occurs twice in the file and --events — import cancelled`);
        evSeen.add(e.uid);
    }
    if (flags.shared && LOCAL && core.planRow(s, flags.plan) && !core.planRow(s, flags.plan).published_to) throw new PlanError("conflict", `plan ${flags.plan} already exists locally — to move it to the server: aiplan publish ${flags.plan}`);
    const r = await (flags.shared ? R : L).importPlan({ name: flags.plan, plan: src, events: evs.map(withVia(TRANSFER.events)), logs: logs.map(withVia(TRANSFER.logs)), baselines: baselines.map(TRANSFER.baselines), closes: closes.map(TRANSFER.closes), ...(parks.length ? { parks } : {}), ...(questions.length ? { questions, question_events } : {}), ...(nows.length ? { nows } : {}), ...(pilots.length ? { pilots, pilot_events, pilot_marks } : {}), ...(fixes.length ? { event_fixes: fixes } : {}), ...(cards.length ? { cards } : {}), ...(clinks.length ? { item_cards: clinks } : {}), ...(prms.length ? { promises: prms } : {}) });
    if (flags.shared) remote.rememberName(flags.plan);
    console.log(`imported ${flags.plan}${flags.shared ? " [server]" : ""}: stages ${r.items}, events ${r.events}${r.logs ? `, log entries ${r.logs}` : ""}${r.promises ? `, promises ${r.promises}` : ""}`);
    process.exit(0);
}
if (cmd === "publish") {
    // a local plan to the server whole — with one idempotent operation PUT /api/plans/<p> (the server: no plan with this uid — create; there is one
    // and of the same owner — compare the structure and append the journal by uid; the name is taken by another — refusal). States of the local row: publish_pending = address
    // (sent, the outcome is unknown: local writes are closed) → success: published_to, the copy is closed; --abandon — remove the mark
    const name = pos[0];
    if (!name) die('publish <plan> [--abandon --why "…"]');
    const row = core.planRow(s, name);
    if (!row || row.published_to) throw new PlanError("not_found", `publish: no plan ${name} in the local base${row?.published_to && row.published_to !== core.MIRROR_REMOVED ? ` (already published: ${row.published_to})` : ""}`);
    if (row.mirror_of) throw new PlanError("conflict", `publish: plan ${name} is a mirror of ${row.mirror_of}, it is already on the server`);
    core.allow(s, ctx, "publish", name);
    if (flags.abandon) {
        if (!row.publish_pending) throw new PlanError("conflict", `publish --abandon: plan ${name} is not being published`);
        if (!flags.why || flags.why === true) die(`publish ${name} --abandon --why "<why the publishing is abandoned>"`);
        core.setPublishPending(s, name, null);
        core.addLog(s, ctx, name, { text: `publish to ${row.publish_pending} abandoned: ${flags.why}` }, { internal: true });
        console.error(`aiplan: ⚠️ if plan ${name} was created on the server after all, the name becomes ambiguous — then aiplan publish ${name} again (it compares) or rename the local one`);
        console.log(`publishing of ${name} removed — the local copy is writable again`);
        process.exit(0);
    }
    if (!URL_) throw new PlanError("bad_request", "publish: no server set — PLAN_URL (env or ~/.config/aiplan/env)");
    if (row.publish_pending && row.publish_pending !== URL_) throw new PlanError("conflict", `publish: publishing of ${name} started on ${row.publish_pending} — set that PLAN_URL and retry, or aiplan publish ${name} --abandon --why "…"`);
    if (core.listPlans(s, ctx, { all: true }).find((p) => p.name === name)?.closed) throw new PlanError("conflict", `publish: plan ${name} is closed — first aiplan reopen ${name} --why "…"`);
    const x = core.exportPlan(s, ctx, name, { logs: true });
    const pick = PICK;
    // the uids of the plan, tracks and stages — the same on the server (a repeated publish recognizes the plan by uid, not by name)
    const body = { plan: { ...pick(x, ["uid", "title", "note", "goal", "milestone", "baseline", "area", "removed", "agent"]), tracks: x.tracks.map((t) => pick(t, ["key", "title", "color", "uid", "agent"])), items: x.items },
        events: x.events.map(TRANSFER.events),
        logs: x.logs.map(TRANSFER.logs),
        baselines: x.baselines.map(TRANSFER.baselines),
        closes: x.closes.map(TRANSFER.closes),
        parks: x.parks.map((r) => pick(r, ["at", "key", "ev", "why", "uid", "item_uid", "event_uid"])),
        // questions — only if there are any: a server older than questions accepts a body without these fields
        ...(x.questions.length ? { questions: x.questions.map((q) => pick(q, ["uid", "n", "at", "text", "options", "rec", "cost", "items", "item_uids", "to", "event_uid", "parts"])),
            question_events: x.question_events.map((e) => pick(e, ["uid", "question_uid", "ev", "at", "text", "option", "to", "reopen", "parts"])) } : {}),
        // "remaining" — only if there is any: a server older than "remaining" accepts a body without the field
        ...(x.nows.length ? { nows: x.nows.map((r) => pick(r, ["uid", "key", "item_uid", "at", "text", "by", "held"])) } : {}),
        // pilots — only if there are any: a server older than pilots accepts a body without the fields
        ...(x.pilots.length ? { pilots: x.pilots.map((r) => pick(r, ["uid", "n", "at", "since", "title", "where", "next", "criterion", "key", "item_uid", "from_uid", "target", "unit", "thresholds"])),
            pilot_events: x.pilot_events.map((e) => pick(e, ["uid", "pilot_uid", "ev", "at", "text", "next", "to_uid", "covered", "total", "metrics"])),
            pilot_marks: x.pilot_marks.map((m) => pick(m, ["uid", "pilot_uid", "ev", "at", "why", "next", "fields", "to_uid"])) } : {}),
        // event fixes — only if there are any: a server older than fixes accepts a body without the field
        ...(x.event_fixes?.length ? { event_fixes: x.event_fixes.map((f) => pick(f, ["uid", "event_uid", "ev", "at_new", "why", "at"])) } : {}),
        // cards — only if there are any: a card — by (source, ext_id), a link — by the record's uid, the snapshot — with the card
        ...(x.cards?.length ? { cards: x.cards.map((c) => pick(c, ["source", "ext_id", "url", "n", "created_at", "snap"])) } : {}),
        ...(x.item_cards?.length ? { item_cards: x.item_cards.map((r) => pick(r, ["uid", "item_uid", "key", "at", "why", "card"])) } : {}) };
    // the mark — before sending; any failure leaves it (the outcome on the server is unknown or the plan is not moved): the way out — a retry or --abandon
    const first = !row.publish_pending;
    core.setPublishPending(s, name, URL_);
    let r;
    try { r = await remote.request("PUT", pp(name), body); } catch (e) {
        if (!(e instanceof PlanError)) throw e;
        if (e.network) remote.forgetNames();
        // the first attempt and the outcome is known — the server did not execute (a 4xx of the service: the transaction rolled back; the request did not go out) — the mark is removed
        const known = (e.code && !e.offline && /^(bad_request|forbidden|not_found|conflict|invalid)$/.test(e.code)) || e.connect;
        if (first && known) {
            core.setPublishPending(s, name, null);
            if (e.detail) printDiff(e.detail, console.error);
            throw new PlanError(e.code, `publish: ${e.message}`, e.authz ? { authz: true } : {});
        }
        if (e.detail) printDiff(e.detail, console.error);
        throw new PlanError(e.code, `publish: ${e.network ? `the server's response was lost (${e.message}) — the plan may have been created` : e.message}; publishing is not finished — retry: aiplan publish ${name} (or aiplan publish ${name} --abandon --why "…")`, e.authz ? { authz: true } : {});
    }
    remote.rememberName(name);
    core.markPublished(s, ctx, name, URL_);
    console.log(`plan ${name} published [server] (${URL_})${r.created ? "" : ` — was already there, compared${r.added ? `, records appended: ${r.added}` : ""}`}: stages ${r.items}, events ${r.events}, log entries ${r.logs}; the local copy is closed`);
    process.exit(0);
}

if (cmd === "mirror") {
    // a read mirror: aiplan mirror — the list; aiplan mirror <plan> — create (or bring back a removed one, refreshing by uid); --rm — remove
    if (flags.rm) {
        const name = flags.rm === true ? pos[0] : String(flags.rm);
        if (!name) die("mirror --rm <plan>");
        core.removeMirror(s, name);
        console.log(`mirror ${name} removed — it left the lists, the journal rows stay in the base; to bring it back — aiplan mirror ${name}`);
        process.exit(0);
    }
    const name = pos[0];
    if (!name) {
        const all = core.mirrorList(s);
        for (const r of all) console.log(`${r.name.padEnd(16)} mirror as of ${atTz(r.mirror_at)}${r.mirror_lost_at ? ` · access lost ${atTz(r.mirror_lost_at)}` : ""} · ${r.title} · ${r.mirror_of}${r.mirror_of !== URL_ ? " (not the current PLAN_URL — not refreshed)" : ""}`);
        if (!all.length) console.log("no mirrors — to create one: aiplan mirror <plan>");
        process.exit(0);
    }
    if (!URL_) throw new PlanError("bad_request", "mirror: no server set — PLAN_URL (env or ~/.config/aiplan/env)");
    core.mirrorPrecheck(s, name); // before the network: a draft, already a mirror, a taken local name
    // the server account — for hanging --mine without the server (your own in the mirror — by its key)
    const me = await remote.request("GET", "/api/me");
    const r = await core.createMirror(s, name, URL_, fetchSync(name), me?.key ? { id: me.id, key: me.key } : null);
    if (r.skipped) say("", `mirror ${name}: records not copied ${r.skipped} — their uid is taken by another plan in the local base`);
    console.log(`mirror ${name}${r.restored ? " — access restored" : r.revived ? " brought back" : ""} [server] (${URL_}): stages ${r.items}, events ${r.events}, log entries ${r.logs}`);
    process.exit(0);
}

if (cmd === "draft") {
    // a draft: create — where the source is (--local — a server source into the local base); diff/apply/drop — where the draft is,
    // and for a local draft of a server plan (draft_src = server) — against the current server
    const SUB = new Set(["diff", "apply", "drop"]);
    // a read-only link to a server draft: anyone logged in to the server who has the link sees the draft's current state; --rm revokes it
    if (pos[0] === "share" && pos[1]) {
        if (flags.rm && flags.days !== undefined) die("draft share <draft> --rm: --days is not for a revocation");
        const days = flags.days === undefined ? undefined : /^\d{1,3}$/.test(String(flags.days)) ? Number(flags.days) : NaN;
        if (days !== undefined && !(days >= 1 && days <= core.SHARE_DAYS_MAX)) die(`draft share --days N: an integer 1…${core.SHARE_DAYS_MAX} (default ${core.SHARE_DAYS})`);
        const { name: d, place: where } = await locate(pos[1], "share");
        if (where === "local") throw new PlanError("bad_request", `draft share: ${d} is in the local base — a share link needs the server (PLAN_URL): only its accounts can open the link`);
        const row = (await remote.request(...REST.listPlans({ all: true }))).find((p) => p.name === d);
        if (!row?.draft_of) throw new PlanError("invalid", `${d} is not a draft (aiplan draft <plan> — to create one)`);
        const base = `${pp(row.draft_of)}/drafts/${enc(d)}/share`;
        if (flags.rm) {
            const r = await remote.request("DELETE", base);
            console.log(r.revoked ? `draft ${d}: the share link is revoked — it answers 404 now [server]` : `draft ${d}: no active share link [server]`);
            process.exit(0);
        }
        const r = await remote.request("POST", base, noNull({ days }));
        console.log(`${remote.publicBase() || URL_}${r.path}`);
        console.log(`draft ${d} of ${r.src}: read-only, for anyone logged in to the server who has the link; until ${r.until}${r.replaced ? "; the previous link is revoked" : ""} [server]`);
        process.exit(0);
    }
    if (SUB.has(pos[0]) && pos[1]) {
        const [sub, d0] = pos;
        const { name: d, place: where } = await locate(d0, sub === "diff" ? "export" : sub);
        const diff = (x) => printDiff(x, console.log);
        const dried = (e) => { if (e instanceof PlanError && e.detail) diff(e.detail); throw e; };
        const why = flags.why && flags.why !== true ? String(flags.why) : undefined;
        const expectOf = () => { if (flags.expect === undefined) return undefined; if (flags.expect === true || !String(flags.expect).trim()) die("--expect needs the fingerprint printed by aiplan draft diff"); return String(flags.expect).trim(); };
        if (where === "local") {
            if (sub === "drop") { core.dropDraft(s, ctx, d); console.log(`draft ${d} thrown away [local]`); process.exit(0); }
            const x = core.draftOf(s, ctx, d, sub === "diff" ? "export" : "apply");
            if (sub === "apply" && flags.yes) core.draftExpect(x, expectOf());   // the reviewed version: refused when the draft changed after the question
            // the difference — against the current source: in this base (the core) or on the server (REST: a dry run of apply)
            const run = (dry) => (x.server ? remote.request(...REST.applyStructure(x.srcUid ?? x.src, { structure: x.structure, why: why ?? (dry ? `draft ${d}` : `from draft ${d}`), dry }))
                : dry ? core.draftDiff(s, ctx, d) : core.applyDraft(s, ctx, d, { why, expect: expectOf() }));
            if (x.server && !URL_) throw new PlanError("bad_request", `draft ${d}: source ${x.src} is on the server — set PLAN_URL (env or ~/.config/aiplan/env)`);
            const r = await Promise.resolve().then(() => run(sub === "diff" || !flags.yes)).catch(dried);
            diff(r);
            console.log(`fingerprint: ${r.fingerprint ?? core.draftFingerprint(x.structure)}`);
            if (r.applied && x.server) core.closeDraft(s, ctx, d, `applied to ${x.src}`);
            console.log(r.applied ? `applied to ${x.src}${x.server ? " [server]" : " [local]"}; draft ${d} closed` : sub === "diff" ? `draft ${d} against ${x.src}` : "dry run — to apply: --yes");
            process.exit(0);
        }
        // a server draft: the source — from the server's list of plans (draft_of)
        const row = (await remote.request(...REST.listPlans({ all: true }))).find((p) => p.name === d);
        if (!row?.draft_of) throw new PlanError("invalid", `${d} is not a draft (aiplan draft <plan> — to create one)`);
        const base = `${pp(row.draft_of)}/drafts/${enc(d)}`;
        if (sub === "drop") { await remote.request("DELETE", base); console.log(`draft ${d} thrown away [server]`); process.exit(0); }
        const r = await (sub === "diff" || !flags.yes ? remote.request("GET", `${base}/diff`) : remote.request("POST", `${base}/apply`, noNull({ why, expect: expectOf() }))).catch(dried);
        diff(r);
        if (r.fingerprint) console.log(`fingerprint: ${r.fingerprint}`);
        console.log(r.applied ? `applied to ${row.draft_of} [server]; draft ${d} closed` : sub === "diff" ? `draft ${d} against ${row.draft_of}` : "dry run — to apply: --yes");
        process.exit(0);
    }
    if (!pos[0] || (pos[0] === "share" && !pos[1])) die('draft <plan> [--as <name>] [--local] · draft diff|apply|drop <draft> [--why "…"] [--yes] · draft share <draft> [--days N] [--rm]');
    if (flags.local && !URL_) throw new PlanError("bad_request", "draft --local: no server set — PLAN_URL (env or ~/.config/aiplan/env)");
    const { name: src, place: where } = await locate(pos[0], flags.local ? "export" : "draft");
    const as = flags.as && flags.as !== true ? String(flags.as) : undefined;
    if (flags.local) {
        if (where !== "remote" && !core.planRow(s, src)?.mirror_of) throw new PlanError("invalid", `draft --local: plan ${src} is local — its draft is local anyway: aiplan draft ${src}`);
        if ((await remote.request(...REST.listPlans({ all: true }))).find((p) => p.name === src)?.draft_of) throw new PlanError("invalid", `${src} is a draft: a draft of a draft is not created`);
        const x = await remote.request(...REST.exportPlan(src));
        const people = await remote.request(...REST.people());
        const { events, logs, baselines, closes, parks, questions, question_events, nows, pilots, pilot_events, pilot_marks, ...plan } = x;
        const r = core.createDraft(s, ctx, src, { as, source: { plan, events, logs, baselines, parks, questions, question_events, nows, pilots, pilot_events, pilot_marks, people } });
        if (remote.cachedNames()?.names?.includes(r.name)) console.error(`aiplan: ⚠️ the name ${r.name} also exists on the server — routing will refuse until it is renamed`);
        console.log(`draft ${r.name} of plan ${src} [local] (the source is the server): stages ${r.items}, events ${r.events}`);
        process.exit(0);
    }
    const r = where === "local" ? core.createDraft(s, ctx, src, { as }) : await remote.request("POST", `${pp(src)}/drafts`, noNull({ as }));
    if (where === "remote") remote.rememberName(r.name);
    console.log(`draft ${r.name} of plan ${src} [${PLACE[where].tag}]: stages ${r.items}, events ${r.events}`);
    process.exit(0);
}

if (cmd === "rename" || cmd === "rekey") {
    // rename: the uid is the same, the journal and links follow it; the old address is an alias (leads here until it is taken)
    const [addr, to] = pos;
    if (!addr || !to) die(cmd === "rename" ? "rename <plan> <new name>" : "rekey <plan>/<key> <new key> · rekey <plan>:<track> <new key>");
    const sep = cmd === "rekey" ? (addr.includes("/") ? "/" : addr.includes(":") ? ":" : null) : null;
    if (cmd === "rekey" && !sep) die("rekey <plan>/<key> <new key> (stage) · rekey <plan>:<track> <new key> (track)");
    const [pl, key] = sep ? [addr.slice(0, addr.indexOf(sep)), addr.slice(addr.indexOf(sep) + 1)] : [addr];
    const { name, place } = await locate(pl, cmd);
    const X = exec(place), tag = PLACE[place].tag;
    if (cmd === "rename") {
        const r = await X.renamePlan(name, to);
        if (place === "remote") remote.forgetNames();
        console.log(`recorded [${tag}]: plan ${r.from} → ${r.name} (uid ${r.uid}; ${r.from} is an alias)`);
    } else {
        const r = await (sep === "/" ? X.rekeyItem : X.rekeyTrack)(name, key, to);
        console.log(`recorded [${tag}]: ${sep === "/" ? "stage" : "track"} ${name}${sep}${r.from} → ${name}${sep}${r.key} (uid ${r.uid}; the old one is an alias)`);
    }
    process.exit(0);
}

// access to the shared service: the access_grants journal — in the same place as goals: the server when PLAN_URL is set, --local — the local base
if (cmd === "access") {
    const place = flags.local ? "local" : URL_ ? "remote" : "local";
    const X = executor(place), tag = PLACE[place].tag, [sub, ...rest] = pos;
    const USAGE = 'access ls · access add|rm <account_id>… --why "…" · access on|off --why "…" [--local]';
    if (sub === "ls" || sub === undefined) {
        const { on, mode, rows } = await X.accessList();
        console.log(`mode [${tag}]: ${on ? "by list — granted accounts and admin are let in" : "off — the gateway lets in"}${mode ? `  · ${mode.at} ${mode.by ?? mode.via}: ${mode.why}` : ""}`);
        if (!rows.length) console.log("access is granted to nobody");
        for (const r of rows) console.log(`${String(r.id).padEnd(6)} ${r.active ? "granted" : "revoked"}  ${r.key ?? "—"}${r.name && r.name !== r.key ? ` (${r.name})` : ""}${r.email ? ` ${r.email}` : ""}  · ${r.at} ${r.by ?? r.via}: ${r.why}`);
        process.exit(0);
    }
    if (sub === "on" || sub === "off") {
        if (rest.length) die(USAGE);
        if (flags.why == null || flags.why === true) die(`access ${sub}: --why "…" — why we turn it on or off`);
        const r = await (sub === "on" ? X.accessEnable : X.accessDisable)({ why: String(flags.why) });
        console.log(r.unchanged ? `mode already ${r.on ? "on" : "off"} [${tag}]` : `recorded [${tag}]: access mode ${r.on ? "on — by list" : "off — the gateway lets in"}`);
        if (r.on && !r.granted) console.log("⚠️ the access list is empty — only admin is let in (aiplan access add <id>… --why \"…\")");
        process.exit(0);
    }
    if (sub !== "add" && sub !== "rm") die(USAGE);
    const ids = rest.flatMap((x) => String(x).split(",")).filter(Boolean).map((x) => (core.ACCOUNT_ID_RE.test(x) ? x : die(`access ${sub}: ${x.slice(0, 40)} is not an account id of the gateway ([A-Za-z0-9_-]{1,64})`)));
    if (!ids.length) die(`access ${sub} <account_id>… --why "…"`);
    if (flags.why == null || flags.why === true) die(`access ${sub}: --why "…" — why we grant or revoke`);
    const r = await (sub === "add" ? X.accessGrant : X.accessRevoke)({ ids, why: String(flags.why) });
    const done = sub === "add" ? r.granted : r.revoked;
    if (done.length) console.log(`recorded [${tag}]: access ${sub === "add" ? "granted" : "revoked"}: ${done.join(", ")}`);
    if (r.unchanged.length) console.log(`${sub === "add" ? "already granted" : "already revoked"}: ${r.unchanged.join(", ")}`);
    process.exit(0);
}
// directories — local; --shared — the service's directories; without a local base (no PLAN_DB) — the service's
const D = flags.shared || (!LOCAL && URL_) ? R : L;
if (cmd === "person" && flags.rekey) {
    const [key] = pos, to = flags.rekey === true ? pos[1] : String(flags.rekey);
    if (!key || !to) die("person <key> --rekey <new key>");
    const r = await D.rekeyPerson(key, to);
    console.log(`recorded [${flags.shared ? "server" : "local"}]: person ${r.from} → ${r.key} (uid ${r.uid}; ${r.from} is an alias)`);
    process.exit(0);
}
if (cmd === "person") {
    if (!flags.shared) core.allow(s, ctx, "person", null, { personKey: pos[0] }); // the right — before parsing the arguments
    const [key, name] = pos;
    if (!key || !name) die('person <key> "<name>" [--color #hex]');
    await D.upsertPerson({ key, name, color: flags.color });
    console.log(`assignee ${key}: ${name}`);
    process.exit(0);
}
if (cmd === "people") {
    for (const p of await D.people()) console.log(`${p.key.padEnd(10)} ${p.name}${p.kind === "agent" ? `  · agent${p.owner_key ? ` ${p.owner_key}` : ""}` : ""}${p.off.length ? `  · own days off: ${p.off.length}` : ""}`);
    process.exit(0);
}
if (cmd === "off") {
    const who = flags.who ? String(flags.who) : undefined;
    if (flags.rm) {
        const r = await D.removeOff({ day: String(flags.rm), who });
        console.log(who ? (r.removed ? `day off removed ${who} ${flags.rm}` : `${flags.rm} was not a day off for ${who}`) : (r.removed ? `day off removed ${flags.rm}` : `${flags.rm} was not a day off`));
        process.exit(0);
    }
    if (pos[0]) {
        const [a, b = pos[0]] = pos;
        const r = await D.setOff({ from: a, to: b, who, why: flags.why === true ? null : flags.why ?? null });
        console.log(who ? `days off of ${who} added: ${r.added}` : `days off added: ${r.added} (${a}${b !== a ? ` … ${b}` : ""})`);
        process.exit(0);
    }
    const r = await D.offList({ who });
    if (who) for (const x of r.personal) console.log(`${x.day}  ${x.why ?? ""}`);
    else {
        for (const x of r.common) console.log(`${x.day}  ${x.why ?? ""}`);
        for (const x of r.personal) console.log(`${x.day}  ${x.person}: ${x.why ?? ""}`);
    }
    process.exit(0);
}
if (cmd === "log") {
    if (!pos.length) {
        const print = async (X, place, hide) => {
            for (const r of (await X.logList({ since: flags.since ?? SINCE0, plan: flags.plan, logSuffix: PLACE[place].suffix })).filter((x) => !hide?.has(x.plan)))
                console.log(`${r.at}  ${r.id.padEnd(12)} ${(r.item ?? r.plan).padEnd(12)} ${r.title}${r.mr.length ? `  ${r.mr.join(", ")}` : ""}`);
        };
        if (flags.plan) { const { name, place } = await locate(flags.plan, "export"); flags.plan = name; await print(executor(place), place); } else await bothPlaces(print);
        process.exit(0);
    }
    const text = pos.join(" ");
    let plan = flags.plan, item = null;
    if (flags.item) { [plan, item] = String(flags.item).split("/"); if (!item) die("log: --item in the form <plan>/<key>"); }
    // the plan — only explicitly: a default substitution led programs' work into owner
    plan ??= process.env.PLAN_NAME;
    let place = "local";
    if (plan == null && !LOCAL) die("log: the plan — explicitly: --plan <plan> or --item <plan>/<stage> (there is no local base — nowhere to write a log entry without a plan)");
    if (plan != null) ({ name: plan, place } = await locate(plan, "log"));
    const from = flags.from && flags.from !== true ? String(flags.from) : null;
    if (flags.from && !from) die("log --from <source>: a stage plan/key, MR repo!N, a link or text");
    const unplanned = flags.unplanned ? unplannedWhy("log") : null;
    const nw = nowFlags("log");
    if (nw && !item) die('log --now — the stage\'s "remaining": only with --item <plan>/<key>');
    const r = await exec(place).addLog(plan, { text, item, mr: flags.mr ? String(flags.mr) : null, who: flags.who ? String(flags.who) : null, at: flags.at, unplanned, from });
    console.log(`recorded [${PLACE[place].tag}]: L-${r.id}${PLACE[place].suffix} ${r.at} → ${item ? `${plan}/${item}` : plan}${r.unplanned ? " (unplanned)" : ""}`);
    if (nw) saidNow(place, plan, item, await exec(place).setNow(plan, item, { ...nw, at: flags.at }));
    process.exit(0);
}
// ── questions: ask · answer · drop-question · reopen-question · redirect · questions · show <plan>/Q-<n> ──
// a question address: <plan>/Q-<n> or a uuid (of the question or of a record of its continuation: locally, then the server) → { plan, ref }
async function questionAddr(addr, what) {
    const m = /^(.+)\/(Q-[1-9]\d{0,8})$/.exec(addr ?? "");
    if (m) return { plan: m[1], ref: m[2] };
    if (core.UUID_RE.test(addr ?? "")) {
        const x = (LOCAL ? core.resolveAny(s, ctx, addr) : null) ?? (URL_ ? await remote.request("GET", `/api/resolve/${enc(addr)}`).catch((e) => { if (e instanceof PlanError && e.code === "not_found") return null; throw e; }) : null);
        if (x?.kind === "question") return { plan: x.plan, ref: x.uid };
        throw new PlanError("not_found", `no question ${addr}${x ? ` (this is a ${x.kind})` : ""}`);
    }
    return die(`${what}: a question address — <plan>/Q-<n> or a uuid (aiplan questions — the list)`);
}
// via chat (an answer from a chat through the bridge) — the label "· via chat"
// a bot author is shown with its lead (bot_leads): "pm-bot, lead sam" — the lead as of the entry's time (core.authors)
const qWho = (r) => (!r?.via || r.via === "legacy" ? "before the move" : r.actor?.kind === "agent" ? `agent ${r.actor.name}` : `${r.actor?.name ?? "base owner"}${r.actor?.lead ? `, lead ${r.actor.lead.name}` : ""}${r.via === "chat" ? " · via chat" : ""}`);
const qTo = (to, { gen = false } = {}) => (!to || to.owner ? (gen ? "the plan owner" : "plan owner") : to.name && to.name !== to.key ? `${to.key} (${to.name})` : to.key);
// a stage's history in show: the event number (stable, n from itemView; a journal log entry has no number), an annulled one struck through and
// a footnote of fixes — "annulled/restored by whom and when" and "was <the old time>"
const evFixNote = (e) => {
    const last = (k) => [...(e.fixes ?? [])].reverse().find((f) => f.ev === k);
    const parts = [];
    if (e.state === "annulled") { const f = last("annul"); if (f) parts.push(`annulled ${qWho(f.author)} ${String(f.at).slice(0, 10)}: ${f.why}`); }
    else { const f = last("restore"); if (f) parts.push(`restored ${qWho(f.author)}: ${f.why}`); }
    if (e.at_was != null) { const f = last("at"); if (f) parts.push(`was ${e.at_was} · ${qWho(f.author)}: ${f.why}`); }
    return parts.length ? ` (${parts.join(" · ")})` : "";
};
const evFixLine = (e, body) => `${e.n ? `  ${e.n}. ` : "     "}${e.state === "annulled" ? `~~${body}~~` : body}${evFixNote(e)}`;
const qWaits = (tos) => tos.map((x) => qTo(x, { gen: true })).join(", ");
const qDm = (x) => (x ? `${x.slice(8, 10)}.${x.slice(5, 7)}` : "—");
// for a question with points the state also carries "answered k of n" (while open)
const qState = (v) => (v.state === "open" ? `open since ${qDm(v.at)} · waits for ${qTo(v.to, { gen: true })}${v.total > 1 ? ` · answered ${v.answered} of ${v.total}` : ""}` : v.state === "answered" ? `answered ${qDm(v.answer.at)} (${qWho(v.answer)})` : `dropped ${qDm(v.dropped.at)} (${qWho(v.dropped)})`);
// a question point: "n. [title] text", options "1) label — explanation", the recommendation and the point's current answer
const qRec = (rec, options) => rec.text ?? (rec.options ?? []).map((n) => options[n - 1]?.label ?? n).join(", ");
const qPartAnswer = (a, options) => {
    const labels = (a.options ?? []).map((n) => options[n - 1]?.label ?? n);
    return `${labels.length ? `[${a.options.join(", ")}] ${labels.join(", ")}` : ""}${labels.length && a.text ? " · " : ""}${a.text ?? ""}`;
};
const qPartLines = (p) => {
    const out = [`${p.n}. ${p.title ? `[${p.title}] ` : ""}${p.text}`];
    p.options.forEach((o, n) => out.push(`  ${n + 1}) ${o.label}${o.description ? ` — ${o.description}` : ""}`));
    if (p.rec) out.push(`  recommendation: ${qRec(p.rec, p.options)}`);
    if (p.answer) out.push(`  answer ${qDm(p.answer.at)} (${qWho(p.answer.author)}): ${qPartAnswer(p.answer, p.options)}`);
    return out;
};
// the whole question (show) and as a list line (questions)
function printQuestion(v) {
    console.log(`question ${v.id} · ${qState(v)} · asked by ${qWho(v.asker)}${v.migrated ? " · from review" : ""}`);
    if (v.items.length) console.log(`stages: ${v.items.map((i) => `${i.id}${i.removed ? " (deleted)" : ""}${i.title ? ` — ${i.title}` : ""}`).join(" · ")}`);
    // points: the common context, then each point; one point with its own text (not equal to the context) — the same way
    if (v.total > 1 || (v.parts?.[0] && v.parts[0].text !== v.text)) { console.log(v.text); for (const p of v.parts) for (const l of qPartLines(p)) console.log(l); }
    else {
        console.log(v.text);
        v.options.forEach((o, n) => console.log(`  ${n + 1}) ${o}`));
        if (v.rec) console.log(`recommendation: ${v.rec}`);
    }
    if (v.cost) console.log(`cost of waiting: ${v.cost}`);
    for (const r of v.routes) console.log(`redirected ${qDm(r.at)} → ${qTo(r.to)} (${qWho(r)})${r.why ? `: ${r.why}` : ""}`);
    // earlier answers, drops and reopens — in order, before the current answer
    for (const r of v.past ?? []) { if (r.kind === "answer" && r.text == null) continue; console.log(r.kind === "answer" ? `earlier answer (${qDm(r.at)}, ${qWho(r)}):${r.option ? ` [option ${r.option}]` : ""} ${r.text}`
        : r.kind === "drop" ? `was dropped (${qDm(r.at)}, ${qWho(r)}): ${r.why ?? ""}` : `reopened (${qDm(r.at)}, ${qWho(r)})${r.why ? `: ${r.why}` : ""}`); }
    // for a question with points the answers are in the points' lines (the record's old columns are empty there)
    if (v.answer && !(v.total > 1)) console.log(`answer ${qDm(v.answer.at)} (${qWho(v.answer)}):${v.answer.option ? ` [option ${v.answer.option}]` : ""} ${v.answer.text}`);
    if (v.dropped) console.log(`dropped ${qDm(v.dropped.at)} (${qWho(v.dropped)}): ${v.dropped.why}`);
    console.log(`uid ${v.uid}`);
}
const questionLine = (v) => {
    const head = `${v.id.padEnd(18)} ${qState(v)} · asked by ${qWho(v.asker)}${v.items.length ? ` · ${v.items.map((i) => i.id).join(", ")}` : ""}`;
    const text = v.text.replace(/\s*\n+\s*/g, " ").slice(0, 200);
    // for a question with points — each point in its own lines; the answer and the drop — in the points' lines / below
    const body = v.total > 1
        ? [`    ${text}`, ...v.parts.flatMap((p) => qPartLines(p).map((l) => `    ${l}`))].join("\n")
        : `    ${text}${v.options.length ? `\n    options: ${v.options.map((o, n) => `${n + 1}) ${o}`).join(" · ").slice(0, 300)}` : ""}${v.answer ? `\n    → ${v.answer.option ? `[${v.answer.option}] ` : ""}${String(v.answer.text ?? "").replace(/\s*\n+\s*/g, " ").slice(0, 200)}` : ""}`;
    // the drop — for any question; for a one-point question — if there is no answer (as it was before points)
    const end = v.dropped && !(v.total <= 1 && v.answer) ? `\n    dropped: ${String(v.dropped.why ?? "").slice(0, 200)}` : "";
    return `${head}\n${body}${end}`;
};
// ── question points: flags after --part belong to it (ask), an answer by points (answer) ────────────────────────────────────
const PART_ASK = 'ask <plan>[/<stage>[,<stage>…]] "<question>" --part "<point>" [--title "…"] [--option "label[ :: explanation]"]… [--multi] [--rec N[,M]|"…"]… | --parts-file <file.json>';
const PART_ANSWER = 'answer <plan>/Q-<n> --part N [--option M[,K]] ["<text>"]… [--at D] (for a one-point question — "<answer>" [--option N])';
// a point option: "label" or "label :: explanation"; the recommendation: comma-separated numbers or text
const qOptOf = (v) => { const at = v.indexOf(" :: "); return at < 0 ? { label: v } : { label: v.slice(0, at), description: v.slice(at + 4) }; };
const qRecOf = (v) => (/^\d+(,\d+)*$/.test(v) ? { options: v.split(",").map(Number) } : { text: v });
// ask points: --part starts a point, the following --title/--option/--multi/--rec belong to it; --parts-file — the same JSON array (the REST form).
// Without --part and --parts-file — null (the old behaviour). A flag's value is the next token if it is not a flag (as in the general argv parsing)
function askParts() {
    const file = flags["parts-file"];
    if (file !== undefined) {
        if (file === true) die(PART_ASK);
        for (const f of ["part", "title", "option", "multi", "rec"]) if (argv.includes(`--${f}`)) die(`ask: --parts-file or --${f} — one of the two`);
        let v;
        try { v = JSON.parse(readFileSync(String(file), "utf8")); } catch (e) { die(`ask --parts-file ${file}: ${e.message}`); }
        if (!Array.isArray(v)) die(`ask --parts-file ${file}: a JSON array of points`);
        return v;
    }
    if (!argv.includes("--part")) return null;
    const out = [];
    let cur = null;
    const val = (n) => { const v = argv[n + 1]; return v === undefined || v.startsWith("--") ? die(PART_ASK) : v; };
    for (let n = 0; n < argv.length; n++) {
        const a = argv[n];
        if (a === "--part") { cur = { text: val(n) }; out.push(cur); n++; }
        else if (a === "--title") { if (!cur) die("ask: --title belongs to a point, after --part"); cur.title = val(n); n++; }
        else if (a === "--option") { if (!cur) die("ask: --option before the first --part — options belong to a point, after --part"); (cur.options ??= []).push(qOptOf(val(n))); n++; }
        else if (a === "--multi") { if (!cur) die("ask: --multi belongs to a point, after --part"); cur.multi = true; }
        else if (a === "--rec") { if (!cur) die("ask: --rec belongs to a point, after --part"); cur.rec = qRecOf(val(n)); n++; }
    }
    return out;
}
// an answer by points: --part N starts a point's answer, --option M[,K] — its options, bare words after it — its text; repeatable.
// Without --part — null (the old behaviour). The question address is the first bare token, values of other flags are not counted as text
function answerParts() {
    if (!argv.includes("--part")) return null;
    const out = [];
    let cur = null, bare = 0;
    for (let n = 0; n < argv.length; n++) {
        const a = argv[n], v = argv[n + 1], has = v !== undefined && !v.startsWith("--");
        if (a === "--part") {
            if (!has || !/^[1-9]\d*$/.test(v)) die(PART_ANSWER);
            cur = { n: Number(v) }; out.push(cur); n++;
        } else if (a === "--option") {
            if (!cur) die("answer: --option — after --part N");
            if (!has || !/^[1-9]\d*(,[1-9]\d*)*$/.test(v)) die(PART_ANSWER);
            (cur.options ??= []).push(...v.split(",").map(Number)); n++;
        } else if (a.startsWith("--")) { if (has) n++; } // a value of another flag (--at …) is not text
        else if (bare++ < 2) continue;                   // the command and the question address
        else if (!cur) die("answer: text — after --part N");
        else cur.text = cur.text ? `${cur.text} ${a}` : a;
    }
    return out;
}
if (cmd === "ask") {
    // aiplan ask <plan>[/<stage>[,<stage>…]] "<question>" [--option "…"]… [--rec "…"] [--cost "…"] [--to <person>|owner] [--at D]
    const USAGE = 'ask <plan>[/<stage>[,<stage>…]] "<question>" [--option "…"]… [--rec "…"] [--cost "…"] [--to <person>|owner] [--due "<when>"]';
    const addr = pos[0], text = pos.slice(1).join(" ");
    const parts = askParts();
    if (!addr || !text) die(parts ? PART_ASK : USAGE);
    const at0 = addr.indexOf("/"), pl = at0 < 0 ? addr : addr.slice(0, at0), keys = at0 < 0 ? [] : addr.slice(at0 + 1).split(",").filter(Boolean);
    const options = parts ? [] : argv.flatMap((x, n) => (x === "--option" && argv[n + 1] !== undefined && !argv[n + 1].startsWith("--") ? [argv[n + 1]] : x === "--option" ? die(USAGE) : []));
    for (const f of ["rec", "cost", "to"]) if (flags[f] === true) die(parts ? PART_ASK : USAGE);
    if (text.length < core.WHY_MIN && !options.length && !flags.rec && !parts) console.error("⚠️ too short: question · options (--option) · recommendation (--rec) · cost of waiting (--cost)");
    const { name, place } = await locate(pl, "ask", keys[0] ? { key: keys[0] } : {});
    const body = parts ? { text, items: keys, parts } : { text, items: keys, ...(options.length ? { options } : {}), rec: flags.rec };
    const due0 = dueFlag("ask"); // the question's "decide by" (009): a promise record with why "set at creation"
    const r = await exec(place).askQuestion(name, { ...body, cost: flags.cost, to: flags.to, at: flags.at, ...(due0 !== undefined ? { due: due0 } : {}) });
    console.log(`recorded [${PLACE[place].tag}]: ${r.id}${r.items.length ? ` → ${r.items.map((k) => `${name}/${k}`).join(", ")}` : ""} · addressee ${r.to ?? "plan owner"}${r.total > 1 ? ` · points ${r.total}` : ""}`);
    process.exit(0);
}
if (cmd === "answer" || cmd === "drop-question" || cmd === "redirect" || cmd === "reopen-question") {
    const USAGE = { answer: 'answer <plan>/Q-<n> "<answer>" [--option N]', "drop-question": 'drop-question <plan>/Q-<n> --why "<why dropped>"', redirect: 'redirect <plan>/Q-<n> --to <person>|owner [--why "…"]',
        "reopen-question": 'reopen-question <plan>/Q-<n> --why "<why reopened>"' }[cmd];
    if (!pos[0]) die(USAGE);
    const { plan: pl, ref } = await questionAddr(pos[0], cmd);
    const { name, place } = await locate(pl, cmd);
    const X = exec(place);
    let r;
    if (cmd === "answer") {
        // an answer by points: --part N [--option M[,K]] ["<text>"]…, repeatable
        const parts = answerParts();
        if (parts) {
            r = await X.answerQuestion(name, ref, { parts, at: flags.at });
            console.log(`recorded [${PLACE[place].tag}]: ${r.id} answer by points ${parts.map((a) => a.n).join(", ")} · answered ${r.answered} of ${r.total}`);
            process.exit(0);
        }
        const text = pos.slice(1).join(" ") || undefined;
        const option = flags.option == null ? undefined : /^[1-9]\d{0,1}$/.test(String(flags.option)) ? Number(flags.option) : die(`answer --option N — the option number (${USAGE})`);
        if (!text && option == null) die(USAGE);
        r = await X.answerQuestion(name, ref, { text, option, at: flags.at });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} ${r.changed ? "answer changed" : "answered"}${option ? ` (option ${option})` : ""}${r.changed ? ` · earlier (${qDm(r.was.at)}): ${r.was.option ? `[option ${r.was.option}] ` : ""}${String(r.was.text ?? "").replace(/\s*\n+\s*/g, " ").slice(0, 120)}` : ""}`);
    } else if (cmd === "reopen-question") {
        if (!flags.why || flags.why === true) die(USAGE);
        r = await X.reopenQuestion(name, ref, { why: String(flags.why), at: flags.at });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} reopened (was ${r.was === "answered" ? "answered" : "dropped"}) · waits for ${r.to ?? "the plan owner"}`);
    } else if (cmd === "drop-question") {
        if (!flags.why || flags.why === true) die(USAGE);
        r = await X.dropQuestion(name, ref, { why: String(flags.why), at: flags.at });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} dropped`);
    } else {
        if (!flags.to || flags.to === true || flags.why === true) die(USAGE);
        r = await X.redirectQuestion(name, ref, { to: String(flags.to), why: flags.why, at: flags.at });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} → ${r.to ?? "plan owner"}${r.from !== undefined ? ` (was ${r.from ?? "plan owner"})` : ""}`);
    }
    process.exit(0);
}
if (cmd === "questions" || (cmd === "show" && /^.+\/Q-[1-9]\d{0,8}$/.test(pos[0] ?? ""))) {
    if (cmd === "show") {
        const { plan: pl, ref } = await questionAddr(pos[0], "show");
        const { name, place } = await locate(pl, "show");
        const qv = await executor(place).questionView(name, ref);
        // --json (the chat bridge): the whole question view — the state (answered of total), the addressee, the asker, the stages,
        // the points (title, text, options, multi, rec) and the current answer by points; the chat post is drawn from it
        if (flags.json) console.log(JSON.stringify(qv, null, 2)); else printQuestion(qv);
        process.exit(0);
    }
    // aiplan questions [--plan P] [--open|--answered|--dropped|--all] [--who K] [--to K|owner] [--mine] [--json]
    const st = flags.all ? "all" : flags.answered ? "answered" : flags.dropped ? "dropped" : "open";
    for (const f of ["who", "to"]) if (flags[f] === true) die(`questions --${f} <person key>`);
    const o = { state: st, who: flags.who ? String(flags.who) : undefined, to: flags.to ? String(flags.to) : undefined, mine: !!flags.mine };
    // --json (the chat bridge, the "Waiting for you" post): question view rows of both places as one array — a row has place (server | local),
    // first (the first non-empty line of the text) and url (the "Questions" window at the question: PLAN_PUBLIC_URL from env or the config file, otherwise <PLAN_URL>/ui); mirrors
    // of the answering server are not repeated in the local part, as in the text output; the server is unreachable — only local ones, ⚠️ to stderr
    if (flags.json) {
        const base = (remote.publicBase() || core.PLAN_APP).replace(/\/+$/, "");
        const rows = [];
        const take = async (X, place, hide) => {
            const v = await X.questionsView({ ...o, plan: flags.plan });
            for (const r of v.rows.filter((x) => !hide?.has(x.plan))) rows.push({ ...r, place,
                first: String(r.text ?? "").split("\n").map((x) => x.trim()).find(Boolean) ?? "",
                url: `${base}/questions?state=${r.state === "open" ? "open" : "done"}#q-${encodeURIComponent(r.plan)}-${r.n}` });
        };
        if (flags.plan) { const { name, place } = await locate(String(flags.plan), "export"); flags.plan = name; await take(executor(place), place === "remote" ? "server" : "local"); }
        else { const ok = URL_ ? await remotePart(() => take(R, "server", null)) : false; if (LOCAL) await take(L, "local", ok ? mirrorsHere() : null); }
        console.log(JSON.stringify({ state: st, rows }, null, 2));
        process.exit(0);
    }
    let n = 0;
    const print = async (X, place, hide) => {
        const v = await X.questionsView({ ...o, plan: flags.plan });
        for (const r of v.rows.filter((x) => !hide?.has(x.plan))) { n++; console.log(questionLine(r)); }
    };
    if (flags.plan) { const { name, place } = await locate(String(flags.plan), "export"); flags.plan = name; await print(executor(place), place); } else await bothPlaces(print);
    if (!n) console.log(st === "open" ? "no open questions" : "no questions");
    process.exit(0);
}
// ── pilots inside a stage: pilot · check <plan>/P-<n> · pilot-close · pilots · show <plan>/P-<n> ──
// pilot address: <plan>/P-<n> or uuid (of the pilot or of a record of its extension: local first, then the server) → { plan, ref }
async function pilotAddr(addr, what) {
    const m = /^(.+)\/(P-[1-9]\d{0,8})$/.exec(addr ?? "");
    if (m) return { plan: m[1], ref: m[2] };
    if (core.UUID_RE.test(addr ?? "")) {
        const x = (LOCAL ? core.resolveAny(s, ctx, addr) : null) ?? (URL_ ? await remote.request("GET", `/api/resolve/${enc(addr)}`).catch((e) => { if (e instanceof PlanError && e.code === "not_found") return null; throw e; }) : null);
        if (x?.kind === "pilot") return { plan: x.plan, ref: x.uid };
        throw new PlanError("not_found", `no pilot ${addr}${x ? ` (this is ${x.kind})` : ""}`);
    }
    return die(`${what}: pilot address is <plan>/P-<n> or uuid (aiplan pilots lists them)`);
}
const P_STATE = { open: "open", accepted: "accepted", rolled_back: "rolled back", extended: "extended" };
const P_END = { accept: "accepted", rollback: "rolled back", extend: "extended" };
// next check: "dd.mm hh:mm" (a date without time: "dd.mm"); none: "waits for a decision"
const pNext = (x) => (!x ? "waits for a decision" : `${x.slice(8, 10)}.${x.slice(5, 7)}${x.length > 10 ? ` ${x.slice(11)}` : ""}`);
// display status of a pilot: the same states and labels as pilotStatus on the page (ui/frame.js), its own clock (the plan time zone):
// closed: reopened wins (reopened → P-m), extended with a continuation: extended → P-m; open: paused / waits for a decision /
// by whole days in the plan time zone: overdue N d / today / running
const pTzDay = () => todayTz();
const pToShort = (id) => { const at = String(id ?? "").lastIndexOf("/P-"); return at < 0 ? String(id ?? "") : String(id).slice(at + 1); };
const pStatus = (v) => {
    if (v.state && v.state !== "open") return v.reopened ? { k: "reopened", label: `reopened → ${pToShort(v.reopened.to)}` }
        : v.state === "extended" && v.end?.to ? { k: "extended", label: `extended → ${pToShort(v.end.to)}` }
        : { k: v.state, label: P_STATE[v.state] ?? v.state };
    if (v.paused) return { k: "paused", label: "paused" };
    if (!v.next) return { k: "waiting", label: "waits for a decision" };
    const d = Math.round((Date.parse(`${pTzDay()}T00:00:00Z`) - Date.parse(`${String(v.next).slice(0, 10)}T00:00:00Z`)) / 86_400_000);
    // today, but the time has passed (next with hours; the core returns overdue): overdue by the clock
    return d >= 1 ? { k: "late", label: `overdue ${d} d` } : d === 0 && v.overdue && String(v.next).length > 10 ? { k: "late", label: `overdue since ${String(v.next).slice(11, 16)}` }
        : d === 0 ? { k: "today", label: "today" } : { k: "going", label: "running" };
};
// paused (pilot-pause): no check line and no "overdue": "open since … · paused: <why>"
const pState = (v) => (v.state === "open" ? `open since ${pNext(v.since)} · ${v.paused ? `paused${v.paused.why ? `: ${v.paused.why}` : ""}` : `${pStatus(v).label}${v.next ? ` · check ${pNext(v.next)}` : ""}`}` : `${pStatus(v).label} ${qDm(v.end.at)} (${qWho(v.end)})`);
const pPct = (c) => String(c.pct);
const pCoverage = (c) => `${c.covered} of ${c.total}${c.unit ? ` ${c.unit}` : ""} · ${pPct(c)} %`;
const pCoverageShort = (c) => `${c.covered}/${c.total}${c.unit ? ` ${c.unit}` : ""}, ${pPct(c)} %`;
// rollout: "rollout 1 638 of 1 699 hosts · 96,4 % · wave 3 of 3"; without a target only "wave k of n", and only while
// there is more than one wave and one of them is open (otherwise every stage with a former pilot shows "wave 1 of 1": noise, not a rollout).
// current wave: the open one (the last of the open ones), otherwise the last one; digit groups separated by spaces, as on the page
const pGrp = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const pRollout = (ro) => {
    const w = ro.waves.length ? `wave ${Math.max(0, ...ro.waves.filter((x) => x.state === "open").map((x) => x.n)) || ro.waves[ro.waves.length - 1].n} of ${ro.waves.length}` : "";
    if (ro.target == null && !(ro.waves.length > 1 && ro.waves.some((x) => x.state === "open"))) return "";
    return ro.target != null ? `rollout ${pGrp(ro.covered)} of ${pGrp(ro.target)}${ro.unit ? ` ${ro.unit}` : ""} · ${pPct(ro)} %${w ? ` · ${w}` : ""}` : w;
};
// amendment description (pilot-amend): the given fields on one line
const amendDesc = (f = {}) => [f.where != null ? `where: ${f.where}` : null, f.criterion != null ? `criterion: ${f.criterion}` : null,
    f.target != null ? `target ${pGrp(f.target)}${f.unit ? ` ${f.unit}` : ""}` : null, f.thresholds != null ? `thresholds ${f.thresholds.length}` : null].filter(Boolean).join(" · ") || "—";
function printPilot(v) {
    console.log(`pilot ${v.id} · ${pState(v)} · opened by ${qWho(v.opener)}${v.from ? ` · continues ${v.from}` : ""}`);
    console.log(`stage: ${v.item.id}${v.item.removed ? " (removed)" : ""}${v.item.title ? ` — ${v.item.title}` : ""}`);
    console.log(v.title);
    if (v.where) console.log(`where: ${v.where}`);
    if (v.criterion) console.log(`criterion: ${v.criterion}`);
    // amendment history (pilot-amend): the given fields, the author, the reason
    for (const a of v.amends ?? []) console.log(`amendment ${qDm(a.at)} (${qWho(a)}): ${amendDesc(a.fields)}${a.why ? ` — ${a.why}` : ""}`);
    if (v.coverage) console.log(`coverage: ${pCoverage(v.coverage)}`);
    // thresholds and their verdict: values come from the last check with metrics; "no number": that check has no such metric
    if (v.thresholds?.length) {
        const z = new Map((v.checks.filter((c) => c.verdicts?.length).pop()?.verdicts ?? []).map((x) => [x.metric, x]));
        for (const t of v.thresholds) { const x = z.get(t.metric); console.log(`threshold ${t.metric} ${t.op} ${t.value}${x ? (x.state === "missing" ? " · no number" : ` → ${x.actual} ${x.state === "ok" ? "✓" : "✗"}`) : ""}`); }
    }
    if (v.last) console.log(`verdict ${v.last.ok} of ${v.last.total} ✓ (${qDm(v.last.at)})`);
    for (const [name, pts] of Object.entries(v.series ?? {})) console.log(`series ${name}: ${pts.slice(-8).map((p) => `${qDm(p.at)} ${p.value}`).join(" · ")}`);
    for (const c of v.checks) console.log(`check ${qDm(c.at)} (${qWho(c)}): ${c.text}${c.metrics?.length ? ` · ${c.metrics.map((m) => `${m.name}=${m.value}`).join(" ")}` : ""} · next: ${pNext(c.next)}`);
    if (v.end) console.log(`${P_END[v.end.ev]} ${qDm(v.end.at)} (${qWho(v.end)})${v.end.why ? `: ${v.end.why}` : ""}${v.end.to ? ` → ${v.end.to}` : ""}`);
    console.log(`uid ${v.uid}`);
}
const pilotLine = (v) => `${v.id.padEnd(16)} ${pState(v)} · ${v.item.id}\n    ${v.title.replace(/\s*\n+\s*/g, " ").slice(0, 200)}${v.coverage ? `\n    coverage: ${pCoverage(v.coverage)}` : ""}${v.thresholdsOk ? `\n    thresholds ${v.thresholdsOk.ok} of ${v.thresholdsOk.total} ✓` : ""}${v.where ? `\n    where: ${v.where.replace(/\s*\n+\s*/g, " ").slice(0, 200)}` : ""}${v.criterion ? `\n    criterion: ${v.criterion.replace(/\s*\n+\s*/g, " ").slice(0, 200)}` : ""}`;
if (cmd === "pilot") {
    const USAGE = 'pilot <plan>/<key> "<title>" --where "<hosts, customers>" --next "YYYY-MM-DD[ HH:MM]" --criterion "<decision criterion>" [--target N --unit "…"] [--threshold "<name><op>number"]…';
    const addr = pos[0], title = pos.slice(1).join(" ");
    if (!addr || !title || !addr.includes("/")) die(USAGE);
    for (const f of ["where", "next", "criterion", "target", "unit"]) if (flags[f] === true || (["where", "next"].includes(f) && flags[f] == null)) die(`${USAGE} (no --${f})`);
    const thresholds = repeated("threshold", (v) => core.pilotThresholdOf(v, "pilot --threshold"), USAGE);
    const [pl, key] = [addr.slice(0, addr.indexOf("/")), addr.slice(addr.indexOf("/") + 1)];
    const { name, place } = await locate(pl, "pilot", { key });
    // the next wave: --criterion is required only while the stage has no pilots yet; otherwise it is inherited from the last wave (the core)
    if (flags.criterion == null) { const cur = await exec(place).itemView(name, key).catch(() => null); if (!cur?.item?.pilots?.length) die(`${USAGE} (no --criterion)`); }
    const r = await exec(place).openPilotOn(name, key, { title, where: String(flags.where), next: String(flags.next), criterion: flags.criterion == null ? undefined : String(flags.criterion), target: flags.target != null ? Number(flags.target) : undefined, unit: flags.unit != null ? String(flags.unit) : undefined, ...(thresholds.length ? { thresholds } : {}), at: flags.at, ...takeOf() });
    console.log(`recorded [${PLACE[place].tag}]: ${r.id} → ${name}/${r.key} · check ${pNext(r.next)}${r.thresholds ? ` · thresholds ${r.thresholds.length}` : ""}`);
    agentSaid(r);
    process.exit(0);
}
// aiplan check without a pilot address is a check of the plan; a uuid is a pilot, and only with a result text
if ((cmd === "check" && pos[0] && (/^.+\/P-[1-9]\d{0,8}$/.test(pos[0]) || (core.UUID_RE.test(pos[0]) && pos.length > 1))) || cmd === "pilot-close") {
    const USAGE = cmd === "check" ? 'check <plan>/P-<n> "<result in one line>" [--next "YYYY-MM-DD[ HH:MM]"] [--covered k[/n]] [--metric name=number]…'
        : 'pilot-close <plan>/P-<n> --accept|--rollback --why "…" | --extend "<title of the next one>" [--where "…"] [--next "…"] [--why "…"] [--target N --unit "…"] [--threshold …]';
    if (!pos[0]) die(USAGE);
    const { plan: pl, ref } = await pilotAddr(pos[0], cmd);
    const { name, place } = await locate(pl, cmd === "check" ? "pilot-check" : cmd);
    const X = exec(place);
    if (cmd === "check") {
        const text = pos.slice(1).join(" ");
        if (!text || flags.next === true) die(USAGE);
        let coverage = {};
        if (flags.covered !== undefined) {
            const m = flags.covered === true ? null : /^(\d+)(?:\/(\d+))?$/.exec(String(flags.covered));
            if (!m) die("check --covered k[/n]: k is an integer ≥ 0, n is an integer ≥ 1");
            coverage = { covered: Number(m[1]), ...(m[2] != null ? { total: Number(m[2]) } : {}) };
        }
        const metrics = repeated("metric", (v) => core.pilotMetricOf(v, "check --metric"), USAGE);
        const r = await X.checkPilot(name, ref, { text, next: flags.next != null ? String(flags.next) : undefined, ...coverage, ...(metrics.length ? { metrics } : {}), at: flags.at, ...takeOf() });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} check · next: ${pNext(r.next)}${r.coverage ? ` · coverage ${pCoverageShort(r.coverage)}` : ""}${r.thresholdsOk ? ` · thresholds ${r.thresholdsOk.ok} of ${r.thresholdsOk.total} ✓` : ""}`);
        // a check metric named like the measure of a goal linked to the pilot's stage also becomes a point of that goal
        for (const g of r.goalWrites ?? []) console.log(`goal point ${g.id}: ${g.value}`);
        agentSaid(r);
        process.exit(0);
    }
    const outs = ["accept", "rollback", "extend"].filter((f) => flags[f] !== undefined);
    if (outs.length !== 1) die(`${USAGE} (exactly one outcome)`);
    const outcome = outs[0];
    for (const f of ["why", "where", "next", "target", "unit"]) if (flags[f] === true) die(USAGE);
    if (outcome === "extend" && (flags.extend === true || !String(flags.extend).trim())) die(USAGE);
    if (outcome !== "extend" && flags[outcome] !== true) die(`${USAGE} (--${outcome} takes no value; the reason goes in --why)`);
    if (outcome !== "extend" && (flags.why == null)) die(USAGE);
    const thresholds = repeated("threshold", (v) => core.pilotThresholdOf(v, "pilot-close --threshold"), USAGE); // without --extend the core refuses it (--threshold is only for --extend)
    const r = await X.closePilot(name, ref, { outcome, why: flags.why != null ? String(flags.why) : undefined, ...(outcome === "extend" ? { title: String(flags.extend), where: flags.where != null ? String(flags.where) : undefined, next: flags.next != null ? String(flags.next) : undefined, target: flags.target != null ? Number(flags.target) : undefined, unit: flags.unit != null ? String(flags.unit) : undefined } : {}), ...(thresholds.length ? { thresholds } : {}), at: flags.at, ...takeOf() });
    agentSaid(r);
    console.log(`recorded [${PLACE[place].tag}]: ${r.id} ${P_STATE[r.state]}${r.extended ? ` → ${r.extended.id} · check ${pNext(r.extended.next)}` : ""}`);
    if (r.lastOpen) console.log(`${name}/${r.key} has no open pilots left; to close the stage: aiplan done ${name}/${r.key} --effect "<measured effect>"`);
    process.exit(0);
}
// status operations of a pilot: pause, resume, move, amend, reopen; journaled in pilot_marks
if (["pilot-pause", "pilot-resume", "pilot-next", "pilot-amend", "pilot-reopen"].includes(cmd)) {
    const USAGE = { "pilot-pause": 'pilot-pause <plan>/P-<n> --why "…"', "pilot-resume": 'pilot-resume <plan>/P-<n> --next "YYYY-MM-DD[ HH:MM]" [--why "…"]',
        "pilot-next": 'pilot-next <plan>/P-<n> --next "YYYY-MM-DD[ HH:MM]" --why "…"',
        "pilot-amend": 'pilot-amend <plan>/P-<n> [--where "…"] [--criterion "…"] [--target N --unit "…"] [--threshold "<name><op>number"]… --why "…"',
        "pilot-reopen": 'pilot-reopen <plan>/P-<n> --why "…" [--next "YYYY-MM-DD[ HH:MM]"]' }[cmd];
    if (!pos[0]) die(USAGE);
    for (const f of ["why", "next", "where", "criterion", "target", "unit"]) if (flags[f] === true) die(USAGE);
    if ((cmd === "pilot-resume" || cmd === "pilot-next") && flags.next == null) die(`${USAGE} (no --next)`);
    if ((cmd === "pilot-pause" || cmd === "pilot-next" || cmd === "pilot-amend" || cmd === "pilot-reopen") && flags.why == null) die(`${USAGE} (no --why)`);
    if (cmd === "pilot-amend" && ["where", "criterion", "target", "unit", "threshold"].every((f) => flags[f] === undefined)) die(`${USAGE} (no field to amend)`);
    const thresholds = cmd === "pilot-amend" ? repeated("threshold", (v) => core.pilotThresholdOf(v, "pilot-amend --threshold"), USAGE) : [];
    const { plan: pl, ref } = await pilotAddr(pos[0], cmd);
    const { name, place } = await locate(pl, cmd);
    const X = exec(place);
    const base = { at: flags.at, ...takeOf() };
    let r;
    if (cmd === "pilot-pause") {
        r = await X.pausePilot(name, ref, { why: String(flags.why), ...base });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} paused: ${r.paused.why}`);
    } else if (cmd === "pilot-resume") {
        r = await X.resumePilot(name, ref, { next: String(flags.next), why: flags.why != null ? String(flags.why) : undefined, ...base });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} resumed · next: ${pNext(r.next)}`);
    } else if (cmd === "pilot-next") {
        r = await X.nextPilot(name, ref, { next: String(flags.next), why: String(flags.why), ...base });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} moved · next: ${pNext(r.next)}`);
    } else if (cmd === "pilot-amend") {
        r = await X.amendPilot(name, ref, { why: String(flags.why), where: flags.where != null ? String(flags.where) : undefined, criterion: flags.criterion != null ? String(flags.criterion) : undefined,
            target: flags.target != null ? Number(flags.target) : undefined, unit: flags.unit != null ? String(flags.unit) : undefined, ...(thresholds.length ? { thresholds } : {}), ...base });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} amended · ${amendDesc(r.amended)}`);
    } else {
        r = await X.reopenPilot(name, ref, { why: String(flags.why), next: flags.next != null ? String(flags.next) : undefined, ...base });
        console.log(`recorded [${PLACE[place].tag}]: ${r.id} reopened → ${r.reopened.id} · check ${pNext(r.reopened.next)}`);
    }
    agentSaid(r);
    process.exit(0);
}
if (cmd === "pilots" || (cmd === "show" && /^.+\/P-[1-9]\d{0,8}$/.test(pos[0] ?? ""))) {
    if (cmd === "show") {
        const { plan: pl, ref } = await pilotAddr(pos[0], "show");
        const { name, place } = await locate(pl, "show");
        printPilot(await executor(place).pilotOne(name, ref));
        process.exit(0);
    }
    // aiplan pilots [--plan P] [--all]
    const st = flags.all ? "all" : "open";
    let n = 0;
    const print = async (X, place, hide) => {
        const v = await X.pilotsView({ state: st, plan: flags.plan });
        for (const r of v.rows.filter((x) => !hide?.has(x.plan))) { n++; console.log(pilotLine(r)); }
    };
    if (flags.plan) { const { name, place } = await locate(String(flags.plan), "export"); flags.plan = name; await print(executor(place), place); } else await bothPlaces(print);
    if (!n) console.log(st === "open" ? "no open pilots" : "no pilots");
    process.exit(0);
}
// ── goals above plans: outcome add|set|close|reopen|link|unlink · measure · outcomes · show G-<n> ──
// a goal lives where its stages are: the server when PLAN_URL is set, otherwise the local base (--local forces local). G-<n> is the goal id;
// a ratio measure is "N/M" (kind ratio), the denominator of a measurement is "k/N"
if (cmd === "outcome" || cmd === "measure" || cmd === "outcomes" || (cmd === "show" && /^G-[1-9]\d{0,6}$/.test(pos[0] ?? ""))) {
    const place = flags.local ? "local" : URL_ ? "remote" : "local";
    const X = executor(place), tag = PLACE[place].tag;
    const oVal = (v, t) => (t != null ? `${v}/${t}` : String(v));
    const oPct = (x) => String(x);
    // "N[/M]" in arguments and flags (base/target/measurement): a ratio is parsed the same way as --covered k/n of pilots
    const oNum = (v, what) => {
        const m = /^(-?\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/.exec(String(v).trim());
        if (!m) die(`${what}: a number N or a ratio N/M (for example 295 or 10/21; the decimal mark is a dot)`);
        return { value: Number(m[1]), ...(m[2] != null ? { total: Number(m[2]) } : {}) };
    };
    // goal states: the states of a goal, in the line and in the printout
    const GSTATE = { set: "set", paused: "paused", reached: "reached", cancelled: "cancelled" };
    // goal line: "G-1 · title · <metric> <cur> <unit> (base <b> → target <t>) · 27,2 % · measured 20.11 [ · due 01.12, on track] [ · no measurement 9 d]"
    // goal units: k/N instead of base/target, the goal is the whole list. goal states: the due date and "no measurement" only for a set goal
    // (a paused goal does not hang); paused/reached/cancelled show the state and the date of the change
    const outBrief = (r) => `${r.id}${r.title ? ` · ${r.title}` : ""} · ${r.metric} ${oVal(r.cur, r.cur_total)}${r.unit ? ` ${r.unit}` : ""} (${r.units ? "unit list: base 0 → target the whole list" : `base ${oVal(r.base, r.base_total)} → target ${oVal(r.target, r.target_total)}`}) · ${oPct(r.pct)} %`;
    const outLine = (r) => `${outBrief(r)}${r.points?.length || r.at ? ` · measured ${qDm(r.points?.length ? r.points[r.points.length - 1].at : r.at)}` : ""}`
        + (r.state === "set" ? (r.due ? ` · due ${qDm(r.due)}, ${r.late || r.onTrack === false ? "behind" : "on track"}` : "") + (r.stale != null ? ` · no measurement ${r.stale} d` : "") : "")
        + (r.state && r.state !== "set" ? ` · ${GSTATE[r.state] ?? r.state}${r.stateAt?.at ? ` ${qDm(r.stateAt.at)}` : ""}` : "");
    // measure amendment description (outcome set): the given fields on one line
    const oAmendDesc = (f = {}) => [f.units === true ? "kind → unit list" : null, f.title != null ? `title → ${f.title}` : null, f.why !== undefined ? (f.why == null ? "why removed" : `why → ${f.why}`) : null,
        f.unit !== undefined ? (f.unit == null ? "unit removed" : `unit → ${f.unit}`) : null, f.base != null ? `base ${oVal(f.base, f.base_total)}` : null,
        f.base_at !== undefined ? `base as of ${f.base_at ?? "—"}` : null, f.target != null ? `target ${oVal(f.target, f.target_total)}` : null,
        f.due !== undefined ? `due ${f.due ?? "—"}` : null, f.every != null ? `measure every ${f.every} d` : null].filter(Boolean).join(" · ") || "—";
    const outWhen = (at) => `${qDm(at)}${String(at).length > 10 ? ` ${String(at).slice(11, 16)}` : ""}`;
    function printOutcome(r) {
        console.log(outLine(r));
        if (r.why) console.log(`why: ${r.why}`);
        console.log(`${r.better === "more" ? "the measure rises toward the target" : "the measure falls toward the target"} · measure every ${r.every} d${r.reached ? ` · goal reached ${qDm(r.reached.at)}` : ""}`);
        // goal states: the state and its change go in the owner line; the state history goes on separate lines
        console.log(`owner ${qWho(r.owner)} · created ${qDm(r.at)}${r.state && r.state !== "set" ? ` · ${GSTATE[r.state] ?? r.state} ${outWhen(r.stateAt?.at)}${(r.ended ?? r.stateAt)?.why ? `: ${(r.ended ?? r.stateAt).why}` : ""}` : (r.state === "set" && (r.states?.length ?? 0) > 1 ? ` · set ${outWhen(r.stateAt?.at)}${r.stateAt?.why ? `: ${r.stateAt.why}` : ""}` : "")}`);
        for (const e of (r.states ?? []).slice(1)) console.log(`state ${outWhen(e.at)} (${qWho(e)}): ${GSTATE[e.state] ?? e.state}${e.why ? ` — ${e.why}` : ""}`);
        // goal units: "remaining N:" lines (key: name · stage/status, or "no stage"), done and skipped ones folded,
        // shift over a day against the last list at least 24 h old
        if (r.units) {
            const u = r.units;
            console.log(`remaining ${u.todo.length}:`);
            for (const t of u.todo) console.log(`${t.key}${t.title ? ` — ${t.title}` : ""}${t.item ? (t.item.hidden ? " · stage hidden (the plan is not visible to you)" : t.item.removed ? ` · stage ${t.item.id} (removed)` : ` · stage ${t.item.id}${t.item.status ? ` (${core.LABEL[t.item.status] ?? t.item.status})` : ""}`) : " · no stage"}`);
            if (u.doneList.length) console.log(`done ${u.done}: ${u.doneList.map((x) => x.key).join(", ")}`);
            if (u.skipped.length) console.log(`skipped ${u.skipped.length}: ${u.skipped.map((x) => `${x.key} (${x.why ?? "no reason"})`).join(", ")}`);
            console.log(u.shift ? `shift over a day: +done ${u.shift.done.length} · returned ${u.shift.back.length} · new ${u.shift.added.length} · removed ${u.shift.removed.length} (against ${qDm(u.shift.since)})`
                : "shift over a day: nothing to compare with (no list older than a day)");
        }
        for (const it of r.items) console.log(`stage: ${it.hidden ? "hidden (the plan is not visible to you)" : `${it.id}${it.title ? ` — ${it.title}` : ""}${it.removed ? " (removed)" : ""}${it.status ? ` · ${core.LABEL[it.status] ?? it.status}` : ""}${it.end ? ` · until ${qDm(it.end)}` : ""}`}`);
        for (const a of r.amends ?? []) console.log(`amendment ${outWhen(a.at)} (${qWho(a)}): ${oAmendDesc(a.fields)}${a.why ? ` — ${a.why}` : ""}`);
        for (const p of r.points.slice(-10)) console.log(`measurement ${outWhen(p.at)} (${qWho(p.author)}): ${oVal(p.value, p.total)} — ${p.source}`);
        console.log(`uid ${r.uid}`);
    }
    const sub = cmd === "outcome" ? pos[0] : undefined;
    if (cmd === "outcome" && !["add", "set", "reach", "cancel", "pause", "resume", "reopen", "close", "link", "unlink", "skip", "unskip"].includes(sub))
        die('goal add|set|reach|cancel|pause|resume|reopen|link|unlink|skip|unskip (aiplan help)');
    const refOf = (what) => { if (!core.OUTCOME_RE.test(pos[1] ?? "")) die(`${what}: goal address is G-<n> (aiplan goals lists them)`); return pos[1]; };
    if (cmd === "outcome" && sub === "add") {
        // goal units: --units makes the goal a list of units: no base/target/better numbers, measured with aiplan measure … --items
        const units = flags.units !== undefined;
        if (units && flags.units !== true && flags.units !== "true") die('goal add --units: a flag without a value');
        const USAGE = units
            ? 'goal add "<statement>" --metric <name> --units [--unit "…"] [--base-at D] [--due D] [--every N] [--why "…"]'
            : 'goal add "<statement>" --metric <name> --unit "…" --base N[/M] [--base-at D] --target N[/M] --better less|more [--due D] [--every N] [--why "…"]';
        const title = pos.slice(1).join(" ");
        if (!title) die(USAGE);
        for (const f of units ? ["metric", "unit", "base-at", "due", "every", "why"] : ["metric", "unit", "base", "base-at", "target", "better", "due", "every", "why"]) if (flags[f] === true) die(USAGE);
        if (units) {
            for (const f of ["metric"]) if (flags[f] == null) die(`${USAGE} (no --${f})`);
            if (flags.base != null || flags.target != null || flags.better != null) die("goal add --units: base and target are the whole list, --base/--target/--better are not needed (to measure: aiplan measure G-<n> --items <file.json|->)");
        } else {
            for (const f of ["metric", "base", "target", "better"]) if (flags[f] == null) die(`${USAGE} (no --${f})`);
            if (flags.better !== "less" && flags.better !== "more") die("goal --better: less | more");
        }
        const b = units ? {} : (() => { const b0 = oNum(flags.base, "--base"), t0 = oNum(flags.target, "--target"); return { base: b0.value, ...(b0.total != null ? { base_total: b0.total } : {}), target: t0.value, ...(t0.total != null ? { target_total: t0.total } : {}), better: String(flags.better) }; })();
        const r = await X.outcomeAdd({ title, ...(flags.why != null ? { why: String(flags.why) } : {}), metric: String(flags.metric),
            ...(flags.unit != null ? { unit: String(flags.unit) } : {}), ...b,
            ...(flags["base-at"] != null ? { base_at: String(flags["base-at"]) } : {}),
            ...(flags.due != null ? { due: String(flags.due) } : {}), ...(flags.every != null ? { every: Number(flags.every) } : {}), ...(units ? { units: true } : {}) });
        console.log(`recorded [${tag}]: ${outLine(r)}`);
        process.exit(0);
    }
    if (cmd === "outcome" && sub === "set") {
        const USAGE = 'goal set G-<n> [--title "…"] [--unit "…"|-] [--why "…"|-] [--base N[/M]] [--base-at D|-] [--target N[/M]] [--due D|-] [--every N] [--units] --reason "…"';
        const ref = refOf("goal set");
        for (const f of ["title", "unit", "why", "base", "base-at", "target", "due", "every", "reason"]) if (flags[f] === true) die(USAGE);
        if (flags.units !== undefined && flags.units !== true) die(USAGE);
        if (flags.reason == null) die(`${USAGE} (no --reason)`);
        const b = { reason: String(flags.reason) };
        const opt = (f, k) => { if (flags[f] !== undefined) b[k] = flags[f] === "-" ? null : String(flags[f]); };
        opt("title", "title"); opt("unit", "unit"); opt("why", "why"); opt("base-at", "base_at"); opt("due", "due");
        if (flags.units !== undefined) b.units = true;
        if (flags.base != null) { const v = oNum(flags.base, "--base"); b.base = v.value; if (v.total != null) b.base_total = v.total; }
        if (flags.target != null) { const v = oNum(flags.target, "--target"); b.target = v.value; if (v.total != null) b.target_total = v.total; }
        if (flags.every != null) b.every = Number(flags.every);
        const r = await X.outcomeAmend(ref, b);
        console.log(`recorded [${tag}]: ${outBrief(r)} · ${oAmendDesc(r.amended)}`);
        process.exit(0);
    }
    // goal units: skipping a unit of the last list and undoing it; the goal owner (authz outcome-skip/unskip)
    if (cmd === "outcome" && (sub === "skip" || sub === "unskip")) {
        const USAGE = `goal ${sub} G-<n> <key>${sub === "skip" ? ' --why "…"' : ' [--why "…"]'}`;
        const ref = refOf(`goal ${sub}`);
        const key = pos[2];
        if (!key) die(USAGE);
        if (flags.why === true) die(USAGE);
        if (sub === "skip" && flags.why == null) die(`${USAGE} (no --why)`);
        const r = await (sub === "skip" ? X.outcomeSkip : X.outcomeUnskip)(ref, { key, ...(flags.why != null ? { why: String(flags.why) } : {}) });
        console.log(`recorded [${tag}]: ${r.id} · ${sub === "skip" ? `unit ${r.key} skipped` : `unit ${r.key} back in work`}${flags.why != null ? ` — ${flags.why}` : ""} · remaining ${oVal(r.cur, r.cur_total)}`);
        process.exit(0);
    }
    // goal states: changes of a goal's state (the owner). close no longer changes anything: the core
    // refuses with the hint goal reach | goal cancel; for it the reason is optional
    if (cmd === "outcome" && ["close", "reach", "cancel", "pause", "resume", "reopen"].includes(sub)) {
        const USAGE = sub === "resume" ? 'goal resume G-<n> [--due D] [--why "…"]' : sub === "reach" ? 'goal reach G-<n> [--why "…"]' : `goal ${sub} G-<n> --why "…"`;
        const ref = refOf(`goal ${sub}`);
        if (flags.why === true || flags.due === true) die(USAGE);
        if ((sub === "cancel" || sub === "pause" || sub === "reopen") && (flags.why == null || !String(flags.why).trim())) die(`${USAGE} (no --why)`);
        const b = {};
        if (flags.why != null && String(flags.why).trim()) b.why = String(flags.why);
        if (sub === "resume" && flags.due != null) b.due = String(flags.due);
        const r = await ({ close: X.outcomeClose, reach: X.outcomeReach, cancel: X.outcomeCancel, pause: X.outcomePause, resume: X.outcomeResume, reopen: X.outcomeReopen })[sub](ref, b);
        const w = { close: "closed", reach: "reached", cancel: "cancelled", pause: "paused", resume: "set", reopen: "set again" }[sub];
        console.log(`recorded [${tag}]: ${r.id} ${w} · ${outWhen(r.stateAt.at)}${b.why ? `: ${b.why}` : ""}`);
        process.exit(0);
    }
    if (cmd === "outcome" && (sub === "link" || sub === "unlink")) {
        const USAGE = `goal ${sub} G-<n> <plan>/<key>${sub === "unlink" ? ' [--why "…"]' : ""}`;
        const ref = refOf(`goal ${sub}`);
        const item = pos[2];
        if (!item || !item.includes("/")) die(USAGE);
        if (sub === "unlink" && (flags.why === true || (flags.why != null && !String(flags.why).trim()))) die(USAGE);
        const r = await (sub === "link" ? X.outcomeLink : X.outcomeUnlink)(ref, { item, ...(sub === "unlink" && flags.why != null ? { why: String(flags.why) } : {}) });
        console.log(`recorded [${tag}]: ${r.id} ${sub === "link" ? "stage linked" : "stage unlinked"} ${r.item}`);
        process.exit(0);
    }
    if (cmd === "measure") {
        // goal units: --items <file.json|-> is the unit list of a list goal instead of a number (meaning and refusals: the core)
        const USAGE = 'measure G-<n> <number>[/N] | --items <file.json|-> [--at "YYYY-MM-DD[ HH:MM]"] --source "…"';
        if (!core.OUTCOME_RE.test(pos[0] ?? "")) die("measure: goal address is G-<n> (aiplan goals lists them)");
        if (flags.source == null || flags.source === true || flags.at === true) die(USAGE);
        if (flags.items !== undefined) {
            if (flags.items === true || pos[1] != null) die(USAGE);
            const src = String(flags.items);
            let items;
            try { items = JSON.parse(src === "-" ? readFileSync(0, "utf8") : readFileSync(src, "utf8")); }
            catch (e) { die(`measure --items: ${src === "-" ? "stdin" : src} — ${e instanceof SyntaxError ? "not JSON" : e.message}`); }
            const r = await X.measure(pos[0], { items, ...(flags.at != null ? { at: String(flags.at) } : {}), source: String(flags.source) });
            console.log(r.duplicate ? `already recorded [${tag}]: ${r.id} · measurement ${outWhen(r.at)} list of ${r.total} units (${r.source}) already exists for this day from this source; no new line`
                : `recorded [${tag}]: ${outBrief(r)} · measurement ${outWhen(r.at)} ${oVal(r.value, r.total)} (${r.source})`);
            process.exit(0);
        }
        if (!pos[1]) die(USAGE);
        const v = oNum(pos[1], "measure");
        const r = await X.measure(pos[0], { value: v.value, ...(v.total != null ? { total: v.total } : {}), ...(flags.at != null ? { at: String(flags.at) } : {}), source: String(flags.source) });
        // a repeat (the same day, source and value) has no computed result: print the fact without a new line, not an empty progress
        console.log(r.duplicate ? `already recorded [${tag}]: ${r.id} · measurement ${outWhen(r.at)} ${oVal(r.value, r.total)} (${r.source}) already exists for this day from this source; no new line`
            : `recorded [${tag}]: ${outBrief(r)} · measurement ${outWhen(r.at)} ${oVal(r.value, r.total)} (${r.source})`);
        process.exit(0);
    }
    if (cmd === "outcomes") {
        // goal states: by default set and paused goals (the active ones), --all shows every state; the line shows the state
        const v = await X.outcomesView({ state: flags.all ? "all" : "active" });
        if (flags.json) { console.log(JSON.stringify(v)); process.exit(0); }
        if (!v.rows.length) console.log(flags.all ? "no goals" : "no set or paused goals");
        for (const r of v.rows) console.log(outLine(r));
        process.exit(0);
    }
    if (cmd === "show") printOutcome(await X.outcomeView(pos[0]));
    process.exit(0);
}
// ── cards: a Kaiten card as a plan entity of its own, a link from a stage to a card ────────
// Linking/unlinking is a write (allowed for the stage holder or the plan owner, core+authz); viewing reads both places, like "Hanging":
// the server when PLAN_URL is set and the local base; with the server unreachable, the local copy with a line in stderr. Kaiten is always read and
// changed here, with the key of whoever runs the CLI (PLAN_KAITEN_TOKEN / KAITEN_TOKEN): the service has no key, so a ready
// snapshot goes to the server, and the CLI sets/removes the backlink itself and reports the outcome (the decision is in the link/unlink answer)
if (cmd === "card" || cmd === "cards") {
    const ROLL = { planned: "planned", in_progress: "in progress", waiting: "waits", done: "done" };
    const ref = pos[0] ?? "";
    // linking/unlinking: the stage's plan decides the place (a plan lives in exactly one)
    if (cmd === "card" && (ref === "link" || ref === "unlink")) {
        const sub = ref;
        const USAGE = sub === "link" ? 'card link <plan>/<key> <id|Kaiten link> [--move] --why "…"' : 'card unlink <plan>/<key> --why "…"';
        const addr = pos[1];
        if (!addr || !addr.includes("/")) die(USAGE);
        if (sub === "link" && !pos[2]) die(USAGE);
        if (!flags.why || flags.why === true) die(`${USAGE} (no --why)`);
        if (sub === "link" && flags.move !== undefined && flags.move !== true) die("card link --move: a flag without a value");
        const [pl0, key0] = addr.split("/");
        const { name, place } = await locate(pl0, sub === "link" ? "card-link" : "card-unlink", { key: key0 });
        const why = String(flags.why);
        // the snapshot is read before the write in both places (a Kaiten refusal or no key leaves the stage untouched)
        const b = sub === "link" ? { snap: await kaiten.fetchCard(pos[2]), why, ...(flags.move === true ? { move: true } : {}) } : { why };
        const r = await exec(place)[sub === "link" ? "cardLink" : "cardUnlink"](name, key0, b);
        // the backlink in Kaiten: the actor is whoever recorded the link, with their key; locally it is set here, on the server
        // the same action comes from the answer (backlink/backlinkFrom) with a report of the outcome
        if (place === "local") await kaiten.linkBacklinks(s, r); else await sendBacklinks(r);
        (sub === "link" ? sayCard : sayUnlink)(place, r);
        process.exit(0);
    }
    // rereading linked cards and retrying failed backlinks (the service has no timer: an agent does it with its own
    // key; for server plans REST gives the candidates and the actions, in the local base the same core functions run directly)
    if (cmd === "cards" && ref === "refresh") {
        const limit = flags.limit === undefined ? 50 : Number(flags.limit);
        if (!Number.isSafeInteger(limit) || limit < 1) die("cards refresh --limit: a positive integer");
        if (!process.env.PLAN_KAITEN_TOKEN && !process.env.KAITEN_TOKEN) die(`cards refresh: ${kaiten.NO_KEY} (env)`);
        const acc = { candidates: 0, checked: 0, changed: 0, errors: [], retried: 0, set: 0, removed: 0, retryErrors: [] };
        if (URL_) {
            try { await refreshRemote(limit, acc); }
            catch (e) { if (offline(e)) console.error(`aiplan: ⚠️ ${e.message} — rereading only the local base`); else throw e; }
        }
        // the local half only with a local base (without one, only the server half)
        if (LOCAL) {
            const r = await kaiten.cardsRefresh(s, { limit });
            acc.candidates += r.candidates; acc.checked += r.checked; acc.changed += r.changed; acc.errors.push(...r.errors);
            const q = await kaiten.cardLinksRetry(s);
            acc.retried += q.retried; acc.set += q.set; acc.removed += q.removed; acc.retryErrors.push(...q.errors.map((x) => ({ error: x.error })));
        }
        console.log(`reread ${acc.checked} cards (candidates ${acc.candidates}), snapshots written ${acc.changed}`);
        for (const e of acc.errors) console.error(`aiplan: ⚠️ ${e.id} (Kaiten ${e.ext_id}): ${e.error}`);
        if (acc.retried) console.log(`backlinks: retried ${acc.retried}, set ${acc.set}, removed ${acc.removed}${acc.retryErrors.length ? `, errors ${acc.retryErrors.length}` : ""}`);
        for (const e of acc.retryErrors) console.error(`aiplan: ⚠️ ${e.remove ? "backlink in Kaiten not removed" : "backlink not set"}: ${e.error}`);
        process.exit(0);
    }
    const jsonOut = (out) => { console.log(JSON.stringify(out.length === 1 ? out[0].v : out.map((x) => ({ place: x.tag, ...x.v })), null, 2)); process.exit(0); };
    function printCard(x, tag) {
        const sn = x.snap;
        console.log(`${x.id}${sn?.title ? ` «${sn.title}»` : ""} · Kaiten ${x.ext_id}${sn?.board ? ` · ${sn.board}` : ""}${sn?.column ? `/${sn.column}` : ""}${sn?.due ? ` · due ${qDm(sn.due)}` : ""} [${tag}]`);
        if (x.url) console.log(`link: ${x.url}`);
        if (sn) console.log(`snapshot ${atTz(sn.at)} (${sn.via})${sn.state ? ` · Kaiten: ${sn.state}` : ""}${sn.members?.length ? ` · assignees: ${sn.members.map((m) => m.name ?? m.id).join(", ")}` : ""}`);
        console.log(`stages (${x.stages.length}):`);
        for (const st of x.stages) console.log(`  ${st.id}${st.title ? ` — ${st.title}` : ""}${st.dropped ? " · dropped" : st.statusLabel ? ` · ${st.statusLabel}` : ""} · linked ${atTz(st.at)} (${qWho(st.by)})`);
        console.log(`rollup: ${ROLL[x.roll] ?? x.roll ?? "—"}`);
        if (x.ext_link?.state === "failed") console.log(`link in Kaiten not set: ${x.ext_link.error ?? "?"} (${atTz(x.ext_link.at)}; to retry: aiplan cards refresh)`);
        else if (x.ext_link) console.log(`backlink: ${x.ext_link.state} (${atTz(x.ext_link.at)})`);
    }
    const USAGE = 'card link <plan>/<key> <id|Kaiten link> [--move] --why "…" · card unlink <plan>/<key> --why "…" · card <C-n|id|Kaiten link> [--json] · cards refresh [--limit N]';
    if (cmd === "card" && !ref) die(USAGE);
    // cards --plan: one plan is one place (locate finds where it lives); without --plan both places, like "Hanging"
    const out = [];
    if (cmd === "cards" && flags.plan != null) {
        if (flags.plan === true) die("cards --plan <name>");
        const { name, place } = await locate(String(flags.plan), "ls");
        out.push({ tag: PLACE[place].tag, v: await executor(place).cardsView({ open: !!flags.open, plan: name }) });
    } else {
        const read = (p) => cmd === "card" ? executor(p).cardView(ref) : executor(p).cardsView({ open: !!flags.open });
        const miss = (e) => e instanceof PlanError && e.code === "not_found";
        if (URL_) {
            try { out.push({ tag: PLACE.remote.tag, v: await read("remote") }); }
            catch (e) {
                if (miss(e)) { if (cmd === "cards") throw e; } // an empty cards is not "no such card": read locally
                else if (offline(e)) console.error(`aiplan: ⚠️ ${e.message} — showing the local base`);
                else throw e;
            }
        }
        if (LOCAL) try { out.push({ tag: PLACE.local.tag, v: await read("local") }); } catch (e) { if (miss(e) && (out.length || cmd === "card")) { /* not in the local base: the server one is shown; for card with nothing anywhere: the common message below */ } else throw e; }
        if (!out.length) die(cmd === "card" ? `card ${ref} is neither on the server nor local; it appears when a stage is linked to it (aiplan card link …)` : "no linked cards");
    }
    if (flags.json) jsonOut(out);
    if (cmd === "card") for (const { tag, v } of out) printCard(v, tag);
    else {
        const rows = out.flatMap((x) => x.v.rows.map((r) => ({ ...r, tag: x.tag })));
        if (!rows.length) console.log("no linked cards");
        for (const r of rows) console.log(`${r.id}${r.title ? ` «${r.title}»` : ""} · Kaiten ${r.ext_id} · ${ROLL[r.roll] ?? r.roll} · stages ${r.items}${r.stages.length ? `: ${r.stages.join(", ")}` : ""}${r.column ? ` · ${r.column}` : ""}${r.due ? ` · due ${qDm(r.due)}` : ""} [${r.tag}]`);
    }
    process.exit(0);
}
if (cmd === "feed") {
    // feed, compact: "dd.mm hh:mm  author · via  plan/stage  event  text"; time in the plan time zone
    const EVN = { start: "started", review: "question", wait: "waits", mr: "MR", deployed: "deployed", done: "done", shift: "shift", drop: "dropped", hitch: "hitch", log: "log",
        ask: "question", answer: "answer", reanswer: "reanswer", unask: "unasked", reopen: "reopened", redirect: "redirect", now: "remaining",
        pilot: "pilot", check: "check", accept: "accepted", reject: "rejected", rollback: "rolled back", extend: "extended" };
    const when = (t) => { const m = tzMinute(t); return `${m.slice(8, 10)}.${m.slice(5, 7)} ${m.slice(11, 16)}`; };
    const author = (r, ppl) => {
        if (r.via === "legacy") return "before the move";
        const a = r.actor, o = a?.owner_key && ppl.find((p) => p.key === a.owner_key);
        // a bot is shown with its lead (bot_leads), as of the entry's time: "pm-bot, lead sam"
        const lead = a?.lead ? `, lead ${a.lead.name}` : "";
        const t = a?.kind === "agent" ? `agent ${a.name}${o ? ` · for ${o.name}` : ""}` : r.via === "agent" ? `agent · ${a?.name ?? "base owner"}${lead}` : `${a?.name ?? "base owner"}${lead}`;
        return r.via === "agent" ? t : `${t} · ${r.via}`;
    };
    const limit = flags.limit != null ? Number(flags.limit) : flags.since ? core.FEED_MAX : 50;
    const o = { plan: flags.plan, actor: flags.who ? String(flags.who) : undefined, via: flags.via ? String(flags.via) : undefined, ev: flags.ev ? String(flags.ev) : undefined,
        kind: flags.kind ? String(flags.kind) : undefined, since: flags.since ? String(flags.since) : undefined, before: flags.before ? String(flags.before) : undefined, limit };
    // hide: mirrors of the server that answered; their writes are in the server part (bothPlaces)
    const print = async (X, place, hide) => {
        const v = await X.feedView({ ...o, logSuffix: PLACE[place].suffix });
        // the people directory is apart from the view now (GET /api/people): the author lines name agents' owners and bots' leads
        const ppl = await X.people();
        if (place === "remote") observe(v.rows.flatMap((r) => [seenPlan(r.plan, r.planUid), ...(r.key && r.itemUid ? [seenItem(r.planUid, r.key, r.itemUid)] : [])]));
        if (hide?.size) v.rows = v.rows.filter((r) => !hide.has(r.plan));
        // parked: "⏸ parked plan X / stage X/k — «why»", "▶ unparked …"; an implicit return is a mark on the event line
        const what = (r) => (r.key ? `stage ${r.plan}/${r.key}` : `plan ${r.plan}`);
        for (const r of v.rows) console.log(r.src === "park" ? `${when(r.t)}  ${author(r, ppl).padEnd(24)} ${r.ev === "park" ? "⏸ parked" : "▶ unparked"} ${what(r)}${r.text ? ` — «${r.text}»` : ""}`
            : `${when(r.t)}  ${author(r, ppl).padEnd(24)} ${(r.key ? `${r.plan}/${r.key}` : r.plan).padEnd(18)} ${(EVN[r.ev] ?? r.ev).padEnd(8)} ${[r.id, r.mr.join(", "), r.days ? `${r.days > 0 ? "+" : ""}${r.days} work d` : null, r.cost != null ? `cost ${fmtCost(r.cost)}` : null, r.ev === "redirect" ? `→ ${r.to ?? "plan owner"}` : null, r.unplanned ? `⚡ unplanned: ${r.unplanned.why}` : null, r.src === "now" ? nowLine(r.now) : r.text, r.pilot?.where ? `where: ${r.pilot.where}` : null,
                r.src === "pilot" && (r.ev === "pilot" || r.ev === "check") ? `check ${pNext(r.pilot?.next)}` : null, r.pilot?.to ? `→ ${r.pilot.to}` : null, r.effect && `effect: ${r.effect}`, r.back && `back in dates${r.back.includes("plan") ? r.back.includes("item") ? " (stage and plan)" : " (plan)" : ""}`].filter(Boolean).join(" · ")}`);
        if (!v.rows.length) console.log("no writes");
        // further pages: the same filters (except --before); --limit only when given explicitly
        const keep = ["plan", "who", "via", "ev", "kind", "since", "limit"].filter((f) => flags[f] != null && flags[f] !== true).map((f) => ` --${f} ${/^[\w.~:/!@+-]+$/.test(String(flags[f])) ? flags[f] : `'${String(flags[f]).replaceAll("'", "'\\''")}'`}`).join("");
        if (v.next) console.log(`… more: aiplan feed${keep} --before ${v.next}`);
    };
    if (flags.plan) { const { name, place } = await locate(flags.plan, "export"); flags.plan = name; await print(executor(place), place); } else await bothPlaces(print);
    process.exit(0);
}
// stage search: the line "plan/key · status · dates · title" (show prints the same one when there are several candidates)
const findLine = (r) => `${r.plan}/${r.key} · ${r.status === "dropped" ? "dropped" : r.waitingOwner ? "waits for a decision" : r.waitingExternal ? "waits for something external" : core.LABEL[r.status] ?? r.status} · ${
    r.dropped ? `dropped ${r.dropped}` : r.parked ? `parked${r.parked === "chain" ? " (chain)" : ""}` : r.status === "done" ? `${r.start ?? "—"} → ${r.done}` : r.start ? `${r.start} → ${r.end}` : "—"} · ${r.title}`;
if (cmd === "find") {
    const text = pos.join(" ").trim();
    if (!text) die('find "<text>" [--plan P] [--all]');
    let n = 0;
    const print = async (X, place, hide) => {
        const v = await X.findView({ q: text, plan: flags.plan, all: !!flags.all });
        if (place === "remote") observe(v.rows.flatMap((r) => [seenPlan(r.plan, r.planUid), seenItem(r.planUid, r.key, r.uid)]));
        for (const r of v.rows.filter((x) => !hide?.has(x.plan))) { n++; console.log(findLine(r)); if (r.snippet) console.log(`    ${r.snippet}`); }
    };
    if (flags.plan) { const { name, place } = await locate(String(flags.plan), "export"); flags.plan = name; await print(executor(place), place); } else await bothPlaces(print);
    if (!n) { console.error(`aiplan: not found: ${text}${flags.all ? "" : " (among open plans; closed ones too: --all)"}`); process.exit(1); }
    process.exit(0);
}
if (cmd === "report" && (flags.day || flags.week)) {
    // day / week report: the same data in both places (reportView); printed as markdown sections
    if (flags.day && flags.week) die("report: --day or --week, not both");
    if (flags.since) die("report: --since is the milestone and log entry report; it does not combine with --day / --week");
    const kind = flags.day ? "day" : "week", D = flags[kind] === true ? undefined : String(flags[kind]);
    const { from, to } = core.reportRange(kind, D);
    const dm = (x) => `${x.slice(8, 10)}.${x.slice(5, 7)}`;
    const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], wd = (x) => WD[new Date(`${x}T00:00:00Z`).getUTCDay()];
    const STATUS = { ...core.LABEL, drop: "dropped" };
    const EVL = { start: "started", review: "waits for a decision", wait: "waits for something external", mr: "MR", deployed: "deployed", done: "closed", shift: "shift", drop: "dropped", park: "parked", unpark: "back in work" };
    const cut = (x, n = 140) => (x.length > n ? `${x.slice(0, n - 1)}…` : x);
    const one = (x) => String(x ?? "").replace(/\s*\n+\s*/g, " ").trim();
    const un = (r) => (r.unplanned ? " ⚡ unplanned" : "");
    // the source of an unplanned stage as a link: MR repo!N, Kaiten, URL; a stage plan/key as code; otherwise as text
    const src = (x) => (!x ? "" : /^[\w-]+![0-9]+$/.test(x) ? mdMr(x) : KAITEN.test(x) ? mdKaiten(x) : /^https?:\/\/\S+$/.test(x) ? `<${x}>` : /^[\w.~-]+\/[\w.~-]+$/.test(x) ? `\`${x}\`` : one(x));
    const mrs = (xs) => (xs?.length ? xs.map(mdMr).join(", ") : "—");
    // a folded line: the first entries and "… N more"; all of them: aiplan log --since
    const LOG_SHOW = 6, LOOSE_SHOW = 12;
    const more = (xs, n) => (xs.length > n ? ` · … ${xs.length - n} more (aiplan log --since ${from})` : "");
    const logLine = (lg, pre = "  - log entries") => `${pre} ${lg.length}: ${lg.slice(0, LOG_SHOW).map((l) => `${l.id} ${cut(one(l.text), 90)}${l.mr.length ? ` (${l.mr.join(", ")})` : ""}`).join(" · ")}${more(lg, LOG_SHOW)}`;
    const evLine = (es) => es.map((e) => `${EVL[e.ev] ?? e.ev}${e.mr ? ` ${e.mr}` : ""}${e.days ? ` ${e.days > 0 ? "+" : ""}${e.days} work d` : ""} ${dm(e.at)}`).join(", ");
    const print = async (X, place, hide) => {
        const v = await X.reportView({ from, to, plan: flags.plan, logSuffix: PLACE[place].suffix });
        // mirrors of the server that answered belong to its part: their rows and writes by day are not counted here
        if (hide?.size) {
            for (const k of ["done", "progress", "planParks", "unplanned", "unplannedLogs", "unmarked", "hitches", "time", "owner", "inboxLogs", "loose", "closedLogs"]) v[k] = v[k].filter((r) => !hide.has(r.plan ?? r.id.split("/")[0]));
            if (v.questions) for (const k of Object.keys(v.questions)) v.questions[k] = v.questions[k].filter((r) => !hide.has(r.plan));
            v.days = v.days.map((x) => ({ ...x, n: Object.entries(x.by).filter(([pl]) => !hide.has(pl)).reduce((n, [, c]) => n + c, 0) }));
            v.plans = v.plans.filter((pl) => !hide.has(pl));
        }
        // --json: the same data machine-readable (for an agent that writes a meaningful report): one object per storage place
        if (flags.json) { JSON_OUT.push({ ...v, place, period: kind }); return; }
        const cost = v.hitches.reduce((n, h) => n + (h.cost ?? 0), 0);
        const head = kind === "day" ? `${wd(from)} ${dm(from)}.${from.slice(0, 4)}` : `week ${wd(from)} ${dm(from)} – ${wd(to)} ${dm(to)}.${to.slice(0, 4)}`;
        console.log(`## Report: ${head}${flags.plan ? ` · ${flags.plan}` : ""}\n`);
        const logsN = [...v.done, ...v.progress, ...v.closedLogs].reduce((n, r) => n + r.logs.length, 0) + v.loose.length + v.unplannedLogs.length + v.inboxLogs.length;
        console.log(`closed ${v.done.length} · moved ${v.progress.length + v.planParks.length} · unplanned ${v.unplanned.length + v.unplannedLogs.length} · hitches ${v.hitches.length}${cost ? ` (≈ ${fmtCost(cost)})` : ""} · log entries ${logsN}`);
        if (kind === "week") console.log(`by day (writes): ${v.days.map((x) => `${wd(x.at)} ${x.n}`).join(" · ")}`);
        if (v.asOf < v.to) console.log(`state as of ${dm(v.asOf)} (the period is still running)`);
        console.log("\n### Done\n");
        for (const r of v.done) {
            console.log(`- \`${r.id}\` ${r.title}${un(r)} — **effect:** ${one(r.effect)} · MR ${mrs(r.mr)} · Kaiten ${mdKaiten(r.note, r.effect)}`);
            if (r.logs.length) console.log(logLine(r.logs));
        }
        if (!v.done.length) console.log("- no closed stages");
        console.log("\n### In progress\n");
        for (const r of v.planParks) console.log(`- plan \`${r.plan}\` — ${r.ev === "park" ? "⏸ parked" : "▶ back in work"} ${dm(r.at)}${r.why ? ` — ${one(r.why)}` : ""}`);
        for (const r of v.progress) {
            const now = r.waitingOwner ? "waits for a decision" : r.waitingExternal ? "waits for something external" : r.parked ? "parked" : STATUS[r.status] ?? r.status;
            const ev = r.events.length ? ` · in the period: ${evLine(r.events)}` : "";
            console.log(`- \`${r.id}\` ${r.title}${un(r)} — ${now}${r.end ? `, forecast until ${dm(r.end)}` : ""}${ev}${r.hitches ? ` · hitches ${r.hitches}` : ""}${r.mr.length ? ` · MR ${mrs(r.mr)}` : ""}${r.status === "drop" && r.why ? ` — ${one(r.why)}` : ""}`);
            if (r.logs.length) console.log(logLine(r.logs));
        }
        if (!v.progress.length && !v.planParks.length) console.log("- nothing moved");
        console.log("\n### Unplanned\n");
        for (const r of v.unplanned) console.log(`- \`${r.id}\` ${r.title} — origin: ${one(r.why)}${r.from ? ` · source: ${src(r.from)}` : ""} · appeared ${dm(r.appeared)}${r.appearedApprox ? " (first write)" : ""} · ${STATUS[r.status] ?? r.status}`);
        for (const l of v.unplannedLogs) console.log(`- log entry ${l.id} ${dm(l.at)} ${cut(one(l.text), 120)} — origin: ${one(l.why)}${l.from ? ` · source: ${src(l.from)}` : ""}`);
        if (!v.unplanned.length && !v.unplannedLogs.length) console.log("- no unplanned work");
        // created after the baseline and not marked: a hint, not a conclusion
        if (v.unmarked.length) {
            console.log("\n### Unmarked\n");
            for (const r of v.unmarked) console.log(`- \`${r.id}\` ${r.title} — created ${dm(r.created)} after the baseline — planned? (\`aiplan set ${r.id} --planned\` or \`--unplanned --why …\`)`);
        }
        console.log(`\n### Hitches${v.hitches.length ? ` — ≈ ${fmtCost(cost)}${v.hitchUnpriced ? ` (unpriced: ${v.hitches.filter((h) => h.cost == null).length})` : ""}` : ""}\n`);
        for (const h of v.hitches) console.log(`- ${dm(h.at)} \`${h.id}\` ${one(h.why)} — ${h.cost != null ? fmtCost(h.cost) : "cost not estimated"}`);
        if (!v.hitches.length) console.log("- no hitches");
        console.log("\n### Time\n");
        const tm = [...v.time].sort((a, b) => (b.over ? 1 : 0) - (a.over ? 1 : 0));
        if (tm.length) {
            if (tm.some((r) => r.baseBy === "date")) console.log("baseline «by date»: the structure is counted from the plan's baseline date, there is no snapshot (aiplan rebaseline)\n");
            console.log("| stage | estimate | actual | baseline → end | slipped |\n| --- | --- | --- | --- | --- |");
            for (const r of tm) {
                const baseCol = r.unplanned ? "none (unplanned)" : r.baseEnd ? `${dm(r.baseEnd)}${r.baseBy === "date" ? " (by date)" : ""}` : "—";
                const endCol = r.end ? dm(r.end) : r.forecast ? `forecast ${dm(r.forecast)}` : "running";
                const late = [r.est !== null && r.fact > r.est ? `+${r.fact - r.est} over estimate` : null, r.slip > 0 ? `+${r.slip} over baseline${r.end ? "" : " (already)"}` : null].filter(Boolean).join(", ");
                console.log(`| \`${r.id}\` ${cut(r.title, 60)}${un(r)} | ${r.est === null ? "none (by actual)" : r.est}${r.shift ? ` (${r.shift > 0 ? "+" : ""}${r.shift})` : ""} | ${r.fact}${r.end ? "" : " (running)"} | ${baseCol} → ${endCol} | ${r.over ? `⚠️ ${late}` : r.est === null ? "—" : "on time"} |`);
            }
        } else console.log("- no stages started in the period");
        console.log("\n### Waits for a decision\n");
        // questions open at the end of the period: question id, stages, addressee (a server from before questions: stage id, no addressee)
        const stg = (r) => (r.stages?.length ? ` (${r.stages.map((x) => `\`${x}\``).join(", ")})` : "");
        for (const r of v.owner) console.log(`- \`${r.id}\`${stg(r)}${r.title ? ` ${r.title}` : ""}${r.since ? ` (since ${dm(r.since)})` : ""}${r.to ? ` · waits for ${qTo(r.to, { gen: true })}` : ""} — ${cut(one(r.why), 300)}${r.rec ? ` · recommendation: ${cut(one(r.rec), 140)}` : ""}${r.cost ? ` · cost of waiting: ${cut(one(r.cost), 140)}` : ""}`);
        if (!v.owner.length) console.log("- no open questions");
        const qq = v.questions;
        if (qq && (qq.asked.length || qq.resolved.length || qq.redirected.length || qq.changed?.length || qq.reopened?.length)) {
            console.log("\n### Questions in the period\n");
            for (const r of qq.asked) console.log(`- asked ${dm(r.since)} \`${r.id}\`${stg(r)} → ${qTo(r.to)}${r.asker ? ` (asked by ${r.asker})` : ""} — ${cut(one(r.why), 200)}${r.state !== "open" ? ` · ${r.state === "answered" ? "answered" : "dropped"}` : ""}`);
            for (const r of qq.redirected) console.log(`- redirected ${dm(r.at)} \`${r.id}\` → ${qTo(r.to)}${r.why ? ` — ${cut(one(r.why), 140)}` : ""}`);
            for (const r of qq.resolved) console.log(`- ${r.state === "answered" ? "answered" : "dropped"} ${dm(r.at)} \`${r.id}\`${stg(r)}${r.by ? ` (${r.by})` : ""} — ${r.state === "answered" ? `${r.option ? `[option ${r.option}] ` : ""}${cut(one(r.answer), 300)}` : cut(one(r.dropWhy), 200)}`);
            for (const r of qq.changed ?? []) console.log(`- answer changed ${dm(r.at)} \`${r.id}\`${stg(r)}${r.by ? ` (${r.by})` : ""} — ${r.option ? `[option ${r.option}] ` : ""}${cut(one(r.answer), 300)} · previous (${dm(r.wasAt)}): ${r.wasOption ? `[option ${r.wasOption}] ` : ""}${cut(one(r.was), 160)}`);
            for (const r of qq.reopened ?? []) console.log(`- reopened ${dm(r.at)} \`${r.id}\`${r.by ? ` (${r.by})` : ""} — was ${r.was === "answered" ? "answered" : "dropped"}${r.why ? `: ${cut(one(r.why), 200)}` : ""}`);
        }
        if (v.closedLogs.length) { console.log("\n### Log entries on stages closed earlier\n"); for (const r of v.closedLogs) console.log(logLine(r.logs, `- \`${r.id}\` (closed ${dm(r.done)}) — log entries`)); }
        if (v.inboxLogs.length) console.log(`\n### Log entries outside programs\n\n- ${v.inboxLogs.length}: ${v.inboxLogs.slice(0, LOOSE_SHOW).map((l) => `${l.id} ${cut(one(l.text), 70)}`).join(" · ")}${more(v.inboxLogs, LOOSE_SHOW)}`);
        if (v.loose.length) console.log(`\n### Log entries without a stage (before the rule)\n\n- ${v.loose.length}: ${v.loose.slice(0, LOOSE_SHOW).map((l) => `${l.id} ${cut(one(l.text), 70)}${l.item ? ` (${l.item}, stage removed)` : ""}`).join(" · ")}${more(v.loose, LOOSE_SHOW)}`);
    };
    const JSON_OUT = [];
    const run = async () => { if (flags.plan) { const { name, place } = await locate(flags.plan, "export"); flags.plan = name; await print(executor(place), place); } else await bothPlaces(print); };
    if (!flags.json) await run();
    else {
        // bothPlaces prints the headers "── local ──" / "── server ──"; in JSON mode stdout carries only JSON
        const orig = console.log; console.log = () => {};
        try { await run(); } finally { console.log = orig; }
        // a large JSON into a pipe: process.exit before stdout drains would cut the output, so exit after the write
        await new Promise((ok) => process.stdout.write(`${JSON.stringify(flags.plan || JSON_OUT.length === 1 ? JSON_OUT[0] : JSON_OUT, null, 1)}\n`, ok));
    }
    process.exit(0);
}
if (cmd === "task-report") {
    // task report: per plan over a period (from…to, area optional), the same core view for the page and for a session
    const TR_FLAGS = new Set(["from", "to", "area", "json", "db", "help", "h"]);
    for (const k of Object.entries(flags)) if (!TR_FLAGS.has(k[0])) die(`task-report: unknown flag --${k[0]}`);
    const val = (k) => (flags[k] === true ? die(`task-report --${k} <value>`) : flags[k] == null ? undefined : String(flags[k]));
    if ((flags.from == null) !== (flags.to == null)) die("task-report: --from and --to together");
    const o = { from: val("from"), to: val("to"), area: val("area") };
    const fmtD = (x, year) => (!x ? "—" : (+x.slice(0, 4) === +year ? `${x.slice(8, 10)}.${x.slice(5, 7)}` : `${x.slice(8, 10)}.${x.slice(5, 7)}.${x.slice(0, 4)}`));
    const readyT = (r) => `${r.percent} % (${r.done}/${r.total} stages) · ${r.byDur ? `${r.byDur.percent} % (${r.byDur.done}/${r.byDur.total} d${r.byDur.missing ? `, unestimated: ${r.byDur.missing}` : ""})` : "no effort data"}`;
    const stageWord = (n) => `${n} stage${n === 1 ? "" : "s"}`;
    const reasonT = (x) => (x.code === "late" ? `late by ${x.lag} d` : x.code === "forecast-lag" ? `forecast +${x.lag} d` : "blocker");
    const TR_IND = { red: "🔴", yellow: "🟡", green: "🟢", grey: "⚪" };
    const statusT = (r) => (r.status ? TR_IND[r.status] : "");
    const fcIndT = (r) => (r.forecastIndicator ? TR_IND[r.forecastIndicator] : "");
    const linkBase = (remote.publicBase() || core.PLAN_APP || "").replace(/\/+$/, "");
    const planLink = (r) => `[${r.title} (${r.plan})](${linkBase}/p/${encodeURIComponent(r.plan)})`;
    const summaryT = (s) => {
        const d = s.done ?? { total: 0, onTime: 0, plus1: 0, later: 0 }, o = s.open ?? { total: 0, toPlan: 0, upTo1: 0, over1: 0 };
        return `Done: ${d.total} (on time ${d.onTime} · +1 d ${d.plus1} · later ${d.later}) · In progress: ${o.total} (to plan ${o.toPlan} · ≤1 d ${o.upTo1} · >1 d ${o.over1}) · no forecast ${s.noForecast ?? 0}`;
    };
    const dynT = (d, year) => {
        if (!d.changed) return "no changes";
        const parts = [];
        if (d.readyChanged) { let s = `${d.wasPercent} % → ${d.nowPercent} %`; if (d.wasDurPercent !== d.nowDurPercent) s += ` (by days ${d.wasDurPercent ?? "—"} % → ${d.nowDurPercent ?? "—"} %)`; parts.push(s); }
        if (d.closedKeys.length) parts.push(`closed ${stageWord(d.closedKeys.length)}: ${(d.closedKeys.length > 5 ? d.closedKeys.slice(0, 3) : d.closedKeys).join(", ")}${d.closedKeys.length > 5 ? "…" : ""}`);
        if (d.droppedKeys.length) parts.push(`dropped ${d.droppedKeys.length}: ${d.droppedKeys.join(", ")}`);
        if (d.forecastChanged) parts.push(`forecast: ${d.forecastWas ? fmtD(d.forecastWas, year) : "no data"} → ${d.forecastNow ? fmtD(d.forecastNow, year) : "no data"}`);
        parts.push(d.blockers.arose.length || d.blockers.lifted.length ? `blockers: arose ${d.blockers.arose.join(", ") || "—"}; lifted ${d.blockers.lifted.join(", ") || "—"}` : "no blockers");
        return parts.join("; ");
    };
    const JSON_OUT = [];
    const print = async (X, place, hide) => {
        const v = await X.taskReportView(o);
        if (flags.json) { JSON_OUT.push(place ? { ...v, place } : v); return; }
        const year = (v.asOf ?? v.today).slice(0, 4);
        const fullD = (x) => `${x.slice(8, 10)}.${x.slice(5, 7)}.${x.slice(0, 4)}`;
        const per = v.from.slice(0, 4) === v.to.slice(0, 4) ? `${v.from.slice(8, 10)}.${v.from.slice(5, 7)}–${fullD(v.to)}` : `${fullD(v.from)}–${fullD(v.to)}`;
        console.log(`Task report · ${v.area ?? "all areas"} · period ${per} · snapshot as of ${v.asOf === v.today ? "today" : fullD(v.asOf)}\n`);
        const s = v.summary;
        console.log(summaryT(s));
        if (!s.attention.length && !s.nearest.length) console.log("No risks");
        else {
            const att = s.attention.map((a) => `${a.title} (${a.plan}) — ${a.reasons.map(reasonT).join(", ")}`);
            console.log(`Attention: ${att.join("; ") || "—"}${s.nearest.length ? `; nearest deadlines (≤ 7 working days): ${s.nearest.map((n) => `${n.title} (${n.plan}) — ${fmtD(n.planDate, year)} (${n.days} working days)`).join("; ")}` : ""}`);
        }
        console.log("\n| Status | Forecast | Task | Readiness | Plan | Forecast date | Assignee | Stages | Dynamics |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
        for (const r of v.rows) {
            const fc = r.forecastKind === "none" ? "Not enough data to forecast" : fmtD(r.forecast, year);
            const st0 = r.empty ? "no stages" : `${r.stages.done} done · ${r.stages.active} in progress · ${r.stages.waiting} waiting`;
            const st = r.blocker ? `⛔ ${st0}` : st0;
            const who = (r.assigneeNames ?? r.assignees).join(", ") || "—";
            console.log(`| ${statusT(r)} | ${fcIndT(r)} | ${planLink(r)} | ${readyT(r.readiness)} | ${fmtD(r.planDate, year)} | ${fc} | ${who} | ${st} | ${dynT(r.dynamics, year)} |`);
        }
        if (!v.rows.length) console.log("| no tasks for the period | | | | | | | | |");
    };
    const run = async () => bothPlaces(print);
    if (!flags.json) await run();
    else {
        const orig = console.log; console.log = () => {};
        try { await run(); } finally { console.log = orig; }
        await new Promise((ok) => process.stdout.write(`${JSON.stringify(JSON_OUT.length === 1 ? JSON_OUT[0] : JSON_OUT, null, 1)}\n`, ok));
    }
    process.exit(0);
}
if (cmd === "report") {
    if (flags.json) die("report: --json is only for the day / week report (--day / --week)");
    const dm = (x) => `${x.slice(8, 10)}.${x.slice(5, 7)}`;
    const print = async (X, place, hide) => {
        const rows = (await X.doneView({ since: flags.since ?? SINCE0, plan: flags.plan, logSuffix: PLACE[place].suffix })).rows.filter((x) => !hide?.has(x.plan));
        const ms = rows.filter((r) => r.kind === "milestone"), lg = rows.filter((r) => r.kind === "log");
        console.log(`### Milestones\n\n| date | id | milestone | effect | MR | Kaiten |\n| --- | --- | --- | --- | --- | --- |`);
        for (const r of ms) console.log(`| ${dm(r.at)} | ${r.id} | ${r.title} | ${r.effect} | ${r.mr.map(mdMr).join(", ") || "—"} | ${mdKaiten(r.note, r.effect)} |`);
        if (!ms.length) console.log("| — | | no closed stages | | | |");
        console.log(`\n### Log entries\n\n| date | id | what | for | MR | Kaiten |\n| --- | --- | --- | --- | --- | --- |`);
        for (const r of lg) console.log(`| ${dm(r.at)} | ${r.id} | ${r.title} | ${r.item ?? r.plan} | ${r.mr.map(mdMr).join(", ") || "—"} | ${mdKaiten(r.title)} |`);
        if (!lg.length) console.log("| — | | no writes | | | |");
    };
    if (flags.plan) { const { name, place } = await locate(flags.plan, "export"); flags.plan = name; await print(executor(place), place); } else await bothPlaces(print);
    process.exit(0);
}
if (cmd === "hanging") {
    const HANGING_MS = 3000;
    const KIND = { owner: "waits for a decision", pilot: "pilots", goal: "goals", card: "mismatch with Kaiten", external: "waits for something external", observe: "observation", check: "waits for a check", stale: "stalled", late: "behind" };
    // Filtering and machine-readable output are for hooks and alarms: a script must be able to read "deployed but not closed", not only a person. Parsing
    // the boxed table in a hook is a program reading human text, so it breaks on the first change of the format.
    // --plain is the contract of the plan-accounting-guard hook: "plan/key<TAB>kind<TAB>date<TAB>title" across both places, no headers;
    // a pilot: "plan/P-n<TAB>pilot<TAB>next check<TAB>title · plan/stage"
    // an unknown flag is a refusal, not a silent "everything": otherwise a hook with a flag this plan does not know would block on every line like
    // 🔴 contract of the plan-accounting-guard hook: it trusts pilot lines only if `hanging --plan-accounting-guard-probe` gives rc≠0;
    // removing the strict parsing or adding that flag to the list = the hook silently goes quiet on pilots (regression in plan.test.sh)
    const HANGING_FLAGS = new Set(["kind", "older-than", "overdue", "plain", "mine", "own", "all-agents", "agent", "db", "help", "h"]);
    for (const k of Object.keys(flags)) if (!HANGING_FLAGS.has(k)) die(`hanging: unknown flag --${k}`);
    if (flags.kind != null && !(String(flags.kind) in KIND)) die(`hanging --kind ${Object.keys(KIND).join("|")}`);
    let days = null;
    if (flags["older-than"] != null) { days = Number(flags["older-than"]); if (!Number.isFinite(days)) die("--older-than <days>"); }
    const cutoff = days == null ? null : tzDay(Date.now() - days * 86400000);
    // --overdue: only pilots whose check is past (not paused): the contract of the plan-accounting-guard hook
    const pick = (rows) => rows.filter((r) => (!flags.kind || r.kind === String(flags.kind)) && (cutoff == null || (r.since && r.since < cutoff))
        && (!flags.overdue || !!r.pilot?.overdue));
    // --mine locally: own plans are all one's own; a mirror: the lines of the account it was set up by (server did not answer: the hook sees only its own)
    // agent: in an agent's session, its stages and nobody's; other agents' stages as one line per agent; --all-agents shows all; --agent X only agent X's stages.
    // --plain is only the output format: the agent filter is the same, otherwise a Stop hook of one session blocks it on stages of neighbouring
    // sessions of the same account, which it has no right to close (this happened once: a session blocked on another agent's stage).
    if (flags.agent === true) die("hanging --agent <agent name or key>");
    // --own: only the stages of this session's agent (contract of the plan-accounting-guard hook: a new session for its own task sees neither
    // nobody's stages nor stages of "silent" agents; silence is counted from the journal, and a session that is open but has not written for a day
    // falls into it; this once blocked a session on another agent's stage). A session without a name sees everything, as without the flag.
    const AG = flags.agent ? { only: String(flags.agent) } : flags.own && SESSION.agent ? { only: SESSION.agent } : SESSION.agent && !flags["all-agents"] ? { agent: SESSION.agent } : {};
    // without a local base (no PLAN_DB) only the server part: Stop hooks call hanging in every session
    const parts = LOCAL ? [{ place: "local", ...((v) => ({ rows: pick(v.rows), hidden: v.hidden }))(await L.hangingView({ mine: !!flags.mine, ...AG })) }] : [];
    let lost = null;
    // the server part takes no longer than HANGING_MS including login (Stop hook); --mine: only one's own on the server (locally everything is one's own anyway)
    // a server without the agent filter (old version: the parameter is not supported): request without it, with a warning
    const remoteHanging = async (o) => { try { return await remote.request(...REST.hangingView(o), undefined, { timeout: HANGING_MS }); }
        catch (e) { if (!(e instanceof PlanError && e.code === "bad_request" && /parameter (agent|for)/.test(e.message))) throw e;
            console.error("aiplan: ⚠️ the server does not filter «Hanging» by agent (old version); showing everything"); return remote.request(...REST.hangingView({ mine: o.mine }), undefined, { timeout: HANGING_MS }); } };
    if (URL_) try { await remotePart(async () => { const v = await remoteHanging({ mine: !!flags.mine, ...AG });
        observe(v.rows.flatMap((r) => [seenPlan(r.plan, r.planUid), seenItem(r.planUid, r.key, r.uid)]));
        parts.push({ place: "remote", rows: pick(v.rows), hidden: v.hidden }); }); } catch (e) { lost = e; }
    // mirrors of the server that answered belong to its part (the hook does not see a line twice); server did not answer: mirrors are in the local part.
    // A card line (kind card) belongs to all plans of the linked stages (r.plans, cardHangRows): the local copy
    // is hidden when all those plans are mirrors (the card and its links come with the server, and the server shows it);
    // if at least one plan is local, only the local base knows the mismatch and the line stays (a card line is not judged by one r.plan:
    // the first plan may be a mirror, and a stage of one's own plan would drop out of the output)
    if (parts.length > 1) { const hide = mirrorsHere(); parts[0].rows = parts[0].rows.filter((r) => (r.plans?.length ? !r.plans.every((p) => hide.has(p)) : !hide.has(r.plan))); }
    // a question without a stage is shown in lines by its address (<plan>/Q-<n>); a goal by the goal address G-<n>
    const rid = (r) => (r.pilot ? r.pilot.id : r.goal ? r.goal.id : r.card ? r.card.id : r.key ? `${r.plan}/${r.key}` : r.question ?? r.plan);
    // a pilot in --plain: the date is the next check (empty: waits for a decision), the title is the pilot title · stage
    // a goal in --plain: "G-<n><TAB>goal<TAB>day of the last point (none: of creation)<TAB>goal title"
    if (flags.plain) for (const { rows } of parts) for (const r of rows) console.log(r.pilot ? `${rid(r)}\t${r.kind}\t${r.pilot.next ?? ""}\t${r.pilot.title} · ${r.plan}/${r.key}`
        : `${rid(r)}\t${r.kind}\t${r.since ?? ""}\t${r.title}`);
    else for (const { place, rows, hidden } of [...parts, ...(lost ? [{ place: "remote", rows: null }] : [])]) {
        if (URL_) console.log(`${place === "local" ? "" : "\n"}── ${place === "local" ? "local" : "server"} ──`);
        if (!rows) break;
        for (const k of Object.keys(KIND)) {
            const own = rows.filter((r) => r.kind === k);
            if (!own.length) continue;
            console.log(`\n${KIND[k]} (${own.length})`);
            for (const r of own) { const pst = r.pilot ? pStatus(r.pilot) : null; console.log(r.pilot ? `  ${rid(r).padEnd(14)} ${pNext(r.pilot.next).padEnd(12)}${r.pilot.paused ? ` paused: ${r.pilot.paused.why ?? ""}` : pst.k === "late" ? ` ⚠️ ${pst.label}` : ` · ${pst.label}`}  ${r.pilot.title} · ${r.plan}/${r.key}${r.pilot.where ? ` · where: ${r.pilot.where}` : ""}${r.pilot.criterion ? ` — criterion: ${r.pilot.criterion}` : ""}${r.pilot.thresholdsOk ? ` · thresholds ${r.pilot.thresholdsOk.ok} of ${r.pilot.thresholdsOk.total} ✓` : ""}` :`  ${rid(r).padEnd(14)} ${(r.since ?? "").padEnd(10)}  ${r.title}${r.parked ? " (parked)" : ""}${r.to?.length ? ` · waits for ${qWaits(r.to)}${r.key && r.questions?.length ? ` (${r.questions.join(", ")})` : ""}` : ""}${r.why && r.why !== r.title ? ` — ${r.why}` : ""}${agentTag(r.agent)}${r.now ? `\n  ${"".padEnd(14)} ${"".padEnd(10)}  remaining: ${nowLine(r.now)}` : ""}`); }
        }
        if (!rows.length) console.log("nothing is hanging");
        // other agents' stages in an agent's session: one line per agent (all: --all-agents, one: --agent <key>)
        if (hidden?.length) { console.log(`\nother agents' stages (show: --all-agents · --agent <key>)`); for (const h of hidden) console.log(`  agent ${h.key}: ${h.n}`); }
    }
    if (lost) throw lost;
    process.exit(0);
}
// backing up the base is not plan's job: the base is Postgres, the backup is pg_dump (for the service: a backup timer on the host); the old
// aiplan backup (a snapshot of the SQLite file) refuses with a hint, so a timer left over from it fails loudly instead of staying silent
if (cmd === "backup") {
    die("backup: back up the Postgres base with pg_dump, not aiplan backup");
}
if (cmd === "serve") {
    // Local page of all plans: 127.0.0.1 only; data is read from the base on every request, the page polls its own /api/…
    // --shared: the shared service behind the gateway (x-service-key, actor from x-acting-*, REST over the core); see shared.mjs
    const LOG_SUFFIX = PLACE.local.suffix;
    const port = Number(flags.port ?? 7400);
    const host = flags.host ?? "127.0.0.1";
    const { createServer } = await import("node:http");
    // the local page's views carry the names of server plans from the directory (remotePlans): "plan/key" of such a plan in a description is a link
    // (/p/<plan> of the local serve redirects to the server's page)
    const dir = (v) => { if (URL_ && v && typeof v === "object" && v.kind) { const r = core.directoryPlans(s, URL_); if (r.length) v.remotePlans = r; } return v; };
    const json = (res, v, code = 200) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(dir(v))); };
    // the page comes with a strict CSP and the nonce of this response (core.htmlResponse)
    // writes from the page (an answer to a question etc.): the process token is in the page (only its own origin can read it), and a request must carry it
    // in x-plan-write, its own Origin and this server's Host (DNS rebinding) and JSON; a form or a foreign page cannot write (writeOk)
    // Loopback only: with --host <network> any client of the network would get the page (and the token in it), so there are no page writes then
    const LOOPBACK = ["127.0.0.1", "localhost", "::1"].includes(host);
    const WRITE = LOOPBACK ? (await import("node:crypto")).randomBytes(24).toString("base64url") : null;
    // a served page also embeds the first copy of the cross-plan parts (side: the people directory, the plans list, the load across open
    // plans) — the page revalidates them apart from the view (plan-view-light)
    const html = (res, v, api) => { const r = core.htmlResponse(dir(v), { live: api, vendor: "/ui/vendor", side: core.sideView(s, ctx), ...(WRITE ? { write: WRITE } : {}) }); res.writeHead(200, { ...r.headers, "cache-control": "no-store" }); res.end(r.body); };
    // an invisible plan and a missing plan are the same for the page: null (→ 404)
    const found = (fn) => { try { return fn(); } catch (e) { if (e instanceof PlanError && e.code === "not_found") return null; throw e; } };
    if (!flags.shared) {
        const { feedParams, questionsParams, pilotsParams, taskReportParams, questionBody, kcardBody, colBody, colWrite, pageEventBody, fixEventBody, keyOk, stopOnSignal } = await import("./shared.mjs");
        // Host: only the addresses of this loopback server; a page under a foreign name (DNS rebinding) is not served and does not write
        const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
        const hostOk = (req) => !LOOPBACK || (typeof req.headers.host === "string" && hosts.has(req.headers.host));
        const writeOk = (req) => !!WRITE && typeof req.headers.host === "string" && hosts.has(req.headers.host) && req.headers.origin === `http://${req.headers.host}`
            && /^application\/json(;|$)/i.test(req.headers["content-type"] ?? "") && keyOk(req.headers["x-plan-write"], WRITE);
        const readJson = (req) => new Promise((done, fail) => { const c = []; let n = 0; req.on("data", (x) => { n += x.length; if (n > 65536) { fail(new PlanError("bad_request", "body larger than 64 KB")); req.destroy(); } else c.push(x); });
            req.on("end", () => { try { done(JSON.parse(Buffer.concat(c).toString("utf8") || "{}")); } catch { fail(new PlanError("bad_request", "body is not JSON")); } }); req.on("error", fail); });
        const CODE = { bad_request: 400, forbidden: 403, not_found: 404, conflict: 409, invalid: 422 };
        // writes from the page: questions (an answer and its change, drop, redirect, reopen), board cards (add, set, move, comment), board columns
        // (POST /api/boards/col: add, rename, move, wip, rm — colBody, and colWrite dispatches to the core like the shared route),
        // stage events of the stage panel (start, deployed, done, wait: pageEventBody) and fixes of stage events (the panel's "fix" form:
        // fixEventBody); the same routes as the shared service, bodies the same or narrower; rights and meaning are the core's
        const write = async (req, res, url) => {
            const m = url.pathname.match(/^\/api\/plans\/([^/]+)\/questions\/([^/]+)\/(answer|drop|redirect|reopen)$/);
            const km = url.pathname.match(/^\/api\/kcards(?:\/(K-\d{1,9})\/(set|move|comment))?$/i);
            const em = url.pathname.match(/^\/api\/plans\/([^/]+)\/items\/([^/]+)\/events$/);
            const fm = url.pathname.match(/^\/api\/plans\/([^/]+)\/items\/([^/]+)\/events\/([^/]+)\/fix$/);
            const cm = url.pathname === "/api/boards/col";
            if (!m && !km && !em && !fm && !cm) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("no such route"); return; }
            if (!writeOk(req)) { res.writeHead(403, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: { code: "forbidden", message: "writes only from the page of this aiplan serve" } })); return; }
            try {
                const dec = (x) => { try { return decodeURIComponent(x); } catch { throw new PlanError("bad_request", "path: broken percent-encoding"); } };
                if (km) {
                    const op = km[2] ?? "add", b = kcardBody(op, await readJson(req)), uctx = { actor: ctx.actor, via: "ui" };
                    core.reloadStore(s);
                    const r = op === "add" ? core.cardAdd(s, uctx, b.board, b) : op === "set" ? core.cardSet(s, uctx, km[1], b) : op === "move" ? core.cardMove(s, uctx, km[1], b) : core.cardComment(s, uctx, km[1], b.text);
                    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(r)); return;
                }
                if (cm) {
                    const b = colBody(await readJson(req)), uctx = { actor: ctx.actor, via: "ui" };
                    core.reloadStore(s);
                    const r = colWrite(s, uctx, b);
                    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(r)); return;
                }
                if (em) {
                    const b = pageEventBody(await readJson(req)), uctx = { actor: ctx.actor, via: "ui" };
                    core.reloadStore(s);
                    const n = dec(em[1]), r = core.addEvent(s, uctx, core.resolvePlan(s, uctx, n)?.name ?? n, dec(em[2]), b);
                    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(r)); return;
                }
                if (fm) {
                    const b = fixEventBody(await readJson(req)), uctx = { actor: ctx.actor, via: "ui" };
                    core.reloadStore(s);
                    const n = dec(fm[1]), r = core.fixEvent(s, uctx, core.resolvePlan(s, uctx, n)?.name ?? n, dec(fm[2]), dec(fm[3]), b);
                    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(r)); return;
                }
                const n = dec(m[1]), ref = dec(m[2]), uctx = { actor: ctx.actor, via: "ui" };
                const b = questionBody(m[3], await readJson(req));
                core.reloadStore(s);
                const name = core.resolvePlan(s, uctx, n)?.name ?? n;
                const r = { answer: core.answerQuestion, drop: core.dropQuestion, redirect: core.redirectQuestion, reopen: core.reopenQuestion }[m[3]](s, uctx, name, ref, b);
                res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(r));
            } catch (e) {
                if (!(e instanceof PlanError)) { console.error(`aiplan serve: ${e?.stack ?? e}`); res.writeHead(500, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: { code: "internal", message: "internal error" } })); return; }
                res.writeHead(CODE[e.code] ?? 400, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: { code: e.code, message: e.message } }));
            }
        };
        const server = createServer((req, res) => {
            // non-HTML responses (JSON, error text, redirect) get API_HEADERS; the page overrides them with its own (html → core.htmlResponse)
            for (const [k, v] of Object.entries(core.API_HEADERS)) res.setHeader(k, v);
            if (!hostOk(req)) { res.writeHead(421, { "content-type": "text/plain; charset=utf-8" }).end("foreign server name (Host)"); return; }
            try {
                const url = new URL(req.url, "http://x");
                // the page's libraries by exact name from the allow list (core.vendorAsset); the request path never reaches fs
                if (url.pathname.startsWith("/ui/vendor/")) {
                    const a = core.vendorAsset(url.pathname.slice("/ui/vendor/".length));
                    if (!a) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("no such file"); return; }
                    res.writeHead(200, a.headers); return res.end(a.body);
                }
                if (req.method === "POST") return void write(req, res, url);
                if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { "content-type": "text/plain; charset=utf-8" }).end("GET only (writes: POST of questions)"); return; }
                core.reloadStore(s);
                // permanent link /s/<uuid> (plan, stage, journal record) → 302 to the current address; missing or not visible: 404
                const sm = url.pathname.match(/^\/s\/([0-9a-fA-F-]{36})$/);
                if (sm) { const l = core.permalink(s, ctx, sm[1]); return l ? res.writeHead(302, { location: l.href }).end() : res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("no such link"); }
                const m = url.pathname.match(/^\/(api\/)?p\/([^/]+)$/);
                if (m) {
                    const n = decodeURIComponent(m[2]);
                    const v = found(() => core.planView(s, ctx, n, { logSuffix: LOG_SUFFIX }));
                    if (!v) {
                        // a server plan from the name directory: the server's page (the browser carries #key over itself)
                        const far = !m[1] && URL_ ? core.lookupName(s, n, URL_) : null;
                        if (far?.kind === "plan") { res.writeHead(302, { location: `${far.place}/ui/p/${encodeURIComponent(far.plan)}` }).end(); return; }
                        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end(`no plan ${n}`); return;
                    }
                    return m[1] ? json(res, v) : html(res, v, `/api/p/${encodeURIComponent(n)}`);
                }
                if (url.pathname === "/api/hanging") return json(res, core.hangingView(s, ctx));
                if (url.pathname === "/api/for-me") return json(res, core.meView(s, ctx));
                if (url.pathname === "/api/done" || url.pathname === "/done") {
                    const v = core.doneView(s, ctx, { since: url.searchParams.get("since") ?? undefined, logSuffix: LOG_SUFFIX });
                    return url.pathname === "/done" ? html(res, v, `/api/done?since=${v.since}`) : json(res, v);
                }
                if (url.pathname === "/api/task-report" || url.pathname === "/task-report") {
                    // the API takes the same parameters as REST (taskReportParams: unknown or bad — 400); the page keeps only well-formed ones
                    if (url.pathname === "/api/task-report") {
                        const tq = taskReportParams(url.searchParams);
                        return json(res, core.taskReportView(s, ctx, { from: tq.from, to: tq.to, area: tq.area }));
                    }
                    const tqs = taskReportQueryOf(url.searchParams), tq = new URLSearchParams(tqs);
                    const v = core.taskReportView(s, ctx, { from: tq.get("from") ?? undefined, to: tq.get("to") ?? undefined, area: tq.get("area") ?? undefined });
                    return html(res, v, `/api/task-report${tqs}`);
                }
                if (url.pathname === "/api/feed" || url.pathname === "/feed") {
                    // page: ?plan=&who=&via=&ev=&kind=&before=, the same filters as /ui/feed of the shared service; a bad one is a page 404, like a missing plan
                    // parameter checks are the same as in REST (shared.mjs feedParams): unknown ones give 400
                    const fq = url.pathname === "/feed" ? core.feedQuery(url.searchParams) : url.search;
                    const q = feedParams(new URLSearchParams(fq));
                    const v = found(() => core.feedView(s, ctx, { ...q, logSuffix: LOG_SUFFIX }));
                    if (!v) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("no such plan or person"); return; }
                    return url.pathname === "/feed" ? html(res, v, `/api/feed${fq}`) : json(res, v);
                }
                if (url.pathname === "/api/questions" || url.pathname === "/questions") {
                    // page: ?plan=&state=&who=&to=&mine= (by default all states: open ones and history); parameters as in REST
                    const qq = url.pathname === "/questions" ? core.questionsQuery(url.searchParams) : url.search;
                    const v = found(() => core.questionsView(s, ctx, questionsParams(new URLSearchParams(qq))));
                    if (!v) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("no such plan"); return; }
                    return url.pathname === "/questions" ? html(res, v, `/api/questions${qq}`) : json(res, v);
                }
                if (url.pathname === "/api/pilots" || url.pathname === "/pilots") {
                    // page: ?plan=&state= (the request always asks for all states: the page picks the tab); parameters as in REST
                    const pq = url.pathname === "/pilots" ? core.pilotsQuery(url.searchParams) : url.search;
                    const v = found(() => core.pilotsView(s, ctx, pilotsParams(new URLSearchParams(pq))));
                    if (!v) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("no such plan"); return; }
                    return url.pathname === "/pilots" ? html(res, v, `/api/pilots${pq}`) : json(res, v);
                }
                if (url.pathname === "/api/outcomes" || url.pathname === "/goals") {
                    // page: it picks the tab itself (open | closed), the request always asks for all states; a bad state gives 400, as in REST
                    const oq = url.pathname === "/goals" ? "?state=all" : url.search;
                    const v = found(() => core.outcomesView(s, ctx, { state: new URLSearchParams(oq).get("state") ?? "open" }));
                    return url.pathname === "/goals" ? html(res, v, `/api/outcomes${oq}`) : json(res, v);
                }
                // boards: the list, one board by its address (/b/<space…>/<key>, ui/route.mjs boardAddr; filters — boardQueryOf), one card for the panel
                if (url.pathname === "/api/boards" || url.pathname === "/boards") { const v = core.boardList(s, ctx); return url.pathname === "/boards" ? html(res, v, "/api/boards") : json(res, v); }
                const bm = url.pathname.match(/^\/b\/(.*?)\/?$/);
                if (url.pathname === "/api/boards/view" || bm) {
                    const ba = bm ? boardAddr(bm[1]) : null;
                    if (ba?.error) throw new PlanError(...ba.error);
                    const bq = new URLSearchParams(bm ? boardQueryOf(ba.addr, url.searchParams) : url.search);
                    const v = found(() => core.boardView(s, ctx, bq.get("board"), { assignee: bq.get("assignee") ?? undefined, label: bq.get("label") ?? undefined, overdue: bq.get("overdue") === "1", q: bq.get("q") ?? undefined }));
                    if (!v) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("no such board"); return; }
                    return bm ? html(res, v, `/api/boards/view?${bq}`) : json(res, v);
                }
                const kc = url.pathname.match(/^\/api\/kcards\/(K-\d{1,9})$/i);
                if (kc) { const v = found(() => core.cardShow(s, ctx, kc[1])); return v ? json(res, v) : res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("no such card"); }
                if (url.pathname === "/api/all" || url.pathname === "/all") {
                    // ?plans=a,b,c is a set of plans, ?area=<name> the area screen (ui/route.mjs plansParam, areaParam); a bad one gives 400, as in REST
                    const ps = plansParam(url.searchParams.get("plans")), ar = areaParam(url.searchParams.get("area"));
                    if (ps?.error) throw new PlanError(...ps.error);
                    if (ar?.error) throw new PlanError(...ar.error);
                    const v = core.allView(s, ctx, { logSuffix: LOG_SUFFIX, plans: ps, area: ar });
                    const qs = [ps && `plans=${encodeURIComponent(ps.join(","))}`, ar && `area=${encodeURIComponent(ar)}`].filter(Boolean).join("&");
                    return url.pathname === "/all" ? html(res, v, qs ? `/api/all?${qs}` : "/api/all") : json(res, v);
                }
                // the cross-plan parts of the screens, out of the views (plan-view-light): the side panel's plans, the load across open
                // plans (?plans=a,b,c or ?area=<name> — as /api/all), the people directory (the shared service has GET /api/people; local serve adds it here)
                if (url.pathname === "/api/plans-index") return json(res, core.plansIndexView(s, ctx));
                if (url.pathname === "/api/load-all") {
                    const ps = plansParam(url.searchParams.get("plans")), ar = areaParam(url.searchParams.get("area"));
                    if (ps?.error) throw new PlanError(...ps.error);
                    if (ar?.error) throw new PlanError(...ar.error);
                    return json(res, core.loadAllView(s, ctx, { plans: ps, area: ar }));
                }
                if (url.pathname === "/api/people") return json(res, core.people(s, ctx));
                // the first page is "For me" (without PLAN_ACTOR nothing is "mine": a note and the link to Hanging); Hanging is /hanging
                if (url.pathname === "/") return html(res, core.meView(s, ctx), "/api/for-me");
                if (url.pathname === "/hanging") return html(res, core.hangingView(s, ctx), "/api/hanging");
                res.writeHead(404).end();
            } catch (e) { res.writeHead(e instanceof PlanError && ["invalid", "bad_request"].includes(e.code) ? 400 : 500, { "content-type": "text/plain; charset=utf-8" }).end(String(e?.message ?? e)); }
        });
        stopOnSignal(server, s);
        server.listen(port, host, () => console.log(`plans: http://${host}:${port}/ (base ${core.dbLabel(DB_PATH)}; Ctrl-C to stop)`));
        // mirrors of the current PLAN_URL are refreshed at start and once a minute (PLAN_MIRROR_MS is for tests), in the background: page requests do not wait;
        // while the "server unreachable" window is open, skip; a failed refresh opens the window
        if (URL_) {
            let busy = false;
            const tick = async () => {
                if (busy || remote.cachedNames()?.down) return;
                busy = true;
                try {
                    // each mirror separately: a failure of one does not stop the rest (tryRefresh does not throw)
                    for (const m of core.mirrorList(s, URL_, { lost: false })) {
                        const { ok, lost } = await tryRefresh(m.name, MIRROR_READ_MS, " serve");
                        if (!ok) { remote.markDown(lost.message); console.error(`aiplan serve: ⚠️ mirrors not refreshed (${lost.message}); no refresh for the next minute`); break; }
                    }
                } finally { busy = false; }
            };
            tick();
            setInterval(tick, Number(process.env.PLAN_MIRROR_MS) || 60_000);
        }
        await new Promise(() => {});
    }

    // ── --shared: the shared service behind the gateway, REST over the core (shared.mjs) ─────────────────────────
    const KEY = process.env.PLAN_SERVICE_KEY;
    if (!KEY || KEY.length < 32) die('serve --shared: PLAN_SERVICE_KEY (≥ 32 characters) is required in the environment');
    // the chat bridge key is optional (without it the bridge is off); when set, it is no shorter than the service rule
    const BKEY = process.env.PLAN_BRIDGE_KEY;
    if (BKEY && BKEY.length < 32) die('serve --shared: PLAN_BRIDGE_KEY must be ≥ 32 characters or unset');
    const { serveShared } = await import("./shared.mjs");
    await serveShared({ s, dbPath: DB_PATH, key: KEY, bridgeKey: BKEY || null, host, port });
    await new Promise(() => {});
}

// boards and cards: board ls|add|show|set|col … · kcard add|show|set|move|comment|archive|restore (a board is <space>/<key>, a card is K-<n>; `card` is the Kaiten mirror)
if (cmd === "board" || cmd === "kcard") {
    const place = flags.local ? "local" : URL_ ? "remote" : "local";
    if (place === "local" && !LOCAL) die(NO_LOCAL);
    const X = executor(place), tag = PLACE[place].tag, [sub, a1, a2, a3] = pos;
    const str = (k) => (flags[k] === true ? die(`--${k} needs a value`) : flags[k] == null ? undefined : String(flags[k]));
    const clr = (k) => { const v = str(k); return v === undefined ? undefined : v === "-" ? null : v; };
    const USAGE = cmd === "board"
        ? 'board ls [--archived] · show <board> [--col C] [--assignee P|me] [--label L] [--due-before D] [--overdue] [--q "text"] [--archived] [--json] · add <board> ["<title>"] [--cols "To do,Doing,Done"] · set <board> [--title T] [--archive|--restore] · col add|rename|move|wip|rm <board> …'
        : 'kcard add <board> "<title>" [--col C] [--body T] [--assignee P] [--due D] [--labels a,b] [--after K-n|--before K-n] [--stage plan/key] [--ref <kind>:<ext_id>] · show K-n · set K-n [--title T] [--body T] [--assignee P] [--due D] [--labels a,b] [--add-label L] [--rm-label L] [--stage plan/key] ("-" clears) · move K-n <col> [--after K-n|--before K-n] · comment K-n "text" · archive|restore K-n';
    const split = (addr) => { const i = String(addr).lastIndexOf("/"); return i < 0 ? { space: "root", key: addr } : { space: addr.slice(0, i), key: addr.slice(i + 1) }; };
    const show = (v) => {
        console.log(`board ${v.board} [${tag}] — ${v.title}${v.archived ? " (archived)" : ""}`);
        for (const c of v.columns) {
            console.log(`  ${c.title} (${c.key})${c.wip ? `  ${c.cards.length}/${c.wip}${c.over ? " ⚠️ over WIP" : ""}` : `  ${c.cards.length}`}`);
            for (const k of c.cards) console.log(`    ${k.card}  ${k.title}${k.assignee ? `  @${k.assignee}` : ""}${k.due ? `  ${k.overdue ? "⏰ " : ""}${k.due}` : ""}${k.labels.length ? `  [${k.labels.join(", ")}]` : ""}${k.comments ? `  💬${k.comments}` : ""}${k.stage ? "  ⛓" : ""}`);
        }
        if (v.unplaced) console.log(`  not placed: ${v.unplaced.join(", ")}`);
    };
    if (cmd === "board") {
        if (sub === "ls" || sub === undefined) { for (const b of await X.boardList({ archived: !!flags.archived })) console.log(`${b.board.padEnd(28)} ${String(b.cards).padStart(3)} cards  ${b.title}  [${b.columns.join(" · ")}]${b.archived ? " (archived)" : ""}`); process.exit(0); }
        if (!a1) die(USAGE);
        if (sub === "show") {
            const v = await X.boardView(a1, { assignee: str("assignee"), label: str("label"), dueBefore: str("due-before"), overdue: !!flags.overdue, q: str("q"), archived: !!flags.archived });
            if (flags.json) console.log(JSON.stringify(v, null, 2)); else show(v); process.exit(0);
        }
        if (sub === "add") {
            const { space, key } = split(a1), cols = str("cols");
            const r = await X.boardAdd({ space, key, title: a2 ?? key, columns: cols ? cols.split(",").map((x) => x.trim()).filter(Boolean) : null });
            console.log(`board ${r.board} created [${tag}] — columns: ${r.columns.join(", ")}`); process.exit(0);
        }
        if (sub === "set") {
            if (flags.archive && flags.restore) die(USAGE);
            const r = await X.boardSet(a1, { title: str("title"), archive: flags.archive ? true : flags.restore ? false : undefined, why: str("why") });
            console.log(`board ${r.board} updated [${tag}]`); process.exit(0);
        }
        if (sub === "col") {
            const [op, bd, col, extra] = [a1, a2, a3, pos[4]];
            if (!["add", "rename", "move", "wip", "rm"].includes(op) || !bd || !col) die('board col add <board> "<title>" [--after C] [--wip N] · rename <board> <col> "<title>" · move <board> <col> [--after C] · wip <board> <col> <N|-> · rm <board> <col>');
            const num = (x) => (x === undefined || x === "-" ? null : /^\d+$/.test(x) ? Number(x) : die("wip: a number or -"));
            const r = op === "add" ? await X.colAdd(bd, { title: col, after: str("after") ?? null, wip: flags.wip == null ? null : num(str("wip")) })
                : op === "rename" ? await X.colRename(bd, col, { title: extra }) : op === "move" ? await X.colMove(bd, col, { after: str("after") ?? null })
                : op === "wip" ? await X.colWip(bd, col, { wip: num(extra) }) : await X.colRemove(bd, col);
            console.log(`board ${r.board} column ${op === "add" ? `${r.column} added` : `${col} ${op === "rm" ? "removed" : "updated"}`} [${tag}]`); process.exit(0);
        }
        die(USAGE);
    }
    if (!sub || !a1) die(USAGE);
    if (sub === "add") {
        if (!a2) die(USAGE);
        const refArg = str("ref");
        const r = await X.cardAdd(a1, { title: a2, col: str("col"), body: str("body"), assignee: str("assignee"), due: str("due"), labels: str("labels") ? str("labels").split(",") : undefined, after: str("after"), before: str("before"), stage: str("stage"), ref: refArg });
        // --ref: a retry of the same reference returns the card it already points at (the arguments of the retry are ignored)
        console.log(r.existed ? `card ${r.card} already exists on ${r.board} (ref ${refArg})${r.wip_exceeded ? " ⚠️ over WIP" : ""}` : `card ${r.card} added to ${r.board} [${tag}] (${r.column})${r.wip_exceeded ? " ⚠️ over WIP" : ""}`); process.exit(0);
    }
    if (sub === "show") {
        const v = await X.cardShow(a1);
        if (flags.json) { console.log(JSON.stringify(v, null, 2)); process.exit(0); }
        console.log(`${v.card} [${tag}] ${v.title}${v.archived ? " (archived)" : ""}\n  board ${v.board} · ${v.column}${v.assignee ? ` · @${v.assignee}` : ""}${v.due ? ` · due ${v.due}` : ""}${v.labels.length ? ` · [${v.labels.join(", ")}]` : ""}${v.stage_ref ? ` · stage ${v.stage_ref}` : v.stage ? " · linked to a stage" : ""}`);
        if (v.body) console.log(`  ${v.body.replace(/\n/g, "\n  ")}`);
        for (const c of v.comments) console.log(`  💬 ${c.at} ${c.by ?? c.via}: ${c.text}`);
        process.exit(0);
    }
    if (sub === "set") {
        const lab = str("labels");
        const r = await X.cardSet(a1, { title: str("title"), body: clr("body"), assignee: clr("assignee"), due: clr("due"), stage: clr("stage"), labels: lab === undefined ? undefined : lab === "-" ? [] : lab.split(","),
            addLabels: str("add-label") ? str("add-label").split(",") : undefined, rmLabels: str("rm-label") ? str("rm-label").split(",") : undefined, why: str("why") });
        console.log(`card ${r.card} updated: ${r.changed.join(", ")} [${tag}]`); process.exit(0);
    }
    if (sub === "move") {
        if (!a2 && !str("after") && !str("before")) die(USAGE);
        const r = await X.cardMove(a1, { col: a2, after: str("after"), before: str("before"), why: str("why") });
        console.log(`card ${r.card} → ${r.column}${r.was && r.was !== r.column ? ` (was ${r.was})` : ""} [${tag}]${r.wip_exceeded ? " ⚠️ over WIP" : ""}`); process.exit(0);
    }
    if (sub === "comment") { if (!a2) die(USAGE); const r = await X.cardComment(a1, a2); console.log(`comment added to ${r.card} (${r.comments}) [${tag}]`); process.exit(0); }
    if (sub === "archive" || sub === "restore") { const r = await X.cardArchive(a1, { restore: sub === "restore", why: str("why") }); console.log(r.unchanged ? `card ${r.card}: nothing to do` : `card ${r.card} ${sub}d [${tag}]`); process.exit(0); }
    die(USAGE);
}
// spaces: a tree above plans. space ls|show [<addr>] · add <addr> ["<title>"] [--closed] · grant|revoke <addr> <person> [<role>] --why "…" · close|open <addr> --why "…"
// rename <addr> [--key K] [--title T] --why · move <addr> <to> --why · rm <addr> --why; move-plan: aiplan move <plan> <space> --why "…"
if (cmd === "space") {
    const place = flags.local ? "local" : URL_ ? "remote" : "local";
    if (place === "local" && !LOCAL) die(NO_LOCAL);
    const X = executor(place), tag = PLACE[place].tag, [sub, addr, a2, a3] = pos;
    const USAGE = 'space ls · show [<addr>] · add <addr> ["<title>"] [--closed] [--note "…"] · grant <addr> <person> <role> --why "…" · revoke <addr> <person> --why "…" · close|open <addr> --why "…" · rename <addr> [--key K] [--title "…"] --why "…" · move <addr> <to> --why "…" · rm <addr> --why "…"';
    const why = () => { if (flags.why == null || flags.why === true) die(`space ${sub}: --why "…" is required`); return String(flags.why); };
    if (sub === "ls" || sub === undefined) {
        for (const r of await X.spaceList()) console.log(`${r.space.padEnd(28)} ${r.role.padEnd(7)} ${r.visibility === "closed" ? "closed" : "open  "}  ${String(r.plans).padStart(3)} plans  ${r.title}`);
        process.exit(0);
    }
    if (sub === "show") {
        const v = await X.spaceShow(addr ?? "root");
        console.log(`space ${v.space} [${tag}] — ${v.title}${v.visibility === "closed" ? " (closed)" : ""} · your role: ${v.role}${v.note ? `\n  ${v.note}` : ""}`);
        for (const r of v.roles) console.log(`  ${r.role.padEnd(6)} ${r.key}  · ${r.at}: ${r.why}`);
        if (!v.roles.length) console.log("  no grants here (roles are inherited from above)");
        if (v.subspaces.length) console.log(`  subspaces: ${v.subspaces.join(", ")}`);
        console.log(`  plans: ${v.plans.length ? v.plans.join(", ") : "—"}`);
        for (const m of v.log.slice(-5)) console.log(`  · ${m.at} ${m.ev}${m.value ? ` ${m.value}` : ""}: ${m.why}`);
        process.exit(0);
    }
    if (!addr) die(USAGE);
    if (sub === "add") {
        const i = addr.lastIndexOf("/"), parent = i < 0 ? "root" : addr.slice(0, i), key = addr.slice(i + 1);
        const r = await X.spaceAdd({ parent, key, title: a2, visibility: flags.closed ? "closed" : "open", note: flags.note && flags.note !== true ? String(flags.note) : null });
        console.log(`space ${r.space} created [${tag}]${r.visibility === "closed" ? " (closed: only those with a role see it)" : ""}`);
    } else if (sub === "grant" || sub === "revoke") {
        if (!a2 || (sub === "grant" && !a3) || pos.length > (sub === "grant" ? 4 : 3)) die(USAGE);
        const r = await (sub === "grant" ? X.spaceGrant : X.spaceRevoke)(addr, { person: a2, role: a3, why: why() });
        console.log(r.unchanged ? `already ${r.role}: ${r.person} in ${r.space} [${tag}]` : `${sub === "grant" ? `${r.person} is ${r.role}` : `${r.person} has no role`} in ${r.space} [${tag}]`);
    } else if (sub === "close" || sub === "open") {
        const r = await X.spaceSetVisibility(addr, sub === "close" ? "closed" : "open", { why: why() });
        console.log(r.unchanged ? `space ${r.space} is already ${r.visibility} [${tag}]` : `space ${r.space} is now ${r.visibility} [${tag}]`);
    } else if (sub === "rename") {
        const r = await X.spaceRename(addr, { key: flags.key && flags.key !== true ? String(flags.key) : null, title: flags.title && flags.title !== true ? String(flags.title) : null, why: why() });
        console.log(`space renamed: ${r.space} [${tag}]`);
    } else if (sub === "move") {
        if (!a2) die(USAGE);
        const r = await X.spaceMove(addr, a2, { why: why() });
        console.log(`space moved: ${r.was} → ${r.space} [${tag}]`);
    } else if (sub === "rm") {
        const r = await X.spaceRemove(addr, { why: why() });
        console.log(`space ${r.space} removed [${tag}]`);
    } else die(USAGE);
    process.exit(0);
}
if (cmd === "move") {
    const [name, to] = pos;
    if (!name || !to || pos.length > 2 || flags.why == null || flags.why === true) die('move <plan> <space> --why "…"');
    const { name: pn, place: where } = await locate(name, cmd);
    const r = await executor(where).planMoveSpace(pn, to, { why: String(flags.why) });
    console.log(r.unchanged ? `plan ${pn} is already in ${r.space} [${PLACE[where].tag}]` : `plan ${pn} moved: ${r.was} → ${r.space} [${PLACE[where].tag}]`);
    process.exit(0);
}
// co-owners of a plan: owner ls <plan> · owner add|rm <plan> <person> --why "…" (a person: a key, an email or an account id of the directory)
if (cmd === "owner") {
    const [sub, name, person] = pos, USAGE = 'owner ls <plan> · owner add|rm <plan> <person> --why "…"';
    if (!["ls", "add", "rm"].includes(sub) || !name || (sub === "ls" ? pos.length > 2 : pos.length !== 3)) die(USAGE);
    if (sub !== "ls" && (flags.why == null || flags.why === true)) die(`owner ${sub}: --why "…" — why we ${sub === "add" ? "add" : "remove"} the co-owner`);
    const { name: pn, place: where } = await locate(name, cmd);
    const X = executor(where), tag = PLACE[where].tag;
    if (sub === "ls") {
        const v = await X.ownerList(pn), nm = (x) => `${x.key ?? x.id}${x.name && x.name !== x.key ? ` (${x.name})` : ""}`;
        console.log(`plan ${pn} [${tag}] — owner: ${v.owner ? nm(v.owner) : "— (no owner: everyone may change it)"}`);
        for (const c of v.co) console.log(`  co-owner ${nm(c)}  · ${c.at} ${c.by ?? c.via}: ${c.why}`);
        if (!v.co.length) console.log("  no co-owners");
        process.exit(0);
    }
    const r = await (sub === "add" ? X.ownerAdd : X.ownerRemove)(pn, { person: String(person), why: String(flags.why) });
    console.log(r.unchanged ? `${sub === "add" ? "already a co-owner" : "already not a co-owner"}: ${r.person} [${tag}] plan ${pn}` : `recorded [${tag}]: ${r.at} plan ${pn} co-owner ${r.person} ${sub === "add" ? "added" : "removed"}`);
    process.exit(0);
}
// external references (ext_refs): ref <kind>:<ext_id> — the target of a reference; ref add <target> <kind>:<ext_id> — attach a
// reference to an existing object; ref ls <target> — the references of an object. A target is <plan>, <plan>/<key> or K-<n>: a plan or
// a stage goes where the plan is (locate, as owner), a card and a bare lookup — like boards (--local or the server)
if (cmd === "ref") {
    const [sub, a1, a2] = pos;
    const USAGE = 'ref <kind>:<ext_id> — the target of a reference · ref add <target> <kind>:<ext_id> — attach a reference to an existing object · ref ls <target> — the references of an object   (a target: <plan>, <plan>/<key> or K-<n>)';
    if (!sub || (sub === "add" && (!a1 || !a2 || pos.length > 3)) || (sub === "ls" && (!a1 || pos.length > 2))) die(USAGE);
    // the target's address as the base knows it now (an old name resolves too) and the place it lives in
    const route = async (addr) => {
        if (core.KCARD_RE.test(addr)) {
            const place = flags.local ? "local" : URL_ ? "remote" : "local";
            if (place === "local" && !LOCAL) die(NO_LOCAL);
            return { addr, place };
        }
        const i = addr.indexOf("/"), { name: pn, place } = await locate(i < 0 ? addr : addr.slice(0, i), "ref");
        return { addr: i < 0 ? pn : `${pn}/${addr.slice(i + 1)}`, place };
    };
    // the target as a line: a plan with its title, a stage with its key (a removed one stays referenced), a card with its board
    const line = (v) => (v.type === "plan" ? `plan ${v.plan}${v.title ? ` — ${v.title}` : ""}`
        : v.type === "stage" ? `stage ${v.plan}/${v.key}${v.removed ? " (removed)" : ""}`
        : `card ${v.card} (${v.board}${v.col ? ` · ${v.col}` : ""})`);
    if (sub === "add" || sub === "ls") {
        const { addr: target, place } = await route(a1), X = executor(place), tag = PLACE[place].tag;
        if (sub === "ls") {
            const v = await X.refList(target);
            if (flags.json) { console.log(JSON.stringify(v, null, 2)); process.exit(0); }
            console.log(`${target} [${tag}] — ${v.length} reference${v.length === 1 ? "" : "s"}`);
            for (const r of v) console.log(`  ${r.kind}:${r.ext_id}  · ${r.recorded_at} · ${qWho(r.author)}`);
            if (!v.length) console.log("  no references");
            process.exit(0);
        }
        const r = await X.refAdd(target, a2);
        console.log(r.existed ? `ref ${r.kind}:${r.ext_id} already refers to a ${r.type} (${r.uid}) [${tag}]` : `ref ${r.kind}:${r.ext_id} attached to a ${r.type} (${r.uid}) [${tag}]`);
        process.exit(0);
    }
    // a bare lookup: like boards — --local or the server (a reference is not a plan address, there is nothing to locate)
    const place = flags.local ? "local" : URL_ ? "remote" : "local";
    if (place === "local" && !LOCAL) die(NO_LOCAL);
    const v = await executor(place).refFind(sub);
    if (flags.json) { console.log(JSON.stringify(v, null, 2)); process.exit(0); }
    console.log(`${v.kind}:${v.ext_id} → ${line(v)} [${PLACE[place].tag}] · ${v.recorded_at} · ${qWho(v.author)}`);
    process.exit(0);
}
// promises (009): promise <target> [--hours N] [--due "<when>"] --why "…" — one record of the promise journal of a plan, a stage
// (<plan>/<key>) or a question (<plan>/Q-<n>); without --hours/--due — the current promise and its history. The target goes where
// the plan is (locate, as ref add parses its target); the journal is append-only: the last record of a target is its promise,
// a field not given keeps its value, --due none / --hours none withdraws; the right as for the structure (a question — its author,
// addressee or the plan owner)
if (cmd === "promise") {
    const addr = pos[0];
    const USAGE = 'promise <target> [--hours N] [--due "<when>"] --why "…"   (a target: <plan>, <plan>/<key> or <plan>/Q-<n>; without --hours/--due — the current promise and its history)';
    if (!addr || pos.length > 1) die(USAGE);
    const i = addr.indexOf("/"), rest = i < 0 ? "" : addr.slice(i + 1);
    if (rest.includes("/")) die(USAGE);
    const { name: pn, place } = await locate(i < 0 ? addr : addr.slice(0, i), "promise");
    // a question by its number (Q-<n> or <n>, as needQuestion reads it), a stage by its key, nothing — the plan itself
    const isQ = /^Q-[1-9]\d{0,8}$/i.test(rest) || /^[1-9]\d{0,8}$/.test(rest);
    const target = isQ ? { question: rest } : rest ? { key: rest } : {};
    const said = `${pn}${rest ? `/${rest}` : ""} [${PLACE[place].tag}]`;
    const hours = hoursFlag("promise"), due = dueFlag("promise");
    const why = flags.why === undefined ? undefined : flags.why === true ? die('promise --why "…" needs a value') : String(flags.why);
    const X = executor(place);
    // show: the current promise and its history (no --hours, no --due, no --why)
    if (hours === undefined && due === undefined && why === undefined) {
        const v = await X.promiseShow(pn, target);
        if (flags.json) { console.log(JSON.stringify(v, null, 2)); process.exit(0); }
        console.log(`${said} — ${v.current ? `promise: ${promLine(v.current)}` : "no promise"} · ${v.history.length} record${v.history.length === 1 ? "" : "s"}`);
        for (const r of v.history) console.log(`  ${r.recorded_at} · ${qWho(r.author)} — ${r.why} (${promLine(r)})`);
        process.exit(0);
    }
    if (why === undefined) die('promise: --why "…" is required');
    const r = await X.promiseSet(pn, { ...target, why, ...(hours !== undefined ? { hours } : {}), ...(due !== undefined ? { due } : {}) });
    console.log(r.withdrawn ? `${said} — promise withdrawn` : `${said} — promise: ${promLine(r)}`);
    process.exit(0);
}
// the text form of snap diff: one line per change (+ added, - removed, ~ renamed, a field change, a move in working days, a status)
const snapDiffLines = (v) => {
    const val = (x) => (x == null ? "—" : Array.isArray(x) ? (x.length ? x.join(", ") : "—") : String(x));
    const out = [];
    for (const k of v.added) out.push(`+ ${k}`);
    for (const k of v.removed) out.push(`- ${k}`);
    for (const r of v.renamed) out.push(`~ ${r.from} → ${r.to}`);
    for (const c of v.changed) out.push(`${c.key}: ${c.field} ${val(c.from)} → ${val(c.to)}`);
    for (const m of v.moved) {
        const parts = [];
        if (m.start) parts.push(`start ${m.start > 0 ? "+" : ""}${m.start} wd`);
        if (m.end) parts.push(`end ${m.end > 0 ? "+" : ""}${m.end} wd`);
        if (parts.length) out.push(`${m.key}: ${parts.join(", ")}`);
    }
    for (const st of v.status) out.push(`${st.key}: status ${val(st.from)} → ${val(st.to)}`);
    return out;
};
// named snapshots (plan_snaps): snap <plan>[,<plan>…] "<name>" [--why "…"] — fix the plan at this moment under a name; snap ls,
// snap show, snap diff — read. The plans of one command live in one place (a snapshot is made in one base, one transaction);
// "now" is a reserved name (snap diff … now is the current state)
if (cmd === "snap") {
    const [sub, a1, a2, a3] = pos;
    const USAGE = 'snap <plan>[,<plan>…] "<name>" [--why "…"] · snap ls <plan> [--json] · snap show <plan> "<name>" [--json] · snap diff <plan> "<a>" ["<b>"|now] [--json]';
    let why;
    if (flags.why !== undefined) { if (flags.why === true) die('snap: --why "…" needs a value'); why = String(flags.why); }
    if (sub === "ls" || sub === "show" || sub === "diff") {
        // pos includes the subcommand: ls/show are <sub> <plan> [<name>], diff is <sub> <plan> <a> [<b>]
        if (!a1 || pos.length > (sub === "diff" ? 4 : 3)) die(USAGE);
        // a read: as show (a mirror is read from its copy, a closed plan's snapshots stay readable)
        const { name: pn, place } = await locate(a1, "show");
        const X = executor(place), tag = PLACE[place].tag;
        if (sub === "ls") {
            const v = await X.snapList(pn);
            if (flags.json) { console.log(JSON.stringify(v, null, 2)); process.exit(0); }
            console.log(`plan ${pn} [${tag}] — ${v.length} snapshot${v.length === 1 ? "" : "s"}`);
            for (const r of v) console.log(`  ${r.name}  · ${r.at} · ${r.items} stage${r.items === 1 ? "" : "s"} · ${qWho(r.author)}${r.why ? ` — ${r.why}` : ""}`);
            if (!v.length) console.log("  no snapshots");
            process.exit(0);
        }
        if (!a2) die(USAGE);
        if (sub === "show") {
            const v = await X.snapShow(pn, a2);
            if (flags.json) { console.log(JSON.stringify(v, null, 2)); process.exit(0); }
            console.log(`snapshot "${v.name}" of plan ${pn} [${tag}] — ${v.at}${v.why ? ` · ${v.why}` : ""}`);
            const it = new Map(v.structure.items.map((i) => [i.uid, i]));
            // in the order of the plan's stages (the structure), not of the stored rows; a long title is cut to keep the columns
            const ent = [...v.structure.items.filter((i) => v.rows[i.uid]).map((i) => [i.uid, v.rows[i.uid]]), ...Object.entries(v.rows).filter(([u]) => !it.has(u))];
            const w = Math.max(3, ...ent.map(([u]) => [...(it.get(u)?.key ?? "?")].length));
            for (const [u, r] of ent) {
                const i = it.get(u), t = [...(i?.title ?? "")];
                const title = t.length > 30 ? `${t.slice(0, 29).join("")}…` : t.join("");
                console.log(`  ${(i?.key ?? "?").padEnd(w)}  ${title.padEnd(30)}  ${r.start ?? "—"} → ${r.end ?? "—"}  ${r.status ?? "—"}`);
            }
            if (!ent.length) console.log("  no stages");
            process.exit(0);
        }
        const v = await X.snapDiff(pn, a2, a3);
        if (flags.json) { console.log(JSON.stringify(v, null, 2)); process.exit(0); }
        const lines = snapDiffLines(v);
        console.log(`${pn}: ${v.a} → ${v.b}`);
        console.log(lines.length ? lines.join("\n") : "no changes");
        process.exit(0);
    }
    // take: <plan>[,<plan>…] "<name>" — here pos[0] is the plan list, not a subcommand; the plans of one command
    // live in one place (one snapshot per plan, the same name and moment, one transaction)
    const [pls, nm] = pos;
    if (!pls || !nm || pos.length > 2) die(USAGE);
    const plans = [...new Set(pls.split(",").map((x) => x.trim()).filter(Boolean))];
    if (!plans.length) die(USAGE);
    let place = null; const names = [];
    for (const n of plans) {
        const r = await locate(n, "snap");
        if (place && r.place !== place) die(`snap: the plans live in different places (${place} and ${r.place}): snapshot one place at a time`);
        place = r.place; names.push(r.name);
    }
    const rs = await executor(place).snapTake(names, nm, { why });
    for (const r of rs) console.log(`snapshot "${r.name}" taken [${PLACE[place].tag}]: plan ${r.plan} — ${r.items} stage${r.items === 1 ? "" : "s"}`);
    process.exit(0);
}
if (cmd === "park" || cmd === "unpark") {
    // parked: <plan> is the whole plan (plan owner), <plan>/<key> is a stage (like stage events)
    const [name, key] = String(pos[0] ?? "").split("/");
    // --why, when given, is non-empty (an empty one is not silently swallowed by unpark)
    const why = flags.why && flags.why !== true ? String(flags.why) : undefined;
    if (!name || (cmd === "park" && !why) || (Object.hasOwn(flags, "why") && !why)) die(cmd === "park" ? 'park <plan>[/<key>] --why "<why parked, when to return>"' : 'unpark <plan>[/<key>] [--why "…"]');
    // the address may be an old name / key too: the current one is printed (the core's answer carries the stage key)
    const { name: pn, place: where } = await locate(name, cmd, key ? { key } : {});
    const r = await exec(where)[cmd](pn, { key: key || null, why });
    const id = `${pn}${r.key ?? key ? `/${r.key ?? key}` : ""}`;
    console.log(`recorded [${PLACE[where].tag}]: ${r.at} ${id} ${cmd}`);
    if (cmd === "unpark") console.log(`${key ? "stage" : "plan"} ${id} back in work — ${BACK}`);
    process.exit(0);
}
if (cmd === "close" || cmd === "reopen") {
    if (!pos[0] || !flags.why || flags.why === true) die(`${cmd} <name> --why "…"${cmd === "close" ? " [--force]" : ""}`);
    const { name, place: where } = await locate(pos[0], cmd);
    if (where === "remote" && flags.at) throw new PlanError("bad_request", `${cmd} --at is local only: plan ${name} is on the server`);
    const X = exec(where);
    const r = await (cmd === "close" ? X.closePlan : X.reopenPlan)(name, { why: flags.why, force: !!flags.force, at: flags.at });
    console.log(cmd === "close" ? `plan ${name} closed${r.forced ? ` with --force, open: ${r.forced}` : ""}` : `plan ${name} reopened`);
    process.exit(0);
}

// a stage id is <plan>/<key> (hash/t1a): that is how a stage is named in conversation, in the link /p/<plan>#<key> and in commands
// instead of --plan: aiplan show hash/t1a
const ITEM_CMDS = new Set(["show", "start", "review", "wait", "mr", "deployed", "done", "accept", "reject", "shift", "hitch", "set", "drop", "rm", "describe", "milestone", "now", "fix"]);
// a uuid instead of an address: aiplan show <uuid> is a plan, stage, track, journal record or person (local first, then the server); stage commands take
// the stage by its uid
if (ITEM_CMDS.has(cmd) && core.UUID_RE.test(pos[0] ?? "")) {
    const uid = pos[0];
    // the name directory knows the uid but the server is unreachable: "on the server, the server is unreachable", not "no such thing"
    const known = LOCAL ? core.lookupName(s, uid, URL_) : null;
    const there = (why) => new PlanError("not_found", `${known.kind === "plan" ? `plan ${known.plan}` : `${known.kind === "item" ? "stage" : "track"} ${known.plan}${known.kind === "item" ? "/" : ":"}${known.key}`} — on the server ${known.place}, ${why}`);
    const x = (LOCAL ? core.resolveAny(s, ctx, uid) : null) ?? (URL_ ? await remote.request("GET", `/api/resolve/${enc(uid)}`).catch((e) => {
        if (e instanceof PlanError && e.code === "not_found") return null;
        if (offline(e) && known) throw Object.assign(there(`the server is unreachable (${e.message})`), { offline: true });
        throw e; }) : known ? (() => { throw there("and PLAN_URL is not set (env or ~/.config/aiplan/env)"); })() : null);
    if (!x) throw new PlanError("not_found", `no ${uid}: no plan, stage or journal record with this uid (${URL_ ? "local and on the server" : "local"})`);
    const at = (k) => `${x.plan}/${k}`;
    if (cmd === "show" && (x.kind !== "item" || x.removed)) {
        if (x.kind === "plan") console.log(`plan ${x.plan}${x.title ? ` — ${x.title}` : ""} · uid ${x.uid}`);
        else if (x.kind === "item") console.log(`stage ${at(x.key)} removed ${x.removed.slice(0, 10)} · uid ${x.uid}`);
        else if (x.kind === "track") console.log(`track ${x.plan}:${x.key} · uid ${x.uid}`);
        else if (x.kind === "person") console.log(`person ${x.key} — ${x.name} · uid ${x.uid}`);
        else if (x.kind === "question") { if (x.event) console.log(`question record ${x.id} · uid ${x.event}`); printQuestion(x.record); }
        else if (x.kind === "pilot") { if (x.event) console.log(`pilot record ${x.id} · uid ${x.event}`); printPilot(x.record); }
        else { console.log(`record of ${{ event: "an event", log: "a log entry", close: "a close" }[x.kind]} ${x.key ? at(x.key) : x.plan}${x.removed ? " (stage removed)" : ""} · uid ${x.uid}`); console.log(JSON.stringify(x.record, null, 2)); }
        process.exit(0);
    }
    if (x.kind !== "item" || x.removed) die(`${uid} is not a stage (${x.kind === "item" ? "stage removed" : x.kind}): aiplan show ${uid}`);
    if (flags.plan && flags.plan !== x.plan) die(`${uid}: a stage of plan ${x.plan}, but --plan ${flags.plan}`);
    flags.plan = x.plan; pos[0] = x.key;
}
if (ITEM_CMDS.has(cmd) && pos[0]?.includes("/")) { const [pl, k] = pos[0].split("/"); if (flags.plan && flags.plan !== pl) die(`${pos[0]}: plan ${pl}, but --plan ${flags.plan}`); flags.plan = pl; pos[0] = k; }
const names = LOCAL ? core.planNames(s, ctx) : [];
if (cmd === "sql" && !flags.plan && !process.env.PLAN_NAME && names.length > 1) {
    core.allow(s, ctx, cmd); // sql is not allowed on the server, even without --plan
    // across the whole base: without the state view (that one is per plan, --plan)
    const q = pos.join(" ");
    if (!q) die('sql "<SQL>"');
    s.db.exec("begin read only");
    try { console.table(s.db.prepare(q).all()); } catch (e) { die(sqlErr(e)); }
    process.exit(0);
}
// the default plan is the only one; with a server, the only one across both places together
// (server names come from the cache or a short live request; server did not answer / is not configured: local ones only, one warning per window)
const anyNames = async () => {
    if (!URL_) return names;
    const local = names.filter((n) => !core.planRow(s, n).published_to);
    const c = remote.cachedNames();
    const there = c?.down ? null : c?.names ?? await liveNames(ROUTE_CHECK_MS, "the default plan is taken from the local ones");
    return [...new Set([...local, ...(there ?? [])])];
};
// aiplan show <plan name>: a plan, not a stage; a hint in stderr and exit code 2 (it used to fall to the default plan and go silently empty in a pipe)
const isPlanName = async (x) => names.includes(x) || (!!URL_ && (await anyNames()).includes(x));
if (cmd === "show" && pos[0] && !flags.plan && !process.env.PLAN_NAME && await isPlanName(pos[0]))
    throw new PlanError("bad_request", `show ${pos[0]}: ${pos[0]} is a plan, not a stage · stages: aiplan ls --plan ${pos[0]} · a stage: aiplan show ${pos[0]}/<key> · search: aiplan find <text> --plan ${pos[0]}`);
const { name: NAME, place } = await locate(flags.plan ?? process.env.PLAN_NAME ?? await (async () => { const all = await anyNames(); return all.length === 1 ? all[0] : die(all.length ? `which plan? --plan (${all.join(", ")})` : LOCAL ? "the base has no plans: aiplan init" : "the server has no visible plans: aiplan init --shared"); })(), cmd, ITEM_CMDS.has(cmd) && pos[0] ? { key: pos[0] } : {});
const X = exec(place), LOG_SUFFIX = PLACE[place].suffix;
// commands that need the local base itself (sql, serve, migrate-identity, publish: authz.REMOTE_DENY): a server plan is refused.
// build of a server plan is done by the client: the view comes from the server, the page is made locally
if (place === "remote" && REMOTE_DENY.has(cmd) && cmd !== "build") throw new PlanError("bad_request", `${cmd} is local only: plan ${NAME} is on the server (${URL_})`);
// rights, the plan exists, a closed plan is read-only: checked before parsing the command's arguments (core operations check the same themselves; the server on its side)
const { plan } = place === "local" ? core.openPlan(s, ctx, cmd, NAME) : {};
// --basis (011): the confirmation the entry stands on (a link or an id), for any event command
const basisOf = () => { if (flags.basis === undefined) return {}; if (flags.basis === true || !String(flags.basis).trim()) die("--basis needs a value: a link or an id of the confirmation"); return { basis: String(flags.basis) }; };
const ev = async (key, e) => said(place, await X.addEvent(NAME, key, { ...e, at: flags.at, ...takeOf(), ...basisOf() }));
// acceptance (010) in a stage line (ls, show): "check mr by X" — how the result is confirmed and who accepts it; a report waits for a check,
// an accepted one carries the evidence, a rejected one the reason. The day — dd.mm, as in the rest of the output; a long text — one line, cut
const ddm = (x) => (x ? `${String(x).slice(8, 10)}.${String(x).slice(5, 7)}` : "—");
const oneLine = (x, n = 80) => { const t = String(x ?? "").replace(/\s*\n+\s*/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const chkLine = (r, who = {}) => (!r.check ? "" : `check ${r.check}${r.checker ? ` by ${r.checker}` : ""}`
    + (r.reportedAt && r.status !== "done" ? `, reported ${ddm(r.reportedAt)}, waits for a check` : "")
    + (r.verified ? `, accepted ${ddm(r.verified.at)}${who.accept ? ` by ${who.accept}` : ""}${r.verified.evidence ? `: ${oneLine(r.verified.evidence)}` : ""}` : "")
    + (r.rejected ? `, rejected ${ddm(r.rejected.at)}${who.reject ? ` by ${who.reject}` : ""}${r.rejected.why ? `: ${oneLine(r.rejected.why)}` : ""}` : ""));

switch (cmd) {
    case "track": {
        const [key, title] = pos;
        if (key && flags.rm) { console.log((await X.removeTrack(NAME, key)).removed ? `track ${key} removed` : `no track ${key}`); break; }
        const agent = agentFlag("track");
        if (!key || (!title && !flags.color && agent === undefined)) die('track <key> "<title>" [--color #hex] [--agent <name>|-] · track <key> --rm');
        const r = await X.upsertTrack(NAME, { key, title, color: flags.color, agent });
        console.log(`${r.created ? `track ${key} added` : `track ${key} changed`}${agent !== undefined ? ` · agent ${r.agent ?? "removed (the plan's agent applies)"}` : ""}`);
        break;
    }
    case "rebaseline": {
        const r = await X.rebaseline(NAME, { why: flags.why });
        console.log(`baseline of ${NAME} fixed: stages ${r.items} (${r.at})`);
        break;
    }
    case "apply": {
        // a full rebuild: the structure comes from a file (read by the client), the journal is untouched; removing stages with events is a drop event
        const file = pos[0];
        if (!file) die('apply <plan.json> [--why "…"] [--yes]');
        const src = JSON.parse(readFileSync(file, "utf8"));
        const diff = (x) => printDiff(x, console.log);
        let r;
        try { r = await X.applyStructure(NAME, { structure: src, why: flags.why, dry: !flags.yes }); } catch (e) { if (e instanceof PlanError && e.detail) diff(e.detail); throw e; }
        diff(r);
        console.log(r.applied ? `applied to ${NAME}` : "dry run; to apply: --yes");
        break;
    }
    case "about": {
        if (!pos.length) die('about "<what the program is, why, how it ends, where its home is>"');
        await X.patchPlan(NAME, { about: pos.join(" ") });
        console.log(`description of plan ${NAME} updated`);
        break;
    }
    case "describe": {
        const [key, ...text] = pos;
        if (!text.length) die('describe <key> "<stage description: what we do, why, what counts as done>"');
        await X.patchItem(NAME, key, { note: text.join(" ") });
        console.log(`description of ${key} updated`);
        break;
    }
    case "set": {
        const f = {};
        if (flags.title) f.title = String(flags.title);
        if (flags.dur) f.dur = flags.dur === "-" ? null : Number(flags.dur);
        if (flags.track) f.track = String(flags.track);
        if (flags.after) f.after = flags.after === "-" ? null : String(flags.after);
        if (flags.waits) f.waits = flags.waits === "-" ? null : String(flags.waits).split(",");
        if (flags.mr) f.mr = [String(flags.mr)];
        if (flags.who) f.who = flags.who === "-" ? null : String(flags.who);
        // acceptance (010): --check / --checker; null clears (a cleared check clears the checker with it, in the core)
        const ck = checkFlag("set"), ckr = checkerFlag("set");
        if (ck !== undefined) f.check = ck;
        if (ckr !== undefined) f.checker = ckr;
        if (agentFlag("set") !== undefined) f.agent = agentFlag("set");
        if (flags.planned && flags.unplanned) die("set: --unplanned or --planned, not both");
        if (flags.planned) f.unplanned = false;
        if (flags.unplanned === "-") f.unplanned = null;
        else if (flags.unplanned) f.unplanned = unplannedWhy("set");
        if (flags.from) f.unplanned_from = flags.from === true ? die("set --from <source>") : String(flags.from);
        // rollout target: --rollout N --unit "…" sets it (only as a pair), --rollout - removes it
        if (flags.rollout !== undefined || flags.unit !== undefined) {
            if (flags.rollout === undefined) die('set --unit only together with --rollout (to remove: --rollout -)');
            if (flags.rollout === true) die('set --rollout N --unit "…" | --rollout -');
            if (flags.rollout === "-") { if (flags.unit !== undefined) die('set --rollout - removes the target and the unit (--unit is not needed)'); f.rollout_target = null; f.rollout_unit = null; }
            else {
                if (flags.unit === undefined || flags.unit === true) die('set --rollout N needs a unit: --unit "hosts"');
                f.rollout_target = Number(flags.rollout); f.rollout_unit = String(flags.unit);
            }
        }
        Object.assign(f, orderFlags("set"));
        const r = await X.patchItem(NAME, pos[0], f);
        console.log(`changed ${pos[0]}${placed(pos[0], r)}${r.check ? ` · check ${r.check}${r.checker ? ` by ${r.checker}` : ""}` : ""}${r.rollout_target ? ` · rollout ${pGrp(r.rollout_target)} ${r.rollout_unit}` : ""}`);
        break;
    }
    case "drop": await ev(pos[0], { ev: "drop", why: flags.why }); break;
    case "rm": await X.removeItem(NAME, pos[0]); console.log(`erased ${pos[0]}`); break;
    case "milestone": await X.patchPlan(NAME, { milestone: pos[0] }); console.log(`milestone: ${pos[0]}`); break;
    case "area": {
        if (!pos.length) die('area "<area>" — area of the program (the «Areas» section); to remove: aiplan area -');
        const a = pos.join(" ");
        const r = await X.patchPlan(NAME, { area: a === "-" ? null : a });
        console.log(r.area ? `area of plan ${NAME}: ${r.area}` : `area of plan ${NAME} removed`);
        break;
    }
    case "set-plan": {
        // plan fields as flags: --agent <name>|- is the plan's agent (applies to stages without a stage or track agent)
        const agent = agentFlag("set-plan");
        if (agent === undefined) die("set-plan --agent <name>|- is the plan's agent (to remove: -)");
        const r = await X.patchPlan(NAME, { agent });
        console.log(r.agent ? `agent of plan ${NAME}: ${r.agent}` : `agent of plan ${NAME} removed`);
        break;
    }
    case "add": {
        const [key, track, title, dur] = pos;
        if (!key || !track || !title || !dur) die('add <key> <track> "<title>" <dur|-> [--waits a,b] [--after D] [--mr repo!N] [--ref <kind>:<ext_id>] [--hours N] [--due "<when>"]');
        const refArg = refFlag("add");
        const h0 = hoursFlag("add"), d0 = dueFlag("add"); // the promise at creation (009): --hours / --due
        // acceptance (010): --check / --checker at creation ("-" on add is no check: there is nothing to remove); a checker needs a check
        const ck = checkFlag("add"), ckr = checkerFlag("add");
        if (!ck && ckr) die('add --checker <person> needs --check <mr|protocol|schema|research|decision> (a stage that names no check has no checker)');
        const item = { key, track, title, dur: dur === "-" ? null : Number(dur), ...(flags.note ? { note: String(flags.note) } : {}), ...(flags.waits ? { waits: String(flags.waits).split(",") } : {}),
            ...(flags.after ? { after: flags.after } : {}), ...(flags.mr ? { mr: [flags.mr] } : {}), ...(flags.who ? { who: String(flags.who) } : {}), ...(agentFlag("add") ? { agent: agentFlag("add") } : {}),
            ...(ck ? { check: ck } : {}), ...(ck && ckr ? { checker: ckr } : {}),
            ...(flags.unplanned ? { unplanned: unplannedWhy("add") } : {}), ...(flags.from && flags.from !== true ? { unplanned_from: String(flags.from) } : {}), ...orderFlags("add"), ...(refArg ? { ref: refArg } : {}),
            ...(h0 !== undefined ? { hours: h0 } : {}), ...(d0 !== undefined ? { due: d0 } : {}) };
        // --card links in the same step: locally Kaiten is read before addItem (a refusal means no stage),
        // to the server goes the link (the server reads it); why defaults to "stage created from card <ref>"
        let cardArg = null;
        if (flags.card !== undefined) {
            if (flags.card === true) die("add --card <id|Kaiten link>");
            const cref = String(flags.card), cwhy = `stage created from card ${core.CARD_RE.test(cref) ? cref : kaiten.cardRefId(cref)}`;
            cardArg = { snap: await kaiten.fetchCard(cref), why: cwhy };
        }
        const r = await X.addItem(NAME, item);
        // --ref: a retry of the same reference returns the stage it already points at (a removed stage stays referenced, never re-created)
        if (r.existed) console.log(`stage ${r.plan}/${r.key} already exists (ref ${refArg})${r.removed ? " (removed)" : ""}`);
        else console.log(`added ${NAME}/${key}${placed(key, r)}${r.check ? ` · check ${r.check}${r.checker ? ` by ${r.checker}` : ""}` : ""}${!item.note || item.note.length < core.NOTE_MIN ? " — ⚠️ no context: aiplan describe (what, why, done when, where)" : ""}`);
        // a retry (existed) writes nothing: the card link of the first call stands, the arguments of the retry are ignored
        if (cardArg && !r.existed) { const cr = await X.cardLink(NAME, r.key, cardArg); if (place === "local") await kaiten.linkBacklinks(s, cr); else await sendBacklinks(cr); sayCard(place, cr); }
        break;
    }
    case "ls": {
        const v = await X.rows(NAME);
        if (place === "remote") observe([seenPlan(NAME, v.uid), ...v.rows.map((r) => seenItem(v.uid, r.key, r.uid))]);
        const c = v.closed;
        if (c) console.log(`plan ${NAME} closed ${c.at}: ${c.why}${c.forced ? ` (with open ones: ${c.forced.join(", ")})` : ""}`);
        if (v.parked) console.log(`plan ${NAME} parked since ${v.parked.at}${v.parked.why ? `: ${v.parked.why}` : ""} · ≈ ${v.estimate ?? 0} work d if started · to return: aiplan unpark ${NAME}`);
        for (const t of v.tracks) {
            const own = v.rows.filter((r) => r.track === t.key && (!flags.track || flags.track === t.key) && (!flags.waiting || r.waitingOwner));
            if (!own.length) continue;
            console.log(`\n${t.title}`);
            for (const r of own)
                console.log(`  ${r.critical ? "●" : " "} ${r.key.padEnd(5)} ${(r.waitingOwner ? (r.waitingFor?.length && !r.waitingFor.every((w) => w.owner) ? `waits for ${qWaits(r.waitingFor)}` : "waits for a decision") : r.waitingExternal ? "waits for something external" : core.LABEL[r.status]).padEnd(14)} ${r.park
                    ? `parked${r.park === "chain" ? " (chain)" : ""} · ≈ ${r.chain} d, ${r.est === null ? "no estimate" : `estimate ${r.est}`}`.padEnd(41) : `${r.start} → ${r.end} ${String(r.days).padStart(3)} d  slack ${r.slack == null ? " —" : String(r.slack).padStart(2)}`}  ${r.title}${r.est === null ? "  · no estimate" : ""}${r.unplanned ? `  ⚡ unplanned: ${r.unplanned.why}` : ""}${r.questions?.length ? `  · ${r.questions.join(", ")}` : ""}${r.now ? `  · remaining: ${r.now.text.replace(/\s*\n+\s*/g, " ").slice(0, 80)}${r.now.by ? ` (by ${r.now.by.slice(8, 10)}.${r.now.by.slice(5, 7)})` : ""}` : ""}${r.agent && r.status !== "done" ? `  ·${agentTag(r.agent).slice(2)}` : ""}${r.rollout && pRollout(r.rollout) ? `  · ${pRollout(r.rollout)}` : ""}${chkLine(r) ? `  · ${chkLine(r)}` : ""}`);
        }
        if (v.estimate && !v.parked) console.log(`\nparked: ≈ ${v.estimate} work d if started (parked stages and those depending on them have no dates)`);
        break;
    }
    case "show": {
        if (!pos[0]) die(`show: what to show? A stage key (${NAME}/<key>), a track key (${NAME}:<track>) or a uuid; the plan's stages: aiplan ls --plan ${NAME}, plans: aiplan plans`);
        let v;
        try { v = await X.itemView(NAME, pos[0]); } catch (e) {
            // no such key: try a key prefix (live and closed stages of the plan; erased ones are not included)
            // a key prefix has only key characters (otherwise the server has nothing to search, and its form refusal would confuse)
            if (!notFound(/^no stage /)(e) || !/^[\w.~-]{1,64}$/.test(pos[0])) throw e;
            const c = (await X.findView({ prefix: pos[0], plan: NAME, all: true })).rows;
            if (!c.length) throw new PlanError("not_found", `no stage ${NAME}/${pos[0]}: no such key and no keys starting with «${pos[0]}»${names.includes(pos[0]) ? ` (${pos[0]} is a plan: aiplan ls --plan ${pos[0]})` : ""} · stages: aiplan ls --plan ${NAME} · by text: aiplan find ${pos[0]}`);
            if (c.length > 1) { console.error(`aiplan: ${NAME}/${pos[0]} is not a key; stages whose key starts like this: ${c.length}, be more specific:`); for (const r of c) console.error(`  ${findLine(r)}`); process.exit(2); }
            console.error(`aiplan: ${NAME}/${pos[0]}: by key prefix: ${NAME}/${c[0].key}`);
            v = await X.itemView(NAME, c[0].key);
        }
        if (place === "remote" && v.item) observe([seenPlan(NAME, v.planUid), seenItem(v.planUid, v.item.key, v.item.uid)]);
        if (v.dropped) { console.log(`${v.key}: dropped`); for (const e of v.events) console.log(evFixLine(e, `${e.at} ${e.ev}${e.why ? ` — ${e.why}` : ""}`)); break; }
        console.log(JSON.stringify(v.item, null, 2));
        for (const p of v.item.pilots ?? []) if (p.coverage || p.thresholdsOk) console.log(`${p.id}${p.coverage ? ` · coverage: ${pCoverage(p.coverage)}` : ""}${p.thresholdsOk ? ` · thresholds ${p.thresholdsOk.ok} of ${p.thresholdsOk.total} ✓` : ""}`);
        // rollout: total coverage and the wave; a wave with another unit is not summed and is named separately
        if (v.item.rollout) { const ln = pRollout(v.item.rollout); if (ln) console.log(ln); for (const w of v.item.rollout.waves.filter((x) => x.excluded)) console.log(`wave ${w.n}: another unit (${w.unit})`); }
        if (v.item.agent) console.log(`agent: ${v.item.agent.key} (assigned: ${AGENT_FROM[v.item.agent.from] ?? v.item.agent.from})${v.item.agent.silent_since ? ` — silent since ${v.item.agent.silent_since.slice(0, 10)}: the stage counts as free` : ""}`);
        // acceptance (010): how the result is confirmed and who accepts it; the one who accepted / rejected — the author of the journal event
        if (v.item.check) {
            const who = (kind) => [...v.events].reverse().find((e) => e.ev === kind && e.state !== "annulled")?.actor?.name ?? null;
            console.log(chkLine(v.item, { accept: who("accept"), reject: who("reject") }));
        }
        for (const e of v.events) console.log(evFixLine(e, `${e.at} ${e.ev}${e.mr ? ` ${e.mr}` : ""}${e.days ? ` ${e.days > 0 ? "+" : ""}${e.days}` : ""}${e.cost != null ? ` cost ${fmtCost(e.cost)}` : ""}${e.why ? ` — ${e.why}` : ""}${e.effect ? ` — ${e.effect}` : ""}${e.basis ? ` · basis: ${e.basis}` : ""}`));
        // "remaining": the current one and the history (newest first)
        if (v.item.now) console.log(`remaining: ${nowLine(v.item.now)} (${v.item.now.at}, ${qWho(v.item.now.author)})`);
        for (const n of (v.item.nowLog ?? []).slice(v.item.now ? 1 : 0)) console.log(`  was ${n.at}: ${nowLine(n.text == null ? null : n)} (${qWho(n.author)})`);
        break;
    }
    case "start": case "deployed": {
        const nw = cmd === "start" ? nowFlags("start") : null;
        await ev(pos[0], { ev: cmd });
        if (nw) saidNow(place, NAME, pos[0], await X.setNow(NAME, pos[0], { ...nw, at: flags.at }));
        break;
    }
    case "now": {
        // aiplan now <key> "<what is remaining>" [--by D] [--held "…"]; "-" removes it
        const USAGE = 'now <plan>/<key> "<what is remaining>" [--by YYYY-MM-DD] [--held "<what holds it>"] · to remove: now <plan>/<key> -';
        const text = pos.slice(1).join(" ");
        if (!pos[0] || !text) die(USAGE);
        for (const f of ["by", "held"]) if (flags[f] === true) die(USAGE);
        if (text === "-" && (flags.by !== undefined || flags.held !== undefined)) die(`${USAGE} (to remove: without --by and --held)`);
        const r = await X.setNow(NAME, pos[0], { ...(text === "-" ? { text: null, at: flags.at } : { text, by: flags.by !== undefined ? String(flags.by) : undefined, held: flags.held !== undefined ? String(flags.held) : undefined, at: flags.at }), ...takeOf() });
        saidNow(place, NAME, r.key ?? pos[0], r);
        agentSaid(r);
        break;
    }
    case "wait": if (flags.why && String(flags.why).length < core.WHY_MIN) console.error("⚠️ too short: what we wait for, from whom, when to expect it, what happens if it does not come"); await ev(pos[0], { ev: "wait", why: flags.why }); break;
    case "review": {
        // compatible: a question to this stage (text in --why); options, recommendation, cost of waiting, addressee: aiplan ask
        if (flags.why && String(flags.why).length < core.WHY_MIN) console.error("⚠️ too short: question · options · recommendation · cost of waiting (more: aiplan ask … --option --rec --cost)");
        const due0 = dueFlag("review"); // the question's "decide by" (009): a promise record with why "set at creation"
        const r = await X.addEvent(NAME, pos[0], { ev: "review", why: flags.why, at: flags.at, ...(due0 !== undefined ? { due: due0 } : {}) });
        if (r.question) console.log(`recorded [${PLACE[place].tag}]: ${r.question} → ${NAME}/${r.key} · addressee ${r.to ?? "plan owner"}`);
        else said(place, r); // a server from before questions: as an event
        break;
    }
    case "mr": await ev(pos[0], { ev: "mr", mr: pos[1] }); break;
    case "done": await ev(pos[0], { ev: "done", effect: flags.effect, mr: flags.mr }); break;
    // acceptance (010): accept closes a report of a stage that names a check (the evidence — in the journal's effect), reject sends it back to work
    case "accept": {
        const USAGE = 'accept <plan>/<key> --evidence "<text or link>" [--why "…"]';
        if (!pos[0] || flags.evidence === undefined || flags.evidence === true) die(`${USAGE} (the evidence: the link, the protocol, the decision)`);
        await ev(pos[0], { ev: "accept", effect: String(flags.evidence), ...(flags.why && flags.why !== true ? { why: String(flags.why) } : {}) });
        break;
    }
    case "reject": {
        const USAGE = 'reject <plan>/<key> --why "…" (what is not accepted)';
        if (!pos[0] || !flags.why || flags.why === true) die(USAGE);
        await ev(pos[0], { ev: "reject", why: String(flags.why) });
        break;
    }
    case "shift": await ev(pos[0], { ev: "shift", days: pos[1], why: flags.why }); break;
    case "hitch": {
        // aiplan hitch <key> "<what got in the way>" [--cost 0.5d]: text positional (or --why), cost in working days
        const why = pos.slice(1).join(" ") || (flags.why && flags.why !== true ? String(flags.why) : "");
        if (!pos[0] || !why) die('hitch <key> "<what got in the way>" [--cost 0.5d] [--at D]');
        let cost;
        if (flags.cost != null) { const m = String(flags.cost).match(/^(\d+(?:[.,]\d+)?)\s*(?:d|days?)?$/i); if (!m) die("hitch --cost <working days>: 0.5d, 1, 1.5"); cost = Number(m[1].replace(",", ".")); }
        await ev(pos[0], { ev: "hitch", why, ...(cost != null ? { cost } : {}) });
        break;
    }
    case "fix": {
        // a fix of a stage event: exactly one of --annul|--restore|--at, n is the number from aiplan show
        const USAGE = 'fix <plan>/<key> <n> --annul|--restore|--at "YYYY-MM-DD[ HH:MM]" --why "…"   (event numbers: aiplan show)';
        const modes = ["annul", "restore", "at"].filter((m) => flags[m] !== undefined);
        if (modes.length !== 1 || !pos[0] || !pos[1] || !Number(pos[1]) || !flags.why || flags.why === true) die(USAGE);
        if (modes[0] === "at" && (flags.at === true || !String(flags.at).trim())) die(USAGE);
        const v = await X.itemView(NAME, pos[0]);
        const e = (v.events ?? []).find((x) => x.n === Number(pos[1]));
        if (!e) die(`no event ${pos[1]} on stage ${NAME}/${v.key} (numbering: aiplan show ${NAME}/${v.key})`);
        const m = modes[0];
        const r = await X.fixEvent(NAME, v.key, e.uid, { ev: m, ...(m === "at" ? { at: String(flags.at).trim() } : {}), why: String(flags.why) });
        console.log(`recorded [${PLACE[place].tag}]: ${NAME}/${v.key} event ${pos[1]} ${e.ev} — ${m === "annul" ? "annulled" : m === "restore" ? "restored" : `time ${r.at_new}`}`);
        break;
    }
    case "check": {
        const r = await X.checkPlan(NAME);
        console.log([...r.errors, ...r.warnings].join("\n") || "ok");
        process.exit(r.errors.length ? 1 : 0);
    }
    case "slip": {
        const v = await X.rows(NAME);
        if (place === "remote") observe([seenPlan(NAME, v.uid), ...v.rows.map((r) => seenItem(v.uid, r.key, r.uid))]);
        for (const r of v.rows)
            if (r.slip) console.log(`${r.key.padEnd(5)} ${r.slip > 0 ? "+" : ""}${r.slip} work d  ${r.baseEnd} → ${r.end}  ${r.title}`);
        break;
    }
    case "build": {
        // the page is made locally from the plan view (for a server plan, the view from the server, without tabs and people's load, as standalone)
        // by default into the current directory (a Postgres base has no "next to the file"; usually --out is given)
        const out = resolve(flags.out ?? `${NAME}.gantt.html`);
        let v, n;
        if (place === "local") { v = core.planView(s, ctx, NAME, { logSuffix: LOG_SUFFIX, standalone: true }); n = plan.items.length; }
        else { const { closed, plans, loadAll, ...own } = await X.planView(NAME); v = own; n = (await X.exportPlan(NAME, { structure: false })).items.length; }
        writeFileSync(out, core.renderPage(v));
        console.log(`${n} stages -> ${out}`);
        break;
    }
    case "sql": {
        const q = pos.join(" ");
        if (!q) die('sql "<SQL>"');
        // schemas: temporary is pg_temp, plan tables are public; "end" is reserved (END): the column is quoted
        const TBL = "pg_temp", SRC = "public";
        s.db.exec('create temp table state (key text, track text, title text, status text, waiting_owner integer, start text, "end" text, base_start text, base_end text, slack integer, critical integer, mr text, effect text, done text)');
        const ins = s.db.prepare(`insert into ${TBL}.state values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const r of core.rows(s, ctx, NAME).rows) ins.run(r.key, r.track, r.title, r.status, r.waitingOwner ? 1 : 0, r.start, r.end, r.baseStart, r.baseEnd, r.slack, r.critical ? 1 : 0, r.mr.join(","), r.effect ?? null, r.done ?? null);
        // stages are live ones; events by plan uid (the plan text in the journal is a snapshot of the name at write time)
        const q_ = NAME.replaceAll("'", "''");
        s.db.exec(`create temp view my_items as select * from ${SRC}.items where plan = '${q_}' and removed_at is null; create temp view my_events as select * from ${SRC}.events where plan_uid = (select uid from ${SRC}.plans where name = '${q_}')`);
        s.db.exec("begin read only"); // read only: the query cannot change the structure or the journal
        try { console.table(s.db.prepare(q).all()); } catch (e) { die(sqlErr(e)); }
        break;
    }
    // export without --structure is the transfer form (like publish): all journals, empty ones included; import takes them from the file
    case "export": console.log(JSON.stringify(await X.exportPlan(NAME, flags.structure ? { structure: true } : { logs: true }), null, 2)); break;
    default: die(`unknown command ${cmd} (plan for help)`);
}
}
