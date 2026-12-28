// ui/frame.js — shared by all screens: constants, dates, links, copying, DOM helpers, the page frame (section rail,
// section panel, work area, stage panel slot), filters in the address, live refresh without losing state.
// The page is glued from ui/frame.js, ui/gantt.js, ui/panel.js, ui/lists.js, ui/boards.js, ui/me.js (core.mjs renderPage) — no bundler and no dependencies.
//
// Inputs: renderGantt(el, view, state) — the Gantt of a plan and "All plans" (ui/gantt.js); renderHanging / renderDone / renderFeed — lists (ui/lists.js).
// view = {
//   title, today: "YYYY-MM-DD",
//   milestone?: { key, title, end, baseEnd },                    aiplan milestone: the forecast and the baseline of its end
//   goal?: — the same, the old name of milestone (the view carries both fields with one value)
//   promise?: { hours, due, due_tz, by: "dd.mm HH:MM zone" }     the plan's own promise (009); a stage carries the same field plus
//                                                              promiseLate?: "forecast"|"passed" — the promise against the forecast
//   hours?: { open, all }                                       the sums of the stage hours in hours (009): open — the not-done stages
//   tracks: [{ key, title, color }],
//   items:  [{ key, track, title, status, start, end, baseStart?, baseEnd?, waits?: [key…], critical?, slack?,
//              who?, waitingExternal?, days? (forecast effort, working days), est? (original estimate; null — no estimate, the measure is the actual), shift?, waitingOwner?, why?, mr?: ["repo!N"…], effect?, note? (stage description), events?: [{ at, ev, mr?, why?, effect?, days?, actor, via }] }],
//              acceptance (010): a stage that names a check carries check?, checker? (who accepts), reportedAt? (the report's day),
//              verified?: { at, by, evidence } (accepted) and rejected?: { at, by, why } (sent back to work); by — an account id, the name is in the journal
//              actor — { key, name, kind: human|agent, owner_key, lead? } | null (before the move — via legacy; without an account — the base owner)
//   mrUrl?: "https://host/group/{repo}/-/merge_requests/{n}"      MR link template
//   daysOff?: ["YYYY-MM-DD"…]                                  days off beyond Sat/Sun
//   area?: the program area of the plan (menu "⋯")
//   plans?: [{ name, title, area, hanging, kinds: { owner|external|observe|stale|late: N }, gaps, owner, draft_of, mirror, closed,
//              who: { assignee: [in progress, waits for a decision, stale] } }]
//                                                              the "Plans" / "People" / "Hanging" panel; without it (build file) — only the Gantt
//   closed?: { at, why, forced? }                              plan closed (aiplan close): a mark in the header
//   parked?: { at, why, actor, via }                           plan parked (aiplan park): a Gantt without a date axis, stages along the chain of estimates
//   estimate?: N                                               "≈ N working days if started" — the longest chain of parked stages
//   a parked stage: no start/end, parked: { kind: plan|self|chain, at?, why?, actor?, via?, waits? }, pos: { from, len }, chain (≈ to the stage end)
//   a stage's cross-plan links: waits — with addresses <plan>/<key>; waitsUnavailable?: [{ key|null, why? }] — unavailable targets (no link);
//   outs?: [{ key: "<plan>/<key>", plan, title, status?, start?, end?, unavailable? }] — who waits for the stage in other plans (those visible to the reader)
//   external?: [{ key: "<plan>/<key>", plan, planTitle, title, status, start?, end?, color, uid, parked?, dropped? }]  inputs from other
//                                                              plans — ghost bars in the track "Inputs from other plans" with a link
//   groups?: [{ key, title }]                                  "all plans": group = plan, a track has the field group; a group collapses
//   people?: [{ key, name, color, off: ["YYYY-MM-DD"…], kind?, owner_key? }]  assignees: a stage has the field who; at the bottom — load by day;
//                                                              an agent (kind = agent) — under its person (owner_key)
//   loadAll?: { who: { "YYYY-MM-DD": ["plan/key — title"…] } }  load across all plans: the cell "this plan / total"
//   base?: link prefix (the /ui shell of the shared service)
// }
// renderDone — view = { today, since, plans, people, mrUrl, rows: [{ kind: milestone|log, at, id, plan, planTitle, key? (milestone), item?, itemTitle?,
//   title, effect?, mr, note?, who?, actor, via }] }.
// renderFeed — view = { today, plans, people, mrUrl, next (older cursor | null), before, authors (whom to offer in "author"), baseOwner (there are writes without an account), filter: { plan, who, via, ev },
//   rows: [{ t (recorded_at), at, src: event|log, id? (L-<n>), plan, planTitle, key?, title?, ev, text?, effect?, mr, days?, actor, via }] }.
// renderHanging — view = { title, today, plans, people, mrUrl, rows: [{ plan, planTitle, key, title, kind: owner|external|observe|check|stale|late,
//   since, why, note, mr, end, who, questions?: [id], to?: [{ key, name, owner? }], question? (a question row without a stage: key null) }] }.
// renderPilots — view = { today, now ("YYYY-MM-DD HH:MM" plan time zone), plans, people, mrUrl, filter: { plan, state }, rows: [{ id: "<plan>/P-<n>", plan, planTitle, n, uid,
//   state: open|accepted|rolled_back|extended, title, where, criterion, since, next, overdue?, waiting?, item: { id, key, title, removed? }, opener: { actor, via },
//   thresholds?: [{ metric, op, value }], last?: { ok, total, at } (+ thresholdsOk — in the same place), series?: { <name>: [{ at, value }] },
//   checks: [{ at, text, next, actor, via, metrics?: [{ name, value }], verdicts?: [{ metric, op, value, actual?, state: ok|fail|missing }] }],
//   end?: { ev, at, why, to?, actor, via }, from?, paused?: { since, why } (open; on pause there is no overdue/waiting),
//   amends?: [{ at, why, fields: { where?, criterion?, target?, unit?, thresholds? }, actor, via }], reopened?: { to, at, why },
//   can: { check, close, pause, resume, next, amend, reopen } }] }. Writing — PLAN_WRITE (like the "Questions" window).
// renderGoals — view = { today, now, plans, people, mrUrl, filter: { state }, rows: [{ id: "G-<n>", n, uid, title, why?, metric, unit?,
//   kind: value|ratio, base, base_total?, base_at?, target, target_total?, better: more|less, due?, every, cur, cur_total?, pct,
//   reached?: { at }, onTrack?, late?, stale?, points: [{ at, value, total?, source, author }],
//   items: [{ id, title, status?, end? } | { hidden: true } | { id, title, removed: true }], owner: { actor, via },
//   amends?: [{ at, why, fields, actor, via }], state: open|closed, at, closed?: { at, why }, can: { amend, close, reopen, link, measure } }] }.
//   The share (pct) is counted by the core and may go outside 0…100: the bar is clamped for its width, the real number is printed. Writing — PLAN_WRITE.
// For a stage (Gantt, panel): now? / nowLog? — "remaining"; cut?: [{ id, end }] — "cut": open inputs later than the stage end
// (id — a key of its own plan or <plan>/<key> of a cross-plan target, end — the ISO day of the input's forecast);
// pilots? — [{ id, n, state, title, next, overdue?, waiting?, paused?, thresholdsOk?: { ok, total } }];
// card?: { n, title, column, state, url } — a Kaiten card: the "Card" block in the panel and the "C-n" badge on the Gantt row.
// renderQuestions — view = { today, plans, people, mrUrl, me (account key | null), filter: { plan, state, who, to, mine },
//   rows: [{ id: "<plan>/Q-<n>", plan, planTitle, n, uid, state: open|answered|dropped, text, options, rec?, cost?, at, items: [{ id, key, title, removed? }],
//   asker: { actor, via }, to: { key, name, owner? }, mine, routes: [{ at, to, why?, actor, via }], answer?: { text, option?, at, actor, via },
//   dropped?: { why, at, actor, via }, migrated?, can: { answer, redirect, drop } }] }. Writing — PLAN_WRITE (core.mjs renderPage).
// renderBoards / renderBoard — "Boards" (ui/boards.js): the REST answers /api/boards and /api/boards/view, tagged with a kind by boardsTag.
// renderMe — "For me" (ui/me.js, the first page): view = { kind: "me", today, me (account key | null), plans, people, mrUrl,
//   questions: [rows as in renderQuestions — open, addressed to me], asked: [the same — open, asked by me], stages: [rows as in renderHanging, kind progress|external|owner|stale|observe|late] }.
// In the description, effect and reason, URLs and repo!N are links. status: done | reported | observe | progress | plan.

const DAY = 86_400_000;
// acceptance (010): a stage that names a check does not close on done — it reports (status "reported": the work is over for the
// schedule, the bar is full like done, but the stage waits for a check — the amber outline of the Gantt row and the panel)
const STATUS = {
    done: { fill: 1, mark: "✓", label: T("done") },
    reported: { fill: 1, mark: "?", label: T("reported · waits for a check") },
    observe: { fill: 0.9, mark: "◉", label: T("deployed") },
    progress: { fill: 0.35, mark: "▶", label: T("in progress") },
    plan: { fill: 0, mark: "○", label: T("planned") },
};
const EVENT = { start: T("started"), review: T("waits for a decision"), mr: "MR", deployed: T("deployed"), done: T("done"), shift: T("shift"), drop: T("dropped"), wait: T("waits for something external"), hitch: T("hitch"), log: T("done"), park: T("parked"), unpark: T("back in progress"),
    ask: T("question"), answer: T("answer"), reanswer: T("answer changed"), unask: T("question dropped"), reopen: T("question reopened"), redirect: T("question redirected"), now: T("remaining"),
    // acceptance (010): a stage's accept and reject — the journal and the Feed name them by context (stageEvText below and the Feed's own
    // labels): "accept" belongs to the pilots too, so its label here stays the pilot's one
    pilot: T("pilot opened"), check: T("pilot check"), accept: T("pilot accepted"), reject: T("rejected"), rollback: T("pilot: rollback"), extend: T("pilot extended") };
// acceptance (010) in the stage journal: "accepted by <who>" / "rejected by <who>" — the name is the event's author (verified.by and
// rejected.by are account ids, the name is only in the journal); a write without an account (legacy) — without the name
const stageEvText = (e) => { const n = e.actor?.name ?? null;
    if (e.ev === "accept") return n ? `${T("accepted by ")}${n}` : T("accepted");
    if (e.ev === "reject") return n ? `${T("rejected by ")}${n}` : T("rejected");
    return EVENT[e.ev] ?? e.ev; };
