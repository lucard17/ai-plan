// ui/lists.js — lists: "Hanging" (renderHanging), "Done" (renderDone), "Feed" (renderFeed); frame — ui/frame.js.
// Free text of records (why, description, log entry, effect, park reason) — inline markdown (mdInline, ui/panel.js).

const LISTS_CSS = `
.pg .hang{overflow:auto;flex:1 1 auto}
.pg .hang h3{color:var(--hi);font-size:15px;margin:16px 0 6px} .pg .hang h3 small{color:var(--muted);font-weight:400;margin-left:8px}
.pg .hang table{border-collapse:collapse;width:100%} .pg .hang td{border-top:1px solid var(--line);padding:7px 10px;vertical-align:top}
.pg .hang td.p{color:var(--muted);white-space:nowrap;width:1%} .pg .hang td.w{color:var(--soft);white-space:nowrap;width:1%;max-width:14em;overflow:hidden;text-overflow:ellipsis} .pg .hang td.w.none{color:var(--faint)} .pg .hang td.d{color:var(--muted);white-space:nowrap;width:1%}
.pg .hang .why{color:var(--soft)} .pg .hang .note{color:var(--muted);font-size:12.5px;margin-top:3px} .pg .hang a{color:color-mix(in oklab, #93c5fd 70%, var(--text))}
/* an id under the title of a table row ("For me"): the key as a small monospace line, like the side rail */
.pg .hang td .kid{display:block;margin-top:2px} .pg .hang td .kid a{font:11px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--faint);text-decoration:none}
.pg .hang td .kid a:hover{color:var(--hi);text-decoration:underline}
.pg .tip a,.pg .hang a{text-decoration:none}
.pg .hang td.p .cp{margin:4px 4px 0 0;padding:0 5px} .pg .hang td .kid .cp{margin:0 0 0 6px;padding:0 5px}
.pg .hang h3{scroll-margin-top:8px} .pg .hang .nw{color:color-mix(in oklab, #a5f3fc 70%, var(--text));font-size:12.5px;margin-top:3px}
.pg .hang tr.pl .late{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-weight:600} .pg .nw .late,.pg .nwc .late{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-weight:600} .pg .hang tr.pl .wt{color:var(--warn);font-weight:600}
/* promises (009): an open question past its due — the red late color on its "decide by … — overdue" why */
.pg .hang .why.late{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-weight:600}

.pg .top .per{display:flex;gap:6px}
.pg .done tr.st td{color:var(--muted)} .pg .done .stt{font-style:italic} .pg .done tr.sub td{border-top:1px dashed var(--line);font-size:13px;padding:5px 10px}
.pg .done tr.sub td:nth-child(2){padding-left:28px} .pg .done .fl{display:flex;gap:10px;align-items:center;margin-top:3px} .pg .done .au{color:color-mix(in oklab, #7dd3fc 70%, var(--text));font-size:12px} .pg .done .au.legacy{color:var(--faint);font-style:italic}
.pg .done .fold{background:none;border:1px solid var(--line2);color:var(--soft);border-radius:999px;padding:0 8px;font:inherit;font-size:11.5px;cursor:pointer;line-height:18px}
.pg .done .fold:hover,.pg .done .fold.on{border-color:var(--faint);color:var(--hi)}
.pg .ctl input[type=checkbox]{margin:0}
.pg .feed td.t{color:var(--muted);white-space:nowrap;width:1%;font-variant-numeric:tabular-nums}
.pg .feed td.au{white-space:nowrap;width:1%;color:color-mix(in oklab, #7dd3fc 70%, var(--text));font-size:12.5px} .pg .feed td.au.legacy{color:var(--faint);font-style:italic}
.pg .feed td.p{max-width:220px;overflow:hidden;text-overflow:ellipsis} .pg .feed td.p .ftl,.pg .feed td.p .kid{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pg .hang td .kid code{font-size:11px;color:var(--faint)}
.pg .feed td.e{white-space:nowrap;width:1%} .pg .feed .evk{font-size:11.5px;border-radius:4px;padding:1px 6px;background:var(--line);color:var(--soft)}
.pg .feed .evk.review{background:var(--warn);color:#111} .pg .feed .evk.wait{background:#93c5fd;color:#111} .pg .feed .evk.done{background:#166534;color:#dcfce7}
.pg .feed .evk.drop{background:#7f1d1d;color:#fee2e2} .pg .feed .evk.log{background:none;box-shadow:inset 0 0 0 1px var(--line2);color:var(--muted)}
.pg .feed .evk.park{background:var(--line2);color:var(--text)} .pg .feed .evk.unpark{background:#1e3a8a;color:color-mix(in oklab, #dbeafe 70%, var(--text))}
.pg .feed .evk.now{background:#164e63;color:color-mix(in oklab, #cffafe 70%, var(--text))} .pg .feed td.nw{color:color-mix(in oklab, #a5f3fc 70%, var(--text))}
.pg .feed .evk.pilot,.pg .feed .evk.check,.pg .feed .evk.extend{background:#312e81;color:color-mix(in oklab, #e0e7ff 70%, var(--text))} .pg .feed .evk.accept{background:#166534;color:#dcfce7} .pg .feed .evk.rollback{background:#7f1d1d;color:#fee2e2}
.pg .feed .back{display:inline-block;margin-left:6px;font-size:11.5px;color:color-mix(in oklab, #86efac 70%, var(--text))}
.pg .pager{display:flex;gap:10px;margin:14px 0 6px} .pg .pager a{color:color-mix(in oklab, #93c5fd 70%, var(--text));text-decoration:none}
.pg .feed .evk.ask,.pg .feed .evk.redirect,.pg .feed .evk.reopen{background:var(--warn);color:#111} .pg .feed .evk.answer,.pg .feed .evk.reanswer{background:#166534;color:#dcfce7} .pg .feed .evk.unask{background:var(--line2);color:var(--text)}
.pg .feed .evk.fix{background:#78350f;color:color-mix(in oklab, #fde68a 70%, var(--text))}

.pg .qs{overflow:auto;flex:1 1 auto}
.pg .qs h3{color:var(--hi);font-size:15px;margin:16px 0 8px} .pg .qs h3 small{color:var(--muted);font-weight:400;margin-left:8px}
.pg .me h4{color:var(--soft);font-size:13px;margin:12px 0 4px;font-weight:600} .pg .me h4 small{color:var(--muted);font-weight:400} .pg .me .sub .tb{margin-left:6px}
.pg .qc{border:1px solid var(--line);border-left:3px solid var(--warn);border-radius:8px;background:var(--panel);padding:10px 14px;margin:0 0 10px;scroll-margin-top:8px}
.pg .qc.answered{border-left-color:#22c55e} .pg .qc.dropped{border-left-color:var(--dim)}
.pg .qc:target,.pg .qc.tgt{box-shadow:0 0 0 3px #60a5fa;border-color:#60a5fa}
.pg .qc .qh{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;color:var(--muted);font-size:12.5px}
.pg .qc .qh a{color:color-mix(in oklab, #93c5fd 70%, var(--text));text-decoration:none} .pg .qc .qh .age{color:var(--warn);font-weight:600} .pg .qc .qh .to{color:var(--text)}
.pg .qc .qt{margin:8px 0;color:var(--text)} .pg .qc .qt.md{line-height:1.45}
.pg .qc ol.qo{margin:6px 0;padding-left:22px} .pg .qc ol.qo li{margin:3px 0} .pg .qc ol.qo li.pick{color:color-mix(in oklab, #86efac 70%, var(--text));font-weight:600}
.pg .qc .qo button{margin-left:8px}
.pg .qc .qm{color:var(--muted);font-size:12.5px;margin:3px 0} .pg .qc .qm b{color:var(--soft);font-weight:600} .pg .qc .qm a{color:color-mix(in oklab, #93c5fd 70%, var(--text))}
.pg .qc .qa{margin:8px 0 2px;padding:6px 10px;border-radius:6px;background:var(--bg);border:1px solid var(--line)}
.pg .qc .qx{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin-top:8px}
.pg .qc textarea,.pg .qc input,.pg .qc select{background:var(--bg);color:var(--text);border:1px solid var(--line2);border-radius:6px;font:inherit;font-size:12.5px;padding:4px 8px}
.pg .qc textarea{width:100%;min-height:44px;box-sizing:border-box;resize:vertical} .pg .qc input{flex:1 1 180px;min-width:120px}
.pg .qc .err{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-size:12.5px;margin-top:6px}
.pg .qc .qok{margin:8px 0 2px;padding:6px 10px;border-radius:6px;border:1px solid #22c55e66;background:#22c55e14;color:color-mix(in oklab, #86efac 70%, var(--text))} .pg .qc .qok b{font-weight:600} .pg .qc .qok .qm{margin:0}
.pg .qc button[disabled]{opacity:.5;cursor:default}
.pg .qc details.qmore{margin-top:6px;color:var(--muted);font-size:12.5px} .pg .qc details.qmore summary{cursor:pointer;user-select:none}
.pg .qtabs{display:flex;gap:6px;margin:0 0 10px} .pg .qtabs .qtab{text-decoration:none;padding:4px 12px} .pg .qtabs .qtab.on{background:var(--line2)}
.pg .qc .qp{color:var(--muted)} .pg .qc .qp b{color:var(--muted)}
.pg .qc .qpart{border-top:1px solid var(--sel3);margin-top:10px;padding-top:8px}
.pg .qc .qpart .qpt{margin:4px 0;color:var(--soft)} .pg .qc .qpart .qpt.md{line-height:1.45}
.pg .qc .qpart .qopt{display:flex;align-items:flex-start;gap:7px;font-weight:400;color:var(--text)}
.pg .qc .qpart .qopt input{flex:0 0 auto;min-width:0;margin:3px 0 0;padding:0}
.pg .qc .qpart .qod{display:block;color:var(--muted);font-size:12px;font-weight:400;margin-top:2px}
.pg .qc .qpart .qrec{color:color-mix(in oklab, #86efac 70%, var(--text));font-size:11.5px;font-weight:400;margin-left:7px;white-space:nowrap}
.pg .qc .qpart .qown{display:block;width:100%;color:var(--muted);font-size:12px} .pg .qc .qown textarea{display:block;margin-top:3px}
.pg .qc.pc{border-left-color:#818cf8} .pg .qc.pc.accepted{border-left-color:#22c55e} .pg .qc.pc.rolled_back{border-left-color:#ef4444} .pg .qc.pc.extended{border-left-color:var(--dim)}
.pg .qc.pc.late{border-left-color:#f87171} .pg .qc.pc .late{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-weight:600} .pg .qc.pc .wt{color:var(--warn);font-weight:600}
/* pause: "pause: <why>" — blue and bold, a paused card — the same bar on the left; an amend in history — a plain qm line */
.pg .qc.pc.paused{border-left-color:#93c5fd} .pg .qc.pc .paused,.pg .hang tr.pl .paused{color:color-mix(in oklab, #93c5fd 70%, var(--text));font-weight:600}
.pg .qc.pc .pch{border-left:2px solid var(--line2);padding:2px 0 6px 10px;margin:4px 0 0 4px}
.pg .cov{display:block;box-sizing:border-box;width:100%;max-width:260px;height:3px;margin-top:4px;overflow:hidden;border-radius:999px;background:var(--line2)}
.pg .covf{display:block;height:100%;border-radius:inherit;background:#818cf8}
/* thresholds: comparison and verdicts — color only by class; a metric series — mini bars (height in % is set by the page, see card below) */
.pg .th .ok{color:color-mix(in oklab, #4ade80 70%, var(--text));font-weight:600} .pg .th .fail{color:color-mix(in oklab, #f87171 70%, var(--text));font-weight:600} .pg .th .miss{color:var(--muted);font-style:italic}
.pg .spark{display:inline-flex;align-items:flex-end;gap:2px;height:18px;margin:0 2px;vertical-align:-4px}
.pg .spark .sb{display:block;width:5px;background:#818cf8;border-radius:1px}
/* "Goals": a goal card — the same qc, its own bar on the left; a closed one — grey. Bar and sparkline — SVG,
   widths/points — computed numbers (the core does not clamp the percentage, the width — only for drawing); "behind" — red, "no measurement" — amber */
.pg .qc.gc{border-left-color:#f59e0b} .pg .qc.gc.closed{border-left-color:var(--dim)}
.pg .qc.gc .gpct{color:var(--text);font-weight:600} .pg .qc.gc .late{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-weight:600} .pg .qc.gc .stale{color:var(--warn);font-weight:600}
.pg .qc.gc .greached{color:color-mix(in oklab, #4ade80 70%, var(--text));font-weight:600}
.pg .qc.gc .gbar{display:block;width:100%;max-width:260px;height:4px;margin:2px 0} .pg .gbar .gbg{fill:var(--line2)} .pg .gbar .gfg{fill:#f59e0b}
.pg .qc.gc .gspark{display:block;width:100%;max-width:260px;height:24px;margin-top:2px} .pg .gspark polyline{fill:none;stroke:#f59e0b;stroke-width:1.5;vector-effect:non-scaling-stroke}
/* goal units: the "remaining" list — the title on the first line, the key as code on the second under it, "no stage" highlighted (like overdue — red);
   "shift over a day" — a line with the number of moves, keys — in details */
.pg .qc.gc .gu{margin-left:12px} .pg .qc.gc .gu code{color:var(--soft)} .pg .qc.gc .gunone{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-weight:600;font-style:italic}
.pg .qc.gc .guk{display:block;margin-top:1px}
.pg .qc.gc .gsh{color:var(--soft)} .pg .qc.gc .gsh b{color:color-mix(in oklab, #f59e0b 70%, var(--text))}
/* task report: the period form, the summary, the table */
.pg .trep{overflow:auto;flex:1 1 auto}
.pg .trep table{border-collapse:collapse;width:100%;font-size:13px}
.pg .trep th,.pg .trep td{border-top:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
.pg .trep th{color:var(--muted);font-weight:600;white-space:nowrap}
.pg .trep td.ind{font-size:16px;white-space:nowrap}
.pg .trep td a{color:color-mix(in oklab, #93c5fd 70%, var(--text));text-decoration:none}
.pg .trep td.nw{white-space:nowrap}
.pg .trep .sub{color:var(--muted);font-size:12.5px;padding:10px 2px}
.pg .trsum{margin:2px 0 6px;color:var(--soft);font-size:13px}
.pg .trsum.attn{color:var(--warn)}
.pg .ctl input[type=date]{background:var(--sel);color:var(--text);border:1px solid var(--line2);border-radius:6px;padding:2px 6px;font:inherit;font-size:12.5px}
.pg .ctl button.chip{cursor:pointer}
`;

