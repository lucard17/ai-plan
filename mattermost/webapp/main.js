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
    // the person's choice in Settings → Plugin preferences → aiplan (Mattermost keeps it as a preference "pp_ai-plan"/<name>)
    let mmStore = null;
    const pref = (name, d) => { const p = mmStore && mmStore.getState().entities.preferences.myPreferences[`pp_${ID}--${name}`]; return (p && p.value) || d; };
    const VARS = ["--bg", "--panel", "--line", "--muted", "--text", "--hi", "--accent", "--warn"];
    function paint(f) {
        const d = f.contentDocument;
        if (!d || !d.documentElement) return;
        const de = d.documentElement.style;
        if (pref("theme", "mattermost") === "plan") {        // aiplan's own (dark) theme: take back what was set
            de.setProperty("color-scheme", "dark"); de.removeProperty("background"); if (d.body) d.body.style.removeProperty("background");
            for (const el of d.querySelectorAll(".pg")) for (const k of VARS) el.style.removeProperty(k);
            return;
        }
        const t = themeOf();
        de.setProperty("color-scheme", t.dark ? "dark" : "light");
        if (d.body) d.body.style.setProperty("background", t.bg);
        de.setProperty("background", t.bg);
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
    let lastLang = null;
    function recheck() {
        const t = pref("theme", "mattermost") + JSON.stringify(themeOf()); if (t !== lastTheme) { lastTheme = t; frames.forEach(paint); }
        // the language is the server's (the gateway sends it to aiplan): a new choice reloads the open pages
        const l = pref("language", "mattermost"); if (lastLang !== null && l !== lastLang) frames.forEach((f) => { try { f.contentWindow.location.reload(); } catch (e) { /* gone */ } });
        lastLang = l;
    }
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
    const Icon = () => h("i", {className: "icon icon-chart-gantt icon-calendar-outline", style: {fontSize: 18}});

    // Mattermost's own Settings button: a product page replaces the header's right side, so the page puts it back
    // (WebappUtils.openUserSettings is the same action the Channels header button dispatches)
    function SettingsButton() {
        const open = window.WebappUtils && window.WebappUtils.openUserSettings;
        if (!open || !mmStore) return null;
        return h("button", {className: "btn btn-icon btn-quaternary btn-sm", "aria-label": "Settings", title: "Settings",
            style: {color: "rgba(var(--global-header-text-rgb), 0.64)", marginRight: 4},
            onClick: () => mmStore.dispatch(open({isContentProductSettings: true}))},
            h("i", {className: "icon icon-settings-outline", style: {fontSize: 18}}));
    }

    // ── Settings → Plugin preferences → aiplan ─────────────────────────────────────────────────────────────────
    const csrf = () => (document.cookie.match(/(?:^|;\s*)MMCSRF=([^;]+)/) || [])[1] || "";
    const post = (path) => fetch(`${PLUGIN()}${path}`, {method: "POST", credentials: "same-origin",
        headers: {"X-Requested-With": "XMLHttpRequest", "X-CSRF-Token": csrf()}}).then(async (r) => { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`); return b; });
    const get = (path) => fetch(`${PLUGIN()}${path}`, {credentials: "same-origin", headers: {"X-Requested-With": "XMLHttpRequest"}}).then((r) => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)));
    // the settings speak the person's Mattermost language (English, else Russian); aiplan's own page has its own texts
    const RU = {
        "A token lets the aiplan CLI (you and your agents) work as you, without your Mattermost password. It opens aiplan only, not Mattermost.":
            "Токен даёт CLI aiplan (вам и вашим агентам) работать от вашего имени без пароля Mattermost. Он открывает только aiplan, не Mattermost.",
        "Put these lines into ~/.config/aiplan/env (chmod 600). Valid until {0}; shown once, not stored:": "Положите эти строки в ~/.config/aiplan/env (chmod 600). Действует до {0}; показан один раз и нигде не хранится:",
        "All your CLI tokens are revoked.": "Все ваши CLI-токены отозваны.", "Make a token": "Выдать токен", "Revoke all my tokens": "Отозвать все мои токены",
        "Mattermost @{0} → aiplan person ": "Mattermost @{0} → в aiplan вы ", "(not in the people directory yet)": "(пока нет в справочнике людей)",
        "aiplan admin: {0} · language: {1}": "админ aiplan: {0} · язык: {1}", "yes": "да", "no": "нет", "Plans you own: {0}": "Ваши планы: {0}",
        "Your agents write as you, under their own names.": "Ваши агенты пишут от вашего имени, под своими ключами.",
        "Theme": "Тема", "Follow the Mattermost theme": "Как в Mattermost", "aiplan's own dark theme": "Своя тёмная тема aiplan",
        "Language": "Язык", "The language of aiplan's pages and of its answers.": "Язык страниц aiplan и его ответов.", "As in Mattermost": "Как в Mattermost",
        "Who you are in aiplan": "Кто вы в aiplan", "CLI token": "CLI-токен",
    };
    let ru = false;
    const tr = (en, ...a) => (ru && RU[en] || en).replace(/\{(\d)\}/g, (_, i) => a[i]);
    // Mattermost draws no title over a component section: the component carries its own, styled like the radio sections'
    const box = (title, ...kids) => h("div", {style: {padding: "12px 14px", fontSize: 14}}, h("h4", {className: "section-title", style: {fontWeight: 600, fontSize: 14, margin: "0 0 6px"}}, title), ...kids);
    const muted = {opacity: 0.72, fontSize: 12};

    function CliToken() {
        const [st, set] = React.useState({});
        const run = (path) => { set({busy: true}); post(path).then((b) => set(b.env ? {env: b.env, expires: b.expires} : {revoked: true}), (e) => set({error: e.message})); };
        return box(tr("CLI token"),
            h("div", {style: muted}, tr("A token lets the aiplan CLI (you and your agents) work as you, without your Mattermost password. It opens aiplan only, not Mattermost.")),
            st.env ? h("div", {id: "ai-plan-cli-env"},
                h("div", {style: {margin: "8px 0 4px"}}, tr("Put these lines into ~/.config/aiplan/env (chmod 600). Valid until {0}; shown once, not stored:", st.expires)),
                h("pre", {style: {userSelect: "all", whiteSpace: "pre-wrap", wordBreak: "break-all"}}, st.env)) : null,
            st.revoked ? h("div", {style: {margin: "8px 0"}}, tr("All your CLI tokens are revoked.")) : null,
            st.error ? h("div", {className: "error-text", style: {margin: "8px 0"}}, `aiplan: ${st.error}`) : null,
            h("div", {style: {display: "flex", gap: 8, marginTop: 8}},
                h("button", {id: "ai-plan-cli-new", className: "btn btn-primary btn-sm", disabled: st.busy, onClick: () => run("/prefs/cli-token")}, tr("Make a token")),
                h("button", {id: "ai-plan-cli-revoke", className: "btn btn-tertiary btn-sm", disabled: st.busy, onClick: () => run("/prefs/cli-revoke")}, tr("Revoke all my tokens"))));
    }

    function WhoInPlan() {
        const [me, set] = React.useState(null);
        React.useEffect(() => {
            Promise.all([get("/whoami"), get("/plan/api/me").catch(() => null)]).then(([w, m]) => set({w, m}), (e) => set({error: e.message}));
        }, []);
        const title = tr("Who you are in aiplan");
        if (!me) return box(title, "…");
        if (me.error) return box(title, h("span", {className: "error-text"}, `aiplan: ${me.error}`));
        const {w, m} = me, lang = {en: "English", ru: "Русский"}[(w.locale || "").slice(0, 2)] || "English";
        return box(title, h("div", {id: "ai-plan-who"},
            h("div", {}, tr("Mattermost @{0} → aiplan person ", w.username), h("b", {}, m && m.key ? m.key : tr("(not in the people directory yet)"))),
            h("div", {}, tr("aiplan admin: {0} · language: {1}", tr(w.admin ? "yes" : "no"), lang)),
            m && m.owns && m.owns.length ? h("div", {}, tr("Plans you own: {0}", m.owns.join(", "))) : null,
            h("div", {style: muted}, tr("Your agents write as you, under their own names."))));
    }

    const settings = () => ({
        uiName: "aiplan", icon: "icon-calendar-outline",
        sections: [
            {title: tr("Theme"), settings: [{name: "theme", type: "radio", default: "mattermost", options: [
                {value: "mattermost", text: tr("Follow the Mattermost theme")},
                {value: "plan", text: tr("aiplan's own dark theme")}]}]},
            {title: tr("Language"), settings: [{name: "language", type: "radio", default: "mattermost", helpText: tr("The language of aiplan's pages and of its answers."), options: [
                {value: "mattermost", text: tr("As in Mattermost")}, {value: "en", text: "English"}, {value: "ru", text: "Русский"}]}]},
            {title: tr("Who you are in aiplan"), component: WhoInPlan},
            {title: tr("CLI token"), component: CliToken},
        ],
    });

    // the task report: a product switcher menu item (next to the other products and links) opens the planner's page at its route;
    // without that API — a main menu item. The icon is a plain list; nothing from the server goes into the menu
    const ReportIcon = () => h("svg", {width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
        strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true},
        h("path", {d: "M4 5h16M4 12h16M4 19h10"}));

    class PluginClass {
        initialize(registry, store) {
            mmStore = store;
            const st = store.getState(), me = st.entities.users.profiles[st.entities.users.currentUserId];
            ru = !!(me && /^ru/.test(me.locale || ""));
            if (registry.registerProduct) {
                registry.registerProduct({baseURL: BASE_URL, switcherIcon: "calendar-outline", switcherText: "Plan", switcherLinkURL: BASE_URL,
                    mainComponent: FullPage, headerCentreComponent: () => null, headerRightComponent: SettingsButton, showTeamSidebar: false, showAppBar: true});
            }
            registry.registerCustomRoute && registry.registerCustomRoute("/", FullPage);   // fallback: /plug/ai-plan/
            // no right-hand panel: it would take the thread's place, where the discussion is; the button opens the page instead
            registry.registerChannelHeaderButtonAction(h(Icon), () => open("/questions"), "Plan", "Plan: questions");
            registry.registerChannelHeaderMenuAction && registry.registerChannelHeaderMenuAction("Open plan", () => open(""));
            registry.registerMainMenuAction && registry.registerMainMenuAction("Open plan", () => open(""), h(Icon));
            const reportLabel = ru ? "Отчёт по задачам" : "Task report";
            if (registry.registerProductSwitcherMenuItem) registry.registerProductSwitcherMenuItem(reportLabel, h(ReportIcon), () => open("/task-report"));
            else if (registry.registerMainMenuAction) registry.registerMainMenuAction(reportLabel, () => open("/task-report"), h(ReportIcon));
            registry.registerUserSettings && registry.registerUserSettings(settings());
            store.subscribe(onStore);
        }
    }
    window.registerPlugin(ID, new PluginClass());
})();