// pilot: the next check "dd.mm hh:mm" (a date without time — "dd.mm"): the view is cached, and being overdue depends on the current time —
// the state and the display label are counted on the page from the view by the pilot (pilotStatus below), the clock — the browser's, in the plan time zone
const pilotNextText = (x) => (x.length > 10 ? `${fmtS(x.slice(0, 10))} ${x.slice(11, 16)}` : fmtS(x));
// Coverage: the core's numbers — with a narrow no-break thousands separator, percent — with a decimal comma; the unit stays a text node of h().
const coverageInt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
// no unit (a pilot without a target, a check with k/n) — without it, not "null"
const coverageText = (c) => `${coverageInt(c.covered)}${T(" of ")}${coverageInt(c.total)}${c.unit ? ` ${c.unit}` : ""} · ${Number(c.pct).toFixed(1)} %`;
const pilotCoverageText = (p) => p.coverage ? coverageText(p.coverage) : p.target != null ? `${T("target ")}${coverageInt(p.target)} ${p.unit}` : null;
const coverageBar = (c) => { const n = Number(c.pct), pct = Number.isFinite(n) ? clamp(n, 0, 100) : 0;
    return h("span", { class: "cov" }, h("span", { class: "covf", style: `width:${pct}%` })); };
const pilotCoverageNodes = (p) => { const text = pilotCoverageText(p); return text == null ? [] : [text, p.coverage ? coverageBar(p.coverage) : null]; };
// rollout waves of a stage: text — the same rule as in the cli (plan.mjs pRollout) — with a target, the total coverage of the waves and the number of the current wave
// (the last open one, and with none open — the last one); without a target — "wave k of n" only when there is more than one wave and one of them is open.
// The bar — only with a target: the same coverageBar, pct in style — a Number, clamped in it, never a string from the view
const rolloutWaveText = (ro) => ro.waves.length ? `${T("wave ")}${Math.max(0, ...ro.waves.filter((x) => x.state === T("open")).map((x) => x.n)) || ro.waves[ro.waves.length - 1].n}${T(" of ")}${ro.waves.length}` : "";
const rolloutText = (ro) => { const w = rolloutWaveText(ro);
    if (ro.target == null && !(ro.waves.length > 1 && ro.waves.some((x) => x.state === "open"))) return "";
    return ro.target != null ? `${T("rollout ")}${coverageInt(ro.covered)}${T(" of ")}${coverageInt(ro.target)}${ro.unit ? ` ${ro.unit}` : ""} · ${Number(ro.pct).toFixed(1)} %${w ? ` · ${w}` : ""}` : w; };
// a wave with a different unit is not in the sum — the view names it (the same line as in cli show)
const rolloutExcludedText = (w) => `${T("wave ")}${w.n}${T(" — a different unit (")}${w.unit})`;
// a rollout row with a bar: nodes for h() (the unit from the view stays a text node); empty — an empty list
const rolloutNodes = (ro) => { const t = rolloutText(ro); return t ? [t, ...(ro.target != null ? [coverageBar(ro)] : [])] : []; };
// the pilot's wave number in rows (" · wave k of n") — only when the stage has more than one wave
const pilotWaveText = (p) => p.wave && p.wave.of > 1 ? `${T(" · wave ")}${p.wave.n}${T(" of ")}${p.wave.of}` : null;
// thresholds: "thresholds k of n ✓" — the same line as in the cli (plan.mjs): ✓ — the sign of the check, the numbers — its result; operators on the page:
// <= and >= as math signs (the core allows a metric name only from letters/digits/_/./- — it gets into the text as a text node of h() anyway)
const pilotThOkText = (p) => p.thresholdsOk ? `${T("thresholds ")}${p.thresholdsOk.ok}${T(" of ")}${p.thresholdsOk.total} ✓` : null;
const pilotOp = (op) => (op === "<=" ? "≤" : op === ">=" ? "≥" : op);
// "now" and local times in the plan time zone (PLAN_TZ, set by the server in the page boot script)
const tzLocal = (t) => new Date(t).toLocaleString("sv-SE", { timeZone: typeof PLAN_TZ === "string" ? PLAN_TZ : "UTC", hourCycle: "h23" });
const mskNow = () => tzLocal(Date.now()).slice(0, 16);
// promises (009): the promise line — "promised <by> · N h", only the parts the promise has; late — "forecast" (the forecast end is
// later than the promised day) or "passed" (the promise has passed): the same line in red with " — forecast later" / " — passed".
// Nodes for h() (text nodes and one span.late); null when the promise has neither part
const promiseLine = (pr, late) => {
    const out = [];
    if (pr?.by) out.push(T("promised "), pr.by);
    if (pr?.hours != null) { if (out.length) out.push(" · "); out.push(`${pr.hours}${T(" h")}`); }
    if (out.length && late) out.push(h("span", { class: "late" }, late === "forecast" ? T(" — forecast later") : T(" — passed")));
    return out.length ? out : null;
};
// pilot pause: on pause, overdue and "waits for a decision" are not counted (on pause next is kept, pilotStatus does not
// look at it), views show "paused: <why>" instead, as text and with the class paused
const pilotPausedText = (p) => (p.paused ? `${T("paused: ")}${p.paused.why ?? T("no reason")}` : null);
const PILOT_STATE = { open: T("open"), accepted: T("accepted"), rolled_back: T("rolled back"), extended: T("extended") };
// pilot display status — one state { k, label, title } for the page, and the same text in the cli (plan.mjs pStatus):
// closed — reopened beats accepted/rolled back (reopened → P-m), extended with a continuation — extended → P-m; open — paused,
// no next — waits for a decision, and by whole days in the plan time zone between next and today: ≥1 — overdue N days, 0 — today, earlier — going
const pilotToShort = (id) => { const at = String(id ?? "").lastIndexOf("/P-"); return at < 0 ? String(id ?? "") : String(id).slice(at + 1); };
const pilotLateDays = (next) => Math.round((Date.parse(`${mskNow().slice(0, 10)}T00:00:00Z`) - Date.parse(`${String(next).slice(0, 10)}T00:00:00Z`)) / 86_400_000);
const pilotStatus = (p) => {
    if (p.state && p.state !== "open") return p.reopened ? { k: "reopened", label: `${T("reopened → ")}${pilotToShort(p.reopened.to)}`, title: `${T("reopened → ")}${p.reopened.to}` }
        : p.state === "extended" && p.end?.to ? { k: "extended", label: `${T("extended → ")}${pilotToShort(p.end.to)}`, title: `${T("extended → ")}${p.end.to}` }
        : { k: p.state, label: PILOT_STATE[p.state] ?? p.state, title: PILOT_STATE[p.state] ?? p.state };
    if (p.paused) return { k: "paused", label: T("paused"), title: `${pilotPausedText(p)}${p.next ? `${T(" · the previous check ")}${pilotNextText(p.next)}${T(" is not counted")}` : ""}` };
    if (!p.next) return { k: "waiting", label: T("waits for a decision"), title: T("no next check set — waits for a decision") };
    const d = pilotLateDays(p.next);
    // a check today whose time has already passed (next with hours) is overdue too: by hours, not by days (a rehearsal: "08:00" at 09:xx)
    return d >= 1 ? { k: "late", label: `${T("overdue ")}${d}${T(" days")}`, title: `${T("check ")}${pilotNextText(p.next)}${T(" overdue by ")}${d}${T(" days")}` }
        : d === 0 && String(p.next).length > 10 && String(p.next) < mskNow() ? { k: "late", label: `${T("overdue since ")}${String(p.next).slice(11, 16)}`, title: `${T("check ")}${pilotNextText(p.next)}${T(" — the time has passed")}` }
        : d === 0 ? { k: "today", label: T("today"), title: `${T("check ")}${pilotNextText(p.next)}${T(" — today")}` }
        : { k: "going", label: T("going"), title: `${T("check ")}${pilotNextText(p.next)}` };
};
// state icon: a circle (CSS) + a label; colors — classes pst-<k>, title — the full phrase (can be overridden: the Gantt badge has the list of
// the stage's pilots); text only through h()
// a state dot without a label — for the narrow first column of panel rows (16 px), the label goes next to it as text
const pilotDot = (p) => { const st = pilotStatus(p); return h("span", { class: `pst pst-${st.k} only`, title: st.title }, h("i", { class: "dot" })); };
const pilotBadge = (p, title) => { const st = pilotStatus(p); return h("span", { class: `pst pst-${st.k}`, title: title ?? st.title }, h("i", { class: "dot" }), st.label); };
// order of the worst state for the Gantt badge: the stage's open pilots show one — late > waiting > today > paused > going
const PILOT_WORST = { late: 0, waiting: 1, today: 2, paused: 3, going: 4 };
// legend of the nine states (the "?" button in the "Pilots" header): the labels match pilotStatus (overdue — an example with 3 days)
const pilotLegend = () => h("div", { class: "plg" }, [[T("going"), "going", T("check set for a future day")], [T("today"), "today", T("check today")],
    ["late", T("overdue 3 days"), T("check overdue, N — whole days")], ["waiting", T("waits for a decision"), T("no next check set")],
    [T("paused"), "paused", T("on pause, the previous check is not counted")], [T("accepted"), "accepted", T("criterion met")], ["rolled_back", T("rolled back"), T("pilot rolled back")],
    ["extended", T("extended → P-9"), T("a continuation was created")], ["reopened", T("reopened → P-9"), T("the accept/rollback outcome was annulled")]].map(
    ([k, label, desc]) => h("div", {}, h("span", { class: `pst pst-${k}` }, h("i", { class: "dot" }), label), h("span", { class: "m" }, desc))));
