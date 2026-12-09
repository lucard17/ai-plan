// ui/boards.js — "Boards" (plan-kanban): the list of boards (renderBoards) and one board (renderBoard): columns with their count and WIP,
// K-<n> cards (assignee, due date and overdue, labels, comment count), a filter bar and a side panel of a card; frame — ui/frame.js.
// The views are the REST answers as they are: /api/boards (an array) and /api/boards/view (an object without kind); boardsTag gives them
// a kind for drawView. Every text from data goes into the DOM as a text node or an attribute value of h(): no markup from data, no data in style.
// Writes — PLAN_WRITE (POST JSON; the build file has none, so no write controls either): a card at the foot of a column (/api/kcards), a move by
// the mouse or by Alt+arrows on a focused card (/api/kcards/K-n/move with { col, after|before }: the rank is the server's; the same place writes
// nothing), fields and a comment in the panel (/set, /comment). After a write the view is reread (state.refresh); a refusal is the server's text
// in an alert line, the page goes on. The panel reads the card with PLAN_GET (/api/kcards/K-n); Esc or ✕ closes it, the focus goes back to the card.
// Columns (view.can.board — the space role "board"; the page does not decide rights, the server does): "⋯" in a column header opens its tools —
// rename and WIP (an inline field: Enter saves, Esc cancels), move left/right, remove (the server refuses a column with cards) — and "+ column"
// after the last column adds one; all of them are POST /api/boards/col { op: add | rename | move | wip | rm }.

const BOARDS_CSS = `
.pg .kbl{overflow:auto;flex:1 1 auto !important;display:flex;flex-direction:column;gap:6px}
.pg .kbr{display:flex;align-items:baseline;gap:10px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);text-decoration:none}
.pg .kbr:hover{border-color:var(--faint)} .pg .kbr b{font-weight:600} .pg .kbr .m{color:var(--muted);font-size:12.5px}
.pg .kfl{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin-bottom:10px;font-size:12.5px;color:var(--muted)}
.pg .kfl .ksr{display:flex;gap:6px} .pg .kfl label{display:flex;align-items:center;gap:5px}
.pg .kfl input[type=search],.pg .kfl select{background:var(--sel);color:var(--text);border:1px solid var(--line2);border-radius:6px;padding:3px 7px;font:inherit;font-size:12.5px;max-width:200px}
.pg .kerr{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-size:12.5px;margin:0 0 8px}
.pg .kb{flex:1 1 auto !important;min-height:0;display:flex;gap:12px;overflow:auto;align-items:flex-start;padding-bottom:8px}
.pg .kcol{flex:0 0 272px;box-sizing:border-box;max-height:100%;display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line);border-radius:8px}
.pg .kcol.over{border-color:#f8717199}
.pg .kch{display:flex;align-items:center;gap:8px;margin:0;padding:8px 10px;font-size:13.5px;font-weight:600;color:var(--hi)}
.pg .kch .kn{margin-left:auto;font-size:11.5px;border-radius:999px;padding:0 7px;line-height:17px;background:var(--line2);color:var(--text)}
.pg .kch .kn.over{background:#7f1d1d;color:#fee2e2}
.pg .kl{flex:1 1 auto;min-height:36px;overflow:hidden auto;display:flex;flex-direction:column;gap:6px;padding:2px 8px 6px}
.pg .kc{background:var(--bg);border:1px solid var(--line2);border-radius:6px;padding:7px 9px;cursor:pointer}
.pg .kc:hover{border-color:var(--faint)} .pg .kc:focus-visible{outline:2px solid #60a5fa;outline-offset:1px} .pg .kc.on{border-color:#60a5fa}
.pg .kc.late{border-left:3px solid #f87171} .pg .kc.drag{opacity:.45}
.pg .kc.dropb{box-shadow:0 -3px 0 #60a5fa} .pg .kl.dropz{box-shadow:inset 0 -3px 0 #60a5fa}
.pg .kc .kt{overflow-wrap:anywhere}
.pg .kc .kid{margin-top:3px} .pg .kc .kid code{font-size:11px;padding:0 4px;color:var(--muted)}
.pg .kc .km{display:flex;flex-wrap:wrap;align-items:center;gap:3px 8px;margin-top:5px;color:var(--muted);font-size:12px} .pg .kc .km code{font-size:11px;padding:0 4px}
.pg .kc .late,.pg .side .kp .late{color:color-mix(in oklab, #f87171 70%, var(--text));font-weight:600}
.pg .kls{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px} .pg .klb{font-size:11px;border-radius:4px;padding:0 6px;background:var(--sel3);color:var(--soft);overflow-wrap:anywhere}
.pg .kfoot{padding:2px 8px 8px}
.pg .kadd{width:100%;background:none;border:1px dashed var(--line2);color:var(--muted);border-radius:6px;padding:3px;cursor:pointer;font:inherit}
.pg .kadd:hover{color:var(--hi);border-color:var(--faint)}
.pg .kaddf{display:flex;flex-wrap:wrap;gap:6px} .pg .kaddf input{flex:1 1 100%;box-sizing:border-box;background:var(--bg);color:var(--text);border:1px solid var(--line2);border-radius:6px;padding:4px 7px;font:inherit;font-size:13px}
.pg .knote{color:var(--muted);font-size:12.5px;margin:0 0 8px}
.pg .side .kp label{display:block;color:var(--muted);font-size:12px;margin:8px 0 2px}
.pg .side .kp input,.pg .side .kp textarea{width:100%;box-sizing:border-box;background:var(--bg);color:var(--text);border:1px solid var(--line2);border-radius:6px;font:inherit;font-size:13px;padding:4px 8px}
.pg .side .kp textarea{min-height:60px;resize:vertical} .pg .side .kp .kx{display:flex;gap:8px;margin-top:8px}
.pg .side .kp .kct{white-space:pre-wrap;overflow-wrap:anywhere} .pg .side .kp h3{font-size:13px;color:var(--muted);margin:16px 0 6px}
.pg .side .kp button[disabled]{opacity:.5;cursor:default}
.pg .kch .kcb{background:none;border:1px solid transparent;border-radius:5px;color:var(--muted);cursor:pointer;font:inherit;padding:0 5px;line-height:17px}
.pg .kch .kcb:hover,.pg .kch .kcb[aria-expanded=true]{color:var(--hi);border-color:var(--line2)}
.pg .kct2{display:flex;flex-wrap:wrap;gap:5px;padding:0 10px 8px;font-size:12.5px}
.pg .kct2 button[disabled]{opacity:.5;cursor:default}
.pg .kct2 input,.pg .kcnew input{flex:1 1 100%;box-sizing:border-box;background:var(--bg);color:var(--text);border:1px solid var(--line2);border-radius:6px;padding:4px 7px;font:inherit;font-size:13px}
.pg .kcol.kcnew{background:none;border-style:dashed} .pg .kcnew .kcnf{display:flex;flex-wrap:wrap;gap:6px;padding:8px}
`;

