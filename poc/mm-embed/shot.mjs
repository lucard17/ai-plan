// Drive a real Chrome over CDP (no deps; Node's global WebSocket): log in, open plan in Mattermost, screenshot, probe.
// Usage: node shot.mjs <cookiejar> <step...>   steps: full | rhs | dark | light
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
const B = `http://127.0.0.1:${process.env.AIPLAN_POC_PORT || 8077}`;
const [jar, ...steps] = process.argv.slice(2);
const port = 9333, prof = mkdtempSync("/tmp/aiplan-chrome-");
const chrome = spawn("google-chrome", ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, "--no-first-run",
  "--no-proxy-server", "--window-size=1600,1000", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0; const pend = new Map();
for (let i = 0; i < 50; i++) { try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const pg = l.find((t) => t.type === "page"); if (pg) { ws = new WebSocket(pg.webSocketDebuggerUrl); break; } } catch {} await sleep(200); }
await new Promise((r) => ws.addEventListener("open", r));
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
const shot = async (name) => { const r = await cdp("Page.captureScreenshot", { format: "png" }); writeFileSync(`shots/${name}.png`, Buffer.from(r.result.data, "base64")); console.log(`shot shots/${name}.png`); };
await cdp("Page.enable"); await cdp("Network.enable");
for (const line of readFileSync(jar, "utf8").split("\n")) { const f = line.replace(/^#HttpOnly_/, "").split("\t"); if (f.length === 7) await cdp("Network.setCookie", { name: f[5], value: f[6], url: B, httpOnly: line.startsWith("#HttpOnly_") }); }
const go = async (u, wait = 6000) => { await cdp("Page.navigate", { url: B + u }); await sleep(2500);
  if (await ev(`(() => { const a = [...document.querySelectorAll('a,button')].find(x => /View in Browser|в браузере/.test(x.innerText)); a && a.click(); return !!a; })()`)) await sleep(1500);
  await sleep(wait); };
const probe = `(() => { const f = document.querySelector('iframe[title=plan]'); const d = f && f.contentDocument; if (!d) return {frame: !!f};
  const pg = d.querySelector('.pg'); const cs = pg && getComputedStyle(pg); const r = f.getBoundingClientRect();
  return { frame: [Math.round(r.width), Math.round(r.height)], title: d.title, pg: !!pg, bars: d.querySelectorAll('svg rect, .bar, [data-key]').length,
    text: (d.body.innerText || '').slice(0, 160).replace(/\\s+/g, ' '), vars: cs && ['--bg','--text','--hi'].map((k) => cs.getPropertyValue(k).trim()),
    bodyBg: getComputedStyle(d.body).backgroundColor, who: document.getElementById('ai-plan-whoami')?.innerText, url: location.pathname }; })()`;
const theme = async (t) => { const st = await ev(`fetch('/api/v4/users/me', {headers:{'X-Requested-With':'XMLHttpRequest'}}).then(r=>r.json()).then(me => fetch('/api/v4/users/'+me.id+'/preferences', {method:'PUT', headers:{'X-Requested-With':'XMLHttpRequest','X-CSRF-Token': document.cookie.match(/MMCSRF=([^;]+)/)?.[1]||''}, body: JSON.stringify([{user_id: me.id, category:'theme', name:'', value: JSON.stringify(${JSON.stringify(t)})}])})).then(r=>r.status)`); await sleep(2500);
  console.log("theme PUT", st, "parent --center-channel-bg =", await ev(`getComputedStyle(document.documentElement).getPropertyValue('--center-channel-bg')`)); };
const ONYX = { type: "Onyx", sidebarBg: "#121317", sidebarText: "#e3e4e8", sidebarUnreadText: "#ffffff", sidebarTextHoverBg: "#25262a", sidebarTextActiveBorder: "#4a7ce8", sidebarTextActiveColor: "#e3e4e8", sidebarHeaderBg: "#2a2d31", sidebarHeaderTextColor: "#e3e4e8", sidebarTeamBarBg: "#0b0c0f", onlineIndicator: "#3db887", awayIndicator: "#f5ab00", dndIndicator: "#d24b4e", mentionBg: "#ffffff", mentionBj: "#ffffff", mentionColor: "#1c58d9", centerChannelBg: "#191b1f", centerChannelColor: "#e3e4e8", newMessageSeparator: "#1592e0", linkColor: "#5d89ea", buttonBg: "#4a7ce8", buttonColor: "#ffffff", errorTextColor: "#da6c6e", mentionHighlightBg: "#0d6e6e", mentionHighlightLink: "#a4f4f4", codeTheme: "monokai" };
const DENIM = { type: "Denim", sidebarBg: "#1e325c", sidebarText: "#ffffff", sidebarUnreadText: "#ffffff", sidebarTextHoverBg: "#28427b", sidebarTextActiveBorder: "#5d89ea", sidebarTextActiveColor: "#ffffff", sidebarHeaderBg: "#192a4d", sidebarHeaderTextColor: "#ffffff", sidebarTeamBarBg: "#14213e", onlineIndicator: "#3db887", awayIndicator: "#ffbc1f", dndIndicator: "#d24b4e", mentionBg: "#ffffff", mentionBj: "#ffffff", mentionColor: "#1e325c", centerChannelBg: "#ffffff", centerChannelColor: "#3f4350", newMessageSeparator: "#cc8f00", linkColor: "#386fe5", buttonBg: "#1c58d9", buttonColor: "#ffffff", errorTextColor: "#d24b4e", mentionHighlightBg: "#ffd470", mentionHighlightLink: "#1b1d22", codeTheme: "github" };
for (const s of steps) {
  if (s.startsWith("eval:")) { await go("/plan/p/example", 8000); console.log("eval", JSON.stringify(await ev(s.slice(5)))); }
  if (s === "full") { await go("/plan/p/example", 8000); console.log("full", JSON.stringify(await ev(probe))); await shot("full"); }
  if (s === "dark") { await theme(ONYX); console.log("dark", JSON.stringify(await ev(probe))); await shot("full-dark"); }
  if (s === "light") { await theme(DENIM); console.log("light", JSON.stringify(await ev(probe))); await shot("full-light"); }
  if (s === "rhs") { await go("/poc/channels/town-square", 7000);
    const btns = await ev(`[...document.querySelectorAll('button, [role=button], .app-bar__icon')].map(b => (b.getAttribute('aria-label')||'') + '|' + (b.id||'')).filter(x => /plan/i.test(x))`);
    console.log("buttons", JSON.stringify(btns));
    await ev(`(() => { const b = [...document.querySelectorAll('.app-bar__icon')].find(b => /ai-plan/i.test(b.id||'')); b && b.click(); return !!b; })()`);
    await sleep(5000); console.log("rhs", JSON.stringify(await ev(probe))); await shot("rhs"); }
  if (s === "dump") { await go("/poc/channels/town-square", 7000);
    console.log(JSON.stringify(await ev(`[...document.querySelectorAll('.app-bar *[aria-label], .app-bar button, .app-bar__icon, #channel-header button, .channel-header button')].map(b => b.className + '|' + (b.getAttribute('aria-label')||'') + '|' + (b.id||'')).slice(0,40)`))); await shot("channel"); }
  if (s === "prefs") { await go("/plan/p/example", 6000);   // Settings → Plugin preferences → aiplan, from plan's own gear
    await ev(`document.querySelector('button[aria-label=Settings]')?.click()`); await sleep(2000);
    console.log("tabs", JSON.stringify(await ev(`[...document.querySelectorAll('[role=tab]')].map(t => t.innerText.trim()).filter(Boolean)`)));
    await ev(`[...document.querySelectorAll('[role=tab]')].find(t => /aiplan/.test(t.innerText))?.click()`); await sleep(2500);
    console.log("who", JSON.stringify(await ev(`document.getElementById('ai-plan-who')?.innerText`)));
    await ev(`document.getElementById('ai-plan-cli-new')?.click()`); await sleep(1500);
    console.log("env", JSON.stringify(await ev(`(document.getElementById('ai-plan-cli-env')?.innerText || '').replace(/aiplan-cli\\.\\S+/, 'aiplan-cli.…')`)));
    await shot("prefs"); }
  if (s === "prefs-theme") { await go("/plan/p/example", 6000);   // the theme choice: aiplan's own, then back to Mattermost's
    const put = (name, v) => ev(`fetch('/api/v4/users/me', {headers:{'X-Requested-With':'XMLHttpRequest'}}).then(r=>r.json()).then(me => fetch('/api/v4/users/'+me.id+'/preferences', {method:'PUT', headers:{'X-Requested-With':'XMLHttpRequest','X-CSRF-Token': document.cookie.match(/MMCSRF=([^;]+)/)?.[1]||''}, body: JSON.stringify([{user_id: me.id, category:'pp_ai-plan', name:'${name}', value:'${v}'}])})).then(r=>r.status)`);
    console.log("put plan", await put("theme", "plan")); await sleep(2500); console.log("own", JSON.stringify(await ev(probe))); await shot("prefs-own");
    console.log("put mm", await put("theme", "mattermost")); await sleep(2500); console.log("mm", JSON.stringify(await ev(probe)));
    await ev(`window.__mark = 1; document.querySelector('iframe[title=plan]').contentWindow.__mark = 1`);
    console.log("put ru", await put("language", "ru")); await sleep(4000);
    console.log("ru", JSON.stringify(await ev(`(() => { const w = document.querySelector('iframe[title=plan]').contentWindow; return {reloaded: w.__mark === undefined, lang: w.document.documentElement.lang}; })()`)));
    await put("language", "mattermost"); }
  if (s === "menu") { await go("/poc/channels/town-square", 6000); await shot("channel"); }
}
ws.close(); chrome.kill(); process.exit(0);