// address of a pilot's card in the "Pilots" window (the tab — by state)
const pilotHref = (view, id, state = "open") => { const at = id.lastIndexOf("/P-"); return `${B(view)}/pilots?state=${state === "open" ? "open" : "closed"}#p-${encodeURIComponent(id.slice(0, at))}-${id.slice(at + 3)}`; };
// the Kaiten card of a stage: a mirror of the snapshot card: { n, title, column, state, url }. The "in Kaiten" link — only for
// an https address on kaiten.ru: url comes from the Kaiten answer and the core does not check it — a foreign address (javascript:, a foreign host) stays
// text, without a link. The parsed URL is checked: "evilkaiten.ru" and "kaiten.ru.evil.com" do not count as the host kaiten.ru
const cardKaitenUrl = (card) => { try { const u = new URL(String(card?.url ?? "")); return u.protocol === "https:" && u.hostname.toLowerCase().endsWith(".kaiten.ru") ? u.href : null; } catch { return null; } };
// card state by the type of the Kaiten column (COL_STATE in kaiten.mjs); an unknown one — as it came (a text node of h())
const CARD_STATE = { queued: T("queued"), in_progress: T("in progress"), done: T("done") };
const cardStateText = (card) => (card?.state ? CARD_STATE[card.state] ?? card.state : null);
const CARD_DOT = { queued: "var(--muted)", in_progress: "#93c5fd", done: "#22c55e" };
// a "Hanging" mismatch on a row: in Kaiten the card is done, but the plan's stage is still open (not done and not dropped)
const cardDoneOpen = (i) => !!i.card && i.card.state === "done" && i.status !== "done" && !i.dropped;
// a stage's "remaining" as a line: the text and "what holds it" — inline markdown (mdInline, ui/panel.js: <plan>/Q-<n> — a link to the question), "by dd.mm";
// nowWhen — the same as text (the title attribute, the stage's markdown card)
const nowWhen = (n) => `${n?.by ? `${T(" · by ")}${fmtS(n.by)}` : ""}${n?.overdue ? `${T(" — overdue by ")}${n.overdue}${T(" days")}` : ""}${n?.held ? `${T(" · held by: ")}${n.held}` : ""}`;
const nowNodes = (view, n, c = null, max) => [mdInline(n.text, view, c, max), n.by ? `${T(" · by ")}${fmtS(n.by)}` : null, n.overdue ? h("span", { class: "late" }, `${T(" — overdue by ")}${n.overdue}${T(" days")}`) : null, ...(n.held ? [T(" · held by: "), mdInline(n.held, view, c, max)] : [])];
const MONTHS = [T("January"), T("February"), T("March"), T("April"), T("May"), T("June"), T("July"), T("August"), T("September"), T("October"), T("November"), T("December")];
// label — the label column; labelStaged — the same while the stage panel is open (room for bars on a laptop and in an iframe ≈1100 px)
const L = { day: 32, row: 34, track: 38, head: 56, gap: 10, label: 320, labelStaged: 240 };
// Gantt zoom → the width of a day in px (route.mjs zoomOf, GANTT_ZOOMS); day — L.day, the default. The render takes its own dayW, L.day stays as is
const ZOOM = { day: L.day, week: 12, month: 4 };

const toDate = (s) => new Date(`${s}T00:00:00Z`);
const fmt = (d) => `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const fmtS = (s) => (s ? fmt(toDate(s)) : "—");
// effort: the forecast in working days; for a closed one — the actual; the difference from the original estimate — in brackets
// est === null — no estimate (unplanned, by the actual): neither the estimate nor the deviation from it — only the actual
const effort = (i) => (i.days == null ? (i.parked ? (i.est === null ? T("no estimate") : `${T("estimate ")}${i.est}${T(" working days")}`) : null)
    : i.est === null ? `${i.status === "done" ? T("actual") : i.status === "plan" ? T("not started") : T("so far")} ${i.status === "plan" ? "" : `${i.days}${T(" working days · ")}`}${T("no estimate, by the actual")}`
    : `${i.status === "done" ? T("actual") : T("forecast")} ${i.days}${T(" working days")}${i.est != null && i.est !== i.days ? `${T(" (estimate ")}${i.est}${i.shift ? `${T(", shift ")}${i.shift > 0 ? "+" : ""}${i.shift}` : ""})` : ""}`);
let OFF = new Set();
const isOff = (d) => { const w = d.getUTCDay(); return w === 0 || w === 6 || OFF.has(d.toISOString().slice(0, 10)); };
const workDays = (a, b) => { let n = 0; for (let x = +a; x <= +b; x += DAY) if (!isOff(new Date(x))) n++; return n; };
// text with links: a URL as is (a Kaiten card — "Kaiten <id>"), repo!N — to the MR by the template
function linkify(text, mrUrl) {
    const out = [];
    const re = /(https?:\/\/[^\s<>()]+[^\s<>().,;:!?])|\b([a-z][\w-]*)!(\d+)\b/gi;
    let at = 0;
    for (const m of text.matchAll(re)) {
        if (m.index > at) out.push(text.slice(at, m.index));
        if (m[1]) {
            const k = m[1].match(/kaiten\.ru\/.*?(\d{5,})\/?$/);
            out.push(h("a", { href: m[1], target: "_blank", rel: "noopener noreferrer" }, k ? `Kaiten ${k[1]}` : m[1]));
        } else out.push(mrUrl ? h("a", { href: mrUrl.replace("{repo}", m[2]).replace("{n}", m[3]), target: "_blank", rel: "noopener noreferrer" }, m[0]) : m[0]);
        at = m.index + m[0].length;
    }
    if (at < text.length) out.push(text.slice(at));
    return out;
}
// the author of a write (events, log entries, milestones): { actor, via } from the core (core.mjs authors). Before authors were recorded, and moved writes — "before the move";
// an agent — "agent <name> · owner <person's name>"; a local write without an account — "base owner". via — separately: page · cli · agent
const VIA_LABEL = { ui: T("page"), cli: "cli", agent: T("agent"), chat: T("via chat"), legacy: T("before the move") };
function authorText(view, r) {
    if (!r || !r.via || r.via === "legacy") return T("before the move");
    const a = r.actor;
    const ppl = (view._people ??= new Map((view.people ?? []).map((p) => [p.key, p])));
    if (a?.kind === "agent") { const o = a.owner_key && ppl.get(a.owner_key); return `${T("agent ")}${a.name}${o ? `${T(" · owner ")}${o.name}` : ""}`; }
    // a bot is shown with its lead as of the entry's time (bot_leads): "pm-bot, lead Sam"
    const lead = a?.lead ? `${T(", lead ")}${a.lead.name}` : "";
    if (r.via === "agent") return `${T("agent · ")}${a?.name ?? T("base owner")}${lead}`;
    return `${a?.name ?? T("base owner")}${lead}`;
}
// the label "author · via what": via is shown when it is known and does not repeat "agent"
const authorLine = (view, r) => { const t = authorText(view, r); return !r?.via || r.via === "legacy" || r.via === "agent" ? t : `${t} · ${VIA_LABEL[r.via] ?? r.via}`; };
// a person's label in the people lists and pickers: a bot (a person with lead from peopleList) names its current lead there, as the author
// line names the lead of an entry — "<bot>, lead <person>"
const personLabel = (p) => (!p ? "" : `${p.name}${p.lead ? `${T(", lead ")}${p.lead.name}` : ""}`);
// copying: the text to the clipboard and a short "copied" at the button
function copy(text, btn) {
    const done = () => { if (!btn) return; const was = btn.textContent; btn.textContent = T("✓ copied"); btn.classList.add("ok"); setTimeout(() => { btn.textContent = was; btn.classList.remove("ok"); }, 1200); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => legacy());
    else legacy();
    function legacy() { const ta = h("textarea", { style: "position:fixed;opacity:0" }); ta.value = text; document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove(); done(); }
}
const copyBtn = (label, text, title) => { const b = h("button", { class: "cp", title: title ?? `${T("copy: ")}${typeof text === "function" ? "" : text}` }, label);
    b.onclick = (ev) => { ev.stopPropagation(); copy(typeof text === "function" ? text() : text, b); }; return b; };
const origin = () => (typeof location !== "undefined" && location.protocol.startsWith("http") ? location.origin : "");
// base: the shared service mounts the Gantt under the gateway prefix (view.base) — internal links go through it;
// local serve sets no base, links — as before, from the root
const B = (view) => view.base ?? "";
// a stage address by plan and key — the ONLY place where it is built: "⧉ link", the panel's inputs/outputs, links to a stage in a description
const stageHref = (view, plan, key) => `${origin()}${B(view)}/p/${encodeURIComponent(plan)}#${key}`;

// a stage's agent (view: { key, name, from, silent_since? }) as a line: name (key), where the assignment comes from, whether it is silent. Text only (h puts it as text)
const AGENT_FROM = { item: T("assigned to the stage"), track: T("by track"), plan: T("by plan"), start: T("by the last start") };
const agentText = (a) => `${a.name}${a.name !== a.key ? ` (${a.key})` : ""} · ${AGENT_FROM[a.from] ?? "—"}${a.silent_since ? `${T(" · silent since ")}${String(a.silent_since).slice(0, 10)}${T(" — the stage is free")}` : ""}`;
function h(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) k === "class" ? (n.className = v) : k.startsWith("on") ? (n[k] = v) : n.setAttribute(k, v);
    return put(n, ...kids);
}
// DOM append turns null into the text "null": optional rows are skipped here
function put(n, ...kids) {
    for (const c of kids.flat()) if (c != null) n.append(c);
    return n;
}
function s(tag, attrs = {}, text) {
    const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
    if (text != null) n.textContent = text;
    return n;
}

