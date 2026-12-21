// ui/panel.js — the stage panel on the right: docked (shrinks the work area), width dragged by a handle on its left edge from 320 px to 70 %
// of the window and remembered (plan.panelWidth; double click — the default 340 px); if less than 560 px of work area is left — on top, with
// a dim layer. Closes with ✕, Esc or a click on the dim layer; ⛶ expands the panel to the whole page (Esc or ⛶ — back).
// Room is counted for the bars (work area minus the label column): under 400 px — first the section panel is folded for a while
// (it comes back when the stage closes); if that does not help — the stage panel goes on top.
// stageCtl(root, stage, state) → { body, show(), hide(), layout() }; fillPanel(body, i, c) — the stage content,
// c = { view, people, byKey, idOf, linkOf, mdOf, onClose, go(plan, key) → whether the stage opened on this page, focus(key|null) — chain highlight }.
// Stage inputs and outputs — lists with links to stages (stageLink); the stage address — stageHref (ui/frame.js), one place.
// The stage description is markdown (mdNode): marked → DOMPurify → DOM, ```mermaid diagrams — lazily (mermaidBlocks). Any team member
// writes the description: only what passed DOMPurify goes into the DOM; there is no innerHTML with description text anywhere.
// The same mdNode — description and close reason of a plan (ui/gantt.js); the inline mdInline — the journal and wait/effect of this panel,
// lists (ui/lists.js) and the Gantt tooltip.

const PANEL_CSS = `
.pg .side{display:none;flex:0 0 auto;position:relative;box-sizing:border-box;background:var(--side);border-left:1px solid var(--line2);min-width:0}
.pg .side.open{display:flex;flex-direction:column}
.pg .side.open.full{position:absolute;top:0;right:0;bottom:0;left:0;width:auto !important;z-index:30;border-left:0;box-shadow:none}
.pg .side.full .rz{display:none}
.pg .side .sc{flex:1 1 auto;overflow:hidden auto;overflow-wrap:anywhere;padding:18px 20px}
.pg .side .rz{left:-3px;right:auto;touch-action:none}
.pg.over .side.open{position:absolute;top:0;right:0;bottom:0;z-index:11;box-shadow:-12px 0 30px #0009}
.pg.over.staged .dim{display:block;position:absolute;top:0;right:0;bottom:0;left:44px;background:color-mix(in srgb, var(--rail) 60%, transparent);z-index:10}
.pg .side .desc{color:var(--soft);line-height:1.45;margin:6px 0 4px}
.pg .side .desc.plain,.pg .side .desc.miss{white-space:pre-line}
.pg .side .ph{position:sticky;top:-18px;z-index:2;margin:-18px -20px 8px;padding:16px 20px 8px;background:var(--side);border-bottom:1px solid transparent}
.pg .side .ph.stuck{border-bottom-color:var(--line2);box-shadow:0 6px 12px -6px #000c}
.pg .side .ph h2{font-size:16px;margin:0 56px 6px 0;color:var(--hi);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.pg .side .ids{margin:2px 0 4px} .pg .side .stline{font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pg .side .x,.pg .side .fs{position:absolute;top:12px;right:14px;cursor:pointer;color:var(--muted);font-size:18px;z-index:1;background:none;border:0;padding:0;font-family:inherit;line-height:1.2}
.pg .side .fs{right:40px;font-size:16px;top:13px} .pg .side .x:hover,.pg .side .fs:hover,.pg .side.full .fs{color:var(--hi)}
.pg .side dl{display:grid;grid-template-columns:110px minmax(0,1fr);gap:6px 10px;margin:12px 0} .pg .side dt{color:var(--muted)} .pg .side dd{margin:0}
.pg .side a{color:color-mix(in oklab, #93c5fd 70%, var(--text))} .pg .side .ev{border-left:2px solid var(--line2);padding:2px 0 8px 10px;margin-left:4px}
.pg .side .ev .m{color:var(--muted);font-size:12px}
.pg .side .ev .au{color:color-mix(in oklab, #7dd3fc 70%, var(--text));font-size:11.5px;margin-top:1px} .pg .side .ev .au.legacy{color:var(--faint);font-style:italic}
.pg .side .nowb .nwc{color:color-mix(in oklab, #a5f3fc 70%, var(--text));margin:2px 0 4px} .pg .side .nowb .m{color:var(--muted);font-size:12px} .pg .side .nowb .au{color:color-mix(in oklab, #7dd3fc 70%, var(--text));font-size:11.5px}
.pg .side .nowb details.nwh{margin-top:4px;color:var(--muted);font-size:12.5px} .pg .side .nowb details.nwh summary{cursor:pointer;user-select:none}
.pg .side .gonote{color:color-mix(in oklab, #fbbf24 70%, var(--text));font-size:12.5px;margin:6px 0;padding:4px 8px;border:1px solid #fbbf2455;border-radius:6px}
/* slicing: the line "slicing: waits …" with links to inputs that end after the stage */
.pg .side .cut{margin:10px 0;font-size:13px;line-height:1.4} .pg .side .cut .late{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-weight:600}
/* promises (009): the "promised … · N h" line of the stage panel; red — the forecast is later or the promise has passed */
.pg .side dd.promise .late{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-weight:600}
.pg .side .flow{margin:10px 0} .pg .side .flow .fh{color:var(--muted);margin-bottom:4px}
/* the row: the title on the first line (next to the state dot), the id on the second under it, the dates and status — on the third */
.pg .side .fr{display:grid;grid-template-columns:16px minmax(0,1fr);column-gap:6px;align-items:baseline;padding:3px 6px;margin:0 -6px;border-radius:6px;color:var(--text);text-decoration:none}
.pg .side a.fr:hover{background:var(--sel)} .pg .side .fr .dot{grid-column:1;grid-row:1;text-align:center} .pg .side .fr code{grid-column:2;grid-row:2;justify-self:start;font-size:11px;color:var(--muted);background:none;padding:0}
.pg .side .fr .ft{grid-column:2;grid-row:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap} .pg .side .fr .fd{grid-column:2;color:var(--muted);font-size:12px}
.pg .side .fr .fd .paused{color:color-mix(in oklab, #93c5fd 70%, var(--text));font-weight:600}
.pg .side .fr.gone code{color:var(--faint);background:none} .pg .side .fr.none{display:block;color:var(--muted)}
/* a row without a title (the stage is not in the plan, an unavailable target): the id takes the first line; "unavailable" keeps its note under it */
.pg .side .fr.gone code{grid-row:1} .pg .side .fr.na code{grid-row:2}
/* Kaiten card: the state pill and the "in Kaiten" link in the row of the "Card" block */
.pg .side .fr .cst{font-size:11px;background:var(--line);color:var(--soft);border-radius:4px;padding:0 5px;margin-left:4px;white-space:nowrap}
.pg .side .fr .cst.done{background:#14532d;color:color-mix(in oklab, #86efac 70%, var(--text))} .pg .side .fr .klnk{margin-left:8px;color:color-mix(in oklab, #93c5fd 70%, var(--text));white-space:nowrap}
.pg .side .fr.xp code{color:color-mix(in oklab, #93c5fd 70%, var(--text))} .pg .side .fr.na .ft{color:var(--muted);font-style:italic}
.pg .md > :first-child{margin-top:0} .pg .md > :last-child{margin-bottom:0}
.pg .md p,.pg .md ul,.pg .md ol,.pg .md blockquote,.pg .md pre,.pg .md table,.pg .md .mmd{margin:0 0 8px}
.pg .md h1,.pg .md h2,.pg .md h3,.pg .md h4,.pg .md h5,.pg .md h6{color:var(--hi);margin:12px 0 6px;line-height:1.3;font-weight:650}
.pg .md h1{font-size:16px} .pg .md h2{font-size:15px} .pg .md h3{font-size:14px} .pg .md h4,.pg .md h5,.pg .md h6{font-size:13px;color:var(--soft)}
.pg .md ul,.pg .md ol{padding-left:22px} .pg .md li{margin:2px 0} .pg .md li > p{margin:0}
.pg .md blockquote{padding:2px 10px;border-left:3px solid var(--line2);color:var(--muted)}
.pg .md pre{background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:8px 10px;overflow:auto;white-space:pre;overflow-wrap:normal}
.pg .md pre code{background:none;padding:0;font-size:12px;color:var(--soft)}
.pg .md table{border-collapse:collapse;display:block;overflow-x:auto;max-width:100%;font-size:12.5px;overflow-wrap:normal}
.pg .md th,.pg .md td{border:1px solid var(--line2);padding:3px 8px;text-align:left;vertical-align:top} .pg .md th{background:var(--sel);color:var(--hi);font-weight:600}
.pg .md hr{border:0;border-top:1px solid var(--line2);margin:10px 0}
.pg .md .mmd{overflow-x:auto} .pg .md .mmd pre{margin:0}
.pg .md .mmd-note,.pg .md .mmd-err{font-size:12px;color:var(--muted);margin-top:4px} .pg .md .mmd-err{color:color-mix(in oklab, #fca5a5 70%, var(--text))}
/* fix of a stage event: an annulled event is struck through, a fix note line, the "fix" form */
.pg .side .ev.ann .el,.pg .side .ev.ann .m{text-decoration:line-through;color:var(--faint)}
.pg .side .ev .fx{color:color-mix(in oklab, #fbbf24 70%, var(--text));font-size:12px;margin-top:2px;line-height:1.35}
.pg .side .fxf{margin:4px 0 0;color:var(--muted);font-size:12.5px}
.pg .side .fxf summary{cursor:pointer;user-select:none;color:color-mix(in oklab, #93c5fd 70%, var(--text))}
.pg .side .fxf summary:hover{text-decoration:underline}
.pg .side .fxf label{display:block;white-space:nowrap;margin:3px 0}
.pg .side .fxf input,.pg .side .evb input{font:inherit;font-size:12.5px;background:var(--bg);color:var(--text);border:1px solid var(--line2);border-radius:6px;padding:2px 6px}
.pg .side .fxf input[type=radio]{accent-color:#60a5fa;margin:0 4px 0 0}
.pg .side .fxf input[data-ff="why"]{width:100%;box-sizing:border-box;margin-top:4px}
.pg .side .fxgo{background:none;border:1px solid var(--line2);color:color-mix(in oklab, #93c5fd 70%, var(--text));border-radius:6px;font:inherit;font-size:12px;padding:2px 10px;margin-top:5px;cursor:pointer}
.pg .side .fxgo:hover{border-color:#60a5fa;color:var(--hi)}
.pg .side .fxf button[disabled],.pg .side .evb button[disabled]{opacity:.5;cursor:default}
/* stage events of one's own stage: a row of buttons and a small form under it (inputs, the disabled state and the error — as in the fix form) */
.pg .side .evb{margin:8px 0 10px;color:var(--muted);font-size:12.5px} .pg .side .evbs{display:flex;flex-wrap:wrap;gap:6px} .pg .side .evbs .fxgo{margin-top:0}
.pg .side .evf input{width:100%;box-sizing:border-box;margin-top:6px}
.pg .side .evn{color:var(--muted);font-size:12px;margin:6px 0}
.pg .side .fxf .err,.pg .side .evb .err{color:color-mix(in oklab, #fca5a5 70%, var(--text));font-size:12px;margin-top:4px}
`;

