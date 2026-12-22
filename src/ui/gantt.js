// ui/gantt.js — the Gantt canvas of a plan and "All plans" (renderGantt); frame — ui/frame.js, stage panel — ui/panel.js.

const GANTT_CSS = `
.pg .lg{display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;font-size:12.5px;color:var(--soft);width:340px}
.pg .lg > span:nth-child(odd),.pg .lg > i{justify-self:center}
.pg .helpl{margin:10px 0 0;padding-left:18px;color:var(--muted);font-size:12px;width:322px} .pg .helpl li{margin:3px 0}
.pg .sw{display:inline-block;width:18px;height:10px;border-radius:3px;box-sizing:border-box}
.pg .nonote{text-decoration:underline dotted #f8717199;text-underline-offset:3px}
/* a shared draft (aiplan draft share): the read-only banner above the header */
.pg .shareban{margin:0 0 8px;padding:6px 10px;border:1px solid var(--warn);border-radius:8px;background:color-mix(in srgb,var(--warn) 12%,var(--bg));color:var(--hi);font-size:13px}
.pg .shareban code{margin:0 2px}
.pg .tl{display:flex;flex-direction:column;gap:2px;min-width:260px;max-height:60vh;overflow:auto}
.pg .tl label{display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:6px;cursor:pointer;font-size:13px;color:var(--text)} .pg .tl label:hover{background:var(--panel)}
.pg .tl i{display:inline-block;width:9px;height:9px;border-radius:2px;flex:0 0 9px}
.pg .frame{flex:1 1 auto;min-height:120px;overflow:auto;border:1px solid var(--line);border-radius:10px;background:var(--panel);position:relative}
.pg .grid{display:grid;width:max-content}
.pg .corner{position:sticky;top:0;left:0;z-index:4;background:var(--panel);border-right:1px solid var(--line)}
.pg .hdr{position:sticky;top:0;z-index:3;background:var(--panel)}
.pg .labels{box-sizing:border-box;position:sticky;left:0;z-index:2;background:var(--panel);border-right:1px solid var(--line)}
.pg .hdr svg,.pg .body svg{display:block}
.pg .lrow{height:${L.row}px;box-sizing:border-box;display:flex;align-items:center;gap:6px;padding:0 10px 0 12px;cursor:pointer;white-space:nowrap;overflow:hidden}
.pg .lrow:hover,.pg .lrow.sel{background:var(--sel)}
.pg .lrow .mk{width:14px;color:var(--muted);text-align:center;flex:0 0 14px}
.pg .lrow .t{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.pg .lrow .tx,.pg .ltrack .t{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.15;font-size:13px}
.pg .lrow .tx.one{-webkit-line-clamp:1} .pg .lrow .bd{display:flex;gap:4px;line-height:14px}
.pg .lrow .bd .own{margin-left:0}
.pg .ltrack .t{flex:1 1 auto;min-width:0;font-size:13.5px} .pg .ltrack .pct{flex:0 0 auto;white-space:nowrap}
.pg .lgroup{height:${L.track}px;display:flex;align-items:center;gap:8px;padding:0 12px;font-weight:700;color:var(--hi);background:var(--sel);border-top:1px solid var(--line2);cursor:pointer;white-space:nowrap;overflow:hidden}
.pg .lgroup .t{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px;white-space:normal}
.pg .lgroup .tt{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.15;font-size:13.5px} .pg .lgroup .tt.one{-webkit-line-clamp:1}
.pg .lgroup .gd{font-size:11px;font-weight:500;color:var(--muted);line-height:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis} .pg .lgroup .gd .late{color:color-mix(in oklab, #f87171 70%, var(--text))}
.pg .lgroup .pct,.pg .lgroup .own{flex:0 0 auto;white-space:nowrap} .pg .lgroup{padding-right:10px;gap:6px} .pg .lgroup .tw{color:var(--muted);width:12px}
.pg .lgroup .mv{flex:0 0 auto;display:flex;gap:2px} .pg .lgroup .mvb{background:none;border:1px solid var(--line2);border-radius:4px;color:var(--muted);cursor:pointer;font-size:11px;line-height:1;padding:2px 5px}
.pg .lgroup .mvb:hover:not(:disabled){color:var(--hi);border-color:var(--faint)} .pg .lgroup .mvb:disabled{opacity:.3;cursor:default}
.pg .lgroup .pct{margin-left:auto;font-weight:500;color:var(--muted);font-size:12px} .pg .lgroup .own + .pct{margin-left:8px}
.pg .lgroup .own{margin-left:auto;font-size:11px;color:#111;background:var(--warn);border-radius:4px;padding:0 5px;font-weight:500}
.pg .lrow .who{flex:0 0 18px;height:18px;border-radius:50%;color:#0b1220;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;margin-left:6px}
.pg .lrow .own.ext{background:#93c5fd} .pg .lrow .own.bad{background:#f87171} .pg .lrow .own.bad + .own{margin-left:6px}
.pg .lrow .k,.pg .lgroup .k{color:var(--faint);font:11px ui-monospace,SFMono-Regular,Menlo,monospace;flex:0 0 auto}
/* the id under the title: a second line of the label (the row height is fixed), ellipsis when long; with badges — it shares the second line */
.pg .lrow .t>.k{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pg .lrow .bd .k{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pg .lgroup .go{color:var(--muted);text-decoration:none;font-weight:400} .pg .lgroup .go:hover{color:var(--hi)}
.pg .lrow .dn{margin-left:auto;color:var(--muted);font-size:11.5px;flex:0 0 auto;min-width:26px;text-align:right}
.pg .lrow .own + .dn,.pg .lrow .who + .dn{margin-left:6px} .pg .lrow .own + .who{margin-left:6px}
.pg .lrow > .who:not(.own + .who){margin-left:auto}
.pg .lrow .own{margin-left:auto;font-size:10.5px;color:#111;background:var(--warn);border-radius:4px;padding:0 4px;flex:0 0 auto}
.pg .ltrack{height:${L.track}px;box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:0 10px 0 12px;font-weight:700;color:var(--hi);border-top:1px solid var(--line)}
.pg .ltrack .pct{margin-left:auto;font-weight:500;color:var(--muted);font-size:12px}
.pg .lhead{height:${L.head}px;border-bottom:1px solid var(--line);display:flex;align-items:flex-end;padding:0 12px 8px;color:var(--muted);font-size:12px}
.pg .tip{position:fixed;pointer-events:none;background:var(--rail);border:1px solid var(--line2);border-radius:8px;padding:8px 10px;font-size:12.5px;
  color:var(--text);max-width:380px;box-shadow:0 8px 24px #0008;z-index:10;display:none}
.pg .tip b{color:var(--hi)} .pg .tip .m{color:var(--muted)} .pg .tip .kid{display:block;margin-top:1px} .pg .tip .d{margin-top:4px;color:var(--soft)} .pg .tip .nw{color:color-mix(in oklab, #a5f3fc 70%, var(--text))} .pg .tip .pl{color:color-mix(in oklab, #c7d2fe 70%, var(--text))} .pg .tip .pl .paused{color:color-mix(in oklab, #93c5fd 70%, var(--text));font-weight:600}
.pg svg text{font-family:inherit}
.pg .glow .body rect:first-child{stroke:var(--soft);stroke-width:1.2;opacity:.55}
.pg .glow.self .body rect:first-child{stroke:var(--hi);stroke-width:1.8;opacity:.7}
.pg .dep{stroke:var(--muted);stroke-width:1.3;opacity:.55;transition:opacity .12s}
.pg.links-hover .dep{opacity:0}
.pg .dep.bad{stroke:#f87171;stroke-width:1.8;stroke-dasharray:4 3;opacity:.95}
.pg .dep.glow{stroke:var(--text);opacity:.95} .pg .dep.bad.glow{stroke:#fca5a5}
.pg .lrow.chain{background:var(--sel2)} .pg .lrow.chain.self{background:var(--sel3)}
/* hover on an input/output in the stage panel: the stage itself and its link to the open one — bright, above the chain highlight and the "links on hover" mode */
.pg .probe .body rect:first-child{stroke:#fbbf24;stroke-width:2.4;opacity:1} .pg .dep.probe,.pg.links-hover .dep.probe{stroke:#fbbf24;stroke-width:2.4;opacity:1}
.pg .lrow.probe{background:color-mix(in srgb,var(--warn) 20%,var(--bg))}
.pg .loadw{position:relative;flex:0 0 auto;margin-top:8px;display:flex;flex-direction:column;min-height:0}
.pg .loadp{flex:1 1 auto;overflow:hidden auto;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.pg .rzh{position:absolute;left:0;right:0;top:-6px;height:8px;cursor:row-resize;z-index:5} .pg .rzh:hover{background:#60a5fa44}
body.plan-drag-v{cursor:row-resize;user-select:none}
.pg .ltrack .pin{margin-left:4px;padding:1px 4px;flex:0 0 auto;display:flex} .pg .ltrack .pin svg{width:16px;height:16px}
.pg .lload .lt{flex:0 0 auto} .pg .lload .pct{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;text-align:right}
.pg .loadp .ltrack .pin{color:var(--hi);background:var(--line2)}
.pg{--lw:${L.label}px} .pg.staged{--lw:${L.labelStaged}px}
.pg .nores{color:var(--warn);font-size:13px;margin:0 0 10px;display:flex;align-items:center;gap:6px}
.pg .lrow .own.park{background:var(--muted)} .pg .lrow .own.unpl{background:#c4b5fd} .pg .lrow .own.pil{background:#a5b4fc} .pg .lrow .own.pil.late{background:#fca5a5} .pg .lrow .own.pil.paused{background:#93c5fd} .pg .closed.park{background:var(--sel4);color:color-mix(in oklab, #bfdbfe 70%, var(--text))}
.pg .lrow .own.card{background:#7dd3fc} .pg .lrow .own.card.warn{background:#fbbf24}
.pg .lrow .bd .pilcov{display:flex;align-items:center;gap:5px;min-width:0;color:color-mix(in oklab, #c7d2fe 70%, var(--text));font-size:10.5px;overflow:hidden}
.pg .lrow .bd .pilcov .cov{flex:0 0 36px;width:36px;max-width:36px;height:3px;margin:0}
/* cut (plan-cut-lint): a started stage ends earlier than its open inputs — the bar has a dashed right edge in the overdue color,
   the line "cut: waits …" in the tooltip and in the panel */
.pg .cut .cutl{stroke:#ef4444;stroke-width:2;stroke-dasharray:3 2} .pg .tip .cut{color:color-mix(in oklab, #fca5a5 70%, var(--text))}
/* promises (009): the plan's promise and the effort sums in the header (red when the promise is late), and the thin tick at the
   promised moment on a stage row — var(--soft), red when the promise is late */
.pg .top .promise{font-size:12.5px;color:var(--soft)} .pg .top .promise.late{color:color-mix(in oklab, #f87171 70%, var(--text));font-weight:600}
.pg .pmk{stroke:var(--soft);stroke-width:2} .pg .pmk.late{stroke:#f87171}
/* an input from another plan: a ghost bar — dashed without fill, the row — a link to the stage of its plan */
.pg .ghost .body rect{fill-opacity:.12;stroke-dasharray:4 3;stroke-width:1.4} .pg .lrow.ghost{color:var(--muted)} .pg .lrow.ghost .k{color:var(--muted)}
.pg .lrow.ghost a{color:inherit;text-decoration:none} .pg .lrow.ghost a:hover{color:var(--hi);text-decoration:underline}
.pg .ltrack.ghost{color:var(--muted);font-weight:600}
`;
// parked: a stage without dates — "parked · ≈ N working days" (N — to the stage end along the chain of estimates, if started now); who parked it and when —
// a journal entry of the stage (self) or of the plan (plan, view.parked); along the chain — what it waits for
const parkText = (i) => `${T("parked · ≈ ")}${i.chain}${T(" working days")}`;
function parkWho(view, i) {
    const k = i.parked?.kind;
    if (k === "chain") return `${T("waits for a parked stage: ")}${(i.parked.waits ?? []).join(", ")}`;
    const r = k === "self" ? i.parked : view.parked;
    return r ? `${fmtS(r.at)} · ${authorLine(view, r)}${r.why ? ` · ${r.why}` : ""}` : T("plan parked");
}

