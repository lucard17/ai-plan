// ui/me.js — "For me", the first page (/ui/ of the shared service, / of local serve): what waits for MY decision, my stages, my questions
// without an answer; the link "Hanging for everyone" leads to the full Hanging page (/hanging). The view is core meView (/api/for-me; /api/me is the account identity).
// Answers go through the question card of the "Questions" window (qCards, ui/lists.js): the same forms and the same write path (PLAN_WRITE
// to the question's REST route, the server decides rights) — this screen has no write path of its own. Data goes into the DOM only through h().
// Without an account (local serve without PLAN_ACTOR) nothing is "mine": a short note and the link to Hanging.
const ME_GROUPS = [
    ["progress", T("In progress"), ["progress", "external", "owner"]],
    ["stale", T("Stale"), ["stale"]],
    ["observe", T("Deployed, not closed"), ["observe"]],
    ["late", T("Late"), ["late"]],
    ["check", T("Waits for my check"), ["check"]],
];
const meQHref = (view, id) => `${B(view)}/questions?state=open#${encodeURIComponent(`q-${String(id).replace("/Q-", "-")}`)}`;
export function renderMe(container, view, state = {}) {
    const { root, work, stage: pane } = page(view, state);
    const rerender = () => renderMe(container, view, state);
    const panel = stagePanel(view, state, root, pane); // a stage link opens the stage panel right here, as in "Questions"
    state.panelRerender = panel ? rerender : null;
    const qs = view.questions ?? [], asked = view.asked ?? [], stages = view.stages ?? [];
    const { card, age } = qCards(view, state, rerender, panel, "open");
    const hangLink = () => h("a", { class: "tb", href: `${B(view)}/hanging`, "data-act": "hanging", style: "text-decoration:none", title: T("everything hanging across all plans") }, T("Hanging for everyone"));
    work.append(h("div", { class: "top" }, h("h1", {}, T("For me")),
        h("span", { class: "m" }, view.me ? `${T("as of ")}${fmtS(view.today)}${T(" · waits for my decision ")}${qs.length}${T(" · my stages ")}${stages.length}${T(" · my questions ")}${asked.length}` : `${T("as of ")}${fmtS(view.today)}`),
        h("span", { class: "fill" }), hangLink()));
    const box = h("div", { class: "qs hang me", "data-keep": "list" });
    if (!view.me) box.append(h("div", { class: "sub", "data-me": "anon" }, T("This page has no account, so nothing here is \"mine\". Everything that hangs across the plans is on the Hanging page."), " ", hangLink()));
    else if (!qs.length && !stages.length && !asked.length) box.append(h("div", { class: "sub", "data-me": "empty" }, T("Nothing waits for you: no questions to answer, no stages of yours in progress, no questions of yours without an answer."), " ", hangLink()));
    else {
        // 1. waits for my decision: the full question card with the answer buttons (the same as in "Questions")
        box.append(h("h3", { id: "me-decide" }, T("Waits for my decision"), h("small", {}, qs.length ? `${qs.length}${T(" · waiting longest — ")}${age(qs[0].at)}${T(" d")}` : "0")));
        if (qs.length) box.append(h("div", { "data-sec": "decide" }, ...qs.map(card)));
        else box.append(h("div", { class: "sub" }, T("no questions wait for your answer")));
        // 2. my stages by group; a stage link opens the panel (a plain click), href — the stage on the Gantt
        box.append(h("h3", { id: "me-stages" }, T("My stages"), h("small", {}, String(stages.length))));
        const sec = h("div", { "data-sec": "stages" });
        for (const [k, title, kinds] of ME_GROUPS) {
            const rows = stages.filter((r) => kinds.includes(r.kind));
            if (!rows.length) continue;
            sec.append(h("h4", { "data-g": k }, title, h("small", {}, ` ${rows.length}`)));
            const tb = h("table");
            for (const r of rows) {
                const id = `${r.plan}/${r.key}`;
                tb.append(h("tr", { "data-k": r.kind, "data-id": id },
                    h("td", {}, h("b", {}, r.title), h("small", { class: "note" }, ` · ${r.planTitle}`),
                        // the stage id on its own line under the title (title first, id second), the link as before
                        h("div", { class: "kid" }, h("a", { href: `${B(view)}/p/${encodeURIComponent(r.plan)}#${encodeURIComponent(r.key)}`, title: r.planTitle, onclick: panel ? panelClick(panel, r.plan, r.key) : null }, id)),
                        r.kind === "external" ? h("div", { class: "note" }, T("waits for something external")) : null,
                        r.why ? h("div", { class: "why" }, mdInline(r.why, view)) : null,
                        r.to?.length ? h("div", { class: "note" }, `${T("waits for: ")}${r.to.map(toLabel).join(", ")}`, ...(r.questions ?? []).flatMap((q) => [" · ", h("a", { href: meQHref(view, q) }, q)])) : null,
                        r.now ? h("div", { class: "nw" }, T("remaining: "), ...nowNodes(view, r.now, null, 220)) : null),
                    h("td", { class: "d" }, r.since ? `${T("since ")}${fmtS(r.since)}` : "", h("br"), r.parked ? T("parked") : `${T("forecast ")}${fmtS(r.end)}`)));
            }
            sec.append(tb);
        }
        if (!stages.length) sec.append(h("div", { class: "sub" }, T("no stages of yours in progress")));
        box.append(sec);
        // 3. my questions without an answer: what I asked of others, oldest on top; the answer comes in "Questions"
        box.append(h("h3", { id: "me-asked" }, T("My questions without an answer"), h("small", {}, String(asked.length))));
        if (asked.length) {
            const tb = h("table", { "data-sec": "asked" });
            for (const r of asked) tb.append(h("tr", { "data-id": r.id },
                h("td", {}, h("b", {}, String(r.text ?? "").split("\n")[0].slice(0, 200)),
                    // the question id on its own line under the title (title first, id second), the link as before
                    h("div", { class: "kid" }, h("a", { href: meQHref(view, r.id), title: r.planTitle }, r.id)),
                    h("div", { class: "note" }, `→ ${toLabel(r.to)} · ${r.planTitle}`)),
                h("td", { class: "d" }, `${T("hanging ")}${age(r.at)}${T(" d · since ")}${fmtS(r.at)}`)));
            box.append(tb);
        } else box.append(h("div", { class: "sub" }, T("all your questions are answered")));
    }
    work.append(box);
    mount(container, root, state);
}