// the view of a board page: an array — the list of boards, an object with board and columns — one board; anything else as it came
const boardsTag = (v) => (Array.isArray(v) ? { kind: "boards", rows: v, base: v.base }
    : v && typeof v === "object" && !v.kind && typeof v.board === "string" && Array.isArray(v.columns) ? { ...v, kind: "board" } : v);
const KREF_RE = /^K-\d{1,9}$/i;
// a board page address: every segment of the board address encoded on its own (the address has slashes)
const boardHref = (view, addr) => `${B(view)}/b/${String(addr).split("/").map(encodeURIComponent).join("/")}`;
// a card's stage (stage_ref "<plan>/<key>" — the server gives it only when the reader sees the plan): a link to the stage on its plan page
const stageRefLink = (view, d) => { const at = d.stage_ref.indexOf("/"), plan = d.stage_ref.slice(0, at), key = d.stage_ref.slice(at + 1);
    return h("a", { href: stageHref(view, plan, encodeURIComponent(key)), title: d.stage_title ?? d.stage_ref, "data-stage": d.stage_ref }, d.stage_ref); };

function renderBoards(container, view, state = {}) {
    const { root, work } = page(view, state);
    const rows = view.rows ?? [];
    work.append(h("div", { class: "top" }, h("h1", {}, T("Boards")), h("span", { class: "m" }, `${rows.length}${T(" boards")}`),
        h("span", { class: "fill" }), h("a", { class: "tb", href: `${B(view)}/hanging` }, T("← plans"))));
    const box = h("div", { class: "kbl", "data-keep": "list" });
    if (!rows.length) box.append(h("div", { class: "empty" }, T("no boards yet: aiplan board add <space>/<key> \"<title>\"")));
    for (const b of rows) box.append(h("a", { class: "kbr", href: boardHref(view, b.board), "data-board": b.board },
        h("b", {}, b.title ?? b.board), h("code", {}, b.board), h("span", { class: "m" }, `${b.cards}${T(" cards")} · ${(b.columns ?? []).join(" · ")}`),
        b.archived ? h("span", { class: "closed" }, T("archived")) : null));
    work.append(box);
    mount(container, root, state);
}