// "who" — the stage assignee (row who: a person or an agent key), by name from view.people, otherwise the key, "—" without one (a plan question);
// the filter ?who=<key> keeps one assignee's rows: options — the assignees present in the rows, an unknown or malformed key is dropped (route.mjs hangingWhoOf)
export function renderHanging(container, view, state = {}) {
    readFilters(state);
    const f = state.filter;
    const all = view.rows ?? [];
    const people = new Map((view.people ?? []).map((p) => [p.key, p.name]));
    const whoName = (k) => (k == null ? "—" : people.get(k) || k);
    const whos = [...new Set(all.map((r) => r.who).filter((k) => k != null))].sort((a, b) => whoName(a).localeCompare(whoName(b)) || a.localeCompare(b));
    let droppedWho = null;
    if (f.who != null && !(hangingWhoOf(new URLSearchParams({ who: f.who })) && whos.includes(f.who))) { droppedWho = f.who; f.who = null; writeFilters(state); }
    const rows = f.who ? all.filter((r) => r.who === f.who) : all;
    const { root, work } = page(view, state);
    work.append(h("div", { class: "top" }, h("h1", {}, T("What is hanging")), h("span", { class: "m" }, `${T("as of ")}${fmtS(view.today)}${T(" · across all plans · ")}${rows.length}${T(" stages · a stage opens on the Gantt of its plan")}`)));
    if (whos.length) work.append(h("div", { class: "ctl" }, h("label", {}, T("who"),
        h("select", { "data-f": "who", onchange: (ev) => { f.who = ev.target.value || null; writeFilters(state); renderHanging(container, view, state); } },
            ...[[null, T("all")], ...whos.map((k) => [k, whoName(k)])].map(([v, t]) => h("option", { value: v ?? "", selected: (v ?? "") === (f.who ?? "") ? "" : null }, t)))),
        droppedWho ? h("span", { class: "m", "data-f": "who-dropped" }, `${T("nothing hangs on ")}${whoName(droppedWho)}${T(" — showing all")}`) : null));
    const whoTd = (r) => h("td", { class: `w${r.who == null ? " none" : ""}`, "data-who": r.who ?? "", title: r.who ?? "" }, whoName(r.who));
    const box = h("div", { class: "hang", "data-keep": "list" });
    for (const [k, title, hint] of HANG_KINDS) {
        const own = rows.filter((r) => r.kind === k);
        if (!own.length) continue;
        box.append(h("h3", { id: `k-${k}` }, title, h("small", {}, `${own.length} · ${hint}`)));
        const tb = h("table");
        // a question without a stage in the rows (key null) — a link to the "Questions" screen; for a stage that waits for an answer — the addressee and questions
        const qhref = (id) => `${B(view)}/questions?state=open#q-${id.replace("/Q-", "-")}`;
        // a pilot — as a pilot row: id — to the "Pilots" screen, stage — a link to the Gantt; where, state badge (pilotBadge — "overdue N d",
        // "waits for a decision", "pause"; on pause overdue is not counted), check date, criterion
        if (k === "pilot") {
            for (const r of own) { const pl = r.pilot, href = pilotHref(view, pl.id), st = pilotStatus(pl), sid = `${r.plan}/${r.key}`;
                tb.append(h("tr", { class: `pl${st.k === "late" ? " late" : ""}${st.k === "waiting" ? " wait" : ""}`, "data-p": pl.id },
                    // the pilot title first, its id (P-n, a link to the "Pilots" screen) with the copy buttons — on the line below it
                    h("td", {}, h("b", {}, mdInline(pl.title, view)),
                        h("div", { class: "kid" }, h("a", { href, title: `${r.planTitle}${T(" — open the pilot")}` }, pl.id), copyBtn("⧉", pl.id), copyBtn("🔗", `${shareBase(view)}${href.slice(B(view).length)}`, T("copy link"))),
                        h("div", { class: "note" }, T("stage "), h("a", { href: `${B(view)}/p/${encodeURIComponent(r.plan)}#${encodeURIComponent(r.key)}` }, sid), ` — ${r.title}`),
                        pl.where ? h("div", { class: "why" }, T("where: "), mdInline(pl.where, view, null, 220)) : null,
                        pilotCoverageText(pl) != null ? h("div", { class: "note pcov" }, ...pilotCoverageNodes(pl)) : null,
                        pilotThOkText(pl) != null ? h("div", { class: "note th" }, pilotThOkText(pl)) : null,
                        // stage rollout: the pilot row of the open wave carries the stage's total coverage with a bar
                        r.rollout?.target != null && rolloutText(r.rollout) ? h("div", { class: "note roline" }, ...rolloutNodes(r.rollout)) : null,
                        pl.criterion ? h("div", { class: "note" }, T("criterion: "), mdInline(pl.criterion, view, null, 220)) : null,
                        r.now ? h("div", { class: "nw" }, T("remaining: "), ...nowNodes(view, r.now, null, 220)) : null),
                    whoTd(r),
                    h("td", { class: "d" }, pilotBadge(pl), pl.next && !pl.paused ? `${T(" check ")}${pilotNextText(pl.next)}` : null,
                        h("br"), `${T("since ")}${fmtS(r.since)}`, pilotWaveText(pl)))); }
            box.append(tb);
            continue;
        }
        // a check row (acceptance, 010) needs nothing of its own: the generic row below carries the title and the stage link,
        // the core's why ("reported dd.mm, waits for a check by …") and the addressee in "waits for:" (the checker, or the plan owner)
        for (const r of own) {
            // promises (009): a plan-level row (planLevel, key null) is the plan itself — the title links to the plan page,
            // no stage or question link (a question row carries question, a stage row its key — the three are told apart);
            // an open question past its due (overdue) — its why in the red late color
            const isPlan = !r.key && r.planLevel;
            const id = r.key ? `${r.plan}/${r.key}` : isPlan ? r.plan : r.question;
            const href = r.key ? `${B(view)}/p/${encodeURIComponent(r.plan)}#${encodeURIComponent(r.key)}` : isPlan ? `${B(view)}/p/${encodeURIComponent(r.plan)}` : qhref(r.question);
          tb.append(h("tr", {},
            // the stage (question, plan) title first, its id — a link to the Gantt (to the question, to the plan) — with the copy buttons on the line below it
            h("td", {}, isPlan ? h("b", {}, h("a", { href, title: `${r.planTitle} — ${T("open the plan")}` }, r.title)) : h("b", {}, r.title),
                h("div", { class: "kid" }, ...(isPlan ? [] : [h("a", { href, title: `${r.planTitle} — ${r.key ? T("open the stage") : T("open the question")}` }, id)]),
                    copyBtn("⧉", id), copyBtn("🔗", `${shareBase(view)}${href.slice(B(view).length)}`, T("copy link"))),
                r.why ? h("div", { class: `why${r.overdue ? " late" : ""}` }, mdInline(r.why, view)) : null,
                r.to?.length ? h("div", { class: "note" }, `${T("waits for: ")}${r.to.map(toLabel).join(", ")}`, ...(r.questions ?? []).flatMap((q) => [" · ", h("a", { href: qhref(q) }, q)])) : null,
                r.now ? h("div", { class: "nw" }, T("remaining: "), ...nowNodes(view, r.now, null, 220)) : null,
                r.note ? h("div", { class: "note" }, mdInline(r.note, view, null, 220)) : null),
            whoTd(r),
            h("td", { class: "d" }, r.since ? `${T("since ")}${fmtS(r.since)}` : "", h("br"), r.parked ? T("parked") : isPlan ? T("plan promise") : r.key ? `${T("forecast ")}${fmtS(r.end)}` : T("plan question")))); }
        box.append(tb);
    }
    if (!rows.length) box.append(h("div", { class: "sub" }, T("nothing is hanging")));
    work.append(box);
    mount(container, root, state);
}

// "Done": by plan, inside — milestones (closed stages with an effect) by default; log entries are folded under their stage or plan ("+N log entries",
// opens on click, the open state survives a refresh). Filters plan · who · via — in the address (?plan=&who=&via=), selection on the page:
// "who" — the assignee of a milestone or log entry, the author of the record or their agent; "via" — as in "Feed"
const lnum = (id) => Number(/^L-(\d+)/.exec(id)?.[1] ?? 0);
const viaOf = (r) => (!r.via || r.via === "legacy" ? "legacy" : r.actor?.kind === "agent" || r.via === "agent" ? "agent" : "human");
export function renderDone(container, view, state = {}) {
    readFilters(state);
    const f = state.filter, open = (state.open ??= new Set());
    const rerender = () => { writeFilters(state); renderDone(container, view, state); };
    const all = view.rows ?? [];
    const people = view.people ?? [];
    // filters from the address: an unknown one is dropped
    const plans = [...new Map(all.map((r) => [r.plan, r.planTitle ?? r.plan])).entries()];
    if ((f.plan && !plans.some(([n]) => n === f.plan)) || (f.who && !people.some((p) => p.key === f.who)) || (f.via && !FEED_VIA.some(([v]) => v === f.via))) {
        if (f.plan && !plans.some(([n]) => n === f.plan)) f.plan = null;
        if (f.who && !people.some((p) => p.key === f.who)) f.who = null;
        if (f.via && !FEED_VIA.some(([v]) => v === f.via)) f.via = null;
        writeFilters(state);
    }
    const mine = (r) => { const w = f.who; if (!w) return true; const a = r.actor; return r.who === w || a?.key === w || a?.owner_key === w; };
    const viaOk = (r) => !f.via || (f.via === "human" || f.via === "agent" || f.via === "legacy" ? viaOf(r) === f.via : r.via === f.via);
    const rows = all.filter((r) => (!f.plan || r.plan === f.plan) && mine(r) && viaOk(r));
    const { root, work } = page(view, state);
    const mrA = (m) => { const [r, n] = m.split("!"); return view.mrUrl ? h("a", { href: view.mrUrl.replace("{repo}", r).replace("{n}", n), target: "_blank" }, m) : m; };
    const mrMd = (m) => { const [r, n] = m.split("!"); return view.mrUrl ? `[${m}](${view.mrUrl.replace("{repo}", r).replace("{n}", n)})` : m; };
    const md = () => [T("| date | id | what | effect | MR |"), "| --- | --- | --- | --- | --- |",
        ...rows.map((r) => `| ${fmtS(r.at)} | ${r.id} | ${r.title} | ${r.effect ?? ""} | ${r.mr.map(mrMd).join(", ") || "—"} |`)].join("\n");
    const periods = [["7", T("week")], ["14", T("2 weeks")], ["31", T("month")]].map(([n, label]) => {
        const since = new Date(+toDate(view.today) - (Number(n) - 1) * DAY).toISOString().slice(0, 10);
        return h("a", { href: `${B(view)}/done?since=${since}${location.search.replace(/^\?/, "&").replace(/&since=[^&]*/g, "")}`, class: `chip flt ${since === view.since ? "sel" : ""}`, style: "text-decoration:none" }, label);
    });
    const ms = rows.filter((r) => r.kind === "milestone"), logs = rows.filter((r) => r.kind === "log");
    work.append(h("div", { class: "top" }, h("h1", {}, T("Done")),
        h("span", { class: "m" }, `${T("from ")}${fmtS(view.since)}${T(" to ")}${fmtS(view.today)}${T(" · milestones ")}${ms.length}${T(", log entries ")}${logs.length}${rows.length !== all.length ? `${T(" (of ")}${all.length}${T(" records)")}` : ""}`),
        h("span", { class: "fill" }), h("span", { class: "per" }, ...periods), origin() ? copyBtn(T("⧉ report"), md, T("markdown table of the period (with filters) — for reports")) : null));
    const select = (value, opts, key) => h("select", { "data-f": key, onchange: (ev) => { f[key] = ev.target.value || null; rerender(); } },
        ...opts.map(([v, t]) => h("option", { value: v ?? "", selected: (v ?? "") === (value ?? "") ? "" : null }, t)));
    const humans = people.filter((p) => p.kind !== "agent");
    const groups = new Map(); // plan → { milestones and stages with log entries by key, log entries of the plan }
    for (const r of rows) {
        const g = groups.get(r.plan) ?? groups.set(r.plan, { title: r.planTitle ?? r.plan, items: new Map(), loose: [], last: "" }).get(r.plan);
        if (r.at > g.last) g.last = r.at;
        const key = r.kind === "milestone" || r.kind === "reported" ? r.key ?? r.id.split("/").slice(1).join("/") : r.item ? r.item.split("/").slice(1).join("/") : null;
        if (key == null) { g.loose.push(r); continue; }
        const it = g.items.get(key) ?? g.items.set(key, { key, ms: null, logs: [], title: r.kind === "log" ? r.itemTitle ?? key : r.title, last: "" }).get(key);
        if (r.kind === "milestone" || r.kind === "reported") { it.ms = r; it.title = r.title; } else it.logs.push(r);
        if (r.at > it.last) it.last = r.at;
    }
    const anyOpen = !!state.allLogs;
    work.append(h("div", { class: "ctl" },
        h("label", {}, T("plan"), select(f.plan, [[null, T("all")], ...plans.map(([n, t]) => [n, `${t} · ${n}`])], "plan")),
        h("label", {}, T("who"), select(f.who, [[null, T("all")], ...humans.map((p) => [p.key, personLabel(p)])], "who")),
        h("label", {}, T("via"), select(f.via, [[null, T("all")], ...FEED_VIA], "via")),
        h("label", { title: T("expand log entries under all stages and plans") }, h("input", { type: "checkbox", "data-f": "all", checked: anyOpen ? "" : null, onchange: (ev) => { state.allLogs = ev.target.checked; renderDone(container, view, state); } }), T("log entries expanded"))));
    const box = h("div", { class: "hang done", "data-keep": "list" });
    const author = (r) => h("span", { class: `au${!r.via || r.via === "legacy" ? " legacy" : ""}`, title: T("who recorded · through what") }, authorLine(view, r));
    const fold = (id, n) => { const on = anyOpen || open.has(id);
        return h("button", { class: `fold${on ? " on" : ""}`, "data-fold": id, title: on ? T("fold log entries") : T("show log entries"), onclick: () => { open.has(id) ? open.delete(id) : open.add(id); renderDone(container, view, state); } }, `${on ? "−" : "+"}${n}${T(" log entries")}`); };
    const logRows = (id, ls) => (anyOpen || open.has(id) ? ls.slice().sort((a, b) => b.at.localeCompare(a.at) || lnum(b.id) - lnum(a.id)).map((r) => h("tr", { class: "sub" },
        h("td", { class: "d" }, fmtS(r.at)),
        // the entry's title first, its id (L-n) with the copy button — on the line below; the id column of a log row stays empty
        h("td", {}, mdInline(r.title, view), h("div", { class: "note" }, h("code", {}, r.id), " ", copyBtn("⧉", r.id)),
            r.mr.length ? h("div", { class: "note" }, ...r.mr.flatMap((m, n) => (n ? [", ", mrA(m)] : [mrA(m)]))) : null, h("div", {}, author(r))),
        h("td", { class: "p" }))) : []); // an empty id cell: every row of the table has the same three columns
    for (const [pl, g] of [...groups.entries()].sort((a, b) => b[1].last.localeCompare(a[1].last))) {
        const nMs = [...g.items.values()].filter((x) => x.ms).length, nLog = [...g.items.values()].reduce((a, x) => a + x.logs.length, 0) + g.loose.length;
        box.append(h("h3", {}, h("a", { href: `${B(view)}/p/${encodeURIComponent(pl)}`, style: "color:inherit" }, g.title), h("small", {}, `${pl}${T(" · milestones ")}${nMs}${T(" · log entries ")}${nLog}`)));
        const tb = h("table");
        for (const it of [...g.items.values()].sort((a, b) => (b.ms ? 1 : 0) - (a.ms ? 1 : 0) || b.last.localeCompare(a.last))) {
            const id = `${pl}/${it.key}`, href = `${B(view)}/p/${encodeURIComponent(pl)}#${encodeURIComponent(it.key)}`;
            const r = it.ms;
            tb.append(h("tr", { class: r ? "ms" : "st" },
                h("td", { class: "d" }, fmtS(r ? r.at : it.last)),
                h("td", {}, r ? h("b", {}, "◆ ", r.title) : h("span", { class: "stt" }, T("stage: "), it.title),
                    r?.effect ? h("div", { class: "why" }, T("effect: "), mdInline(r.effect, view)) : null,
                    r?.mr.length ? h("div", { class: "note" }, ...r.mr.flatMap((m, n) => (n ? [", ", mrA(m)] : [mrA(m)]))) : null,
                    h("div", { class: "fl" }, r ? author(r) : null, it.logs.length ? fold(id, it.logs.length) : null)),
                h("td", { class: "p" }, h("a", { href }, id), h("div", {}, copyBtn("⧉", id)))));
            tb.append(...logRows(id, it.logs));
        }
        if (g.loose.length) {
            const id = `${pl}/`;
            tb.append(h("tr", { class: "st" }, h("td", { class: "d" }, fmtS(g.loose.map((x) => x.at).sort().at(-1))),
                h("td", {}, h("span", { class: "stt" }, T("by plan, without a stage")), h("div", { class: "fl" }, fold(id, g.loose.length))),
                h("td", { class: "p" }, h("a", { href: `${B(view)}/p/${encodeURIComponent(pl)}` }, pl))));
            tb.append(...logRows(id, g.loose));
        }
        box.append(tb);
    }
    if (!rows.length) box.append(h("div", { class: "sub" }, all.length ? T("nothing matches the filter") : T("nothing recorded in the period")));
    work.append(box);
    mount(container, root, state);
}
// "Feed": events, log entries and "parked" of all visible plans by write time, newest on top, in pages (next → ?before=). Filters —
// in the address (?plan=&who=&via=&ev=&kind=) and applied on the server: changing a filter — navigation to the same page with a new address. Explicit
// park / unpark — rows "⏸ parked … — "why"" / "▶ unparked …"; an implicit return — the mark "back on dates" on the event row
const FEED_KIND = [["event", T("events")], ["log", T("log entries")], ["park", T("parked/unparked")], ["question", T("questions")], ["now", T("remaining")], ["pilot", T("pilots")], ["fix", T("fixes")]];
const PARK_LABEL = { park: T("⏸ parked"), unpark: T("▶ unparked") };
const FEED_VIA = [["human", T("people")], ["agent", T("agents")], ["ui", T("from the page")], ["cli", T("from cli")], ["legacy", T("before the move")]];
// a moment as an ISO-like "YYYY-MM-DDTHH:MM:SS" in the plan time zone (tzLocal — frame.js)
const mskOf = (t) => tzLocal(t).replace(" ", "T");
function feedHref(view, patch = {}) {
    const f = { ...view.filter, before: null, ...patch };
    const q = new URLSearchParams(Object.entries({ plan: f.plan, who: f.who, via: f.via, ev: f.ev, kind: f.kind, before: f.before }).filter(([, v]) => v));
    const qs = q.toString();
    return `${B(view)}/feed${qs ? `?${qs}` : ""}`;
}
export function renderFeed(container, view, state = {}) {
    const { root, work } = page(view, state);
    const rows = view.rows ?? [], f = view.filter ?? {};
    const go = (patch) => { location.assign(feedHref(view, patch)); };
    const select = (value, opts, key) => h("select", { "data-f": key, onchange: (ev) => go({ [key]: ev.target.value || null }) },
        ...opts.map(([v, t]) => h("option", { value: v ?? "", selected: (v ?? "") === (value ?? "") ? "" : null }, t)));
    // author: only those who have records (view.authors): people, under each — their agents; "base owner" (records without an account) — with its
    // local agents; people without an account and without records are not in the list — there is nothing to pick for them
    const au = view.authors ?? [], humans = au.filter((p) => p.kind !== "agent"), agents = au.filter((p) => p.kind === "agent");
    const sub = (a) => [a.key, `${T("└ agent ")}${a.name}`];
    const whoOpts = [[null, T("all")], ...humans.flatMap((p) => [[p.key, personLabel(p)], ...agents.filter((a) => a.owner_key === p.key).map(sub)]),
        ...(view.baseOwner ? [["~base", T("base owner")], ...agents.filter((a) => !a.owner_key).map(sub)] : agents.filter((a) => !a.owner_key).map((a) => [a.key, `${T("agent ")}${a.name}`])),
        ...agents.filter((a) => a.owner_key && !humans.some((p) => p.key === a.owner_key)).map((a) => [a.key, `${T("agent ")}${a.name}`])];
    if (f.who && !whoOpts.some(([k]) => k === f.who)) whoOpts.push([f.who, f.who]);
    const planOpts = [[null, T("all")], ...(view.plans ?? []).map((p) => [p.name, `${p.title} · ${p.name}`])];
    // the "event" filter: accept matches the pilots' and the stages' reports alike (010), so its option is the neutral "accepted"
    const evOpts = [[null, T("all")], ...Object.entries(EVENT).filter(([k]) => k !== "log").map(([k, t]) => [k, k === "accept" ? T("accepted") : t]), ["log", T("log entry")], [T("fix"), "fix"]];
    const on = [f.plan, f.who, f.via, f.ev, f.kind].filter(Boolean).length;
    work.append(h("div", { class: "top" }, h("h1", {}, T("Feed")),
        h("span", { class: "m" }, `${T("who recorded what · newest on top · on the page ")}${rows.length}${view.next ? T(" (older exist)") : ""}${view.before ? T(" · older page") : ""}`)));
    work.append(h("div", { class: "ctl" },
        h("label", {}, T("plan"), select(f.plan, planOpts, "plan")),
        h("label", {}, T("author"), select(f.who, whoOpts, "who")),
        h("label", {}, T("via"), select(f.via, [[null, T("all")], ...FEED_VIA], "via")),
        h("label", {}, T("kind"), select(f.kind, [[null, T("all")], ...FEED_KIND], "kind")),
        h("label", {}, T("event"), select(f.ev, evOpts, "ev")),
        on ? h("a", { class: "tb", href: feedHref(view, { plan: null, who: null, via: null, ev: null, kind: null }), style: "text-decoration:none" }, T("reset")) : null));
    const box = h("div", { class: "hang feed", "data-keep": "list" });
    const mrA = (m) => { const [r, n] = m.split("!"); return view.mrUrl ? h("a", { href: view.mrUrl.replace("{repo}", r).replace("{n}", n), target: "_blank" }, m) : m; };
    let day = null, tb = null;
    for (const r of rows) {
        const m = mskOf(r.t), d = m.slice(0, 10);
        if (d !== day) { day = d; box.append(h("h3", {}, fmtS(d))); tb = h("table"); box.append(tb); }
        const late = r.at && r.at.slice(0, 10) !== d ? `${T(" · for ")}${fmtS(r.at.slice(0, 10))}` : "";
        const href = `${B(view)}/p/${encodeURIComponent(r.plan)}${r.key ? `#${encodeURIComponent(r.key)}` : ""}`;
        const legacy = !r.via || r.via === "legacy";
        const park = r.src === "park";
        const back = r.back?.length ? h("span", { class: "back", title: r.back.includes("plan") ? r.back.includes("item") ? T("the stage and the plan were parked — on dates again from this event") : T("the plan was parked — on dates again from this event") : T("the stage was parked — on dates again from this event") }, T("back on dates")) : null;
        tb.append(h("tr", { class: park ? `pk ${r.ev}` : null },
            h("td", { class: "t", title: `${T("recorded ")}${m.slice(0, 16).replace("T", " ")}${T(" in the plan time zone")}${late}` }, m.slice(11, 16), late ? h("div", { class: "note" }, late.slice(3)) : null),
            h("td", { class: `au${legacy ? " legacy" : ""}`, title: T("who recorded · through what") }, authorLine(view, r)),
            // the stage (plan) title first, its id — a link to the Gantt — on the line below it
            h("td", { class: "p" }, h("div", { class: "ftl" }, r.title ?? r.planTitle), h("div", { class: "kid" }, h("a", { href, title: `${r.planTitle}${r.title ? ` — ${r.title}` : ""}` }, r.key ? `${r.plan}/${r.key}` : r.plan))),
            // the badge: the pilot's rows keep the pilot's labels ("pilot accepted"); the stage's rows (010) name the acceptance themselves
            h("td", { class: "e" }, h("span", { class: `evk ${r.ev}` }, park ? PARK_LABEL[r.ev] ?? r.ev : r.ev === "log" ? T("log entry") : r.ev === "fix" ? T("fix") : r.src === "pilot" ? EVENT[r.ev] ?? r.ev : r.ev === "accept" ? T("accepted") : r.ev === "reject" ? T("rejected") : EVENT[r.ev] ?? r.ev)),
            park ? h("td", {}, `${PARK_LABEL[r.ev] ?? r.ev} ${r.key ? `${T("stage ")}${r.plan}/${r.key}` : `${T("plan ")}${r.plan}`}`, ...(r.text ? [" — «", mdInline(r.text, view), "»"] : [])) :
            r.src === "now" ? h("td", { class: "nw" }, r.now ? nowNodes(view, r.now) : T("cleared")) :
            // event fix: its own row — what was done to the stage and why; the original event does not change. Fixes are of stage events
            // only, so accept and reject (010) are named as in the stage's rows above
            r.src === "fix" ? h("td", {}, T("event fix: "), r.fix?.ev === "accept" ? T("accepted") : r.fix?.ev === "reject" ? T("rejected") : EVENT[r.fix?.ev] ?? r.fix?.ev ?? T("event"), " — ",
                r.fix?.op === "annul" ? T("annulled") : r.fix?.op === "restore" ? T("restored") : `${T("time ")}${r.fix?.at_new != null ? pilotNextText(r.fix.at_new) : "?"}`,
                " · ", mdInline(r.text, view)) :
            // a pilot event: its text first, the pilot id (a link to the "Pilots" screen) on the line below it
            r.src === "pilot" ? h("td", {}, r.text ? mdInline(r.text, view) : null, h("div", { class: "kid" }, h("a", { href: pilotHref(view, r.id) }, h("code", {}, r.id))),
                r.pilot?.where ? h("div", { class: "note" }, T("where: "), mdInline(r.pilot.where, view)) : null,
                r.ev === "pilot" || r.ev === "check" ? h("div", { class: "note" }, r.pilot?.next ? `${T("check ")}${pilotNextText(r.pilot.next)}` : T("waits for a decision")) : null,
                r.pilot?.to ? h("div", { class: "note" }, "→ ", h("a", { href: pilotHref(view, r.pilot.to) }, r.pilot.to)) : null) :
            // an event: its text first (with the shift, unplanned, cost), the event id (L-n…) on the line below it
            h("td", {}, r.text ? mdInline(r.text, view) : null, back,
                r.days ? ` ${r.days > 0 ? "+" : ""}${r.days}${T(" working days")}` : null,
                r.unplanned ? h("span", { class: "note", title: `${T("unplanned: ")}${r.unplanned.why}` }, T(" ⚡ unplanned")) : null,
                r.cost != null ? `${T(" · cost ")}${r.cost < 0.05 ? "< 0.1" : String(Math.round(r.cost * 10) / 10)}${T(" working days")}` : null,
                r.id ? h("div", { class: "kid" }, h("code", {}, r.id)) : null,
                r.effect ? h("div", { class: "why" }, T("effect: "), mdInline(r.effect, view)) : null,
                r.mr?.length ? h("div", { class: "note" }, ...r.mr.flatMap((x, n) => (n ? [", ", mrA(x)] : [mrA(x)]))) : null)));
    }
    if (!rows.length) box.append(h("div", { class: "sub" }, on ? T("nothing matches the filter") : T("no records")));
    if (view.before || view.next) box.append(h("div", { class: "pager" },
        view.before ? h("a", { href: feedHref(view) }, T("← to newest")) : null,
        view.next ? h("a", { href: feedHref(view, { before: view.next }) }, T("older →")) : null));
    work.append(box);
    mount(container, root, state);
}