// swap plans i ↔ j in the "Selected plans" set: the same screen with a new plans= (other address parameters — as they are); in a host frame —
// by a soft navigation (ui/shell.js, the address is replaced), outside — by replacing the document: the swap makes no history entry
function moveInSubset(view, i, j) {
    const a = [...view.subset];
    [a[i], a[j]] = [a[j], a[i]];
    const q = new URLSearchParams(location.search);
    q.set("plans", a.join(","));
    const href = `${location.pathname}?${q}${location.hash}`;
    if (typeof SHELL !== "undefined" && SHELL.go) SHELL.go(href); else location.replace(href);
}
// "program state" in the "about the plan" box (a plan page only, not the "All plans" summary): the critical path to the milestone, stages
// in progress with their "remaining", open pilots, open questions, and the incidental stages folded. Read only, from the same plan view:
// stage links — stageLink (a click opens the stage in the panel, c.go), text from the view — text nodes and mdInline, never markup
const PS_MAX = 8;
function programState(view, c) {
    const live = view.items.filter((i) => !i.dropped && i.status !== "done");
    const byDate = (a, b) => String(a.start ?? "9999").localeCompare(String(b.start ?? "9999")) || String(a.end ?? "9999").localeCompare(String(b.end ?? "9999"));
    const sLink = (i) => stageLink(view, c, view.plan, i.key, { class: "sl", title: `${view.plan}/${i.key} — ${i.title}` }, i.title);
    const mark = (i) => h("span", { class: "mk" }, (STATUS[i.status] ?? STATUS.plan).mark);
    // a list is cut to PS_MAX before its rows are built: a plan with thousands of questions does not build thousands of nodes on each redraw
    const lazy = (arr, row) => ({ n: arr.length, rows: () => [...arr.slice(0, PS_MAX).map(row), ...(arr.length > PS_MAX ? [h("div", { class: "more" }, `${T("and more: ")}${arr.length - PS_MAX}`)] : [])] });
    const block = (cls, title, l) => (l.n ? h("div", { class: `psb ${cls}` }, h("div", { class: "fh" }, `${title} (${l.n})`), ...l.rows()) : null);
    const when = (i) => (i.parked ? parkText(i) : fmtS(i.end));
    const crit = lazy(live.filter((i) => i.critical).sort(byDate), (i) => h("div", { class: "psr" }, mark(i), sLink(i), h("span", { class: "d" }, when(i))));
    const busy = lazy(live.filter((i) => (i.status === "progress" || i.status === "observe") && i.now).sort(byDate), (i) => h("div", { class: "psr" }, mark(i), sLink(i),
        h("span", { class: "d" }, i.now.by ? `${T("by ")}${fmtS(i.now.by)}` : "", i.now.overdue ? h("span", { class: "late" }, `${T(" — overdue by ")}${i.now.overdue}${T(" d")}`) : null),
        h("div", { class: "nwc" }, T("remaining: "), mdInline(i.now.text, view, c, 200))));
    const pilots0 = view.items.flatMap((i) => (i.pilots ?? []).filter((p) => p.state === "open").map((p) => ({ p, i })))
        .sort((a, b) => String(a.p.next ?? "9999").localeCompare(String(b.p.next ?? "9999")));
    const pilots = lazy(pilots0, ({ p, i }) => h("div", { class: "psr" }, pilotDot(p), h("a", { href: pilotHref(view, p.id, p.state), title: p.title, "data-p": p.id, class: "pt2" }, h("span", { class: "ptt" }, p.title.replace(/\s+/g, " ").slice(0, 160)), h("code", {}, `P-${p.n}`)),
            h("span", { class: "d" }, h("span", { class: `pst pst-${pilotStatus(p).k}`, title: pilotStatus(p).title }, pilotStatus(p).label), !p.paused && p.next ? `${T(" · check ")}${pilotNextText(p.next)}` : null, " · ", sLink(i))));
    const questions = lazy(view.items.flatMap((i) => (i.questions ?? []).filter((q) => q.state === "open").map((q) => ({ q, i })))
        .sort((a, b) => String(a.q.at).localeCompare(String(b.q.at))), ({ q, i }) => h("div", { class: "psr" }, h("span", { class: "mk q" }, "?"),
            h("a", { href: `${B(view)}/questions?state=open#q-${q.id.replace("/Q-", "-")}`, title: q.text, "data-q": q.id, class: "pt2" }, h("span", { class: "ptt" }, q.text.replace(/\s+/g, " ").slice(0, 160)), h("code", {}, `Q-${q.n}`)),
            h("span", { class: "d" }, `${T("waits for ")}${q.to?.owner ? T("the plan owner") : q.to?.name ?? q.to?.key ?? "—"}${T(" · since ")}${fmtS(q.at)} · `, sLink(i))));
    const side = lazy(live.filter((i) => !i.critical && i.status === "plan").sort(byDate), (i) => h("div", { class: "psr" }, mark(i), sLink(i), h("span", { class: "d" }, i.start ? `${fmtS(i.start)} – ${fmtS(i.end)}` : when(i))));
    if (!crit.n && !busy.n && !pilots.n && !questions.n && !side.n) return null;
    return h("div", { class: "progstate" }, h("div", { class: "psh" }, T("Program state")),
        block("crit", T("Critical path to the milestone"), crit), block("busy", T("In progress now"), busy),
        block("pil", T("Open pilots"), pilots), block("qs", T("Open questions"), questions),
        side.n ? h("details", { class: "psb inc" }, h("summary", {}, `${T("Incidental: off the critical path, not started")} (${side.n})`), ...side.rows()) : null);
}
export function renderGantt(container, view, state = {}) {
    readFilters(state);
    const hidden = state.hidden, filter = state.filter;
    const collapsed = (state.collapsed ??= new Set());
    const rerender = () => { writeFilters(state); renderGantt(container, view, state); };
    // "All plans": the plans of the canvas (writeFilters writes ?collapse= against them); the collapsed ones — once per page life from the address
    // (route.mjs collapseOf: * — every plan); a malformed value or plans not on the canvas are dropped from it, like the other filters
    let fixAddr = false;
    state.groupKeys = view.groups ? view.groups.map((g) => g.key) : null;
    if (!state.collapseRead && typeof location !== "undefined") {
        state.collapseRead = true;
        const q = new URLSearchParams(location.search), c = collapseOf(q);
        if (view.groups && c) for (const k of c === "*" ? state.groupKeys : c) if (state.groupKeys.includes(k)) collapsed.add(k);
        if (q.has("collapse") && (!view.groups || q.get("collapse") !== collapseParam(collapsed, state.groupKeys))) fixAddr = true;
    }
    // zoom — once per page life: the address (route.mjs zoomOf) wins, then the browser's last choice, then day; an unknown one in the address is dropped from it
    if (state.zoom == null) {
        const q = new URLSearchParams(typeof location !== "undefined" ? location.search : ""), lz = LS.get("plan.zoom", null);
        state.zoom = zoomOf(q) ?? (GANTT_ZOOMS.includes(lz) ? lz : "day");
        state.zoomSet = !!zoomOf(q);
        if (q.has("zoom") && !state.zoomSet) fixAddr = true;
    }
    if (fixAddr) writeFilters(state);
    // the width of a day at this zoom — this render's own value (L.day is shared and is not changed); narrow — no day numbers and day cells,
    // tiny — no off-day shading, month lines instead of Monday lines; pd — a bar's inset from the day's edge, span — a bar's width, at least 4 px
    const dayW = ZOOM[state.zoom] ?? L.day, narrow = dayW < 20, tiny = dayW < 8, LEAD = 6 * L.day;
    const pd = (p) => (tiny ? Math.min(p, 1) : p);
    // the stage panel context is shared with the "Questions"/"Pilots" windows (panelCtx in ui/panel.js): the same ids, permanent link and markdown header
    const panelBase = panelCtx(view);
    const { people, idOf, linkOf, mdOf } = panelBase;
    // a whole parked plan — a canvas without a date axis: "day" — a working day of the chain from the start (pos — from the core; done ones — from the start, by the actual);
    // a parked stage in a live plan — without a bar (s = null), the label "parked · ≈ N" at today
    const noAxis = !!view.parked && !view.groups, E0 = toDate("2000-01-03");
    const allItems = view.items.map((i) => {
        if (!noAxis) return { ...i, s: i.start ? toDate(i.start) : null, e: i.end ? toDate(i.end) : null, bs: i.baseStart && toDate(i.baseStart), be: i.baseEnd && toDate(i.baseEnd) };
        const p = i.pos ?? { from: 0, len: Math.max(1, i.days ?? i.est ?? 1) }, s0 = new Date(+E0 + p.from * DAY);
        return { ...i, s: s0, e: new Date(+s0 + (p.len - 1) * DAY), bs: null, be: null };
    });
    const off = noAxis ? () => false : isOff;
    // a shift against the baseline in working days: + later, − earlier, 0 — on it or no baseline (route.mjs slipWorkDays: a weekend edge is no shift)
    const slipWd = (e, be) => slipWorkDays(e, be, isOff);
    const when = (i) => (i.start ? `${fmtS(i.start)} – ${fmtS(i.end)}` : i.parked ? parkText(i) : "—");
    const todayD = toDate(view.today);
    const wk0 = new Date(+todayD - ((todayD.getUTCDay() + 6) % 7) * DAY), wk1 = new Date(+wk0 + 6 * DAY);
    const FILTERS = [
        ["owner", T("waits for a decision"), (i) => i.waitingOwner],
        ["active", T("in progress"), (i) => i.status === "progress" || i.status === "observe"],
        ["week", T("this week"), (i) => !noAxis && !!i.s && i.status !== "done" && i.s <= wk1 && i.e >= wk0],
    ];
    // filters from the address — someone else's link or an old saved view: an unknown person, view or track cannot be — we drop them
    const bad = (filter.who && !people.has(filter.who)) || (filter.show && !FILTERS.some(([k]) => k === filter.show)) || [...hidden].some((k) => !view.tracks.some((t) => t.key === k));
    if (bad) {
        if (filter.who && !people.has(filter.who)) filter.who = null;
        if (filter.show && !FILTERS.some(([k]) => k === filter.show)) filter.show = null;
        for (const k of [...hidden]) if (!view.tracks.some((t) => t.key === k)) hidden.delete(k);
        writeFilters(state);
    }
    const showF = FILTERS.find(([k]) => k === filter.show)?.[2];
    const items = allItems.filter((i) => (!showF || showF(i)) && (!filter.who || i.who === filter.who));
    // inputs from other plans: ghost bars — a separate track at the bottom, only for arrows, highlight and navigation; they are not in the counts,
    // filters and load. A plan without a date axis — no bars (the input stays in the stage panel)
    // a parked input (parked in its plan or along the chain) — a ghost without a bar, the label "parked · ≈ N", like a parked stage
    const ghosts = noAxis ? [] : (view.external ?? []).filter((g) => (g.start || g.parked) && items.some((i) => i.waits?.includes(g.key)))
        .map((g) => ({ ...g, ghost: true, s: g.start ? toDate(g.start) : null, e: g.end ? toDate(g.end) : null }));
    const byKey = new Map([...items, ...ghosts].map((i) => [i.key, i]));
    const all = [...allItems, ...ghosts].flatMap((i) => [i.s, i.e, i.bs, i.be].filter(Boolean));
    // the horizon is at least four weeks from today: in a short plan the "waits…" labels are not cut off by the edge
    const t0 = noAxis ? new Date(+E0 - DAY) : new Date(Math.min(...all, +toDate(view.today) - 3 * DAY) - 2 * DAY);
    // "All plans": a collapsed plan's slip label ("+N wd") stands after its bar — room for it at the right edge (≈ 80 px), not cut off by the canvas
    const tail = view.groups && collapsed.size && !tiny ? Math.ceil(80 / dayW) : 0;
    const t1 = noAxis ? new Date(Math.max(...all, +E0 + 14 * DAY) + 3 * DAY) : new Date(Math.max(...all, +toDate(view.today) + 28 * DAY) + (3 + tail) * DAY);
    const days = Math.round((t1 - t0) / DAY) + 1;
    const x = (d) => Math.round((d - t0) / DAY) * dayW;
    const W = days * dayW;
    const span = (a, b, p) => Math.max(4, x(b) - x(a) + dayW - 2 * pd(p));
    const barEnd = (i) => x(i.s) + pd(3) + span(i.s, i.e, 3); // a stage bar's right edge: arrows start at it, text after the bar does not overlap it
    OFF = new Set(view.daysOff ?? []);
    state.linksHover ??= LS.get("plan.links", "all") === "hover"; // by default all links are visible; "on hover" — a choice kept in the browser
    const describe = () => [filter.who && `${T("who: ")}${people.get(filter.who)?.name ?? filter.who}`, filter.show && FILTERS.find(([k]) => k === filter.show)?.[1],
        hidden.size ? `${T("tracks hidden ")}${hidden.size}` : null].filter(Boolean);
    const { root, work, stage } = page(view, state, { describe });

    // ── header — one line: title · id · milestone against the baseline · "about the plan" · "?" (legend) · "⋯" ──
    const today = toDate(view.today);
    const crit = items.filter((i) => i.critical);
    const done = items.filter((i) => i.status === "done").length;
    let goalEl = null, goalTxt = null;
    const gm = view.milestone ?? view.goal;   // aiplan milestone (goal — the view's old name)
    if (gm) {
        const g = gm;
        const slip = g.end && g.baseEnd ? slipWd(toDate(g.end), toDate(g.baseEnd)) : 0;
        // a milestone without a baseline (added after it, unplanned) — no comparison with the baseline
        goalTxt = `${T("milestone: ")}${g.title} — ${fmtS(g.end)}${!g.baseEnd ? "" : slip ? `${T(" (baseline ")}${fmtS(g.baseEnd)}, ${slip > 0 ? "+" : ""}${slip}${T(" working days)")}` : T(" (on baseline)")}`;
        goalEl = h("span", { class: `goal ${slip > 0 ? "bad" : "ok"}`, title: goalTxt }, `${T("milestone ")}${fmtS(g.end)}${slip ? ` (${slip > 0 ? "+" : ""}${slip}${T(" working days)")}` : ""}`);
    }
    // promises (009): the plan's own promise in the header the same way as a stage's, and the effort sums of its stages;
    // the lateness is as in the core's promiseLateOf — the view carries the plan promise but not its state: the promise has
    // passed, or the last forecast end of a not-done stage is later than the promised day (the day in the plan time zone)
    const planLate = (pr) => {
        if (!pr?.due) return null;
        if (Date.parse(pr.due) < Date.now()) return "passed";
        const ends = view.items.filter((i) => i.status !== "done" && i.end).map((i) => i.end).sort();
        return ends.at(-1) && ends.at(-1) > tzLocal(Date.parse(pr.due)).slice(0, 10) ? "forecast" : null;
    };
    const prLate = planLate(view.promise), prNodes = view.promise ? promiseLine(view.promise, prLate) : null;
    const promiseEl = prNodes ? h("span", { class: `promise${prLate ? " late" : ""}` }, ...prNodes) : null;
    const effortEl = view.hours?.all > 0 ? h("span", { class: "promise" }, `${T("effort: ")}${view.hours.open}${T(" h open of ")}${view.hours.all}${T(" h")}`) : null;
    const stats = `${T("as of ")}${fmt(today)}${T(" · stages ")}${items.length}${T(", done ")}${done}${crit.length ? `${T(" · critical path ")}${crit.length}${T(" stages")}` : ""}${view.estimate ? `${T(" · parked: ≈ ")}${view.estimate}${T(" working days if started")}` : ""}`;
    const parkedEl = view.parked ? h("span", { class: "closed park", title: `${T("parked since ")}${fmtS(view.parked.at)}${view.parked.why ? `: ${view.parked.why}` : ""}${T(" · to bring back — aiplan unpark ")}${view.plan}` }, `${T("parked · ≈ ")}${view.estimate ?? 0}${T(" working days")}`) : null;
    const pn = (k) => (view.people ?? []).find((x) => x.key === k)?.name ?? k;
    const about = h("div", { class: "aboutbox", hidden: state.about ? null : "" },
        view.closed ? h("div", { class: "closed-why" }, T("plan closed: "), mdNode(view.closed.why, view, { view, go: (p, k) => go(p, k) }),
            view.closed.forced ? `${T(" · closed with open stages: ")}${view.closed.forced.join(", ")}` : "", T(" · to bring back — aiplan reopen")) : null,
        view.parked ? h("div", { class: "closed-why" }, `${T("parked since ")}${fmtS(view.parked.at)} · ${authorLine(view, view.parked)}`, view.parked.why ? [": ", mdInline(view.parked.why, view)] : "",
            ` · ≈ ${view.estimate ?? 0}${T(" working days if started · to bring back — aiplan unpark ")}${view.plan}${T(" (or the first start of a stage)")}`) : null,
        view.note ? h("div", { class: "note" }, mdNode(view.note, view, { view, go: (p, k) => go(p, k) })) : view.groups ? null : h("div", { class: "miss" }, T("the plan has no description — it is unclear what this program is and why (aiplan about)")),
        view.owners ? h("div", { class: "m" }, `${T("owner: ")}${pn(view.owners.owner)} · ${T("co-owners: ")}${view.owners.co.map((k) => pn(k)).join(", ")}`) : null,
        h("div", { class: "m" }, goalTxt ? `${goalTxt} · ` : "", stats),
        // the plan page — the program state under the milestone line; the "All plans" summary stays as it was
        view.groups ? null : programState(view, { ...panelBase, go: (p, k) => go(p, k) }));
    const aboutBtn = h("button", { class: `tb${view.note || view.groups ? "" : " miss"}`, title: view.note || view.groups ? T("description, milestone, summary") : T("the plan has no description"),
        onclick: () => { state.about = !state.about; about.hidden = !state.about; aboutBtn.textContent = `${state.about ? "▾" : "▸"} ${view.groups ? T("summary") : T("about the plan")}`; } },
        `${state.about ? "▾" : "▸"} ${view.groups ? T("summary") : T("about the plan")}`);
    // the plan summary as markdown: stages by track with status, dates and what they wait for
    const summaryMd = () => [`## ${view.title}${view.groups ? "" : ` (${view.plan})`}`, goalTxt, stats, "",
        ...view.tracks.flatMap((t) => { const own = allItems.filter((i) => i.track === t.key); return own.length ? [`**${t.title}**`, ...own.map((i) =>
            `- ${STATUS[i.status]?.mark ?? ""} ${idOf(i)} — ${i.title} · ${i.start ? `${fmtS(i.start)}–${fmtS(i.end)}` : when(i)}${i.waitingOwner ? `${T(" · waits for a decision: ")}${i.why ?? ""}` : i.waitingExternal ? `${T(" · waits for something external: ")}${i.why ?? ""}` : ""}`), ""] : []; }),
        origin() ? sharePage(false) : null].filter((x) => x != null).join("\n");
    const legend = () => h("div", {},
        h("div", { class: "lg" }, ...[["✓", T("done (the check mark inside the bar)")], ["?", T("reported · waits for a check")], ["◉", T("deployed, under observation")], ["▶", T("in progress")], ["○", T("planned")]].flatMap(([m, t]) => [h("span", {}, m), h("span", {}, t)]),
            h("span", { style: "color:color-mix(in oklab, #fde68a 70%, var(--text))" }, "◆"), h("span", {}, T("critical path — after the bar")),
            h("i", { class: "sw", style: "background:var(--soft);opacity:.3" }), h("span", {}, T("baseline — a shadow behind the bar, visible when the forecast has moved away from it")),
            h("span", { style: "color:color-mix(in oklab, #fbbf24 70%, var(--text))" }, "┆"), h("span", {}, T("today")),
            h("i", { class: "sw", style: "border:2px solid #fbbf24" }), h("span", {}, T("waits for a decision (outline)")),
            h("i", { class: "sw", style: "border:2px solid #93c5fd" }), h("span", {}, T("waits for something external (outline)")),
            h("span", { style: "color:color-mix(in oklab, #f87171 70%, var(--text))" }, "┆"), h("span", {}, T("started before an input: the stage has started, but what it depends on is not deployed yet")),
            h("span", { class: "nonote" }, T("Stage")), h("span", {}, T("dashed underline under the title — the stage has no description"))),
        h("ul", { class: "helpl" }, h("li", {}, T("click on a stage — details in the panel on the right; ✕ or Esc — close")),
            h("li", {}, T("hover — the stage's chain: what it waits for and what waits for it")), h("li", {}, T("filters are in the page address: a link and «Views» open with them too")),
            view.groups ? h("li", {}, T("a plan's bar: hover — its dates against the baseline; collapsed plans are in the page address too")) : null));
    // a shared draft (/s/<token>, core sharedView): who shares what and until when; the view carries no write rights, so the page offers no writes
    if (view.share) put(work, h("div", { class: "shareban", role: "note", "data-share": view.share.draft },
        T("Draft "), h("code", {}, view.share.draft), T(" of "), h("code", {}, view.share.src), T(" — read-only, shared until "), view.share.until));
    put(work, h("div", { class: "top" },
            h("h1", { title: view.title }, view.title), view.groups ? null : h("span", { class: "pidw" }, h("code", { class: "pid" }, view.plan),
                // the plan's uid and its permanent link — like the stage panel's "⧉ id" and "⧉ link" (not on a shared draft, not in a build file)
                view.uid && !view.share ? copyBtn("⧉ id", () => view.uid, T("copy the plan uid")) : null,
                view.uid && !view.share && origin() ? copyBtn(T("⧉ link"), () => `${shareBase(view)}/s/${view.uid}`, T("copy the permanent link to the plan")) : null),
            view.closed ? h("span", { class: "closed", title: view.closed.why }, `${T("closed ")}${fmtS(view.closed.at)}`) : null, parkedEl, goalEl, promiseEl, effortEl, aboutBtn, h("span", { class: "fill" }),
            popBtn(state, "help", "?", legend, T("legend and hints")),
            popBtn(state, "menu", "⋯", () => h("div", {},
                origin() ? h("button", { class: "mi", onclick: (ev) => copy(sharePage(true), ev.currentTarget) }, T("⧉ link to the page")) : null,
                h("button", { class: "mi", onclick: (ev) => copy(summaryMd(), ev.currentTarget) }, T("⧉ summary (markdown)")),
                // the program area — the "Areas" section; set by the plan owner with a command; a named area opens its screen (all its plans in one Gantt)
                view.groups || !view.plans ? null : h("div", { class: "mi area", title: T("program area — the «Areas» section; set by the owner: aiplan area \"<area>\", remove — aiplan area -") },
                    T("area: "), view.area ? h("a", { href: `${B(view)}/all?area=${encodeURIComponent(view.area)}`, title: T("all plans of this area in one Gantt") }, h("b", {}, view.area)) : h("span", { class: "miss" }, T("other (not set)")))), T("more: link, summary, area"))),
        about);

    // ── controls — one line of labeled groups: who · show · tracks · links ──
    const select = (value, opts, set) => { const el = h("select", { onchange: () => set(el.value || null) }, ...opts.map(([v, t]) => h("option", { value: v ?? "", selected: (v ?? "") === (value ?? "") ? "" : null }, t))); return el; };
    const shownTracks = view.tracks.filter((t) => !hidden.has(t.key)).length;
    const trackList = () => h("div", { class: "tl" },
        ...view.tracks.map((t) => h("label", {}, h("input", { type: "checkbox", checked: hidden.has(t.key) ? null : "", onchange: () => { hidden.has(t.key) ? hidden.delete(t.key) : hidden.add(t.key); rerender(); } }),
            h("i", { style: `background:${t.color}` }), t.title)),
        hidden.size ? h("button", { class: "mi", onclick: () => { hidden.clear(); rerender(); } }, T("show all")) : null);
    // the same names for different people — the key tells them apart in "who"
    const sameName = (p) => [...people.values()].some((o) => o !== p && o.name === p.name);
    const setLinks = (v) => { state.linksHover = v; LS.set("plan.links", v ? "hover" : T("all")); rerender(); };
    // zoom: the same middle date stays in view after the switch (t0 does not depend on the zoom — x scales)
    const setZoom = (z) => {
        if (!GANTT_ZOOMS.includes(z) || z === state.zoom) return;
        const f = root.querySelector(".frame"), k = ZOOM[z] / dayW;
        if (f) { const half = Math.max(0, f.clientWidth - L.label) / 2; state.zoomScroll = { left: Math.max(0, (f.scrollLeft + half) * k - half), top: f.scrollTop }; }
        state.zoom = z; state.zoomSet = true; LS.set("plan.zoom", z); rerender();
    };
    const zoomSel = select(state.zoom, [["day", T("days")], ["week", T("weeks")], ["month", T("months")]], setZoom);
    zoomSel.setAttribute("data-zoom", state.zoom);
    work.append(h("div", { class: "ctl" },
        h("label", {}, T("who"), select(filter.who, [[null, T("all")], ...[...people.values()].map((p) => [p.key, sameName(p) ? `${personLabel(p)} · ${p.key}` : personLabel(p)])], (v) => { filter.who = v; rerender(); })),
        h("label", {}, T("show"), select(filter.show, [[null, T("everything")], ...FILTERS.map(([k, t]) => [k, t])], (v) => { filter.show = v; rerender(); })),
        // "All plans": one plan — one bar (collapse all), or every stage (expand all)
        view.groups ? h("button", { class: "tb", type: "button", "data-rollup": collapsed.size ? "expand" : "collapse",
            title: collapsed.size ? T("show the stages of every plan") : T("one bar per plan: from its first start to its last end"),
            onclick: () => { if (collapsed.size) collapsed.clear(); else for (const g of view.groups) collapsed.add(g.key); rerender(); } },
            collapsed.size ? T("expand all") : T("plans only")) : null,
        view.groups ? null : h("span", { class: "lbl" }, T("tracks"), popBtn(state, "tracks", `${hidden.size ? `${shownTracks}${T(" of ")}${view.tracks.length}` : T("all")} ▾`, trackList, T("which tracks to show"))),
        h("label", { title: T("Gantt scale: kept in the page address, the last choice — in the browser") }, T("scale"), zoomSel),
        h("span", { class: "fill" }),
        // links — as a toggle icon: lit — all are visible, dimmed — only the chain under the cursor and of the selected stage
        h("button", { class: `tb ic${state.linksHover ? "" : " on"}`, "data-links": state.linksHover ? "hover" : "all",
            title: state.linksHover ? T("links: only on hover — click: show all (the choice is kept in the browser)") : T("links: all — click: only on hover (the choice is kept in the browser)"),
            onclick: () => setLinks(!state.linksHover) }, icon("links"))));

    // ── row layout ──
    const rows = [];
    let y = L.head;
    for (const g of view.groups ?? [{ key: undefined }]) {
        const tracks = view.tracks.filter((t) => t.group === g.key);
        if (g.key !== undefined) {
            const own = items.filter((i) => tracks.some((t) => t.key === i.track));
            if (!own.length) continue;
            // the plan's dates, baseline, slip and milestone — from all its stages: the who/show filters choose the rows, not the plan's dates
            const whole = allItems.filter((i) => tracks.some((t) => t.key === i.track));
            rows.push({ kind: "group", g, own, whole, y });
            y += L.track;
            if (collapsed.has(g.key)) { y += L.gap; continue; }
        }
        for (const t of tracks) {
            const own = items.filter((i) => i.track === t.key);
            if (!own.length || hidden.has(t.key)) continue;
            rows.push({ kind: "track", t, own, y });
            y += L.track;
            for (const i of own) { i.y = y; i.color = t.color; rows.push({ kind: "item", i, y }); y += L.row; }
            y += L.gap;
        }
    }
    if (ghosts.length) {
        rows.push({ kind: "ghosthead", y });
        y += L.track;
        for (const g of ghosts) { g.y = y; g.color ??= "var(--faint)"; rows.push({ kind: "ghost", i: g, y }); y += L.row; }
        y += L.gap;
    }
    // load: how many open stages a person has on each of their working days (across all visible stages)
    // pinned — as a separate panel under the canvas (its own height, the horizontal scroll shared with the Gantt); otherwise — at the end of the canvas, as before
    // a parked plan — no load (its stages do not load people, there is no date axis)
    // a plan's load: only the people with a stage in this plan (loadAll covers every plan — it gives the "total", not the rows);
    // "All plans": anyone loaded in the shown plans
    const loadPeople = noAxis ? [] : [...people.values()].filter((p) => allItems.some((i) => i.who === p.key && i.s) || (view.groups && Object.keys(view.loadAll?.[p.key] ?? {}).length));
    const loadPin = !!LS.get("plan.loadPin", false) && loadPeople.length > 0;
    const lrows = [];
    let ly = L.head;
    const loadTo = (list, yy, pin) => { list.push({ kind: "loadhead", y: yy, pin }); yy += L.track; for (const p of loadPeople) { list.push({ kind: "load", p, y: yy, pin }); yy += L.row; } return yy + L.gap; };
    if (loadPeople.length) { if (loadPin) ly = loadTo(lrows, ly, true); else y = loadTo(rows, y, false); }
    const H = y + 8, LH = ly + 4;

    // ── left column ──
    const labels = h("div", { class: "labels" });
    const tip = h("div", { class: "tip" });
    const ctl = stageCtl(root, stage, state);
    root.append(tip);

    // ── canvas ──
    const hdr = s("svg", { width: W, height: L.head, viewBox: `0 0 ${W} ${L.head}` });
    const body = s("svg", { width: W, height: H - L.head, viewBox: `0 0 ${W} ${H - L.head}` });
    const svg = s("g", { transform: `translate(0,${-L.head})` }); // the canvas in the coordinates of the whole chart
    body.append(svg);
    let month = -1;
    const monthLabels = []; // the month label sticks to the left edge of the area while the month is visible
    for (let n = 0; n < days; n++) {
        const d = new Date(+t0 + n * DAY), xx = x(d), wd = d.getUTCDay(), we = off(d);
        if (noAxis) {
            // without a date axis: the number of the chain's working day, a line every 5
            const k = Math.round((d - E0) / DAY) + 1;
            if (n === 0) hdr.append(s("text", { x: 8, y: 20, fill: "var(--soft)", "font-size": 13, "font-weight": 600 }, `${T("parked · ≈ ")}${view.estimate ?? 0}${T(" working days if started · days from the start")}`));
            if (k >= 1 && (k - 1) % 5 === 0) { svg.append(s("line", { x1: xx, y1: L.head, x2: xx, y2: H, stroke: "var(--line)" })); hdr.append(s("line", { x1: xx, y1: L.head - 22, x2: xx, y2: L.head, stroke: "var(--line)" })); }
            // narrow zoom: a number on every 5th (10th at month zoom) day, at the line
            if (k >= 1 && !narrow) hdr.append(s("text", { x: xx + dayW / 2, y: L.head - 10, fill: "var(--muted)", "font-size": 11.5, "text-anchor": "middle" }, k));
            else if (k >= 1 && (k - 1) % (tiny ? 10 : 5) === 0) hdr.append(s("text", { x: xx + 3, y: L.head - 10, fill: "var(--muted)", "font-size": 11.5 }, k));
            continue;
        }
        if (we && !tiny) svg.append(s("rect", { x: xx, y: L.head, width: dayW, height: H - L.head, fill: "var(--hi)", opacity: 0.025 }));
        if (wd === 1) { if (!tiny) svg.append(s("line", { x1: xx, y1: L.head, x2: xx, y2: H, stroke: "var(--line)" })); hdr.append(s("line", { x1: xx, y1: L.head - 22, x2: xx, y2: L.head, stroke: "var(--line)" })); }
        if (d.getUTCMonth() !== month) {
            const first = month === -1;
            month = d.getUTCMonth();
            // month zoom: a month is ≈120 px — the year only on the first month and on January
            const label = s("text", { x: xx + 6, y: 20, fill: "var(--soft)", "font-size": 13, "font-weight": 600 }, tiny && !first && month !== 0 ? MONTHS[month] : `${MONTHS[month]} ${d.getUTCFullYear()}`);
            monthLabels.push({ el: label, x0: xx });
            hdr.append(label);
            hdr.append(s("line", { x1: xx, y1: 4, x2: xx, y2: L.head, stroke: "var(--line2)" }));
            if (tiny) svg.append(s("line", { x1: xx, y1: L.head, x2: xx, y2: H, stroke: "var(--line)" }));
        }
        // a day number on every day; week zoom — the date of each Monday at its tick; month zoom — months and Monday ticks only
        if (!narrow) hdr.append(s("text", { x: xx + dayW / 2, y: L.head - 10, fill: we ? "var(--dim)" : "var(--muted)", "font-size": 11.5, "text-anchor": "middle" }, d.getUTCDate()));
        else if (!tiny && wd === 1) hdr.append(s("text", { x: xx + 3, y: L.head - 10, fill: "var(--muted)", "font-size": 11.5 }, d.getUTCDate()));
    }
    hdr.append(s("line", { x1: 0, y1: L.head - 0.5, x2: W, y2: L.head - 0.5, stroke: "var(--line2)" }));
    const arrows = s("g"), bars = s("g");
    svg.append(arrows, bars);
    // the pinned load canvas: the same grid of days, its own labels
    const labels2 = h("div", { class: "labels" });
    const body2 = s("svg", { width: W, height: Math.max(1, LH - L.head), viewBox: `0 0 ${W} ${Math.max(1, LH - L.head)}` });
    const svg2 = s("g", { transform: `translate(0,${-L.head})` }), arrows2 = s("g"), bars2 = s("g");
    body2.append(svg2);
    if (loadPin) {
        for (let n = 0; n < days; n++) {
            const d = new Date(+t0 + n * DAY), xx = x(d);
            if (isOff(d) && !tiny) svg2.append(s("rect", { x: xx, y: L.head, width: dayW, height: LH - L.head, fill: "var(--hi)", opacity: 0.025 }));
            if (tiny ? d.getUTCDate() === 1 : d.getUTCDay() === 1) svg2.append(s("line", { x1: xx, y1: L.head, x2: xx, y2: LH, stroke: "var(--line)" }));
        }
        svg2.append(arrows2, bars2);
    }

    const show = (i, ev) => {
        const st = STATUS[i.status] ?? STATUS.plan;
        tip.innerHTML = "";
        put(tip, h("b", {}, i.title), h("span", { class: "m kid" }, idOf(i)), h("div", { class: "m" }, `${when(i)} · ${i.waitingOwner ? T("waits for a decision") : i.waitingExternal ? T("waits for something external") : st.label}${i.who && people.get(i.who) ? ` · ${people.get(i.who).name}` : ""}`),
            i.ghost ? h("div", { class: "m" }, `${T("a stage of plan «")}${i.planTitle}${T("» — an input of this plan; click — open its plan")}`) : null,
            effort(i) ? h("div", { class: "m" }, `${T("effort: ")}${effort(i)}`) : null,
            (i.waitingOwner || i.waitingExternal) && i.why ? h("div", { class: "w", style: `color:${i.waitingOwner ? "#fbbf24" : "#93c5fd"}` }, `${i.waitingOwner ? T("waits for a decision") : T("waits")}: `, mdInline(i.why, view, null, 160)) : null,
            i.early?.length ? h("div", { style: "color:color-mix(in oklab, #f87171 70%, var(--text))" }, `${T("started, but not deployed: ")}${i.early.map((k) => byKey.get(k)?.title ?? k).join("; ")}`) : null,
            i.be && +i.be !== +i.e ? h("div", { class: "m" }, `${T("baseline ")}${fmtS(i.baseStart)} – ${fmtS(i.baseEnd)}${slipWd(i.e, i.be) ? ` · ${i.e < i.be ? T("earlier") : T("later")}${T(" by ")}${Math.abs(slipWd(i.e, i.be))}${T(" working days")}` : ""}`) : null,
            i.slack != null ? h("div", { class: "m" }, i.critical ? T("critical path") : `${T("slack ")}${i.slack}${T(" working days")}`) : null,
            i.parked ? h("div", { class: "m" }, `${i.est === null ? T("no estimate") : `${T("estimate ")}${i.est}${T(" working days")}`} · ${parkWho(view, i)}`) : null,
            i.unplanned ? h("div", { style: "color:color-mix(in oklab, #c4b5fd 70%, var(--text))" }, `${T("unplanned: ")}${i.unplanned.why}${i.unplanned.from ? `${T(" · source: ")}${i.unplanned.from}` : ""}`) : null,
            i.waits?.length ? h("div", { class: "m" }, `${T("after: ")}${i.waits.map((k) => byKey.get(k)?.title ?? k).join("; ")}`) : null,
            i.now ? h("div", { class: "nw" }, T("remaining: "), ...nowNodes(view, i.now, null, 160)) : null,
            // cut (plan-cut-lint): open inputs later than the stage end — at most three in the tooltip, the rest as a count
            i.cut?.length ? h("div", { class: "cut" }, `${T("cut: ")}${i.cut.slice(0, 3).map((n) => `${T("waits for ")}${n.id}${T(" (forecast ")}${fmtS(n.end)})`).join(", ")}${i.cut.length > 3 ? `${T(" and ")}${i.cut.length - 3} more` : ""}`) : null,
            i.agent ? h("div", { class: "m ag" }, `${T("agent: ")}${agentText(i.agent)}`) : null,
            // pilots: the state label (pilotStatus); on pause — "paused: <why>" with the class paused, overdue is not counted
            ...(i.pilots ?? []).filter((p) => p.state === "open").map((p) => h("div", { class: "pl" }, `${T("pilot P-")}${p.n}: `, mdInline(p.title, view, null, 120),
                p.paused ? h("span", { class: "paused" }, ` · ${pilotPausedText(p)}`) : ` · ${pilotStatus(p).label}`,
                !p.paused && p.next ? `${T(" · check ")}${pilotNextText(p.next)}` : null,
                pilotCoverageText(p) != null ? ` · ${pilotCoverageText(p)}` : null, pilotThOkText(p) != null ? ` · ${pilotThOkText(p)}` : null, pilotWaveText(p))),
            i.rollout && rolloutText(i.rollout) ? h("div", { class: "m ro" }, rolloutText(i.rollout)) : null,
            i.note ? h("div", { class: "d" }, mdInline(i.note, view, null, 160)) : null,
            i.effect ? h("div", {}, T("effect: "), mdInline(i.effect, view)) : null);
        place(ev);
    };
    const place = (ev) => {
        tip.style.display = "block";
        tip.style.left = `${Math.min(ev.clientX + 14, window.innerWidth - 400)}px`;
        tip.style.top = `${ev.clientY + 14}px`;
    };
    // a plan's bar on "All plans" (collapsed or the group row's): the same tooltip as a stage's — planned (baseline) and forecast/actual dates, the slip,
    // the milestone, stages and done, how many wait for a decision. Text only (h puts strings as text nodes)
    const showPlan = (p, ev) => {
        const { g, own, ms } = p, d2 = (d) => (d ? fmt(d) : "—");
        tip.replaceChildren();
        put(tip, h("b", {}, g.title), h("span", { class: "m kid" }, g.key),
            h("div", { class: "m pp" }, p.ba || p.bb ? `${T("planned (baseline): ")}${d2(p.ba)} – ${d2(p.bb)}` : T("no baseline")),
            p.a ? h("div", { class: "m pf" }, `${p.endActual ? T("actual: ") : T("forecast: ")}${fmt(p.a)}${p.startActual && !p.endActual ? T(" (actual)") : ""} – ${fmt(p.b)}`) : null,
            p.a && (p.ba || p.bb) ? h("div", { class: "psl", style: p.slip > 0 ? "color:color-mix(in oklab, #f87171 70%, var(--text))" : null },
                p.slip ? `${T("slip against the baseline: ")}${p.slip > 0 ? "+" : ""}${p.slip}${T(" working days")}` : T("on baseline")) : null,
            ms ? h("div", { class: "m pms" }, `${T("milestone: ")}${ms.title} — ${fmtS(ms.end)}${ms.be ? (slipWd(ms.e, ms.be) ? `${T(" (baseline ")}${fmtS(ms.baseEnd)})` : T(" (on baseline)")) : ""}`) : null,
            h("div", { class: "m" }, `${own.length}${T(" stages · ")}${p.pct}${T(" % done")}`),
            p.wait ? h("div", { class: "w", style: "color:#fbbf24" }, `${T("stages waiting for a decision: ")}${p.wait}`) : null);
        place(ev);
    };
    const open = (i) => {
        state.pinned = i.key;
        state.probe?.(null); // the row under the cursor goes away with the panel's previous content — mouseleave will not come
        fillPanel(ctl.body, i, { view, people, byKey, idOf, linkOf, mdOf, onClose: close, go, focus: (k) => { focus(k); probe(k); }, notice: state.stageNotice?.key === i.key ? state.stageNotice.text : null });
        ctl.show();
        paint(i.key);
        if (typeof history !== "undefined" && location.protocol.startsWith("http")) { const k = idOf(i).split("/").slice(1).join("/"); if (!view.groups) history.replaceState(history.state, "", `#${k}`); }
        for (const r of labels.querySelectorAll(".lrow")) r.classList.toggle("sel", r.dataset.key === i.key);
    };

    const close = () => {
        if (!state.pinned) return;
        ctl.hide(); state.pinned = null; state.stageNotice = null; paint(null); state.probe?.(null);
        for (const r of labels.querySelectorAll(".lrow.sel")) r.classList.remove("sel");
        if (typeof history !== "undefined" && location.protocol.startsWith("http")) history.replaceState(null, "", location.pathname + location.search);
    };
    state.closeStage = close;
    // navigation to a stage from the panel (inputs/outputs, a link to a stage in a description): the same open, the bar — into the visible area; the step — into history,
    // the browser's "back" returns to the previous stage. It is searched in the whole view: a stage hidden by a filter (who · show · track · collapsed plan)
    // is opened, and the hiding filter is removed — with a note in the panel of what was removed. The stage is not in the view (another plan) — false: an ordinary navigation
    const reveal = (it) => { const f = root.querySelector(".frame"); if (f) { f.scrollLeft = Math.max(0, x(it.s) - LEAD); f.scrollTop = Math.max(0, (it.y ?? 0) - L.head - 4 * L.row); } };
    const groupOf = (it) => view.tracks.find((t) => t.key === it.track)?.group;
    // remove what hides the stage; → labels of what was removed (empty — the stage is visible)
    const unhide = (it) => {
        const off = [];
        if (filter.who && it.who !== filter.who) { filter.who = null; off.push(T("«who»")); }
        if (showF && !showF(it)) { filter.show = null; off.push(T("«show»")); }
        if (hidden.delete(it.track)) off.push(T("hidden track"));
        const g = groupOf(it);
        if (g && collapsed.delete(g)) off.push(T("collapsed plan"));
        return off;
    };
    const openFound = (it) => {
        const off = unhide(it);
        if (!off.length) { open(it); reveal(it); return; }
        state.pinned = it.key; state.revealKey = it.key;
        state.stageNotice = { key: it.key, text: `${T("the stage was hidden by a filter — removed: ")}${off.join(", ")}` };
        rerender();
    };
    const findAny = (want) => allItems.find((i) => i.key === want || idOf(i) === want);
    const go = (plan, key) => {
        const it = findAny(`${plan}/${key}`);
        if (!it) return false;
        if (it.key !== state.pinned && typeof history !== "undefined" && location.protocol.startsWith("http")) {
            // the current stage — into the history entry we are leaving: without this "back" does not return the first stage (opened by a click on a bar)
            if (state.pinned) history.replaceState({ planStage: state.pinned }, "");
            history.pushState({ planStage: it.key }, "", view.groups ? location.href : `#${key}`);
        }
        openFound(it);
        return true;
    };
    state.onPop = (e) => {
        const want = e.state?.planStage ?? (!view.groups && location.hash.length > 1 ? decodeURIComponent(location.hash.slice(1)) : null);
        if (!want) return close();
        const it = findAny(want);
        if (it) return openFound(it);
        // a stage in the address that is not in the view (erased, a typo in the link): we do not close the panel silently — we say what is missing
        if (state.pinned) ctl.body.querySelector(".desc")?.before(h("div", { class: "gonote" }, `${T("stage ")}${want}${T(" is not in this view")}`));
    };
    if (!state.historyHooked && typeof addEventListener !== "undefined") { state.historyHooked = true; addEventListener("popstate", (e) => state.onPop?.(e)); }

    // the stage's chain: everything it waits for, and everything that waits for it
    const up = new Map([...items.map((i) => [i.key, i.waits ?? []]), ...ghosts.map((g) => [g.key, []])]);
    const down = new Map([...items, ...ghosts].map((i) => [i.key, []]));
    for (const i of items) for (const k of i.waits ?? []) down.get(k)?.push(i.key);
    const walk = (k, edges) => { const seen = new Set(); const st = [k]; while (st.length) for (const n of edges.get(st.pop()) ?? []) if (!seen.has(n)) { seen.add(n); st.push(n); } return seen; };
    // chain highlight — with a glow, without dimming the rest; the cursor leaving removes it with a delay, so that
    // moving between neighbouring stages does not flicker (a new mouseenter cancels the removal)
    let current = null, clearTimer = 0;
    const paint = (k) => {
        if (k === current) return;
        current = k;
        const chain = k ? new Set([k, ...walk(k, up), ...walk(k, down)]) : null;
        for (const g of bars.querySelectorAll("[data-key]")) { g.classList.toggle("glow", !!chain?.has(g.dataset.key)); g.classList.toggle("self", g.dataset.key === k); }
        for (const a of arrows.querySelectorAll("path")) a.classList.toggle("glow", !!chain && chain.has(a.dataset.from) && chain.has(a.dataset.to));
        for (const r of labels.querySelectorAll(".lrow")) { r.classList.toggle("chain", !!chain?.has(r.dataset.key)); r.classList.toggle("self", r.dataset.key === k); }
    };
    // a click on a stage pins its chain while the panel is open
    // the stage under the cursor — in state: a redraw with fresh data puts the highlight and the tooltip back
    // an input/output under the cursor in the panel: the stage itself and its link to the open one (state.pinned) — with the class probe
    const probe = (k) => {
        const p = state.pinned;
        for (const g of bars.querySelectorAll("[data-key]")) g.classList.toggle("probe", g.dataset.key === k);
        for (const r of labels.querySelectorAll(".lrow")) r.classList.toggle("probe", r.dataset.key === k);
        for (const a of arrows.querySelectorAll("path")) a.classList.toggle("probe", !!k && !!p && ((a.dataset.from === k && a.dataset.to === p) || (a.dataset.from === p && a.dataset.to === k)));
    };
    state.probe = probe;
    const focus = (k) => {
        clearTimeout(clearTimer);
        if (k) { state.hover = k; paint(k); }
        else clearTimer = setTimeout(() => { state.hover = null; paint(state.pinned ?? null); }, 150);
    };

    // labels stand at the same coordinate as the canvas row: gaps between tracks do not break the alignment
    labels.style.height = `${H - L.head}px`;
    const labAt = (yy, el) => { el.style.position = "absolute"; el.style.top = `${yy - L.head}px`; el.style.left = "0"; el.style.right = "0"; labels.append(el); };
    labels2.style.height = `${Math.max(1, LH - L.head)}px`;
    const labAt2 = (yy, el) => { el.style.position = "absolute"; el.style.top = `${yy - L.head}px`; el.style.left = "0"; el.style.right = "0"; labels2.append(el); };
    const groupBar = new Map(); // plan → its bar on the canvas (y, start, end, collapsed): arrows between collapsed plans
    const planInfo = new Map(); // plan → what its tooltip shows (showPlan): a redraw puts the tooltip back
    for (const r of [...rows, ...lrows]) {
        if (r.kind === "group") {
            // own — all stages of the plan (r.whole): the row and the bar describe the plan whatever the who/show filters
            const { g, whole: own } = r, shut = collapsed.has(g.key), dated = own.filter((i) => i.s);
            const a = new Date(Math.min(...dated.map((i) => i.s))), b = new Date(Math.max(...dated.map((i) => i.e)));
            const pct = Math.round((100 * own.reduce((acc, i) => acc + (STATUS[i.status]?.fill ?? 0), 0)) / own.length);
            const wait = own.filter((i) => i.waitingOwner).length;
            // the plan's baseline: from the earliest baseline start to the latest baseline end of its stages (no stage baselines — the milestone's baseline end);
            // the slip — of the milestone against its baseline; without a milestone or a milestone without a baseline (added after it) — of the plan's
            // last end against the latest baseline end; no baseline at all — no slip (and no "on baseline")
            const based = own.filter((i) => i.bs && i.be);
            const ba = based.length ? new Date(Math.min(...based.map((i) => i.bs))) : null;
            const mk = g.milestone?.key ?? g.milestone, ms = mk ? own.find((i) => i.key === `${g.key}/${mk}`) : null;
            const bb = based.length ? new Date(Math.max(...based.map((i) => i.be))) : ms?.be ?? null;
            const slip = !dated.length ? 0 : ms?.e && ms.be ? slipWd(ms.e, ms.be) : slipWd(b, bb);
            const slipTxt = slip ? `${slip > 0 ? "+" : ""}${slip}${T(" wd")}` : "";
            const info = { g, own, a: dated.length ? a : null, b: dated.length ? b : null, ba, bb, ms, slip, pct, wait,
                startActual: dated.some((i) => +i.s === +a && i.status !== "plan"), endActual: own.every((i) => i.status === "done" || i.dropped) };
            planInfo.set(g.key, info);
            labAt(r.y, h("div", { class: "lgroup", "data-plan": g.key, title: g.title, onclick: () => { shut ? collapsed.delete(g.key) : collapsed.add(g.key); rerender(); } },
                h("span", { class: "tw" }, shut ? "▸" : "▾"),
                // the title on the first line; the second — the plan's key together with its dates: key · first start – last end · slip against the baseline
                h("span", { class: "t" }, h("span", { class: "tt one" }, g.title),
                    h("span", { class: "gd" }, h("span", { class: "k" }, g.key),
                        dated.length ? ` · ${fmt(a)} – ${fmt(b)}` : "", slip ? h("span", { class: slip > 0 ? "sl late" : "sl" }, ` · ${slipTxt}`) : null)),
                h("a", { class: "go", href: `${B(view)}/p/${encodeURIComponent(g.key)}`, title: T("open the plan"), onclick: (ev) => ev.stopPropagation() }, "↗"),
                // a set (/all?plans=…): the group order — as in the address, ↑ ↓ move the plan and replace the address
                view.subset ? h("span", { class: "mv" }, ...[[-1, "↑", T("up")], [1, "↓", T("down")]].map(([d, t, ti]) => { const i = view.subset.indexOf(g.key), j = i + d;
                    return h("button", { class: "mvb", type: "button", title: `${T("plan ")}${ti}`, "data-move": String(d), disabled: i < 0 || j < 0 || j >= view.subset.length ? "" : null,
                        onclick: (ev) => { ev.stopPropagation(); moveInSubset(view, i, j); } }, t); })) : null,
                wait ? h("span", { class: "own" }, `${T("waits for ")}${wait}`) : null, h("span", { class: "pct" }, `${own.length}${T(" stages · ")}${pct} %`)));
            svg.insertBefore(s("rect", { x: 0, y: r.y, width: W, height: L.track, fill: "var(--hi)", opacity: 0.04 }), arrows);
            if (!dated.length) continue; // all stages of the group are parked — no bar
            const bw = span(a, b, 2);
            // the plan's bar with everything on it — one hover target: the tooltip (showPlan) as for a stage
            const pg = s("g", { class: "plan", "data-plan": g.key });
            if (shut && ba && bb && (+ba !== +a || +bb !== +b)) pg.append(s("rect", { x: x(ba) + pd(2), y: r.y + 7, width: span(ba, bb, 2), height: 22, rx: 5, fill: "var(--soft)", opacity: 0.18 }));
            pg.append(s("rect", { class: "pbar", x: x(a) + pd(2), y: r.y + 11, width: bw, height: 14, rx: 4, fill: "var(--faint)", opacity: 0.45 }));
            pg.append(s("rect", { x: x(a) + pd(2), y: r.y + 11, width: Math.max(3, Math.round((bw * pct) / 100)), height: 14, rx: 4, fill: "var(--soft)", opacity: 0.8 }));
            groupBar.set(g.key, { y: r.y, a, b, shut });
            // the milestone: a diamond at its forecast end; its shift against the baseline in working days after the bar
            if (shut && ms?.e) {
                const mx = x(ms.e) + dayW - pd(2);
                pg.append(s("path", { class: "ms", d: `M${mx},${r.y + 9} l6,9 l-6,9 l-6,-9 z`, fill: slip > 0 ? "#f87171" : "#fde68a" }));
                if (slip && !tiny) pg.append(s("text", { class: "slip", x: Math.max(mx, x(b) + dayW) + 10, y: r.y + 22, fill: slip > 0 ? "#f87171" : "var(--soft)", "font-size": 11, "font-weight": 600 }, slipTxt));
            }
            pg.addEventListener("mousemove", (ev) => { state.tip = { plan: g.key, x: ev.clientX, y: ev.clientY }; showPlan(info, ev); });
            pg.addEventListener("mouseleave", () => { tip.style.display = "none"; state.tip = null; });
            bars.append(pg);
            continue;
        }
        if (r.kind === "loadhead") {
            const [la, sv, ar] = r.pin ? [labAt2, svg2, arrows2] : [labAt, svg, arrows];
            la(r.y, h("div", { class: "ltrack lload" }, h("span", { class: "lt" }, T("Load")), h("span", { class: "pct" }, view.groups || !view.loadAll ? T("open stages per day") : T("per day: this plan / total")),
                h("button", { class: "tb pin", title: r.pin ? T("move the load back to the end of the canvas") : T("pin the load as a panel under the Gantt (the choice is kept in the browser)"),
                    onclick: () => { LS.set("plan.loadPin", !r.pin); rerender(); } }, icon("pin"))));
            sv.insertBefore(s("rect", { x: 0, y: r.y, width: W, height: L.track, fill: "var(--hi)", opacity: 0.04 }), ar);
            continue;
        }
        if (r.kind === "load") {
            const [la, bs] = r.pin ? [labAt2, bars2] : [labAt, bars];
            const p = r.p, poff = new Set(p.off ?? []);
            la(r.y, h("div", { class: "lrow", onclick: () => { filter.who = filter.who === p.key ? null : p.key; rerender(); } },
                h("i", { class: "who-dot", style: `background:${p.color}` }), h("span", { class: "t" }, p.name)));
            const mine = allItems.filter((i) => i.who === p.key && i.status !== "done" && i.status !== "reported" && i.s);
            for (let n = 0; n < days; n++) {
                const dd = new Date(+t0 + n * DAY), key = dd.toISOString().slice(0, 10);
                if (off(dd) || poff.has(key)) {
                    if (poff.has(key) && !narrow) bs.append(s("text", { x: x(dd) + dayW / 2, y: r.y + L.row / 2 + 4, fill: "var(--faint)", "font-size": 10, "text-anchor": "middle" }, T("off")));
                    continue;
                }
                // cell: "this plan / total across all plans"; color — by "total" (overload is a property of the person, not of the plan)
                const here = mine.filter((i) => i.s <= dd && i.e >= dd);
                const everywhere = view.loadAll?.[p.key]?.[key] ?? here.map((i) => `${idOf(i)} — ${i.title}`);
                const c = here.length, total = Math.max(c, everywhere.length);
                if (!total) continue;
                const col = total >= 3 ? "#ef4444" : total === 2 ? "#f59e0b" : "#22c55e";
                const label = view.groups || total === c ? String(total) : `${c}/${total}`;
                // narrow zoom: the cell without its number (the tooltip keeps it), month zoom — edge to edge
                const cp = narrow ? (tiny ? 0 : 1) : 2;
                const cell = s("rect", { x: x(dd) + cp, y: r.y + L.row / 2 - 10, width: dayW - 2 * cp, height: 20, rx: narrow ? 1 : 4, fill: col, opacity: total >= 2 ? 0.75 : 0.35 });
                cell.append(s("title", {}, `${p.name}, ${fmt(dd)}: ${view.groups ? `${total}` : `${T("in this plan ")}${c}${T(" of ")}${total}`}\n${everywhere.join("\n")}`));
                bs.append(cell);
                if (!narrow) bs.append(s("text", { x: x(dd) + dayW / 2, y: r.y + L.row / 2 + 4, fill: "#0b1220", "font-size": label.length > 2 ? 10 : 11, "font-weight": 700, "text-anchor": "middle", "pointer-events": "none" }, label));
            }
            continue;
        }
        if (r.kind === "ghosthead") {
            labAt(r.y, h("div", { class: "ltrack ghost", title: T("stages of other plans that this plan's stages wait for: the dates are from their plan") }, h("span", { class: "t" }, T("Inputs from other plans"))));
            continue;
        }
        if (r.kind === "ghost") {
            const g = r.i, st = STATUS[g.status] ?? STATUS.plan, w = g.s ? span(g.s, g.e, 3) : 0, href = stageHref(view, g.plan, g.key.slice(g.plan.length + 1));
            labAt(r.y, h("div", { class: "lrow ghost", "data-key": g.key, title: `${g.key} — ${g.title}${T(" (plan «")}${g.planTitle}»)`, onmouseenter: () => focus(g.key), onmouseleave: () => focus(null) },
                h("span", { class: "mk" }, st.mark), h("span", { class: "t" }, h("a", { class: "tx one", href }, g.title), h("span", { class: "k" }, g.key))));
            const gg = s("g", { "data-key": g.key, class: "ghost", style: "cursor:pointer" });
            gg.append(s("rect", { x: 0, y: r.y, width: W, height: L.row, fill: "transparent" }));
            const body = s("g", { class: "body" });
            if (g.s) body.append(s("rect", { x: x(g.s) + pd(3), y: r.y + L.row / 2 - 8, width: w, height: 16, rx: 5, fill: g.color, stroke: g.color }));
            else body.append(s("text", { x: x(today) + dayW, y: r.y + L.row / 2 + 4, fill: "var(--muted)", "font-size": 11.5, "font-style": "italic" }, parkText(g)));
            gg.append(body);
            gg.addEventListener("mousemove", (ev) => { state.tip = { key: g.key, x: ev.clientX, y: ev.clientY }; show(g, ev); });
            gg.addEventListener("mouseenter", () => focus(g.key));
            gg.addEventListener("mouseleave", () => { tip.style.display = "none"; state.tip = null; focus(null); });
            gg.addEventListener("click", () => { location.href = href; });
            bars.append(gg);
            continue;
        }
        if (r.kind === "track") {
            const { t, own } = r, dated = own.filter((i) => i.s);
            const a = new Date(Math.min(...dated.map((i) => i.s))), b = new Date(Math.max(...dated.map((i) => i.e)));
            const pct = Math.round((100 * own.reduce((acc, i) => acc + (STATUS[i.status]?.fill ?? 0), 0)) / own.length);
            labAt(r.y, h("div", { class: "ltrack", style: `box-shadow:inset 4px 0 0 ${t.color}`, title: `${t.title}${T(" — track ")}${t.group ?? view.plan}:${t.key.split("/").at(-1)}` }, h("span", { class: "t" }, t.title), h("span", { class: "pct" }, `${pct} %`)));
            svg.insertBefore(s("rect", { x: 0, y: r.y, width: W, height: L.track, fill: t.color, opacity: 0.07 }), arrows);
            if (dated.length) bars.append(s("rect", { x: x(a) + pd(2), y: r.y + 14, width: span(a, b, 2), height: 8, rx: 4, fill: t.color, opacity: 0.55 }));
            continue;
        }
        const i = r.i, st = STATUS[i.status] ?? STATUS.plan, w = i.s ? span(i.s, i.e, 3) : 0;
        const parkBadge = i.parked && !noAxis;
        // a stage's open pilots — an icon of the worst state (late > waiting > today > paused > going),
        // details — in the tooltip and the panel; the stage's rollout — a badge as text and a bar (the bar only with a target),
        // other units — in the badge tooltip; pause: overdue is not counted, "paused: <why>" — in the tooltip
        const pOpen = (i.pilots ?? []).filter((p) => p.state === "open");
        const pWorst = pOpen.length ? pOpen.reduce((a, p) => PILOT_WORST[pilotStatus(p).k] < PILOT_WORST[pilotStatus(a).k] ? p : a) : null;
        const roTxt = i.rollout ? rolloutText(i.rollout) : "", roEx = roTxt && i.rollout ? (i.rollout.waves ?? []).filter((x) => x.excluded) : [];
        // Kaiten card: the "C-n" badge at the row of a linked stage; warn — the card in Kaiten is done, but the stage is open
        const cardWarn = cardDoneOpen(i);
        const bdAny = i.early?.length || i.waitingOwner || i.waitingExternal || parkBadge || i.unplanned || pOpen.length || !!roTxt || !!i.card;
        labAt(r.y, h("div", { class: "lrow", "data-key": i.key, onclick: () => open(i), onmouseenter: () => focus(i.key), onmouseleave: () => focus(null) },
            h("span", { class: "mk" }, st.mark),
            // the title on the first line (one line, ellipsis), the id on the second under it; with badges — the id shares the second line with them
            // (the row height is fixed, L.row: a third line does not fit); the "waits…" and "before input" badges — as before, on that line
            h("span", { class: "t", title: `${idOf(i)} — ${i.title}${i.note || i.status === "done" ? "" : T(" — no context")}${i.now ? `${T("\nremaining: ")}${i.now.text}${nowWhen(i.now)}` : ""}` },
                h("span", { class: "tx one" }, h("span", { class: i.note || i.status === "done" ? null : "nonote" }, i.title)),
                bdAny ? h("span", { class: "bd" }, h("span", { class: "k" }, view.groups ? idOf(i) : i.key),
                    pOpen.length ? pilotBadge(pWorst, pOpen.map((p) => `P-${p.n}: ${p.title} · ${p.paused ? pilotPausedText(p) : pilotStatus(p).label}`).join("\n")) : null,
                    ...pOpen.filter((p) => pilotCoverageText(p) != null).map((p) => h("span", { class: "pilcov", "data-p": p.id, title: `P-${p.n}: ${pilotCoverageText(p)}` }, ...pilotCoverageNodes(p))),
                    roTxt ? h("span", { class: "pilcov roline", title: [roTxt, ...roEx.map(rolloutExcludedText)].join(" · ") }, ...rolloutNodes(i.rollout)) : null,
                    // Kaiten card: C-n, in the tooltip — the title and the column; warn — "done in Kaiten, stage open" (a "Hanging" mismatch)
                    i.card ? h("span", { class: `own card${cardWarn ? " warn" : ""}`, title: [i.card.title, i.card.column, cardWarn ? T("done in Kaiten, stage open") : null].filter(Boolean).join(" · ") }, `C-${i.card.n}`) : null,
                    // unplanned: appeared after the baseline (a mark or the first baseline snapshot) — where from, in the tooltip
                    i.unplanned ? h("span", { class: "own unpl", title: `${T("unplanned: ")}${i.unplanned.why}` }, T("unplanned")) : null,
                    parkBadge ? h("span", { class: "own park", title: parkWho(view, i) }, T("parked")) : null,
                    i.early?.length ? h("span", { class: "own bad", title: `${T("started, but not deployed: ")}${i.early.map((k) => byKey.get(k)?.title ?? k).join("; ")}` }, T("before input")) : null,
                    i.waitingOwner ? h("span", { class: "own" }, T("waits for a decision")) : i.waitingExternal ? h("span", { class: "own ext", title: i.why }, T("waits for something external")) : null)
                    : h("span", { class: "k" }, view.groups ? idOf(i) : i.key)),
            i.who && people.get(i.who) ? h("span", { class: "who", title: people.get(i.who).name, style: `background:${people.get(i.who).color}` }, people.get(i.who).name.slice(0, 1)) : null,
            i.days != null ? h("span", { class: "dn", title: effort(i) }, `${i.days}${T(" d")}`) : i.parked && i.est !== null ? h("span", { class: "dn", title: `${T("estimate ")}${i.est}${T(" working days")}` }, `≈${i.est}${T(" d")}`) : null));
        const g = s("g", { "data-key": i.key, ...(i.cut?.length ? { class: "cut" } : {}), style: "cursor:pointer" });
        g.append(s("rect", { x: 0, y: r.y, width: W, height: L.row, fill: "transparent" }));
        if (i.bs && (+i.bs !== +i.s || +i.be !== +i.e))
            // baseline — a shadow behind the bar: where the stage stood before the journal's events
            g.append(s("rect", { x: x(i.bs) + pd(3), y: r.y + L.row / 2 - 11, width: span(i.bs, i.be, 3), height: 22, rx: 6, fill: "var(--soft)", opacity: 0.13 }));
        // promises (009): a thin tick at the promised moment on the stage row — its day in the plan time zone, within the
        // day by the hour; red when the forecast is later or the promise has passed; no tick when the day is outside the canvas
        if (i.promise?.due) {
            const pm = tzLocal(Date.parse(i.promise.due)), pday = toDate(pm.slice(0, 10));
            if (pday >= t0 && pday <= t1) {
                const px = x(pday) + (dayW * (+pm.slice(11, 13) + +pm.slice(14, 16) / 60)) / 24;
                const tick = s("line", { class: `pmk${i.promiseLate ? " late" : ""}`, x1: px, y1: r.y, x2: px, y2: r.y + L.row });
                tick.append(s("title", {}, `${T("promised ")}${i.promise.by ?? ""}`));
                g.append(tick);
            }
        }
        if (!i.s) {
            // a parked stage in a live plan: there is no bar — a label at today
            g.append(s("text", { x: x(today) + dayW, y: r.y + L.row / 2 + 4, fill: "var(--muted)", "font-size": 11.5, "font-style": "italic" }, parkText(i)));
            g.addEventListener("mousemove", (ev) => { state.tip = { key: i.key, x: ev.clientX, y: ev.clientY }; show(i, ev); });
            g.addEventListener("mouseenter", () => focus(i.key));
            g.addEventListener("mouseleave", () => { tip.style.display = "none"; state.tip = null; focus(null); });
            g.addEventListener("click", () => open(i));
            bars.append(g);
            continue;
        }
        const body = s("g", { class: "body" });
        g.append(body);
        body.append(s("rect", { x: x(i.s) + pd(3), y: r.y + L.row / 2 - 8, width: w, height: 16, rx: 5, fill: i.color, opacity: 0.32 }));
        if (st.fill) body.append(s("rect", { x: x(i.s) + pd(3), y: r.y + L.row / 2 - 8, width: Math.max(4, Math.round(w * st.fill)), height: 16, rx: 5, fill: i.color }));
        // outline — only for "waits" and with a gap from the bar, so as not to merge with its color; what it waits for — in the tooltip and the panel.
        // acceptance (010): a reported stage waits for a check — the amber outline, as "waits for a decision"
        const waitCol = i.waitingOwner || i.status === "reported" ? "#fbbf24" : i.waitingExternal ? "#93c5fd" : null;
        if (waitCol) g.append(s("rect", { x: x(i.s) + pd(3) - 3, y: r.y + L.row / 2 - 11, width: w + 6, height: 22, rx: 7, fill: "none", stroke: waitCol, "stroke-width": 2 }));
        // cut (plan-cut-lint): a dashed right edge at the bar's right end — the color and the dash in CSS (.cut .cutl)
        if (i.cut?.length) g.append(s("line", { class: "cutl", x1: barEnd(i), y1: r.y + L.row / 2 - 9, x2: barEnd(i), y2: r.y + L.row / 2 + 9 }));
        // text after the bar starts past its right edge (a bar's minimum width can reach past its last day at month zoom)
        let mx = Math.max(x(i.e) + dayW, barEnd(i) + 3) + (waitCol ? 3 : 0);
        const mark = (text, fill, size = 12, weight = 400) => { const el = s("text", { x: mx, y: r.y + L.row / 2 + 5, fill, "font-size": size, "font-weight": weight }, text); g.append(el); mx += text.length > 2 ? text.length * 7.2 + 6 : 15; };
        // done — a check mark inside the bar at the right edge; reported (010) — the question mark: the work is over, the check has not happened
        if ((i.status === "done" || i.status === "reported") && w >= 14) g.append(s("text", { x: x(i.s) + pd(3) + w - 5, y: r.y + L.row / 2 + 4.5, fill: "#0b1220", "font-size": 12, "font-weight": 700, "text-anchor": "end", "pointer-events": "none" }, i.status === "done" ? "✓" : "?"));
        if (i.critical) mark("◆", "#fde68a", 12);

        g.addEventListener("mousemove", (ev) => { state.tip = { key: i.key, x: ev.clientX, y: ev.clientY }; show(i, ev); });
        g.addEventListener("mouseenter", () => focus(i.key));
        g.addEventListener("mouseleave", () => { tip.style.display = "none"; state.tip = null; focus(null); });
        g.addEventListener("click", () => open(i));
        bars.append(g);
    }
    for (const i of items) for (const k of i.waits ?? []) {
        const src = byKey.get(k);
        if (src?.y == null || i.y == null || !src.s || !i.s) continue;
        if (i.y === src.y) continue;
        // a vertical line a bit left of the stage start: from the input bar (with a gap — from its tail at its end) down or up to the middle
        // of the stage bar, and a short segment into its start from the left; an input below the stage (another track) — the line goes up
        const down = i.y > src.y;
        const bx = x(i.s) + pd(3), vx = bx - 7, edge = down ? src.y + L.row - 7 : src.y + 7, mid = i.y + L.row / 2, endX = barEnd(src);
        const d = endX < vx ? `M${endX},${src.y + L.row / 2} H${vx} V${mid} H${bx}` : `M${vx},${edge} V${mid} H${bx}`;
        const bad = i.early?.includes(k); // started in fact, but this input is not closed
        const a = s("path", { class: `dep${bad ? " bad" : ""}`, "data-from": k, "data-to": i.key, d, fill: "none" });
        a.append(s("title", {}, bad ? `${i.title}${T(" started, but «")}${src.title}${T("» is not closed yet")}` : `${i.title}${T(" — after «")}${src.title}»`));
        arrows.append(a);
    }
    if (view.groups && collapsed.size) {
        const planOf = (k) => k.slice(0, k.indexOf("/")), seen = new Set();
        for (const i of items) for (const k of i.waits ?? []) {
            const to = planOf(i.key), from = planOf(k), A = groupBar.get(from), Bb = groupBar.get(to);
            if (from === to || !A || !Bb || !(A.shut || Bb.shut) || seen.has(`${k}>${i.key}`)) continue;
            seen.add(`${k}>${i.key}`);
            // from the end of the input stage to the start of the stage that waits for it: the dates of the stages; a folded side — on its plan's row,
            // an expanded side — on the stage's own row. A folded input leaves under its bar (over it when the stage is higher), not through the
            // milestone diamond and the "+N wd" label after the bar
            const src = byKey.get(k); if (!src?.e || !i.s) continue;
            const by = Bb.shut || i.y == null ? Bb.y + 18 : i.y + L.row / 2;
            const ay = A.shut || src.y == null ? (by > A.y ? A.y + L.track - 5 : A.y + 5) : src.y + L.row / 2;
            const ex = x(src.e) + dayW - pd(2), sx = x(i.s) + pd(2), vx = Math.max(ex + 6, sx - 8);
            const a = s("path", { class: "dep", "data-from": from, "data-to": to, d: `M${ex},${ay} H${vx} V${by} H${sx}`, fill: "none" });
            a.append(s("title", {}, `${i.title} (${to})${T(" — after «")}${src.title}» (${from})`));
            arrows.append(a);
        }
    }
    if (!noAxis && today >= t0 && today <= t1) {
        const tx = x(today) + dayW / 2;
        svg.append(s("line", { x1: tx, y1: L.head, x2: tx, y2: H, stroke: "#fbbf24", "stroke-width": 2, "stroke-dasharray": "4 3" }));
        if (loadPin) svg2.append(s("line", { x1: tx, y1: L.head, x2: tx, y2: LH, stroke: "#fbbf24", "stroke-width": 2, "stroke-dasharray": "4 3" }));
        hdr.append(s("line", { x1: tx, y1: L.head - 26, x2: tx, y2: L.head, stroke: "#fbbf24", "stroke-width": 2, "stroke-dasharray": "4 3" }));
        hdr.append(s("text", { x: tx + 5, y: L.head - 21, fill: "#fbbf24", "font-size": 10.5 }, T("today")));
    }

    // one scroll area in both directions: the header with dates sticks on top, the labels — on the left, the corner — to both
    const grid = h("div", { class: "grid", style: `grid-template-columns:var(--lw) ${W}px` },
        h("div", { class: "corner lhead" }, T("stage")), h("div", { class: "hdr" }, hdr), labels, h("div", { class: "body" }, body));
    const frame = h("div", { class: "frame", "data-keep": "frame" }, grid);
    if (allItems.length && !items.some((i) => !hidden.has(i.track)) && (filter.who || filter.show || hidden.size))
        work.append(h("div", { class: "nores" }, T("nothing matches the filter · "),
            h("button", { class: "tb", onclick: () => { filter.who = null; filter.show = null; hidden.clear(); rerender(); } }, T("reset"))));
    work.append(frame);
    // pinned load: the height is dragged by the top edge and kept in the browser; the horizontal scroll — shared with the Gantt
    let loadp = null;
    if (loadPin) {
        const rzh = h("div", { class: "rzh", title: T("load panel height — drag with the mouse") });
        loadp = h("div", { class: "loadp", "data-keep": "load" },
            h("div", { class: "grid", style: `grid-template-columns:var(--lw) ${W}px` }, labels2, h("div", { class: "body" }, body2)));
        const wrap = h("div", { class: "loadw" }, rzh, loadp);
        wrap.style.height = `${clamp(LS.get("plan.loadH", 170), 80, 600)}px`;
        rzh.onmousedown = (ev) => {
            ev.preventDefault();
            const y0 = ev.clientY, h0 = wrap.offsetHeight;
            let hh = h0;
            document.body.classList.add("plan-drag-v");
            const mm = (e) => { hh = clamp(h0 - (e.clientY - y0), 80, Math.max(120, innerHeight * 0.7)); wrap.style.height = `${hh}px`; };
            const mu = () => { removeEventListener("mousemove", mm); removeEventListener("mouseup", mu); document.body.classList.remove("plan-drag-v"); LS.set("plan.loadH", Math.round(hh)); };
            addEventListener("mousemove", mm); addEventListener("mouseup", mu);
        };
        work.append(wrap);
    }
    // a data refresh: an open panel is redrawn in place by key (the class open — before insertion into the DOM, without sliding in again)
    const pinned = state.pinned && items.find((i) => i.key === state.pinned);
    if (pinned) open(pinned); else state.pinned = null;
    // the scroll of the old canvas — a fresh state.scroll: the scroll event is asynchronous and might not have come before the redraw
    const was = !state.fresh && container.querySelector(".frame");
    if (was) state.scroll = { left: was.scrollLeft, top: was.scrollTop };
    if (state.zoomScroll) { state.scroll = state.zoomScroll; state.zoomScroll = null; } // a zoom switch: the old scroll is in the old scale (setZoom)
    mount(container, root, state);
    ctl.layout();
    if (state.hover && byKey.has(state.hover)) paint(state.hover);
    if (state.tip && byKey.has(state.tip.key)) show(byKey.get(state.tip.key), { clientX: state.tip.x, clientY: state.tip.y });
    else if (state.tip?.plan && planInfo.has(state.tip.plan)) showPlan(planInfo.get(state.tip.plan), { clientX: state.tip.x, clientY: state.tip.y });
    if (!state.opened && typeof location !== "undefined" && location.hash.length > 1) {
        state.opened = true;
        const want = decodeURIComponent(location.hash.slice(1));
        const it = items.find((i) => i.key === want || idOf(i) === want);
        if (it) { open(it); state.scroll = { left: it.s ? Math.max(0, x(it.s) - LEAD) : 0, top: Math.max(0, it.y - L.head - 4 * L.row) }; }
    }
    // the stage for which a filter was removed (openFound): the bar — into the visible area already in the new layout
    if (state.revealKey) { const it = byKey.get(state.revealKey); state.revealKey = null; if (it) state.scroll = { left: Math.max(0, x(it.s) - LEAD), top: Math.max(0, (it.y ?? 0) - L.head - 4 * L.row) }; }
    if (state.scroll) { frame.scrollLeft = state.scroll.left; frame.scrollTop = state.scroll.top; }
    else if (!noAxis && L.label + x(today) > frame.clientWidth - 8 * L.day) frame.scrollLeft = Math.max(0, x(today) - LEAD);
    for (let n = 0; n < monthLabels.length; n++) monthLabels[n].x1 = monthLabels[n + 1]?.x0 ?? W;
    const pinMonths = () => {
        const left = frame.scrollLeft;
        for (const m of monthLabels) {
            const w = m.el.getComputedTextLength?.() ?? 100;
            m.el.setAttribute("x", String(Math.max(m.x0 + 6, Math.min(left + 6, m.x1 - w - 8))));
            // a label wider than its (partial) month would run over the next month's label — hide it
            m.el.setAttribute("visibility", m.x1 - m.x0 < w + 14 ? "hidden" : "visible");
        }
    };
    pinMonths();
    frame.addEventListener("scroll", () => { state.scroll = { left: frame.scrollLeft, top: frame.scrollTop }; pinMonths(); if (loadp && loadp.scrollLeft !== frame.scrollLeft) loadp.scrollLeft = frame.scrollLeft; });
    if (loadp) { loadp.scrollLeft = frame.scrollLeft; loadp.addEventListener("scroll", () => { if (frame.scrollLeft !== loadp.scrollLeft) frame.scrollLeft = loadp.scrollLeft; }); }
    return root;
}