function renderBoard(container, view, state = {}) {
    state.kdrag = null; // a drag cannot outlive the page it started on (a redraw drops the dragged card)
    const { root, work, stage: pane } = page(view, state);
    const writer = typeof PLAN_WRITE === "function" ? PLAN_WRITE : null;
    const can = !!writer && !!view.can?.card && !view.archived;
    const canCols = !!writer && !!view.can?.board && !view.archived; // column tools: the server checks the role again
    const cols = view.columns ?? [];
    const drafts = (state.kd ??= new Map());
    const rerender = () => renderBoard(container, view, state);
    state.kre = rerender; // the freshest screen: a write that ends after a live redraw draws on it
    const enc = encodeURIComponent;
    // a write: one at a time; the server's refusal — in the panel (panel) or above the board; done() — before the redraw, on success
    const write = async (path, body, { panel = false, done = null } = {}) => {
        if (state.kbusy) return false;
        state.kbusy = true; state.kerr = null; if (state.kp) state.kp.err = null;
        state.kre();
        let ok = true;
        try { await writer(path, body); done?.(); } catch (e) { ok = false; const m = String(e?.message ?? e); if (panel && state.kp) state.kp.err = m; else state.kerr = m; }
        state.kbusy = false; state.kre(); state.refresh?.();
        return ok;
    };
    const busy = () => (state.kbusy ? "" : null);
    // ── a move: to position i of column col among its cards without the moved one; the same place — nothing written ──
    const moveTo = (key, col, i) => {
        const from = cols.find((c) => c.cards.some((k) => k.card === key)), to = cols.find((c) => c.key === col);
        if (!can || !from || !to) return;
        const was = from.cards.findIndex((k) => k.card === key), rest = to.cards.filter((k) => k.card !== key);
        const at = clamp(i, 0, rest.length);
        if (from === to && at === was) return;
        write(`/api/kcards/${enc(key)}/move`, { col: to.key, ...(at > 0 ? { after: rest[at - 1].card } : rest.length ? { before: rest[0].card } : {}) });
    };
    const focusCard = (key) => { for (const el of container.querySelectorAll(".kc")) if (el.dataset.k === key) { el.focus(); return; } };

    // ── the side panel of a card: the card from PLAN_GET, fields and comments ──
    const ctl = stageCtl(root, pane, state);
    const loadCard = (key) => {
        if (typeof PLAN_GET !== "function") { if (state.kp?.card === key) state.kp.error = T("the card is read only through the server"); state.kre(); return; }
        PLAN_GET(`/api/kcards/${enc(key)}`).then((d) => { if (state.kp?.card === key) { state.kp.data = d; state.kp.error = null; } })
            .catch((e) => { if (state.kp?.card === key) state.kp.error = String(e?.message ?? e); }).finally(() => state.kre?.());
    };
    const openCard = (key) => { if (!KREF_RE.test(key)) return; state.kp = { card: key }; state.kpFocus = true; rerender(); loadCard(key); };
    const close = () => { const key = state.kp?.card; state.kp = null; ctl.hide(); container.querySelector(".kc.on")?.classList.remove("on"); if (key) focusCard(key); };
    state.closeStage = close; // Esc — page() in ui/frame.js
    const field = (key, f, cur, tag, attrs = {}) => {
        const n = h(tag, { ...attrs, id: `kf-${f}`, "data-keep": `kf:${key}:${f}`, disabled: busy() });
        n.value = drafts.get(`${key}\n${f}`) ?? cur;
        n.addEventListener("input", () => drafts.set(`${key}\n${f}`, n.value));
        return n;
    };
    const forget = (key) => { for (const k of [...drafts.keys()]) if (k.startsWith(`${key}\n`)) drafts.delete(k); };
    const fillCard = () => {
        const kp = state.kp, d = kp.data, brief = cols.flatMap((c) => c.cards).find((k) => k.card === kp.card);
        const out = [h("div", { class: "ph" }, h("h2", {}, d?.title ?? brief?.title ?? kp.card), h("div", { class: "ids" }, h("code", {}, kp.card), d ? h("span", { class: "m" }, d.column) : null),
            h("button", { class: "x", type: "button", "data-keep": "kpx", title: T("close (Esc)"), "aria-label": T("close (Esc)"), onclick: close }, "✕"))];
        if (kp.error) out.push(h("div", { class: "kerr", role: "alert" }, kp.error));
        else if (!d) out.push(h("div", { class: "knote" }, T("loading the card…")));
        else {
            const key = d.card, cur = { title: d.title ?? "", body: d.body ?? "", assignee: d.assignee ?? "", due: d.due ?? "", labels: (d.labels ?? []).join(", "), stage: d.stage_ref ?? "" };
            if (can) {
                const val = (f) => drafts.get(`${key}\n${f}`) ?? cur[f];
                const save = () => {
                    const b = {}, labels = val("labels").split(",").map((x) => x.trim()).filter(Boolean);
                    if (val("title").trim() !== cur.title) b.title = val("title").trim();
                    if (val("body") !== cur.body) b.body = val("body") === "" ? null : val("body");
                    if (val("assignee").trim() !== cur.assignee) b.assignee = val("assignee").trim() || null;
                    if (val("due") !== cur.due) b.due = val("due") || null;
                    if (labels.join(", ") !== cur.labels) b.labels = labels;
                    if (val("stage").trim() !== cur.stage) b.stage = val("stage").trim() || null; // empty — unlink; a stage of a hidden plan shows empty, so it is sent only when typed
                    if (!Object.keys(b).length) { kp.err = T("nothing changed"); rerender(); return; }
                    write(`/api/kcards/${enc(key)}/set`, b, { panel: true, done: () => forget(key) }).then((ok) => ok && loadCard(key));
                };
                const lbl = (f, text) => h("label", { for: `kf-${f}` }, text);
                out.push(h("div", { class: "kp" },
                    lbl("title", T("title")), field(key, "title", cur.title, "input", { maxlength: "500" }),
                    lbl("body", T("description")), field(key, "body", cur.body, "textarea"),
                    lbl("assignee", T("assignee (person key)")), field(key, "assignee", cur.assignee, "input"),
                    lbl("due", T("due")), field(key, "due", cur.due, "input", { type: "date" }),
                    lbl("labels", T("labels, comma-separated")), field(key, "labels", cur.labels, "input"),
                    lbl("stage", T("stage (plan/key)")), field(key, "stage", cur.stage, "input", { placeholder: d.stage && !d.stage_ref ? T("linked to a plan stage") : T("plan/key"), maxlength: "300" }),
                    h("div", { class: "kx" }, h("button", { class: "tb", type: "button", "data-act": "save", disabled: busy(), onclick: save }, T("Save")))));
            } else out.push(h("div", { class: "kp" }, h("dl", {},
                h("dt", {}, T("assignee")), h("dd", {}, d.assignee ?? "—"), h("dt", {}, T("due")), h("dd", {}, d.due ?? "—"),
                h("dt", {}, T("labels")), h("dd", {}, d.labels?.length ? d.labels.join(", ") : "—"),
                h("dt", {}, T("stage")), h("dd", {}, d.stage_ref ? stageRefLink(view, d) : d.stage ? T("linked to a plan stage") : "—")), d.body ? h("div", { class: "kct" }, d.body) : null));
            if (can && d.stage_ref) out.push(h("div", { class: "knote" }, T("stage: "), stageRefLink(view, d)));
            else if (can && d.stage) out.push(h("div", { class: "knote" }, T("linked to a plan stage")));
            const cm = h("div", { class: "kp" }, h("h3", {}, `${T("Comments")} (${d.comments?.length ?? 0})`),
                ...(d.comments ?? []).map((c) => h("div", { class: "ev" }, h("div", { class: "kct" }, c.text), h("div", { class: "m" }, `${c.at ?? ""} · ${c.by ?? VIA_LABEL[c.via] ?? c.via ?? ""}`))));
            if (can) {
                const send = () => { const t = String(drafts.get(`${key}\ncomment`) ?? "").trim(); if (!t) { kp.err = T("the comment is empty"); rerender(); return; }
                    write(`/api/kcards/${enc(key)}/comment`, { text: t }, { panel: true, done: () => drafts.delete(`${key}\ncomment`) }).then((ok) => ok && loadCard(key)); };
                cm.append(h("label", { for: "kf-comment" }, T("new comment")), field(key, "comment", "", "textarea"),
                    h("div", { class: "kx" }, h("button", { class: "tb", type: "button", "data-act": "comment", disabled: busy(), onclick: send }, T("Comment"))));
            }
            out.push(cm);
        }
        if (kp.err) out.push(h("div", { class: "kerr", role: "alert" }, kp.err));
        ctl.body.replaceChildren(...out);
        ctl.show();
    };

    // ── header and filters (in the page address: ?q=&assignee=&label=&overdue=1 — the server filters, ui/route.mjs boardQueryOf) ──
    const q = new URLSearchParams(typeof location !== "undefined" ? location.search : "");
    const fq = { q: q.get("q") ?? "", assignee: q.get("assignee") ?? "", label: q.get("label") ?? "", overdue: q.get("overdue") === "1" };
    const go = (patch) => { const f = { ...fq, ...patch }, n = new URLSearchParams();
        for (const k of ["q", "assignee", "label"]) if (f[k]) n.set(k, f[k]);
        if (f.overdue) n.set("overdue", "1");
        location.assign(`${boardHref(view, view.board)}${n.toString() ? `?${n}` : ""}`); }; // built from the board address, not from location.pathname (a path starting with // would leave the site)
    const total = cols.reduce((a, c) => a + c.cards.length, 0);
    work.append(h("div", { class: "top" }, h("h1", {}, view.title ?? view.board), h("code", {}, view.board), view.archived ? h("span", { class: "closed" }, T("archived")) : null,
        h("span", { class: "m" }, `${total}${T(" cards")}`), h("span", { class: "fill" }), h("a", { class: "tb", href: `${B(view)}/boards` }, T("← boards"))));
    const all = cols.flatMap((c) => c.cards);
    const opts = (vals, cur) => [...new Set([...vals, ...(cur ? [cur] : [])])].sort().map((v) => h("option", { value: v, selected: v === cur ? "" : null }, v));
    const find = () => go({ q: search.value.trim() });
    const search = h("input", { type: "search", value: fq.q, "data-keep": "kq", placeholder: T("search: title, text, comments"), "aria-label": T("search the cards"), maxlength: "200",
        onkeydown: (ev) => { if (ev.key === "Enter") { ev.preventDefault(); find(); } } });
    work.append(h("div", { class: "kfl" },
        h("div", { class: "ksr", role: "search" }, search, h("button", { class: "tb", type: "button", onclick: find }, T("Find"))),
        h("label", {}, T("assignee"), h("select", { "data-f": "assignee", onchange: (ev) => go({ assignee: ev.target.value }) },
            h("option", { value: "" }, T("anyone")), h("option", { value: "me", selected: fq.assignee === "me" ? "" : null }, T("me")),
            opts(all.map((k) => k.assignee).filter((a) => a && a !== "me"), fq.assignee === "me" ? "" : fq.assignee))),
        h("label", {}, T("label"), h("select", { "data-f": "label", onchange: (ev) => go({ label: ev.target.value }) },
            h("option", { value: "" }, T("any")), opts(all.flatMap((k) => k.labels ?? []), fq.label))),
        h("label", {}, h("input", { type: "checkbox", "data-f": "overdue", checked: fq.overdue ? "" : null, onchange: (ev) => go({ overdue: ev.target.checked }) }), T("overdue")),
        fq.q || fq.assignee || fq.label || fq.overdue ? h("a", { class: "tb", href: boardHref(view, view.board) }, T("reset")) : null));
    if (writer && !view.can?.card) work.append(h("div", { class: "knote" }, T("read only: your role in the space does not change cards")));
    if (view.unplaced?.length) work.append(h("div", { class: "knote" }, `${T("not placed (their column was removed): ")}${view.unplaced.join(", ")}`));
    if (state.kerr) work.append(h("div", { class: "kerr", role: "alert" }, state.kerr));

    // ── columns: the mouse drags a card (the drop place — by the middles of the cards), Alt+arrows move a focused card ──
    const marks = () => { for (const el of container.querySelectorAll(".dropb, .dropz")) el.classList.remove("dropb", "dropz"); };
    const slotOf = (list, y) => { const ks = [...list.querySelectorAll(".kc")].filter((el) => el.dataset.k !== state.kdrag);
        let i = 0; for (const el of ks) { const r = el.getBoundingClientRect(); if (y > r.top + r.height / 2) i++; } return { i, ks }; };
    // ── column tools: one open at a time (state.kcol = { col, edit: null | "rename" | "wip" }); "+ column" — state.kcnew ──
    const colPost = (body, done) => write("/api/boards/col", { board: view.board, ...body }, { done });
    const wipOf = (v) => { const t = String(v ?? "").trim(); if (!t) return { wip: null }; const n = Number(t); return Number.isInteger(n) && n >= 1 && n <= 999 ? { wip: n } : null; };
    const wipBad = () => { state.kerr = T("WIP limit: an integer 1…999, empty — no limit"); rerender(); };
    const colShut = (key) => { state.kcol = null; for (const k of [...drafts.keys()]) if (k.startsWith("col\n")) drafts.delete(k); state.kcolFocus = key ? `kcm:${key}` : null; };
    const colTools = (c, ci) => {
        if (state.kcol?.col !== c.key) return null;
        const ed = state.kcol.edit, b = (act, label, aria, onclick, off = false) => h("button", { class: "tb", type: "button", "data-act": act, "aria-label": aria, title: aria, disabled: off || state.kbusy ? "" : null, onclick }, label);
        if (ed) {
            const inp = field("col", `${ed}:${c.key}`, ed === "rename" ? c.title : c.wip ? String(c.wip) : "", "input",
                ed === "rename" ? { maxlength: "200", "aria-label": `${T("new title of the column ")}${c.title}` }
                    : { type: "number", min: "1", max: "999", step: "1", placeholder: T("no limit"), "aria-label": `${T("WIP limit of the column ")}${c.title}` });
            inp.removeAttribute("id");
            const save = () => {
                if (ed === "rename") { const t = inp.value.trim(); if (!t) return; if (t === c.title) { colShut(c.key); rerender(); return; } colPost({ op: "rename", col: c.key, title: t }, () => colShut(c.key)); return; }
                const w = inp.validity?.badInput ? null : wipOf(inp.value); if (!w) { wipBad(); return; } if (w.wip === (c.wip ?? null)) { colShut(c.key); rerender(); return; } colPost({ op: "wip", col: c.key, ...w }, () => colShut(c.key));
            };
            const cancel = () => { colShut(c.key); rerender(); };
            inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); save(); } else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); cancel(); } });
            return h("div", { class: "kct2", "data-col-tools": c.key }, inp, b("col-save", T("Save"), T("Save"), save), b("col-cancel", T("Cancel"), T("Cancel"), cancel));
        }
        const edit = (kind) => () => { state.kcol = { col: c.key, edit: kind }; state.kcolFocus = "edit"; rerender(); };
        const move = (after) => colPost({ op: "move", col: c.key, after }, () => { state.kcolFocus = `kcm:${c.key}`; });
        return h("div", { class: "kct2", "data-col-tools": c.key },
            b("col-rename", T("Rename"), `${T("rename the column ")}${c.title}`, edit("rename")),
            b("col-wip", T("WIP limit"), `${T("set the WIP limit of the column ")}${c.title}`, edit("wip")),
            b("col-left", "←", `${T("move the column left: ")}${c.title}`, () => move(ci >= 2 ? cols[ci - 2].key : null), ci === 0),
            b("col-right", "→", `${T("move the column right: ")}${c.title}`, () => move(cols[ci + 1]?.key), ci === cols.length - 1),
            b("col-rm", T("Remove"), `${T("remove the column (only an empty one): ")}${c.title}`, () => colPost({ op: "rm", col: c.key }, () => colShut(null))));
    };
    const board = h("div", { class: "kb", "data-keep": "board" });
    cols.forEach((c, ci) => {
        const n = c.cards.length;
        const list = h("div", { class: "kl", role: "list", "aria-label": c.title, "data-col": c.key });
        if (can) {
            list.ondragover = (ev) => { if (!state.kdrag) return; ev.preventDefault(); ev.dataTransfer.dropEffect = "move";
                const { i, ks } = slotOf(list, ev.clientY); marks(); if (i < ks.length) ks[i].classList.add("dropb"); else list.classList.add("dropz"); };
            list.ondragleave = (ev) => { if (!list.contains(ev.relatedTarget)) marks(); };
            list.ondrop = (ev) => { if (!state.kdrag) return; if (ev.dataTransfer?.getData("text/plain") !== state.kdrag) { state.kdrag = null; marks(); return; } ev.preventDefault(); const key = state.kdrag, { i } = slotOf(list, ev.clientY); state.kdrag = null; marks(); moveTo(key, c.key, i); };
        }
        c.cards.forEach((k, i) => {
            const el = h("div", { class: `kc${k.overdue ? " late" : ""}${state.kp?.card === k.card ? " on" : ""}`, role: "listitem", tabindex: "0", "data-k": k.card, "data-keep": `kc:${k.card}`,
                "aria-label": `${k.card} ${k.title ?? ""}`, title: can ? T("Enter — open; Alt+arrows — move") : T("Enter — open"),
                "aria-keyshortcuts": can ? "Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown" : null, draggable: can ? "true" : null,
                onclick: () => openCard(k.card),
                onkeydown: (ev) => {
                    if (ev.target !== el) return;
                    if ((ev.key === "Enter" || ev.key === " ") && !ev.altKey) { ev.preventDefault(); openCard(k.card); return; }
                    if (!can || !ev.altKey || !/^Arrow(Left|Right|Up|Down)$/.test(ev.key)) return;
                    ev.preventDefault();
                    if (ev.key === "ArrowUp" || ev.key === "ArrowDown") moveTo(k.card, c.key, i + (ev.key === "ArrowUp" ? -1 : 1));
                    else { const nc = cols[ci + (ev.key === "ArrowLeft" ? -1 : 1)]; if (nc) moveTo(k.card, nc.key, Math.min(i, nc.cards.length)); }
                } },
                h("div", { class: "kt" }, k.title),
                // the card id on its own line under the title (title first, id second), the meta — under it
                h("div", { class: "kid" }, h("code", {}, k.card)),
                // the meta line only when there is something on it: a card without an assignee, due, comments and stage has no empty .km
                k.assignee || k.due || k.comments || k.stage ? h("div", { class: "km" }, k.assignee ? h("span", { title: T("assignee") }, `@${k.assignee}`) : null,
                    k.due ? h("span", { class: k.overdue ? "late" : null, title: `${k.overdue ? T("overdue: due ") : T("due ")}${k.due}` }, `${k.overdue ? "⏰ " : ""}${fmtS(k.due)}`) : null,
                    k.comments ? h("span", { title: T("comments") }, `💬 ${k.comments}`) : null, k.stage ? h("span", { title: T("linked to a plan stage") }, "⛓") : null) : null,
                k.labels?.length ? h("div", { class: "kls" }, k.labels.map((l) => h("span", { class: "klb" }, l))) : null);
            if (can) {
                el.ondragstart = (ev) => { state.kdrag = k.card; ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", k.card); el.classList.add("drag"); };
                el.ondragend = () => { state.kdrag = null; el.classList.remove("drag"); marks(); };
            }
            list.append(el);
        });
        // the foot: "+" opens a title field; Enter adds the card to this column, Esc closes the field
        let foot = null;
        if (can && state.kadd === c.key) {
            const inp = field("add", c.key, "", "input", { placeholder: T("card title"), "aria-label": `${T("new card in ")}${c.title}`, maxlength: "500" });
            inp.removeAttribute("id");
            const cancel = () => { state.kadd = null; drafts.delete(`add\n${c.key}`); rerender(); };
            const add = () => { const t = inp.value.trim(); if (!t) return;
                state.kaddFocus = true; write("/api/kcards", { board: view.board, title: t, col: c.key }, { done: () => drafts.delete(`add\n${c.key}`) }); };
            inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); add(); } else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); cancel(); } });
            foot = h("div", { class: "kfoot kaddf" }, inp, h("button", { class: "tb", type: "button", "data-act": "add", disabled: busy(), onclick: add }, T("Add")),
                h("button", { class: "tb", type: "button", onclick: cancel }, T("Cancel")));
        } else if (can) foot = h("div", { class: "kfoot" }, h("button", { class: "kadd", type: "button", "data-act": "add-open", title: `${T("add a card to ")}${c.title}`, "aria-label": `${T("add a card to ")}${c.title}`,
            onclick: () => { state.kadd = c.key; state.kaddFocus = true; rerender(); } }, "+"));
        const menuOpen = state.kcol?.col === c.key;
        board.append(h("section", { class: `kcol${c.over ? " over" : ""}`, "data-col": c.key, "aria-label": c.title },
            h("h2", { class: "kch" }, h("span", {}, c.title),
                h("span", { class: `kn${c.over ? " over" : ""}`, title: c.wip ? (c.over ? T("over the WIP limit") : T("cards / WIP limit")) : T("cards") }, c.wip ? `${n}/${c.wip}` : String(n)),
                canCols ? h("button", { class: "kcb", type: "button", "data-act": "col-menu", "data-keep": `kcm:${c.key}`, "aria-expanded": menuOpen ? "true" : "false",
                    "aria-label": `${T("column tools: ")}${c.title}`, title: T("column tools"), onclick: () => { if (menuOpen) colShut(c.key); else state.kcol = { col: c.key, edit: null }; rerender(); } }, "⋯") : null),
            canCols ? colTools(c, ci) : null, list, foot));
    });
    if (!cols.length) board.append(h("div", { class: "empty" }, T("the board has no columns")));
    // "+ column" after the last column: a title and an optional WIP limit; Enter adds, Esc closes
    if (canCols) {
        let body;
        if (state.kcnew) {
            const ti = field("col", "new-title", "", "input", { placeholder: T("column title"), "aria-label": T("title of the new column"), maxlength: "200" });
            const wi = field("col", "new-wip", "", "input", { type: "number", min: "1", max: "999", step: "1", placeholder: T("WIP limit (optional)"), "aria-label": T("WIP limit of the new column (optional)") });
            ti.removeAttribute("id"); wi.removeAttribute("id");
            const cancel = () => { state.kcnew = false; drafts.delete("col\nnew-title"); drafts.delete("col\nnew-wip"); state.kcolFocus = "kcnew"; rerender(); };
            const add = () => { const t = ti.value.trim(); if (!t) return; const w = wipOf(wi.value); if (!w) { wipBad(); return; }
                colPost({ op: "add", title: t, ...(w.wip ? { wip: w.wip } : {}) }, () => { state.kcnew = false; drafts.delete("col\nnew-title"); drafts.delete("col\nnew-wip"); state.kcolFocus = "kcnew"; }); };
            for (const x of [ti, wi]) x.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); add(); } else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); cancel(); } });
            body = h("div", { class: "kcnf" }, ti, wi, h("button", { class: "tb", type: "button", "data-act": "col-add", disabled: busy(), onclick: add }, T("Add")),
                h("button", { class: "tb", type: "button", onclick: cancel }, T("Cancel")));
        } else body = h("div", { class: "kfoot" }, h("button", { class: "kadd", type: "button", "data-act": "col-add-open", "data-keep": "kcnew", "aria-label": T("add a column"), title: T("add a column"),
            onclick: () => { state.kcnew = true; state.kcolFocus = "new"; rerender(); } }, T("+ column")));
        board.append(h("section", { class: "kcol kcnew", "aria-label": T("new column") }, body));
    }
    work.append(board);
    if (state.kp) fillCard();
    mount(container, root, state);
    if (state.kaddFocus) { state.kaddFocus = false; root.querySelector(".kaddf input")?.focus(); }
    // column tools: the focus goes to the field that just opened, or back to the button that opened the tools
    if (state.kcolFocus) { const f = state.kcolFocus; state.kcolFocus = null;
        (f === "edit" ? root.querySelector(".kct2 input") : f === "new" ? root.querySelector(".kcnew input") : [...root.querySelectorAll("[data-keep]")].find((el) => el.dataset.keep === f))?.focus(); }
    if (state.kpFocus && state.kp) { state.kpFocus = false; pane.querySelector(".ph .x")?.focus(); }
}