// ── browser storage (localStorage may be unavailable — in an iframe sandbox, in the build file); keys — under tools.: the page
// lives in the host app's origin next to other tools ──
const LS = {
    get(k, d = null) {
        try {
            let v = localStorage.getItem(`tools.${k}`);
            // keys from before the rename (plan.X) — moved on the first read, the person's settings are not lost
            if (v == null && (v = localStorage.getItem(k)) != null) { if (!/^[[{"\dtfn-]/.test(v)) v = JSON.stringify(v); localStorage.setItem(`tools.${k}`, v); localStorage.removeItem(k); }
            return v == null ? d : JSON.parse(v);
        } catch { return d; }
    },
    set(k, v) { try { localStorage.setItem(`tools.${k}`, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(`tools.${k}`); localStorage.removeItem(k); } catch {} },
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ── view filters in the address: ?who=<person>&show=<owner|active|week>&hide=<track,…>; "Done" — also plan and via;
// the Gantt — zoom, "All plans" — collapse (route.mjs zoomOf, collapseOf) ──
// a link and a saved view open with the same filters; they are read once per page life, then they live in state
const URL_FILTERS = ["who", "show", "plan", "via"];
function readFilters(state) {
    state.filter ??= {}; state.hidden ??= new Set();
    if (state.urlRead || typeof location === "undefined") return;
    state.urlRead = true;
    const q = new URLSearchParams(location.search);
    for (const k of URL_FILTERS) if (q.get(k)) state.filter[k] = q.get(k);
    for (const t of (q.get("hide") ?? "").split(",").filter(Boolean)) state.hidden.add(t);
}
function writeFilters(state) {
    if (typeof location === "undefined" || !location.protocol.startsWith("http")) return;
    const q = new URLSearchParams(location.search);
    const set = (k, v) => (v ? q.set(k, v) : q.delete(k));
    for (const k of URL_FILTERS) set(k, state.filter?.[k]);
    set("hide", [...(state.hidden ?? [])].join(","));
    // Gantt zoom: written when it is not the default or was set explicitly (the address or a click); pages without a zoom drop the parameter
    set("zoom", state.zoom && (state.zoomSet || state.zoom !== "day") ? state.zoom : null);
    // collapsed plans ("All plans" only: groupKeys — the plans of its canvas; other pages drop the parameter)
    set("collapse", state.groupKeys && state.collapsed ? collapseParam(state.collapsed, state.groupKeys) : null);
    const qs = q.toString();
    history.replaceState(history.state, "", location.pathname + (qs ? `?${qs}` : "") + location.hash);
}

// ── rail icons: SVG outlines (font glyphs are drawn differently on different systems, or not at all) ──
const ICON = {
    hanging: "M5 17V3M5 4h9l-2 3 2 3H5",
    plans: "M4 5h12M4 10h12M4 15h8",
    people: "M10 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 17c0-3.3 2.7-5 6-5s6 1.7 6 5",
    views: "M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7z",
    done: "M4 10.5l4 4 8-9",
    feed: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 6.5V10l2.5 2",
    areas: "M3.5 3.5h5v5h-5zM11.5 3.5h5v5h-5zM3.5 11.5h5v5h-5zM11.5 11.5h5v5h-5z",
    links: "M3 4.5h6v11h8",
    pin: "M7.5 3h5l-.8 5 2.8 3H5.5l2.8-3zM10 11v6",
    questions: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM7.8 8a2.2 2.2 0 1 1 3 2c-.6.3-.8.7-.8 1.3v.4M10 14.2v.1",
    pilots: "M8 3h4M8.8 3v5L4.5 15.2A1.2 1.2 0 0 0 5.5 17h9a1.2 1.2 0 0 0 1-1.8L11.2 8V3M6.5 12.5h7",
    goals: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    boards: "M3.5 3.5h4v13h-4zM8 3.5h4v9H8zM12.5 3.5h4v6h-4z",
};
const icon = (k) => { const g = s("svg", { width: 20, height: 20, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" }); g.append(s("path", { d: ICON[k] })); return g; };

// ── rail sections: { id, title, count(view) → { n, cls, title } | null, body(view, state, ctx) → node }. A new section — a new line here ──
const pill = (n, cls, title) => (n ? h("span", { class: `pill ${cls}`, title }, String(n)) : null);
// "hanging" counters: yellow — only "waits for a decision" (the same color as the outline and the "waits for a decision" badge on the Gantt); the rest of what hangs —
// as a neutral number with a breakdown in the tooltip. Red on the page means a violation — the counters are not painted with it
const KIND_SHORT = { owner: T("waits for a decision"), pilot: T("pilots"), external: T("waits for something external"), observe: T("deployed"), check: T("waits for a check"), stale: T("stale"), late: T("late") };
const kindsOf = (plans) => { const k = {}; for (const p of plans) if (!p.closed) for (const [x, n] of Object.entries(p.kinds ?? {})) k[x] = (k[x] ?? 0) + n; return k; };
const kindsText = (k) => Object.entries(KIND_SHORT).filter(([x]) => k[x]).map(([x, t]) => `${t} ${k[x]}`).join(" · ");
const hangPills = (k) => { const rest = Object.entries(k).reduce((a, [x, n]) => a + (x === "owner" ? 0 : n), 0);
    return [pill(k.owner, "w", `${T("waits for a decision ")}${k.owner}`), pill(rest, "", `${T("also hanging: ")}${kindsText({ ...k, owner: 0 })}`)]; };
const RAIL = [
    { id: "hanging", title: T("Hanging"), body: secHanging, count: (v) => { const k = kindsOf(v.plans ?? []), all = Object.values(k).reduce((a, n) => a + n, 0);
        return all ? { n: k.owner || all, cls: k.owner ? "w" : "", title: `${T("hanging ")}${all}: ${kindsText(k)}` } : null; } },
    { id: "plans", title: T("Plans"), body: secPlans },
    { id: "people", title: T("People"), when: (v) => (v.people ?? []).length > 0, body: secPeople },
    { id: "areas", title: T("Areas"), body: secAreas },
    { id: "views", title: T("Views"), body: secViews },
    { id: "questions", title: T("Questions"), body: secQuestions, count: (v) => { const n = (v.plans ?? []).reduce((a, p) => a + (p.closed ? 0 : p.questions ?? 0), 0); return n ? { n, cls: "w", title: `${T("open questions ")}${n}` } : null; } },
    { id: "pilots", title: T("Pilots"), body: secPilots, count: (v) => { const n = (v.plans ?? []).reduce((a, p) => a + (p.closed ? 0 : p.pilots ?? 0), 0); return n ? { n, cls: "", title: `${T("open pilots ")}${n}` } : null; } },
    // a goal is not a plan's but above plans: the number of active goals is known only on the goals page itself (other views do not carry it);
    // goal states: active — set and paused (reached and cancelled are not counted)
    { id: "goals", title: T("Goals"), body: secGoals, count: (v) => { const n = v.kind === "outcomes" ? (v.rows ?? []).filter((r) => r.state === "set" || r.state === "paused").length : 0; return n ? { n, cls: "", title: `${T("set and paused: ")}${n}` } : null; } },
    { id: "boards", title: T("Boards"), body: (view) => h("div", {}, navLink(view, "/boards", false, [tt(T("All boards"), T("kanban boards of the spaces"))])) },
    { id: "feed", title: T("Feed"), body: secFeed },
    { id: "done", title: T("Done"), body: secDone },
];
const navLink = (view, path, cur, kids, title) => h("a", { class: `ni${cur ? " on" : ""}`, href: `${B(view)}${path}`, title }, ...kids);
const tt = (title, sub) => h("span", { class: "tt" }, h("b", {}, title), sub ? h("small", {}, sub) : null);

function secHanging(view) {
    const box = h("div");
    box.append(navLink(view, "/", view.kind === "me", [tt(T("For me"), T("waits for my decision · my stages"))]));
    box.append(navLink(view, "/hanging", view.kind === "hanging", [tt(T("Everything hanging"), T("across all plans")), ...hangPills(kindsOf(view.plans ?? []))]));
    // on "Hanging" itself — its groups; on the others — by plan
    if (view.kind === "hanging") {
        for (const [k, title] of HANG_KINDS) {
            const n = (view.rows ?? []).filter((r) => r.kind === k).length;
            if (n) box.append(h("a", { class: "ni ni-sub", href: `#k-${k}` }, tt(title), pill(n, k === "owner" ? "w" : "", title)));
        }
    } else for (const p of (view.plans ?? []).filter((p) => p.hanging && !p.closed))
        box.append(navLink(view, `/p/${encodeURIComponent(p.name)}`, view.plan === p.name, [tt(p.title, p.name), ...hangPills(p.kinds ?? {})], p.title));
    return box;
}
function secPlans(view, state, ctx) {
    const plans = view.plans ?? [];
    const box = h("div");
    const list = h("div");
    const search = h("input", { class: "q", type: "search", placeholder: T("search: title or id"), "data-keep": "search", value: state.q ?? "" });
    const grp = LS.get("plan.grp", { closed: true });
    // the set for "show together" (/all?plans=…): checkboxes at open plans; on the set's page — the set itself (view.subset)
    const sel = (state.sel ??= new Set(view.subset ?? []));
    const subsetHref = () => `/all?plans=${encodeURIComponent([...sel].join(","))}`;
    const fill = () => {
        const q = (state.q ?? "").trim().toLowerCase();
        const hit = (p) => !q || p.name.toLowerCase().includes(q) || (p.title ?? "").toLowerCase().includes(q);
        const link = (p, sub) => navLink(view, `/p/${encodeURIComponent(p.name)}`, view.plan === p.name,
            [sub ? h("span", { class: "tw" }, "└") : null, tt(p.title, p.name), pill(p.gaps, "g", `${T("no context: ")}${p.gaps} (aiplan check)`), ...hangPills(p.kinds ?? {})], p.title);
        // the checkbox — next to the link, not inside it (a click on the checkbox does not open the plan); a closed plan has no checkbox — it is not in "All plans"
        const row = (p, sub) => p.closed ? link(p, sub) : h("div", { class: "nr" },
            h("input", { type: "checkbox", class: "ck", title: T("show together with the other checked plans"), "data-plan": p.name, checked: sel.has(p.name) ? "" : null,
                onchange: (ev) => { if (ev.target.checked) sel.add(p.name); else sel.delete(p.name); fill(); } }), link(p, sub));
        const open = plans.filter((p) => !p.closed);
        const names = new Set(open.map((p) => p.name));
        const draftsOf = (n) => open.filter((d) => d.draft_of === n);
        // a draft — under its plan; a draft without a visible open plan — as a separate group
        const top = (f) => open.filter((p) => !p.draft_of && !p.mirror && f(p));
        // parked (aiplan park) — its own group: not urgent, not hanging
        const groups = [
            [T("mine"), "mine", top((p) => p.owner && !p.parked)],
            [T("shared"), "shared", top((p) => !p.owner && !p.parked)],
            [T("parked"), "parked", top((p) => p.parked)],
            [T("drafts"), "drafts", open.filter((p) => p.draft_of && !names.has(p.draft_of))],
            [T("mirrors"), "mirrors", open.filter((p) => p.mirror && !p.draft_of)],
            [T("closed"), "closed", plans.filter((p) => p.closed)],
        ];
        const out = [navLink(view, "/all", view.plan === "/all" && !view.subset, [tt(T("All plans"), T("in one Gantt"))])];
        if (sel.size) out.push(h("div", { class: "nr sel" }, navLink(view, subsetHref(), view.plan === "/all" && !!view.subset && [...sel].sort().join() === [...view.subset].sort().join(),
            [tt(`${T("Show together (")}${sel.size})`, T("the checked plans in one Gantt"))], [...sel].join(", ")),
            h("button", { class: "x", type: "button", title: T("clear the checks"), onclick: () => { sel.clear(); fill(); } }, "×")));
        for (const [k, title, ps] of groups) {
            const rows = ps.flatMap((p) => { const ds = draftsOf(p.name).filter(hit); return hit(p) || ds.length ? [row(p), ...ds.map((d) => row(d, true))] : []; });
            if (!rows.length) continue;
            const shut = !q && !!grp[k];
            out.push(h("div", { class: "ng", onclick: () => { grp[k] = !shut; LS.set("plan.grp", grp); fill(); } }, h("span", { class: "tw" }, shut ? "▸" : "▾"), title, h("small", {}, String(ps.length))));
            if (!shut) out.push(...rows);
        }
        if (out.length === 1 && q) out.push(h("div", { class: "empty" }, T("nothing found")));
        list.replaceChildren(...out);
    };
    search.oninput = () => { state.q = search.value; fill(); };
    fill();
    box.append(search, list);
    return box;
}
function secPeople(view) {
    const box = h("div");
    const people = view.people ?? [];
    // counters across all open plans: [in progress, waits for a decision, stale]
    const sum = {};
    for (const p of view.plans ?? []) for (const [k, c] of Object.entries(p.who ?? {})) { const a = (sum[k] ??= [0, 0, 0]); c.forEach((n, i) => (a[i] += n)); }
    const cur = view.plan === "/all" ? new URLSearchParams(location.search).get("who") : null;
    const row = (p, sub) => {
        const c = sum[p.key] ?? [0, 0, 0];
        const on = cur === p.key;
        return h("a", { class: `ni${sub ? " ni-sub" : ""}${on ? " on" : ""}`, href: `${B(view)}/all${on ? "" : `?who=${encodeURIComponent(p.key)}`}`, title: on ? T("remove the filter") : `${T("stages of ")}${personLabel(p)}${T(" across all plans")}` },
            sub ? h("span", { class: "tw" }, "└") : null, h("i", { class: "who-dot", style: `background:${p.color}` }), tt(personLabel(p), p.key),
            pill(c[0], "a", T("in progress")), pill(c[1], "w", T("waits for a decision")), pill(c[2], "s", T("stale: in progress with no events for 5+ working days")));
    };
    // agents — under their person (kind = agent, owner_key); while the fields are missing — all in one list
    const agentsOf = (k) => people.filter((a) => a.kind === "agent" && a.owner_key === k);
    const nested = (p) => p.kind === "agent" && p.owner_key && people.some((o) => o.key === p.owner_key);
    box.append(h("div", { class: "hint" }, ...[["a", T("in progress")], ["w", T("waits for a decision")], ["s", T("stale")]].map(([c, t]) => h("span", {}, pill("N", c), ` ${t}`))));
    for (const p of people.filter((x) => !nested(x))) box.append(row(p), ...agentsOf(p.key).map((a) => row(a, true)));
    return box;
}
// "Areas": open plans by program area (plans.area, set by the owner: aiplan area); a named area's heading opens the area screen
// (/all?area=<name> — the area's plans in one Gantt); without an area — "other", last, no screen
function secAreas(view) {
    const box = h("div");
    const open = (view.plans ?? []).filter((p) => !p.closed && !p.draft_of);
    const by = new Map();
    for (const p of open) { const k = p.area ?? ""; (by.get(k) ?? by.set(k, []).get(k)).push(p); }
    const keys = [...by.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, "en"));
    if (by.has("")) keys.push("");
    if (!keys.length) box.append(h("div", { class: "empty" }, T("no open plans")));
    for (const k of keys) {
        const ps = by.get(k), on = !!k && view.plan === "/all" && view.area === k;
        box.append(k
            ? h("a", { class: `ng na${on ? " on" : ""}`, "data-area": k, href: `${B(view)}/all?area=${encodeURIComponent(k)}`, title: T("all plans of this area in one Gantt") }, k, h("small", {}, String(ps.length)))
            : h("div", { class: "ng na", "data-area": "-" }, T("other"), h("small", {}, String(ps.length))));
        for (const p of ps) box.append(navLink(view, `/p/${encodeURIComponent(p.name)}`, view.plan === p.name, [tt(p.title, p.name), ...hangPills(p.kinds ?? {})], p.title));
    }
    if (!by.has("") || keys.length > 1) return box;
    box.append(h("div", { class: "hint" }, T("no areas set: the plan owner — aiplan area \"<area>\"")));
    return box;
}
function secViews(view, state, ctx) {
    const box = h("div");
    const views = LS.get("plan.views", []);
    const fill = () => {
        const here = location.pathname + location.search; // filters are written to the address — the view is saved as a link
        box.replaceChildren(h("button", { class: "add", onclick: () => {
            const name = [view.title, ...ctx.describe()].join(" · ");
            if (!views.some((v) => v.href === here)) { views.push({ name, href: here }); LS.set("plan.views", views); }
            fill();
        } }, T("＋ save the current view")));
        if (!views.length) box.append(h("div", { class: "empty" }, T("no saved views: set the filters (who · show · tracks) and save")));
        for (const [n, v] of views.entries()) {
            // ✎ — rename in place: Enter or leaving the field — save (empty — no change), Esc — cancel; what was typed survives a redraw
            // by polling (state.vdraft, a field with data-keep — mount moves the focus and the selection)
            if (state.vedit === n) {
                const inp = h("input", { class: "q vname", "data-keep": "vname", value: state.vdraft ?? v.name, maxlength: "120", "aria-label": T("view name") });
                const done = (save) => {
                    if (state.vedit !== n) return;
                    const t = inp.value.trim();
                    if (save && t) { views[n] = { ...views[n], name: t }; LS.set("plan.views", views); }
                    state.vedit = undefined; state.vdraft = undefined; fill();
                };
                inp.addEventListener("input", () => { state.vdraft = inp.value; });
                inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); done(true); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } });
                // a field removed by a redraw (polling) is not the person leaving it: the edit goes on in the new field
                inp.addEventListener("blur", () => { if (inp.isConnected) done(true); });
                box.append(h("div", { class: "ni vedit" }, inp));
                if (state.vfocus) { state.vfocus = false; setTimeout(() => { inp.focus(); inp.select(); }, 0); }
                continue;
            }
            box.append(h("a", { class: `ni${v.href === here ? " on" : ""}`, href: v.href, title: v.href }, tt(v.name),
                h("span", { class: "x", title: T("rename the view"), "data-act": "rename", onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); state.vedit = n; state.vdraft = undefined; state.vfocus = true; fill(); } }, "✎"),
                h("span", { class: "x", title: T("delete the view"), "data-act": "remove", onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); if (state.vedit !== undefined) state.vedit = undefined; views.splice(n, 1); LS.set("plan.views", views); fill(); } }, "×")));
        }
    };
    fill();
    return box;
}
// "Questions": all open, addressed to me, by plans with open questions
function secQuestions(view) {
    const box = h("div"), cur = view.kind === "questions" ? view.filter ?? {} : null;
    const n = (view.plans ?? []).reduce((a, p) => a + (p.closed ? 0 : p.questions ?? 0), 0);
    box.append(navLink(view, "/questions", cur && !cur.plan && !cur.mine && !cur.to && !cur.who, [tt(T("All questions"), T("open, answered and dropped")), pill(n, "w", `${T("open ")}${n}`)]));
    box.append(navLink(view, "/questions?mine=1", !!cur?.mine, [tt(T("To me"), T("addressed to me"))]));
    for (const p of (view.plans ?? []).filter((p) => p.questions && !p.closed))
        box.append(navLink(view, `/questions?plan=${encodeURIComponent(p.name)}`, cur?.plan === p.name, [tt(p.title, p.name), pill(p.questions, "w", `${T("open ")}${p.questions}`)], p.title));
    return box;
}
// "Pilots": open, closed, by plans with open pilots
function secPilots(view, state) {
    const box = h("div"), cur = view.kind === "pilots" ? view.filter ?? {} : null;
    const n = (view.plans ?? []).reduce((a, p) => a + (p.closed ? 0 : p.pilots ?? 0), 0);
    // the tab is the one visible on the page: the view always asks for state=all (route), the screen picks the tab itself
    // (a note at renderPilots, otherwise the address/anchor through pTabFrom) — view.filter.state does not fit for the mark
    const tab = cur ? (state?.ptab ?? pTabFrom(view.rows ?? [])) : null;
    box.append(navLink(view, "/pilots", cur && !cur.plan && tab !== "closed", [tt(T("All pilots"), T("open, by the nearest check")), pill(n, "", `${T("open ")}${n}`)]));
    box.append(navLink(view, "/pilots?state=closed", tab === "closed", [tt(T("Closed"), T("accepted, rolled back, extended"))]));
    for (const p of (view.plans ?? []).filter((p) => p.pilots && !p.closed))
        box.append(navLink(view, `/pilots?plan=${encodeURIComponent(p.name)}`, cur?.plan === p.name, [tt(p.title, p.name), pill(p.pilots, "", `${T("open ")}${p.pilots}`)], p.title));
    return box;
}
// "Goals" (goal states): by state — set (the default), paused, reached, cancelled; there are no goals
// by plan — they are above plans, there is no selection by plan
function secGoals(view, state) {
    const box = h("div"), cur = view.kind === "outcomes" ? view.filter ?? {} : null;
    // the tab is the one visible on the page: the view always asks for state=all (route), the screen picks the tab itself (gTabFrom, as for pilots)
    const tab = cur ? (state?.gtab ?? gTabFrom(view.rows ?? [])) : null;
    const cnt = { set: 0, paused: 0, reached: 0, cancelled: 0 };
    if (view.kind === "outcomes") for (const r of view.rows ?? []) cnt[r.state === "paused" || r.state === "reached" || r.state === "cancelled" ? r.state : "set"]++;
    const n = cnt.set + cnt.paused;
    box.append(navLink(view, "/goals", cur && tab === "set", [tt(T("All goals"), T("set, by number")), n ? pill(n, "", `${T("set and paused ")}${n}`) : null]));
    box.append(navLink(view, "/goals?state=paused", tab === "paused", [tt(T("Paused"), T("measures go on, the goal does not hang")), cnt.paused ? pill(cnt.paused, "", `${T("paused ")}${cnt.paused}`) : null]));
    box.append(navLink(view, "/goals?state=reached", tab === "reached", [tt(T("Reached"), T("marked with a date and a reason"))]));
    box.append(navLink(view, "/goals?state=cancelled", tab === "cancelled", [tt(T("Cancelled"), T("no longer needed — with a reason"))]));
    return box;
}
// "Feed": the entry and quick selections by who writes; on the feed itself — the current one is marked
function secFeed(view) {
    const box = h("div");
    const cur = view.kind === "feed" ? view.filter ?? {} : null;
    const only = (via) => cur && cur.via === via && !cur.plan && !cur.who && !cur.ev && !cur.kind;
    box.append(navLink(view, "/feed", cur && !cur.via && !cur.plan && !cur.who && !cur.ev && !cur.kind, [tt(T("Whole feed"), T("events, log entries and «parked» of all plans"))]));
    for (const [v, t] of [["human", T("People")], ["agent", T("Agents")], ["ui", T("From the page")], ["cli", T("From the cli")], ["legacy", T("Before the move")]])
        box.append(navLink(view, `/feed?via=${v}`, only(v), [tt(t)]));
    return box;
}
function secDone(view) {
    const box = h("div");
    const today = toDate(view.today);
    for (const [n, label] of [[7, T("for a week")], [14, T("for 2 weeks")], [31, T("for a month")]]) {
        const since = new Date(+today - (n - 1) * DAY).toISOString().slice(0, 10);
        box.append(navLink(view, `/done?since=${since}`, view.kind === "done" && view.since === since, [tt(`${T("Done ")}${label}`, `${T("since ")}${fmtS(since)}`)]));
    }
    return box;
}
const HANG_KINDS = [
    ["owner", T("Waits for a decision"), T("my decision is needed to move on")],
    ["pilot", T("Pilots"), T("open pilots: the nearest check on top, an overdue one highlighted")],
    ["external", T("Waits for something external"), T("a queue, another person, a date — not my decision")],
    ["observe", T("Deployed, not closed"), T("observation: close with a measured effect")],
    // acceptance (010): a reported stage — the work is over, what hangs is the check (the core puts the row before the late ones)
    ["check", T("Reported, waits for a check"), T("the work is reported: the checker accepts it with an evidence or sends it back to work")],
    ["stale", T("Stale"), T("in progress, no events for 5+ working days")],
    ["late", T("Late"), T("the planned end by the baseline has passed, or the «remaining» date has passed, and there are no writes on the stage after it")],
];

// ── a popup under a button ("?", "⋯", "tracks"): one is open per page (state.pop) and it survives a redraw;
// a click elsewhere and Esc close it ──
function popBtn(state, key, label, content, title) {
    const wrap = h("span", { class: "popw" });
    const btn = h("button", { class: "tb", title }, label);
    const show = () => { btn.classList.add("on"); wrap.append(h("div", { class: "pop", onclick: (ev) => ev.stopPropagation() }, content())); };
    btn.onclick = (ev) => { ev.stopPropagation(); const was = state.pop === key; closePops(state); if (!was) { state.pop = key; show(); } };
    wrap.append(btn);
    if (state.pop === key) show();
    return wrap;
}
function closePops(state) {
    state.pop = null;
    for (const w of document.querySelectorAll(".pg .popw")) { w.querySelector(".pop")?.remove(); w.firstChild.classList.remove("on"); }
}

// ── frame: section rail · section panel · work area · stage panel on the right ──
// page(view, state, { describe }) → { root, work, stage }; describe() — labels of the current filters for the saved view's name.
// Without a list of plans (build file) — only the work area.
function page(view, state, ctx = {}) {
    const root = h("div", { class: `pg${state.linksHover ? " links-hover" : ""}` }, h("style", {}, CSS + GANTT_CSS + PANEL_CSS + LISTS_CSS + BOARDS_CSS));
    const work = h("div", { class: "wk" });
    const stage = h("aside", { class: "side", "data-keep": "panel" });
    ctx.describe ??= () => [];
    if (view.plans) {
        const wide = typeof innerWidth === "undefined" || innerWidth >= 1200;
        let sec = LS.get("plan.sec", "plans"), shown = LS.get("plan.secOpen", wide);
        const sections = RAIL.filter((r) => !r.when || r.when(view));
        if (!sections.some((r) => r.id === sec)) sec = "plans";
        const rail = h("nav", { class: "rail" });
        const sp = h("div", { class: "sp" });
        const body = h("div", { class: "spb", "data-keep": "sec" });
        const head = h("div", { class: "sph" });
        const rz = h("div", { class: "rz", title: T("panel width — drag with the mouse") });
        sp.style.width = `${clamp(LS.get("plan.secW", 260), 200, 420)}px`;
        const fill = () => {
            const r = sections.find((x) => x.id === sec);
            sp.classList.toggle("shut", !shown || !!state.secAuto);
            for (const b of rail.children) b.classList.toggle("on", shown && !state.secAuto && b.dataset.sec === sec);
            head.replaceChildren(r.title);
            body.replaceChildren(r.body(view, state, ctx));
            state.layout?.();
        };
        for (const r of sections) {
            const c = r.count?.(view), n = c?.n;
            rail.append(h("button", { class: "ri", "data-sec": r.id, title: c ? `${r.title} · ${c.title}` : r.title, onclick: () => {
                // collapsed while the stage panel is open — a click on the icon opens it (the person's choice beats the room for bars)
                if (state.secAuto) { state.secAuto = false; sec = r.id; shown = true; }
                else if (shown && sec === r.id) shown = false; else { sec = r.id; shown = true; }
                LS.set("plan.sec", sec); LS.set("plan.secOpen", shown); fill();
            } }, icon(r.id), n ? h("span", { class: `rn ${c.cls}` }, n > 99 ? "99+" : String(n)) : null));
        }
        drag(rz, (dx, w0) => { const w = clamp(w0 + dx, 200, 420); sp.style.width = `${w}px`; state.layout?.(); return w; }, () => sp.offsetWidth, (w) => LS.set("plan.secW", w));
        // the stage panel collapses the section panel while the bars would otherwise lack room (like VS Code); the choice is not saved
        state.secShown = () => shown && !state.secAuto;
        state.secWidth = () => (shown ? parseFloat(sp.style.width) || 0 : 0); // the person's choice, without the temporary collapse
        state.secHide = (on) => { if (!!state.secAuto !== on) { state.secAuto = on; fill(); } };
        sp.append(head, body, rz);
        root.append(rail, sp);
        fill();
    }
    root.append(work, h("div", { class: "dim", onclick: () => state.closeStage?.() }), stage);
    if (!state.popHooked && typeof addEventListener !== "undefined") {
        state.popHooked = true;
        addEventListener("click", () => { if (state.pop) closePops(state); });
        // Esc: first the menu, then the full-screen stage panel (back to docked), then the panel itself
        addEventListener("keydown", (ev) => { if (ev.key !== "Escape") return; if (state.pop) closePops(state); else if (state.stageFull) state.setStageFull?.(false); else state.closeStage?.(); });
    }
    return { root, work, stage };
}
// dragging an edge: move(dx, w0) → the new width; start() — the width at the start; end(w) — save
function drag(handle, move, start, end) {
    handle.onmousedown = (ev) => {
        ev.preventDefault();
        const x0 = ev.clientX, w0 = start();
        let w = w0;
        document.body.classList.add("plan-drag");
        const mm = (e) => { w = move(e.clientX - x0, w0); };
        const mu = () => { removeEventListener("mousemove", mm); removeEventListener("mouseup", mu); document.body.classList.remove("plan-drag"); end(w); };
        addEventListener("mousemove", mm); addEventListener("mouseup", mu);
    };
}

const CSS = `
.pg{--bg:#0b1220;--text:#e2e8f0;--accent:#60a5fa;--warn:#fbbf24;
  /* theme (D6): a host sets --bg, --text, --accent, --warn (and may set --panel, --line, --muted, --hi); the rest derives from them */
  --hi:var(--text);--panel:color-mix(in srgb,var(--text) 4%,var(--bg));--line:color-mix(in srgb,var(--text) 11%,var(--bg));
  --muted:color-mix(in srgb,var(--text) 66%,var(--bg));--rail:color-mix(in srgb,var(--bg) 85%,#000);--side:color-mix(in srgb,var(--text) 2%,var(--bg));
  --line2:color-mix(in srgb,var(--text) 22%,var(--bg));--dim:color-mix(in srgb,var(--text) 31%,var(--bg));--faint:color-mix(in srgb,var(--text) 46%,var(--bg));
  --soft:color-mix(in srgb,var(--text) 91%,var(--bg));--sel:color-mix(in srgb,var(--accent) 12%,var(--bg));--sel2:color-mix(in srgb,var(--accent) 16%,var(--bg));
  --sel3:color-mix(in srgb,var(--accent) 22%,var(--bg));--sel4:color-mix(in srgb,var(--accent) 30%,var(--bg));
  font:14px/1.35 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--text);background:var(--bg);
  height:100vh;box-sizing:border-box;display:flex;position:relative;overflow:hidden}
.pg .rail{flex:0 0 44px;box-sizing:border-box;background:var(--rail);border-right:1px solid var(--line);display:flex;flex-direction:column;align-items:center;padding-top:8px;gap:4px}
.pg .rail .ri{position:relative;width:36px;height:36px;border:0;background:none;color:var(--muted);border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
.pg .rail .ri:hover{color:var(--hi);background:var(--panel)} .pg .rail .ri.on{color:var(--hi);background:var(--sel);box-shadow:inset 2px 0 0 #60a5fa}
.pg .rail .rn{position:absolute;top:0;right:-2px;background:var(--dim);color:var(--text);border-radius:999px;font-size:9.5px;line-height:14px;padding:0 4px;font-weight:700}
.pg .sp{flex:0 0 auto;position:relative;box-sizing:border-box;background:var(--side);border-right:1px solid var(--line);display:flex;flex-direction:column;min-width:0}
.pg .sp.shut{display:none}
.pg .sph{padding:12px 14px 8px;font-weight:700;color:var(--muted);font-size:11.5px;text-transform:uppercase;letter-spacing:.07em}
.pg .spb{flex:1 1 auto;overflow:hidden auto;padding-bottom:12px}
.pg .rz{position:absolute;top:0;bottom:0;right:-3px;width:6px;cursor:col-resize;z-index:12} .pg .rz:hover{background:#60a5fa44}
.pg .ni{display:flex;align-items:center;gap:6px;padding:4px 12px 4px 14px;color:var(--soft);text-decoration:none;font-size:13px;min-height:24px}
.pg .ni:hover{background:var(--panel)} .pg .ni.on{background:var(--sel2);color:var(--hi);box-shadow:inset 3px 0 0 #60a5fa}
.pg .ni.ni-sub{padding-left:24px} .pg .ni .tw{color:var(--dim);flex:0 0 auto}
.pg .ni.vedit{padding-right:10px} .pg .ni.vedit .vname{width:100%;margin:0}
.pg .nr{display:flex;align-items:center} .pg .nr>.ni{flex:1 1 auto;min-width:0;padding-left:4px} .pg .nr .ck{margin:0 0 0 10px;flex:0 0 auto;accent-color:#60a5fa}
.pg .nr.sel>.ni{padding-left:14px} .pg .nr .x{background:none;border:0;color:var(--faint);cursor:pointer;padding:0 10px;font-size:14px} .pg .nr .x:hover{color:var(--hi)}
.pg .ni .tt{flex:1 1 auto;min-width:0} .pg .ni .tt b{display:block;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pg .ni .tt small{display:block;color:var(--faint);font:11px ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pg .ni .x{color:var(--faint);padding:0 4px;font-size:15px} .pg .ni .x:hover{color:color-mix(in oklab, #f87171 70%, var(--text))}
.pg .pill{flex:0 0 auto;border-radius:999px;padding:0 6px;font-size:11px;line-height:16px;background:var(--line2);color:var(--text);font-weight:600}
.pg .pill.w,.pg .rail .rn.w{background:var(--warn);color:#111} .pg .pill.a{background:var(--dim)}
.pg .pill.s{background:none;color:var(--soft);box-shadow:inset 0 0 0 1px var(--faint)} .pg .pill.g{background:none;color:var(--faint);box-shadow:inset 0 0 0 1px var(--line2)}
/* pilot state icon: a currentColor circle + a label, colors — classes pst-<state> */
.pg .pst{display:inline-flex;align-items:center;gap:5px;box-sizing:border-box;font-size:11.5px;font-weight:600;line-height:17px;padding:0 8px 0 6px;border-radius:999px;border:1px solid;white-space:nowrap;vertical-align:middle}
.pg .pst .dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex:0 0 auto}
.pg .pst-going{color:color-mix(in oklab, #818cf8 70%, var(--text));border-color:#818cf866;background:#818cf81a} .pg .pst-today{color:var(--warn);border-color:#fbbf2466;background:#fbbf241a}
.pg .pst-late{color:color-mix(in oklab, #f87171 70%, var(--text));border-color:#f8717166;background:#f871711a} .pg .pst-waiting{color:color-mix(in oklab, #fb923c 70%, var(--text));border-color:#fb923c66;background:#fb923c1a}
.pg .pst-paused{color:color-mix(in oklab, #93c5fd 70%, var(--text));border-color:#93c5fd66;background:#93c5fd1a} .pg .pst-accepted{color:color-mix(in oklab, #4ade80 70%, var(--text));border-color:#4ade8066;background:#4ade801a}
.pg .pst-rolled_back{color:color-mix(in oklab, #c96f6f 70%, var(--text));border-color:#c96f6f66;background:#c96f6f1a} .pg .pst-extended,.pg .pst-reopened{color:var(--muted);border-color:color-mix(in srgb, var(--muted) 40%, transparent);background:color-mix(in srgb, var(--muted) 10%, transparent)}
.pg .lrow .bd .pst{font-size:10.5px;line-height:15px;padding:0 6px 0 5px}
.pg .plg{display:grid;gap:6px;min-width:320px} .pg .plg > div{display:flex;align-items:center;gap:8px} .pg .plg .m{color:var(--muted);font-size:12px}
.pg .ng{display:flex;align-items:center;gap:6px;padding:10px 14px 3px;color:var(--faint);font-size:11px;text-transform:uppercase;letter-spacing:.06em;cursor:pointer;user-select:none}
.pg .ng small{margin-left:auto;font-size:11px} .pg .ng:hover{color:var(--muted)} .pg .ng.na{cursor:default;color:var(--muted)} .pg a.ng.na{cursor:pointer;text-decoration:none} .pg a.ng.na:hover,.pg a.ng.na.on{color:var(--hi)}
.pg .q{display:block;margin:0 12px 6px;width:calc(100% - 24px);box-sizing:border-box;background:var(--panel);border:1px solid var(--line2);border-radius:6px;color:var(--text);padding:5px 8px;font:inherit;font-size:12.5px}
.pg .hint{color:var(--muted);font-size:11.5px;padding:0 14px 8px;line-height:20px;display:flex;flex-wrap:wrap;gap:2px 10px} .pg .hint span{white-space:nowrap} .pg .empty{color:var(--muted);font-size:12px;padding:6px 14px}
.pg .add{display:block;margin:0 12px 8px;width:calc(100% - 24px);background:none;border:1px dashed var(--dim);color:var(--soft);border-radius:6px;padding:5px 8px;cursor:pointer;font:inherit;font-size:12.5px;text-align:left}
.pg .add:hover{border-color:var(--muted);color:var(--hi)}
.pg .wk{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;padding:12px 18px}
.pg .wk > *{flex:0 0 auto}
.pg .dim{display:none}
body.plan-drag{cursor:col-resize;user-select:none}
.pg .who-dot{display:inline-block;width:10px;height:10px;border-radius:50%;flex:0 0 10px}
.pg h1{font-size:18px;margin:0;color:var(--hi);font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:0 1 auto}
.pg .top{display:flex;align-items:center;gap:10px;min-height:30px;margin-bottom:8px;white-space:nowrap}
.pg .top .pidw{display:inline-flex;align-items:center;gap:6px} .pg .top .pidw .cp{padding:1px 6px}
.pg .top > *{flex:0 0 auto} .pg .top > h1{flex:0 1 auto} .pg .fill{flex:1 1 auto !important}
.pg .top .m{color:var(--muted);font-size:12.5px;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:0 1 auto}
.pg .goal{font-size:12.5px;font-weight:600} .pg .goal.ok{color:color-mix(in oklab, #4ade80 70%, var(--text))} .pg .goal.bad{color:color-mix(in oklab, #f87171 70%, var(--text))}
.pg .tb{background:var(--sel);border:1px solid var(--line2);color:var(--soft);border-radius:6px;padding:3px 9px;font:inherit;font-size:12.5px;cursor:pointer;white-space:nowrap}
.pg .tb:hover,.pg .tb.on{color:var(--hi);border-color:var(--faint)} .pg .tb.miss{color:color-mix(in oklab, #fca5a5 70%, var(--text))}
.pg .popw{position:relative;display:inline-block}
.pg .pop{position:absolute;top:calc(100% + 6px);right:0;z-index:20;background:var(--side);border:1px solid var(--line2);border-radius:8px;box-shadow:0 12px 32px #000a;padding:8px;white-space:normal}
.pg .ctl .pop{left:0;right:auto}
.pg .mi{display:block;width:100%;text-align:left;background:none;border:0;color:var(--text);padding:6px 10px;border-radius:6px;cursor:pointer;font:inherit;font-size:13px;white-space:nowrap}
.pg .mi:hover{background:var(--panel)} .pg .mi.ok{color:color-mix(in oklab, #4ade80 70%, var(--text))}
.pg .mi.area{cursor:default;border-top:1px solid var(--line);border-radius:0;margin-top:4px;color:var(--muted)} .pg .mi.area:hover{background:none} .pg .mi.area b{color:var(--hi);font-weight:600} .pg .mi.area a{text-decoration:none} .pg .mi.area a:hover b{text-decoration:underline}
.pg .aboutbox{margin:0 0 10px;padding:10px 12px;background:var(--panel);border:1px solid var(--line);border-radius:8px;color:var(--soft);font-size:13.5px;line-height:1.45;max-height:40vh;overflow:auto}
.pg .aboutbox[hidden]{display:none} .pg .aboutbox a{color:color-mix(in oklab, #93c5fd 70%, var(--text))} .pg .aboutbox .m{color:var(--muted);font-size:12.5px;margin-top:6px} .pg .aboutbox .closed-why{color:var(--muted);margin-bottom:6px}
/* "program state" in the about box (ui/gantt.js programState): blocks of rows — mark, stage/pilot/question link, dates; incidental — folded */
.pg .aboutbox .progstate{margin-top:10px;padding-top:8px;border-top:1px solid var(--line)} .pg .aboutbox .psh{color:var(--hi);font-weight:600;margin-bottom:4px}
.pg .aboutbox .psb{margin:6px 0} .pg .aboutbox .psb .fh,.pg .aboutbox .psb > summary{color:var(--muted);font-size:12.5px;margin-bottom:2px;cursor:default} .pg .aboutbox .psb > summary{cursor:pointer}
.pg .aboutbox .psr{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;padding:2px 0;font-size:13px}
.pg .aboutbox .psr .mk{flex:0 0 14px;text-align:center;color:var(--muted)} .pg .aboutbox .psr .mk.q{color:var(--warn)} .pg .aboutbox .psr .pst{padding:0 6px 0 5px;font-size:11px;line-height:15px}
/* pilot/question rows of the program state: the title on the first line, the id (P-n / Q-n) on the second under it */
.pg .aboutbox .psr a.pt2{display:flex;flex-direction:column;align-items:flex-start;min-width:0} .pg .aboutbox .psr a.pt2 code{font-size:11px}
.pg .aboutbox .psr .d{color:var(--muted);font-size:12px} .pg .aboutbox .psr .late{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-weight:600}
.pg .aboutbox .psr .nwc{flex:1 0 100%;padding-left:22px;color:var(--soft);font-size:12.5px} .pg .aboutbox .psb .more{color:var(--muted);font-size:12px;padding-left:22px}
.pg .ctl{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin-bottom:10px;white-space:nowrap;font-size:12.5px;color:var(--muted);min-height:28px}
.pg .ctl label,.pg .ctl .lbl{display:flex;align-items:center;gap:6px}
.pg .ctl select{background:var(--sel);color:var(--text);border:1px solid var(--line2);border-radius:6px;padding:3px 6px;font:inherit;font-size:12.5px;max-width:150px}
.pg .tb.ic{display:flex;align-items:center;padding:2px 6px;color:var(--faint)} .pg .tb.ic.on{color:var(--hi);background:var(--line2)}
.pg .miss{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-style:italic}
.pg .sub{color:var(--muted);font-size:12.5px;margin-bottom:14px}
.pg .chip{border:1px solid var(--line);background:var(--panel);color:var(--text);border-radius:999px;padding:4px 10px;font-size:12.5px;cursor:pointer;user-select:none}
.pg .chip.flt.sel{background:var(--line2);border-color:var(--muted);color:var(--hi)}
.pg .ids{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:2px 0 8px} .pg code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--soft);background:var(--line);border-radius:4px;padding:1px 6px}
.pg .closed{font-size:12px;font-weight:600;background:var(--line2);color:var(--soft);border-radius:999px;padding:1px 8px}
.pg .cp{font:11.5px system-ui,sans-serif;color:var(--muted);background:var(--sel);border:1px solid var(--line2);border-radius:5px;padding:1px 7px;cursor:pointer}
.pg .cp:hover{color:var(--hi);border-color:var(--faint)} .pg .cp.ok{color:color-mix(in oklab, #4ade80 70%, var(--text));border-color:#166534}
`;

// ── live refresh without losing state ──
// mount: a new root instead of the old one; the scroll of elements with data-keep and the focus with selection in an input move to
// the same-named elements of the new root — a redraw with fresh data does not reset where the person reads and what they type
// state.fresh — the first draw of a screen (after a soft navigation the container still holds the previous screen): nothing is moved
function mount(container, root, state = {}) {
    const keep = state.fresh ? new Map() : new Map([...container.querySelectorAll("[data-keep]")].map((el) => [el.dataset.keep, { top: el.scrollTop, left: el.scrollLeft }]));
    const a = typeof document !== "undefined" ? document.activeElement : null;
    const focus = !state.fresh && a?.dataset?.keep && container.contains(a) ? { k: a.dataset.keep, s: a.selectionStart, e: a.selectionEnd } : null;
    container.replaceChildren(root);
    for (const el of root.querySelectorAll("[data-keep]")) { const k = keep.get(el.dataset.keep); if (k) { el.scrollTop = k.top; el.scrollLeft = k.left; } }
    if (focus) { const el = root.querySelector(`[data-keep="${focus.k}"]`); el?.focus(); try { el?.setSelectionRange(focus.s, focus.e); } catch {} }
}
// view → screen by kind; the number of redraws — in data-draws of the document root (by it the regression sees "does not draw without changes")
function drawView(container, v, state) {
    // a permanent link (/ui/s/<uuid> of the shared service's shell): the view — where to go
    if (v.kind === "redirect") { const u = `${B(v)}${v.href}`; if (typeof SHELL !== "undefined" && SHELL.go) SHELL.go(u); else location.replace(u); return; }
    v = boardsTag(v);
    state.fresh = !state.drawn;
    (v.kind === "boards" ? renderBoards : v.kind === "board" ? renderBoard : v.kind === "hanging" ? renderHanging : v.kind === "me" ? renderMe : v.kind === "done" ? renderDone : v.kind === "feed" ? renderFeed : v.kind === "questions" ? renderQuestions : v.kind === "pilots" ? renderPilots : v.kind === "outcomes" ? renderGoals : v.kind === "task-report" ? renderTaskReport : renderGantt)(container, v, state);
    state.drawn = true; state.fresh = false;
    const d = document.documentElement.dataset; d.draws = String(Number(d.draws ?? 0) + 1);
}
// ── the cross-plan parts of the screens, out of the views (plan-view-light) ──
// A view carries only what its screen shows. The people directory, the side panel's list of plans (with the hanging counters) and the load
// across open plans come from GET /api/people, /api/plans-index and /api/load-all (?plans=… — a set on "All plans"): SIDE keeps the last
// copy for the page life (the boot embeds the first copy in a served page: PLAN_SIDE; the shell fetches them with its token), withSide
// merges them into every view before drawing, and the page revalidates them by ETag (the browser answers a 304 from its cache, the copy
// stays the same): after a write from the page, on every sixth view poll and when a hidden tab comes back.
const SIDE = { people: null, plans: null, loadAll: null, loadKey: null, busy: null, polls: 0 };
if (typeof PLAN_SIDE !== "undefined" && PLAN_SIDE) { SIDE.people = PLAN_SIDE.people ?? null; SIDE.plans = PLAN_SIDE.plans ?? null; SIDE.loadAll = PLAN_SIDE.loadAll ?? null; SIDE.loadKey = ""; }
let SIDE_VIEW = null; // the last view given to withSide — its set of plans (or its area) tells which load is wanted
// the load of the "All plans" canvas: a set of plans (?plans=a,b,c) or the area screen (?area=<name>) — the query part of /api/load-all;
// the default screen (all open plans) — empty
const sideLoadKey = (v) => {
    if (!v || v.plan !== "/all") return "";
    if (Array.isArray(v.subset) && v.subset.length) return `plans=${encodeURIComponent(v.subset.join(","))}`;
    return v.area ? `area=${encodeURIComponent(v.area)}` : "";
};
// a view before drawing: the three parts from SIDE (a copy of the object: the view itself stays as it came; without people yet — as is,
// the screen falls back to keys). The load of a set of plans is merged only when it was fetched for this same view
function withSide(v) {
    if (!v || typeof v !== "object") return v;
    const key = sideLoadKey(v), lk = SIDE.loadKey === key;
    const need = (v.people === undefined && SIDE.people) || (v.plans === undefined && SIDE.plans) || (v.loadAll === undefined && SIDE.loadAll && lk);
    if (!need) return v;
    // an array view (the boards list) stays an array: a copy with the same own properties (base included)
    const o = Array.isArray(v) ? Object.assign(v.slice(), v) : { ...v };
    if (o.people === undefined && SIDE.people) o.people = SIDE.people;
    if (o.plans === undefined && SIDE.plans) o.plans = SIDE.plans;
    if (o.loadAll === undefined && SIDE.loadAll && lk) o.loadAll = SIDE.loadAll;
    return o;
}
// one part by its address (PLAN_GET: Bearer in the shell, the plain path in local serve; the browser revalidates it by ETag).
// true — the copy changed (the screen is drawn again)
function sidePart(path, slot, key) {
    if (typeof PLAN_GET !== "function") return Promise.resolve(false);
    return Promise.resolve().then(() => PLAN_GET(path)).then((v) => {
        if (v == null || typeof v !== "object") return false;
        const same = slot === "loadAll" ? SIDE.loadKey === key && JSON.stringify(v) === JSON.stringify(SIDE.loadAll) : JSON.stringify(v) === JSON.stringify(SIDE[slot]);
        SIDE[slot] = v; if (slot === "loadAll") SIDE.loadKey = key;
        return !same;
    }, () => false);
}
// revalidate the three parts for the last view; true — something changed. One revalidation in flight at a time
function sideRefresh() {
    if (SIDE.busy) return SIDE.busy;
    const key = sideLoadKey(SIDE_VIEW);
    SIDE.busy = Promise.all([sidePart("/api/people", "people"), sidePart("/api/plans-index", "plans"),
        sidePart(`/api/load-all${key ? `?${key}` : ""}`, "loadAll", key)]).then((r) => { SIDE.busy = null; return r.some(Boolean); }, () => { SIDE.busy = null; return false; });
    return SIDE.busy;
}
// view polling: fetchText() → JSON text, null (nothing to show) or { failed: HTTP code } (the view was not given: no plan, no access, a failure);
// a refusal on a screen where the view is not drawn yet (the first answer, a soft navigation) — a placeholder instead of the previous view: the address is already new, and a write
// from another screen would go to the wrong place; on a drawn one — the screen keeps the last view and a note says that it could not be refreshed (the read
// repeats in a short while, not at the next period). The same text — we do nothing; while the person has text selected — we do not touch the screen until
// the next poll. A failing read is never silent on a drawn page, a drawing error is not swallowed.
// Period — 10 s, ?poll=<ms> in the page address (at least 300) — for the regression.
// poll.reset() — a soft navigation (ui/shell.js): fetchText already looks at the new view; the screen's state — from scratch, an answer of the previous view
// that arrives later is dropped, the new one is drawn at once (the selection does not wait); until the answer the screen shows the previous view, not emptiness
// state keys that survive a view change: handlers on window are set once and take state by reference
const STATE_HOOKS = ["popHooked", "historyHooked", "hooked", "visHooked", "qHashHooked"];
function live(container, { first, fetchText, base }) {
    const state = {};
    let last = first ? JSON.stringify(first) : "";
    let shown = null; // the last view drawn — drawn again when the cross-plan parts change (withSide)
    const draw = (v) => { if (base != null) v.base = base; shown = v; SIDE_VIEW = v; drawView(container, withSide(v), state); };
    if (first) draw(first);
    const every = Math.max(300, Number(new URLSearchParams(location.search).get("poll")) || 10000);
    // a slow answer does not stack polls on each other: while one is going, the next is skipped; epoch — the view number
    let busy = -1, epoch = 0;
    // a write from the page (state.refresh): gap grows; an answer to a read asked before the write is older than the write and is dropped, the read runs
    // again; again — a refresh came while a read was in flight: it runs as soon as that read ends, not at the next period; retry — a failed read repeats shortly
    let gap = 0, again = false, retry = 0, retryIn = 0;
    // the note of a failed read on a drawn page: the screen keeps the last view, the person is told it is not fresh
    let note = null;
    const showNote = (status) => {
        if (typeof document === "undefined") return;
        if (!note) {
            note = document.createElement("div"); note.className = "rdnote"; note.setAttribute("role", "status");
            note.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:1000;max-width:420px;padding:8px 12px;border-radius:8px;background:#92400e;color:#fff;font:13px system-ui,sans-serif;box-shadow:0 2px 10px #0008";
            document.body.append(note);
        }
        note.textContent = `${T("could not refresh the page")}${status ? ` (HTTP ${status})` : ""}${T(" — the data may be out of date; retrying…")}`;
    };
    const hideNote = () => { note?.remove(); note = null; };
    // the cross-plan parts: revalidated on the cadence (every sixth poll) and at once when the view's load set differs from the loaded one
    const sideTick = () => sideRefresh().then((changed) => { if (changed && shown) drawView(container, withSide(shown), state); });
    // a served page's boot copy of the load is for the default canvas: a set or an area on the first view needs its own load at once
    if (shown && SIDE.loadKey !== sideLoadKey(shown)) sideTick();
    const poll = async (force = false) => {
        for (;;) {
            const my = epoch;
            if (busy === my) { if (force) again = true; return; }
            const g0 = gap; // a write made after this read starts makes its answer stale
            let t;
            busy = my;
            try {
                // the shell has no boot copy: the first view waits for the people directory (the names are from it)
                if (!SIDE.people && !SIDE.busy) await sideRefresh();
                t = await fetchText();
            } catch { t = null; } finally { if (busy === my) busy = -1; }
            if (my !== epoch) return; // the view changed (soft navigation): the answer belongs to the previous one
            if (t == null || typeof t === "object") {
                const status = t != null && typeof t === "object" ? Number(t.failed) || 0 : 0; // fetchText: null — no token/network, { failed } — the HTTP code
                if (!state.drawn) {
                    if (t != null) container.replaceChildren(h("div", { class: "miss", style: "padding:24px;color:var(--muted);font:14px system-ui,sans-serif" }, `${T("The page did not open: no such page or no access (HTTP ")}${status || "?"})`));
                } else {
                    showNote(status);
                    if (!retry) { retryIn = retryIn ? Math.min(retryIn * 2, 10000) : 1500; retry = setTimeout(() => { retry = 0; poll(); }, retryIn); }
                }
            } else if (g0 !== gap) {
                again = true; // a write came while this read was in flight: the answer is older than the write — read again
            } else {
                SIDE.polls++;
                if (SIDE.polls % 6 === 0 || SIDE.loadKey !== sideLoadKey(SIDE_VIEW)) sideTick();
                hideNote(); retryIn = 0;
                if (retry) { clearTimeout(retry); retry = 0; }
                if (t !== last && (force || document.getSelection()?.isCollapsed !== false)) {
                    last = t;
                    draw(JSON.parse(t));
                    if (SIDE.loadKey !== sideLoadKey(SIDE_VIEW)) sideTick();
                }
            }
            if (!again) return;
            again = false; force = true;
        }
    };
    // a hidden tab (another tab in front, a minimized window) does not poll; when it is shown again it polls at once (and the cross-plan parts)
    setInterval(() => { if (!document.hidden) poll(); }, every);
    if (!state.visHooked) { state.visHooked = true; document.addEventListener("visibilitychange", () => { if (!document.hidden) { sideTick(); poll(); } }); }
    // after a write from the page (an answer to a question) the screen refreshes at once, without waiting for the poll — view and cross-plan parts;
    // a read already in flight when the write happened is dropped when it answers, and the fresh read follows it at once
    const refresh = () => { gap++; if (retry) { clearTimeout(retry); retry = 0; } sideTick(); return poll(true); };
    state.refresh = refresh;
    poll.reset = () => {
        epoch++; last = ""; again = false; retryIn = 0;
        if (retry) { clearTimeout(retry); retry = 0; }
        hideNote();
        for (const k of Object.keys(state)) if (!STATE_HOOKS.includes(k)) delete state[k];
        state.refresh = refresh;
        return poll(true);
    };
    return poll;
}