// "Questions": two tabs — "Open" (?state=open, default) and "Answered and dropped" (?state=done). Open ones — grouped by addressee
// ("To me" — first), oldest on top; answered and dropped — newest on top. Card: text (markdown), options, recommendation, cost of waiting,
// "hanging since", stages (links to the Gantt), redirects, previous answers, drops and reopens. Answer right here — with an option button or with own
// text; redirect (to whom, why) and drop (why) — right here; an answered one has "change answer" (the same input) and "reopen", a
// dropped one — "reopen". Write — PLAN_WRITE (the shared service shell — Bearer through the gateway, local serve — the process token; build file —
// no writes); the answer carries prev (which answer is changed: the question changed — 409, not a silent overwrite). What was typed survives the redraw on
// poll (state.qd); the card just worked with stays on its tab until navigation (state.qkeep). Filters — in the address
// (?plan=&mine=&to=&who=&state=) and applied on the server, as in "Feed"; the tab — only in the page address (the server returns all states)
const qAnchor = (r) => `q-${r.plan}-${r.n}`;
// the question id of a link to it in the address (#q-<plan>-<n>, decoded); null — the address has no such link (or the build file)
const qHashId = () => {
    if (typeof location === "undefined" || !location.hash.startsWith("#q-")) return null;
    try { return decodeURIComponent(location.hash.slice(1)); } catch { return location.hash.slice(1); }
};
const qTabOf = (r) => (r.state === "open" ? "open" : "done");
function qHref(view, patch = {}, tab = null) {
    const f = { ...view.filter, ...patch };
    const st = "state" in patch ? patch.state : tab;
    const q = new URLSearchParams(Object.entries({ plan: f.plan, state: st === "open" || st === "done" ? st : null, who: f.who, to: f.to, mine: f.mine ? "1" : null }).filter(([, v]) => v));
    const qs = q.toString();
    return `${B(view)}/questions${qs ? `?${qs}` : ""}`;
}
// tab from the address: ?state=done (and the former answered / dropped) — "Answered and dropped", otherwise "Open"; a link to a question (#q-…) of another
// tab — its tab (the link may be stale: the question was answered or reopened since)
function qTabFrom(rows) {
    let want = null, hash = "";
    try { want = new URLSearchParams(location.search).get("state"); hash = decodeURIComponent(location.hash.slice(1)); } catch { /* build file, broken address — default */ }
    const target = hash.startsWith("q-") ? rows.find((r) => qAnchor(r) === hash) : null;
    return target ? qTabOf(target) : ["done", "answered", "dropped"].includes(want) ? "done" : "open";
}
const toLabel = (to) => (!to || to.owner ? T("plan owner") : to.name && to.name !== to.key ? to.name : to.key ?? "—");
// ── the stage panel in screens: a plain left click on a stage link in "Questions" and "Pilots"
// opens the stage panel on the right, as in the Gantt, without leaving the screen: the plan view is read by PLAN_READ (cache per plan — 10 s, the poll period),
// the panel survives screen redraws (state.stagePanel — screen state, dies when the view changes), ✕, the dim layer and Esc close it.
// The middle/modified button and "copy link" — as before: href leads to the Gantt. No PLAN_READ (build file) — no panel,
// links work as they did. Links inside the panel (inputs, <plan>/<key> in text) load their plan the same way and are shown right here
function stagePanel(view, state, root, pane) {
    if (typeof PLAN_READ !== "function") return null;
    const ctl = stageCtl(root, pane, state);
    const cache = (state.pvcache ??= new Map());
    const close = () => { state.stagePanel = null; ctl.hide(); };
    state.closeStage = close;
    const load = async (plan) => {
        const hit = cache.get(plan);
        if (hit && Date.now() - hit.at < 10000) return hit.v;
        const pv = await PLAN_READ(plan);
        pv.base = view.base; // panel links — under the same prefix (the shared service shell)
        withSide(pv); // the plan view read by PLAN_READ has no people: the panel names the assignee and the authors from SIDE
        cache.set(plan, { at: Date.now(), v: pv });
        return pv;
    };
    // a screen redraw (live poll, rerender) takes the panel from state.stagePanel — open changes only it and calls the freshest rerender
    const open = (plan, key) => {
        const cur = state.stagePanel;
        if (cur?.pv && cur.plan === plan && cur.key === key) return true; // the stage is already shown — no redraw needed
        state.stagePanel = { plan, key };
        load(plan).then((pv) => {
            const it = (pv.items ?? []).find((x) => x.key === key);
            if (state.stagePanel?.plan !== plan || state.stagePanel?.key !== key) return; // during loading the panel was closed or moved
            state.stagePanel = it ? { plan, key, pv } : { plan, key, error: `${T("stage ")}${plan}/${key}${T(" not found")}` };
        }).catch((e) => {
            if (state.stagePanel?.plan !== plan || state.stagePanel?.key !== key) return;
            state.stagePanel = { plan, key, error: String(e?.message ?? e) };
        }).finally(() => state.panelRerender?.());
        state.panelRerender?.();
        return true;
    };
    // a write from the panel (event fix): drop the plan view cache and reopen the panel on the fresh view —
    // the screen text does not change, the live poll will not notice the pv update (the "fix" button calls c.reread)
    const reread = (pl) => {
        cache.delete(pl);
        const cur = state.stagePanel;
        if (cur?.plan === pl && cur.key) { state.stagePanel = { plan: pl, key: cur.key }; open(pl, cur.key); }
    };
    // restoring the panel before mount: the same path as the Gantt (an open panel — with class open before insertion into the document)
    const sp = state.stagePanel;
    if (sp) {
        if (sp.error) { ctl.body.replaceChildren(h("div", { class: "gonote" }, `${T("plan: ")}${sp.error}`)); ctl.show(); }
        else if (sp.pv) {
            const it = (sp.pv.items ?? []).find((x) => x.key === sp.key);
            if (it) { fillPanel(ctl.body, it, panelCtx(sp.pv, { onClose: close, go: (p, k) => open(p, k), focus: null, reread })); ctl.show(); }
            else state.stagePanel = null; // the stage was removed from the plan — the panel closes
        } else { ctl.body.replaceChildren(h("div", { class: "gonote" }, T("loading the stage…"))); ctl.show(); }
    }
    return { open };
}
// a plain click on a stage link in a screen — the panel right here; a non-left button or modifiers — normal link behaviour
// (the middle one/"copy link" is not touched and preventDefault is not set)
const panelClick = (panel, plan, key) => (ev) => { if (ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return; ev.preventDefault(); panel.open(plan, key); };
// a question card with its answer forms — the "Questions" window and "For me" (ui/me.js) share it: one write path (PLAN_WRITE to the question's
// REST route, the server decides rights; no PLAN_WRITE — no buttons). State keys qd/qerr/qbusy/qkeep/qedit/qmore are the screen's own; tab — where the
// card is shown (keep: one worked with stays there until navigation); rerender — the screen's redraw, panel — the stage panel or null
function qCards(view, state, rerender, panel, tab) {
    const drafts = (state.qd ??= new Map()), errs = (state.qerr ??= new Map()), busy = (state.qbusy ??= new Set()), keep = (state.qkeep ??= new Map()), edit = (state.qedit ??= new Set());
    // writes from the page that the shown view has not confirmed yet: id → { op, body, reflects(row) }. The card shows what was recorded and does
    // not offer the answer controls again until the fresh view shows it; then the mark is dropped and the card is drawn from the data
    const wrote = (state.qwrote ??= new Map());
    const writer = typeof PLAN_WRITE === "function" ? PLAN_WRITE : null;
    const today = toDate(view.today), age = (at) => Math.max(0, Math.round((+today - +toDate(at)) / DAY));
    const humans = (view.people ?? []).filter((p) => p.kind !== "agent");
    const who = (r) => h("span", { title: T("who recorded · through what") }, authorLine(view, r));
    const stage = (it) => (it.removed ? h("code", { title: T("stage removed") }, it.id)
        : h("a", { href: stageHref(view, it.id.split("/")[0], encodeURIComponent(it.key)), title: it.title ?? it.id, onclick: panel ? panelClick(panel, it.id.split("/")[0], it.key) : null }, it.id));
    // does the row show the write: the view read after the write proves to the person that it is recorded; until then the card keeps the
    // confirmation line and has no answer controls (a second click cannot write twice)
    const reflectsOf = (op, body, prev) => (r) => {
        if (op === "answer") {
            if (body.parts) return body.parts.every((a) => { const pa = r.parts?.[a.n - 1]?.answer;
                return !!pa && JSON.stringify(pa.options ?? []) === JSON.stringify(a.options ?? []) && (a.text == null || pa.text === a.text); });
            if (r.state === "open" || !r.answer || r.answer.uid === prev) return false;
            return body.option != null ? r.answer.option === body.option : r.answer.text === body.text;
        }
        if (op === "drop") return r.state === "dropped";
        if (op === "reopen") return r.state === "open";
        if (op === "redirect") return body.to === "owner" ? !!r.to?.owner : r.to?.key === body.to;
        return true;
    };
    // write: path — the shared service REST (the same in local serve), the server's answer — an error at the card; after — the screen refreshes, the card
    // stays on this tab (keep), the change-answer mode closes; a recorded write is shown at once ("recorded: …") until the fresh view confirms it
    const act = async (r, op, body) => {
        if (busy.has(r.id)) return;
        busy.add(r.id); errs.delete(r.id); rerender();
        try {
            await writer(`/api/plans/${encodeURIComponent(r.plan)}/questions/Q-${r.n}/${op}`, body);
            for (const k of [...drafts.keys()]) if (k.startsWith(`${r.id}\n`)) drafts.delete(k);
            for (const k of [...edit]) if (k.startsWith(`${r.id}\npart:`)) edit.delete(k);
            keep.set(r.id, tab); edit.delete(r.id);
            wrote.set(r.id, { op, body: body ?? {}, reflects: reflectsOf(op, body ?? {}, body?.prev) });
        } catch (e) { errs.set(r.id, String(e?.message ?? e)); }
        busy.delete(r.id); rerender(); state.refresh?.();
    };
    // what the confirmation line names: the recorded choice in the person's words (the option's label, own text, the reason, the addressee)
    const wroteWhat = (r, w) => {
        const b = w.body;
        if (w.op === "answer") {
            if (b.parts) return b.parts.flatMap((a, i) => { const p = r.parts?.[a.n - 1] ?? {};
                return [i ? "; " : "", `${T("part ")}${a.n}: `, ...(a.options?.length ? [a.options.map((n) => `[${n}] `).join(""),
                    ...a.options.flatMap((n, j) => [j ? ", " : "", mdInline(p.options?.[n - 1]?.label ?? "", view)])] : []),
                    ...(a.text ? [...(a.options?.length ? [" · "] : []), mdInline(a.text, view)] : [])]; });
            if (b.option != null) return [T("option "), String(b.option), " — ", mdInline(r.options?.[b.option - 1] ?? "", view)];
            return [mdInline(b.text ?? "", view)];
        }
        if (w.op === "drop") return [mdInline(b.why ?? "", view)];
        if (w.op === "redirect") return [`→ ${b.to === "owner" ? T("plan owner") : personLabel(humans.find((p) => p.key === b.to) ?? { key: b.to })}`];
        if (w.op === "reopen") return [mdInline(b.why ?? "", view)];
        return [];
    };
    const field = (r, k, tag, attrs = {}) => {
        const n = h(tag, { ...attrs, "data-keep": `q:${r.id}:${k}`, "data-q": `${r.id}:${k}` });
        n.value = drafts.get(`${r.id}\n${k}`) ?? "";
        n.addEventListener("input", () => drafts.set(`${r.id}\n${k}`, n.value));
        return n;
    };
    // an expandable action block (redirect, drop, reopen): the open state survives a redraw (state.qmore)
    const more = (state.qmore ??= new Set());
    const details = (r, title) => {
        const det = h("details", { class: "qmore", open: more.has(r.id) ? "" : null }, h("summary", {}, title));
        det.addEventListener("toggle", () => { if (det.open) more.add(r.id); else more.delete(r.id); });
        return det;
    };
    const pastLine = (x) => h("div", { class: "qm qp" }, ...(x.kind === "answer" ? [h("b", {}, `${T("previous answer (")}${fmtS(x.at)}${x.option ? `${T(" · option ")}${x.option}` : ""}): `), mdInline(x.text ?? "", view)]
        : [h("b", {}, `${x.kind === "drop" ? T("was dropped") : T("reopened")} (${fmtS(x.at)})${x.why ? ": " : ""}`), ...(x.why ? [mdInline(x.why, view)] : [])]), " · ", who(x));
    const card = (r) => {
        // the card is drawn from the data: a write recorded from this page is confirmed by the fresh view — the row shows it (the mark is dropped);
        // until then the mark stays: the confirmation line is shown and the answer controls are off
        let w = wrote.get(r.id) ?? null;
        if (w && w.reflects(r)) { wrote.delete(r.id); w = null; }
        const pend = !!w, st = r.state, wait = st === "open" ? age(r.at) : null, can = writer ? r.can ?? {} : {}, dis = busy.has(r.id) || pend ? "" : null;
        const one = r.total === 1 ? r.parts?.[0] : null;
        // The old single-part view does not change. Parts with new properties and multi-part questions — with a shared context and part blocks.
        const detailed = r.total > 1 || !!(one && (one.title || one.text !== r.text || one.multi || one.rec?.options?.length || one.options?.some((o) => o.description)));
        // can answer: an open one — at once, an answered one — in "change answer" mode; prev — the last answer record, also for a partial one
        const answering = can.answer && (st === "open" || edit.has(r.id)) && !pend, prev = r.answer?.uid ?? "none";
        const pkey = (p) => `${r.id}\npart:${p.n}`;
        const forms = [];
        let send = null;
        const filled = (f) => f.inputs.some((x) => x.checked) || !!f.ta.value.trim();
        const refreshSend = () => { if (send) send.disabled = busy.has(r.id) || pend || !forms.some(filled); };
        const partAnswer = (p) => {
            const a = p.answer;
            if (!a) return null;
            const opts = a.options ?? [], own = a.text != null && !(opts.length === 1 && a.text === p.options?.[opts[0] - 1]?.label);
            return h("div", { class: "qa" }, h("b", {}, `${T("answer ")}${fmtS(a.at)}: `),
                ...opts.flatMap((n, k) => [k ? ", " : "", `[${n}] `, mdInline(p.options?.[n - 1]?.label ?? `${T("option ")}${n}`, view)]),
                own ? h("span", {}, opts.length ? " · " : "", mdInline(a.text, view)) : null,
                h("div", { class: "qm" }, who(a.author)));
        };
        // a link to a question (#q-<plan>-<n>): the card is marked .tgt — the :target pseudo-class does not apply to a card drawn after the page
        // loaded (in the shell the view arrives after the token), so the focus is ours
        const tgt = qHashId() === qAnchor(r);
        const el = h("article", { class: `qc ${st}${tgt ? " tgt" : ""}`, id: qAnchor(r), "data-q": r.id, tabindex: tgt ? "-1" : null },
            // the question text first (the card's title), the id row — Q-n with the copy button, the plan, the age, the asker — on the line below it
            mdNode(r.text, view),
            h("div", { class: "qh" }, h("code", {}, r.id), copyBtn("⧉", r.id), h("a", { href: `${B(view)}/p/${encodeURIComponent(r.plan)}`, title: r.planTitle }, r.planTitle),
                st === "open" ? h("span", { class: "age", title: `${T("asked ")}${fmtS(r.at)}` }, `${T("hanging ")}${wait}${T(" d · since ")}${fmtS(r.at)}`) : h("span", {}, `${T("asked ")}${fmtS(r.at)}`),
                st === "open" && r.total > 1 ? h("span", { class: "qprogress" }, `${T("answered ")}${r.answered}${T(" of ")}${r.total}`) : null,
                h("span", {}, T("asked by "), who(r.asker)), h("span", { class: "to" }, `→ ${toLabel(r.to)}`), r.migrated ? h("span", { title: T("created from review before questions existed") }, T("from review")) : null),
            null);
        el.querySelector(".desc")?.classList.add("qt");
        if (detailed) {
            for (const p of r.parts ?? []) {
                const sect = h("section", { class: "qpart", "data-part": String(p.n) },
                    h("div", { class: "qh" }, h("b", {}, `${p.n}. `, p.title ? mdInline(p.title, view) : null)));
                const text = mdNode(p.text, view); text.classList.add("qpt"); sect.append(text);
                const changing = edit.has(pkey(p)), editable = can.answer && !pend && ((st === "open" && !p.answer) || changing);
                const rec = new Set(p.rec?.options ?? []), inputs = [];
                if (p.options?.length) {
                    const selected = drafts.get(`${r.id}\np${p.n}options`) ?? [];
                    const list = h("ol", { class: "qo qpo" });
                    for (const [j, o] of p.options.entries()) {
                        const input = h("input", { type: p.multi ? "checkbox" : "radio", name: `q-${r.id}-${p.n}`, value: String(j + 1),
                            checked: selected.includes(j + 1) ? "" : null, disabled: dis != null || !editable ? "" : null, "data-keep": `q:${r.id}:p${p.n}o${j + 1}`, "data-q": `${r.id}:p${p.n}o${j + 1}` });
                        inputs.push(input);
                        list.append(h("li", {}, h("label", { class: "qopt" }, input, h("span", {}, mdInline(o.label, view),
                            rec.has(j + 1) ? h("span", { class: "qrec" }, T("recommended")) : null,
                            o.description ? h("span", { class: "qod" }, mdInline(o.description, view)) : null))));
                    }
                    sect.append(list);
                }
                if (p.rec?.text) sect.append(h("div", { class: "qm" }, h("b", {}, T("recommendation: ")), mdInline(p.rec.text, view)));
                sect.append(partAnswer(p));
                if (p.answer && can.answer && !editable) sect.append(h("div", { class: "qx" }, h("button", { class: "tb", type: "button", "data-act": "edit-part", "data-n": String(p.n), disabled: dis,
                    onclick: () => { edit.add(pkey(p)); rerender(); } }, T("change"))));
                if (editable) {
                    for (const input of inputs) input.addEventListener("change", () => {
                        drafts.set(`${r.id}\np${p.n}options`, inputs.filter((x) => x.checked).map((x) => Number(x.value)));
                        refreshSend();
                    });
                    const ta = field(r, `p${p.n}text`, "textarea", { placeholder: T("own answer (markdown)"), rows: "2" });
                    ta.addEventListener("input", refreshSend);
                    forms.push({ p, inputs, ta });
                    sect.append(h("div", { class: "qx" }, h("label", { class: "qown" }, T("own answer"), ta)));
                }
                el.append(sect);
            }
        } else {
            const picked = r.answer?.option;
            if (r.options?.length) el.append(h("ol", { class: "qo" }, ...r.options.map((o, n) => h("li", { class: picked === n + 1 ? "pick" : null }, mdInline(o, view),
                answering && !(st === "answered" && picked === n + 1) ? h("button", { class: "tb", type: "button", "data-act": "option", "data-n": String(n + 1), disabled: dis, onclick: () => act(r, "answer", { option: n + 1, prev }) }, st === "answered" ? T("answer with this instead") : T("answer with this")) : null))));
            if (r.rec) el.append(h("div", { class: "qm" }, h("b", {}, T("recommendation: ")), mdInline(r.rec, view)));
        }
        if (r.cost) el.append(h("div", { class: "qm" }, h("b", {}, T("cost of waiting: ")), mdInline(r.cost, view)));
        if (r.items?.length) el.append(h("div", { class: "qm" }, h("b", {}, r.items.length > 1 ? T("stages: ") : T("stage: ")), ...r.items.flatMap((it, n) => (n ? [", ", stage(it)] : [stage(it)]))));
        for (const x of r.routes ?? []) el.append(h("div", { class: "qm" }, `${T("redirected ")}${fmtS(x.at)} → ${toLabel(x.to)} · `, who(x), ...(x.why ? [" — ", mdInline(x.why, view)] : [])));
        for (const x of r.past ?? []) el.append(pastLine(x));
        if (!detailed && r.answer) el.append(h("div", { class: "qa" }, h("b", {}, `${T("answer ")}${fmtS(r.answer.at)}${r.answer.option ? `${T(" · option ")}${r.answer.option}` : ""}: `), mdInline(r.answer.text, view), h("div", { class: "qm" }, who(r.answer))));
        if (r.dropped) el.append(h("div", { class: "qa" }, h("b", {}, `${T("dropped ")}${fmtS(r.dropped.at)}: `), mdInline(r.dropped.why, view), h("div", { class: "qm" }, who(r.dropped))));
        if (detailed && forms.length) {
            send = h("button", { class: "tb", type: "button", "data-act": "answer", disabled: dis != null || !forms.some(filled) ? "" : null, onclick: () => {
                const parts = forms.filter(filled).map((f) => {
                    const options = f.inputs.filter((x) => x.checked).map((x) => Number(x.value)), text = f.ta.value.trim();
                    return { n: f.p.n, ...(options.length ? { options } : {}), ...(text ? { text } : {}) };
                });
                if (parts.length) act(r, "answer", { parts, prev });
            } }, st === "answered" ? T("Save the new answer") : T("Answer"));
            const cancel = (r.parts ?? []).some((p) => edit.has(pkey(p))) ? h("button", { class: "tb", type: "button", "data-act": "edit-cancel", disabled: dis,
                onclick: () => { for (const p of r.parts ?? []) edit.delete(pkey(p)); errs.delete(r.id); rerender(); } }, T("cancel")) : null;
            el.append(h("div", { class: "qx" }, send, cancel));
        } else if (!detailed && answering) {
            const ta = field(r, "answer", "textarea", { placeholder: st === "answered" ? T("new answer (markdown)") : T("own answer (markdown)"), rows: "2" });
            el.append(h("div", { class: "qx" }, ta), h("div", { class: "qx" }, h("button", { class: "tb", type: "button", "data-act": "answer", disabled: dis, onclick: () => {
                const text = ta.value.trim(); if (!text) { errs.set(r.id, T("answer: text is needed (or an option button)")); rerender(); return; } act(r, "answer", { text, prev }); } }, st === "answered" ? T("Save the new answer") : T("Answer")),
                st === "answered" ? h("button", { class: "tb", type: "button", "data-act": "edit-cancel", disabled: dis, onclick: () => { edit.delete(r.id); errs.delete(r.id); rerender(); } }, T("cancel")) : null));
        } else if (!detailed && st === "answered" && can.answer) el.append(h("div", { class: "qx" }, h("button", { class: "tb", type: "button", "data-act": "edit", disabled: dis, onclick: () => { edit.add(r.id); rerender(); } }, T("change answer"))));
        if (st === "open" && (can.redirect || can.drop)) {
            const det = details(r, [can.redirect ? T("redirect") : null, can.drop ? T("drop") : null].filter(Boolean).join(" · "));
            el.append(det);
            if (can.redirect) {
                const sel = h("select", { "data-q": `${r.id}:to` }, h("option", { value: "" }, T("to whom…")), ...(r.to?.owner ? [] : [h("option", { value: "owner" }, T("plan owner"))]),
                    ...humans.filter((p) => p.key !== r.to?.key).map((p) => h("option", { value: p.key }, personLabel(p))));
                sel.value = drafts.get(`${r.id}\nto`) ?? "";
                sel.addEventListener("change", () => drafts.set(`${r.id}\nto`, sel.value));
                const why = field(r, "rwhy", "input", { placeholder: T("why (optional)") });
                det.append(h("div", { class: "qx" }, T("to whom"), sel, why, h("button", { class: "tb", type: "button", "data-act": "redirect", disabled: dis, onclick: () => {
                    if (!sel.value) { errs.set(r.id, T("redirect: to whom")); rerender(); return; } act(r, "redirect", { to: sel.value, ...(why.value.trim() ? { why: why.value.trim() } : {}) }); } }, T("Redirect"))));
            }
            if (can.drop) {
                const why = field(r, "dwhy", "input", { placeholder: T("why dropped (required)") });
                det.append(h("div", { class: "qx" }, T("why"), why, h("button", { class: "tb", type: "button", "data-act": "drop", disabled: dis, onclick: () => {
                    if (!why.value.trim()) { errs.set(r.id, T("drop: a reason is needed")); rerender(); return; } act(r, "drop", { why: why.value.trim() }); } }, T("Drop"))));
            }
        }
        // reopen — an answered or dropped one: the stages wait for the addressee again
        if (st !== "open" && can.reopen) {
            const det = details(r, T("reopen")), why = field(r, "owhy", "input", { placeholder: T("why reopened (required)") });
            det.append(h("div", { class: "qx" }, T("why"), why, h("button", { class: "tb", type: "button", "data-act": "reopen", disabled: dis, onclick: () => {
                if (!why.value.trim()) { errs.set(r.id, T("reopen: a reason is needed")); rerender(); return; } act(r, "reopen", { why: why.value.trim() }); } }, T("Reopen"))));
            el.append(det);
        }
        // a write recorded from this page, not yet confirmed by the fresh view: what was recorded, said at the card (the answer controls are off
        // until the data shows it — see act()); the fresh view brings the recorded answer itself
        if (w) el.append(h("div", { class: "qok", role: "status" }, h("b", {}, T("recorded: ")), ...wroteWhat(r, w), " ", h("span", { class: "qm" }, `· ${T("refreshing the list")}`)));
        if (errs.has(r.id)) el.append(h("div", { class: "err", role: "alert" }, errs.get(r.id)));
        return el;
    };
    return { card, writer, age, keep, humans };
}
export function renderQuestions(container, view, state = {}) {
    const { root, work, stage: pane } = page(view, state);
    const rows = view.rows ?? [], f = view.filter ?? {};
    const rerender = () => renderQuestions(container, view, state);
    const panel = stagePanel(view, state, root, pane); // the stage panel on a link click (no PLAN_READ — null, links as before)
    state.panelRerender = panel ? rerender : null;
    const tab = (state.qtab ??= qTabFrom(rows));
    const { card, writer, age, keep, humans } = qCards(view, state, rerender, panel, tab);
    const open = rows.filter((r) => r.state === "open"), past = rows.filter((r) => r.state !== "open");
    work.append(h("div", { class: "top" }, h("h1", {}, T("Questions")),
        h("span", { class: "m" }, `${T("open ")}${open.length}${T(" · answered and dropped ")}${past.length}${f.plan ? `${T(" · plan ")}${f.plan}` : ""}${f.mine ? T(" · addressed to me") : ""}${f.to ? `${T(" · addressee ")}${f.to}` : ""}`)));
    const tabLink = (t, label, n) => h("a", { class: `tb qtab${tab === t ? " on" : ""}`, href: qHref(view, { state: t }), "data-tab": t, "aria-current": tab === t ? "page" : null }, `${label} (${n})`);
    work.append(h("nav", { class: "qtabs", "aria-label": T("question tabs") }, tabLink("open", T("Open"), open.length), tabLink("done", T("Answered and dropped"), past.length)));
    const planOpts = [[null, T("all")], ...(view.plans ?? []).filter((p) => !p.draft_of).map((p) => [p.name, `${p.title} · ${p.name}`])];
    const go = (patch) => location.assign(qHref(view, patch, tab));
    const select = (value, opts, key) => h("select", { "data-f": key, onchange: (ev) => go({ [key]: ev.target.value || null }) },
        ...opts.map(([v, t]) => h("option", { value: v ?? "", selected: (v ?? "") === (value ?? "") ? "" : null }, t)));
    const on = [f.plan, f.who, f.to, f.mine].filter(Boolean).length;
    work.append(h("div", { class: "ctl" },
        h("label", {}, T("plan"), select(f.plan, planOpts, "plan")),
        h("label", {}, T("addressee"), select(f.to, [[null, T("all")], ["owner", T("plan owner")], ...humans.map((p) => [p.key, personLabel(p)])], "to")),
        h("label", {}, h("input", { type: "checkbox", "data-f": "mine", checked: f.mine ? "" : null, onchange: (ev) => go({ mine: ev.target.checked || null }) }), T("only to me")),
        on ? h("a", { class: "tb", href: qHref(view, { plan: null, who: null, to: null, mine: null }, tab), style: "text-decoration:none" }, T("reset")) : null,
        writer ? null : h("span", { class: "m", title: T("build file and a page without writes") }, T("answer — with the aiplan answer command"))));
    const box = h("div", { class: "qs", "data-keep": "list" });
    // on a tab — its own by state and those worked with from it (keep: an answered one stays among the open ones until you leave the page)
    const shown = (r) => (keep.has(r.id) ? keep.get(r.id) === tab : qTabOf(r) === tab);
    if (tab === "open") {
        const mine = rows.filter(shown);
        // open ones — grouped by addressee: "To me" first, then by name; "plan owner" — its own group
        const groups = new Map();
        for (const r of mine) { const k = r.mine ? "\u0000me" : r.to?.owner ? "\u0001owner" : `\u0002${toLabel(r.to)}`; (groups.get(k) ?? groups.set(k, { title: r.mine ? (view.me ? T("To me") : T("To me — the plan owner")) : toLabel(r.to), rows: [] }).get(k)).rows.push(r); }
        // "To me" — first, "plan owner" — second, people — by name (rank explicitly: localeCompare does not tell service characters apart)
        const rank = (k) => (k === "\u0000me" ? 0 : k === "\u0001owner" ? 1 : 2);
        for (const [, g] of [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, "en"))) {
            const waiting = g.rows.filter((r) => r.state === "open");
            box.append(h("h3", {}, g.title, h("small", {}, `${waiting.length}${waiting.length ? `${T(" · waiting longest — ")}${age(waiting[0].at)}${T(" d")}` : ""}`)), ...g.rows.map(card));
        }
        if (!mine.length) box.append(h("div", { class: "sub" }, on ? T("no open questions match the filter") : T("no open questions")));
    } else {
        const mine = rows.filter(shown);
        box.append(...mine.map(card));
        if (!mine.length) box.append(h("div", { class: "sub" }, on ? T("no answered or dropped questions match the filter") : T("no answered or dropped questions")));
    }
    // a link to a question that is not in this list (another filter, a removed one, a plan not visible): said, not silently ignored
    if (qHashId() && !box.querySelector(".qc.tgt")) box.prepend(h("div", { class: "sub qmiss" }, `${T("question ")}${qHashId()}${T(" is not in this list")}${on ? " · " : ""}`,
        on ? h("a", { href: `${qHref(view, { plan: null, who: null, to: null, mine: null }, tab)}#${encodeURIComponent(qHashId())}` }, T("show it")) : null));
    work.append(box);
    mount(container, root, state);
    // a link to a question (#q-<plan>-<n>): the card is marked .tgt, brought into view and focused on the first draw and on a step to another
    // question (the # of the address changes: popstate in the shell, hashchange in a page); :target does not apply to a card drawn after loading
    const focusHash = () => {
        const id = qHashId();
        for (const x of container.querySelectorAll(".qc.tgt")) { x.classList.remove("tgt"); if (x.getAttribute("tabindex") === "-1") x.removeAttribute("tabindex"); }
        const el = id ? [...container.querySelectorAll(".qc")].find((x) => x.id === id) : null;
        if (!el) return false;
        el.classList.add("tgt");
        if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
        try { el.focus({ preventScroll: true }); } catch { /* old engines */ }
        el.scrollIntoView({ block: "start" });
        return true;
    };
    if (!state.qScrolled && qHashId()) { state.qScrolled = true; focusHash(); }
    state.onQHash = () => {
        const id = qHashId();
        if (!id) { for (const x of container.querySelectorAll(".qc.tgt")) { x.classList.remove("tgt"); if (x.getAttribute("tabindex") === "-1") x.removeAttribute("tabindex"); } return; }
        const r = rows.find((x) => qAnchor(x) === id);
        if (!r) { rerender(); return; } // a question that is not in the list: the line about it
        const missing = !!container.querySelector(".qmiss");
        if (!shown(r) && state.qtab !== qTabOf(r)) { state.qtab = qTabOf(r); rerender(); } // the question on the other tab: its tab first, then the focus
        else if (missing) rerender(); // the line about a missing question is no longer true
        focusHash();
    };
    if (!state.qHashHooked && typeof addEventListener !== "undefined") {
        state.qHashHooked = true;
        addEventListener("popstate", () => state.onQHash?.());
        addEventListener("hashchange", () => state.onQHash?.());
    }
}

