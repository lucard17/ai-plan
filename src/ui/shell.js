// ui/shell.js — guest of the "shell ↔ tool" bridge (protocol sw-tool-connector v1): the shared service's page in a tab of the host app.
// Contract — docs/embedding.md, the single source of truth; this file is a minimal
// guest without React. Change it together with the contract. The token does not travel over the bridge here either: it goes by its own pair tool-token-request /
// tool-token (core.mjs, renderPage): the tool behind the gateway lives with the gateway's Bearer, not with the host's localStorage.
//
// What it does (only in a frame, host opts.shell): hello — at once; on context — ready with the same requestId and route; own navigation —
// route.changed; navigate.to — own navigation with the screen redrawn. Route — the path after <service>/ui with parameters and #key
// (/p/hash?who=x#t3b, /questions?state=all, /all, /), without the service prefix. Browser history belongs to the host: the guest does not push —
// the page's pushState becomes replaceState. Navigation inside the pages (a link, location.assign/href, navigate.to, the redirect view of a
// permanent link) is soft: the same document, the frame address — replaceState, the view — from the ui/route.mjs table (soft.open: view address,
// title, screen from scratch with the token already received), to the host — route.changed; a route missing from the table — location.replace (the
// server's answer). Only the #key changed — the same document, popstate to the screen. Echo is suppressed by the last route known to both sides.
// Messages — only from the parent and from our own origin. The rest of the contract (toast, header.patch, activity…) is not sent.
const SHELL = { base: null, go: null }; // host address base for outward links (context.shellBase, for example /tools/plan); null — internal ones
// an "outward" link (⧉ link, ⧉ link to the page): in the frame of a host that sent shellBase — its address; otherwise — this page's address
const shareBase = (view) => (SHELL.base != null ? `${location.origin}${SHELL.base}` : `${origin()}${B(view)}`);
const sharePage = (search) => (SHELL.base != null ? `${location.origin}${SHELL.base}${SHELL.route()}` : `${origin()}${location.pathname}${search ? location.search : ""}`);
// soft = { vocab, open(r) } — soft navigation (host boot, core.mjs renderPage): vocab — the feed filter vocabulary for shellRoute,
// open — switch the view to r = { title, live }; without soft — every navigation is a new document
function connectShell(ui, soft = null) {
    if (typeof window === "undefined" || window.parent === window) return;
    const P = "sw-tool-connector", V = 1, up = window.parent; // the parent, once: the global parent can be replaced
    const post = (m) => up.postMessage({ protocol: P, version: V, ...m }, location.origin);
    const route = () => (location.pathname.startsWith(ui) ? location.pathname.slice(ui.length) || "/" : location.pathname) + location.search + location.hash;
    SHELL.route = route;
    let last = route();
    const report = () => { const r = route(); if (r === last) return; last = r; post({ type: "route.changed", route: r }); };
    const rs = history.replaceState.bind(history);
    history.replaceState = (st, t, u) => { rs(st, t, u); report(); };
    history.pushState = (st, t, u) => { rs(st, t, u); report(); };
    // an address inside the page: a path under ui, the same origin; otherwise not ours (an outward link goes as usual)
    const inside = (u) => u.origin === location.origin && (u.pathname === ui || u.pathname.startsWith(`${ui}/`)) && !u.pathname.startsWith(`${ui}/vendor/`);
    const same = (u) => u.pathname === location.pathname && u.search === location.search;
    // only the #key changed: the same document, the screen learns of the step as of "back" (the Gantt opens the stage from the address)
    const hashTo = (u) => { rs(null, "", u.href); report(); dispatchEvent(new PopStateEvent("popstate", { state: null })); };
    // another page: the view address comes only from the route table; not in it (or a broken name) — a new document, ready reports its route
    const go = (u) => {
        const r = soft ? shellRoute(u.pathname.slice(ui.length), u.searchParams, soft.vocab) : null;
        if (!r || r.error) { location.replace(u.href); return; }
        rs(null, "", u.href); soft.open(r); report();
    };
    // redirect view (drawView): an address inside the pages — softly, otherwise as before
    SHELL.go = (href) => { const u = new URL(href, location.href); if (inside(u)) go(u); else location.replace(u.href); };
    // following a link or location.assign/href: a soft navigation instead of a history entry
    const nav = typeof navigation !== "undefined" ? navigation : null;
    if (nav) nav.addEventListener("navigate", (e) => {
        if (e.navigationType !== "push" || !e.cancelable || e.formData || e.downloadRequest != null) return;
        const u = new URL(e.destination.url);
        if (!inside(u)) return;
        e.preventDefault();
        if (e.hashChange) hashTo(u); else go(u);
    });
    else document.addEventListener("click", (e) => {
        if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const a = e.target?.closest?.("a[href]");
        if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
        const u = new URL(a.href, location.href);
        if (!inside(u)) return;
        e.preventDefault();
        if (same(u) && u.hash !== location.hash) hashTo(u); else go(u);
    });
    addEventListener("hashchange", report);
    addEventListener("message", (e) => {
        if (e.source !== up || e.origin !== location.origin) return;
        const m = e.data;
        if (!m || typeof m !== "object" || m.protocol !== P || m.version !== V) return;
        if (m.type === "context" && typeof m.requestId === "string" && m.context && typeof m.context === "object") {
            const sb = m.context.shellBase;
            SHELL.base = typeof sb === "string" && /^\/(?!\/)(?!(?:.*\/)?\.\.?(?:\/|$))[\w\-./~%]*$/.test(sb) ? sb.replace(/\/+$/, "") : null;
            last = route();
            post({ type: "ready", requestId: m.requestId, route: last });
        } else if (m.type === "navigate.to" && typeof m.route === "string" && m.route.length < 2048 && m.route.startsWith("/") && !m.route.startsWith("//")) {
            if (m.route === route()) { last = m.route; return; }
            let u;
            try { u = new URL(ui + m.route, location.origin); } catch { return; }
            if (!inside(u)) return;
            last = m.route;
            if (same(u)) hashTo(u); else go(u);
        }
    });
    post({ type: "hello" });
}