// width of the docked panel: the person's choice — plan.panelWidth (before the rename — plan.stageW), limits — 320 px … 70 % of the window
const PANEL_W = { key: "plan.panelWidth", def: 340, min: 320, share: 0.7 };
const panelClamp = (w) => clamp(Math.round(Number(w) || PANEL_W.def), PANEL_W.min, Math.max(PANEL_W.min, Math.floor((typeof innerWidth === "number" ? innerWidth : 1440) * PANEL_W.share)));
const panelWant = () => LS.get(PANEL_W.key) ?? LS.get("plan.stageW") ?? PANEL_W.def;

function stageCtl(root, stage, state) {
    const body = h("div", { class: "sc", "data-keep": "panel" });
    body.panelState = state; // the panel knows the screen state: after a write from the page (event fix) — state.refresh() updates the view
    const rz = h("div", { class: "rz", title: T("panel width — drag with the mouse; double click — default") });
    stage.removeAttribute("data-keep");
    stage.append(rz, body);
    body.addEventListener("scroll", () => body.querySelector(".ph")?.classList.toggle("stuck", body.scrollTop > 0));
    const applyW = () => { stage.style.width = `${panelClamp(panelWant())}px`; };
    applyW();
    // width for the Gantt bars with the stage panel docked (label column with the panel open — L.labelStaged);
    // withSp — with the section panel at the width the person chose (state.secWidth), even if it is folded for the stage right now
    const bars = (withSp) => {
        const rail = root.querySelector(".rail")?.offsetWidth ?? 0;
        const wkPad = 36; // padding of the .wk work area
        return root.clientWidth - rail - (withSp ? state.secWidth?.() ?? 0 : 0) - stage.offsetWidth - L.labelStaged - wkPad;
    };
    // the section panel folds for the stage only if that gives room: with it < 400 px for the bars, without it — ≥ 400
    const fit = () => {
        if (!stage.classList.contains("open") || !root.isConnected) return;
        const need = (state.secWidth?.() ?? 0) > 0 && bars(true) < 400 && bars(false) >= 400;
        state.secHide?.(need);
    };
    const layout = () => {
        const opened = stage.classList.contains("open");
        root.classList.toggle("staged", opened);
        if (!opened || !root.isConnected) return root.classList.remove("over");
        root.classList.toggle("over", bars(!state.secAuto) < 400);
    };
    // dragging the left edge — pointer events with capture: a cursor that went over an iframe or past the window edge keeps the handle
    rz.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        const x0 = ev.clientX, w0 = stage.offsetWidth;
        let w = w0;
        try { rz.setPointerCapture(ev.pointerId); } catch {}
        document.body.classList.add("plan-drag");
        const move = (e) => { w = panelClamp(w0 - (e.clientX - x0)); stage.style.width = `${w}px`; layout(); };
        const up = () => {
            rz.removeEventListener("pointermove", move); rz.removeEventListener("pointerup", up); rz.removeEventListener("pointercancel", up);
            document.body.classList.remove("plan-drag");
            if (w !== w0) LS.set(PANEL_W.key, w);
            fit(); layout();
        };
        rz.addEventListener("pointermove", move); rz.addEventListener("pointerup", up); rz.addEventListener("pointercancel", up);
    });
    rz.addEventListener("dblclick", () => { LS.del(PANEL_W.key); LS.del("plan.stageW"); applyW(); fit(); layout(); });
    // full-screen mode — CSS (class full), not the Fullscreen API: in the host app's iframe that needs allow=fullscreen; survives a redraw
    const setFull = (on) => {
        state.stageFull = !!on;
        stage.classList.toggle("full", state.stageFull);
        const b = body.querySelector(".ph .fs");
        if (b) { b.title = state.stageFull ? T("back to the panel (Esc)") : T("expand to the whole page"); b.setAttribute("aria-pressed", String(state.stageFull)); }
        layout();
    };
    body.toggleFull = () => setFull(!state.stageFull);
    body.isFull = () => !!state.stageFull;
    state.setStageFull = setFull;
    state.layout = layout; state.fit = fit; state.panelW = applyW;
    if (!state.hooked && typeof addEventListener !== "undefined") {
        state.hooked = true;
        // window resize: the width is clamped to the new window (the person's choice in storage does not change)
        addEventListener("resize", () => { state.panelW?.(); state.fit?.(); state.layout?.(); }); // Esc — in page(): menu, full screen, panel
    }
    const show = () => {
        const was = stage.classList.contains("open");
        stage.classList.add("open");
        stage.classList.toggle("full", !!state.stageFull);
        if (!was) fit();
        layout();
    };
    const hide = () => { stage.classList.remove("open", "full"); state.stageFull = false; state.secHide?.(false); layout(); };
    return { body, show, hide, layout };
}