// "Pilots": two tabs — "Open" (?state=open, default; by the nearest check, without one — at the end) and "Closed" (?state=closed; newest
// outcome on top). Card: title, stage (link to the Gantt), where, since, state badge (pilotBadge — running/today/overdue N d/waits for a decision/
// pause/outcome; in the header, legend — "?" in the heading; on pause the reason <why> with class paused, overdue is not counted), target with thresholds, criterion,
// check history with authors, amends ("amend <date> (<who>):
// <fields> — <why>"), outcome, predecessor and continuation (links to their cards), reopened — "reopened → P-m" with a link to the continuation.
// Writes from the page (like the "Questions" screen): card buttons and forms by the pilot's can (check, pause, resume, reschedule,
// amend, outcome, reopen), write — PLAN_WRITE POST JSON; what was typed survives a redraw (state.pd), buttons are disabled while writing
// (state.pbusy), the server's error answer — a line at the card. A link to a
// pilot (#p-<plan>-<n>: "Hanging", stage panel, feed, /s/<uuid>) opens its tab, even if the address has a stale one. Filter — plan (?plan=)
// form fields — parsed on the page (the core checks again): numbers — dot or comma, metrics — one per line "name=number", thresholds — "name<=number"
// (core operators: = < <= > >=); a broken line — a local error at the card, it does not go to the server
const pNum = (t) => { const s = String(t ?? "").trim().replace(",", "."); return s !== "" && Number.isFinite(Number(s)) ? Number(s) : null; };
const pLines = (t) => String(t ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
const pThresh = (t) => { const out = []; for (const line of pLines(t)) { const m = /^(.+?)\s*(<=|>=|<|>|=)\s*(-?\d+(?:[.,]\d+)?)$/.exec(line);
    if (!m) return null; out.push({ metric: m[1].trim(), op: m[2], value: Number(m[3].replace(",", ".")) }); } return out; };
const pMetrics = (t) => { const out = []; for (const line of pLines(t)) { const m = /^(.+?)\s*=\s*(-?\d+(?:[.,]\d+)?)$/.exec(line);
    if (!m) return null; out.push({ name: m[1].trim(), value: Number(m[2].replace(",", ".")) }); } return out; };
const pAnchor = (r) => `p-${r.plan}-${r.n}`;
const pTabOf = (r) => (r.state === "open" ? "open" : "closed");
function pHref(view, patch = {}, tab = null) {
    const f = { ...view.filter, ...patch }, st = "state" in patch ? patch.state : tab;
    const q = new URLSearchParams(Object.entries({ plan: f.plan, state: st === "open" || st === "closed" ? st : null }).filter(([, v]) => v));
    return `${B(view)}/pilots${q.toString() ? `?${q}` : ""}`;
}
function pTabFrom(rows) {
    let want = null, hash = "";
    try { want = new URLSearchParams(location.search).get("state"); hash = decodeURIComponent(location.hash.slice(1)); } catch { /* build file, broken address — default */ }
    const target = hash.startsWith("p-") ? rows.find((r) => pAnchor(r) === hash) : null;
    return target ? pTabOf(target) : want === "closed" ? "closed" : "open";
}
export function renderPilots(container, view, state = {}) {
    const { root, work, stage: pane } = page(view, state);
    const rows = view.rows ?? [], f = view.filter ?? {};
    const tab = (state.ptab ??= pTabFrom(rows));
    const open = rows.filter((r) => r.state === "open"), past = rows.filter((r) => r.state !== "open"), late = open.filter((r) => pilotStatus(r).k === "late").length;
    const drafts = (state.pd ??= new Map()), errs = (state.perr ??= new Map()), busy = (state.pbusy ??= new Set()), more = (state.pmore ??= new Set());
    const writer = typeof PLAN_WRITE === "function" ? PLAN_WRITE : null;
    const rerender = () => renderPilots(container, view, state);
    const panel = stagePanel(view, state, root, pane); // the stage panel on a link click (no PLAN_READ — null, links as before)
    state.panelRerender = panel ? rerender : null;
    work.append(h("div", { class: "top" }, h("h1", {}, T("Pilots")),
        h("span", { class: "m" }, `${T("open ")}${open.length}${late ? `${T(" · check overdue — ")}${late}` : ""}${T(" · closed ")}${past.length}${f.plan ? `${T(" · plan ")}${f.plan}` : ""}`),
        popBtn(state, "plegend", "?", pilotLegend, T("pilot states: what the badge means"))));
    const tabLink = (t, label, n) => h("a", { class: `tb qtab${tab === t ? " on" : ""}`, href: pHref(view, { state: t }), "data-tab": t, "aria-current": tab === t ? "page" : null }, `${label} (${n})`);
    work.append(h("nav", { class: "qtabs", "aria-label": T("pilot tabs") }, tabLink("open", T("Open"), open.length), tabLink("closed", T("Closed"), past.length)));
    const planOpts = [[null, T("all")], ...(view.plans ?? []).filter((p) => !p.draft_of).map((p) => [p.name, `${p.title} · ${p.name}`])];
    work.append(h("div", { class: "ctl" },
        h("label", {}, T("plan"), h("select", { "data-f": "plan", onchange: (ev) => location.assign(pHref(view, { plan: ev.target.value || null }, tab)) },
            ...planOpts.map(([v, t]) => h("option", { value: v ?? "", selected: (v ?? "") === (f.plan ?? "") ? "" : null }, t)))),
        f.plan ? h("a", { class: "tb", href: pHref(view, { plan: null }, tab), style: "text-decoration:none" }, T("reset")) : null,
        writer ? h("span", { class: "m", title: T("forms in the card — by rights on the pilot") }, T("check, pause, amend and outcome — right here"))
            : h("span", { class: "m", title: T("build file and a page without writes") }, T("check and outcome — with the aiplan check / aiplan pilot-close commands"))));
    const box = h("div", { class: "qs", "data-keep": "list" });
    const who = (r) => h("span", { title: T("who recorded · through what") }, authorLine(view, r));
    // going to another pilot (predecessor, continuation): its tab and card — without a new document
    const toPilot = (id) => { const r = rows.find((x) => x.id === id); return h("a", { href: r ? `#${pAnchor(r)}` : pilotHref(view, id), onclick: (ev) => {
        if (!r || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        ev.preventDefault(); state.ptab = pTabOf(r); renderPilots(container, view, state); document.getElementById(pAnchor(r))?.scrollIntoView(); } }, id); };
    // write (like the "Questions" screen): the REST route of the pilot operation (the same in local serve), the server's answer —
    // an error at the card; after success — the pilot's drafts are wiped, the screen is refreshed (state.refresh reloads the view)
    const act = async (r, op, body) => {
        if (busy.has(r.id)) return;
        busy.add(r.id); errs.delete(r.id); rerender();
        try {
            await writer(`/api/plans/${encodeURIComponent(r.plan)}/pilots/P-${r.n}/${op}`, body);
            for (const k of [...drafts.keys()]) if (k.startsWith(`${r.id}\n`)) drafts.delete(k);
        } catch (e) { errs.set(r.id, String(e?.message ?? e)); }
        busy.delete(r.id); rerender(); state.refresh?.();
    };
    const field = (r, k, tag, attrs = {}) => {
        const n = h(tag, { ...attrs, disabled: busy.has(r.id) ? "" : null, "data-keep": `p:${r.id}:${k}`, "data-pk": `${r.id}:${k}` });
        n.value = drafts.get(`${r.id}\n${k}`) ?? "";
        n.addEventListener("input", () => drafts.set(`${r.id}\n${k}`, n.value));
        return n;
    };
    // an expandable form: the open state survives a redraw (state.pmore, key — pilot+operation)
    const det = (r, op, title) => {
        const key = `${r.id}:${op}`, d = h("details", { class: "qmore", "data-op": op, open: more.has(key) ? "" : null }, h("summary", {}, title));
        d.addEventListener("toggle", () => { if (d.open) more.add(key); else more.delete(key); });
        return d;
    };
    const btn = (r, op, label, onclick) => h("button", { class: "tb", type: "button", "data-act": op, disabled: busy.has(r.id) ? "" : null, onclick }, label);
    const need = (r, what, v) => { if (!String(v ?? "").trim()) { errs.set(r.id, `${what}${T(": must be filled in")}`); rerender(); return false; } return true; };
    const card = (r) => {
        const paused = r.state === "open" && !!r.paused, lt = r.state === "open" && !paused && pilotStatus(r).k === "late";
        const can = writer ? r.can ?? {} : {};
        const el = h("article", { class: `qc pc ${r.state}${lt ? " late" : ""}${paused ? " paused" : ""}`, id: pAnchor(r), "data-p": r.id },
            // the title first, the id row — P-n with the copy button, the plan, since, the opener, the state — on the line below it
            h("div", { class: "qt" }, mdInline(r.title, view)),
            h("div", { class: "qh" }, h("code", {}, r.id), copyBtn("⧉", r.id), h("a", { href: `${B(view)}/p/${encodeURIComponent(r.plan)}`, title: r.planTitle }, r.planTitle),
                h("span", {}, `${T("since ")}${pilotNextText(r.since)}`), h("span", {}, T("opened by "), who(r.opener)), h("span", { class: "to" }, pilotBadge(r))));
        el.append(h("div", { class: "qm" }, h("b", {}, T("stage: ")), r.item.removed ? h("code", { title: T("stage removed") }, r.item.id)
            : h("a", { href: stageHref(view, r.plan, encodeURIComponent(r.item.key)), title: r.item.title ?? r.item.id, onclick: panel ? panelClick(panel, r.plan, r.item.key) : null }, r.item.id), r.item.title ? ` — ${r.item.title}` : null));
        if (r.where) el.append(h("div", { class: "qm" }, h("b", {}, T("where: ")), mdInline(r.where, view)));
        if (pilotCoverageText(r) != null) el.append(h("div", { class: "qm pcov" }, ...pilotCoverageNodes(r)));
        // thresholds: "thresholds k of n ✓" by the last comparison, then the verdict of each threshold by the last check with metrics
        // (line form — as in the cli, plan.mjs printPilot); "no number" — the metric is not in it; without such a check — a threshold without an arrow
        if (r.last) el.append(h("div", { class: "qm th" }, pilotThOkText(r) ?? ""));
        for (const t of r.thresholds ?? []) { const x = (r.checks ?? []).filter((c) => c.verdicts?.length).pop()?.verdicts?.find((v) => v.metric === t.metric);
            el.append(h("div", { class: "qm th" }, `${t.metric} ${pilotOp(t.op)} ${t.value}`,
                !x ? null : x.state === "missing" ? [" · ", h("span", { class: "miss" }, T("no number"))] : [" → ", x.actual, " ", h("span", { class: x.state === "ok" ? "ok" : "fail" }, x.state === "ok" ? "✓" : "✗")])); }
        // a metric series — the last 8 values as mini bars: height — a number 0…100 from the page's normalization by the series min…max
        // (all equal — 100), only the computed number goes into style; value and date — in title as text
        for (const [name, pts] of Object.entries(r.series ?? {})) { const v8 = (pts ?? []).slice(-8), nums = v8.map((p) => Number(p.value)).filter(Number.isFinite);
            if (!nums.length) continue; const mn = Math.min(...nums), mx = Math.max(...nums);
            el.append(h("div", { class: "qm th" }, name, " ", h("span", { class: "spark" }, ...v8.map((p) => { const v = Number(p.value), n = Number.isFinite(v) ? (mx === mn ? 100 : clamp(Math.round(((v - mn) / (mx - mn)) * 100), 0, 100)) : 0;
                return h("span", { class: "sb", style: `height:${n}%`, title: `${fmtS(String(p.at).slice(0, 10))} · ${p.value}` }); })))); }
        // an open one: state badge (pilotBadge) + check date; on pause — instead of it the reason "<why>" with class paused
        // (overdue is not counted; the previous date — in the badge tooltip and here)
        if (r.state === "open") el.append(h("div", { class: "qm" }, pilotBadge(r), paused
            ? [" ", h("span", { class: "paused", title: `${T("paused since ")}${fmtS(String(r.paused.since ?? "").slice(0, 16))}${T(" · check ")}${r.next ? pilotNextText(r.next) : T("waits for a decision")}${T(" is not counted")}` }, r.paused.why ?? T("no reason"))]
            : r.next ? [" ", h("b", {}, T("next check: ")), h("span", {}, pilotNextText(r.next))] : null));
        if (r.criterion) el.append(h("div", { class: "qm" }, h("b", {}, T("criterion: ")), mdInline(r.criterion, view)));
        if (r.from) el.append(h("div", { class: "qm" }, h("b", {}, T("continuation of pilot ")), toPilot(r.from)));
        for (const c of r.checks ?? []) el.append(h("div", { class: "pch" }, h("div", { class: "qm" }, h("b", {}, `${T("check ")}${fmtS(c.at)}: `), mdInline(c.text ?? "", view)),
            h("div", { class: "qm" }, `${T("next: ")}${c.next ? pilotNextText(c.next) : T("waits for a decision")} · `, who(c))));
        // amends: "amend <date> (<who>): <fields> — <why>", values after the amend (where and criterion — inline markdown, as h() text)
        for (const a of r.amends ?? []) { const F = a.fields ?? {}, fs = [];
            if (F.where != null) fs.push([T("where: "), mdInline(F.where, view, null, 220)]);
            if (F.criterion != null) fs.push([T("criterion: "), mdInline(F.criterion, view, null, 220)]);
            if (F.target != null) fs.push([`${T("target ")}${coverageInt(F.target)}${F.unit != null ? ` ${F.unit}` : ""}`]);
            if (F.thresholds?.length) fs.push([T("thresholds: ") + F.thresholds.map((t) => `${t.metric} ${pilotOp(t.op)} ${t.value}`).join(", ")]);
            el.append(h("div", { class: "qm qamp" }, h("b", {}, `${T("amend ")}${fmtS(a.at)}`), " (", who(a), "): ", ...fs.flatMap((p, n) => (n ? [", ", ...p] : p)),
                a.why ? [" — «", mdInline(a.why, view, null, 220), "»"] : null)); }
        if (r.end) el.append(h("div", { class: "qa" }, h("b", {}, `${PILOT_STATE[r.state] ?? r.state} ${fmtS(r.end.at)}${r.end.why ? ": " : ""}`), r.end.why ? mdInline(r.end.why, view) : null,
            r.end.to ? h("span", {}, " → ", toPilot(r.end.to)) : null, h("div", { class: "qm" }, who(r.end))));
        // reopened: "reopened <date> → P-m" with a link to the continuation card (the same tab navigation as "continuation")
        if (r.reopened) el.append(h("div", { class: "qa" }, h("b", {}, `${T("reopened ")}${fmtS(r.reopened.at)} → `), toPilot(r.reopened.to),
            r.reopened.why ? h("span", {}, ": ", mdInline(r.reopened.why, view)) : null));
        // ── actions from the page: card buttons and forms by the pilot's can (write — PLAN_WRITE; the build file has none — no buttons either) ──
        if (writer) {
            if (can.check) { const d = det(r, T("check"), "check"),
                txt = field(r, "ctext", "textarea", { placeholder: T("result (markdown, required)"), rows: "2" }),
                nx = field(r, "cnext", "input", { placeholder: T("next check — 2026-12-20 or 2026-12-20 10:00; empty — «waits for a decision»") }),
                cv = field(r, "ccov", "input", { placeholder: T("coverage — an integer or k/n (537/1699)") }),
                mt = field(r, "cmet", "textarea", { placeholder: T("metrics one per line: name=number (errors=0)"), rows: "2" });
                d.append(h("div", { class: "qx" }, txt), h("div", { class: "qx" }, nx), h("div", { class: "qx" }, cv), h("div", { class: "qx" }, mt),
                    h("div", { class: "qx" }, btn(r, "check", T("Record the check"), () => {
                        if (!need(r, T("check — result"), txt.value)) return;
                        const body = { text: txt.value.trim() };
                        if (nx.value.trim()) body.next = nx.value.trim();
                        const cov = cv.value.trim();
                        if (cov) { const m = /^(\d+)\s*\/\s*(\d+)$/.exec(cov), n = m ? null : pNum(cov);
                            if (m) { body.covered = Number(m[1]); body.total = Number(m[2]); }
                            else if (n != null && Number.isInteger(n) && n >= 0) body.covered = n;
                            else { errs.set(r.id, T("coverage: an integer ≥ 0 or k/n")); rerender(); return; } }
                        if (mt.value.trim()) { const mm = pMetrics(mt.value);
                            if (!mm?.length) { errs.set(r.id, T("metrics: a line «name=number», the number is finite")); rerender(); return; }
                            body.metrics = mm; }
                        act(r, T("check"), body); })));
                el.append(d); }
            if (can.pause) { const d = det(r, T("pause"), "pause"), why = field(r, "pwhy", "input", { placeholder: T("why paused (required)") });
                d.append(h("div", { class: "qx" }, T("why"), why, btn(r, "pause", T("Pause"), () => {
                    if (!need(r, T("pause — reason"), why.value)) return; act(r, "pause", { why: why.value.trim() }); })));
                el.append(d); }
            if (can.resume) { const d = det(r, T("resume"), "resume"),
                nx = field(r, "rnext", "input", { placeholder: T("next check (required) — 2026-12-20 or 2026-12-20 10:00") }),
                why = field(r, "rwhy", "input", { placeholder: T("why (optional)") });
                d.append(h("div", { class: "qx" }, T("check"), nx, T("why"), why, btn(r, "resume", T("Resume"), () => {
                    if (!need(r, T("resume — next check"), nx.value)) return;
                    act(r, "resume", { next: nx.value.trim(), ...(why.value.trim() ? { why: why.value.trim() } : {}) }); })));
                el.append(d); }
            if (can.next) { const d = det(r, "next", T("reschedule")),
                nx = field(r, "nnext", "input", { placeholder: T("new check (required) — 2026-12-20 or 2026-12-20 10:00") }),
                why = field(r, "nwhy", "input", { placeholder: T("why rescheduled (required)") });
                d.append(h("div", { class: "qx" }, T("check"), nx, T("why"), why, btn(r, "next", T("Reschedule"), () => {
                    if (!need(r, T("reschedule — check"), nx.value) || !need(r, T("reschedule — reason"), why.value)) return;
                    act(r, "next", { next: nx.value.trim(), why: why.value.trim() }); })));
                el.append(d); }
            if (can.amend) { const d = det(r, T("amend"), "amend"),
                w = field(r, "awhere", "input", { placeholder: T("where — new value (optional)") }),
                c = field(r, "acrit", "input", { placeholder: T("criterion — new value (optional)") }),
                tg = field(r, "atarget", "input", { placeholder: T("target — an integer ≥ 1") }), un = field(r, "aunit", "input", { placeholder: T("unit (hosts)") }),
                th = field(r, "athr", "textarea", { placeholder: T("thresholds one per line, set all of them (errors<=0)"), rows: "2" }),
                wy = field(r, "awhy", "input", { placeholder: T("why amend (required)") });
                d.append(h("div", { class: "qx" }, T("where"), w), h("div", { class: "qx" }, T("criterion"), c),
                    h("div", { class: "qx" }, T("target"), tg, T("unit"), un), h("div", { class: "qx" }, th),
                    h("div", { class: "qx" }, T("reason"), wy, btn(r, "amend", T("Amend"), () => {
                        if (!need(r, T("amend — reason"), wy.value)) return;
                        const body = { why: wy.value.trim() };
                        if (w.value.trim()) body.where = w.value.trim();
                        if (c.value.trim()) body.criterion = c.value.trim();
                        const tv = tg.value.trim(), uv = un.value.trim();
                        if (tv || uv) { const t = pNum(tv);
                            if (t == null || !Number.isInteger(t) || t < 1 || !uv) { errs.set(r.id, T("target — an integer ≥ 1, paired with a unit")); rerender(); return; }
                            body.target = t; body.unit = uv; }
                        if (th.value.trim()) { const t = pThresh(th.value);
                            if (!t?.length) { errs.set(r.id, T("thresholds: a line «name<=number», operators = < <= > >= (name — letters, digits, _ . -)")); rerender(); return; }
                            body.thresholds = t; }
                        if (body.where == null && body.criterion == null && body.target == null && body.thresholds == null) { errs.set(r.id, T("amend: at least one field is needed")); rerender(); return; }
                        act(r, "amend", body); })));
                el.append(d); }
            if (can.close) { const d = det(r, "close", T("outcome: accept · roll back · extend")),
                aw = field(r, "cawhy", "input", { placeholder: T("accept — result (required)") }),
                rw = field(r, "crwhy", "input", { placeholder: T("roll back — reason (required)") }),
                xt = field(r, "extitle", "input", { placeholder: T("extend — title of the continuation (required)") }),
                xw = field(r, "exwhere", "input", { placeholder: T("extend — where (empty — the previous one)") }),
                xn = field(r, "exnext", "input", { placeholder: T("extend — next check (empty — the previous one)") });
                d.append(h("div", { class: "qx" }, aw, btn(r, "accept", T("Accept"), () => {
                    if (!need(r, T("accept — result"), aw.value)) return; act(r, "close", { outcome: "accept", why: aw.value.trim() }); })),
                    h("div", { class: "qx" }, rw, btn(r, "rollback", T("Roll back"), () => {
                        if (!need(r, T("roll back — reason"), rw.value)) return; act(r, "close", { outcome: "rollback", why: rw.value.trim() }); })),
                    h("div", { class: "qx" }, xt), h("div", { class: "qx" }, xw, xn),
                    h("div", { class: "qx" }, btn(r, "extend", T("Extend"), () => {
                        if (!need(r, T("extend — title of the continuation"), xt.value)) return;
                        act(r, "close", { outcome: "extend", title: xt.value.trim(), ...(xw.value.trim() ? { where: xw.value.trim() } : {}), ...(xn.value.trim() ? { next: xn.value.trim() } : {}) }); })));
                el.append(d); }
            if (can.reopen) { const d = det(r, T("reopen"), "reopen"),
                wy = field(r, "owhy", "input", { placeholder: T("why reopen (required)") }),
                nx = field(r, "onext", "input", { placeholder: T("check of the continuation (empty — the previous one)") });
                d.append(h("div", { class: "qx" }, T("reason"), wy, btn(r, "reopen", T("Reopen"), () => {
                    if (!need(r, T("reopen — reason"), wy.value)) return;
                    act(r, "reopen", { why: wy.value.trim(), ...(nx.value.trim() ? { next: nx.value.trim() } : {}) }); })),
                    h("div", { class: "qx" }, T("check"), nx));
                el.append(d); }
        }
        if (errs.has(r.id)) el.append(h("div", { class: "err", role: "alert" }, errs.get(r.id)));
        return el;
    };
    const mine = rows.filter((r) => pTabOf(r) === tab);
    box.append(...mine.map(card));
    if (!mine.length) box.append(h("div", { class: "sub" }, tab === "open" ? T("no open pilots") : T("no closed pilots")));
    work.append(box);
    mount(container, root, state);
    // navigation by a link to a pilot (#p-<plan>-<n>): scroll to it after the first render
    if (!state.pScrolled && typeof location !== "undefined" && location.hash.startsWith("#p-")) { state.pScrolled = true; let id = location.hash.slice(1); try { id = decodeURIComponent(id); } catch {} document.getElementById(id)?.scrollIntoView(); }
}

// "Goals": four tabs by state — "Set" (?state=set, by number,
// default), "Paused" (?state=paused), "Reached" (?state=reached), "Cancelled" (?state=cancelled). Card: id, title
// and "why", "metric <cur> <unit>" with the real percentage and a bar base → now → goal (the width is clamped 0…100 only for drawing — the core does
// not clamp pct, it may be negative and >100), "base (dd.mm) → goal", "measured dd.mm", "no measurement N d", "due dd.mm, on track/behind",
// sparkline of measurements, linked stages (click — the stage panel, as in "Pilots"), owner, amends and state history. Write — PLAN_WRITE,
// like "Pilots": a measurement, amending the measure, state transitions (reached/cancelled/pause/resume/reopen — by can and the owner),
// link/unlink a stage; "reached" — only when the last measurement got to the goal (can.reach). The build file has no PLAN_WRITE — no forms either
const gAnchor = (r) => `g-${r.n}`;
// goal states: state words — in the card header, the result line and the transition form
const GS = { set: T("set"), paused: T("paused"), reached: T("reached"), cancelled: T("cancelled") };
const gTabOf = (r) => (r.state === "paused" || r.state === "reached" || r.state === "cancelled" ? r.state : "set");
function gHref(view, patch = {}, tab = null) {
    const st = "state" in patch ? patch.state : tab;
    return `${B(view)}/goals${st === "paused" || st === "reached" || st === "cancelled" ? `?state=${st}` : ""}`;
}
function gTabFrom(rows) {
    let want = null, hash = "";
    try { want = new URLSearchParams(location.search).get("state"); hash = decodeURIComponent(location.hash.slice(1)); } catch { /* build file, broken address — default */ }
    const target = hash.startsWith("g-") ? rows.find((r) => gAnchor(r) === hash) : null;
    if (target) return gTabOf(target);
    return want === "paused" || want === "reached" || want === "cancelled" ? want : "set";
}
// "N[/M]" from a form (the same parsing as oNum in the cli): the decimal sign — dot or comma, the denominator — only together with a number
const gNum = (t) => { const m = /^(-?\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?$/.exec(String(t ?? "").trim().replace(",", "."));
    return m ? { value: Number(m[1]), ...(m[2] != null ? { total: Number(m[2]) } : {}) } : null; };
const gVal = (v, t) => `${coverageInt(v)}${t != null ? `/${coverageInt(t)}` : ""}`;
const gPct = (p) => `${Number(p).toFixed(1)} %`;
const gDm = (x) => fmtS(String(x ?? "").slice(0, 10));
// description of a measure amend — the same lines as in the cli (plan.mjs oAmendDesc): the set fields in one line
const gAmendDesc = (f = {}) => [f.title != null ? `${T("title → ")}${f.title}` : null, f.why !== undefined ? (f.why == null ? T("why removed") : `${T("why → ")}${f.why}`) : null,
    f.unit !== undefined ? (f.unit == null ? T("unit removed") : `${T("unit → ")}${f.unit}`) : null, f.base != null ? `${T("base ")}${gVal(f.base, f.base_total)}` : null,
    f.base_at !== undefined ? `${T("base as of ")}${f.base_at ?? "—"}` : null, f.target != null ? `${T("goal ")}${gVal(f.target, f.target_total)}` : null,
    f.due !== undefined ? `${T("due ")}${f.due ?? "—"}` : null, f.every != null ? `${T("measure every ")}${f.every}${T(" d")}` : null].filter(Boolean).join(" · ") || "—";
// the bar base → now → goal and the sparkline — SVG through s(): computed numbers go into attributes (pct for the width is clamped, series points —
// min…max normalization per page, all equal — the middle), there are no text nodes from data in the markup
const gBar = (pct) => { const n = Number(pct), w = Number.isFinite(n) ? clamp(n, 0, 100) : 0;
    // s() takes only text as the third argument: SVG child elements — through append
    const bar = s("svg", { class: "gbar", viewBox: "0 0 100 4", preserveAspectRatio: "none", role: "img", "aria-label": `${T("progress ")}${gPct(pct)}` });
    bar.append(s("rect", { class: "gbg", width: 100, height: 4, rx: 2 }), s("rect", { class: "gfg", width: w, height: 4, rx: 2 }));
    return bar; };
const gSpark = (pts) => { const nums = pts.map((p) => (p.total != null && p.total ? p.value / p.total : p.value)),
    mn = Math.min(...nums), mx = Math.max(...nums),
    xy = nums.map((v, i) => `${nums.length === 1 ? 50 : (i / (nums.length - 1)) * 100},${22 - (mx === mn ? 11 : ((v - mn) / (mx - mn)) * 20)}`).join(" ");
    const svg = s("svg", { class: "gspark", viewBox: "0 0 100 24", preserveAspectRatio: "none", role: "img", "aria-label": `${T("measurement series: ")}${pts.length}` });
    svg.append(s("polyline", { points: xy }), s("title", {}, `${T("last measurement ")}${gDm(pts[pts.length - 1].at)} · ${gVal(pts[pts.length - 1].value, pts[pts.length - 1].total)}`));
    return svg; };
export function renderGoals(container, view, state = {}) {
    const { root, work, stage: pane } = page(view, state);
    const rows = view.rows ?? [];
    const tab = (state.gtab ??= gTabFrom(rows));
    const cnt = { set: 0, paused: 0, reached: 0, cancelled: 0 };
    for (const r of rows) cnt[gTabOf(r)]++;
    const drafts = (state.gd ??= new Map()), errs = (state.gerr ??= new Map()), busy = (state.gbusy ??= new Set()), more = (state.gmore ??= new Set());
    const writer = typeof PLAN_WRITE === "function" ? PLAN_WRITE : null;
    const rerender = () => renderGoals(container, view, state);
    const panel = stagePanel(view, state, root, pane); // the stage panel on a link click (no PLAN_READ — null, links as before)
    state.panelRerender = panel ? rerender : null;
    work.append(h("div", { class: "top" }, h("h1", {}, T("Goals")),
        h("span", { class: "m" }, `${T("set ")}${cnt.set}${T(" · paused ")}${cnt.paused}${T(" · reached ")}${cnt.reached}${T(" · cancelled ")}${cnt.cancelled}${T(" · goals above plans: base → now → goal")}`),
        writer ? h("span", { class: "m", title: T("forms in the card — by rights on the goal") }, T("measurement, amend, states and stage links — right here"))
            : h("span", { class: "m", title: T("build file and a page without writes") }, T("measurement and amend — with the aiplan measure / aiplan goal set commands"))));
    const tabLink = (t, label, n) => h("a", { class: `tb qtab${tab === t ? " on" : ""}`, href: gHref(view, { state: t }), "data-tab": t, "aria-current": tab === t ? "page" : null }, `${label} (${n})`);
    work.append(h("nav", { class: "qtabs", "aria-label": T("goal tabs") },
        tabLink("set", T("Set"), cnt.set), tabLink("paused", T("Paused"), cnt.paused), tabLink("reached", T("Reached"), cnt.reached), tabLink("cancelled", T("Cancelled"), cnt.cancelled)));
    const box = h("div", { class: "qs", "data-keep": "list" });
    const who = (r) => h("span", { title: T("who recorded · through what") }, authorLine(view, r));
    // write (like "Pilots"): the REST route of the goal operation, the server's answer — an error at the card; after success — the goal's drafts are wiped,
    // the screen is refreshed (state.refresh reloads the view). route — for operations with another name in the url (a measurement goes to /points)
    const act = async (r, op, body, route = op) => {
        if (busy.has(r.id)) return;
        busy.add(r.id); errs.delete(r.id); rerender();
        try {
            await writer(`/api/outcomes/${encodeURIComponent(r.id)}/${route}`, body);
            for (const k of [...drafts.keys()]) if (k.startsWith(`${r.id}\n`)) drafts.delete(k);
        } catch (e) { errs.set(r.id, String(e?.message ?? e)); }
        busy.delete(r.id); rerender(); state.refresh?.();
    };
    const field = (r, k, tag, attrs = {}) => {
        const n = h(tag, { ...attrs, disabled: busy.has(r.id) ? "" : null, "data-keep": `g:${r.id}:${k}`, "data-pk": `${r.id}:${k}` });
        n.value = drafts.get(`${r.id}\n${k}`) ?? "";
        n.addEventListener("input", () => drafts.set(`${r.id}\n${k}`, n.value));
        return n;
    };
    const det = (r, op, title) => {
        const key = `${r.id}:${op}`, d = h("details", { class: "qmore", "data-op": op, open: more.has(key) ? "" : null }, h("summary", {}, title));
        d.addEventListener("toggle", () => { if (d.open) more.add(key); else more.delete(key); });
        return d;
    };
    const btn = (r, op, label, onclick) => h("button", { class: "tb", type: "button", "data-act": op, disabled: busy.has(r.id) ? "" : null, onclick }, label);
    const need = (r, what, v) => { if (!String(v ?? "").trim()) { errs.set(r.id, `${what}${T(": must be filled in")}`); rerender(); return false; } return true; };
    const dateFld = (r, what, v) => { if (v && !isDate(v)) { errs.set(r.id, `${what}${T(": date YYYY-MM-DD")}`); rerender(); return false; } return true; };
    const card = (r) => {
        const can = writer ? r.can ?? {} : {};
        const last = r.points.length ? r.points[r.points.length - 1] : null;
        const el = h("article", { class: `qc gc ${r.state}`, id: gAnchor(r), "data-g": r.id },
            // the title first, the id row — G-n with the copy button, created, the owner, the state — on the line below it
            r.title ? h("div", { class: "qt" }, r.title) : null,
            h("div", { class: "qh" }, h("code", {}, r.id), copyBtn("⧉", r.id),
                h("span", {}, `${T("created ")}${gDm(r.at)}`), h("span", {}, T("owner "), who(r.owner)),
                // goal states: the state chip in the header; for a set goal — if the last measurement already got to the goal, a hint to mark it
                h("span", { class: "to" }, r.state === "reached" || r.state === "paused" || r.state === "cancelled" ? h("span", { class: `gstate gs-${r.state}` }, `${GS[r.state]} ${gDm(r.stateAt?.at)}`)
                    : r.reached ? h("span", { class: "greached", title: T("the last measurement reached the goal — it can be marked reached") }, `${T("measurement reached the goal ")}${gDm(r.reached.at)}`) : null)),
            r.why ? h("div", { class: "qm" }, h("b", {}, T("why: ")), r.why) : null,
            h("div", { class: "qm" }, h("b", {}, `${r.metric}: `), h("span", { class: "gpct" }, `${gVal(r.cur, r.cur_total)}${r.unit ? ` ${r.unit}` : ""}`),
                " · ", h("span", { class: "gpct" }, gPct(r.pct))),
            h("div", { class: "qm" }, gBar(r.pct)),
            h("div", { class: "qm" }, `${T("base ")}${gVal(r.base, r.base_total)}${r.base_at ? ` (${gDm(r.base_at)})` : ""}${T(" → goal ")}${gVal(r.target, r.target_total)} · `,
                r.better === "more" ? T("the metric rises to the goal") : T("the metric falls to the goal"), `${T(" · measure every ")}${r.every}${T(" d")}`),
            // goal states: "no measurement" and "behind" — about a set goal (a paused goal is not hanging)
            h("div", { class: "qm" }, T("measured "), h("b", {}, gDm(last ? last.at : r.at)),
                r.due ? [T(" · due "), h("b", {}, gDm(r.due)), ...(r.state === "set" ? [", ", r.late || r.onTrack === false ? h("span", { class: "late" }, T("behind")) : T("on track")] : [])] : null, // h() unfolds one level — nested only by spread
                r.stale != null && r.state === "set" ? [" · ", h("span", { class: "stale" }, `${T("no measurement ")}${r.stale}${T(" d")}`)] : null));
        if (r.points.length) el.append(h("div", { class: "qm" }, T("measurements: "), gSpark(r.points.slice(-30))));
        // goal units: the card of a list goal — "remaining N" (unit key, title, stage as a link —
        // a click opens the stage panel in this same screen, as for linked stages; "no stage" highlighted), folded "done K"
        // and "skipped S" (reason and date), the line "shift over a day" with keys in details. The owner (can.skip) — for each todo unit
        // "skip" with a required reason, for a skipped one — "restore" (write — PLAN_WRITE, like the other card forms)
        if (r.units) { const u = r.units;
            el.append(h("div", { class: "qm qgu" }, h("b", {}, `${T("remaining ")}${u.done + u.todo.length}:`)));
            for (const t of u.todo) { const [plan, ...ks] = String(t.item?.id ?? "").split("/"), key = ks.join("/");
                // the titles first (the unit's, then its stage's), the ids — on the line below: the unit key, the stage link, the status
                const row = h("div", { class: "qm gu", "data-gu": t.key },
                    h("span", { class: "gut" }, [t.title, t.item && !t.item.hidden && !t.item.removed ? t.item.title : null].filter(Boolean).join(" — ")),
                    h("span", { class: "guk" }, h("code", {}, t.key), " · ",
                        !t.item ? h("span", { class: "gunone" }, T("no stage"))
                            : t.item.hidden ? h("span", { class: "miss" }, T("stage hidden (the plan is not visible to you)"))
                            : t.item.removed ? h("code", { title: T("stage removed") }, t.item.id)
                            : h("a", { href: stageHref(view, plan, encodeURIComponent(key)), title: t.item.title ?? t.item.id, onclick: panel ? panelClick(panel, plan, key) : null }, t.item.id),
                        t.item?.status ? ` · ${STATUS[t.item.status]?.label ?? t.item.status}` : null));
                if (can.skip) { const d = det(r, `skip:${t.key}`, T("skip")), wy = field(r, `swhy:${t.key}`, "input", { placeholder: T("why you skip it (required)") });
                    d.append(h("div", { class: "qx" }, T("reason"), wy, btn(r, `skip:${t.key}`, T("Skip"), () => {
                        if (!need(r, T("skip — reason"), wy.value)) return;
                        act(r, "skip", { key: t.key, why: wy.value.trim() }); })));
                    row.append(d); }
                el.append(row); }
            if (u.doneList.length) { const d = h("details", { class: "qmore", "data-op": "done-list" }, h("summary", {}, `${T("done ")}${u.doneList.length}`));
                for (const x of u.doneList) d.append(h("div", { class: "qm gu gdone", "data-gud": x.key },
                    x.title ? h("span", { class: "gut" }, x.title) : null, h("span", { class: "guk" }, h("code", {}, x.key))));
                el.append(d); }
            if (u.skipped.length) { const d = h("details", { class: "qmore", "data-op": "skipped" }, h("summary", {}, `${T("skipped ")}${u.skipped.length}`));
                for (const x of u.skipped) { const row = h("div", { class: "qm gu gskip", "data-gus": x.key },
                    x.title ? h("span", { class: "gut" }, x.title) : null,
                    h("span", { class: "guk" }, h("code", {}, x.key), ` — «${x.why ?? T("no reason")}${T("» · skipped ")}${gDm(x.at)}`));
                    if (can.skip) row.append(btn(r, `unskip:${x.key}`, T("Restore"), () => act(r, "unskip", { key: x.key })));
                    d.append(row); }
                el.append(d); }
            if (u.shift) { const sh = u.shift;
                el.append(h("div", { class: "qm gsh" }, h("b", {}, T("shift over a day: ")),
                    `+${sh.done.length}${T(" done · −")}${sh.back.length}${T(" returned · +")}${sh.added.length}${T(" new · −")}${sh.removed.length}${T(" gone")}`, `${T(" · against ")}${gDm(sh.since)}`));
                const d = h("details", { class: "qmore", "data-op": "shift" }, h("summary", {}, T("shift keys")));
                for (const [w, arr] of [[T("done"), sh.done], [T("returned"), sh.back], [T("new"), sh.added], [T("gone"), sh.removed]])
                    d.append(h("div", { class: "qm" }, h("b", {}, `${w} (${arr.length}): `), arr.map((x) => `${x.key}${x.title ? ` — ${x.title}` : ""}`).join(", ") || "—"));
                el.append(d); } }
        for (const it of r.items) { const [plan, ...ks] = String(it.id ?? "").split("/"), key = ks.join("/");
            el.append(h("div", { class: "qm" }, h("b", {}, T("stage: ")),
                it.hidden ? h("span", { class: "miss" }, T("hidden (the plan is not visible to you)"))
                    : it.removed ? h("code", { title: T("stage removed") }, it.id)
                    : h("a", { href: stageHref(view, plan, encodeURIComponent(key)), title: it.title ?? it.id, onclick: panel ? panelClick(panel, plan, key) : null }, it.id),
                !it.hidden && !it.removed && it.title ? ` — ${it.title}` : null,
                it.status ? ` · ${STATUS[it.status]?.label ?? it.status}` : null, it.end ? `${T(" · by ")}${gDm(it.end)}` : null)); }
        if (r.amends?.length) { const d = h("details", { class: "qmore" }, h("summary", {}, `${T("amends (")}${r.amends.length})`));
            for (const a of r.amends) d.append(h("div", { class: "qm qamp" }, h("b", {}, `${T("amend ")}${gDm(a.at)}`), " (", who(a), "): ", gAmendDesc(a.fields), a.why ? ` — «${a.why}»` : null));
            el.append(d); }
        // goal states: the transition line — for any state except set (text — only as text nodes, XSS-safe)
        if (r.state && r.state !== "set" && r.stateAt)
            el.append(h("div", { class: "qa" }, h("b", {}, `${GS[r.state] ?? r.state} ${gDm(r.stateAt.at)}${r.stateAt.why ? ": " : ""}`), r.stateAt.why ?? null));
        // state history — the same fold as amends (the first record — creation)
        if ((r.states?.length ?? 0) > 1) { const d = h("details", { class: "qmore" }, h("summary", {}, `${T("states (")}${r.states.length})`));
            for (const e of r.states) d.append(h("div", { class: "qm gst" }, h("b", {}, `${GS[e.state] ?? e.state} ${gDm(e.at)}`), " (", who(e), ")", e.why ? ` — «${e.why}»` : null));
            el.append(d); }
        // ── actions from the page: card forms by the goal's can (write — PLAN_WRITE; the build file has none — no forms either) ──
        if (writer) {
            if (can.measure) { const d = det(r, "measure", T("measurement")),
                v = field(r, "mval", "input", { placeholder: T("value: 295 or a share 10/21 (required)") }),
                src = field(r, "msrc", "input", { placeholder: T("measurement source (required): logs, a report…") }),
                at = field(r, "mat", "input", { placeholder: T("measurement date (optional) — 2026-11-20") });
                d.append(h("div", { class: "qx" }, v, src), h("div", { class: "qx" }, at, btn(r, "measure", T("Record the measurement"), () => {
                    const val = gNum(v.value);
                    if (!val) { errs.set(r.id, T("measurement: a number N or a share N/M (decimal sign — dot or comma)")); rerender(); return; }
                    if (!need(r, T("measurement — source"), src.value)) return;
                    const x = at.value.trim();
                    if (x && !dateFld(r, T("measurement date"), x)) return;
                    act(r, "measure", { value: val.value, ...(val.total != null ? { total: val.total } : {}), ...(x ? { at: x } : {}), source: src.value.trim() }, "points"); })));
                el.append(d); }
            if (can.amend) { const d = det(r, "amend", T("amend the measure")),
                tt = field(r, "atitle", "input", { placeholder: T("title (optional)") }),
                wy = field(r, "awhy", "input", { placeholder: T("why the goal (optional)") }),
                un = field(r, "aunit", "input", { placeholder: T("unit (optional)") }),
                b = field(r, "abase", "input", { placeholder: T("base: N or N/M (optional)") }),
                tg = field(r, "atarget", "input", { placeholder: T("goal: N or N/M (optional)") }),
                du = field(r, "adue", "input", { placeholder: T("due — 2026-12-01 (optional)") }),
                ev = field(r, "aevery", "input", { placeholder: T("measure every N d (optional)") }),
                rs = field(r, "areason", "input", { placeholder: T("reason for the amend (required)") });
                d.append(h("div", { class: "qx" }, T("title"), tt), h("div", { class: "qx" }, T("why"), wy, T("unit"), un),
                    h("div", { class: "qx" }, T("base"), b, T("goal"), tg), h("div", { class: "qx" }, T("due"), du, T("every"), ev),
                    h("div", { class: "qx" }, T("reason"), rs, btn(r, "amend", T("Amend"), () => {
                        if (!need(r, T("amend — reason"), rs.value)) return;
                        const body = { reason: rs.value.trim() };
                        if (tt.value.trim()) body.title = tt.value.trim();
                        if (wy.value.trim()) body.why = wy.value.trim();
                        if (un.value.trim()) body.unit = un.value.trim();
                        if (b.value.trim()) { const x = gNum(b.value); if (!x) { errs.set(r.id, T("base: a number N or a share N/M")); rerender(); return; } body.base = x.value; if (x.total != null) body.base_total = x.total; }
                        if (tg.value.trim()) { const x = gNum(tg.value); if (!x) { errs.set(r.id, T("goal: a number N or a share N/M")); rerender(); return; } body.target = x.value; if (x.total != null) body.target_total = x.total; }
                        if (du.value.trim()) { const x = du.value.trim(); if (!dateFld(r, T("due"), x)) return; body.due = x; }
                        if (ev.value.trim()) { const x = Number(ev.value.trim());
                            if (!Number.isInteger(x) || x < 1 || x > 366) { errs.set(r.id, T("every: an integer 1…366")); rerender(); return; }
                            body.every = x; }
                        act(r, "amend", body); })));
                el.append(d); }
            // goal states: state transitions — by can (reached — only when the last measurement got
            // to the goal; pause — for a set goal; resume — for a paused goal; reopen — for a reached or cancelled one)
            if (can.reach) { const d = det(r, "reach", T("goal reached")), wy = field(r, "gwhy", "input", { placeholder: T("why we count it reached (optional)") });
                d.append(h("div", { class: "qx" }, T("reason"), wy, btn(r, "reach", T("Mark reached"), () => act(r, "reach", wy.value.trim() ? { why: wy.value.trim() } : {}))));
                el.append(d); }
            if (can.pause) { const d = det(r, T("pause"), "pause"), wy = field(r, "pwhy", "input", { placeholder: T("why pause and when to come back (required)") });
                d.append(h("div", { class: "qx" }, T("reason"), wy, btn(r, "pause", T("Pause"), () => {
                    if (!need(r, T("pause — reason"), wy.value)) return; act(r, "pause", { why: wy.value.trim() }); })));
                el.append(d); }
            if (can.resume) { const d = det(r, T("resume"), "resume"), du = field(r, "sdu", "input", { placeholder: T("new due date — 2026-12-01 (optional)") }), wy = field(r, "swhy", "input", { placeholder: T("why you come back (optional)") });
                d.append(h("div", { class: "qx" }, T("due"), du, T("reason"), wy, btn(r, "resume", T("Back to work"), () => {
                    const x = du.value.trim();
                    if (x && !dateFld(r, T("new due date"), x)) return;
                    act(r, "resume", { ...(x ? { due: x } : {}), ...(wy.value.trim() ? { why: wy.value.trim() } : {}) }); })));
                el.append(d); }
            if (can.cancel) { const d = det(r, "cancel", T("cancel the goal")), wy = field(r, "cwhy", "input", { placeholder: T("why the goal is no longer needed (required)") });
                d.append(h("div", { class: "qx" }, T("reason"), wy, btn(r, "cancel", T("Cancel"), () => {
                    if (!need(r, T("cancel — reason"), wy.value)) return; act(r, "cancel", { why: wy.value.trim() }); })));
                el.append(d); }
            if (can.reopen) { const d = det(r, "reopen", T("return to the goal")), wy = field(r, "owhy", "input", { placeholder: T("why you come back (required)") });
                d.append(h("div", { class: "qx" }, T("reason"), wy, btn(r, "reopen", T("Reopen"), () => {
                    if (!need(r, T("reopen — reason"), wy.value)) return; act(r, "reopen", { why: wy.value.trim() }); })));
                el.append(d); }
            if (can.link) { const d = det(r, "link", T("link a stage")), it = field(r, "litem", "input", { placeholder: T("stage — <plan>/<key> (required)") });
                d.append(h("div", { class: "qx" }, T("stage"), it, btn(r, "link", T("Link the stage"), () => {
                    const x = it.value.trim();
                    if (!x.includes("/")) { errs.set(r.id, T("stage: address «<plan>/<key>»")); rerender(); return; }
                    act(r, "link", { item: x }); })));
                el.append(d);
                const d2 = det(r, "unlink", T("unlink a stage")),
                    it2 = field(r, "uitem", "input", { placeholder: T("stage — <plan>/<key> (required)") }),
                    wy2 = field(r, "uwhy", "input", { placeholder: T("why you unlink it (optional)") });
                d2.append(h("div", { class: "qx" }, T("stage"), it2, T("why"), wy2, btn(r, "unlink", T("Unlink the stage"), () => {
                    const x = it2.value.trim();
                    if (!x.includes("/")) { errs.set(r.id, T("stage: address «<plan>/<key>»")); rerender(); return; }
                    act(r, "unlink", { item: x, ...(wy2.value.trim() ? { why: wy2.value.trim() } : {}) }); })));
                el.append(d2); }
        }
        if (errs.has(r.id)) el.append(h("div", { class: "err", role: "alert" }, errs.get(r.id)));
        return el;
    };
    const mine = rows.filter((r) => gTabOf(r) === tab);
    box.append(...mine.map(card));
    const GEMPTY = { set: T("no set goals"), paused: T("no paused goals"), reached: T("no reached goals"), cancelled: T("no cancelled goals") };
    if (!mine.length) box.append(h("div", { class: "sub" }, GEMPTY[tab] ?? T("no goals")));
    work.append(box);
    mount(container, root, state);
    // navigation by a link to a goal (#g-<n>): scroll to it after the first render
    if (!state.gScrolled && typeof location !== "undefined" && location.hash.startsWith("#g-")) { state.gScrolled = true; let id = location.hash.slice(1); try { id = decodeURIComponent(id); } catch {} document.getElementById(id)?.scrollIntoView(); }
}

// "Task report": the plans of an area (or all) over a period at a snapshot — summary, attention and the table; read-only.
// The address is the state (?from=&to=&area=): a preset link or the form's "Show" navigates there (a history entry, Back returns).
const TR_IND = { red: "🔴", yellow: "🟡", green: "🟢", grey: "⚪" };
const trDate = (d, year) => (!d ? "—" : (+d.slice(0, 4) === +year ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`));
const trFull = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
let TR_STATE = null, TR_HOOKED = false;
export function renderTaskReport(container, view, state = {}) {
    const { root, work } = page(view, state);
    const year = (view.asOf ?? view.today).slice(0, 4);
    // Back from a report (bfcache): the form follows the address again, not what was typed before leaving
    TR_STATE = state;
    if (!TR_HOOKED && typeof addEventListener === "function") {
        TR_HOOKED = true;
        addEventListener("pageshow", (ev) => { if (ev.persisted && TR_STATE && TR_STATE.trShow) TR_STATE.trShow(); });
    }
    state.trShow = () => { state.trForm = { from: view.from, to: view.to, area: view.area ?? "" }; renderTaskReport(container, view, state); };
    const f = (state.trForm ??= { from: view.from, to: view.to, area: view.area ?? "" });
    const hrefOf = (o) => {
        const q = new URLSearchParams();
        if (o.from && o.to) { q.set("from", o.from); q.set("to", o.to); }
        if (o.area) q.set("area", o.area);
        const qs = q.toString();
        return `${B(view)}/task-report${qs ? `?${qs}` : ""}`;
    };
    const addD = (s, n) => new Date(+new Date(`${s}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    const dow = (new Date(`${view.today}T00:00:00Z`).getUTCDay() + 6) % 7;
    const weekFrom = addD(view.today, -dow), weekTo = addD(weekFrom, 6);
    const monFrom = `${view.today.slice(0, 8)}01`;
    const monTo = new Date(Date.UTC(+view.today.slice(0, 4), +view.today.slice(5, 7), 0)).toISOString().slice(0, 10);
    const periodTxt = view.from.slice(0, 4) === view.to.slice(0, 4) ? `${view.from.slice(8, 10)}.${view.from.slice(5, 7)}–${trFull(view.to)}` : `${trFull(view.from)}–${trFull(view.to)}`;
    work.append(h("div", { class: "top" }, h("h1", {}, T("Task report")),
        h("span", { class: "m" }, `${view.area ?? T("all areas")}${T(" · period ")}${periodTxt}${T(" · snapshot as of ")}${view.asOf === view.today ? T("today") : trFull(view.asOf)}`)));
    const preset = (label, from, to) => h("a", { href: hrefOf({ from, to, area: f.area }), class: `chip flt${view.from === from && view.to === to ? " sel" : ""}`, style: "text-decoration:none" }, label);
    const areaOpts = view.areas ?? [];
    const form = h("form", { class: "ctl", onsubmit: (ev) => { ev.preventDefault(); location.assign(hrefOf(f)); } },
        preset(T("This week"), weekFrom, weekTo), preset(T("This month"), monFrom, monTo),
        h("label", {}, T("From"), h("input", { type: "date", value: f.from ?? "", "data-f": "from", oninput: (ev) => { f.from = ev.target.value; } })),
        h("label", {}, T("To"), h("input", { type: "date", value: f.to ?? "", "data-f": "to", oninput: (ev) => { f.to = ev.target.value; } })),
        h("label", {}, T("Area"), h("select", { "data-f": "area", onchange: (ev) => { f.area = ev.target.value; } },
            h("option", { value: "", selected: f.area === "" ? "" : null }, T("all areas")),
            ...areaOpts.map((a) => h("option", { value: a, selected: a === f.area ? "" : null }, a)),
            ...(f.area && !areaOpts.includes(f.area) ? [h("option", { value: f.area, selected: "" }, f.area)] : []))),
        h("button", { type: "submit", class: "chip flt", "data-f": "show" }, T("Show")));
    work.append(form);
    const s = view.summary ?? { total: 0, red: 0, yellow: 0, green: 0, grey: 0, attention: [], nearest: [] };
    work.append(h("div", { class: "trsum" }, TASK_SUMMARY(s)));
    const reasonTxt = (x) => (x.code === "late" ? `${T("late by ")}${x.lag}${T(" d")}`
        : x.code === "forecast-lag" ? `${T("forecast +")}${x.lag}${T(" d")}` : T("blocker"));
    const att = (s.attention ?? []).map((a) => `${a.title} (${a.plan}) — ${a.reasons.map(reasonTxt).join(", ")}`);
    const near = s.nearest ?? [];
    if (!att.length && !near.length) work.append(h("div", { class: "trsum" }, T("No risks")));
    else {
        const parts = [];
        if (att.length) parts.push(`${T("Attention: ")}${att.join("; ")}`);
        if (near.length) parts.push(`${T("nearest deadlines (≤ 7 working days): ")}${near.map((n) => `${n.title} (${n.plan}) — ${trDate(n.planDate, year)} (${n.days}${T(" working days")})`).join("; ")}`);
        work.append(h("div", { class: "trsum attn" }, parts.join("; ")));
    }
    const readyTxt = (r) => {
        const stage = `${r.percent} % (${r.done}/${r.total}${T(" stages)")}`;
        const dur = r.byDur ? `${r.byDur.percent} % (${r.byDur.done}/${r.byDur.total}${T(" d.)")}${r.byDur.missing ? ` ${T("(unestimated: ")}${r.byDur.missing})` : ""}` : T("no effort data");
        return `${stage} · ${dur}`;
    };
    const stageTxt = (r) => (r.empty ? T("no stages") : `${r.stages.done}${T(" done · ")}${r.stages.active}${T(" in progress · ")}${r.stages.waiting}${T(" waiting")}`);
    const dynTxt = (d) => {
        if (!d.changed) return T("no changes");
        const parts = [];
        if (d.readyChanged) { let x = `${d.wasPercent} % → ${d.nowPercent} %`; if (d.wasDurPercent !== d.nowDurPercent) x += ` (${T("by days ")}${d.wasDurPercent ?? "—"} % → ${d.nowDurPercent ?? "—"} %)`; parts.push(x); }
        if (d.closedKeys.length) parts.push(TASK_CLOSED(d.closedKeys));
        if (d.droppedKeys.length) parts.push(`${T("dropped: ")}${d.droppedKeys.join(", ")}`);
        if (d.forecastChanged) parts.push(`${T("forecast: ")}${d.forecastWas ? trDate(d.forecastWas, year) : T("no data")} → ${d.forecastNow ? trDate(d.forecastNow, year) : T("no data")}`);
        if (d.blockers.arose.length || d.blockers.lifted.length) parts.push(`${T("blockers: arose ")}${d.blockers.arose.join(", ") || "—"}${T("; lifted ")}${d.blockers.lifted.join(", ") || "—"}`);
        else parts.push(T("no blockers"));
        return parts.join("; ");
    };
    const rows = view.rows ?? [];
    const box = h("div", { class: "trep", "data-keep": "list" });
    if (!rows.length) box.append(h("div", { class: "sub" }, T("No tasks for this period")));
    else {
        const tb = h("table", {}, h("thead", {}, h("tr", {}, ...["Status", "Forecast", "Task", "Readiness", "Plan", "Forecast date", "Assignee", "Stages", "Dynamics for the period"].map((c) => h("th", {}, T(c))))));
        const body = h("tbody");
        for (const r of rows) {
            const fc = r.forecastKind === "none" ? T("Not enough data to forecast") : trDate(r.forecast, year);
            const stages = r.blocker ? `⛔ ${stageTxt(r)}` : stageTxt(r);
            const who = (r.assigneeNames ?? r.assignees).join(", ") || "—";
            body.append(h("tr", { "data-plan": r.plan, "data-ind": r.indicator, "data-st": r.status ?? "", "data-fc": r.forecastIndicator ?? "" },
                h("td", { class: "ind", title: r.reasons.filter((x) => x.code === "late").map(reasonTxt).join(", ") }, r.status ? TR_IND[r.status] : ""),
                h("td", { class: "ind", title: r.reasons.filter((x) => x.code !== "late").map(reasonTxt).join(", ") }, r.forecastIndicator ? TR_IND[r.forecastIndicator] : ""),
                h("td", {}, h("a", { href: `${B(view)}/p/${encodeURIComponent(r.plan)}` }, `${r.title} (${r.plan})`)),
                h("td", {}, readyTxt(r.readiness)),
                h("td", { class: "nw" }, trDate(r.planDate, year)),
                h("td", { class: "nw" }, fc),
                h("td", {}, who),
                h("td", { class: "nw" }, stages),
                h("td", {}, dynTxt(r.dynamics))));
        }
        tb.append(body); box.append(tb);
    }
    work.append(box);
    mount(container, root, state);
}
