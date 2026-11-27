// Fake gateway and host-app tab for the regression of the /ui shell (plan.test.sh, shell mode in browser.mjs).
// GET /?path=<path under /ui>  — the "tab": an iframe on /api/tools/plan/ui<path>, answers tool-token-request with the fixed token GATE_TOKEN.
// GET /tools/plan<route>   — the "shell" with the sw-tool-connector bridge (address sync); /bare/plan<route> — the same without shellBase.
// /api/tools/plan/*          — proxy to serve --shared: accepts only Authorization: Bearer <GATE_TOKEN> (or none), strips the prefix and Authorization, sets x-service-key, x-acting-*, x-tools-base.
// env: GATE_PORT, GATE_UPSTREAM (port of serve --shared), PLAN_SERVICE_KEY, GATE_USER (JSON { id, email, name, roles }), GATE_TOKEN (default "test").
import { createServer, request } from "node:http";

const PORT = Number(process.env.GATE_PORT);
const UP = Number(process.env.GATE_UPSTREAM);
const KEY = process.env.PLAN_SERVICE_KEY;
const USER = JSON.parse(process.env.GATE_USER ?? '{"id":"101","email":"me@x.ru","name":"Me","roles":["admin"]}');
const PREFIX = "/api/tools/plan", TOKEN = process.env.GATE_TOKEN || "test";
if (!KEY || !PORT || !UP) { console.error("gate: needs GATE_PORT, GATE_UPSTREAM, PLAN_SERVICE_KEY"); process.exit(2); }

const tab = (path) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>tab</title>
<style>html,body{margin:0;height:100%} iframe{border:0;width:100%;height:100%;display:block}</style></head>
<body><iframe id="t" src="${PREFIX}/ui${path}"></iframe>
<script>
const f = document.getElementById("t");
addEventListener("message", (e) => {
  if (e.origin !== location.origin || e.source !== f.contentWindow) return;
  if (e.data?.type === "tool-token-request") f.contentWindow.postMessage({ type: "tool-token", token: ${JSON.stringify(TOKEN)} }, location.origin);
});
</script></body></html>`;

// The "shell" by the sw-tool-connector v1 contract (docs/embedding.md): an emulator of the host app's tab /tools/plan/<route>:
// the iframe's src is /api/tools/plan/ui<route>, once on mount; hello → context (with shellBase, without it for /bare/plan);
// ready/route.changed → history.replaceState of its own address; popstate → navigate.to; the echo is suppressed by the last route.
// window.__bridge is the message log (in: from the guest, out: to the guest) and go(route), a shell navigation with a history entry (pushState + navigate.to).
const shell = (mount, withBase) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>shell</title>
<style>html,body{margin:0;height:100%} iframe{border:0;width:100%;height:100%;display:block}</style></head>
<body><iframe id="t"></iframe>
<script>
const SB = ${JSON.stringify(mount)}, P = "sw-tool-connector", V = 1, f = document.getElementById("t");
const B = window.__bridge = { in: [], out: [] };
const routeOf = () => (location.pathname.slice(SB.length) || "/") + location.search + location.hash;
let last = routeOf();
const post = (m) => { const msg = { protocol: P, version: V, ...m }; B.out.push(msg); f.contentWindow.postMessage(msg, location.origin); };
const context = () => post({ type: "context", requestId: "ctx-" + Math.random().toString(36).slice(2), context: { workspaceId: 0, sids: "all", locale: "en", theme: "dark"${withBase ? ", shellBase: SB" : ""} } });
const path = (r) => typeof r === "string" && r.startsWith("/") && !r.startsWith("//");
addEventListener("message", (e) => {
  if (e.origin !== location.origin || e.source !== f.contentWindow) return;
  if (e.data?.type === "tool-token-request") { f.contentWindow.postMessage({ type: "tool-token", token: ${JSON.stringify(TOKEN)} }, location.origin); return; }
  const m = e.data;
  if (m?.protocol !== P || m.version !== V) return;
  B.in.push(m);
  if (m.type === "hello") context();
  if ((m.type === "ready" || m.type === "route.changed") && path(m.route) && m.route !== last) { last = m.route; history.replaceState(null, "", SB + m.route); }
});
addEventListener("popstate", () => { const r = routeOf(); if (r === last) return; last = r; post({ type: "navigate.to", route: r }); });
B.go = (r) => { last = r; history.pushState(null, "", SB + r); post({ type: "navigate.to", route: r }); };
f.src = ${JSON.stringify(PREFIX)} + "/ui" + last;
</script></body></html>`;

createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    for (const [mount, withBase] of [["/tools/plan", true], ["/bare/plan", false]])
        if (url.pathname === mount || url.pathname.startsWith(mount + "/")) { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(shell(mount, withBase)); }
    if (url.pathname === "/") {
        const path = url.searchParams.get("path") ?? "/";
        if (!/^\/[\w\-/.%~]*(\?[\w\-.%~=&]*)?$/.test(path)) { res.writeHead(400).end(); return; }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(tab(path));
    }
    if (!req.url.startsWith(PREFIX + "/")) { res.writeHead(404).end(); return; }
    const headers = { ...req.headers }; if (req.headers.authorization && req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end(); return; }
    for (const h of Object.keys(headers)) if (h.startsWith("x-acting-") || h === "x-service-key" || h === "authorization" || h === "host") delete headers[h];
    Object.assign(headers, {
        // x-tools-base as in production: the proxy strips /api before the gateway, and the gateway sends the prefix without it; the page must not depend on it
        "x-service-key": KEY, "x-tools-base": PREFIX.replace(/^\/api/, ""),
        "x-acting-user-id": String(USER.id), "x-acting-user-email": USER.email ?? "",
        "x-acting-user-name": encodeURIComponent(USER.name ?? ""), "x-acting-roles": (USER.roles ?? []).join(","),
    });
    const up = request({ host: "127.0.0.1", port: UP, method: req.method, path: req.url.slice(PREFIX.length), headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on("error", () => { res.writeHead(502).end("upstream"); });
    req.pipe(up);
}).listen(PORT, "127.0.0.1", () => console.log(`gate: http://127.0.0.1:${PORT}/ → :${UP}`));