// ── stage description: markdown → DOMPurify → DOM ──
// marked (GFM: tables, lists, code, quotes; a line break — <br>, as in the text) → DOMPurify by a tag allowlist, links —
// only http/https/mailto, in a new tab without opener and referrer; merge request links (repo!N) — linkify over text nodes AFTER
// sanitizing, except a/code/pre. Libraries did not load — the description as text, as before.
// DOMPurify checks the values of ALL attributes without an exempt scheme (align, title…) against ALLOWED_URI_REGEXP: the pattern is its own, only
// with fewer schemes; a link a[href] additionally — only absolute http/https/mailto (hook below)
const SAFE_URI = /^(?:(?:https?|mailto):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;
const MD_TAGS = ["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "code", "em", "strong", "del", "s",
    "a", "table", "thead", "tbody", "tr", "th", "td", "sup", "sub", "kbd"];
const MD_PURIFY = {
    ALLOWED_TAGS: MD_TAGS, ALLOWED_ATTR: ["href", "title", "class", "align", "start"], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: SAFE_URI,
    FORBID_TAGS: ["style", "iframe", "form", "script", "img", "svg", "math", "input", "button", "textarea", "select", "object", "embed", "link", "meta", "base"],
    FORBID_ATTR: ["style"], RETURN_DOM_FRAGMENT: true,
};
// diagram SVG (mermaid output) — its own pass: SVG only, no external addresses (url() in styles — only #links inside the diagram)
const SVG_PURIFY = { USE_PROFILES: { svg: true, svgFilters: true }, ALLOWED_URI_REGEXP: SAFE_URI, FORBID_TAGS: ["foreignObject", "script", "image", "use"], RETURN_DOM_FRAGMENT: true };
// diagram CSS — no external addresses. The UNESCAPED text without comments is checked (otherwise `\75rl(`, `@\69mport`, `u\rl(` get through):
// url() — only url(#id) inside the diagram; @import and other loaders (image-set, cross-fade, element, expression, binding) — forbidden
const cssPlain = (t) => String(t ?? "").replace(/\/\*[\s\S]*?(\*\/|$)/g, "")
    .replace(/\\(?:([0-9a-f]{1,6})[ \t\n\r\f]?|([\s\S]))/gi, (_, hex, ch) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16) || 0xfffd, 0x10ffff)) : ch === "\n" ? "" : ch))
    .toLowerCase();
