// Web half of the proof plugin. Plain JS, no bundler: Mattermost exposes React on window.
// It hosts plan's own page (served through the plugin's gateway, same origin) in an iframe and plays the "shell" role
// plan's page expects from its host: answers tool-token-request with a ticket, answers the aiplan-host handshake,
// and pushes the Mattermost theme into the page (same origin, so through the DOM/CSSOM — plan's code is untouched).
(function () {
    const React = window.React;
    const h = React.createElement;
    const ID = "ai-plan";
    const root = () => (window.basename || "").replace(/\/$/, "");
    const PLUGIN = () => `${root()}/plugins/${ID}`;
    const BASE_URL = "/plan";                       // the product route: <site>/plan/...
    const frames = new Set();                       // our iframes: only they get tickets

    // ── ticket for plan's page (it sends it back as "Authorization: Bearer", the plugin verifies it) ────────────
    async function ticket() {
        const r = await fetch(`${PLUGIN()}/token`, {credentials: "same-origin", headers: {"X-Requested-With": "XMLHttpRequest"}});
        if (!r.ok) throw new Error(`token: HTTP ${r.status}`);
        return (await r.json()).token;
    }
    window.addEventListener("message", async (e) => {
        if (e.origin !== location.origin) return;
        const f = [...frames].find((x) => x.contentWindow === e.source);
        if (!f) return;
        const m = e.data;
        if (m && m.type === "tool-token-request") {
            try { e.source.postMessage({type: "tool-token", token: await ticket()}, location.origin); } catch (err) { console.error("ai-plan", err); }
        } else if (m && m.protocol === "aiplan-host" && m.version === 1) {
            if (m.type === "hello") {
                e.source.postMessage({protocol: m.protocol, version: 1, type: "context", requestId: String(Date.now()), context: {shellBase: `${root()}${BASE_URL}`}}, location.origin);
            } else if (m.type === "route.changed" && f.dataset.full && typeof m.route === "string") {
                history.replaceState(history.state, "", `${root()}${BASE_URL}${m.route === "/" ? "" : m.route}`); // deep link in the address bar
            }
        }
    });

    // ── theme: Mattermost CSS variables → plan's variables ────────────────────────────────────────────────────
    const hex = (c) => { const m = /^#?([0-9a-f]{6})$/i.exec(c.trim()); if (m) return m[1]; const r = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c); return r ? r.slice(1, 4).map((x) => (+x).toString(16).padStart(2, "0")).join("") : null; };
    const rgb = (x) => [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16));
    const mix = (a, b, t) => "#" + rgb(a).map((v, i) => Math.round(v * (1 - t) + rgb(b)[i] * t).toString(16).padStart(2, "0")).join("");
    function themeOf() {
        const cs = getComputedStyle(document.documentElement);
        const v = (n, d) => hex(cs.getPropertyValue(n) || "") || d;
        const bg = v("--center-channel-bg", "ffffff"), fg = v("--center-channel-color", "3f4350");
        const hi = v("--button-bg", "1c58d9"), warn = v("--away-indicator", "ffbc1f"), link = v("--link-color", hi);
        const dark = rgb(bg).reduce((s, x) => s + x, 0) < 384;
        return {dark, bg: "#" + bg, vars: {"--bg": "#" + bg, "--panel": mix(bg, fg, 0.05), "--line": mix(bg, fg, 0.16), "--muted": mix(bg, fg, 0.64),
            "--text": "#" + fg, "--hi": dark ? "#" + fg : "#" + link, "--accent": "#" + link, "--warn": "#" + warn}};
    }
    function paint(f) {
        const d = f.contentDocument;
        if (!d || !d.documentElement) return;
        const t = themeOf();
        d.documentElement.style.setProperty("color-scheme", t.dark ? "dark" : "light");
        if (d.body) d.body.style.setProperty("background", t.bg);
        d.documentElement.style.setProperty("background", t.bg);
        for (const el of d.querySelectorAll(".pg")) for (const [k, val] of Object.entries(t.vars)) el.style.setProperty(k, val);
    }
    function watch(f) {
        const go = () => { paint(f); if (f._mo) f._mo.disconnect(); const d = f.contentDocument; if (!d) return;
            f._mo = new MutationObserver(() => { if (!f._busy) { f._busy = true; requestAnimationFrame(() => { f._busy = false; paint(f); }); } });
            f._mo.observe(d.documentElement, {childList: true, subtree: true}); };
        f.addEventListener("load", go);
    }
    let lastTheme = "";
    // Mattermost applies the theme's CSS variables after the store changes (in a render effect): re-check a little later too
    function recheck() { const t = JSON.stringify(themeOf()); if (t !== lastTheme) { lastTheme = t; frames.forEach(paint); } }
    function onStore() { recheck(); setTimeout(recheck, 50); setTimeout(recheck, 400); }

    // ── components ────────────────────────────────────────────────────────────────────────────────────────────
    function PlanFrame({route, full}) {
        const ref = React.useRef(null);
        const src = React.useRef(`${PLUGIN()}/plan/ui${route || "/"}`);
        React.useEffect(() => { const f = ref.current; frames.add(f); watch(f); return () => { frames.delete(f); if (f._mo) f._mo.disconnect(); }; }, []);
        return h("iframe", {ref, src: src.current, "data-full": full ? "1" : undefined, title: "plan",
            style: {border: 0, width: "100%", height: "100%", display: "block", flex: 1}});
    }
    function WhoAmI() {
        const [me, setMe] = React.useState(null);
        React.useEffect(() => { fetch(`${PLUGIN()}/whoami`, {credentials: "same-origin", headers: {"X-Requested-With": "XMLHttpRequest"}}).then((r) => r.json()).then(setMe, () => setMe({error: true})); }, []);
        return h("div", {id: "ai-plan-whoami", style: {position: "absolute", right: 12, bottom: 8, fontSize: 11, opacity: 0.7, pointerEvents: "none", color: "var(--center-channel-color)"}},
            me ? (me.error ? "ai-plan: no identity" : `ai-plan gateway → plan as ${me.username} (${me.via})`) : "…");
    }
    function FullPage() {
        const sub = location.pathname.slice((root() + BASE_URL).length) || "/";
        return h("div", {id: "ai-plan-full", style: {position: "relative", display: "flex", flexDirection: "column", width: "100%", height: "100%", background: "var(--center-channel-bg)"}},
            h(PlanFrame, {route: sub + location.search + location.hash, full: true}), h(WhoAmI));
    }
    const open = (sub) => { const bh = window.WebappUtils && window.WebappUtils.browserHistory; const to = `${BASE_URL}${sub || ""}`; if (bh) bh.push(to); else location.assign(root() + to); };
    function Rhs() {
        return h("div", {id: "ai-plan-rhs", style: {display: "flex", flexDirection: "column", height: "100%"}},
            h("div", {style: {padding: "6px 12px", borderBottom: "1px solid rgba(var(--center-channel-color-rgb),0.12)"}},
                h("a", {href: "#", onClick: (e) => { e.preventDefault(); open(""); }}, "Open plan full screen ↗")),
            h("div", {style: {flex: 1, display: "flex"}}, h(PlanFrame, {route: "/questions"})));
    }
    const Icon = () => h("i", {className: "icon icon-chart-gantt icon-calendar-outline", style: {fontSize: 18}});

    // Mattermost's own Settings button: a product page replaces the header's right side, so the page puts it back
    // (WebappUtils.openUserSettings is the same action the Channels header button dispatches)
    let mmStore = null;
    function SettingsButton() {
        const open = window.WebappUtils && window.WebappUtils.openUserSettings;
        if (!open || !mmStore) return null;
        return h("button", {className: "btn btn-icon btn-quaternary btn-sm", "aria-label": "Settings", title: "Settings",
            style: {color: "rgba(var(--global-header-text-rgb), 0.64)", marginRight: 4},
            onClick: () => mmStore.dispatch(open({isContentProductSettings: true}))},
            h("i", {className: "icon icon-settings-outline", style: {fontSize: 18}}));
    }

    class PluginClass {
        initialize(registry, store) {
            mmStore = store;
            if (registry.registerProduct) {
                registry.registerProduct({baseURL: BASE_URL, switcherIcon: "calendar-outline", switcherText: "Plan", switcherLinkURL: BASE_URL,
                    mainComponent: FullPage, headerCentreComponent: () => null, headerRightComponent: SettingsButton, showTeamSidebar: false, showAppBar: true});
            }
            registry.registerCustomRoute && registry.registerCustomRoute("/", FullPage);   // fallback: /plug/ai-plan/
            const rhs = registry.registerRightHandSidebarComponent({component: Rhs, title: "Plan"}) ||
                registry.registerRightHandSidebarComponent(Rhs, "Plan");
            const toggle = () => store.dispatch(rhs.toggleRHSPlugin);
            registry.registerChannelHeaderButtonAction(h(Icon), toggle, "Plan", "Plan: questions (side panel)");
            registry.registerChannelHeaderMenuAction && registry.registerChannelHeaderMenuAction("Open plan", () => open(""));
            registry.registerMainMenuAction && registry.registerMainMenuAction("Open plan", () => open(""), h(Icon));
            store.subscribe(onStore);
        }
    }
    window.registerPlugin(ID, new PluginClass());
})();