const CSS_FETCH = /@import|image-set\s*\(|cross-fade\s*\(|element\s*\(|image\s*\(|expression\s*\(|javascript:|-moz-binding|behavior\s*:/;
const URL_FN = /url\s*\(\s*(['"]?)\s*([^)'"]*)/g;
const cssBad = (t) => { const v = cssPlain(t); return CSS_FETCH.test(v) || [...v.matchAll(URL_FN)].some((m) => !m[2].startsWith("#")); };
// an attribute with a url(...) value (fill, marker-end, filter, clip-path, mask…) — only a whole url(#id)
const attrBad = (name, t) => { const v = cssPlain(t); return name === "style" ? cssBad(t) : /url\s*\(/.test(v) ? !/^\s*url\(\s*(['"]?)#[\w:.-]+\1\s*\)\s*$/.test(v) : CSS_FETCH.test(v); };
let MD = null; // { md, pure, svg } at the first description; false — no libraries
function mdEngine() {
    if (MD !== null) return MD;
    if (typeof marked === "undefined" || typeof DOMPurify === "undefined" || !DOMPurify.isSupported) return (MD = false);
    const esc = (x) => String(x ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const md = new marked.Marked({ gfm: true, breaks: true, renderer: {
        // an image — as a link: an external address from the description does not load by itself
        image({ href, text }) { return `<a href="${esc(href)}">${esc(text || href)}</a>`; },
        checkbox({ checked }) { return checked ? "☑ " : "☐ "; },
    } });
    // own DOMPurify instances: the hooks of one do not act on another
    const pure = DOMPurify(window);
    pure.addHook("uponSanitizeAttribute", (node, d) => { if (d.attrName === "class") d.keepAttr = node.nodeName === "CODE" && /^language-[\w-]+$/.test(d.attrValue); });
    pure.addHook("afterSanitizeAttributes", (node) => {
        if (node.nodeName !== "A" || !node.hasAttribute("href")) return;
        if (!/^(?:https?|mailto):/i.test(node.getAttribute("href").trim())) return node.removeAttribute("href");
        node.setAttribute("target", "_blank"); node.setAttribute("rel", "noopener noreferrer");
    });
    const svg = DOMPurify(window);
    svg.addHook("uponSanitizeElement", (node, d) => { if (d.tagName === "style" && cssBad(node.textContent)) node.textContent = ""; });
    svg.addHook("uponSanitizeAttribute", (node, d) => {
        if (attrBad(d.attrName, d.attrValue)) d.keepAttr = false;
        if (/(^|:)href$/.test(d.attrName) && !String(d.attrValue).trim().startsWith("#")) d.keepAttr = false; // links — only inside the diagram
    });
    // inline: marked.parseInline (headings, tables, lists are not recognised as markup — they stay text), its own DOMPurify, narrower than the block one
    const inl = new marked.Marked({ gfm: true, breaks: false, renderer: { image({ href, text }) { return `<a href="${esc(href)}">${esc(text || href)}</a>`; } } });
    const pureInl = DOMPurify(window);
    pureInl.addHook("afterSanitizeAttributes", (node) => {
        if (node.nodeName !== "A" || !node.hasAttribute("href")) return;
        if (!/^(?:https?|mailto):/i.test(node.getAttribute("href").trim())) return node.removeAttribute("href");
        node.setAttribute("target", "_blank"); node.setAttribute("rel", "noopener noreferrer");
    });
    return (MD = { md, pure, svg, inl, pureInl });
}
// c — the panel context (view, go): links to stages in the text go through c.go, like inputs/outputs
function mdNode(text, view, c) {
    const mrUrl = view.mrUrl;
    const E = mdEngine();
    let frag = null;
    if (E) try { frag = E.pure.sanitize(E.md.parse(text), MD_PURIFY); } catch { frag = null; }
    if (!frag) return h("div", { class: "desc plain" }, linkify(text, mrUrl));
    linkifyTree(frag, view, c);
    const box = h("div", { class: "desc md" });
    box.append(frag);
    mermaidBlocks(box);
    return box;
}
// ── inline markdown: "Hanging", "Done", "Feed", the Gantt tooltip ──
// Only bold, italic, `code`, links, strikethrough; block markup (heading, table, list, image, raw <p>/<table>) — as text:
// parseInline does not build them, DOMPurify strips block HTML tags and keeps the text. Links to merge requests, Kaiten and <plan>/<key> — by the same
// linkifyTree. max — clipping by text WITHOUT markup: a link and `code` are not cut (if they do not fit — whole behind "…"), the full text — in title.
// Sanitizing is expensive, and "Feed"/"Done" are hundreds of rows on every poll: the DOMPurify result is cached by text (a clone per insert;
// stage links with handlers — after the clone), text without markup characters bypasses marked and DOMPurify.
const MD_INLINE = {
    ALLOWED_TAGS: ["em", "strong", "del", "s", "code", "a", "sub", "sup", "kbd"], ALLOWED_ATTR: ["href", "title"], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: SAFE_URI, FORBID_ATTR: ["style", "class"], RETURN_DOM_FRAGMENT: true,
};
const MD_MARK = /[*_~`[\]<>&\\]/;
const INL = new Map();
function mdInline(text, view, c, max) {
    text = String(text ?? "");
    const box = h("span", { class: "mdi" });
    let frag = INL.get(text);
    if (frag === undefined) {
        const E = mdEngine();
        frag = null;
        if (E && MD_MARK.test(text)) try { frag = E.pureInl.sanitize(E.inl.parseInline(text), MD_INLINE); } catch { frag = null; }
        if (INL.size > 4000) INL.clear();
        INL.set(text, frag);
    }
    box.append(frag ? frag.cloneNode(true) : document.createTextNode(text));
    if (/[/!]/.test(text)) linkifyTree(box, view, c); // no "/" and no "!" — no address, no repo!N, no <plan>/<key>
    if (max && cpLen(box.textContent) > max) { box.title = box.textContent; clipTree(box, max - 3); box.append("…"); }
    return box;
}
// keep no more than n text characters in the tree; a and code — whole or not at all. A character is a code point: an emoji (surrogate pair)
// is not cut in half
const cpLen = (t) => { let n = t.length; for (let k = 0; k < t.length; k++) if ((t.charCodeAt(k) & 0xfc00) === 0xd800 && (t.charCodeAt(k + 1) & 0xfc00) === 0xdc00) { n--; k++; } return n; };
function clipTree(root, n) {
    let left = n;
    const walk = (el) => {
        for (const x of [...el.childNodes]) {
            if (left <= 0) { x.remove(); continue; }
            if (x.nodeType === Node.TEXT_NODE) { const l = cpLen(x.data); if (l > left) { x.data = [...x.data].slice(0, left).join(""); left = 0; } else left -= l; }
            else if (x.matches("a, code")) { const l = cpLen(x.textContent); if (l > left) { x.remove(); left = 0; } else left -= l; }
            else walk(x);
        }
    };
    walk(root);
}
// text nodes outside a/code/pre: URL and repo!N (linkify), then <plan>/<key> of a known plan — as a link to the stage
function linkifyTree(root, view, c) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const todo = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) if (!n.parentElement?.closest("a, code, pre")) todo.push(n);
    const plans = knownPlans(view);
    for (const n of todo) {
        const parts = linkify(n.data, view.mrUrl).flatMap((x) => (typeof x === "string" ? stageRefs(x, plans, view, c) : [x]));
        if (parts.some((x) => typeof x !== "string")) n.replaceWith(...parts);
    }
    // a bare Kaiten card address (GFM autolink) is labelled the same way as in linkify: "Kaiten <id>"
    for (const a of root.querySelectorAll("a[href]")) {
        const k = a.textContent === a.getAttribute("href") && a.textContent.match(/kaiten\.ru\/.*?(\d{5,})\/?$/);
        if (k) a.textContent = `Kaiten ${k[1]}`;
    }
}

// ── links to stages ──
// stageLink: a plain <a href> to the stage address (middle button, "copy link"); a plain click — navigation in this same panel (c.go),
// if the stage is on this page; otherwise — normal navigation by the link
// hover — the same reaction as on a Gantt bar and row: highlight of the stage chain (c.focus); leave — back to the chain of the open one
function stageLink(view, c, plan, key, attrs, ...kids) {
    // the bar key on this canvas: own stage — the key, an input from another plan (ghost bar) — <plan>/<key>; otherwise — no highlight
    const fk = view.groups ? `${plan}/${key}` : plan === view.plan ? key : (view.external ?? []).some((e) => e.key === `${plan}/${key}`) ? `${plan}/${key}` : null;
    return h("a", { ...attrs, href: stageHref(view, plan, key), onclick: (ev) => {
        if (ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        if (c?.go?.(plan, key)) ev.preventDefault();
    }, ...(fk && c?.focus ? { onmouseenter: () => c.focus(fk), onmouseleave: () => c.focus(null) } : {}) }, ...kids);
}
// names of plans the page knows: its own, the "Plans" panel, the "All plans" groups
// and the server's plans from the name directory (remotePlans — local page only)
// once per view: inline markdown calls linkifyTree for every list row
const PLANS_OF = new WeakMap();
const knownPlans = (view) => PLANS_OF.get(view) ?? PLANS_OF.set(view, new Set([view.plan, ...(view.plans ?? []).map((p) => p.name), ...(view.groups ?? []).map((g) => g.key), ...(view.remotePlans ?? [])].filter(Boolean))).get(view);
// <plan>/<key> in text: only the full form and only a known plan; a bare key and an unknown name — as text
const STAGE_REF = /(?<![\w~./-])([a-z0-9][\w~-]*)\/([a-z0-9][\w-]*(?:\.[\w-]+)*)(?![\w/-])/gi;
function stageRefs(text, plans, view, c) {
    const out = [];
    let at = 0;
    for (const m of text.matchAll(STAGE_REF)) {
        if (!plans.has(m[1])) continue;
        if (m.index > at) out.push(text.slice(at, m.index));
        // <plan>/Q-<n> — a question (no stage key of this form is created): the "Questions" screen at its card
        const q = /^Q-([1-9]\d{0,8})$/.exec(m[2]);
        out.push(q ? h("a", { class: "sref qref", href: `${B(view)}/questions#q-${encodeURIComponent(m[1])}-${q[1]}`, title: `${T("question ")}${m[0]}` }, m[0]) : stageLink(view, c, m[1], m[2], { class: "sref" }, m[0]));
        at = m.index + m[0].length;
    }
    if (at < text.length) out.push(text.slice(at));
    return out.length ? out : [text];
}
// an input/output row: status dot (wait or track color, like the Gantt bar), key, title, dates and status;
// the key is not in the view (stage erased) — the key in grey, without a link
// a stage of another plan (input — view.external, output — i.outs) — marked with the plan: the key in full form <plan>/<key>, the plan — in the tooltip
function flowRow(k, every, c) {
    const x = every.get(k), view = c.view;
    if (!x) return h("div", { class: "fr gone", title: T("the stage is not in the plan") }, h("code", {}, k));
    const st = STATUS[x.status] ?? STATUS.plan;
    // the dot is amber for a reported stage (010) too — as its outline on the Gantt
    const color = x.waitingOwner || x.status === "reported" ? "#fbbf24" : x.waitingExternal ? "#93c5fd" : view.tracks?.find((t) => t.key === x.track)?.color ?? x.color ?? "var(--muted)";
    const label = x.dropped ? T("dropped") : x.waitingOwner ? T("waits for a decision") : x.waitingExternal ? T("waits for something external") : st.label;
    const [plan, ...kk] = c.idOf(x).split("/");
    const other = !view.groups && plan !== view.plan;
    return stageLink(view, c, plan, kk.join("/"), { class: `fr${other ? " xp" : ""}`, "data-key": x.key, title: `${c.idOf(x)} — ${x.title}${other ? `${T(" · plan «")}${x.planTitle ?? plan}»` : ""}${x.unavailable ? T(" · link unavailable: sets no dates") : ""}` },
        h("span", { class: "dot", style: `color:${color}` }, st.mark), h("span", { class: "ft" }, x.title),
        h("code", {}, view.groups || other ? c.idOf(x) : x.key), h("span", { class: "fd" }, `${x.parked ? parkText(x) : `${fmtS(x.start)}–${fmtS(x.end)}`} · ${label}${x.unavailable ? T(" · unavailable") : ""}`)); // parked — "≈ N" instead of dates
}
// an unavailable cross-plan target: the key without a link, with a note (for a reader who cannot see the target's plan — without the key)
const naRow = (y) => h("div", { class: "fr gone na", title: y.why ? `${T("unavailable: ")}${y.why}` : T("target unavailable: sets no dates") }, h("span", { class: "ft" }, `${T("unavailable")}${y.why ? ` — ${y.why}` : ""}`), h("code", {}, y.key ?? T("a stage of another plan")));
const flowBlock = (title, rows, cls) => h("div", { class: `flow ${cls}` }, h("div", { class: "fh" }, title), rows.length ? rows : h("div", { class: "fr none" }, "—"));
// a link to a "slicing" input: id — a stage key of its own plan or <plan>/<key> of a cross-plan target; the same stageLink as the links
// of "Inputs" (ui/gantt.js clicks): a click switches the panel to its own stage or goes to the target's plan; id — a code text node, keys are validated by the core
function cutStageLink(view, c, i, id) {
    const k = String(id), at = k.indexOf("/");
    return stageLink(view, c, at < 0 ? (i.plan ?? view.plan) : k.slice(0, at), at < 0 ? k : k.slice(at + 1), {}, h("code", {}, id));
}

// ── mermaid diagrams: the script loads once and only when the open description has ```mermaid; until ready — the source ──
// A block is drawn into its own place; an answer that comes into a panel already closed/changed (holder not in the document) is thrown away.
// SVG — in the block's shadow root: diagram styles do not leak onto the page. Ready diagrams are cached by source (a redraw on poll does not
// redraw mermaid). Without a server (build file: PLAN_VENDOR = null) — the source and a note.
const MMD = { load: null, seq: 0, cache: new Map() };
// the theme is dark when the page background (--bg, possibly set by the host) is dark; read once, when mermaid starts
function planDarkTheme() { const el = document.querySelector(".pg"); const m = el && /(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)/.exec(getComputedStyle(el).backgroundColor); return !m || (+m[1] + +m[2] + +m[3]) / 3 < 128; }
const MMD_CONF = {
    startOnLoad: false, securityLevel: "strict", theme: "dark", htmlLabels: false, flowchart: { htmlLabels: false }, suppressErrorRendering: true, logLevel: 5,
    // keys that %%{init}%% in the diagram text will not override
    secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges", "theme", "themeCSS", "themeVariables", "fontFamily", "altFontFamily", "htmlLabels", "flowchart", "darkMode", "logLevel"],
};
const vendor = () => (typeof PLAN_VENDOR !== "undefined" && PLAN_VENDOR?.base && PLAN_VENDOR?.mermaid ? PLAN_VENDOR : null);
function loadMermaid() {
    return (MMD.load ??= new Promise((res, rej) => {
        const ready = () => { try { globalThis.mermaid.initialize({ ...MMD_CONF, theme: planDarkTheme() ? "dark" : "default" }); res(globalThis.mermaid); } catch (e) { rej(e); } };
        if (globalThis.mermaid) return ready();
        const v = vendor();
        const sc = document.createElement("script");
        sc.src = `${v.base}/${v.mermaid}`; sc.async = true; sc.dataset.plan = "mermaid"; sc.nonce = typeof PLAN_NONCE === "string" ? PLAN_NONCE : ""; // CSP: a script — only with the page nonce (core.mjs, cspOf)
        sc.onload = ready;
        sc.onerror = () => { MMD.load = null; sc.remove(); rej(new Error(T("mermaid script not received"))); };
        document.head.append(sc);
    }));
}
async function mermaidSvg(m, src) {
    const hit = MMD.cache.get(src);
    if (hit) return hit;
    const id = `plan-mmd-${++MMD.seq}`;
    try {
        const { svg } = await m.render(id, src);
        const el = MD.svg.sanitize(svg, SVG_PURIFY).firstElementChild;
        if (el?.nodeName.toLowerCase() !== "svg") throw new Error(T("empty diagram"));
        if (MMD.cache.size >= 50) MMD.cache.delete(MMD.cache.keys().next().value);
        MMD.cache.set(src, el);
        return el;
    } finally { for (const x of [id, `d${id}`, `i${id}`]) document.getElementById(x)?.remove(); } // mermaid's temporary nodes in body
}
// a ready diagram — into the block's shadow root (diagram styles stay inside)
const mmdPut = (holder, el) => { holder.replaceChildren(); (holder.shadowRoot ?? holder.attachShadow({ mode: "open" })).replaceChildren(el.cloneNode(true)); holder.classList.add("ok"); };
function mermaidBlocks(box) {
    const jobs = [];
    for (const code of box.querySelectorAll("pre > code.language-mermaid")) {
        const pre = code.parentElement, holder = h("div", { class: "mmd" });
        pre.replaceWith(holder);
        holder.append(pre);
        const src = code.textContent, hit = MMD.cache.get(src);
        // from the cache — at once, in the same turn: a redraw on poll does not change the panel height, and the scroll (mount) lands in place
        if (hit) mmdPut(holder, hit);
        else if (!vendor()) holder.append(h("div", { class: "mmd-note" }, T("the diagram is on the aiplan serve page; here is its source")));
        else jobs.push({ holder, pre, src });
    }
    if (!jobs.length) return;
    const fail = (j, e) => j.holder.replaceChildren(j.pre, h("div", { class: "mmd-err" }, `${T("diagram not parsed: ")}${String(e?.message ?? e).split("\n").filter(Boolean).slice(0, 3).join(" ")}`));
    (async () => {
        let m;
        try { m = await loadMermaid(); } catch (e) { for (const j of jobs) if (j.holder.isConnected) fail(j, e); return; }
        for (const j of jobs) {
            if (!j.holder.isConnected) continue; // the panel is already closed or shows another stage
            let el;
            try { el = await mermaidSvg(m, j.src); } catch (e) { if (j.holder.isConnected) fail(j, e); continue; }
            if (j.holder.isConnected) mmdPut(j.holder, el);
        }
    })();
}

// panelCtx(view, opts) — the context fillPanel needs: the same people, id, permanent link and markdown header that renderGantt builds
// (the "Questions" and "Pilots" screens open the stage panel without the Gantt canvas, PLAN_READ); opts adds onClose/go/focus/notice/byKey.
// when, parkText, nowWhen, fmtS, shareBase — from the glued page script (always called after it loads)
function panelCtx(view, opts = {}) {
    const people = new Map((view.people ?? []).map((p) => [p.key, p]));
    // stage id <plan>/<key>; on "all plans" the key already has the plan prefix
    const idOf = (i) => (i.plan ? i.key : `${view.plan}/${i.key}`);
    // permanent link — by the stage uid (/s/<uuid>: survives renaming the plan and the stage); without a uid — by the current address
    const linkOf = (i) => { if (i.uid) return `${shareBase(view)}/s/${i.uid}`; const [pl, ...k] = idOf(i).split("/"); return `${shareBase(view)}/p/${encodeURIComponent(pl)}#${k.join("/")}`; };
    const when = (i) => (i.start ? `${fmtS(i.start)} – ${fmtS(i.end)}` : i.parked ? parkText(i) : "—");
    const mdOf = (i) => [`**${idOf(i)}** — ${i.title}`, `${T("status: ")}${i.waitingOwner ? T("waits for a decision") : i.waitingExternal ? T("waits for something external") : STATUS[i.status]?.label ?? i.status}` +
        ` · ${i.start ? `${fmtS(i.start)}–${fmtS(i.end)}` : when(i)}${i.days != null ? ` · ${i.days}${T(" working days")}` : ""}${i.who && people.get(i.who) ? ` · ${people.get(i.who).name}` : ""}`,
        i.why ? `${T("reason: ")}${i.why}` : null, i.mr?.length ? `MR: ${i.mr.map((m) => { const [r, n] = m.split("!"); return view.mrUrl ? `[${m}](${view.mrUrl.replace("{repo}", r).replace("{n}", n)})` : m; }).join(", ")}` : null,
        i.now ? `${T("remaining: ")}${i.now.text}${nowWhen(i.now)}` : null,
        // slicing: open inputs that end after the stage — in the same form as in "Hanging"
        i.cut?.length ? `${T("slicing: ")}${i.cut.map((n) => `${T("waits ")}${n.id}${T(" (forecast ")}${fmtS(n.end)})`).join(", ")}` : null,
        i.note ? `\n${i.note}` : null, i.effect ? `${T("effect: ")}${i.effect}` : null, `\n${linkOf(i)}`].filter(Boolean).join("\n");
    return { view, people, byKey: new Map([...(view.items ?? []), ...(view.external ?? [])].map((i) => [i.key, i])), idOf, linkOf, mdOf, ...opts };
}

// ── fix of a stage event: the "fix" button and form in the panel ──
// The button — only where the view gave can.fix (the event's author or the plan owner; on mirrors and closed plans the core gives false) and when
// writing from the page is available (PLAN_WRITE; the build file has none). Form: what to do (annul · restore for an annulled one · another time
// with a date) and a required reason; the write — POST to the fix route (the same as `aiplan fix`); 403/409 — the server's words as a line under
// the form; success — remove the form, refresh the plan view (in screens — c.reread by reloading pv, in the Gantt — by poll: the docked panel
// reopens with new data on redraw). What was typed, the open form, the error and the sending state live in a map by event uid:
// the panel redraws on poll and on open — the form survives that. The reason text is never interpolated into markup — h().
const FIXUI = { d: new Map(), open: new Set(), err: new Map(), busy: new Set() };
function fixCtl(side, i, c, e) {
    const uid = e.uid, ann = e.state === "annulled";
    const [pl, ...kk] = c.idOf(i).split("/");
    const path = `/api/plans/${encodeURIComponent(pl)}/items/${encodeURIComponent(kk.join("/"))}/events/${encodeURIComponent(uid)}/fix`;
    const busy = FIXUI.busy.has(uid);
    const key = (k) => `${uid} ${k}`;
    const val = (k) => FIXUI.d.get(key(k)) ?? "";
    const op0 = ann ? "restore" : "annul";   // op values are the REST words (annul | restore | at), only labels are translated
    const radio = (op, label) => h("label", {},
        h("input", { type: "radio", name: `fx-${uid}`, "data-ff": "op", value: op, checked: (val("op") || op0) === op ? "" : null, disabled: busy ? "" : null, onchange: (ev) => FIXUI.d.set(key("op"), ev.target.value) }),
        ` ${label}`);
    const send = async () => {
        if (FIXUI.busy.has(uid)) return;
        const fail = (m) => { FIXUI.err.set(uid, m); FIXUI.open.add(uid); fillPanel(side, i, c); };
        const why = val("why").trim();
        if (!why) return fail(T("a reason is needed — a fix is not recorded without one"));
        const op = val("op") || op0;
        const body = { ev: op, why };
        if (op === "at") {
            const at = val("at").trim();
            if (!at) return fail(T("a date is needed — «another time» cannot be recorded without one"));
            body.at = at;
        }
        FIXUI.busy.add(uid); FIXUI.err.delete(uid); fillPanel(side, i, c);
        try { await PLAN_WRITE(path, body); }
        catch (err) { FIXUI.busy.delete(uid); return fail(String(err?.message ?? err)); }
        for (const k of [...FIXUI.d.keys()]) if (k.startsWith(`${uid} `)) FIXUI.d.delete(k);
        FIXUI.open.delete(uid); FIXUI.busy.delete(uid);
        // fresh data: a screen's panel ("Questions", "Pilots") rereads the plan view, the Gantt — the poll (the panel reopens)
        if (c.reread) c.reread(pl);
        side.panelState?.refresh?.();
    };
    return h("details", { class: "fxf", open: FIXUI.open.has(uid) ? "" : null, ontoggle: (ev) => { if (ev.currentTarget.open) FIXUI.open.add(uid); else FIXUI.open.delete(uid); } },
        h("summary", { "data-act": "fix" }, T("fix")),
        radio("annul", T("annul")),
        ann ? radio("restore", T("restore")) : null,
        radio("at", T("another time")),
        h("input", { type: "date", "data-ff": "at", "aria-label": T("new event time"), value: val("at"), disabled: busy ? "" : null, oninput: (ev) => FIXUI.d.set(key("at"), ev.target.value) }),
        h("input", { "data-ff": "why", type: "text", placeholder: T("why (required)"), value: val("why"), disabled: busy ? "" : null, oninput: (ev) => FIXUI.d.set(key("why"), ev.target.value) }),
        h("button", { class: "fxgo", type: "button", "data-act": "fix-go", disabled: busy ? "" : null, onclick: () => { send(); } }, T("record the fix")),
        FIXUI.err.has(uid) ? h("div", { class: "err", role: "alert" }, FIXUI.err.get(uid)) : null);
}

// ── stage events from the page: the buttons of one's own stage — start · deployed · done… · waiting… ──
// Only where the view gave can.event (the server's flag: the stage's assignee or the plan owner with the "event" right; false on mirrors, closed and
// parked plans, drafts) and writing from the page is available (PLAN_WRITE; the build file has none). The page does not decide rights: the write
// checks them again. Buttons by the stage's state, as the core folds events: planned → "start"; in progress → "deployed"; waiting for something
// external in progress → "resume" (a start lifts the wait); not done → "done…" (a required effect and one optional MR, as `aiplan done --effect --mr`;
// not offered while a pilot is open: the core wants its outcome first) and, when not waiting already, "waiting…" (a required reason, as `aiplan wait`).
// The write — POST /api/plans/<plan>/items/<key>/events (the CLI's route); a refusal — the server's text under the buttons (role=alert), what was
// typed stays; while a write is in flight the stage's buttons are disabled. Typed text, the open form, the error and the sending state live by stage id:
// the panel redraws on poll. Text goes into the DOM only through h()
// A parked stage (i.parked): the server takes its events, and a start is an implicit unpark (the core's addEvent) — the buttons stay, and a
// note above them says so: "self" — «start» brings the stage back into dates; "chain" — «start» starts it, the parked input stays parked.
// A parked plan has no buttons (can.event is false there) — fillPanel says why with a note of its own
const EV_TEXT_MAX = 4000, EV_MR_MAX = 110; // the REST body schema (shared.mjs: text 1…4000, repo!N)
const EVUI = { d: new Map(), open: new Map(), err: new Map(), busy: new Set() };
function eventCtl(side, i, c) {
    const id = c.idOf(i), [pl, ...kk] = id.split("/");
    const path = `/api/plans/${encodeURIComponent(pl)}/items/${encodeURIComponent(kk.join("/"))}/events`;
    const busy = EVUI.busy.has(id), form = EVUI.open.get(id) ?? null, dis = busy ? "" : null;
    const key = (k) => `${id} ${k}`, val = (k) => EVUI.d.get(key(k)) ?? "";
    const redraw = (focus) => { fillPanel(side, i, c); if (focus) side.querySelector(`.evb [data-ef="${focus}"]`)?.focus(); };
    const fail = (m) => { EVUI.err.set(id, m); redraw(); };
    const send = async (body) => {
        if (EVUI.busy.has(id)) return;
        EVUI.busy.add(id); EVUI.err.delete(id); redraw();
        try { await PLAN_WRITE(path, body); }
        catch (err) { EVUI.busy.delete(id); return fail(String(err?.message ?? err)); }
        for (const k of [...EVUI.d.keys()]) if (k.startsWith(`${id} `)) EVUI.d.delete(k);
        EVUI.open.delete(id); EVUI.busy.delete(id); EVUI.err.delete(id);
        // fresh data: a screen's panel rereads the plan view, the Gantt — the poll (the panel reopens with the new state and buttons)
        if (c.reread) c.reread(pl);
        side.panelState?.refresh?.();
    };
    const submit = () => {
        if (form === "done") {
            const effect = val("effect").trim(), mr = val("mr").trim();
            if (!effect) return fail(T("an effect is needed — a stage is not closed without one"));
            return send({ ev: "done", effect, ...(mr ? { mr } : {}) });
        }
        const why = val("why").trim();
        if (!why) return fail(T("say what the stage waits for"));
        return send({ ev: "wait", why });
    };
    const btn = (act, label, onclick) => h("button", { class: "fxgo", type: "button", "data-act": act, disabled: dis, onclick }, label);
    const toggle = (f, focus) => () => { if (form === f) EVUI.open.delete(id); else EVUI.open.set(id, f); EVUI.err.delete(id); redraw(form === f ? null : focus); };
    const field = (k, attrs) => h("input", { type: "text", "data-ef": k, "data-keep": `ev-${k}`, value: val(k), disabled: dis, oninput: (ev) => EVUI.d.set(key(k), ev.target.value), ...attrs });
    const st = i.status, wx = !!i.waitingExternal, pilotOpen = (i.pilots ?? []).some((p) => p.state === "open");
    const pk = i.parked?.kind;
    return h("div", { class: "evb" },
        pk === "self" ? h("div", { class: "evn", "data-park": "self" }, T("the stage is parked: «start» brings it back into dates, as unpark does")) : null,
        pk === "chain" ? h("div", { class: "evn", "data-park": "chain" }, T("the stage waits for a parked stage: «start» starts it anyway, the parked input stays parked")) : null,
        h("div", { class: "evbs" },
            st === "plan" ? btn("ev-start", T("start"), () => { send({ ev: "start" }); }) : null,
            st === "progress" && wx ? btn("ev-start", T("resume work"), () => { send({ ev: "start" }); }) : null,
            st === "progress" ? btn("ev-deployed", T("deployed"), () => { send({ ev: "deployed" }); }) : null,
            pilotOpen ? null : btn("ev-done", T("done…"), toggle("done", "effect")),
            wx ? null : btn("ev-wait", T("waiting…"), toggle("wait", "why"))),
        form === "done" ? h("div", { class: "evf" },
            field("effect", { placeholder: T("effect — what changed, measured (required)"), maxlength: String(EV_TEXT_MAX), "aria-label": T("effect") }),
            field("mr", { placeholder: T("MR, optional: repo!N"), maxlength: String(EV_MR_MAX), "aria-label": "MR" }),
            btn("ev-go", T("record done"), () => { submit(); })) : null,
        form === "wait" ? h("div", { class: "evf" },
            field("why", { placeholder: T("what the stage waits for (required)"), maxlength: String(EV_TEXT_MAX), "aria-label": T("what the stage waits for") }),
            btn("ev-go", T("record the wait"), () => { submit(); })) : null,
        EVUI.err.has(id) ? h("div", { class: "err", role: "alert" }, EVUI.err.get(id)) : null);
}

function fillPanel(side, i, c) {
    const { view, people, idOf, linkOf, mdOf } = c;
    const mrLink = (m) => {
        const [repo, n] = m.split("!");
        const url = view.mrUrl ? view.mrUrl.replace("{repo}", repo).replace("{n}", n) : null;
        return url ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, m) : m;
    };
    // acceptance (010): who accepted or rejected the report — the name from the stage journal (verified.by and rejected.by are
    // account ids, the name is only in the events); the last event of the kind in force, as in the cli
    const accName = (kind) => [...(i.events ?? [])].reverse().find((e) => e.ev === kind && e.state !== "annulled")?.actor?.name ?? null;
    side.innerHTML = "";
    const st = STATUS[i.status] ?? STATUS.plan;
    // the header is sticky: title, id, copy, ✕ and the status on one line stay on top, the description and journal scroll under it
    // acceptance (010): a reported stage waits for a check — amber, as "waits for a decision"
    const stLine = i.waitingOwner ? [T("waits for a decision"), "#fbbf24"] : i.waitingExternal ? [T("waits for something external"), "#93c5fd"] : i.status === "reported" ? [st.label, "#fbbf24"] : [st.label, "var(--soft)"];
    put(side, h("div", { class: "ph" }, h("span", { class: "x", onclick: c.onClose, title: T("close (Esc)") }, "✕"),
            side.toggleFull ? h("button", { class: "fs", type: "button", onclick: () => side.toggleFull(), title: side.isFull() ? T("back to the panel (Esc)") : T("expand to the whole page"), "aria-pressed": String(side.isFull()) }, "⛶") : null,
            h("h2", { title: i.title }, i.title),
            h("div", { class: "ids" }, h("code", {}, idOf(i)), copyBtn("⧉ id", idOf(i)), copyBtn(T("⧉ link"), () => linkOf(i)), copyBtn("⧉ markdown", () => mdOf(i), T("copy the stage card: id, status, dates, MR, description, link"))),
            h("div", { class: "stline", style: `color:${stLine[1]}`, title: i.why ?? stLine[0] }, `${st.mark} ${stLine[0]} · ${i.parked ? parkText(i) : `${fmtS(i.start)} – ${fmtS(i.end)}`}${i.why && (i.waitingOwner || i.waitingExternal) ? ` · ${i.why}` : ""}`)),
        c.notice ? h("div", { class: "gonote" }, c.notice) : null,
        i.note ? mdNode(i.note, view, c) : h("div", { class: "desc miss" }, T("no context: what this is, why, when it is done — only the session that runs the stage knows")));
    const prLine = i.promise ? promiseLine(i.promise, i.promiseLate) : null; // promises (009): the "promised … · N h" line, null without one
    const dl = h("dl", {},
        h("dt", {}, T("status")), h("dd", {}, i.waitingOwner ? [T("waits for a decision — "), mdInline(i.why, view, c)] : i.waitingExternal ? [T("waits for something external — "), mdInline(i.why, view, c)] : st.label),
        h("dt", {}, T("assignee")), h("dd", {}, i.who && people.get(i.who) ? personLabel(people.get(i.who)) : i.who ?? "—"),
        ...(i.agent ? [h("dt", {}, T("agent")), h("dd", { class: "agent" }, agentText(i.agent))] : []),
        ...(i.plan ? [h("dt", {}, T("plan")), h("dd", {}, h("a", { href: `${B(view)}/p/${encodeURIComponent(i.plan)}` }, view.groups?.find((g) => g.key === i.plan)?.title ?? i.plan))] : []),
        h("dt", {}, T("forecast")), h("dd", {}, i.parked ? parkText(i) : `${fmtS(i.start)} – ${fmtS(i.end)}`),
        // promises (009): the "promised … · N h" line — only the parts the promise has; red when the forecast is later or it has passed
        ...(prLine ? [h("dt", {}, T("promise")), h("dd", { class: "promise" }, ...prLine)] : []),
        // acceptance (010): "check mr · checker Bob" — how the result is confirmed and who accepts it (no checker named — the plan owner)
        ...(i.check ? [h("dt", {}, T("check")), h("dd", {}, `${i.check}${T(" · checker ")}${i.checker ? people.get(i.checker)?.name ?? i.checker : T("plan owner")}`)] : []),
        // a rejected report (010): the day, who and the reason — the stage is back in work, a new done reports again
        ...(i.rejected ? [h("dt", {}, T("rejected")), h("dd", {}, ...[fmtS(i.rejected.at), accName("reject") ? ` · ${accName("reject")}` : null, i.rejected.why ? ": " : null, i.rejected.why ? mdInline(i.rejected.why, view, c) : null].filter((x) => x != null))] : []),
        ...(i.parked ? [h("dt", {}, T("parked")), h("dd", {}, parkWho(view, i))] : []),
        h("dt", {}, T("effort")), h("dd", {}, effort(i) ?? "—"),
        // no baseline — for a stage without an estimate (the measure is the fact), created after the baseline, or unplanned
        h("dt", {}, T("baseline")), h("dd", {}, i.baseStart ? `${fmtS(i.baseStart)} – ${fmtS(i.baseEnd)}` : i.est === null ? T("none — no estimate, by the fact") : T("none")),
        h("dt", {}, T("slack")), h("dd", {}, i.slack == null ? "—" : i.critical ? T("0 — critical path") : `${i.slack}${T(" working days")}`),
        h("dt", {}, "MR"), h("dd", {}, i.mr?.length ? i.mr.flatMap((m, n) => (n ? [", ", mrLink(m)] : [mrLink(m)])) : "—"),
        i.effect ? h("dt", {}, T("effect")) : null, i.effect ? h("dd", {}, mdInline(i.effect, view, c)) : null);
    // inputs — stages this one waits for; outputs — stages that wait for it (over the whole view, not the page filter)
    // stages of other plans: inputs — view.external (ghost bars), outputs — i.outs (who waits for this stage in other plans, visible to the reader)
    const every = new Map([...(view.external ?? []).map((x) => [x.key, x]), ...view.items.map((x) => [x.key, x])]);
    const outs = (i.outs ?? []).filter((o) => !view.items.some((x) => x.key === o.key));
    const outsAt = new Map(outs.map((o) => [o.key, o]));
    side.append(dl);
    // events of one's own stage (can.event from the server) — not for a done, a reported one (010: the work is over, what is left is the check) or a dropped one
    if (i.can?.event && typeof PLAN_WRITE === "function" && !i.dropped && i.status !== "done" && i.status !== "reported") side.append(eventCtl(side, i, c));
    // a parked plan: the page offers no stage events there (can.event is false) — a note instead of silently missing buttons
    else if (typeof PLAN_WRITE === "function" && !i.dropped && i.status !== "done" && i.parked?.kind === "plan")
        side.append(h("div", { class: "evn", "data-park": "plan" }, `${T("the plan is parked: no stage events from the page; bring the plan back first: ")}aiplan unpark ${idOf(i).split("/")[0]}`));
    // "remaining": the current one (text and "held by" — inline markdown, <plan>/Q-<n> — a link to the question), history — folded
    if (i.now || i.nowLog?.length) {
        const past = (i.nowLog ?? []).slice(i.now ? 1 : 0);
        side.append(h("div", { class: "flow nowb" }, h("div", { class: "fh" }, T("Remaining")),
            i.now ? h("div", { class: "nwc" }, mdInline(i.now.text, view, c), i.now.by ? h("div", { class: "m" }, `${T("by ")}${fmtS(i.now.by)}`, i.now.overdue ? h("span", { class: "late" }, `${T(" — overdue by ")}${i.now.overdue}${T(" d")}`) : null) : null,
                i.now.held ? h("div", { class: "m" }, T("held by: "), mdInline(i.now.held, view, c)) : null,
                h("div", { class: `au${!i.now.author?.via || i.now.author.via === "legacy" ? " legacy" : ""}` }, `${fmtS(i.now.at)} · ${authorLine(view, i.now.author)}`)) : h("div", { class: "fr none" }, T("cleared")),
            past.length ? h("details", { class: "nwh" }, h("summary", {}, `${T("history (")}${past.length})`), ...past.map((n) => h("div", { class: "ev" },
                h("div", {}, n.text == null ? T("cleared") : mdInline(n.text, view, c)), h("div", { class: "m" }, [fmtS(n.at), n.by ? `${T("by ")}${fmtS(n.by)}` : null].filter(Boolean).join(" · "), ...(n.held ? [T(" · held by: "), mdInline(n.held, view, c)] : [])),
                h("div", { class: `au${!n.author?.via || n.author.via === "legacy" ? " legacy" : ""}` }, authorLine(view, n.author))))) : null));
    }
    // "slicing": the stage has started, and its open inputs end after it — links to the inputs and a hint to fix the slicing
    if (i.cut?.length) side.append(h("div", { class: "cut" }, h("span", { class: "late" }, T("slicing: ")),
        ...i.cut.flatMap((n, k) => (k ? [", "] : []).concat(cutStageLink(view, c, i, n.id), `${T(" (forecast ")}${fmtS(n.end)})`)),
        `${T(" — and the stage ends ")}${fmtS(i.end)}${T("; a «waits» link does not move a started stage: fix the slicing")}`));
    // the stage's questions: open ones — with a link to the "Questions" screen (the answer is there), answered and dropped — as a line; a multi-part one — part titles and progress
    if (i.questions?.length) side.append(h("div", { class: "flow qflow" }, h("div", { class: "fh" }, T("Questions")), ...i.questions.map((q) => {
        const multi = q.total > 1, titles = multi ? (q.parts ?? []).map((p, n) => `${n + 1}. ${p.title ?? p.text}`).join(" · ") : q.text.replace(/\s+/g, " ").slice(0, 160);
        const progress = multi ? `${T(" · answered ")}${q.answered}${T(" of ")}${q.total}` : "";
        return h("a", { class: "fr", href: `${B(view)}/questions?state=${q.state === "open" ? "open" : "done"}#q-${q.id.replace("/Q-", "-")}`, title: multi ? [q.text, titles].join("\n") : q.text },
            h("span", { class: "dot", style: `color:${q.state === "open" ? "#fbbf24" : q.state === "answered" ? "#22c55e" : "var(--faint)"}` }, q.state === "open" ? "?" : q.state === "answered" ? "✓" : "–"),
            h("span", { class: "ft" }, titles), h("code", {}, `Q-${q.n}`), h("span", { class: "fd" }, `${q.state === "open" ? `${T("waits for ")}${q.to?.owner ? T("the plan owner") : q.to?.name ?? q.to?.key}${progress}${T(" · since ")}${fmtS(q.at)}` : q.state === "answered" ? T("answered") : T("dropped")}`));
    })));
    // the stage's pilots: a row — a link to the card in the "Pilots" screen; the state badge (pilotBadge, pause/overdue — in its tooltip),
    // an open one with a check — the date in fd
    if (i.pilots?.length) side.append(h("div", { class: "flow pflow" }, h("div", { class: "fh" }, T("Pilots")), ...i.pilots.map((p) => {
        return h("a", { class: "fr", href: pilotHref(view, p.id, p.state), title: p.title, "data-p": p.id },
            pilotDot(p), h("span", { class: "ft" }, p.title.replace(/\s+/g, " ").slice(0, 160)), h("code", {}, `P-${p.n}`),
            h("span", { class: "fd" }, h("span", { class: `pst pst-${pilotStatus(p).k}` }, pilotStatus(p).label), p.state === "open" && !p.paused && p.next ? `${T(" · check ")}${pilotNextText(p.next)}` : null, pilotWaveText(p)),
            pilotCoverageText(p) != null ? h("span", { class: "fd pcov" }, ...pilotCoverageNodes(p)) : null,
            pilotThOkText(p) != null ? h("span", { class: "fd th" }, pilotThOkText(p)) : null);
    })));
    // Kaiten card: the "Card" block — address C-n, title, column and a state pill; the "in Kaiten" link —
    // only to an https kaiten.ru address (cardKaitenUrl, ui/frame.js: url comes from the Kaiten answer, the core does not check it), the rest — as text.
    // Title, column and state — h() text nodes: anyone writes a Kaiten card, only text goes into the DOM
    if (i.card) { const cd = i.card, cu = cardKaitenUrl(cd);
        side.append(h("div", { class: "flow cflow" }, h("div", { class: "fh" }, T("Card")),
            h("div", { class: "fr", title: `${cd.title ?? ""}${cd.column ? ` · ${cd.column}` : ""}${cardDoneOpen(i) ? T(" · done in Kaiten, the stage is open") : ""}` },
                h("span", { class: "dot", style: `color:${CARD_DOT[cd.state] ?? "var(--muted)"}` }, "▣"),
                h("span", { class: "ft" }, cd.title ?? "—"), h("code", {}, `C-${cd.n}`),
                h("span", { class: "fd" }, cd.column ?? "", cd.column && cd.state ? " · " : "",
                    cd.state ? h("span", { class: `cst${cd.state === "done" ? " done" : ""}` }, cardStateText(cd)) : null,
                    cu ? h("a", { class: "klnk", href: cu, target: "_blank", rel: "noopener noreferrer" }, T("in Kaiten")) : null))));
    }
    // rollout of a stage in waves: with a target — the total coverage as a bar and the current wave, waves with another unit are named;
    // without a target — "wave k of n" without a bar (when there is more than one wave and one is open)
    const ro = i.rollout, roEx = ro ? (ro.waves ?? []).filter((x) => x.excluded) : [];
    if (ro && (rolloutText(ro) || roEx.length)) side.append(h("div", { class: "flow roflow" }, h("div", { class: "fh" }, T("Rollout")),
        rolloutText(ro) ? h("div", { class: "fr none roline" }, ...rolloutNodes(ro)) : null,
        ...roEx.map((w) => h("div", { class: "m roex" }, rolloutExcludedText(w)))));
    side.append(flowBlock(T("Inputs"), [...(i.waits ?? []).map((k) => flowRow(k, every, c)), ...(i.waitsUnavailable ?? []).map(naRow)], "ins"),
        flowBlock(T("Outputs"), [...view.items.filter((x) => x.waits?.includes(i.key)).map((x) => flowRow(x.key, every, c)), ...outs.map((o) => flowRow(o.key, outsAt, c))], "outs"),
        h("div", { style: "color:var(--muted);margin:10px 0 6px" }, T("journal")));
    // the stage journal: itemEventViews fields — at already effective (fixes folded in), state, at_was, fixes, can.fix.
    // An annulled event is struck through (class ann), below it — fix lines (who/when/why; for "another time" — the previous one),
    // and, when the right is there and writing from the page is available, — the "fix" form (fixCtl). Log/question rows without uid and state — as before
    const writer = typeof PLAN_WRITE === "function" ? PLAN_WRITE : null;
    for (const e of i.events ?? []) {
        const ann = e.state === "annulled";
        const lastFix = (op) => (e.fixes ?? []).filter((f) => f.ev === op).at(-1);
        const fa = ann ? lastFix("annul") : null, fr = ann ? null : lastFix("restore"), ft = e.at_was != null ? lastFix("at") : null;
        side.append(h("div", { class: `ev${ann ? " ann" : ""}`, "data-ev": e.uid ?? null },
            // the journal is the stage's own: accept and reject (010) are named "accepted by <who>" / "rejected by <who>" (stageEvText)
            h("div", { class: "el" }, `${stageEvText(e)}${e.mr ? ` ${e.mr}` : ""}${e.days ? ` ${e.days > 0 ? "+" : ""}${e.days}${T(" working days")}` : ""}${e.cost != null ? `${T(" · cost ")}${e.cost < 0.05 ? "< 0.1" : String(Math.round(e.cost * 10) / 10)}${T(" working days")}` : ""}`),
            h("div", { class: "m" }, [fmtS(e.at.slice(0, 10)), e.why && mdInline(e.why, view, c), e.effect && mdInline(e.effect, view, c), e.basis && h("span", {}, T("basis: "), mdInline(e.basis, view, c))].filter(Boolean).flatMap((x, n) => (n ? [" · ", x] : [x]))),
            h("div", { class: `au${!e.via || e.via === "legacy" ? " legacy" : ""}`, title: T("who recorded · through what") }, authorLine(view, e)),
            fa ? h("div", { class: "fx" }, `${T("annulled ")}${authorLine(view, fa.author)} ${fmtS(String(fa.at).slice(0, 10))}: ${fa.why ?? ""}`) : null,
            fr ? h("div", { class: "fx" }, `${T("restored ")}${authorLine(view, fr.author)}: ${fr.why ?? ""}`) : null,
            ft ? h("div", { class: "fx" }, `${T("was ")}${pilotNextText(e.at_was)} · ${authorLine(view, ft.author)}: ${ft.why ?? ""}`) : null,
            writer && e.uid && e.can?.fix ? fixCtl(side, i, c, e) : null));
    }
    if (!i.events?.length) side.append(h("div", { class: "m" }, T("no events")));
}
