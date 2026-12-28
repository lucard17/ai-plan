// Checks of aiplan serve pages in headless Chrome over the DevTools protocol (no dependencies: WebSocket is built into Node ≥ 22).
// Called from plan.test.sh (lives in test/lib/, test-only, never embedded in the page); prints "ok …" / "FAIL …" lines, exit code 1 on any FAIL.
//
//   node browser.mjs <base> pages <path>…                   no page errors, the page is drawn (.pg)
//   node browser.mjs <base> live <path#key> <marker> <command> the panel for #key is open; while the data is the same it is not
//                                                                redrawn; after a write (command) it is redrawn, the panel
//                                                                is open on the same stage, the marker is in the journal, the scroll stays in place
//   node browser.mjs <base> frame <path#key> <plan> <all tracks, comma-separated>  frame: panel widths, docked/overlay, Esc, plan search
//   node browser.mjs <base> shell <path under /ui>…           the shared service's shell in the iframe of the gateway stub (gate.mjs): token over
//                                                                postMessage, the page is drawn without errors, internal links are under the prefix
//   node browser.mjs <base> sharepage <token> <draft> <source> <key> [<owner's draft name>]  a shared draft (/tools/plan/s/<token>#key) in the
//                                                                gateway's shell: the read-only banner, the Gantt, the panel without write controls
//   node browser.mjs <base> sync <plan> <key> <other plan>  the host bridge with the shell (gate.mjs /tools/plan): direct open with #key,
//                                                                navigation inside changes the shell's address without a history entry, navigate.to and the shell's
//                                                                "back", the echo is bounded, a foreign origin is ignored, "⧉ link" is the shell's address;
//                                                                moves inside (links, plan switch, feed and question filters, navigate.to,
//                                                                /s/<uuid>) are soft: the same document (performance.timeOrigin), the screen does not go blank,
//                                                                route.changed with the new route; an unknown route is a new document
//   node browser.mjs <base> author <path#key> <text>…    in the journal of the open stage panel, entries are signed with the author; each text is at some entry
//   node browser.mjs <base> feed <path>                    Feed: rows with the author; the "via: agents" filter goes to ?via=agent, agents only;
//                                                                "author" and "reset"; the Feed badge in the section rail
//   node browser.mjs <base> feedpark <path>                parked in Feed: rows "⏸ parked" / "▶ unparked" with the author, "back on dates" on an event,
//                                                                the filter "kind: parked/unparked" is in the address, only such rows
//   node browser.mjs <base> done <path>                    Done: log entries are folded; "+N log entries" unfolds N rows and folds back; "log entries unfolded";
//                                                                the "via" filter is in the address
//   node browser.mjs <base> areas <path> <area> <plan>  Areas: the plan is in its area's group, the rest in "other"; the area line in the "⋯" menu
//   node browser.mjs <base> areaview <path> <area> <plan>  the area screen (plan-area-view): the "Areas" heading of a named area is a link to
//                                                                /all?area=<area>; the screen has only the area's plans as groups, the title
//                                                                "Area: <area>", the heading is highlighted, no "Show together" and no ↑↓; the
//                                                                plan menu's area line links to the same screen; a direct link opens it; an
//                                                                unknown area is an empty canvas with the title; "Views" saves the address
//   node browser.mjs <base> uicopy <path> <plan>       the plan's uid and its permanent link next to the title: "⧉ id" copies the uid, "⧉ link"
//                                                                copies <origin>/s/<uid> (the link leads to the plan), "✓ copied" at the button;
//                                                                "All plans" has no plan id row or copy buttons
//   node browser.mjs <base> botlead <path> <key>        a bot's lead: "<bot>, lead <person>" in the People section, the "who" picker and the Feed's
//                                                                author picker (as the author line names it); the bot's journal entry carries the lead,
//                                                                a person's entry does not
//   node browser.mjs <base> sideload <path> <person>   the cross-plan parts (plan-view-light): the first draw names people from the boot
//                                                                copy; the view is polled, the side endpoints only on the cadence (every sixth
//                                                                poll); the view answer has no people/plans/loadAll, the endpoints answer
//   node browser.mjs <base> promises <path> <plain key> <late key>  promises (009) on the page: the stage panel's "promised … · N h"
//                                                                line (the late part — red), the tick at the promised moment on the
//                                                                Gantt row, the plan promise and the effort sums in the header, the
//                                                                plan-level row on /hanging (the plan title — a link to the plan page)
//   node browser.mjs <base> accept <path> <reported key> <accepted key> <rejected key>  acceptance (010) on the page: a reported
//                                                                stage — the amber status "reported · waits for a check" in the panel
//                                                                and the "check <kind> · checker <name>" line, the amber outline and
//                                                                the "?" mark on its Gantt row, the hanging row of kind "check" since
//                                                                the report; an accepted one — the journal's "accepted by <who>" with
//                                                                the evidence (a URL — a link); a rejected one — the panel's rejected
//                                                                line with the reason. Checks are named "accept: …"
//   node browser.mjs <base> md <path#key> <key without diagrams>  markdown description: heading, table, code; XSS does not pass; repo!N is a link,
//                                                                inside `code` it is not; mermaid → svg, a broken diagram → source; without diagrams mermaid is not
//                                                                loaded; reopening and switching the stage during loading make no duplicates
//   node browser.mjs <base> flow <path[#key]> <plan> <inputs> <outputs> [stage]  inputs/outputs as lists (comma-separated keys, "" is empty);
//                                                                a click on a row opens that stage in the panel, "back"/"forward" go step by step; without #key
//                                                                "All plans", the first stage opens with a click on the row [stage]
//   node browser.mjs <base> flowhidden <path?who=…#key> <input>  an input hidden by a filter: opens, the filter is lifted with a note; no stage gives a note
//   node browser.mjs <base> md <path#key> <without diagrams> <other diagram>  (the third argument is a stage with its own diagram, to check the race)
//   node browser.mjs <base> cross <plan> <key> <input plan/key> <goal plan> <goal key> [unavailable]  dependencies between plans (§5d):
//                                                                the stage has a ghost bar of the input from another plan with an arrow and a link; in the
//                                                                panel's inputs, a row marked with the plan (a link to its plan, hover
//                                                                highlights the bar); in the goal card, an output into the dependent plan; [unavailable] is the
//                                                                key of a stage whose input is "unavailable" (no link)
//   node browser.mjs <base> crossparked <plan> <key> <input plan/key>  a parked input from another plan: a ghost without a bar, with a label
//   node browser.mjs <base> order <path> <comma-separated keys>    Gantt stage rows top to bottom are exactly these (row order: an input above the one waiting)
//   node browser.mjs <base> noest <path#key> <key with baseline>  a stage without an estimate (#key): one actual bar without a baseline shadow, the panel shows
//                                                                neither an estimate nor a baseline; <key with baseline> has the baseline shadow (selector control)
//   node browser.mjs <base> wide <path#key>               stage panel width: plan.panelWidth, limits, handle, double click, resize;
//                                                                full-screen mode: ⛶ and Esc
//   node browser.mjs file:// build <file.html#key>         aiplan build file: markdown description with inlined libraries, a diagram as source
//   node browser.mjs <base> mdall <plan> <closed plan>   markdown outside the panel: the plan description and close reason are block (heading,
//                                                                table, mermaid); Hanging, Done, Feed, the Gantt tooltip are inline
//                                                                (bold, code, links, <plan>/<key>; block markup as text); XSS; truncation; 500 lines
//   node browser.mjs file:// mdbuild <file.html>            aiplan build file: plan description in markdown, a diagram as source
//   node browser.mjs <base> shot <path> <width> <height> <file.png>   screenshot (SHOT_JS is an expression run before the shot)
//   node browser.mjs <base> now <path#key> <current> <from history> <path#key2> <question id> <text in Hanging>   "remaining" of a stage:
//                                                                the panel has a "Remaining" block (current, history folded and unfolds), the row's
//                                                                label and the Gantt tooltip; <key2> "held by" is a link to the question (following it opens
//                                                                the Questions window, its card); Hanging has a "remaining" row
//   node browser.mjs <base> cutlint <path#started> <input key> <input title>  "cut" (plan-cut-lint): the bar of a started stage
//                                                                waiting for a later input has class cut, the input has no cut; the Gantt tooltip has
//                                                                the line "cut: waits for <input> (forecast dd.mm)"; the panel has a "cut:" block with a link
//                                                                to the input, a click opens the input's panel; a harmful input title is text, __xss is not set;
//                                                                no page errors and no CSP violations. Checks are named "cutlint ui: …"
//   node browser.mjs <base> progstate <plan> <critical titles, "|"-separated> <in-progress key> <remaining text> <pilot id> <question id> <incidental count>
//                                                                "program state" in the "about the plan" box: the critical path in date order,
//                                                                the in-progress stage with its remaining and the overdue mark, the open pilot and question
//                                                                with their links, incidental folded and capped (8 + "and more"); a harmful title is
//                                                                text; a click on a stage link opens it in the panel; "All plans" summary has no section
//   node browser.mjs <base> hangwho <key A> <name A> <key B> <name B>
//                                                                "Hanging": the "who" column (the assignee by name, "—" without one),
//                                                                the ?who= filter keeps one person's rows and lives in the address; an unknown
//                                                                or malformed key is dropped; a harmful name is text. Checks "hangwho ui: …"
//   node browser.mjs <base> zoom <plan> <key started today> <one-day critical key>   Gantt zoom day · week · month: header and bars, the today line
//                                                                by the formula, a bar at least 4 px with the mark past its end, widths scale with the day width;
//                                                                ?zoom=bogus → day, dropped from the address; the choice in the address and the browser; "All
//                                                                plans" and the stage panel at each zoom; no page errors. Checks are named "zoom ui: …"
//   node browser.mjs <base> agent <path#key> <agent text> <key without agent>   the stage's agent: an "agent" line in the panel (as text) and in the
//                                                                Gantt tooltip; a stage without an agent has none
//   node browser.mjs <base> pilots <open> <overdue> <closed extended> <path#stage of open> <uuid of closed>
//                                                                [<path#stage with rollout> [<path#stage with a harmful rollout unit>]]   the Pilots window:
//                                                                tabs "Open" / "Closed", cards with write forms (loopback token),
//                                                                harmful markup in the title
//                                                                did not run, the overdue one is highlighted; the extended one has an outcome and a link to the next;
//                                                                Hanging has pilot rows, the nearest check on top; the stage panel has pilots as links
//                                                                into the window, a "pilot" badge on the Gantt row; /s/<uuid> is the card on its own tab;
//                                                                rollout in waves (19.11): panel/Gantt/Hanging with the total reach, a bar and
//                                                                "wave k of n", another unit is named, a harmful unit is text;
//                                                                plan sheet: a plain click on a stage link in a card opens the stage panel in this same
//                                                                window (description, a link inside the panel opens the same panel, ✕/Esc closes; href and
//                                                                Ctrl-click still go to the Gantt); needs descriptions of stages pi/b (link pi/a, harmful)
//   node browser.mjs <base> pilot-ops <overdue id> <paused id> <path#stage> <port without token>
//                                                                the Pilots window on the loopback page (plan-pilot-ops), drawing: buttons by can
//                                                                (check, pause, resume, reschedule, edit, accept/roll back/extend),
//                                                                the overdue one is marked; a pilot paused from the cli shows "paused: …" with class paused in
//                                                                the card, Hanging, the panel and the Gantt (tooltip and badge) instead of overdue,
//                                                                a harmful reason is text; a page without a token has cards without buttons and fields.
//                                                                Loopback serve has no routes for pilot writes; the write flow is in the gateway
//                                                                shell, mode pilotopsflow below. All checks are named "pilot-ops page: …"
//   node browser.mjs <base> pilotopsflow <path> <pause id> <to close id> <paused id> <with threshold id>
//                                                                the full write flow of pilots from the page in the gateway shell (gate.mjs) on
//                                                                behalf of the plan owner: pause with a harmful reason (as text), resume with
//                                                                a date, edit "where", a check with reach k/n and metrics by thresholds,
//                                                                accept and reopen with a link to the continuation and following it.
//                                                                Checks have the same prefix "pilot-ops page: (shell)"
//   node browser.mjs <base> pilotopsrights <path> <open id> <closed id>   rights in the gateway shell (gate.mjs): without rights on the outcome
//                                                                "check/pause/reschedule" are there, "accept/roll back/extend/edit/reopen" are not;
//                                                                a pause from the window goes through the gateway; a closed one has no buttons
//   node browser.mjs <base> goals <G-under> <G-over> <G-overspan> <G-behind> <G-on-track> <G-reached> <G-paused> <G-cancelled> <path#stage>
//                                                                the Goals window on the loopback page (plan-outcomes, group 3; goal states): tabs
//                                                                "Set" / "Paused" / "Reached" / "Cancelled", a card with a bar
//                                                                baseline→now→goal (width clamped to 0…100, the number is the real pct), "no measurement
//                                                                N d", "behind" / "on track" with a due date (not for a paused one), a sparkline of measurements,
//                                                                buttons by can (reach only for one that got there), a harmful title is text; a link
//                                                                to a stage: a click opens the stage panel in this same window (href still goes to the plan,
//                                                                Esc closes); reached/cancelled have only "reopen", paused has
//                                                                "back to work". Checks are named "goals ui: …" and "goal states: …"
//   node browser.mjs <base> goalsflow <path> <G-with value> <G-with share> <G-to reach>   the full write flow of goals from the page in the gateway
//                                                                shell (gate.mjs) on behalf of the owner: a measurement as a number and as a share updates pct on
//                                                                the card, an edit of the measure with a harmful title is text in "edit …", pause →
//                                                                "Paused" → unpause, reach → "Reached" → reopen from the window,
//                                                                link and unlink a stage. Checks are named "goals ui: (shell) …" and
//                                                                "goal states: (shell) …"
//   node browser.mjs <base> goalsrights <path> <G-set> <G-cancelled, someone else's>   rights on goals in the gateway shell: a non-owner has
//                                                                "measure/link/unlink", no "edit/pause/cancel/reach/reopen";
//                                                                a measurement goes through the gateway; a cancelled one of someone else without rights has no buttons.
//                                                                Checks are named "goals ui: (shell) …"
//   node browser.mjs <base> goalunits <G-units> <G-numeric>   a goal that is a list of units in the Goals window on the loopback page
//                                                                (plan-goal-units gr. 2): "remaining N" with todo units (key as code,
//                                                                title, stage as a link: a click opens the stage panel in this same window;
//                                                                without a stage, a highlighted "no stage"), folded "done K" and
//                                                                "skipped S" (reason and date), the line "change in a day" (+done ·
//                                                                −returned · +new · −gone) with keys in details; a numeric goal has
//                                                                no unit blocks; the owner has "skip" forms at each
//                                                                todo unit; a harmful unit title is text.
//                                                                Checks are named "goal units ui: …"
//   node browser.mjs <base> goalunitsflow <path> <G-units>   skipping units from the window in the gateway shell (gate.mjs) on behalf of
//                                                                the owner: without a reason, an error at the card; with a harmful reason,
//                                                                "remaining" is smaller, the unit is in "skipped" (reason as text),
//                                                                "return" puts it back into "remaining".
//                                                                Checks are named "goal units ui: (shell) …"
//   node browser.mjs <base> goalunitsrights <path> <G-units>  rights on units in the gateway shell: a non-owner sees the "remaining"
//                                                                list, but there is no "skip"/"return".
//                                                                Checks are named "goal units ui: (shell) …"
//   node browser.mjs <base> boards <path of a board>       "Boards" on the loopback page (ui/boards.js): /boards, the board's columns, ranks, WIP,
//                                                                overdue, labels; Alt+arrows (the same place writes no mark), drag and drop, "+", the side
//                                                                panel (edit, comment, a stage link and unlink, a refusal), Esc and the focus, filters;
//                                                                column editing ("⋯": rename, WIP, ←/→, remove and its refusal; "+ column"); harmful text is text
//   node browser.mjs <base> boardsdev <path> <board address>  the board for a card writer without the "board" role (PLAN_ACTOR, DEV): no column
//                                                                tools; a column write by hand is refused by the server. Checks "boards ui (DEV): …"
//   node browser.mjs <base> boardsshell <path of a board>  the same board in the gateway shell (gate.mjs): a move through the gateway, the panel
//                                                                reads through PLAN_GET, links under the prefix. Checks are named "boards ui: …"
//   node browser.mjs <base> boardsru <path of a board> <K-n> <plan/key>  the card panel on a Russian page (PLAN_LANG=ru): the stage field's
//                                                                label, a link to the stage from the panel, "этап: <plan>/<key>". Checks "boards ui (ru): …"
//   node browser.mjs <base> csp <clean|blocked|exec> <path>…harmful markdown (md-csp.md) on the pages: requests are intercepted (Fetch), none
//                                                                goes out; javascript: links are clicked. clean: XSS did not run, zero CSP
//                                                                violations; blocked (a copy without DOMPurify): did not run, CSP refused (script-src
//                                                                violations present); exec (a copy without DOMPurify and without CSP): ran, so the probe
//                                                                catches execution and a green blocked proves something
//   node browser.mjs <base> link <path#key> <expected path#key>   "⧉ link" of the stage panel is /s/<uuid>; following it leads to the stage
//                                                                (after a rename, to the current address), the panel is open
//   node browser.mjs <base> shelllink <uuid> <expected path#key>  shell: /ui/s/<uuid> in the iframe of the gateway stub goes, by token, to
//                                                                the stage page under the prefix, the panel is open
//   node browser.mjs <base> qparts <path> <id with 3 parts> <path#stage>   a multi-part question: parts, notes and recommendations;
//                                                                parts 1 (option) and 3 (text) in one write, "answered 2 of 3", the stage waits;
//                                                                part 2 closes the question, the card goes to "Answered and dropped"; XSS as text
//   node browser.mjs <base> questions <path> <id with options> <id for own text> [<id without rights>] [shell]   the Questions window: drawn
//                                                                without errors and CSP violations; the question text is markdown, harmful markup did not run; an answer
//                                                                with an option button and with own text arrives (the card is "answered" after
//                                                                a refresh); <id without rights> has no write buttons; shell runs in the iframe of the gateway stub.
//                                                                Tabs "Open (N)" / "Answered and dropped (M)"; an answered one stays on the
//                                                                tab; "change answer" with own text (harmful markup did not run, the previous one is
//                                                                visible) and "reopen" from the window; dropped=<id> is a dropped one on ?state=done: only
//                                                                "reopen", reopening from the window
//   node browser.mjs <base> qfocus <path#q-id> <another id> [<answered id>] [<absent id>]   a link to a question: the card is marked .tgt
//                                                                (not :target), focused and in view; a step to another question moves the focus; a link to
//                                                                an answered one opens the "Answered and dropped" tab; a link to a question
//                                                                not in the list gets a line saying so
//   node browser.mjs <base> qanswer <path> <id> <another id> <old body file>   an answer from the page: "recorded: …" at once and no answer
//                                                                controls while the view is stale; with the GET /api/questions failing (503, by CDP Fetch)
//                                                                the confirmation stays, the note names the failure, the read repeats and the fresh
//                                                                view shows the answer — one POST; a poll in flight that answers with the old
//                                                                list body (the file) is dropped and the fresh read follows at once (the page's
//                                                                poll period is long, so a pass cannot come from the next period)
//   node browser.mjs <base> me <path> anon | <id to me> <my id to another> <plan/key of my stage> [shell]   "For me" (ui/me.js), the first page:
//                                                                anon — a note and the link to Hanging; otherwise the question card with option buttons,
//                                                                my question without an answer, my stage under "In progress", harmful markup is text;
//                                                                an answer by an option leaves the list; "Hanging for everyone" opens the full Hanging
//
// A page error is an exception (Runtime.exceptionThrown) or console.error; it also catches what the page would swallow in catch.
// The browser is $CHROME or google-chrome; page polling is sped up by the parameter ?poll=<ms>.
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [base, mode, ...args] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
const ok = (m) => console.log(`ok   ${m}`);
const bad = (m) => { console.log(`FAIL ${m}`); failed = true; };

const dir = mkdtempSync(join(tmpdir(), "plan-chrome-"));
// in a CI container it runs as root: the Chrome sandbox does not start under root; /dev/shm is small there
const rootFlags = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
const chrome = spawn(process.env.CHROME ?? "google-chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run",
    "--no-default-browser-check", "--disable-gpu", "--disable-extensions", "--disable-dev-shm-usage", ...rootFlags, "--window-size=1440,900", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error(`the browser did not answer: ${buf.slice(-400)}`)), 15000);
    chrome.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); res(m[1]); } });
    chrome.on("exit", (c) => rej(new Error(`the browser exited (${c}): ${buf.slice(-400)}`)));
});
const done = (code) => { try { chrome.kill("SIGKILL"); } catch {} setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} process.exit(code); }, 300); };

// one tab session: browser → Target.createTarget → attach (flatten)
const ws = new WebSocket(wsUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const waiters = new Map(), listeners = [];
ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiters.has(msg.id)) { const w = waiters.get(msg.id); waiters.delete(msg.id); msg.error ? w.rej(new Error(msg.error.message)) : w.res(msg.result); }
    else for (const l of listeners) l(msg);
};
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; waiters.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const page = (method, params) => send(method, params, sessionId);
const errors = [];
listeners.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Runtime.exceptionThrown") { const d = m.params.exceptionDetails; errors.push(d.exception?.description ?? d.text); }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
});
await page("Runtime.enable"); await page("Page.enable");
// a CSP violation is a page error in any mode: the handler is set in every document (and in the shell's iframe) before its scripts;
// window.__cspv holds all violations (for the csp mode). The exception is a report on harmful markup of the test data (the sample 'report-sample'
// carries a fixture marker: __xss, alert(, evil): DOMPurify parses it in an inert document, the browser reports
// on the handler without running anything; execution is caught by window.__xss
await page("Page.addScriptToEvaluateOnNewDocument", { source: `addEventListener("securitypolicyviolation", (e) => {
    const v = { dir: e.effectiveDirective || e.violatedDirective, uri: String(e.blockedURI).slice(0, 120), sample: String(e.sample ?? "").slice(0, 80),
        at: String(e.sourceFile).split("/").pop() + ":" + e.lineNumber + ":" + e.columnNumber };
    v.fixture = /__xss|alert\\(|evil/.test(v.sample);
    (window.__cspv ??= []).push(v); if (!v.fixture) console.error("CSP: " + v.dir + " " + v.uri + " " + v.sample + " @" + v.at); }, true);` });
const evalJs = async (expr) => { const r = await page("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
const until = async (expr, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr).catch(() => false)) return true; await sleep(100); } return false; };
// about:blank first: going to the same path with a different #key is a navigation inside the document, the page would not reload
const go = async (path) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: base + path }); await until("document.readyState === 'complete'", 10000); await until("!!document.querySelector('.pg')", 3000); await sleep(400); };
const size = (w, h) => page("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });

try {
    await size(1440, 900);
    // probe is only the start and the CDP session: plan.test.sh uses it to check that the browser really starts. In sandboxes
    // the binary is found but Chrome crashes on start (read-only HOME, seccomp); this must give an honest SKIP,
    // not a flood of FAIL: have_browser=1 on a dead browser also misleads data expectations that depend on page actions
    if (mode === "probe") ok(`browser: ${(await send("Browser.getVersion")).product} starts`);
    else if (mode === "pages") {
        const v = await send("Browser.getVersion");
        ok(`browser: ${v.product} (${process.env.CHROME ?? "google-chrome"})`);
        for (const p of args) {
            await go(p);
            // drawn: the frame with the section rail and the work area
            const drawn = await evalJs("!!document.querySelector('.pg .rail .ri') && !!document.querySelector('.pg .wk')");
            if (errors.length) bad(`browser ${p}: page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`);
            else if (!drawn) bad(`browser ${p}: the page is not drawn`);
            else ok(`browser ${p}: no errors`);
            // milestone: the chip in the Gantt header is "milestone dd.mm" (not "goal …")
            if (p.startsWith("/p/")) {
                const g = await evalJs("document.querySelector('.pg .goal')?.textContent ?? ''");
                g.startsWith("milestone ") ? ok(`browser ${p}: milestone in the header — ${g}`) : bad(`browser ${p}: the header has no "milestone …" — ${JSON.stringify(g)}`);
            }
        }
        // a stage by #key: the panel is open
        const withKey = args.find((p) => p.includes("#"));
        if (withKey) { await go(withKey); (await evalJs("!!document.querySelector('.side.open h2')")) ? ok(`browser ${withKey}: the stage panel is open`) : bad(`browser ${withKey}: the panel did not open`); }
    } else if (mode === "live") {
        const [path, marker, cmd] = args;
        const sep = path.includes("?") ? "&" : "?";
        const [p0, hash] = path.split("#");
        await go(`${p0}${sep}poll=500#${hash}`);
        const title = await evalJs("document.querySelector('.side.open h2')?.textContent ?? ''");
        title ? ok("live: the panel opened by #key") : bad("live: the panel did not open by #key");
        // scroll before the write: as far as the canvas allows (a small plan may not scroll vertically)
        const sc = await evalJs("(() => { const f = document.querySelector('.frame'); f.scrollTop = 37; f.scrollLeft = 41; return { top: f.scrollTop, left: f.scrollLeft }; })()");
        // filter: hide the last track in the "tracks" dropdown; the dropdown stays open, the filter is in the address
        const flt = await evalJs(`(() => { const b = document.querySelector('.ctl .popw .tb'); if (!b) return null; b.click();
            const cbs = [...document.querySelectorAll('.pop .tl input')]; cbs.at(-1)?.click(); return location.search; })()`);
        // hover over another stage (not the open one)
        const hov = await evalJs(`(() => { const r = [...document.querySelectorAll('.lrow[data-key]')].find((x) => !x.classList.contains('sel')); r?.dispatchEvent(new MouseEvent('mouseenter')); return r?.dataset.key ?? null; })()`);
        await sleep(1500);
        const d0 = await evalJs("document.documentElement.dataset.draws");
        d0 === "1" ? ok("live: not redrawn without data changes") : bad(`live: redraws without changes — ${d0}`);
        execSync(cmd, { stdio: "ignore", shell: "/bin/bash" });
        (await until("document.documentElement.dataset.draws === '2'", 5000)) ? ok("live: the page refreshed after the write") : bad("live: the page did not refresh after the write");
        const after = await evalJs(`(() => { const s = document.querySelector('.side.open'); const f = document.querySelector('.frame');
            return { sw: f?.scrollWidth, cw: f?.clientWidth, search: location.search, pop: !!document.querySelector('.pop .tl'), off: [...document.querySelectorAll('.pop .tl input')].filter((x) => !x.checked).length,
                hover: document.querySelector('.lrow.self')?.dataset.key ?? null, open: !!s, title: s?.querySelector('h2')?.textContent, has: !!s && s.textContent.includes(${JSON.stringify(marker)}), top: f?.scrollTop, left: f?.scrollLeft }; })()`);
        after.open && after.title === title ? ok("live: the stage panel survived the refresh") : bad(`live: the panel after the refresh — ${JSON.stringify(after)}`);
        after.has ? ok("live: the panel has the new data") : bad("live: the panel has the old data (no marker)");
        after.top === sc.top && after.left === sc.left && sc.left > 0 ? ok("live: the scroll stays in place") : bad(`live: the scroll moved — was ${sc.top}/${sc.left}, now ${after.top}/${after.left} ${after.sw}/${after.cw}`);
        flt?.includes("hide=") && after.search === flt && after.pop && after.off === 1 ? ok("live: the filter and the open dropdown stay in place") : bad(`live: the filter moved — was ${flt}, now ${JSON.stringify({ search: after.search, pop: after.pop, off: after.off })}`);
        hov && after.hover === hov ? ok("live: the hover stays in place") : bad(`live: the hover moved — was ${hov}, now ${after.hover}`);
        errors.length ? bad(`live: page error — ${errors[0].split("\n")[0]}`) : ok("live: no page errors");
    } else if (mode === "panel") {
        // the stage panel fits: scrolling to the end shows the last journal entry whole, it is no wider than itself
        const [path, w, hgt, out] = args;
        await size(Number(w), Number(hgt));
        await go(path);
        const m = await evalJs(`(() => { const s = document.querySelector('.side.open .sc'); if (!s) return null; s.scrollTop = s.scrollHeight;
            const last = s.lastElementChild.getBoundingClientRect(), box = s.getBoundingClientRect();
            const t = s.querySelector('h2').getBoundingClientRect();
            return { titleTop: Math.round(t.top - box.top), titleBottom: Math.round(t.bottom - box.top), sh: s.scrollHeight, ch: s.clientHeight, sw: s.scrollWidth, cw: s.clientWidth, lastBottom: Math.round(last.bottom), boxBottom: Math.round(box.bottom), vh: innerHeight }; })()`);
        if (!m) bad(`panel ${path} ${w}×${hgt}: did not open`);
        else {
            m.lastBottom <= Math.min(m.boxBottom, m.vh) ? ok(`panel ${path} ${w}×${hgt}: scrolls to the end of the journal`) : bad(`panel ${path} ${w}×${hgt}: the end of the journal is not visible — ${JSON.stringify(m)}`);
            m.titleTop >= 0 && m.titleBottom <= 90 ? ok(`panel ${path} ${w}×${hgt}: the header is sticky, the title is on top after scrolling`) : bad(`panel ${path} ${w}×${hgt}: the header moved away — ${m.titleTop}…${m.titleBottom}`);
            m.sw <= m.cw ? ok(`panel ${path} ${w}×${hgt}: no wider than itself`) : bad(`panel ${path} ${w}×${hgt}: wider than itself — ${m.sw} > ${m.cw}`);
        }
        if (out) { const { data } = await page("Page.captureScreenshot", { format: "png" }); writeFileSync(out, Buffer.from(data, "base64")); }
        if (errors.length) bad(`panel ${path}: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "frame") {
        // frame: the section panel by width, the stage panel docked or over with a dim, Esc, plan search
        const [path, plan] = args;
        const st = () => evalJs(`(() => { const r = document.querySelector('.pg'), sp = r.querySelector('.sp'), side = r.querySelector('.side'), dim = r.querySelector('.dim');
            return { sp: sp && !sp.classList.contains('shut'), side: side.classList.contains('open'), over: r.classList.contains('over'), dim: getComputedStyle(dim).display !== 'none',
                wk: r.querySelector('.wk').offsetWidth, sideW: side.offsetWidth }; })()`);
        await size(1440, 900); await go(path); await evalJs("localStorage.clear()"); await go(path);
        let m = await st();
        m.sp && m.side && !m.over && !m.dim ? ok("frame 1440: the section panel is open, the stage panel is docked") : bad(`frame 1440: ${JSON.stringify(m)}`);
        m.sideW >= 320 && m.sideW <= 560 && m.wk >= 560 ? ok(`frame 1440: the stage panel of ${m.sideW} px shrinks the work area to ${m.wk} px`) : bad(`frame 1440: widths ${JSON.stringify(m)}`);
        const esc = async () => { await page("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await sleep(100); };
        await evalJs("document.querySelector('.top .popw:last-child .tb').click()");
        await esc();
        const afterMenu = await evalJs("({ pop: !!document.querySelector('.pop'), side: document.querySelector('.side').classList.contains('open') })");
        !afterMenu.pop && afterMenu.side ? ok("frame: Esc with an open menu closes only the menu") : bad(`frame: Esc with an open menu — ${JSON.stringify(afterMenu)}`);
        await esc();
        (await st()).side ? bad("frame: Esc did not close the stage panel") : ok("frame: Esc closes the stage panel");
        // 1280: the stage panel leaves too little room for the bars (< 400 px), so the section panel folds for a while, the stage is docked; closed, it comes back
        await size(1280, 800); await evalJs("localStorage.clear()"); await go(path);
        m = await st();
        !m.sp && m.side && !m.over ? ok("frame 1280: the section panel is folded while the stage panel is open, the stage is docked") : bad(`frame 1280: ${JSON.stringify(m)}`);
        await esc();
        m = await st();
        m.sp && !m.side ? ok("frame 1280: the stage is closed, the section panel came back") : bad(`frame 1280 after closing: ${JSON.stringify(m)}`);
        // 1100 (the host app's iframe): the section panel opened by a person folds while a stage is open, the stage is docked (label column 240)
        await size(1100, 800); await evalJs("localStorage.clear(); localStorage.setItem('tools.plan.secOpen', 'true')"); await go(path);
        m = await st();
        !m.sp && m.side && !m.over ? ok("frame 1100: the section panel is folded while the stage is open, the stage is docked") : bad(`frame 1100: ${JSON.stringify(m)}`);
        // 1040: folding would not help (without the section panel the bars get < 400), so the section panel stays, the stage is over
        await size(1040, 800); await evalJs("localStorage.clear(); localStorage.setItem('tools.plan.secOpen', 'true')"); await go(path);
        m = await st();
        m.sp && m.side && m.over ? ok("frame 1040: folding would not help, the section panel stays, the stage is over") : bad(`frame 1040: ${JSON.stringify(m)}`);
        // resize: wider now, so the temporarily folded section panel comes back
        await size(1100, 800); await go(path); await size(1600, 900); await sleep(200);
        m = await st();
        m.sp && m.side && !m.over ? ok("frame: wider after a resize, the section panel came back, the stage is docked") : bad(`frame resize: ${JSON.stringify(m)}`);
        // old settings keys (plan.X) move to tools.plan.X
        await evalJs("localStorage.clear(); localStorage.setItem('plan.links', 'hover')"); await go(path);
        const mig = await evalJs("({ n: localStorage.getItem('tools.plan.links'), o: localStorage.getItem('plan.links'), btn: document.querySelector('[data-links]')?.dataset.links })");
        mig.n === '"hover"' && mig.o === null && mig.btn === "hover" ? ok("settings: plan.links moved to tools.plan.links") : bad(`settings: move — ${JSON.stringify(mig)}`);
        // 1024: even without the section panel the bars get < 400 px, so the stage is over with a dim, the rail is not dimmed
        await size(1024, 768); await evalJs("localStorage.clear()"); await go(path);
        m = await st();
        !m.sp && m.side && m.over && m.dim ? ok("frame 1024: the section panel is folded, the stage is over with a dim") : bad(`frame 1024: ${JSON.stringify(m)}`);
        const dimLeft = await evalJs("document.querySelector('.dim').getBoundingClientRect().left");
        dimLeft >= 44 ? ok("frame: the dim does not cover the section rail") : bad(`frame: the dim starts at ${dimLeft} px`);
        await evalJs("document.querySelector('.dim').click()"); await sleep(100);
        (await st()).side ? bad("frame: a click on the dim did not close the panel") : ok("frame: a click on the dim closes the panel");
        await evalJs("document.querySelector('.ri[data-sec=plans]').click()"); await sleep(50);
        (await st()).sp ? ok("frame: a click on the icon opens the section panel") : bad("frame: a click on the icon did not open the section panel");
        await evalJs("document.querySelector('.ri[data-sec=plans]').click()"); await sleep(50);
        (await st()).sp ? bad("frame: a second click on the icon did not fold the section panel") : ok("frame: a second click on the icon folds the section panel");
        await evalJs("document.querySelector('.ri[data-sec=plans]').click()");
        const find = (q) => evalJs(`(() => { const i = document.querySelector('.sp .q'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input'));
            return { rows: [...document.querySelectorAll('.sp .ni small')].map((x) => x.textContent), empty: !!document.querySelector('.sp .empty') }; })()`);
        let f = await find("zzz-no-such");
        f.empty ? ok("plan search: nothing gives \"nothing found\"") : bad(`plan search: ${JSON.stringify(f)}`);
        f = await find(plan);
        f.rows.includes(plan) ? ok(`plan search: "${plan}" is found by id`) : bad(`plan search by id: ${JSON.stringify(f)}`);
        // pinned load: a panel under the canvas, people's rows in it, the horizontal scroll is shared with the Gantt; unpin puts it back at the end of the canvas
        await size(1440, 900); await evalJs("localStorage.setItem('tools.plan.loadPin', 'true')"); await go(path.split("#")[0]);
        const lp = await evalJs(`(async () => { const f = document.querySelector('.frame'), l = document.querySelector('.loadp'); if (!l) return null;
            f.scrollLeft = 120; await new Promise((r) => setTimeout(r, 100)); const a = l.scrollLeft; l.scrollLeft = 64; await new Promise((r) => setTimeout(r, 100));
            return { rows: l.querySelectorAll('.lrow').length, inFrame: f.querySelectorAll('.ltrack .pin').length, a, b: f.scrollLeft,
                title: l.querySelector('.lload .lt').scrollWidth <= l.querySelector('.lload .lt').clientWidth, hbar: l.offsetHeight - l.clientHeight }; })()`);
        lp && lp.rows > 0 && lp.inFrame === 0 && lp.a === 120 && lp.b === 64 && lp.title && lp.hbar <= 2 ? ok("load: pinned as a panel under the Gantt, the horizontal scroll is shared") : bad(`load pinned: ${JSON.stringify(lp)}`);
        await evalJs("document.querySelector('.loadp .pin').click()"); await sleep(100);
        const un = await evalJs("({ panel: !!document.querySelector('.loadp'), inFrame: document.querySelectorAll('.frame .ltrack .pin').length, ls: localStorage.getItem('tools.plan.loadPin') })");
        !un.panel && un.inFrame === 1 && un.ls === "false" ? ok("load: \"unpin\" puts it back at the end of the canvas") : bad(`load unpin: ${JSON.stringify(un)}`);
        // filters from the address: unknown ones are dropped and leave the address; an empty result gives a hint with a reset
        const p0 = path.split("#")[0];
        await go(`${p0}?who=nobody&show=zzz&hide=nope`);
        const cleaned = await evalJs("location.search");
        cleaned === "" ? ok("filters: unknown ones from the address are dropped") : bad(`filters: the address still has ${cleaned}`);
        const tracks = await evalJs("[...document.querySelectorAll('.ltrack')].length");
        await go(`${p0}?hide=${encodeURIComponent(args[2] ?? "")}`);
        const nores = await evalJs("(() => { const n = document.querySelector('.nores'); if (!n) return null; n.querySelector('button').click(); return { gone: !document.querySelector('.nores'), search: location.search }; })()");
        nores?.gone && nores.search === "" ? ok("filters: \"nothing matches the filter · reset\" resets") : bad(`filters: empty result — ${JSON.stringify(nores)} (tracks ${tracks})`);
        if (errors.length) bad(`frame: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "shell") {
        for (const p of args) {
            await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0;
            await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(p)}` });
            const drawn = await until("!!document.querySelector('iframe')?.contentDocument?.querySelector('.pg .rail .ri')", 10000);
            await sleep(400);
            const r = await evalJs(`(() => { const d = document.querySelector('iframe').contentDocument;
                const hrefs = [...d.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'));
                return { n: hrefs.length, out: hrefs.filter((x) => !x.startsWith('/api/tools/plan/ui') && !x.startsWith('#') && !/^https?:/.test(x)),
                    lib: typeof d.defaultView.marked + typeof d.defaultView.DOMPurify }; })()`).catch((e) => ({ err: e.message }));
            if (!drawn) bad(`shell ${p}: the page in the iframe is not drawn (the token did not arrive?) ${errors[0] ?? ""}`);
            else if (errors.length) bad(`shell ${p}: page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`);
            else ok(`shell ${p}: drawn by the token from the parent, no errors`);
            r.n > 0 && !r.out?.length ? ok(`shell ${p}: ${r.n} links, all under /api/tools/plan/ui`) : bad(`shell ${p}: links outside the prefix — ${JSON.stringify(r)}`);
            r.lib === "objectfunction" ? ok(`shell ${p}: marked and DOMPurify came through /ui/vendor under the prefix`) : bad(`shell ${p}: the page's libraries — ${r.lib}`);
        }
    } else if (mode === "link") {
        const [path, want] = args;
        await go(path);
        // the clipboard is not available in headless, so the write is intercepted
        const got = await evalJs(`(async () => { window.__copied = null; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } });
            const b = [...document.querySelectorAll('.side.open button')].find((x) => x.textContent === "⧉ link"); if (!b) return null; b.click(); await new Promise((r) => setTimeout(r, 50)); return window.__copied; })()`);
        /\/s\/[0-9a-f-]{36}$/.test(got ?? "") ? ok(`link ${path}: "⧉ link" is a permanent /s/<uuid>`) : bad(`link ${path}: "⧉ link" gave ${got}`);
        if (got) {
            await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0;
            await page("Page.navigate", { url: got });
            await until("document.readyState === 'complete' && !!document.querySelector('.side.open h2')", 10000);
            const at = await evalJs("decodeURIComponent(location.pathname) + location.hash");
            at === want ? ok(`link ${path}: following it leads to ${want}, the panel is open`) : bad(`link ${path}: following it led to ${at}, expected ${want}`);
            if (errors.length) bad(`link ${path}: page error — ${errors[0].split("\n")[0]}`);
        }
    } else if (mode === "shelllink") {
        const [uid, want] = args;
        await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0;
        await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(`/s/${uid}`)}` });
        const drawn = await until("!!document.querySelector('iframe')?.contentDocument?.querySelector('.side.open h2')", 10000);
        const at = await evalJs("(() => { const l = document.querySelector('iframe').contentWindow.location; return decodeURIComponent(l.pathname) + l.hash; })()").catch((e) => e.message);
        drawn && at === want ? ok(`shell /ui/s/<uuid>: by the token, to ${want}, the panel is open`) : bad(`shell /ui/s/<uuid>: the iframe has ${at} (expected ${want}), the panel is ${drawn ? "open" : "not open"}`);
        if (errors.length) bad(`shell /ui/s/<uuid>: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "sharepage") {
        // a shared draft (aiplan draft share) in the gateway's shell tab: /tools/plan/s/<token>#<key> — the banner "Draft … of … — read-only",
        // the Gantt, the stage panel open and without a single write control ([data-act]: event buttons, "fix"); control (optional, the draft owner's
        // gateway) — the owner's own page of the draft has them, so the selector is not empty by mistake; an unknown token — the not-found placeholder
        const [token, draft, src, key, control] = args;
        const F = "document.querySelector('iframe')";
        const inF = (expr) => `(() => { const d = ${F}?.contentDocument; if (!d) return null; return ${expr}; })()`;
        const open = async (route) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/tools/plan${route}` }); };
        await open(`/s/${token}#${key}`);
        const drawn = await until(inF("!!d.querySelector('.shareban') && !!d.querySelector('.side.open h2')"), 10000);
        const r = await evalJs(inF("({ ban: d.querySelector('.shareban')?.textContent ?? '', acts: d.querySelectorAll('[data-act]').length, rows: d.querySelectorAll('.lrow').length, side: d.querySelector('.side.open h2')?.textContent ?? '' })")).catch((e) => ({ err: e.message }));
        drawn && r?.ban?.includes(draft) && r.ban.includes(src) && /read-only, shared until \d{4}-\d\d-\d\d \d\d:\d\d/.test(r.ban) ? ok(`sharepage: the banner «${r.ban}»`) : bad(`sharepage: no banner — ${JSON.stringify(r)}`);
        r?.rows > 0 ? ok(`sharepage: the draft's Gantt is drawn (${r.rows} rows)`) : bad(`sharepage: no Gantt rows — ${JSON.stringify(r)}`);
        drawn && r?.acts === 0 ? ok(`sharepage: the stage panel of ${key} is open without write controls`) : bad(`sharepage: write controls on the shared page — ${JSON.stringify(r)}`);
        if (errors.length) bad(`sharepage: page error — ${errors[0].split("\n")[0]}`);
        if (control) {
            await open(`/p/${control}#${key}`);
            const cd = await until(inF("!!d.querySelector('.side.open h2')"), 10000);
            const n = await evalJs(inF("d.querySelectorAll('[data-act]').length")).catch(() => null);
            cd && n > 0 ? ok(`sharepage: control — the owner's own page of the draft has write controls (${n})`) : bad(`sharepage: control — the owner's page has no write controls (${n}), the check above proves nothing`);
        }
        await open(`/s/${"A".repeat(43)}`);
        (await until(inF("/did not open/.test(d.body?.textContent ?? '')"), 10000)) ? ok("sharepage: an unknown token — the not-found placeholder") : bad(`sharepage: an unknown token — ${await evalJs(inF("d.body?.textContent?.slice(0, 200)")).catch((e) => e.message)}`);
    } else if (mode === "sync") {
        // syncing the address with the shell over the host bridge: the tab emulator is gate.mjs (/tools/plan<route>, /bare/plan is without shellBase)
        const [plan, key, plan2] = args;
        const P = "/api/tools/plan/ui", F = "document.querySelector('iframe')";
        const at = () => evalJs(`(() => { const l = ${F}.contentWindow.location; return { top: decodeURIComponent(location.pathname) + location.search + location.hash,
            in: decodeURIComponent(l.pathname) + l.search + l.hash, len: history.length }; })()`).catch((e) => ({ err: e.message }));
        const inF = (expr) => `(() => { const d = ${F}?.contentDocument, w = ${F}?.contentWindow; if (!d) return null; return ${expr}; })()`;
        // a soft move keeps the previous screen until the answer: "drawn" is a new document or a new draw (data-draws) after snapshot s0
        const snap = () => evalJs(inF("({ t: w.performance.timeOrigin, draws: Number(d.documentElement.dataset.draws ?? 0) })"));
        const drawnIn = async (path, s0 = null) => { const want = JSON.stringify(P + path);
            return until(inF(`decodeURIComponent(w.location.pathname) === ${want} && d.readyState === 'complete' && !!d.querySelector('.pg .rail .ri')${s0
                ? ` && (w.performance.timeOrigin !== ${s0.t} || Number(d.documentElement.dataset.draws ?? 0) > ${s0.draws})` : ""}`), 10000); };
        // a move inside is the same document: timeOrigin did not change; the tab title follows the route; route.changed with the route went to the shell
        const soft = async (s0, m, route, title) => {
            const s1 = await snap();
            const t = await evalJs(inF("d.title"));
            const sent = await evalJs(`__bridge.in.some((x) => x.type === 'route.changed' && x.route === ${JSON.stringify(route)})`);
            check(s1?.t === s0?.t && t === title && sent, `${m} — no document load, title "${title}", route.changed ${route}`, { s0, s1, title: t, sent });
        };
        const open = async (url) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url }); };
        const check = (cond, m, got) => (cond ? ok(`bridge: ${m}`) : bad(`bridge: ${m} — ${JSON.stringify(got)}`));
        // 1. direct open of a screen with #key: the iframe's src is the shell's route, the stage panel is open, handshake hello → context → ready
        await open(`${base}/tools/plan/p/${plan}#${key}`);
        await until(inF("!!d.querySelector('.side.open h2')"), 10000);
        let a = await at();
        check(a.in === `${P}/p/${plan}#${key}` && a.top === `/tools/plan/p/${plan}#${key}`, `direct open /p/${plan}#${key}: the screen and the shell's address`, a);
        const hs = await evalJs("__bridge.in.map((m) => m.type + (m.route ? ' ' + m.route : '')).join(',')");
        check(/^hello,ready \/p\//.test(hs) && hs.includes(`ready /p/${plan}#${key}`), "handshake hello → context → ready with the route", hs);
        const len0 = a.len;
        // the screen does not go blank between views: container #g without children is counted (a mutation observer and polling every 10 ms) until the end of the soft steps
        await evalJs(inF(`(() => { const g = d.getElementById('g'); w.__empty = 0; w.__doc0 = 1;
            new w.MutationObserver(() => { if (!g.firstElementChild) w.__empty++; }).observe(g, { childList: true });
            w.setInterval(() => { if (!g.firstElementChild) w.__empty++; }, 10); return true; })()`));
        // 2. following a page link (a click on <a>): the shell's address follows, no history entry (the history is the shell's)
        let s0 = await snap();
        const clicked = await evalJs(inF(`(() => { const x = [...d.querySelectorAll('a[href]')].find((x) => x.getAttribute('href').endsWith('/ui/all')); x?.click(); return !!x; })()`));
        await drawnIn("/all", s0); await until("location.pathname === '/tools/plan/all'", 3000);
        a = await at();
        check(clicked && a.in === `${P}/all` && a.top === "/tools/plan/all" && a.len === len0, "a click on the \"All plans\" link: the shell's address is /tools/plan/all, the history does not grow", { clicked, ...a, len0 });
        await soft(s0, "click \"All plans\"", "/all", "All plans");
        // 2a. plan switch: a link to another plan from the page (no link: location.href, as for a group in "All plans")
        s0 = await snap();
        const viaLink = await evalJs(inF(`(() => { const x = [...d.querySelectorAll('a[href]')].find((x) => x.getAttribute('href').endsWith(${JSON.stringify(`/ui/p/${plan2}`)})); if (x) { x.click(); return true; }
            w.location.href = ${JSON.stringify(`${P}/p/${plan2}`)}; return false; })()`));
        await drawnIn(`/p/${plan2}`, s0); await until(`location.pathname === ${JSON.stringify(`/tools/plan/p/${plan2}`)}`, 3000);
        a = await at();
        check(a.in === `${P}/p/${plan2}` && a.top === `/tools/plan/p/${plan2}` && a.len === len0, `plan switch (${viaLink ? "link" : "location.href"}): /p/${plan2} in the shell's address`, a);
        await soft(s0, `plan switch to ${plan2}`, `/p/${plan2}`, "Plan");
        // 3. a move by code (location.assign) and the Feed filter (select → location.assign)
        s0 = await snap();
        await evalJs(inF(`(w.location.assign(${JSON.stringify(P + "/feed")}), true)`));
        await drawnIn("/feed", s0);
        await soft(s0, "location.assign Feed", "/feed", "Feed");
        s0 = await snap();
        const sel = await evalJs(inF(`(() => { const x = d.querySelector('select[data-f="via"]'); if (!x) return false; x.value = 'agent'; x.dispatchEvent(new w.Event('change')); return true; })()`));
        await drawnIn("/feed", s0); await until("location.search === '?via=agent'", 3000);
        a = await at();
        check(sel && a.in === `${P}/feed?via=agent` && a.top === "/tools/plan/feed?via=agent" && a.len === len0, "the feed filter \"via: agents\": the shell's address has the parameters, the history does not grow", { sel, ...a });
        await soft(s0, "feed filter", "/feed?via=agent", "Feed");
        const flt = await evalJs(inF("d.querySelector('select[data-f=\"via\"]')?.value"));
        check(flt === "agent", "the feed filter after a soft move is in the view (select \"via\" = agent)", flt);
        // 4. a shell move (pushState + navigate.to) and the shell's "back" (popstate → navigate.to): the screen comes back
        s0 = await snap();
        await evalJs("__bridge.go('/done')");
        await drawnIn("/done", s0); await sleep(300);
        a = await at();
        check(a.in === `${P}/done` && a.top === "/tools/plan/done" && a.len === len0 + 1, "navigate.to from the shell: the Done screen", a);
        const s1 = await snap();
        check(s1?.t === s0.t && (await evalJs(inF("d.title"))) === "Done", "navigate.to: no document load", { s0, s1 });
        s0 = await snap();
        await evalJs("history.back()");
        await drawnIn("/feed", s0); await sleep(300);
        a = await at();
        check(a.in === `${P}/feed?via=agent` && a.top === "/tools/plan/feed?via=agent", "the shell's \"back\": Feed with the filter again", a);
        // 4a. Questions: the move and the filter tab (?state=done) are soft; the tab comes from the address
        s0 = await snap();
        await evalJs(inF(`(w.location.assign(${JSON.stringify(P + "/questions")}), true)`));
        await drawnIn("/questions", s0);
        await soft(s0, "move to Questions", "/questions", "Questions");
        s0 = await snap();
        const tabbed = await evalJs(inF(`(() => { const x = d.querySelector('a.qtab[data-tab="done"]'); x?.click(); return !!x; })()`));
        await drawnIn("/questions", s0);
        const on = await evalJs(inF("d.querySelector('a.qtab.on')?.dataset.tab"));
        a = await at();
        check(tabbed && on === "done" && a.top === "/tools/plan/questions?state=done", "the \"Answered and dropped\" tab: ?state=done in the shell's address, the tab is selected", { tabbed, on, ...a });
        await soft(s0, "questions tab", "/questions?state=done", "Questions");
        // 5. a stage inside a plan: a click on a row puts #key in the shell's address; changing only #key from above does not reload the document
        s0 = await snap();
        await evalJs(`__bridge.go(${JSON.stringify(`/p/${plan}`)})`);
        await drawnIn(`/p/${plan}`, s0); await sleep(300);
        check((await snap())?.t === s0.t && (await evalJs(inF("!!d.querySelector('.lrow[data-key=\"" + key + "\"]')"))), `navigate.to the plan ${plan}: no document load, the plan's Gantt`, await snap());
        await evalJs(inF(`(w.__doc = 1, d.querySelector('.lrow[data-key="${key}"]').click(), true)`));
        await until(`location.hash === ${JSON.stringify(`#${key}`)}`, 3000);
        a = await at();
        check(a.top === `/tools/plan/p/${plan}#${key}` && a.in === `${P}/p/${plan}#${key}`, "a click on a stage: #key in the shell's address", a);
        // the page's pushState (the panel moves to a neighbouring stage) replaces the entry: the shell's history does not grow, the shell's address follows
        const len1 = (await at()).len;
        await evalJs(inF(`(w.history.pushState({ planStage: "zz" }, "", "#zz"), true)`));
        await until("location.hash === '#zz'", 3000);
        a = await at();
        check(a.top === `/tools/plan/p/${plan}#zz` && a.len === len1, "the guest's pushState is a replace: the shell's address follows, the history does not grow", { ...a, len1 });
        await evalJs(inF(`(w.history.replaceState(null, "", ${JSON.stringify(`#${key}`)}), true)`));
        await evalJs(`__bridge.go(${JSON.stringify(`/p/${plan}`)})`);
        await until(inF("!d.querySelector('.side.open h2')"), 3000);
        await evalJs("history.back()");
        await until(inF("!!d.querySelector('.side.open h2')"), 3000);
        const same = await evalJs(inF("w.__doc === 1 && d.querySelector('.side.open h2')?.textContent"));
        a = await at();
        check(!!same && a.in === `${P}/p/${plan}#${key}` && a.top === `/tools/plan/p/${plan}#${key}`, "\"back\" to #key: the stage panel is open again, the same document", { same, ...a });
        // 6. echo: after a silence no messages are added, the total is bounded
        const n0 = await evalJs("__bridge.in.length + __bridge.out.length");
        await sleep(1500);
        const n1 = await evalJs("__bridge.in.length + __bridge.out.length");
        const dup = await evalJs("__bridge.in.filter((m, i, all) => m.type === 'route.changed' && all.slice(0, i).filter((x) => x.route).at(-1)?.route === m.route).length");
        check(dup === 0, "the guest does not send route.changed with the same route as the previous one", await evalJs("__bridge.in.map((m) => m.type + ' ' + (m.route ?? '')).join(', ')"));
        check(n1 === n0 && n1 < 60, `the echo does not loop (${n1} messages, ${n1 - n0} added in 1.5 s of silence)`, await evalJs("__bridge.in.concat(__bridge.out).map((m) => m.type).join(',')"));
        // 7. a foreign source: a neighbouring frame of the same origin sends navigate.to and context, the guest does not react; a parent with another protocol version neither
        await evalJs(`(() => { const s = document.createElement('iframe'); s.style.display = 'none'; document.body.append(s);
            const msg = { protocol: 'aiplan-host', version: 1, type: 'navigate.to', route: '/done' }, ctx = { ...msg, type: 'context', requestId: 'x', context: { shellBase: '/evil' } };
            s.contentWindow.eval("setTimeout(function () { const t = parent.document.getElementById('t').contentWindow; t.postMessage(" + JSON.stringify(msg) + ", location.origin); t.postMessage(" + JSON.stringify(ctx) + ", location.origin); }, 0)");
            document.getElementById('t').contentWindow.postMessage({ ...msg, version: 2 }, location.origin); return true; })()`);
        await sleep(800);
        a = await at();
        const nIn = await evalJs("__bridge.in.filter((m) => m.type === 'ready' && m.requestId === 'x').length");
        check(a.in === `${P}/p/${plan}#${key}` && nIn === 0, "messages not from the parent and of another version are ignored", { ...a, nIn });
        // 8. "⧉ link" in embedded mode is the shell's address /tools/plan/s/<uuid>; following it leads to the stage (through /ui/s/<uuid>)
        const copyLink = () => evalJs(inF(`(async () => { w.__copied = null; Object.defineProperty(w.navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { w.__copied = t; } } });
            const b = [...d.querySelectorAll('.side.open button')].find((x) => x.textContent === "⧉ link"); if (!b) return null; b.click(); await new Promise((r) => setTimeout(r, 50)); return w.__copied; })()`));
        const link = await copyLink();
        check(new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}/tools/plan/s/[0-9a-f-]{36}$`).test(link ?? ""), "\"⧉ link\" in embedded mode is the shell's address /tools/plan/s/<uuid>", link);
        // 8a. /s/<uuid> from inside (a redirect view) is soft: the same document, the stage is open, the address is the stage's route
        if (link) {
            s0 = await snap();
            await evalJs(inF(`(w.location.assign(${JSON.stringify(P + "/all")}), true)`));
            await drawnIn("/all", s0);
            s0 = await snap();
            await evalJs(inF(`(w.location.assign(${JSON.stringify(P + new URL(link).pathname.slice("/tools/plan".length))}), true)`));
            await until(inF(`decodeURIComponent(w.location.pathname) === ${JSON.stringify(`${P}/p/${plan}`)} && !!d.querySelector('.side.open h2')`), 10000);
            a = await at();
            await soft(s0, "/s/<uuid> from inside", `/p/${plan}#${key}`, "Plan");
            check(a.in === `${P}/p/${plan}#${key}` && a.top === `/tools/plan/p/${plan}#${key}`, "/s/<uuid> from inside: the stage is open, the shell's address is its route", a);
        }
        // 8b. the view is not given (no such plan): soft, a placeholder instead of the previous screen, not another plan's Gantt
        s0 = await snap();
        await evalJs(inF(`(w.location.assign(${JSON.stringify(P + "/p/no-such-plan")}), true)`));
        await until(inF("!!d.querySelector('#g > .miss')"), 10000);
        const miss = await evalJs(inF("({ t: w.performance.timeOrigin, gantt: !!d.querySelector('#g .pg'), text: d.querySelector('#g > .miss')?.textContent })"));
        check(miss?.t === s0.t && !miss.gantt && /HTTP 404/.test(miss.text ?? ""), "no such plan: soft, a placeholder instead of the previous screen", miss);
        // all the steps above are one document, and the screen never went blank
        const kept = await evalJs(inF("({ doc: w.__doc0 === 1, empty: w.__empty })"));
        check(kept?.doc && kept.empty === 0, "soft moves: one document, the screen container was never empty", kept);
        // 8c. the route is not in the table, the fallback: a new document (the server answers 404)
        s0 = await snap();
        await evalJs(inF(`(w.location.assign(${JSON.stringify(P + "/nope")}), true)`));
        // the 404 answer is JSON with frame-ancestors 'none': the browser does not embed it, the frame has an error page of a foreign origin (it cannot be read)
        const nopeAt = `(() => { try { const w = ${F}.contentWindow, d = w.document; return { path: w.location.pathname, same: w.__doc0 === 1, g: !!d.getElementById('g') }; } catch { return { blocked: true }; } })()`;
        await until(`(() => { const r = ${nopeAt}; return r.blocked || (r.path === ${JSON.stringify(P + "/nope")} && !r.same); })()`, 10000);
        const nope = await evalJs(nopeAt);
        check(nope.blocked || (nope.path === `${P}/nope` && !nope.same && !nope.g), "an unknown route: a new document (the server's answer), not a soft move", nope);
        if (link) {
            await open(link);
            await until(inF("!!d.querySelector('.side.open h2')"), 10000);
            await until(`location.pathname !== ${JSON.stringify(new URL(link).pathname)}`, 3000);
            a = await at();
            check(a.in === `${P}/p/${plan}#${key}` && a.top === `/tools/plan/p/${plan}#${key}`, "the shell link /tools/plan/s/<uuid> opens the stage, the shell's address is its route", a);
            // the document was loaded by /ui/s/<uuid> and did not reload: the redirect view is resolved by a soft move
            const nav = await evalJs(inF("decodeURIComponent(new URL(w.performance.getEntriesByType('navigation')[0]?.name ?? '').pathname)"));
            check(nav === P + new URL(link).pathname.slice("/tools/plan".length), "shell link: the document loaded by /ui/s/<uuid> changed its address without a load", nav);
        }
        // 9. a shell without shellBase in context: the link is internal, as on a page opened on its own
        await open(`${base}/bare/plan/p/${plan}#${key}`);
        await until(inF("!!d.querySelector('.side.open h2')"), 10000);
        const bare = await copyLink();
        check(new RegExp(`/api/tools/plan/ui/s/[0-9a-f-]{36}$`).test(bare ?? "") && !(bare ?? "").includes("/bare/"), "without shellBase in context \"⧉ link\" is the internal address /api/tools/plan/ui/s/<uuid>", bare);
        if (errors.length) bad(`bridge: page error or CSP violation — ${errors[0].split("\n").slice(0, 2).join(" ")}`);
        else ok("bridge: no page errors and no CSP violations");
    } else if (mode === "author") {
        const [path, ...want] = args;
        await go(path);
        const au = await evalJs("[...document.querySelectorAll('.side.open .ev .au')].map((x) => x.textContent)");
        if (!au.length) bad(`author ${path}: the panel's journal has no author labels`);
        for (const w of want) au.some((x) => x.includes(w)) ? ok(`author ${path}: "${w}" in the panel's journal`) : bad(`author ${path}: no "${w}" among ${JSON.stringify(au.slice(0, 8))}`);
        if (errors.length) bad(`author ${path}: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "feed") {
        const [path] = args;
        await go(path);
        const rows = () => evalJs("[...document.querySelectorAll('.feed tr')].map((r) => r.querySelector('.au')?.textContent ?? '')");
        let r = await rows();
        r.length && r.every(Boolean) ? ok(`feed ${path}: ${r.length} rows, each with an author`) : bad(`feed ${path}: rows — ${JSON.stringify(r.slice(0, 5))}`);
        // title first: the stage column — its title, the id link under it; an event with an id (L-n…) or a pilot event — its text first, the id under it
        const tf = await evalJs(`[...document.querySelectorAll('.feed tr')].map((r) => { const p = r.querySelector('td.p'), k = p?.querySelector('.kid a'), last = r.lastElementChild, c = last?.querySelector('code');
            return { p: !!(p && k && p.firstElementChild?.classList.contains('ftl') && p.firstElementChild.textContent && !p.firstElementChild.contains(k)), ev: !c || (!!c.closest('.kid') && !!c.closest('.kid').previousSibling), id: c?.textContent ?? null }; })`);
        tf.length && tf.every((x) => x.p && x.ev) && tf.some((x) => x.id) ? ok(`feed: title first — the stage title before its id, the event text before its id (${tf.filter((x) => x.id).length} rows with an id)`) : bad(`feed: title/id order — ${JSON.stringify(tf.filter((x) => !x.p || !x.ev).slice(0, 4))}`);
        (await evalJs("!!document.querySelector('.rail .ri[data-sec=feed]')")) ? ok("feed: an icon in the section rail") : bad("feed: no Feed icon");
        const badge = await evalJs("[...new Set([...document.querySelectorAll('.feed .evk.log')].map((x) => x.textContent))]");
        badge.length === 1 && badge[0] === "log entry" ? ok("feed: a log entry is labelled \"log entry\"") : bad(`feed: log entry label — ${JSON.stringify(badge)}`);
        const opts = await evalJs("[...document.querySelectorAll('select[data-f=who] option')].map((o) => o.textContent)");
        opts.includes("base owner") && opts.some((o) => o.includes("agent helper")) ? ok(`feed: "author" has the base owner and agents (${opts.length - 1})`) : bad(`feed: author options — ${JSON.stringify(opts)}`);
        const pick = async (f, v) => { await evalJs(`(() => { const s = document.querySelector('select[data-f=${f}]'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change')); })()`);
            await until(`location.search.includes(${JSON.stringify(`${f}=${v}`)}) && document.readyState === 'complete' && !!document.querySelector('.pg')`, 5000); await sleep(400); };
        await pick("via", "agent");
        r = await rows();
        const sel = await evalJs("document.querySelector('select[data-f=via]').value");
        r.length && r.every((x) => x.startsWith("agent")) && sel === "agent" ? ok(`feed: "via: agents" — ${r.length} rows, all by agents, the filter is in the address`) : bad(`feed: via agents — ${sel} ${JSON.stringify(r.slice(0, 5))}`);
        await pick("ev", "start");
        const empty = await evalJs("({ n: document.querySelectorAll('.feed tr').length, sub: document.querySelector('.feed .sub')?.textContent ?? '' })");
        empty.n === 0 && empty.sub.includes("nothing matches") ? ok("feed: an empty selection gives \"nothing matches the filter\"") : bad(`feed: empty selection — ${JSON.stringify(empty)}`);
        await evalJs("[...document.querySelectorAll('.ctl a.tb')].find((a) => a.textContent === 'reset').click()");
        await until("location.search === '' && document.readyState === 'complete' && !!document.querySelector('.feed tr')", 5000); await sleep(300);
        (await rows()).length === r.length ? bad("feed: \"reset\" did not bring back all rows") : ok("feed: \"reset\" clears the filters");
        if (errors.length) bad(`feed: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "feedpark") {
        // parked in Feed: explicit park / unpark are rows "⏸ parked … — «why»" / "▶ unparked …" with the author; an implicit return is the mark
        // "back on dates" on the event row; the filter "kind: parked/unparked" is in the address, only such rows
        const [path] = args;
        await go(path);
        const st = () => evalJs("({ pk: [...document.querySelectorAll('.feed tr.pk')].map((r) => ({ au: r.querySelector('.au')?.textContent ?? '', t: r.lastChild.textContent })), all: document.querySelectorAll('.feed tr').length, back: [...document.querySelectorAll('.feed .back')].map((x) => x.closest('tr').querySelector('.evk').textContent) })");
        let m = await st();
        m.pk.some((r) => r.t.startsWith("⏸ parked plan ") && r.t.includes(" — «") && r.au) && m.pk.some((r) => r.t.startsWith("▶ unparked stage ")) ? ok(`parked feed ${path}: rows "⏸ parked" / "▶ unparked" with the author (${m.pk.length})`) : bad(`parked feed: rows — ${JSON.stringify(m.pk.slice(0, 4))}`);
        m.back.length && m.back.every((x) => x !== "▶ unparked") ? ok(`parked feed: "back on dates" is on the event row (${m.back.join(", ")})`) : bad(`parked feed: marks — ${JSON.stringify(m.back)}`);
        m.pk.some((r) => r.t.includes("implicit:")) ? bad("parked feed: an implicit return is a separate row") : ok("parked feed: no separate row for an implicit return");
        const opts = await evalJs("[...document.querySelectorAll('select[data-f=kind] option')].map((o) => o.textContent)");
        JSON.stringify(opts) === JSON.stringify(["all", "events", "log entries", "parked/unparked", "questions", "remaining", "pilots", "fixes"]) ? ok("feed: the \"kind\" filter — events · log entries · parked/unparked · questions · remaining · pilots · fixes") : bad(`feed: kind options — ${JSON.stringify(opts)}`);
        await evalJs("(() => { const s = document.querySelector('select[data-f=kind]'); s.value = 'park'; s.dispatchEvent(new Event('change')); })()");
        await until("location.search.includes('kind=park') && document.readyState === 'complete' && !!document.querySelector('.pg')", 5000); await sleep(400);
        m = await st();
        const q = await evalJs("({ q: location.search, v: document.querySelector('select[data-f=kind]').value })");
        m.all > 0 && m.all === m.pk.length && q.v === "park" && q.q.includes("plan=pk") ? ok(`feed: "kind: parked/unparked" — ${m.all} rows, all parked, the filter is in the address`) : bad(`feed: kind park — ${JSON.stringify({ ...q, all: m.all, pk: m.pk.length })}`);
        if (errors.length) bad(`parked feed: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "done") {
        const [path] = args;
        await go(path);
        const st = () => evalJs("({ ms: document.querySelectorAll('.done tr.ms').length, sub: document.querySelectorAll('.done tr.sub').length, folds: [...document.querySelectorAll('.done .fold')].map((b) => b.textContent) })");
        let m = await st();
        m.ms > 0 && m.sub === 0 && m.folds.length > 0 ? ok(`done ${path}: milestones are visible (${m.ms}), log entries are folded (${m.folds.join(", ")})`) : bad(`done ${path}: by default — ${JSON.stringify(m)}`);
        const n = Number(/\d+/.exec(m.folds[0])[0]);
        await evalJs("document.querySelector('.done .fold').click()");
        m = await st();
        m.sub === n ? ok(`done: "+${n} log entries" unfolds ${n} rows`) : bad(`done: ${m.sub} unfolded, expected ${n}`);
        await evalJs("document.querySelector('.done .fold.on').click()");
        (await st()).sub === 0 ? ok("done: a second click folds") : bad("done: did not fold");
        await evalJs("document.querySelector('input[data-f=all]').click()");
        m = await st();
        const total = m.folds.reduce((a, t) => a + Number(/\d+/.exec(t)[0]), 0);
        m.sub === total && total > 0 ? ok(`done: "log entries unfolded" — all ${total}`) : bad(`done: ${m.sub} of ${total} unfolded`);
        // one column grid: a log entry row has the same three cells as a milestone or stage row (its id cell is empty)
        const cells = await evalJs("[...new Set([...document.querySelectorAll('.done tr')].map((r) => r.cells.length))]");
        cells.length === 1 && cells[0] === 3 ? ok("done: every row has three cells, log entries too") : bad(`done: cells per row — ${JSON.stringify(cells)}`);
        await evalJs("(() => { const s = document.querySelector('select[data-f=via]'); s.value = 'agent'; s.dispatchEvent(new Event('change')); })()");
        const a = await evalJs("({ q: location.search, au: [...document.querySelectorAll('.done tr .au')].map((x) => x.textContent) })");
        a.q.includes("via=agent") && a.au.length && a.au.every((x) => x.startsWith("agent")) ? ok(`done: "via: agents" is in the address, ${a.au.length} records by agents`) : bad(`done: via agents — ${JSON.stringify(a)}`);
        if (errors.length) bad(`done: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "loadwho") {
        // a plan's load lists only the people with a stage in this plan, not everyone loaded in other plans (loadAll gives the "total" only);
        // args: path, plan, the name of someone loaded only in another plan. The load is pinned (a panel) to read its rows apart from the stage list.
        const [path, plan, outsider] = args;
        await go("/"); await evalJs("localStorage.setItem('tools.plan.loadPin', 'true')"); await go(path);
        const lw = await evalJs(`(async () => { const v = await (await fetch('/api/p/${plan}')).json(), ppl = await (await fetch('/api/people')).json(), la = await (await fetch('/api/load-all')).json();
            const mine = [...new Set(v.items.filter((i) => i.who && i.start).map((i) => ppl.find((p) => p.key === i.who)?.name))];
            return { rows: [...document.querySelectorAll('.loadp .lrow .t')].map((x) => x.textContent), mine, outsiderLoaded: ppl.some((p) => p.name === ${JSON.stringify(outsider)} && la?.[p.key]), side: ["people", "plans", "loadAll"].filter((k) => k in v) }; })()`);
        lw?.outsiderLoaded && lw.rows.length === lw.mine.length && lw.rows.every((n) => lw.mine.includes(n)) && !lw.side.length ? ok("load: a plan's load lists only its own people; people and loadAll come from their own endpoints") : bad(`load people: ${JSON.stringify(lw)}`);
    } else if (mode === "promises") {
        // promises (009) on the page: the stage panel's "promised … · N h" line (the late part — red), the thin tick at the
        // promised moment on the Gantt row, the plan promise and the effort sums in the header, the plan-level row on /hanging.
        // args: path, a stage with a plain promise, a stage whose promise is late (passed or the forecast is later than it)
        const [path, key, late] = args, plan = path.split("/")[2];
        await go(`${path}#${key}`);
        const v = await evalJs(`(async () => { const w = await (await fetch('/api/p/${plan}')).json();
            const it = w.items.find((i) => i.key === ${JSON.stringify(key)}), lt = w.items.find((i) => i.key === ${JSON.stringify(late)});
            return { by: it?.promise?.by, hours: it?.promise?.hours, pl: lt?.promiseLate, plan: w.promise?.by, open: w.hours?.open, all: w.hours?.all, keys: w.items.map((i) => i.key + ':' + i.status + ':' + (i.promise ? 'P' : '-')).join(',') }; })()`);
        const line = await evalJs("document.querySelector('.side.open dd.promise')?.textContent ?? ''");
        line.includes("promised ") && line.includes(v.by ?? "@@") && line.includes(`${v.hours} h`) && !line.includes(" — ")
            ? ok(`promises: the panel line — "${line}"`) : bad(`promises: the panel line — "${line}", the view ${JSON.stringify(v)}`);
        const chips = await evalJs("[...document.querySelectorAll('.pg .top .promise')].map((x) => x.textContent)");
        chips.some((c) => c.includes(v.plan ?? "@@")) && chips.includes(`effort: ${v.open} h open of ${v.all} h`)
            ? ok(`promises: the header — ${chips.join(" / ")}`) : bad(`promises: the header — ${JSON.stringify(chips)}, the view ${JSON.stringify(v)}`);
        const ticks = await evalJs("[...document.querySelectorAll('line.pmk')].map((t) => [t.parentElement.dataset.key, t.querySelector('title')?.textContent ?? '', t.classList.contains('late')])");
        ticks.some(([k, txt, lt]) => k === key && txt.startsWith("promised ") && !lt)
            ? ok(`promises: the tick on the row of ${key} — ${ticks.find(([k]) => k === key)?.[1]}`) : bad(`promises: no plain tick of ${key} — ${JSON.stringify(ticks)}`);
        await go(`${path}#${late}`);
        const line2 = await evalJs("document.querySelector('.side.open dd.promise')?.textContent ?? ''");
        const want = v.pl === "forecast" ? " — forecast later" : " — passed";
        line2.includes(want) && await evalJs("!!document.querySelector('.side.open dd.promise .late')")
            ? ok(`promises: the late line — "${line2}"`) : bad(`promises: the late line — "${line2}", wanted "${want}"`);
        const ticks2 = await evalJs("[...document.querySelectorAll('line.pmk')].map((t) => [t.parentElement.dataset.key, t.classList.contains('late')])");
        ticks2.some(([k, lt]) => k === late && lt) ? ok(`promises: the tick of ${late} is red`) : bad(`promises: the tick of ${late} is not red — ${JSON.stringify(ticks2)}`);
        await go("/hanging");
        const hang = await evalJs(`(() => { const tr = [...document.querySelectorAll('.hang table tr')].find((t) => t.querySelector('.why')?.textContent.startsWith('plan '));
            if (!tr) return null; const a = tr.querySelector('td b a');
            return { href: a?.getAttribute('href') ?? '', txt: a?.textContent ?? '', why: tr.querySelector('.why')?.textContent,
                links: [...tr.querySelectorAll('a')].map((x) => x.getAttribute('href')) }; })()`);
        hang && hang.href.endsWith(`/p/${plan}`) && hang.txt && hang.why.startsWith("plan ") && hang.links.every((l) => l?.endsWith(`/p/${plan}`))
            ? ok(`promises: the plan-level row on /hanging — ${hang.href}, "${hang.why}"`) : bad(`promises: no plan-level row on /hanging — ${JSON.stringify(hang)}`);
        if (errors.length) bad(`promises: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "accept") {
        // acceptance (010) on the page: a reported stage — the amber status "reported · waits for a check" in the panel and the
        // "check <kind> · checker <name>" line, the amber outline and the "?" mark on its Gantt row, the hanging row of kind "check"
        // since the report; an accepted stage — the journal's "accepted by <who>" with the evidence (a URL — a link); a rejected one
        // — the panel's rejected line with the reason. args: path, a reported stage, an accepted stage, a rejected stage
        const [path, rep, acc, rej] = args, plan = path.split("/")[2];
        await go(`${path}#${rep}`);
        const v = await evalJs(`(async () => { const w = await (await fetch('/api/p/${plan}')).json(), ppl = await (await fetch('/api/people')).json();
            const it = w.items.find((i) => i.key === ${JSON.stringify(rep)}), ac = w.items.find((i) => i.key === ${JSON.stringify(acc)}), rj = w.items.find((i) => i.key === ${JSON.stringify(rej)});
            return { st: it?.status, check: it?.check, checker: it?.checker ?? null, ckName: ppl.find((p) => p.key === it?.checker)?.name ?? null, reportedAt: it?.reportedAt ?? null,
                accSt: ac?.status, ev: ac?.verified?.evidence ?? null, accBy: [...(ac?.events ?? [])].reverse().find((e) => e.ev === "accept")?.actor?.name ?? null,
                rejSt: rj?.status, rejWhy: rj?.rejected?.why ?? null, rejBy: [...(rj?.events ?? [])].reverse().find((e) => e.ev === "reject")?.actor?.name ?? null }; })()`);
        v.st === "reported" && v.accSt === "done" && v.rejSt === "progress" && v.reportedAt
            ? ok(`accept: the view — reported / done / progress, the check ${v.check} by ${v.checker}`) : bad(`accept: the view — ${JSON.stringify(v)}`);
        // the panel of the reported stage: the amber status line, the status and the check line
        const p1 = await evalJs(`(() => { const s = document.querySelector('.side.open'); if (!s) return null;
            const sl = s.querySelector('.stline'), dds = [...s.querySelectorAll('dd')].map((x) => x.textContent);
            return { color: sl ? getComputedStyle(sl).color : "", txt: sl?.textContent ?? "", status: dds.find((t) => t.includes("waits for a check")) ?? "", check: dds.find((t) => t.includes("checker")) ?? "" }; })()`);
        p1 && p1.txt.includes("reported · waits for a check") && p1.color === "rgb(251, 191, 36)" && p1.status === "reported · waits for a check" && p1.check === `${v.check} · checker ${v.ckName}`
            ? ok(`accept: the panel of ${rep} — "${p1.txt.trim()}" / "${p1.check}"`) : bad(`accept: the panel of ${rep} — ${JSON.stringify(p1)}, the view ${JSON.stringify(v)}`);
        // the Gantt row of the reported stage: the "?" mark and the amber outline (as "waits for a decision")
        const g1 = await evalJs(`(() => ({ mk: document.querySelector('.lrow[data-key="${rep}"] .mk')?.textContent ?? "",
            ol: !!document.querySelector('g[data-key="${rep}"] rect[stroke="#fbbf24"]'),
            q: [...document.querySelectorAll('g[data-key="${rep}"] text')].some((t) => t.textContent === "?") }))()`);
        g1.mk === "?" && g1.ol && g1.q ? ok(`accept: the Gantt row of ${rep} — "?" and the amber outline`) : bad(`accept: the Gantt row of ${rep} — ${JSON.stringify(g1)}`);
        // the hanging row of kind "check": the title and the stage link, the core's why, the addressee in "waits for:"
        await go("/hanging");
        const hang = await evalJs(`(() => { const tr = [...document.querySelectorAll('.hang table tr')].find((t) => t.querySelector('.why')?.textContent.startsWith('reported '));
            if (!tr) return null; const a = tr.querySelector('.kid a');
            return { href: a?.getAttribute('href') ?? "", txt: a?.textContent ?? "", why: tr.querySelector('.why')?.textContent ?? "", notes: [...tr.querySelectorAll('.note')].map((x) => x.textContent).join(" ") }; })()`);
        hang && hang.href.endsWith(`/p/${plan}#${rep}`) && hang.txt === `${plan}/${rep}` && hang.why.includes(`waits for a check by ${v.ckName}`) && hang.notes.includes(v.ckName)
            ? ok(`accept: the hanging row — "${hang.why}"`) : bad(`accept: no hanging check row — ${JSON.stringify(hang)}, the view ${JSON.stringify(v)}`);
        // the accepted stage: the journal's "accepted by <who>" and the evidence — a URL as a link
        await go(`${path}#${acc}`);
        const j = await evalJs(`(() => { const ev = [...document.querySelectorAll('.side.open .ev')].find((x) => x.querySelector('.el')?.textContent.startsWith('accepted by'));
            if (!ev) return null; const a = ev.querySelector('.m a');
            return { el: ev.querySelector('.el')?.textContent ?? "", m: ev.querySelector('.m')?.textContent ?? "", href: a?.getAttribute('href') ?? "" }; })()`);
        j && j.el === `accepted by ${v.accBy}` && j.href === v.ev && j.m.includes(v.ev) && j.m.includes("basis: answer:7q")
            ? ok(`accept: the accepted line — "${j.el}", the evidence is a link`) : bad(`accept: no accepted line — ${JSON.stringify(j)}, the view ${JSON.stringify(v)}`);
        // the rejected stage: the panel's rejected line — the day, who and the reason
        await go(`${path}#${rej}`);
        const p2 = await evalJs(`(() => { const s = document.querySelector('.side.open'); if (!s) return null;
            const n = [...s.querySelectorAll('dt')].findIndex((x) => x.textContent === 'rejected');
            return { dt: n < 0 ? "" : "rejected", dd: n < 0 ? "" : s.querySelectorAll('dd')[n].textContent ?? "" }; })()`);
        p2 && p2.dt === "rejected" && p2.dd.includes(v.rejBy) && p2.dd.includes(v.rejWhy)
            ? ok(`accept: the rejected line — "${p2.dd}"`) : bad(`accept: no rejected line — ${JSON.stringify(p2)}, the view ${JSON.stringify(v)}`);
        if (errors.length) bad(`accept: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "areas") {
        const [path, area, plan] = args;
        await go(path); await evalJs("localStorage.setItem('tools.plan.sec', '\"areas\"'); localStorage.setItem('tools.plan.secOpen', 'true')"); await go(path);
        const g = await evalJs(`(() => { const out = {}; let cur = null; for (const el of document.querySelector('.sp .spb').querySelectorAll('.ng.na, .ni')) {
            if (el.classList.contains('ng')) { cur = el.dataset.area; out[cur] = []; } else if (cur) out[cur].push(el.querySelector('small')?.textContent); } return out; })()`);
        g[area]?.includes(plan) ? ok(`areas: ${plan} in the group "${area}"`) : bad(`areas: groups — ${JSON.stringify(g)}`);
        Object.keys(g).at(-1) === "-" && g["-"].length && !g["-"].includes(plan) ? ok(`areas: without an area is "other", last (${g["-"].length})`) : bad(`areas: "other" — ${JSON.stringify(g)}`);
        await evalJs("document.querySelector('.top .popw:last-child .tb').click()");
        const line = await evalJs("document.querySelector('.pop .mi.area')?.textContent ?? ''");
        line.includes(area) ? ok(`areas: in the "⋯" menu — "${line}"`) : bad(`areas: menu line — "${line}"`);
        if (errors.length) bad(`areas: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "areaview") {
        // the area screen (plan-area-view): the "Areas" heading of a named area links to /all?area=<area> — the area's plans in one Gantt;
        // the plan menu's area line leads to the same screen; a direct link opens it; an unknown area is an empty canvas; "Views" saves it
        const [path, area, plan] = args;
        await go(path); await evalJs("localStorage.setItem('tools.plan.sec', '\"areas\"'); localStorage.setItem('tools.plan.secOpen', 'true'); localStorage.removeItem('tools.plan.views')"); await go(path);
        const hd = await evalJs(`(() => { const a = document.querySelector('.sp .spb a.ng.na[data-area="${area}"]'); return a ? { href: a.getAttribute('href'), text: a.textContent } : null; })()`);
        hd && hd.href === `/all?area=${encodeURIComponent(area)}` && hd.text.startsWith(area) ? ok(`area: the "Areas" heading "${area}" is a link to ${hd.href}`) : bad(`area: heading — ${JSON.stringify(hd)}`);
        await evalJs(`document.querySelector('.sp .spb a.ng.na[data-area="${area}"]').click()`);
        await until(`location.pathname.endsWith('/all') && new URLSearchParams(location.search).get('area') === ${JSON.stringify(area)} && document.querySelectorAll('.lgroup').length > 0`, 10000);
        const st = await evalJs(`({ url: location.pathname + location.search, groups: [...document.querySelectorAll('.lgroup .k')].map((e) => e.textContent),
            title: document.querySelector('.top h1')?.textContent ?? '', on: !!document.querySelector('.sp .spb a.ng.na.on'),
            sel: !!document.querySelector('.sp .spb .nr.sel'), mv: !!document.querySelector('.lgroup .mvb') })`);
        st.url === `/all?area=${encodeURIComponent(area)}` && st.groups.join(",") === plan ? ok(`area: the screen ${st.url} has only "${plan}"`) : bad(`area: screen — ${JSON.stringify(st)}`);
        st.title === `Area: ${area}` ? ok(`area: the title is "${st.title}"`) : bad(`area: title — ${st.title}`);
        st.on && !st.sel && !st.mv ? ok("area: the heading is highlighted, no \"Show together\" highlight and no ↑↓ ordering") : bad(`area: marks — ${JSON.stringify(st)}`);
        // the plan menu's area line is a link to the same screen
        await go(path);
        await evalJs("document.querySelector('.top .popw:last-child .tb').click()");
        const ln = await evalJs("(() => { const a = document.querySelector('.pop .mi.area a'); return a ? { href: a.getAttribute('href'), text: a.textContent } : null; })()");
        ln && ln.href === `/all?area=${encodeURIComponent(area)}` && ln.text === area ? ok(`area: the plan menu's area line links to ${ln.href}`) : bad(`area: menu link — ${JSON.stringify(ln)}`);
        // a direct link opens the area screen; an unknown area is an empty canvas with the title
        await go(`/all?area=${encodeURIComponent(area)}`); await until("document.querySelectorAll('.lgroup').length > 0", 10000);
        const t2 = await evalJs("document.querySelector('.top h1')?.textContent ?? ''");
        t2 === `Area: ${area}` ? ok("area: a direct link opens the area screen") : bad(`area: direct link title — ${t2}`);
        await go("/all?area=Nope%20Area");
        const e0 = await evalJs("({ title: document.querySelector('.top h1')?.textContent ?? '', groups: document.querySelectorAll('.lgroup').length })");
        e0.title === "Area: Nope Area" && e0.groups === 0 ? ok("area: an unknown area is an empty canvas with the title") : bad(`area: unknown area — ${JSON.stringify(e0)}`);
        // "Views" saves the area address
        await evalJs("localStorage.removeItem('tools.plan.views'); localStorage.setItem('tools.plan.sec', '\"views\"'); localStorage.setItem('tools.plan.secOpen', 'true')");
        await go(`/all?area=${encodeURIComponent(area)}`); await until("document.querySelector('.sp .spb button.add')", 10000);
        await evalJs("document.querySelector('.sp .spb button.add').click()");
        const vh = await evalJs("document.querySelector('.sp .spb a.ni')?.getAttribute('href') ?? ''");
        decodeURIComponent(vh).includes(`area=${area}`) ? ok(`area: "Views" saves the area address (${decodeURIComponent(vh)})`) : bad(`area: view href — "${vh}"`);
        if (errors.length) bad(`area: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "taskreport") {
        // the task report page (task-report-dashboard): a link with ?from=&to=&area= opens the table, the form and "Show" change the
        // address and the table, F5 keeps the state, Back returns, an empty area shows the message (checks "taskreport: …")
        const [area, plan] = args;
        const q1 = `?from=2026-11-01&to=2026-11-30&area=${encodeURIComponent(area)}`;
        await go(`/task-report${q1}`);
        const drawn = await until("!!document.querySelector('.trep table tbody tr')", 10000);
        const t1 = await evalJs(`(() => { const th = [...document.querySelectorAll('.trep thead th')].map((x) => x.textContent);
            const rows = [...document.querySelectorAll('.trep tbody tr')].map((tr) => tr.dataset.plan);
            const cells = [...document.querySelectorAll('.trep tbody tr')].slice(0, 1).map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
            const hrefs = [...document.querySelectorAll('.trep tbody tr')].slice(0, 1).map((tr) => tr.querySelector('td a')?.getAttribute('href') ?? '');
            return { th, rows, cells, hrefs, title: document.querySelector('.top h1')?.textContent ?? '', sum: document.querySelector('.trsum')?.textContent ?? '',
                form: [...document.querySelectorAll('.ctl input[type=date]')].map((x) => x.value), area: document.querySelector('.ctl select')?.value ?? '' }; })()`);
        drawn && t1.th.join("|") === "Status|Forecast|Task|Readiness|Plan|Forecast date|Assignee|Stages|Dynamics for the period"
            ? ok("taskreport: the table has the nine columns with status and forecast first") : bad(`taskreport: columns — ${JSON.stringify(t1)}`);
        t1.rows.includes(plan) ? ok(`taskreport: the row of ${plan} for the area ${area}`) : bad(`taskreport: rows — ${JSON.stringify(t1.rows)}`);
        const c0 = t1.cells[0] ?? [];
        c0.length === 9 && c0[0] === "" && /^(🟢|🟡|🔴|⚪)$/.test(c0[1]) && c0[2].includes(plan) && c0[6] === "Bob"
            ? ok(`taskreport: the cells — status empty for an open task, forecast "${c0[1]}", assignee name "${c0[6]}"`) : bad(`taskreport: cells — ${JSON.stringify(c0)}`);
        (t1.hrefs[0] ?? "").includes(`/p/${encodeURIComponent(plan)}`) ? ok(`taskreport: the task cell links to the plan — ${t1.hrefs[0]}`) : bad(`taskreport: task href — ${JSON.stringify(t1.hrefs)}`);
        t1.title === "Task report" && t1.form.join(",") === "2026-11-01,2026-11-30" && t1.area === area && t1.sum.startsWith("Done: ") && t1.sum.includes("In progress: ")
            ? ok("taskreport: the address sets the form and the summary") : bad(`taskreport: form/summary — ${JSON.stringify(t1)}`);
        await page("Page.reload"); await until("!!document.querySelector('.trep table tbody tr')", 10000); await sleep(300);
        const t2 = await evalJs(`({ url: location.pathname + location.search, rows: [...document.querySelectorAll('.trep tbody tr')].map((tr) => tr.dataset.plan) })`);
        t2.url === `/task-report${q1}` && t2.rows.includes(plan) ? ok("taskreport: F5 keeps the address and the table") : bad(`taskreport: after reload — ${JSON.stringify(t2)}`);
        // the form: custom dates and another area, "Show" navigates with the new state
        await evalJs(`(() => { const ins = document.querySelectorAll('.ctl input[type="date"]');
            const set = (el, v) => { const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
                Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v); el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); };
            set(ins[0], "2026-10-01"); set(ins[1], "2026-10-31"); set(document.querySelector(".ctl select"), "");
            document.querySelector(".ctl button[type=submit]").click(); })()`);
        await until(`location.search.includes("from=2026-10-01") && location.search.includes("to=2026-10-31") && !location.search.includes("area=") && !!document.querySelector('.trep table tbody tr')`, 10000);
        const t3 = await evalJs(`({ url: location.pathname + location.search, rows: [...document.querySelectorAll('.trep tbody tr')].map((tr) => tr.dataset.plan), from: document.querySelectorAll('.ctl input[type="date"]')[0].value })`);
        t3.from === "2026-10-01" && t3.rows.includes(plan) ? ok(`taskreport: "Show" changes the address — ${t3.url}`) : bad(`taskreport: after Show — ${JSON.stringify(t3)}`);
        await evalJs("history.back()");
        await until(`location.search.includes("from=2026-11-01") && document.querySelector('.ctl input[type="date"]')?.value === "2026-11-01" && !!document.querySelector('.trep table tbody tr')`, 10000);
        const t4 = await evalJs(`({ url: location.pathname + location.search, from: document.querySelector('.ctl input[type="date"]')?.value ?? "" })`);
        t4.url === `/task-report${q1}` && t4.from === "2026-11-01" ? ok("taskreport: Back returns to the previous period") : bad(`taskreport: after Back — ${JSON.stringify(t4)}`);
        const pre = await evalJs(`[...document.querySelectorAll('.ctl a.chip')].map((a) => a.getAttribute('href'))`);
        pre.some((h) => h && h.startsWith("/task-report?from=") && h.includes("area=" + encodeURIComponent(area))) ? ok(`taskreport: the period presets keep the area — ${pre.join(" / ")}`) : bad(`taskreport: preset links — ${JSON.stringify(pre)}`);
        // an unknown area gives the clear message, not an empty table
        await go("/task-report?area=Nope%20Area");
        await until("!!document.querySelector('.trep .sub')", 5000);
        const e0 = await evalJs(`({ sub: document.querySelector('.trep .sub')?.textContent ?? "", rows: document.querySelectorAll('.trep tbody tr').length })`);
        e0.sub === "No tasks for this period" && e0.rows === 0 ? ok(`taskreport: an empty area — "${e0.sub}"`) : bad(`taskreport: empty area — ${JSON.stringify(e0)}`);
        // a period over 366 days falls back to the default week (the page opens, not the 422 stub)
        await go("/task-report?from=2000-01-01&to=2026-01-01");
        await until("!!document.querySelector('.trep table tbody tr')", 5000);
        const lp = await evalJs(`({ miss: !!document.querySelector('.miss'), title: document.querySelector('.top h1')?.textContent ?? '',
            sub: document.querySelector('.trep .sub')?.textContent ?? '', dates: [...document.querySelectorAll('.ctl input[type=date]')].map((x) => x.value),
            rows: document.querySelectorAll('.trep tbody tr').length })`);
        lp.title === "Task report" && !lp.miss && lp.dates.length === 2 && lp.dates.every((v) => v && !v.startsWith("2000"))
            ? ok(`taskreport: a period over 366 days falls back to the default week — ${JSON.stringify(lp.dates)}`)
            : bad(`taskreport: long period — ${JSON.stringify(lp)}`);
        if (errors.length) bad(`taskreport: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "uicopy") {
        // the plan's uid and its permanent link next to the plan title: "⧉ id" copies the uid, "⧉ link" copies <origin>/s/<uid> (which leads to
        // the plan), the button says "✓ copied"; the view carries the uid; "All plans" has no plan id row or copy buttons. args: path, plan
        const [path, plan] = args;
        await go(path);
        const v = await evalJs(`(async () => { const w = await (await fetch('/api/p/${plan}')).json(); return { uid: w.uid ?? null, plan: w.plan }; })()`);
        /^[0-9a-f-]{36}$/.test(v.uid ?? "") ? ok(`uicopy: the plan view carries its uid (${v.uid})`) : bad(`uicopy: the plan view has no uid — ${JSON.stringify(v)}`);
        const ui = await evalJs(`(() => { const w = document.querySelector('.top .pidw'); if (!w) return null;
            return { code: w.querySelector('code.pid')?.textContent ?? "", btns: [...w.querySelectorAll('button.cp')].map((b) => b.textContent), h1: document.querySelector('.top h1')?.textContent ?? "" }; })()`);
        ui && ui.code === plan && ui.btns.join("|") === "⧉ id|⧉ link" ? ok(`uicopy: the plan id row — "${ui.code}" with "⧉ id" and "⧉ link"`) : bad(`uicopy: the plan id row — ${JSON.stringify(ui)}`);
        const copy = (label) => evalJs(`(async () => { window.__copied = null; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } });
            const b = [...document.querySelectorAll('.top .pidw button.cp')].find((x) => x.textContent === ${JSON.stringify(label)}); if (!b) return null; b.click(); await new Promise((r) => setTimeout(r, 50)); return { got: window.__copied, now: b.textContent }; })()`);
        const id = await copy("⧉ id");
        id?.got === v.uid ? ok(`uicopy: "⧉ id" copies the plan uid`) : bad(`uicopy: "⧉ id" — ${JSON.stringify(id)}, expected ${v.uid}`);
        id?.now === "✓ copied" ? ok(`uicopy: the button says "✓ copied" after the click`) : bad(`uicopy: the button after the click — ${JSON.stringify(id)}`);
        const lk = await copy("⧉ link"), want = `${new URL(base).origin}/s/${v.uid}`;
        lk?.got === want ? ok(`uicopy: "⧉ link" copies the permanent link ${want}`) : bad(`uicopy: "⧉ link" — ${JSON.stringify(lk)}, expected ${want}`);
        await go(`/s/${v.uid}`);
        const land = await evalJs(`({ path: location.pathname, pid: document.querySelector('.top .pidw code.pid')?.textContent ?? "" })`);
        land.path === `/p/${plan}` && land.pid === plan ? ok(`uicopy: the permanent link /s/<uid> leads to /p/${plan}`) : bad(`uicopy: the permanent link landed on ${JSON.stringify(land)}`);
        await go("/all");
        const all = await evalJs(`({ pidw: document.querySelectorAll('.top .pidw').length, pids: document.querySelectorAll('.top code.pid').length })`);
        !all.pidw && !all.pids ? ok(`uicopy: "All plans" has no plan id or copy buttons`) : bad(`uicopy: "All plans" header — ${JSON.stringify(all)}`);
        if (errors.length) bad(`uicopy: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "botlead") {
        // the lead of a bot in the People section, the "who" picker and the Feed's author picker: "<bot>, lead <person>" (as the author line
        // names it); the bot's entry in the stage journal carries the lead, a person's entry does not. args: path (/p/<plan>), stage key
        const [path, key] = args, plan = path.split("/")[2];
        await go(path);
        const v = await evalJs(`(async () => { const ppl = await (await fetch('/api/people')).json();
            const bot = ppl.find((p) => p.bot), lead = bot ? ppl.find((p) => p.key === bot.lead.key) : null;
            return { bot: bot ? { key: bot.key, name: bot.name, lead: bot.lead } : null, lead: lead ? { key: lead.key, name: lead.name, bot: lead.bot ?? null, lead: lead.lead ?? null } : null,
                stray: ppl.filter((p) => !p.bot && p.lead).length }; })()`);
        v.bot && v.bot.lead && v.bot.lead.name && v.stray === 0 ? ok(`botlead: the view — bot ${v.bot.key} with lead ${JSON.stringify(v.bot.lead)}, no lead on other people`) : bad(`botlead: the view — ${JSON.stringify(v)}`);
        const wantBot = v.bot ? `${v.bot.name}, lead ${v.bot.lead.name}` : "";
        await evalJs("localStorage.setItem('tools.plan.sec', '\"people\"'); localStorage.setItem('tools.plan.secOpen', 'true')"); await go(path);
        const rows = await evalJs(`[...document.querySelectorAll('.sp .spb .ni')].map((a) => ({ t: a.querySelector('.tt b')?.textContent ?? '', k: a.querySelector('.tt small')?.textContent ?? '' }))`);
        rows.some((r) => r.t === wantBot && r.k === v.bot?.key) ? ok(`botlead: People section — "${wantBot}"`) : bad(`botlead: People section bot row — ${JSON.stringify(rows.slice(0, 8))}, wanted "${wantBot}"`);
        v.lead && rows.some((r) => r.k === v.lead.key && r.t === v.lead.name) ? ok(`botlead: People section — the lead's own row stays "${v.lead.name}"`) : bad(`botlead: People section lead row — ${JSON.stringify(rows.slice(0, 8))}`);
        // the "who" picker on the Gantt: the bot's option names its lead, a person's option stays the plain name
        const who = await evalJs("[...document.querySelectorAll('.ctl select')].flatMap((s) => [...s.options].map((o) => [o.value, o.textContent]))");
        who.some(([k2, t]) => k2 === v.bot?.key && t === wantBot) && (!v.lead || who.some(([k2, t]) => k2 === v.lead.key && t === v.lead.name))
            ? ok(`botlead: the "who" picker names the bot's lead`) : bad(`botlead: "who" options — ${JSON.stringify(who)}`);
        // the bot's entry in the stage journal: the author line carries the lead; a person's entry does not
        await go(`${path}#${key}`);
        const au = await evalJs("[...document.querySelectorAll('.side.open .ev .au')].map((x) => x.textContent)");
        au.some((x) => x.startsWith(wantBot)) ? ok(`botlead: the journal's author line of the bot — "${au.find((x) => x.startsWith(wantBot))}"`) : bad(`botlead: journal authors — ${JSON.stringify(au)}`);
        v.lead && au.filter((x) => x.startsWith(v.lead.name)).length && !au.filter((x) => x.startsWith(v.lead.name)).some((x) => x.includes(", lead "))
            ? ok(`botlead: a person's entry names no lead`) : bad(`botlead: a person's entry — ${JSON.stringify(au)}`);
        // the Feed: the author picker and the bot's row name its lead
        await go(`/feed?plan=${plan}`);
        const fw = await evalJs("[...document.querySelectorAll('select[data-f=who] option')].map((o) => o.textContent)");
        fw.includes(wantBot) ? ok(`botlead: the Feed "author" picker names the bot's lead`) : bad(`botlead: Feed author options — ${JSON.stringify(fw)}`);
        const fa = await evalJs("[...document.querySelectorAll('.feed tr .au')].map((x) => x.textContent)");
        fa.some((x) => x.startsWith(wantBot)) ? ok(`botlead: the Feed row's author names the bot's lead`) : bad(`botlead: Feed authors — ${JSON.stringify(fa)}`);
        if (errors.length) bad(`botlead: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "sideload") {
        // the cross-plan parts come apart from the view (plan-view-light): the view answer has no people/plans/loadAll; the three endpoints
        // answer; the first draw names people from the boot copy; on a quick poll the view is asked every time and the side parts only on
        // the cadence (every sixth poll). args: path (/p/<plan>), a person's name shown in the "who" picker
        const [path, person] = args, plan = path.split("/")[2];
        await go(`${path}?poll=300`);
        const names = await evalJs(`[...document.querySelectorAll('.ctl select option')].map((o) => o.textContent)`);
        names.includes(person) ? ok(`sideload: the first draw names people from the boot copy ("${person}")`) : bad(`sideload: names on the first draw — ${JSON.stringify(names)}`);
        const cnt = (re) => evalJs(`[...performance.getEntriesByType('resource')].filter((e) => ${re}.test(e.name)).length`);
        const VIEW = "/\\/api\\/p\\//", SIDE = "/\\/api\\/(people|plans-index|load-all)/";
        const v0 = await cnt(VIEW), s0 = await cnt(SIDE);
        await until(`[...performance.getEntriesByType('resource')].filter((e) => ${VIEW}.test(e.name)).length >= ${v0 + 6}`, 12000);
        await sleep(400);
        const v1 = await cnt(VIEW), s1 = await cnt(SIDE);
        v1 - v0 >= 6 && s1 - s0 >= 3 && s1 - s0 <= 4 ? ok(`sideload: the view is polled (${v1 - v0} requests) while the side parts come on the cadence (${s1 - s0} requests for 3 parts)`) : bad(`sideload: requests — view ${v0}→${v1}, side ${s0}→${s1}`);
        const v = await evalJs(`(async () => { const w = await (await fetch('/api/p/${plan}')).json();
            const [ppl, ix, la] = await Promise.all(["/api/people", "/api/plans-index", "/api/load-all"].map((u) => fetch(u).then((r) => r.json())));
            return { keys: ["people", "plans", "loadAll"].filter((k) => k in w), people: Array.isArray(ppl) && ppl.length > 0, plans: Array.isArray(ix) && ix.length > 0, load: !!la && typeof la === "object" }; })()`);
        !v.keys.length && v.people && v.plans && v.load ? ok(`sideload: the view has no cross-plan parts; /api/people, /api/plans-index and /api/load-all answer`) : bad(`sideload: view keys ${JSON.stringify(v.keys)}, endpoints ${JSON.stringify([v.people, v.plans, v.load])}`);
        if (errors.length) bad(`sideload: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "subset") {
        // several plans in one Gantt: checks in Plans → "Show together" → /all?plans=…, the canvas has exactly the checked ones; the checks
        // survive a redraw and the set's page has the same ones; "All plans" is all again
        const [path, pick, all] = args, want = pick.split(","), every = all.split(",");
        await go(path); await evalJs("localStorage.setItem('tools.plan.sec', '\"plans\"'); localStorage.setItem('tools.plan.secOpen', 'true')"); await go(path);
        const groups = () => evalJs("[...document.querySelectorAll('.lgroup .k')].map((e) => e.textContent).sort().join(',')");
        for (const n of want) await evalJs(`(() => { const c = document.querySelector('.sp .spb input.ck[data-plan="${n}"]'); c.click(); return !!c; })()`);
        const link = await evalJs("[...document.querySelectorAll('.sp .spb .nr.sel a.ni')].map((a) => a.textContent + ' ' + a.getAttribute('href')).join('|')");
        link.includes(`Show together (${want.length})`) && want.every((n) => decodeURIComponent(link).includes(n)) ? ok(`set: link "${link.split(" /")[0]}"`) : bad(`set: link — "${link}"`);
        await evalJs("document.querySelector('.sp .spb .nr.sel a.ni').click()");
        await until(`location.pathname.endsWith('/all') && new URLSearchParams(location.search).get('plans') !== null && document.querySelectorAll('.lgroup').length > 0`, 10000);
        const got = await groups();
        got === [...want].sort().join(",") ? ok(`set: the canvas has exactly ${got}`) : bad(`set: the canvas has "${got}", expected ${[...want].sort().join(",")}`);
        const title = await evalJs("document.querySelector('.top h1')?.textContent ?? ''");
        title === "Selected plans" ? ok("set: the title is \"Selected plans\"") : bad(`set: title "${title}"`);
        const checked = await evalJs("[...document.querySelectorAll('.sp .spb input.ck:checked')].map((c) => c.dataset.plan).sort().join(',')");
        checked === [...want].sort().join(",") ? ok("set: the set's page has the same ones checked") : bad(`set: checked "${checked}"`);
        // the group order is as in the address; ↓ on the first swaps it with the next and replaces the address (no history entry)
        const order = () => evalJs("[...document.querySelectorAll('.lgroup .k')].map((e) => e.textContent).join(',')");
        const o1 = await order(), h1 = await evalJs("history.length");
        o1 === want.join(",") ? ok(`set: the group order is as in the address (${o1})`) : bad(`set: order "${o1}", expected ${want.join(",")}`);
        await evalJs("document.querySelector('.lgroup .mvb[data-move=\"1\"]').click()");
        const swapped = [want[1], want[0], ...want.slice(2)].join(",");
        await until(`[...document.querySelectorAll('.lgroup .k')].map((e) => e.textContent).join(',') === ${JSON.stringify(swapped)}`, 10000);
        const o2 = await order(), q2 = await evalJs("new URLSearchParams(location.search).get('plans')"), h2 = await evalJs("history.length");
        o2 === swapped && q2 === swapped && h2 === h1 ? ok(`set: ↓ gives order ${o2}, address plans=${q2}, the same history`) : bad(`set: after ↓ order "${o2}", plans="${q2}", history ${h1} → ${h2}`);
        const upFirst = await evalJs("document.querySelector('.lgroup .mvb[data-move=\"-1\"]').disabled");
        upFirst ? ok("set: ↑ on the first group is disabled") : bad("set: ↑ on the first group is enabled");
        // view: save, ✎ → a new name (Enter) survives a reload; ✎ → Esc keeps the old name
        await evalJs("localStorage.removeItem('tools.plan.views'); localStorage.setItem('tools.plan.sec', '\"views\"'); localStorage.setItem('tools.plan.secOpen', 'true')");
        await go(`/all?plans=${encodeURIComponent(swapped)}`); await until("document.querySelector('.sp .spb button.add')", 10000);
        await evalJs("document.querySelector('.sp .spb button.add').click()");
        const vname = () => evalJs("document.querySelector('.sp .spb a.ni .tt b')?.textContent ?? ''");
        await evalJs("document.querySelector('.sp .spb a.ni [data-act=rename]').click()");
        await until("document.activeElement?.classList.contains('vname')", 5000);
        await evalJs("(() => { const i = document.activeElement; i.value = 'My set'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return 1; })()");
        await go(`/all?plans=${encodeURIComponent(swapped)}`); await until("document.querySelector('.sp .spb a.ni')", 10000);
        const vn = await vname();
        vn === "My set" ? ok("view: renamed, the name survived a reload") : bad(`view: name "${vn}"`);
        await evalJs("document.querySelector('.sp .spb a.ni [data-act=rename]').click()");
        await until("document.activeElement?.classList.contains('vname')", 5000);
        await evalJs("(() => { const i = document.activeElement; i.value = 'do not save'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; })()");
        const vn2 = await vname();
        vn2 === "My set" ? ok("view: Esc keeps the old name") : bad(`view: after Esc the name is "${vn2}"`);
        const vh = await evalJs("document.querySelector('.sp .spb a.ni').getAttribute('href')");
        decodeURIComponent(vh).includes(`plans=${swapped}`) ? ok("view: the set's order is kept in the view") : bad(`view: the view's address "${vh}"`);
        await go("/all"); await until("document.querySelectorAll('.lgroup').length > 0", 10000);
        const allG = await groups();
        allG === [...every].sort().join(",") ? ok(`set: "All plans" is all (${allG})`) : bad(`set: "All plans" is "${allG}", expected ${[...every].sort().join(",")}`);
        if (errors.length) bad(`set: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "parked") {
        // parked: a whole plan is in the "parked" group of the Plans panel, the Gantt has no date axis (no months and no "today"), the stage panel shows
        // "parked · ≈ N"; a parked stage in a live plan has no bar, with a label; Hanging has a mark
        const [planPath, plan, itemPath, livePath, n] = args;
        await go(planPath); await evalJs("localStorage.setItem('tools.plan.sec', '\"plans\"'); localStorage.setItem('tools.plan.secOpen', 'true'); localStorage.removeItem('tools.plan.grp')"); await go(planPath);
        const g = await evalJs(`(() => { const out = {}; let cur = null; for (const el of document.querySelector('.sp .spb').querySelectorAll('.ng, .ni')) {
            if (el.classList.contains('ng')) { cur = el.childNodes[1]?.textContent; out[cur] = []; } else if (cur) out[cur].push(el.querySelector('small')?.textContent); } return out; })()`);
        g["parked"]?.includes(plan) && !g["mine"]?.includes(plan) ? ok(`parked: ${plan} in the "parked" group`) : bad(`parked: groups — ${JSON.stringify(g)}`);
        const hdr = await evalJs("document.querySelector('.hdr').textContent");
        !/January|February|March|April|May|June|July|August|September|October|November|December|today/.test(hdr) && hdr.includes(`≈ ${n} working days`) ? ok(`parked: the Gantt has no date axis, "≈ ${n} working days"`) : bad(`parked: the canvas header — ${hdr.slice(0, 200)}`);
        const bars = await evalJs("document.querySelectorAll('.body g[data-key] .body rect').length");
        bars > 0 ? ok(`parked: bars by the estimate (${bars})`) : bad("parked: no bars");
        (await evalJs("document.querySelector('.top .closed.park')?.textContent ?? ''")).includes(`≈ ${n}`) ? ok("parked: a mark in the header") : bad("parked: no mark in the header");
        await go(itemPath);
        const pst = await evalJs("document.querySelector('.side.open .stline')?.textContent ?? ''"), dl = await evalJs("document.querySelector('.side.open dl')?.textContent ?? ''");
        /parked · ≈ \d+ working days/.test(pst) && dl.includes("parked") ? ok(`parked: the stage panel — "${pst.split("·").slice(1).join("·").trim()}"`) : bad(`parked: panel — "${pst}" / "${dl.slice(0, 200)}"`);
        await go(livePath);
        const live = await evalJs("(() => { const k = decodeURIComponent(location.hash.slice(1)); const g = document.querySelector(`.body g[data-key='${k}']`); return { text: g?.textContent ?? '', bars: g?.querySelectorAll(':scope > .body rect').length ?? -1, badge: [...document.querySelectorAll('.lrow .own.park')].length, side: document.querySelector('.side.open dl')?.textContent ?? '', outs: document.querySelector('.side.open .flow.outs')?.textContent ?? '' }; })()");
        live.text.includes("parked") && live.bars === 0 && live.badge > 0 && live.side.includes("parked") && /parked · ≈ \d+/.test(live.outs) ? ok("parked: a stage of a live plan has no bar, with a label and a mark; parked outputs have \"≈ N\"") : bad(`parked: a stage of a live plan — ${JSON.stringify(live)}`);
        await go("/hanging");
        (await evalJs("document.querySelector('.hang')?.textContent ?? ''")).includes("parked") ? ok("parked: Hanging has a question with a mark") : bad("parked: Hanging has no mark");
        await go("/all");
        if (errors.length) bad(`parked: page error — ${errors[0].split("\n")[0]}`); else ok("parked: pages without errors (including \"All plans\")");
    } else if (mode === "md") {
        const [path, plainKey, otherKey] = args; // otherKey is a stage with another diagram (race)
        const [p0, key] = path.split("#");
        const mmdReq = "performance.getEntriesByType('resource').filter((e) => e.name.includes('/ui/vendor/mermaid')).length + document.querySelectorAll('script[src*=mermaid]').length";
        // a stage without diagrams: markdown is there, mermaid is not requested
        await go(`${p0}#${plainKey}`);
        const pl = await evalJs(`({ md: !!document.querySelector('.side.open .desc.md, .side.open .desc.miss'), req: ${mmdReq}, lib: typeof marked + typeof DOMPurify })`);
        pl.req === 0 ? ok("md: without a mermaid block the mermaid script is not requested") : bad(`md: mermaid requested without a diagram — ${JSON.stringify(pl)}`);
        pl.lib === "objectfunction" ? ok("md: marked and DOMPurify are loaded") : bad(`md: libraries — ${pl.lib}`);
        await go(path);
        const drawn = await until("document.querySelectorAll('.side.open .mmd.ok').length >= 3 && !!document.querySelector('.side.open .mmd-err')", 20000);
        const m = await evalJs(`(() => { const d = document.querySelector('.side.open .desc'); if (!d) return null; const all = [...d.querySelectorAll('*')];
            const mmd = [...d.querySelectorAll('.mmd')];
            return { md: d.classList.contains('md'), h2: !!d.querySelector('h2'), table: !!d.querySelector('table td'), pre: !!d.querySelector('pre:not(.mmd pre) code'),
                on: all.filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length, js: d.querySelectorAll('a[href^="javascript" i]').length,
                bad: d.querySelectorAll('script, iframe, img, form, input, style, [style]').length, xss: window.__xss ?? null,
                blank: [...d.querySelectorAll('a[href]:not(.sref)')].every((a) => a.target === '_blank' && a.rel === 'noopener noreferrer'),
                mr: !!d.querySelector('a[href*="tools/-/merge_requests/42"]'), bareMr: [...d.querySelectorAll('a')].some((a) => a.textContent.includes('!44')),
                mx: (() => { const r = mmd.map((x) => x.shadowRoot).filter(Boolean); const q = (sel) => r.reduce((n, x) => n + x.querySelectorAll(sel).length, 0);
                    return { img: q('img, foreignObject, image, iframe, script'), on: r.reduce((n, x) => n + [...x.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length, 0),
                        js: q('[href^="javascript" i], [*|href^="javascript" i]'), href: q('a[href], a[*|href]'), hidden: getComputedStyle(document.body).display === 'none',
                        label: r.some((x) => x.textContent.includes('Legendword')) }; })(), kaiten: [...d.querySelectorAll('a[href*="kaiten.ru"]')].map((a) => a.textContent).join(),
                sref: [...d.querySelectorAll('a.sref')].map((a) => a.textContent + ' ' + a.getAttribute('href').replace(location.origin, '')), srefCode: [...d.querySelectorAll('code')].some((c) => c.textContent === 'ex/b' && !c.querySelector('a')), mrCode: [...d.querySelectorAll('code')].some((c) => c.textContent.includes('tools!43') && !c.querySelector('a')),
                svg: mmd.filter((x) => x.shadowRoot?.querySelector('svg')).length, err: mmd.filter((x) => x.querySelector('.mmd-err') && x.querySelector('pre')?.textContent.includes('broken')).length,
                leak: document.querySelectorAll('body > [id*="plan-mmd"], body > svg').length, scripts: document.querySelectorAll('script[src*=mermaid]').length }; })()`);
        if (!m) bad(`md ${path}: the panel did not open`);
        else {
            m.md && m.h2 && m.table && m.pre ? ok("md: heading, table and code in the panel's DOM") : bad(`md: markup — ${JSON.stringify(m)}`);
            !m.on && !m.js && !m.bad && m.xss === null ? ok("md: XSS (onerror, javascript:, script, iframe, form, style) did not pass and did not run") : bad(`md: XSS — ${JSON.stringify(m)}`);
            m.blank ? ok("md: external links open in a new tab, noopener noreferrer (links to stages in this one)") : bad("md: a link without target/rel");
            m.mr && m.mrCode && !m.bareMr ? ok("md: repo!N is a link to the MR; inside `code` and a bare !N (without a repo) are text") : bad(`md: MR links — ${JSON.stringify({ mr: m.mr, mrCode: m.mrCode, bareMr: m.bareMr })}`);
            m.mx.label && !m.mx.img && !m.mx.on && !m.mx.js && !m.mx.href && !m.mx.hidden ? ok("md: mermaid — %%{init loose, themeCSS}%%, click javascript:, <img onerror> in a label did not pass (the label is text)") : bad(`md: XSS through mermaid — ${JSON.stringify(m.mx)}`);
            JSON.stringify(m.sref) === JSON.stringify(["ex/a /p/ex#a"]) && m.srefCode ? ok("md: ex/a in the description is a link to the stage; in `code`, another plan and a bare key are text") : bad(`md: links to stages — ${JSON.stringify({ sref: m.sref, code: m.srefCode })}`);
            m.kaiten === "Kaiten 73584279" ? ok("md: a Kaiten card address is \"Kaiten <id>\"") : bad(`md: Kaiten card — "${m.kaiten}"`);
            drawn && m.svg === 3 ? ok("md: mermaid diagrams (flowchart, gantt, with XSS attempts) are drawn as svg") : bad(`md: ${m.svg} of 3 diagrams as svg (${drawn ? "" : "did not wait them out"})`);
            m.err === 1 ? ok("md: a broken diagram is the source in pre and an error") : bad(`md: broken diagram — ${m.err}`);
            !m.leak && m.scripts === 1 ? ok("md: no temporary mermaid nodes in body, one script") : bad(`md: leaks — ${JSON.stringify({ leak: m.leak, scripts: m.scripts })}`);
        }
        // a link to a stage in the description: a click opens that stage in this same panel, "back" returns
        const t0 = await evalJs("document.querySelector('.side.open h2').textContent");
        await evalJs("document.querySelector('.side.open .desc a.sref').click()"); await sleep(150);
        const t1 = await evalJs("({ h: document.querySelector('.side.open h2')?.textContent, hash: location.hash })");
        await evalJs("history.back()"); await until(`document.querySelector('.side.open h2')?.textContent === ${JSON.stringify(t0)}`, 3000);
        const t2 = await evalJs("({ h: document.querySelector('.side.open h2')?.textContent, hash: location.hash })");
        t1.hash === "#a" && t1.h !== t0 && t2.h === t0 && t2.hash === `#${key}` ? ok("md: a click on a stage link opens it in the panel, \"back\" returns") : bad(`md: following a stage link — ${JSON.stringify({ t0, t1, t2 })}`);
        await until("document.querySelectorAll('.side.open .mmd.ok').length >= 3", 10000);
        // reopening: close and open the same stage, the same diagrams, no duplicates
        const reopen = async () => { await evalJs(`(() => { document.querySelector('.side.open .x').click(); document.querySelector('.lrow[data-key="${key}"]').click(); })()`);
            await until("document.querySelectorAll('.side.open .mmd.ok').length >= 3", 10000); await sleep(300); };
        await reopen(); await reopen();
        const r = await evalJs("({ svg: [...document.querySelectorAll('.side.open .mmd')].filter((x) => x.shadowRoot?.querySelector('svg')).length, all: document.querySelectorAll('.mmd').length, leak: document.querySelectorAll('body > [id*=\"plan-mmd\"], body > svg').length, scripts: document.querySelectorAll('script[src*=mermaid]').length })");
        r.svg === 3 && r.all === 4 && !r.leak && r.scripts === 1 ? ok("md: reopening makes no duplicates and no leaks") : bad(`md: reopening — ${JSON.stringify(r)}`);
        // race: open a stage with diagrams while mermaid loads slowly (network 1 MB/s, cache off), switch to ANOTHER stage with a diagram:
        // its panel has only its own diagram, neither the first one's svg nor an extra block. The bug "insert into the open panel" fails the check here
        await page("Network.enable"); await page("Network.setCacheDisabled", { cacheDisabled: true });
        await go(`${p0}#${plainKey}`);
        await page("Network.emulateNetworkConditions", { offline: false, latency: 50, downloadThroughput: 1024 * 1024, uploadThroughput: 1024 * 1024 });
        await evalJs(`document.querySelector('.lrow[data-key="${key}"]').click()`); await sleep(400);
        const midway = await evalJs("!window.mermaid && document.querySelectorAll('.side.open .mmd:not(.ok)').length >= 3");
        await evalJs(`document.querySelector('.lrow[data-key="${otherKey}"]').click()`);
        await until("!!window.mermaid && document.querySelectorAll('.side.open .mmd.ok').length >= 1", 30000); await sleep(1500);
        await page("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        const g = await evalJs(`(() => { const m = [...document.querySelectorAll('.side.open .mmd')]; const t = m.map((x) => x.shadowRoot?.textContent ?? '').join(' ');
            return { key: location.hash, n: m.length, ok: m.filter((x) => x.classList.contains('ok')).length, mine: t.includes('second-one'), foreign: /Kickoff|Verdict|Legendword|Chore/.test(t),
                leak: document.querySelectorAll('body > [id*="plan-mmd"], body > svg').length }; })()`);
        midway ? ok("md: race — the switch happened while mermaid was loading (the script had not arrived yet)") : bad("md: race — mermaid loaded before the switch, the check proves nothing");
        g.key === `#${otherKey}` && g.n === 1 && g.ok === 1 && g.mine && !g.foreign && !g.leak ? ok("md: switching the stage while mermaid loads leaves only its own diagram in the panel") : bad(`md: race — ${JSON.stringify(g)}`);
        await page("Network.setCacheDisabled", { cacheDisabled: false });
        if (errors.length) bad(`md: page error — ${errors[0].split("\n")[0]}`);
        // the diagram's SVG filter (the second DOMPurify pass) is an expression in svg-filter.js
        const sv = await evalJs(readFileSync(new URL("./svg-filter.js", import.meta.url), "utf8"));
        !sv.esc && !sv.imp && !sv.bs && !sv.cm && !sv.plain && !sv.iset && sv.own ? ok("md: the diagram's <style> — outward url(), @import, image-set and escaped forms (\\75rl(, @\\69mport, u\\rl(, a comment) are cut out; url(#id) stays") : bad(`md: the diagram's <style> — ${JSON.stringify(sv)}`);
        !/fill=/.test(sv.fill) && !/fill=/.test(sv.fillEsc) && /fill="url\(#g\)"/.test(sv.fillOwn) && /marker-end="url\(#m\)"/.test(sv.marker) && !/style=/.test(sv.st) && /style="fill:red"/.test(sv.stOk) && !/href/.test(sv.href)
            ? ok("md: diagram attributes — url(...) only as url(#id); style with an external url and outward links are removed") : bad(`md: diagram attributes — ${JSON.stringify(sv)}`);
        if (errors.length) bad(`md: page error (SVG filter) — ${errors[0].split("\n")[0]}`);
    } else if (mode === "flow") {
        // a stage's inputs and outputs: lists with links; a click opens that stage in this same panel (pushState), the browser's "back"/"forward" go step by step.
        // <path> is with #key (a plan) or without it with [stage to click] ("All plans": the first stage is opened by a click on the row, without a history entry)
        const [path, plan, ins, outs, clickKey] = args; // ins/outs are view keys, comma-separated ("" is empty)
        const groups = !path.includes("#");
        await go(path);
        if (clickKey) { await evalJs(`document.querySelector('.lrow[data-key="${clickKey}"]').click()`); await sleep(150); }
        const rows = () => evalJs(`(() => { const s = document.querySelector('.side.open'); if (!s) return { open: false, hash: location.hash };
            const keys = (c) => [...s.querySelectorAll('.flow.' + c + ' .fr')].map((r) => r.classList.contains('none') ? '—' : r.dataset.key ?? r.textContent);
            return { open: true, h: s.querySelector('h2').textContent, hash: location.hash, ins: keys('ins'), outs: keys('outs'), href: s.querySelector('.flow a.fr')?.href ?? null,
                dot: !!s.querySelector('.flow a.fr .dot'), code: !!s.querySelector('.flow a.fr code'), dates: s.querySelector('.flow a.fr .fd')?.textContent ?? '', sel: document.querySelector('.lrow.sel')?.dataset.key ?? null }; })()`);
        const want = (v) => (v ? v.split(",") : ["—"]);
        const tag = `inputs/outputs ${path}${clickKey ? ` (${clickKey})` : ""}`;
        const r0 = await rows();
        // the panel's links into a new tab (MR, external) have rel noopener noreferrer; the stage has an MR (plan.test.sh: mr c …)
        const rel = await evalJs("({ mr: document.querySelectorAll('.side.open dd a[href*=merge_requests]').length, bad: [...document.querySelectorAll('.side.open a[target=_blank]')].filter((a) => a.rel !== 'noopener noreferrer').length })");
        rel.mr > 0 && !rel.bad ? ok(`${tag}: the MR link in the panel opens in a new tab with noopener noreferrer`) : bad(`${tag}: links into a new tab — ${JSON.stringify(rel)}`);
        r0.open && JSON.stringify(r0.ins) === JSON.stringify(want(ins)) && JSON.stringify(r0.outs) === JSON.stringify(want(outs)) ? ok(`${tag}: inputs ${r0.ins.join(",")}, outputs ${r0.outs.join(",")}`) : bad(`${tag}: ${JSON.stringify(r0)}`);
        r0.dot && r0.code && / · /.test(r0.dates) ? ok(`${tag}: a row has a status dot, key, title, dates and status`) : bad(`${tag}: row — ${JSON.stringify(r0)}`);
        const first = want(ins)[0], firstKey = first.split("/").at(-1);
        r0.href === `${base}/p/${plan}#${firstKey}` ? ok(`${tag}: a row is a plain link to the stage's address`) : bad(`${tag}: href ${r0.href}`);
        // hovering over an input row highlights that stage's chain on the canvas, as for a bar; leaving goes back to the open one's chain
        const hov = await evalJs(`(async () => { const a = document.querySelector('.side.open .flow.ins a.fr'); const self = () => document.querySelector('.body g.self')?.dataset.key ?? null;
            const before = self(), pin = before; a.dispatchEvent(new MouseEvent('mouseenter')); const on = self();
            const probe = { bar: document.querySelector('.body g.probe')?.dataset.key ?? null, row: document.querySelector('.lrow.probe')?.dataset.key ?? null,
                edges: [...document.querySelectorAll('path.dep.probe')].map((p) => p.dataset.from + '>' + p.dataset.to) };
            a.dispatchEvent(new MouseEvent('mouseleave'));
            await new Promise((r) => setTimeout(r, 300)); return { before, pin, on, probe, after: self(), left: document.querySelectorAll('.probe').length }; })()`);
        hov.on === first && hov.after === hov.before && hov.before !== first ? ok(`${tag}: hovering over an input highlights ${first} on the canvas, leaving goes back`) : bad(`${tag}: hover — ${JSON.stringify(hov)}`);
        hov.probe.bar === first && hov.probe.row === first && JSON.stringify(hov.probe.edges) === JSON.stringify([`${first}>${hov.pin}`]) && hov.left === 0
            ? ok(`${tag}: hovering over an input marks the bar ${first} and the link ${first}→${hov.pin}, leaving clears them`) : bad(`${tag}: link marking — ${JSON.stringify(hov)}`);
        await evalJs("document.querySelector('.side.open .flow.ins a.fr').click()"); await sleep(150);
        const r1 = await rows();
        r1.open && (groups || r1.hash === `#${firstKey}`) && r1.h !== r0.h && r1.sel === first ? ok(`${tag}: a click opens ${first} in the same panel, the bar is selected`) : bad(`${tag}: click — ${JSON.stringify(r1)}`);
        await evalJs("history.back()"); await until(`document.querySelector('.side.open h2')?.textContent === ${JSON.stringify(r0.h)}`, 3000);
        const r2 = await rows();
        r2.open && r2.h === r0.h && r2.hash === r0.hash ? ok(`${tag}: "back" returns to the previous stage`) : bad(`${tag}: back — ${JSON.stringify(r2)}`);
        await evalJs("history.forward()"); await until(`document.querySelector('.side.open h2')?.textContent === ${JSON.stringify(r1.h)}`, 3000);
        (await rows()).h === r1.h ? ok(`${tag}: "forward" gives that stage again`) : bad(`${tag}: forward did not bring the stage back`);
        if (errors.length) bad(`${tag}: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "cross") {
        const [plan, key, input, tplan, tkey, naKey] = args;
        const tag = `cross-plan ${plan}/${key} ← ${input}`;
        await go(`/p/${plan}#${key}`);
        const g = await evalJs(`(() => { const bar = document.querySelector('.body g.ghost[data-key="${input}"]'), row = document.querySelector('.lrow.ghost[data-key="${input}"]');
            const arrow = document.querySelector('path.dep[data-from="${input}"][data-to="${key}"]');
            const s = document.querySelector('.side.open'), fr = s && [...s.querySelectorAll('.flow.ins a.fr')].find((a) => a.dataset.key === "${input}");
            return { bar: !!bar, rect: !!bar?.querySelector(':scope > .body > rect'), row: row?.textContent ?? null, rowHref: row?.querySelector('a')?.getAttribute('href') ?? null, arrow: !!arrow,
                inRow: fr ? { href: fr.href, code: fr.querySelector('code')?.textContent, xp: fr.classList.contains('xp'), title: fr.title } : null,
                load: [...document.querySelectorAll('.lrow')].filter((r) => r.dataset.key === "${input}").length }; })()`);
        const want = `${base}/p/${tplan}#${tkey}`;
        g.bar && g.rect && g.arrow && g.row?.includes(input) ? ok(`${tag}: a ghost bar of the input and an arrow to the stage`) : bad(`${tag}: bar — ${JSON.stringify(g)}`);
        g.rowHref && new URL(g.rowHref, base).href === want ? ok(`${tag}: the ghost row is a link to the stage in its plan`) : bad(`${tag}: ghost link ${g.rowHref} (expected ${want})`);
        g.inRow && g.inRow.href === want && g.inRow.code === input && g.inRow.xp && g.inRow.title.includes("plan «") ? ok(`${tag}: the input in the panel is marked with the plan and has a link`) : bad(`${tag}: panel input — ${JSON.stringify(g.inRow)}`);
        g.load === 1 ? ok(`${tag}: the other plan's stage is on the canvas once (not in tracks and load)`) : bad(`${tag}: ${g.load} rows of the other plan's stage`);
        const hov = await evalJs(`(async () => { const a = [...document.querySelectorAll('.side.open .flow.ins a.fr')].find((x) => x.dataset.key === "${input}"); a.dispatchEvent(new MouseEvent('mouseenter'));
            const r = { probe: document.querySelector('.body g.probe')?.dataset.key ?? null, glow: !!document.querySelector('.body g.ghost.glow') }; a.dispatchEvent(new MouseEvent('mouseleave')); await new Promise((r) => setTimeout(r, 300)); return r; })()`);
        hov.probe === input && hov.glow ? ok(`${tag}: hovering over the input highlights the ghost bar`) : bad(`${tag}: hover — ${JSON.stringify(hov)}`);
        if (errors.length) bad(`${tag}: page error — ${errors[0].split("\n")[0]}`);
        await go(`/p/${tplan}#${tkey}`);
        const o = await evalJs(`(() => { const s = document.querySelector('.side.open'); const fr = s && [...s.querySelectorAll('.flow.outs a.fr')].find((a) => a.dataset.key === "${plan}/${key}");
            return fr ? { href: fr.href, xp: fr.classList.contains('xp'), code: fr.querySelector('code')?.textContent } : null; })()`);
        o && o.href === `${base}/p/${plan}#${key}` && o.xp && o.code === `${plan}/${key}` ? ok(`${tag}: the goal card has an output into another plan`) : bad(`${tag}: goal output — ${JSON.stringify(o)}`);
        if (naKey) {
            await go(`/p/${plan}#${naKey}`);
            const na = await evalJs(`(() => { const s = document.querySelector('.side.open'); const r = s?.querySelector('.flow.ins .fr.na'); return r ? { a: r.tagName, text: r.textContent } : null; })()`);
            na && na.a !== "A" && /unavailable/.test(na.text) ? ok(`${tag}: an unavailable input has no link, with a mark`) : bad(`${tag}: unavailable input — ${JSON.stringify(na)}`);
        }
        if (errors.length) bad(`${tag}: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "crossparked") {
        // a parked input from another plan: a ghost without a bar, the label "parked · ≈ N", a link row; the input in the panel is marked with the plan
        const [plan, key, input] = args;
        await go(`/p/${plan}#${key}`);
        const g = await evalJs(`(() => { const bar = document.querySelector('.body g.ghost[data-key="${input}"]'); const row = document.querySelector('.lrow.ghost[data-key="${input}"]');
            const fr = [...(document.querySelector('.side.open')?.querySelectorAll('.flow.ins a.fr') ?? [])].find((a) => a.dataset.key === "${input}");
            return { bar: !!bar, rect: !!bar?.querySelector(':scope > .body > rect'), text: bar?.textContent ?? null, row: !!row?.querySelector('a'), panel: fr?.querySelector('.fd')?.textContent ?? null }; })()`);
        g.bar && !g.rect && /parked · ≈ \d+/.test(g.text ?? "") && g.row ? ok(`cross-plan ${plan}/${key} ← ${input}: a parked input is a ghost without a bar, labelled "parked"`) : bad(`parked input — ${JSON.stringify(g)}`);
        /parked/.test(g.panel ?? "") ? ok(`cross-plan ${plan}/${key} ← ${input}: the panel says "parked"`) : bad(`parked input in the panel — ${JSON.stringify(g)}`);
        if (errors.length) bad(`parked input: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "order") {
        // Gantt row order: the keys of stage rows (without ghosts) top to bottom are exactly the expected ones
        const [path, want] = args;
        await go(path);
        const got = await evalJs("[...document.querySelectorAll('.lrow[data-key]:not(.ghost)')].map((r) => r.dataset.key).join(',')");
        got === want ? ok(`Gantt row order ${path}: ${got}`) : bad(`Gantt row order ${path}: ${got} (expected ${want})`);
        if (errors.length) bad(`row order: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "noest") {
        const [path, withBase] = args;
        await go(path);
        const key = decodeURIComponent(path.split("#")[1]);
        const bar = (k) => evalJs(`(() => { const g = document.querySelector(".body g[data-key='${k}']"); return g ? { bars: g.querySelectorAll(":scope > .body").length, fill: g.querySelectorAll(":scope > .body rect").length, shadow: g.querySelectorAll(":scope > rect[fill='var(--soft)']").length } : null; })()`);
        const a = await bar(key), b = await bar(withBase);
        a && a.bars === 1 && a.fill >= 1 && a.shadow === 0 ? ok(`no estimate: ${key} has one actual bar, no baseline shadow`) : bad(`no estimate: bar ${key} — ${JSON.stringify(a)}`);
        b && b.shadow === 1 ? ok(`no estimate: control, ${withBase} has a baseline shadow`) : bad(`no estimate: control ${withBase} — ${JSON.stringify(b)}`);
        const dl = await evalJs("(() => { const d = document.querySelector('.side.open dl'); if (!d) return null; const o = {}; let k = null; for (const el of d.children) { if (el.tagName === 'DT') k = el.textContent; else if (k) o[k] = el.textContent; } return o; })()");
        dl && /no estimate/.test(dl["effort"] ?? "") && !/estimate \d/.test(dl["effort"] ?? "") && /^none/.test(dl["baseline"] ?? "")
            ? ok(`no estimate: panel — "${dl["effort"]}", baseline "${dl["baseline"]}"`) : bad(`no estimate: panel — ${JSON.stringify(dl)}`);
        if (errors.length) bad(`no estimate: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "flowhidden") {
        // an input hidden by a filter in the address (?who= / ?hide=): a click opens it, the filter is lifted with a note; "back" goes to the previous one;
        // a stage in the address that is not in the view: the panel does not close and says what is missing
        const [path, target] = args;
        await go(path);
        const r0 = await evalJs("({ h: document.querySelector('.side.open h2')?.textContent, search: location.search })");
        await evalJs(`document.querySelector('.side.open .flow a.fr[data-key="${target}"]').click()`); await sleep(300);
        const r1 = await evalJs(`({ open: !!document.querySelector('.side.open'), h: document.querySelector('.side.open h2')?.textContent, hash: location.hash, search: location.search,
            note: document.querySelector('.side.open .gonote')?.textContent ?? '', sel: document.querySelector('.lrow.sel')?.dataset.key ?? null })`);
        r0.search && r1.open && r1.hash === `#${target}` && r1.h !== r0.h && r1.search !== r0.search && /hidden by a filter/.test(r1.note) && r1.sel === target
            ? ok(`input ${target} hidden by a filter: opened in the panel, the filter lifted with the note "${r1.note}"`) : bad(`input hidden by a filter: ${JSON.stringify({ r0, r1 })}`);
        await evalJs("history.back()"); await until(`document.querySelector('.side.open h2')?.textContent === ${JSON.stringify(r0.h)}`, 3000);
        (await evalJs("document.querySelector('.side.open h2')?.textContent")) === r0.h ? ok("input hidden by a filter: \"back\" goes to the previous stage") : bad("input hidden by a filter: \"back\" did not return");
        await evalJs("location.hash = '#nope-nope'"); await sleep(300);
        const r3 = await evalJs("({ open: !!document.querySelector('.side.open'), h: document.querySelector('.side.open h2')?.textContent, note: [...document.querySelectorAll('.side.open .gonote')].map((x) => x.textContent).join() })");
        r3.open && r3.h === r0.h && r3.note.includes("nope-nope") ? ok("a stage that is not in the view: the panel is not closed, a \"not in this view\" note") : bad(`no stage: ${JSON.stringify(r3)}`);
        if (errors.length) bad(`hidden by a filter: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "wide") {
        const [path] = args;
        const W = () => evalJs("(() => { const s = document.querySelector('.side.open'); const r = s?.getBoundingClientRect(); return s ? { w: Math.round(r.width), left: Math.round(r.left), full: s.classList.contains('full'), ls: localStorage.getItem('tools.plan.panelWidth'), iw: innerWidth } : null; })()");
        const withLs = async (v) => { await go(path); await evalJs(`localStorage.clear(); ${v == null ? "" : `localStorage.setItem('plan.panelWidth', ${JSON.stringify(String(v))})`}`); await go(path); return W(); };
        await size(1440, 900);
        let m = await withLs(null);
        m?.w === 340 ? ok("width: 340 px by default") : bad(`default width — ${JSON.stringify(m)}`);
        m = await withLs(500);
        m?.w === 500 && m.ls === "500" ? ok("width: plan.panelWidth from localStorage applied after a reload") : bad(`width from localStorage — ${JSON.stringify(m)}`);
        m = await withLs(5000);
        m?.w === Math.floor(1440 * 0.7) ? ok(`width: more than 70 % of the window is clamped to ${m.w} px`) : bad(`width from above — ${JSON.stringify(m)}`);
        m = await withLs(100);
        m?.w === 320 ? ok("width: less than 320 px is clamped to 320") : bad(`width from below — ${JSON.stringify(m)}`);
        // handle: drag the left edge 150 px to the left, 150 wider and remembered
        await withLs(null);
        const hx = await evalJs("(() => { const r = document.querySelector('.side.open .rz').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 200 }; })()");
        const mouse = (type, x, extra = {}) => page("Input.dispatchMouseEvent", { type, x, y: hx.y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
        await mouse("mouseMoved", hx.x, { buttons: 0, button: "none" }); await mouse("mousePressed", hx.x);
        for (let k = 1; k <= 5; k++) await mouse("mouseMoved", hx.x - 30 * k);
        await mouse("mouseReleased", hx.x - 150); await sleep(100);
        m = await W();
        m?.w === 490 && m.ls === "490" ? ok("width: the handle drags the panel (340 → 490) and remembers") : bad(`width by the handle — ${JSON.stringify(m)}`);
        await evalJs("document.querySelector('.side.open .rz').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))"); await sleep(50);
        m = await W();
        m?.w === 340 && m.ls === null ? ok("width: a double click resets to the default") : bad(`width double click — ${JSON.stringify(m)}`);
        m = await withLs(900);
        await size(1100, 800); await sleep(300);
        const m2 = await W();
        m?.w === 900 && m2?.w === 770 && m2.ls === "900" ? ok("width: a window resize clamps it into the limits (900 → 770), the choice is not lost") : bad(`width resize — ${JSON.stringify({ m, m2 })}`);
        await size(1440, 900); await withLs(null);
        // full screen: ⛶ covers the whole window, the header is sticky, it scrolls to the end; Esc and a second ⛶ go back
        await evalJs("document.querySelector('.side.open .ph .fs').click()"); await sleep(100);
        m = await W();
        const sc = await evalJs(`(() => { const s = document.querySelector('.side.open .sc'); s.scrollTop = s.scrollHeight; const box = s.getBoundingClientRect(), t = s.querySelector('h2').getBoundingClientRect(), last = s.lastElementChild.getBoundingClientRect();
            return { titleTop: Math.round(t.top - box.top), end: Math.round(last.bottom) <= Math.round(Math.min(box.bottom, innerHeight)), fs: !!s.querySelector('.ph .fs') }; })()`);
        m?.full && m.w === m.iw && m.left === 0 ? ok("full screen: ⛶ expands the panel to the whole window") : bad(`full screen — ${JSON.stringify(m)}`);
        sc.titleTop >= 0 && sc.titleTop < 40 && sc.end && sc.fs ? ok("full screen: the header is sticky, it scrolls to the end of the journal") : bad(`full screen scroll — ${JSON.stringify(sc)}`);
        await page("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await sleep(100);
        m = await W();
        m && !m.full && m.w === 340 ? ok("full screen: Esc goes back to the docked panel, the stage is open") : bad(`full screen Esc — ${JSON.stringify(m)}`);
        await evalJs("document.querySelector('.side.open .ph .fs').click()"); await sleep(50);
        await evalJs("document.querySelector('.side.open .ph .fs').click()"); await sleep(50);
        m = await W();
        m && !m.full && m.w === 340 ? ok("full screen: a second ⛶ goes back") : bad(`full screen second time — ${JSON.stringify(m)}`);
        if (errors.length) bad(`width: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "build") {
        const [path] = args;
        await page("Page.navigate", { url: base + path }); await until("!!document.querySelector('.side.open .desc')", 5000); await sleep(300);
        const b = await evalJs("({ md: !!document.querySelector('.side.open .desc.md h2'), table: !!document.querySelector('.side.open .desc.md table'), note: document.querySelectorAll('.side.open .mmd .mmd-note').length, src: document.querySelectorAll('script[src]').length, xss: window.__xss ?? null })");
        b.md && b.table && b.xss === null ? ok("build: the description is markdown (the libraries are inlined into the file)") : bad(`build: description — ${JSON.stringify(b)}`);
        b.note === 4 && b.src === 0 ? ok("build: without a server the diagrams are source with a note, no external scripts") : bad(`build: diagrams — ${JSON.stringify(b)}`);
        if (errors.length) bad(`build: page error — ${errors[0].split("\n")[0]}`);
    } else if (mode === "mdall" || mode === "mdbuild") {
        // inline markdown: what is there and what must not be in one .mdi (the XSS set is as for the panel)
        const INSPECT = `(el) => { if (!el) return null; const all = [...el.querySelectorAll('*')];
            return { b: !!el.querySelector('strong'), em: !!el.querySelector('em'), del: !!el.querySelector('del, s'),
                code: [...el.querySelectorAll('code')].some((c) => c.textContent === 'code mx/b' && !c.querySelector('a')),
                link: [...el.querySelectorAll('a[href="https://example.com/l"]')].every((a) => a.target === '_blank' && a.rel === 'noopener noreferrer') && !!el.querySelector('a[href="https://example.com/l"]'),
                mr: !!el.querySelector('a[href*="tools/-/merge_requests/42"]'), sref: [...el.querySelectorAll('a.sref')].map((a) => a.textContent).join(),
                block: el.querySelectorAll('p, div, h1, h2, h3, h4, h5, h6, table, ul, ol, li, pre, blockquote, br, hr').length,
                plain: el.textContent.includes('# Heading') && el.textContent.includes('| a | b |') && el.textContent.includes('- item') && el.textContent.includes('raw'),
                on: all.filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length, js: el.querySelectorAll('a[href^="javascript" i]').length,
                bad: el.querySelectorAll('script, iframe, img, form, input, style, [style], [class]:not(a.sref)').length }; }`;
        const fine = (m) => m && m.b && m.em && m.del && m.code && m.link && m.mr && m.sref === "mx/a" && !m.block && m.plain && !m.on && !m.js && !m.bad;
        const check = async (what, sel) => {
            const r = await evalJs(`(() => { const I = ${INSPECT}; const el = ${sel}; return { m: I(el), xss: window.__xss ?? null, hidden: getComputedStyle(document.body).display === 'none' }; })()`);
            fine(r.m) && r.xss === null && !r.hidden ? ok(`mdall: ${what} — bold, italic, strikethrough, \`code\`, link, repo!N, plan/key; block markup as text; XSS did not pass`)
                : bad(`mdall: ${what} — ${JSON.stringify(r)}`);
        };
        // block markdown outside the panel (the plan description, the close reason): heading, table, mermaid, XSS
        const BLOCK = `(d, mmd) => { if (!d) return null; const all = [...d.querySelectorAll('*')];
            return { h2: !!d.querySelector('h2'), table: !!d.querySelector('table td'), mr: !!d.querySelector('a[href*="tools/-/merge_requests/42"]'),
                sref: [...d.querySelectorAll('a.sref')].map((a) => a.textContent).join(), mmd: d.querySelectorAll(mmd).length,
                on: all.filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length, js: d.querySelectorAll('a[href^="javascript" i]').length,
                bad: d.querySelectorAll('script, iframe, img, form, input, style, [style]').length, xss: window.__xss ?? null }; }`;
        const blockOk = (b) => b && b.h2 && b.table && b.mr && b.sref === "mx/a" && b.mmd === 1 && !b.on && !b.js && !b.bad && b.xss === null;
        if (mode === "mdbuild") {
            await page("Page.navigate", { url: base + args[0] }); await until("!!document.querySelector('.aboutbox .md')", 5000); await sleep(300);
            const b = await evalJs(`(${BLOCK})(document.querySelector('.aboutbox > .note .md'), '.mmd .mmd-note')`);
            blockOk(b) ? ok("mdbuild: the plan description is markdown (the libraries are inlined), the diagram is source with a note") : bad(`mdbuild: plan description — ${JSON.stringify(b)}`);
            if (errors.length) bad(`mdbuild: page error — ${errors[0].split("\n")[0]}`);
        } else {
            const [plan, closed] = args;
            await go(`/p/${plan}`);
            await evalJs("[...document.querySelectorAll('.top .tb')].find((b) => b.textContent.includes('about the plan'))?.click()");
            await until("!!document.querySelector('.aboutbox:not([hidden]) .mmd.ok')", 20000);
            const a = await evalJs(`(${BLOCK})(document.querySelector('.aboutbox > .note .md'), '.mmd.ok')`);
            blockOk(a) ? ok("mdall: the plan description — heading, table, repo!N, plan/key, mermaid svg; XSS did not pass") : bad(`mdall: plan description — ${JSON.stringify(a)}`);
            // Gantt tooltip: inline markdown; truncation at 160 is by text, a link and **bold** are not broken
            const tip = async (key) => { await evalJs(`(() => { const g = document.querySelector('.pg svg g[data-key="${key}"]'); const r = g.getBoundingClientRect();
                g.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: r.x + 5, clientY: r.y + 5 })); })()`); await sleep(50); };
            await tip("a"); await check("Gantt tooltip", "document.querySelector('.tip .d .mdi')");
            await check("Gantt tooltip — the \"why\" of a wait", "document.querySelector('.tip .w .mdi')"); // truncation at 160 is on stage d below
            for (const [sel, what] of [[".tip .d .mdi", "description"], [".tip .w .mdi", "\"why\""]]) {
                await tip("d");
                const td = await evalJs("(() => { const e = document.querySelector('" + sel + "'); return e && { len: e.textContent.length, end: e.textContent.endsWith('…'), cut2: !!e.querySelector('a[href$=\"cut2\"]'), part: e.textContent.includes('link across'), title: e.title.includes('tail') }; })()");
                td && td.len <= 160 && td.end && !td.cut2 && !td.part ? ok(`mdall: tooltip, ${what} — truncated by text without markup, a link at the border is not broken (wholly past "…")`) : bad(`mdall: tooltip truncation, ${what} — ${JSON.stringify(td)}`);
            }
            await tip("e");
            const te = await evalJs("(() => { const e = document.querySelector('.tip .d .mdi'); return e && { len: e.textContent.length, end: e.textContent.endsWith('…'), strong: !!e.querySelector('strong'), stars: e.textContent.includes('**') }; })()");
            te && te.len <= 160 && te.end && te.strong && !te.stars ? ok("mdall: tooltip — **bold** across the truncation border stays bold, no asterisks") : bad(`mdall: bold truncation — ${JSON.stringify(te)}`);
            // stage panel: the journal (why, effect, log entry text), the wait and the effect in the header
            const checkAll = async (what, sel, n) => {
                const r = await evalJs(`(() => { const I = ${INSPECT}; return { m: [...${sel}].map(I), xss: window.__xss ?? null }; })()`);
                r.m.length >= n && r.m.every(fine) && r.xss === null ? ok(`mdall: ${what} (${r.m.length}) — inline markdown, block markup as text, XSS did not pass`) : bad(`mdall: ${what} — ${JSON.stringify(r).slice(0, 600)}`);
            };
            await go(`/p/${plan}#a`); await until("!!document.querySelector('.side.open .ev')", 5000);
            await checkAll("panel — journal: why (review)", "document.querySelectorAll('.side.open .ev .m .mdi')", 1);
            await checkAll("panel — \"waits for a decision — …\"", "document.querySelectorAll('.side.open dd > .mdi')", 1);
            await go(`/p/${plan}#b`); await until("!!document.querySelector('.side.open .ev')", 5000);
            await checkAll("panel — journal: effect and log entry", "document.querySelectorAll('.side.open .ev .m .mdi')", 2);
            await checkAll("panel — effect", "document.querySelectorAll('.side.open dd > .mdi')", 1);
            if (errors.length) bad(`mdall: panel — page error — ${errors[0].split("\n")[0]}`);
            // truncation by code points: an emoji (a surrogate pair) at the border is not broken
            await go(`/p/${plan}`); await tip("f");
            const tf = await evalJs(String.raw`(() => { const e = document.querySelector('.tip .d .mdi'); if (!e) return null; const t = e.textContent;
                return { cp: [...t].length, end: t.endsWith('…'), lone: /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t) }; })()`);
            tf && tf.cp <= 160 && tf.end && !tf.lone ? ok("mdall: tooltip — truncation by code points, an emoji is not split in half") : bad(`mdall: emoji truncation — ${JSON.stringify(tf)}`);
            await go(`/p/${closed}`);
            await evalJs("[...document.querySelectorAll('.top .tb')].find((b) => b.textContent.includes('about the plan'))?.click()");
            await until("!!document.querySelector('.aboutbox:not([hidden]) .closed-why .mmd.ok')", 20000);
            const c = await evalJs(`(${BLOCK})(document.querySelector('.aboutbox .closed-why .md'), '.mmd.ok')`);
            blockOk(c) ? ok("mdall: the plan's close reason — markdown with mermaid; XSS did not pass") : bad(`mdall: close reason — ${JSON.stringify(c)}`);
            if (errors.length) bad(`mdall: Gantt — page error — ${errors[0].split("\n")[0]}`);
            // Hanging: why is whole; the description is truncated at 220, the full text in title
            await go("/hanging");
            const row = `[...document.querySelectorAll('.hang tr')].find((t) => t.querySelector('.kid a')?.textContent === '${plan}/KEY')`;
            await check("Hanging — why", `${row.replace("KEY", "a")}?.querySelector('.why .mdi')`);
            const hn = await evalJs(`(() => { const e = ${row.replace("KEY", "d")}?.querySelector('.note .mdi'); return e && { len: e.textContent.length, end: e.textContent.endsWith('…'), cut2: !!e.querySelector('a[href$="cut2"]'), cut: !!e.querySelector('a[href$="/cut"]'), part: e.textContent.includes('long link'), title: e.title.includes('tail') && !e.title.includes('](') }; })()`);
            hn && hn.len <= 220 && hn.end && hn.cut2 && !hn.cut && !hn.part && hn.title ? ok("mdall: Hanging — the description is truncated by text (220): a link before the border is whole, one at the border is past \"…\"; the full text is in title")
                : bad(`mdall: Hanging truncation — ${JSON.stringify(hn)}`);
            const ha = await evalJs(`(() => { const e = ${row.replace("KEY", "a")}?.querySelector('.note .mdi'); return e && { len: e.textContent.length, b: !!e.querySelector('strong'), xss: window.__xss ?? null, bad: e.querySelectorAll('script, iframe, img, style, [style]').length }; })()`);
            ha && ha.len <= 220 && ha.b && ha.xss === null && !ha.bad ? ok("mdall: Hanging — the description is inline markdown, truncated, without XSS") : bad(`mdall: Hanging description — ${JSON.stringify(ha)}`);
            if (errors.length) bad(`mdall: Hanging — page error — ${errors[0].split("\n")[0]}`);
            // Done: a milestone's effect and a log entry (unfolded)
            await go("/done?since=2020-01-01");
            await evalJs("(() => { const c = document.querySelector('input[data-f=all]'); if (c && !c.checked) c.click(); })()"); await sleep(100);
            await check("Done — effect", "[...document.querySelectorAll('.done tr.ms .why')].map((e) => e.querySelector('.mdi')).find(Boolean)");
            await check("Done — log entry", "[...document.querySelectorAll('.done tr.sub td:nth-child(2) > .mdi')][0]");
            if (errors.length) bad(`mdall: Done — page error — ${errors[0].split("\n")[0]}`);
            // Feed: event text (why), effect, log entry, park reason
            await go(`/feed?plan=${plan}`);
            const feedSel = (cond) => `[...document.querySelectorAll('.feed tr')].filter((t) => ${cond}).map((t) => t.querySelector('td:last-child > .mdi')).find(Boolean)`;
            // review is now a question to the stage: a "question" row (ask) with text
            await check("Feed — why (review → question)", feedSel("t.querySelector('.evk.review, .evk.ask') && t.querySelector('td.p a')?.textContent === '" + plan + "/a'"));
            await check("Feed — log entry", feedSel("t.querySelector('.evk.log')"));
            await check("Feed — effect", "[...document.querySelectorAll('.feed tr')].find((t) => t.querySelector('.evk.done'))?.querySelector('.why .mdi')");
            await check("Feed — park reason", feedSel("t.classList.contains('pk')"));
            if (errors.length) bad(`mdall: Feed — page error — ${errors[0].split("\n")[0]}`);
            // 500 rows: Feed and Done from real records, multiplied with different text (cold cache), and a redraw
            const perf = await evalJs(`(async () => {
                const tm = async (f) => { const t0 = performance.now(); f(); await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); return Math.round(performance.now() - t0); };
                const host = document.createElement('div'); host.style.cssText = 'position:fixed;inset:0;opacity:0'; document.body.append(host);
                const fv = await (await fetch('/api/feed')).json(), dv = await (await fetch('/api/done?since=2020-01-01')).json();
                const many = (rows, f) => Array.from({ length: 500 }, (_, n) => f(rows[n % rows.length], n));
                const md = (fv.rows.find((r) => r.src === 'log') ?? fv.rows[0]).text; // the test's inline set: bold, code, links, XSS
                const feed = { ...fv, rows: many(fv.rows, (r, n) => ({ ...r, text: md + ' #' + n, effect: r.effect ? r.effect + ' #' + n : r.effect })) };
                const done = { ...dv, rows: many(dv.rows, (r, n) => ({ ...r, id: r.kind === 'log' ? 'L-' + (n + 1000) : r.id, title: r.kind === 'log' ? r.title + ' #' + n : r.title, effect: r.effect ? r.effect + ' #' + n : r.effect })) };
                const out = { feedCold: await tm(() => renderFeed(host, feed, {})), feedWarm: await tm(() => renderFeed(host, feed, {})),
                    doneCold: await tm(() => renderDone(host, done, { allLogs: true })), doneWarm: await tm(() => renderDone(host, done, { allLogs: true })),
                    rows: host.querySelectorAll('.mdi').length };
                renderFeed(host, feed, {}); out.feedMdi = host.querySelectorAll('.feed .mdi').length;
                const bare = { ...feed, rows: feed.rows.map((r) => ({ ...r, text: 'just text ' + r.id, effect: null })) };
                out.feedPlain = await tm(() => renderFeed(host, bare, {}));
                host.remove(); return out; })()`);
            // the limit is against a pathology, not against a slow machine: relative to rendering without markup on the same machine
            // (on a busy CI runner everything is several times slower, an absolute 3 s flapped there), but not less than 3 s
            const lim = Number(process.env.PLAN_MD_PERF_MS ?? Math.max(3000, 10 * perf.feedPlain));
            perf.feedMdi >= 500 && Math.max(perf.feedCold, perf.doneCold) < lim ? ok(`mdall: 500 rows — Feed ${perf.feedCold} ms (again ${perf.feedWarm}, without markup ${perf.feedPlain}), Done ${perf.doneCold} ms (again ${perf.doneWarm}); Feed rows with markup ${perf.feedMdi}`)
                : bad(`mdall: 500 rows — ${JSON.stringify(perf)} (limit ${lim} ms)`);
            if (errors.length) bad(`mdall: 500 rows — page error — ${errors[0].split("\n")[0]}`);
        }
    } else if (mode === "shot") {
        const [path, w, hgt, out] = args;
        await size(Number(w), Number(hgt));
        await go(path);
        // SHOT_LS is JSON { key: value } put into localStorage before the shot (the page reloads with it)
        if (process.env.SHOT_LS) { await evalJs(`Object.entries(${process.env.SHOT_LS}).forEach(([k, v]) => localStorage.setItem(k, JSON.stringify(v)))`); await go(path); }
        if (process.env.SHOT_JS) await evalJs(process.env.SHOT_JS); // an action before the shot (open a section, hover…)
        await sleep(300);
        const { data } = await page("Page.captureScreenshot", { format: "png" });
        writeFileSync(out, Buffer.from(data, "base64"));
        errors.length ? bad(`shot ${path}: page error — ${errors[0].split("\n")[0]}`) : ok(`shot ${path} ${w}×${hgt} → ${out}`);
    } else if (mode === "qparts") {
        const [path, qid, stagePath] = args;
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const card = `document.querySelector('.qc[data-q="${qid}"]')`;
        await go(path);
        (await until(`!!${card}`, 10000)) ? ok(`parts: the window is drawn, card ${qid}`) : bad(`parts: no card ${qid} ${errors[0] ?? ""}`);
        const initial = await evalJs(`(() => { const c = ${card}; if (!c) return null; const ps = [...c.querySelectorAll('.qpart')];
            return { parts: ps.length, titles: ps.map((p) => p.querySelector('.qh')?.textContent ?? ''), desc: c.querySelectorAll('.qod').length,
                strong: !!c.querySelector('.qod strong'), rec: c.querySelectorAll('.qrec').length, radios: c.querySelectorAll('input[type=radio]').length,
                checks: c.querySelectorAll('input[type=checkbox]').length, selected: [...c.querySelectorAll('.qpart input')].filter((x) => x.checked).length,
                disabled: c.querySelector('button[data-act=answer]')?.disabled, progress: c.querySelector('.qprogress')?.textContent ?? '',
                payload: c.textContent.includes('<img src=x onerror=window.__xss=7>'), img: !!c.querySelector('img'), xss: window.__xss ?? null,
                bad: [...c.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length }; })()`);
        initial?.parts === 3 && initial.titles.every((t, n) => t.includes(`${n + 1}.`) && t.includes(`P${n + 1}`)) && initial.desc >= 2 && initial.strong
            && initial.rec === 3 && initial.radios === 2 && initial.checks === 2 && initial.selected === 0 && initial.disabled && initial.progress === "answered 0 of 3"
            ? ok("parts: three parts, options with notes, radio/checkbox, \"recommend\" without preselection, an empty answer is blocked")
            : bad(`parts: the initial card — ${JSON.stringify(initial)}`);
        initial?.payload && !initial.img && !initial.bad && initial.xss === null ? ok("parts: <img onerror> in a label is text, not a DOM element, and did not run")
            : bad(`parts: harmful label — ${JSON.stringify(initial)}`);
        // Parts 1 and 3 are filled together: one option and own text; part 2 stays empty. One button gives one answer write.
        await evalJs(`(() => { const c = ${card}; c.querySelector('.qpart[data-part="1"] input[type=radio]').click();
            const ta = c.querySelector('.qpart[data-part="3"] textarea'); ta.value = 'answer to the **third** from the window'; ta.dispatchEvent(new Event('input')); })()`);
        (await evalJs(`${card}?.querySelector('button[data-act=answer]')?.disabled === false`)) ? ok("parts: the filled parts unblocked the one \"Answer\" button") : bad("parts: the button was not unblocked");
        await evalJs(`${card}.querySelector('button[data-act=answer]').click()`);
        (await until(`${card}?.querySelector('.qprogress')?.textContent === 'answered 2 of 3'`, 8000))
            ? ok("parts: parts 1 and 3 written in one answer, answered 2 of 3") : bad(`parts: partial answer — ${await evalJs(`${card}?.querySelector('.err')?.textContent ?? ${card}?.textContent ?? ''`)}`);
        const partial = await evalJs(`(() => { const c = ${card}; if (!c) return null; return { open: c.classList.contains('open'), answered: c.querySelectorAll('.qpart .qa').length,
            first: c.querySelector('.qpart[data-part="1"] .qa')?.textContent ?? '', third: c.querySelector('.qpart[data-part="3"] .qa')?.textContent ?? '',
            strong: !!c.querySelector('.qpart[data-part="3"] .qa strong'), secondForm: !!c.querySelector('.qpart[data-part="2"] textarea') }; })()`);
        partial?.open && partial.answered === 2 && /\[1\]/.test(partial.first) && /answer to the \*\*third\*\* from the window|answer to the third from the window/.test(partial.third) && partial.strong && partial.secondForm
            ? ok("parts: current answers at parts 1 and 3, part 2 has a form; the question stays open") : bad(`parts: after a partial answer — ${JSON.stringify(partial)}`);
        await go(stagePath);
        const panel = await evalJs(`(() => { const s = document.querySelector('.side.open'); const q = [...(s?.querySelectorAll('.qflow a.fr') ?? [])].find((a) => a.getAttribute('href')?.endsWith('#q-${qid.replace("/Q-", "-")}'));
            return s && q && { wait: s.querySelector('.stline')?.textContent ?? '', text: q.textContent, title: q.getAttribute('title') ?? '' }; })()`);
        panel?.wait.includes("waits for a decision") && panel.text.includes("answered 2 of 3") && ["P1", "P2", "P3"].every((x) => panel.text.includes(x))
            ? ok("parts: the stage panel has the part titles and \"answered 2 of 3\", the stage still waits") : bad(`parts: the panel after a partial answer — ${JSON.stringify(panel)}`);
        await go(path);
        await evalJs(`(() => { const c = ${card}; c.querySelector('.qpart[data-part="2"] input[type=checkbox]').click(); c.querySelector('button[data-act=answer]').click(); })()`);
        (await until(`${card}?.classList.contains('answered')`, 8000)) ? ok("parts: the answer to part 2 closed the question") : bad(`parts: the last part did not close the question — ${await evalJs(`${card}?.querySelector('.err')?.textContent ?? ''`)}`);
        await evalJs(`${card}.querySelector('.qpart[data-part="1"] button[data-act=edit-part]').click()`);
        await evalJs(`(() => { const c = ${card}; c.querySelector('.qpart[data-part="1"] input[type=radio][value="2"]').click(); c.querySelector('button[data-act=answer]').click(); })()`);
        (await until(`${card}?.querySelector('.qpart[data-part="1"] .qa')?.textContent.includes('[2]') && !${card}?.querySelector('.qpart[data-part="1"] textarea')`, 8000))
            ? ok("parts: the answer of an answered part changed, the edit mode closed") : bad(`parts: changing a part's answer — ${await evalJs(`${card}?.querySelector('.err')?.textContent ?? ${card}?.textContent ?? ''`)}`);
        await evalJs("document.querySelector('.qtabs .qtab[data-tab=done]').click()");
        (await until(`document.querySelector('.qtabs .qtab.on')?.dataset.tab === 'done' && !!${card}?.classList.contains('answered')`, 8000))
            ? ok("parts: a fully answered question is on the \"Answered and dropped\" tab") : bad(`parts: the question did not move to "Answered and dropped" — ${await evalJs("location.href")}`);
        if (errors.length) bad(`parts: page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`);
        else ok("parts: no page errors and no CSP violations");
    } else if (mode === "questions") {
        const dropped = args.find((x) => x.startsWith("dropped="))?.slice(8) ?? null;
        const [path, qOpt, qText, qNo, shell] = args.filter((x) => !x.startsWith("dropped="));
        const D = shell ? "document.querySelector('iframe')?.contentDocument" : "document";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        if (shell) { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(path)}` }); }
        else await go(path);
        const card = (id) => `${D}?.querySelector('.qc[data-q="${id}"]')`;
        const drawn = await until(`!!${card(qOpt)}`, 10000);
        drawn ? ok(`questions${shell ? " (shell)" : ""}: the window is drawn, card ${qOpt}`) : bad(`questions${shell ? " (shell)" : ""}: no card ${qOpt} ${errors[0] ?? ""}`);
        const st = await evalJs(`(() => { const d = ${D}; const c = d.querySelector('.qc[data-q="${qOpt}"]'); return c && { md: !!c.querySelector('.qt.md, .desc.md'), opts: c.querySelectorAll('ol.qo li').length,
            btn: c.querySelectorAll('button[data-act=option]').length, bad: [...d.querySelectorAll('.qc *')].filter((e) => /^(script|iframe|img|object|embed|form)$/i.test(e.localName) || [...e.attributes].some((a) => /^on/i.test(a.name))).length,
            xss: (d.defaultView.__xss ?? window.__xss) ?? null, mine: d.querySelector('.qs h3')?.textContent ?? "" }; })()`).catch((e) => ({ err: e.message }));
        st?.md && st.opts >= 2 && st.btn >= 2 && !st.bad && st.xss === null ? ok(`questions: the text is markdown, options are buttons, harmful markup is not in the DOM and did not run`) : bad(`questions: card — ${JSON.stringify(st)}`);
        if (qNo) {
            const n = await evalJs(`(() => { const c = ${card(qNo)}; return c ? c.querySelectorAll('button[data-act], textarea').length : -1; })()`);
            n === 0 ? ok(`questions: ${qNo} without rights has no write buttons`) : bad(`questions: ${qNo} has ${n} write buttons (expected 0)`);
        }
        await evalJs(`${card(qOpt)}.querySelector('button[data-act=option]').click()`);
        (await until(`${card(qOpt)}?.classList.contains('answered')`, 8000)) ? ok(`questions: an answer with an option from the window, ${qOpt} is answered`) : bad(`questions: ${qOpt} did not become answered — ${await evalJs(`${card(qOpt)}?.querySelector('.err')?.textContent ?? ''`)}`);
        await evalJs(`(() => { const c = ${card(qText)}; const ta = c.querySelector('textarea'); ta.value = 'answer **from the window** <img src=x onerror="window.__xss=1">'; ta.dispatchEvent(new Event('input')); c.querySelector('button[data-act=answer]').click(); })()`);
        (await until(`${card(qText)}?.classList.contains('answered')`, 8000)) ? ok(`questions: own text from the window, ${qText} is answered`) : bad(`questions: ${qText} did not become answered — ${await evalJs(`${card(qText)}?.querySelector('.err')?.textContent ?? ''`)}`);
        const ans = await evalJs(`(() => { const c = ${card(qText)}; const a = c?.querySelector('.qa'); return a && { strong: !!a.querySelector('strong'), img: !!a.querySelector('img'), xss: (${D}.defaultView.__xss ?? null) }; })()`);
        ans?.strong && !ans.img && ans.xss === null ? ok("questions: the answer is shown as markdown, harmful markup in the answer did not run") : bad(`questions: the answer in the card — ${JSON.stringify(ans)}`);
        // tabs: two, "Open" is selected, counters in the labels; ones answered from the window stay on the tab (until a move)
        const tabs = await evalJs(`(() => { const d = ${D}; return [...d.querySelectorAll('.qtabs .qtab')].map((a) => ({ t: a.dataset.tab, on: a.classList.contains('on'), text: a.textContent, href: a.getAttribute('href') })); })()`);
        tabs?.length === 2 && tabs[0].t === "open" && tabs[0].on && /^Open \(\d+\)$/.test(tabs[0].text) && /^Answered and dropped \(\d+\)$/.test(tabs[1].text) && /[?&]state=done(&|$)/.test(tabs[1].href)
            ? ok(`questions: tabs — ${tabs.map((x) => x.text).join(" · ")}`) : bad(`questions: tabs — ${JSON.stringify(tabs)}`);
        // change the answer with own text: the previous one is visible, the current one is new, harmful markup did not run
        await evalJs(`${card(qOpt)}.querySelector('button[data-act=edit]').click()`);
        (await until(`!!${card(qOpt)}?.querySelector('textarea')`, 3000)) ? ok(`questions: "change answer" opens the input at ${qOpt}`) : bad(`questions: "change answer" did not open the input at ${qOpt}`);
        await evalJs(`(() => { const c = ${card(qOpt)}; const ta = c.querySelector('textarea'); ta.value = 'new **answer** <img src=x onerror="window.__xss=2">'; ta.dispatchEvent(new Event('input')); c.querySelector('button[data-act=answer]').click(); })()`);
        (await until(`!!${card(qOpt)}?.querySelector('.qp') && /new/.test(${card(qOpt)}?.querySelector('.qa')?.textContent ?? '')`, 8000))
            ? ok(`questions: the answer changed from the window, ${qOpt}: the previous one is visible, the current one is new`) : bad(`questions: the answer of ${qOpt} did not change — ${await evalJs(`${card(qOpt)}?.querySelector('.err')?.textContent ?? ''`)}`);
        const ch = await evalJs(`(() => { const c = ${card(qOpt)}; const a = c?.querySelector('.qa'); return a && { strong: !!a.querySelector('strong'), img: !!c.querySelector('img'), past: c.querySelector('.qp')?.textContent ?? '', xss: (${D}.defaultView.__xss ?? null) }; })()`);
        ch?.strong && !ch.img && ch.xss === null && /previous answer/.test(ch.past) ? ok("questions: the changed answer is markdown, harmful markup did not run, \"previous answer\" is in the card") : bad(`questions: changed answer — ${JSON.stringify(ch)}`);
        // reopen an answered one: the card is open again
        const reopen = async (id) => {
            await evalJs(`(() => { const c = ${card(id)}; const det = [...c.querySelectorAll('details.qmore')].find((x) => x.querySelector('button[data-act=reopen]')); det.open = true; const i = det.querySelector('input'); i.value = 'reopened from the window'; i.dispatchEvent(new Event('input')); det.querySelector('button[data-act=reopen]').click(); })()`);
            return until(`${card(id)}?.classList.contains('open')`, 8000);
        };
        (await reopen(qOpt)) ? ok(`questions: reopened from the window, ${qOpt} is open again`) : bad(`questions: ${qOpt} did not reopen — ${await evalJs(`${card(qOpt)}?.querySelector('.err')?.textContent ?? ''`)}`);
        // the stage panel in the window (plan-list-stage-panel): a plain left click on a stage link in a card opens the stage panel
        // on the right, as in the Gantt, without leaving the window; href and a click with modifiers are the old link to the Gantt; the panel survives
        // the window's redraws; ✕ and Esc close it; a <plan>/<key> link inside the panel loads its plan and opens right here
        const lpPlan = qOpt.split("/")[0];
        const lpLink = `${card(qOpt)}?.querySelector('a[href*="/p/${lpPlan}#"]')`;
        const lpSide = `${D}?.querySelector('.side.open')`;
        const lpH2 = `${lpSide}?.querySelector('.ph h2')?.textContent ?? ''`;
        const lpHref = await evalJs(`${lpLink}?.getAttribute('href') ?? ''`);
        const lpTitle = await evalJs(`${lpLink}?.title ?? ''`);
        const lpUrl0 = await evalJs(`${D}.defaultView.location.href`);
        await evalJs(`${lpLink}?.click()`);
        const lpOpened = await until(lpH2, 8000);
        const lp0 = await evalJs(`(() => { const s = ${lpSide}; return s && { h2: s.querySelector('.ph h2')?.textContent ?? '', text: s.textContent ?? '', strong: !!s.querySelector('.md strong'),
            bad: [...s.querySelectorAll('*')].filter((e) => /^(script|iframe|img|object|embed|form)$/i.test(e.localName) || [...e.attributes].some((a) => /^on/i.test(a.name))).length,
            xss: (s.ownerDocument.defaultView.__xss ?? null), href: s.ownerDocument.defaultView.location.href }; })()`);
        lpOpened && lpTitle && lp0?.h2 === lpTitle ? ok(`listpanel: a click on a stage in "${qOpt}" opens the panel "${lpTitle}" in this same window`) : bad(`listpanel: the panel did not open by a click — ${JSON.stringify({ lpOpened, lpTitle, lp0 })}`);
        lp0?.text.includes("for the window panel") && lp0.strong ? ok("listpanel: the panel has the stage description as markdown (the fixture marker and **bold** are visible)") : bad(`listpanel: no description in the panel — ${String(lp0?.text ?? "").slice(0, 200)}`);
        lp0?.bad === 0 && lp0?.xss === null && lp0?.text.includes("<img src=x onerror=window.__xss=1>") ? ok("listpanel: harmful markup in the panel description is text, not in the DOM and did not run, __xss is not set") : bad(`listpanel: harmful markup in the panel — ${JSON.stringify(lp0)?.slice(0, 300)}`);
        lp0?.href === lpUrl0 && lpHref.includes(`/p/${lpPlan}#`) ? ok("listpanel: the window's address did not change, the link's href still points to the Gantt") : bad(`listpanel: address/href — ${JSON.stringify({ lpHref, now: lp0?.href, was: lpUrl0 })}`);
        // a redraw of the window (an answer to a question and the live poll) keeps the panel with its content
        await evalJs(`${card(qOpt)}?.querySelector('button[data-act=option]')?.click()`);
        const lpRerendered = await until(`${card(qOpt)}?.classList.contains('answered')`, 8000);
        await sleep(500); // the live poll redraws the window once more, the panel must stay
        const lpKept = await evalJs(`!!${lpSide} && (${lpH2}) === ${JSON.stringify(lpTitle)} && (${lpSide}?.textContent ?? '').includes('for the window panel')`);
        lpRerendered && lpKept ? ok("listpanel: the panel survived the window's redraw (an answer to a question and the poll)") : bad(`listpanel: the panel did not survive the redraw — ${JSON.stringify({ lpRerendered, lpKept, h2: await evalJs(lpH2) })}`);
        // a <plan>/<key> link in the panel description goes the same way: load the plan and show the stage right here, without leaving the window
        const lpSw = lpPlan === "qp" ? ["qp/a", "stage a"] : ["shr/m", "stage m for the window panel"];
        const lpHasRef = await evalJs(`(() => { const a = [...(${lpSide}?.querySelectorAll('a.sref') ?? [])].find((x) => x.textContent === ${JSON.stringify(lpSw[0])}); a?.click(); return !!a; })()`);
        const lpSwitched = lpHasRef && await until(`(${lpH2}) === ${JSON.stringify(lpSw[1])}`, 8000);
        lpSwitched ? ok(`listpanel: the link "${lpSw[0]}" inside the panel makes the same window panel show "${lpSw[1]}"`) : bad(`listpanel: link inside the panel — ${JSON.stringify({ lpHasRef, h2: await evalJs(lpH2) })}`);
        await evalJs(`${lpSide}?.querySelector('.ph .x')?.click()`);
        await sleep(200);
        !(await evalJs(`!!${lpSide}`)) ? ok("listpanel: ✕ closes the panel, the window stays") : bad("listpanel: ✕ did not close the panel");
        await evalJs(`${lpLink}?.click()`);
        await until(lpH2, 8000);
        await evalJs(`(${D})?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(200);
        !(await evalJs(`!!${lpSide}`)) ? ok("listpanel: Esc closes the panel") : bad("listpanel: Esc did not close the panel");
        const lpCtrl = await evalJs(`(() => { const a = ${lpLink}; if (!a) return null; const ev = new MouseEvent('click', { button: 0, ctrlKey: true, cancelable: true, bubbles: true }); a.dispatchEvent(ev); return { prevented: ev.defaultPrevented, open: !!(${lpSide}) }; })()`);
        lpCtrl && !lpCtrl.prevented && !lpCtrl.open ? ok("listpanel: Ctrl-click does not open the panel, the link works as before (href to the Gantt)") : bad(`listpanel: Ctrl-click — ${JSON.stringify(lpCtrl)}`);
        const lpMid = await evalJs(`(() => { const a = ${lpLink}; if (!a) return null; const ev = new MouseEvent('click', { button: 1, cancelable: true, bubbles: true }); a.dispatchEvent(ev); return { prevented: ev.defaultPrevented, open: !!(${lpSide}) }; })()`);
        lpMid && !lpMid.prevented && !lpMid.open ? ok("listpanel: the middle button does not open the panel, the link works as before") : bad(`listpanel: middle button — ${JSON.stringify(lpMid)}`);
        if (dropped) {
            // the "Answered and dropped" tab: a dropped one has no answer and no change, only "reopen". Locally by a link to the question with a stale
            // tab (?state=open#q-…: the tab follows the question), in the shell ?state=done (the gateway stub does not pass the fragment)
            const url = `${path}${path.includes("?") ? "&" : "?"}state=${shell ? "done" : `open#q-${dropped.replace("/Q-", "-")}`}`;
            if (shell) { await page("Page.navigate", { url: "about:blank" }); await sleep(100); await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(url)}` }); }
            else await go(url);
            const seen = await until(`!!${card(dropped)}`, 10000);
            const d0 = await evalJs(`(() => { const c = ${card(dropped)}; return c && { on: ${D}.querySelector('.qtabs .qtab.on')?.dataset.tab, acts: [...c.querySelectorAll('button[data-act]')].map((b) => b.dataset.act), ta: c.querySelectorAll('textarea').length, open: ${D}.querySelectorAll('.qc.open').length }; })()`);
            seen && d0?.on === "done" && d0.acts.join() === "reopen" && !d0.ta && !d0.open ? ok(`questions: ?state=done gives the "Answered and dropped" tab, the dropped ${dropped} has only "reopen"`) : bad(`questions: ?state=done — ${JSON.stringify(d0)}`);
            (await reopen(dropped)) ? ok(`questions: the dropped ${dropped} reopened from the window`) : bad(`questions: the dropped ${dropped} did not reopen — ${await evalJs(`${card(dropped)}?.querySelector('.err')?.textContent ?? ''`)}`);
        }
        if (errors.length) bad(`questions${shell ? " (shell)" : ""}: page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`);
        else ok(`questions${shell ? " (shell)" : ""}: no page errors and no CSP violations`);
    } else if (mode === "qfocus") {
        // a link to a question (#q-<plan>-<n>): the card is marked .tgt (the :target pseudo-class does not apply to a card drawn after the page loaded),
        // brought into view and focused on the first draw and on a step to another question; a question of the other tab opens that tab (and its card
        // is focused); a link to a question that is not in the list is said in a line
        const [path, alt, other, miss] = args;
        const card = (id) => `document.getElementById(${JSON.stringify(id)})`;
        const at = (id) => evalJs(`(() => { const el = ${card(id)}; if (!el) return null; const r = el.getBoundingClientRect(), q = document.querySelector('.qs')?.getBoundingClientRect();
            return { tgt: el.classList.contains('tgt'), focus: document.activeElement === el, shadow: getComputedStyle(el).boxShadow, top: Math.round(r.top), vtop: Math.round(q?.top ?? 0), vbottom: Math.round(q?.bottom ?? 0), tab: document.querySelector('.qtabs .qtab.on')?.dataset.tab ?? null }; })()`);
        const good = (s) => !!s && s.tgt && s.focus && s.shadow !== "none" && s.top >= s.vtop - 1 && s.top < s.vbottom - 40;
        const id1 = path.split("#")[1];
        await go(path);
        const s1 = await until(`!!${card(id1)}?.classList.contains('tgt')`, 8000).then(() => at(id1));
        good(s1) ? ok(`qfocus: ${id1} — the card of the link is marked .tgt, focused and in view (top ${s1.top}, list ${s1.vtop}…${s1.vbottom})`) : bad(`qfocus: ${id1} — ${JSON.stringify(s1)}`);
        const step = async (id) => {
            await evalJs(`(() => { const a = document.createElement('a'); a.href = location.pathname + location.search + '#${id}'; document.body.append(a); a.click(); a.remove(); })()`);
            return until(`!!${card(id)}?.classList.contains('tgt') && document.activeElement === ${card(id)}`, 5000).then(() => at(id));
        };
        if (alt) {
            const s2 = await step(alt), s1b = await at(id1);
            good(s2) && !s1b?.tgt ? ok(`qfocus: a step to ${alt} — the focus moved to it, ${id1} is no longer marked`) : bad(`qfocus: a step to ${alt} — ${JSON.stringify({ s2, before: s1b?.tgt })}`);
        }
        if (other) {
            const s3 = await step(other);
            good(s3) && s3.tab === "done" ? ok(`qfocus: a link to the answered ${other} opens the "Answered and dropped" tab and focuses its card`) : bad(`qfocus: a link to the answered ${other} — ${JSON.stringify(s3)}`);
        }
        if (miss) {
            await go(`/questions?state=open#${miss}`);
            const m = await until(`!!document.querySelector('.qmiss')`, 5000).then(() => evalJs(`document.querySelector('.qmiss')?.textContent ?? ''`));
            m ? ok(`qfocus: a link to a question that is not in the list is said — "${m.trim()}"`) : bad(`qfocus: a link to the missing ${miss} — no line`);
        }
        if (errors.length) bad(`qfocus: page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`);
        else ok("qfocus: no page errors and no CSP violations");
    } else if (mode === "qanswer") {
        // an answer written from the page: recorded — the card says so at once and has no answer controls until the fresh view shows it (a second click
        // cannot write twice); a failed read after the write keeps the confirmation and a note, the read repeats; a poll asked before the write and
        // answered with the old list is dropped, the fresh read follows it at once, not at the next period
        const [path, qid, qid2, oldFile] = args;
        const card = (id) => `document.querySelector('.qc[data-q="${id}"]')`;
        const oldBody = readFileSync(oldFile, "utf8");
        const wire = { fail: false, hold: false, held: null, gets: 0, posts: 0 };
        listeners.push((m) => {
            if (m.sessionId !== sessionId || m.method !== "Fetch.requestPaused") return;
            const { requestId, request } = m.params, u = new URL(request.url);
            if (request.method === "POST" && /\/questions\/Q-\d+\/answer$/.test(u.pathname)) wire.posts++;
            if (!(request.method === "GET" && /\/api\/questions$/.test(u.pathname))) { page("Fetch.continueRequest", { requestId }).catch(() => {}); return; }
            wire.gets++;
            if (wire.fail) { page("Fetch.fulfillRequest", { requestId, responseCode: 503, responseHeaders: [{ name: "content-type", value: "text/plain" }], body: Buffer.from("unavailable").toString("base64") }).catch(() => {}); return; }
            if (wire.hold) { wire.hold = false; wire.held = requestId; return; }
            page("Fetch.continueRequest", { requestId }).catch(() => {});
        });
        await page("Fetch.enable", { patterns: [{ urlPattern: "*api/questions*", requestStage: "Request" }, { urlPattern: "*questions/Q-*/answer", requestStage: "Request" }] });
        const ready = async (id) => { await go(path); return until(`!!${card(id)}?.querySelector('button[data-act=option]')`, 10000); };
        // A. the write is recorded, the fresh read fails with 503
        (await ready(qid)) ? ok(`qanswer: ${qid} is drawn with answer buttons`) : bad(`qanswer: no card ${qid} with buttons`);
        const opt = await evalJs(`(() => { const li = ${card(qid)}?.querySelector('ol.qo li'); if (!li) return ""; const k = li.cloneNode(true); for (const b of k.querySelectorAll('button')) b.remove(); return k.textContent.trim(); })()`);
        wire.fail = true;
        await evalJs(`${card(qid)}?.querySelector('button[data-act=option]')?.click()`);
        const qok = await until(`!!${card(qid)}?.querySelector('.qok')`, 6000).then(() => evalJs(`(() => { const c = ${card(qid)}; return c && { ok: c.querySelector('.qok')?.textContent ?? '', enabled: c.querySelectorAll('button[data-act=option]:not([disabled])').length, ta: c.querySelectorAll('textarea').length,
            note: document.querySelector('.rdnote')?.textContent ?? '' }; })()`));
        qok?.ok && /recorded|записано/i.test(qok.ok) && opt && qok.ok.includes(opt) && !qok.enabled && !qok.ta ? ok(`qanswer: recorded at once — "${qok.ok.trim()}", no answer controls while the view is stale`) : bad(`qanswer: the confirmation after the write — ${JSON.stringify({ qok, opt })}`);
        qok?.note && /503/.test(qok.note) ? ok(`qanswer: the failed read is said — "${qok.note}"`) : bad(`qanswer: the failed read note — ${JSON.stringify(qok?.note)}`);
        wire.fail = false;
        const freshA = await until(`!!${card(qid)}?.classList.contains('answered') && !${card(qid)}?.querySelector('.qok')`, 8000);
        const afterA = await evalJs(`({ note: !!document.querySelector('.rdnote'), posts: ${wire.posts} })`);
        freshA && !afterA.note && afterA.posts === 1 ? ok(`qanswer: after the read recovered the fresh view shows the answer, the note is gone, one POST`) : bad(`qanswer: after the read recovered — ${JSON.stringify({ freshA, afterA })}`);
        // B. a poll in flight when the write happens answers with the old list
        (await ready(qid2)) ? ok(`qanswer: ${qid2} is drawn with answer buttons`) : bad(`qanswer: no card ${qid2} with buttons`);
        wire.hold = true; wire.posts = 0;
        await evalJs("document.dispatchEvent(new Event('visibilitychange'))");
        for (let i = 0; i < 60 && !wire.held; i++) await sleep(50);
        if (!wire.held) bad("qanswer: the poll was not seen in flight");
        else {
            await evalJs(`${card(qid2)}?.querySelector('button[data-act=option]')?.click()`);
            const conf = await until(`!!${card(qid2)}?.querySelector('.qok')`, 6000);
            conf ? ok(`qanswer: ${qid2} — recorded while a poll was in flight`) : bad(`qanswer: ${qid2} — no confirmation while the poll is in flight`);
            const t0 = Date.now(), gets0 = wire.gets;
            await page("Fetch.fulfillRequest", { requestId: wire.held, responseCode: 200, responseHeaders: [{ name: "content-type", value: "application/json" }], body: Buffer.from(oldBody).toString("base64") }).catch(() => {});
            wire.held = null;
            const freshB = await until(`!!${card(qid2)}?.classList.contains('answered') && !${card(qid2)}?.querySelector('.qok')`, 4000);
            const took = Date.now() - t0, reads = wire.gets - gets0;
            freshB && reads >= 1 && wire.posts === 1 ? ok(`qanswer: the old list from the poll in flight was dropped; the fresh read followed at once (${took} ms, ${reads} read)`) : bad(`qanswer: the poll in flight — ${JSON.stringify({ freshB, took, reads, posts: wire.posts })}`);
        }
        await page("Fetch.disable").catch(() => {});
        if (errors.length) bad(`qanswer: page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`);
        else ok("qanswer: no page errors and no CSP violations");
    } else if (mode === "me") {
        // "For me" (ui/me.js): anon — the page without an account: a note and the link to the full Hanging; otherwise a question to me (a card with
        // option buttons), my question without an answer, my stage in progress; harmful markup in the question and the stage title is text and did not run;
        // an answer by an option button from the first page leaves the list; the link "Hanging for everyone" leads to the full Hanging
        const [path, qMe, qAsked, stageId, shell] = args;
        const D = shell ? "document.querySelector('iframe')?.contentDocument" : "document";
        const P = `me${shell ? " (shell)" : ""}:`;
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        if (shell) { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(path)}` }); }
        else await go(path);
        const drawn = await until(`!!${D}?.querySelector('.pg .me')`, 10000);
        drawn ? ok(`${P} the first page is drawn`) : bad(`${P} the page is not drawn ${errors[0] ?? ""}`);
        const link = await evalJs(`${D}?.querySelector('.pg .top a[data-act=hanging]')?.getAttribute('href') ?? ''`);
        /\/hanging$/.test(link) ? ok(`${P} the link "Hanging for everyone" — ${link}`) : bad(`${P} no link to the full Hanging — ${JSON.stringify(link)}`);
        if (qMe === "anon") {
            const n = await evalJs(`(() => { const d = ${D}; return { note: !!d.querySelector('.me [data-me=anon] a[data-act=hanging]'), cards: d.querySelectorAll('.me .qc').length }; })()`);
            n.note && !n.cards ? ok(`${P} without an account — the note "nothing is mine" with the link to Hanging`) : bad(`${P} without an account — ${JSON.stringify(n)}`);
        } else {
            const card = `${D}?.querySelector('.me [data-sec=decide] .qc[data-q="${qMe}"]')`;
            const st = await evalJs(`(() => { const d = ${D}; const c = ${card}; return { card: !!c, btn: c ? c.querySelectorAll('button[data-act=option]').length : 0,
                asked: !!d.querySelector('.me [data-sec=asked] tr[data-id="${qAsked}"]'), stage: d.querySelector('.me [data-sec=stages] tr[data-id="${stageId}"]')?.dataset.k ?? null,
                group: d.querySelector('.me [data-sec=stages] h4[data-g=progress]') ? true : false, stageText: d.querySelector('.me [data-sec=stages] tr[data-id="${stageId}"] b')?.textContent ?? '',
                qText: c?.textContent ?? '', bad: [...d.querySelectorAll('.me *')].filter((e) => /^(script|iframe|img|object|embed|form)$/i.test(e.localName) || [...e.attributes].some((a) => /^on/i.test(a.name))).length,
                xss: (d.defaultView.__xss ?? window.__xss) ?? null }; })()`).catch((e) => ({ err: e.message }));
            st.card && st.btn >= 2 ? ok(`${P} waits for my decision — ${qMe} with option buttons`) : bad(`${P} waits for my decision — ${JSON.stringify(st)}`);
            st.asked ? ok(`${P} my question without an answer — ${qAsked}`) : bad(`${P} no ${qAsked} among my questions`);
            st.stage === "progress" && st.group ? ok(`${P} my stage ${stageId} under "In progress"`) : bad(`${P} my stage — ${JSON.stringify(st)}`);
            st.stageText.includes("<img src=x onerror=") && st.qText.includes("<img src=x onerror=") && !st.bad && st.xss === null
                ? ok(`${P} harmful markup in the stage title and the question is text, not in the DOM, did not run`) : bad(`${P} harmful markup — ${JSON.stringify(st)}`);
            // an answer from the first page: the same card and write path as "Questions"; after the refresh the question leaves "waits for my decision"
            await evalJs(`${card}?.querySelector('button[data-act=option]')?.click()`);
            (await until(`!${D}?.querySelector('.me .qc[data-q="${qMe}"].open')`, 8000)) ? ok(`${P} an answer by an option from the first page, ${qMe} no longer waits`)
                : bad(`${P} ${qMe} still waits — ${await evalJs(`${D}?.querySelector('.me .qc[data-q="${qMe}"] .err')?.textContent ?? ''`)}`);
            await evalJs(`${D}?.querySelector('.pg .top a[data-act=hanging]')?.click()`);
            (await until(`${D}?.querySelector('.pg h1')?.textContent === 'What is hanging'`, 8000)) ? ok(`${P} "Hanging for everyone" opens the full Hanging`) : bad(`${P} the link did not open Hanging — ${await evalJs(`${D}?.querySelector('.pg h1')?.textContent ?? ''`)}`);
        }
        if (errors.length) bad(`${P} page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`);
        else ok(`${P} no page errors and no CSP violations`);
    } else if (mode === "now") {
        const [path, cur, past, path2, qid, hang] = args;
        await go(path);
        const key = path.split("#")[1];
        const p = await evalJs(`(() => { const b = document.querySelector('.side.open .nowb'); if (!b) return null; const d = b.querySelector('details.nwh');
            return { cur: b.querySelector('.nwc')?.textContent ?? '', au: b.querySelector('.nwc .au')?.textContent ?? '', det: !!d, open: !!d?.open, hist: d?.textContent ?? '' }; })()`);
        p && p.cur.includes(cur) && p.au && p.det && !p.open && p.hist.includes(past) ? ok(`remaining: panel — the current "${cur}" with the author, the history is folded`) : bad(`remaining: panel — ${JSON.stringify(p)}`);
        await evalJs("document.querySelector('.side.open .nowb details.nwh summary').click()");
        (await until("document.querySelector('.side.open .nowb details.nwh')?.open", 2000)) ? ok("remaining: the history unfolds") : bad("remaining: the history did not unfold");
        const lt = await evalJs(`document.querySelector('.lrow[data-key="${key}"] .t')?.title ?? ''`);
        lt.includes(`remaining: ${cur}`) ? ok("remaining: the Gantt row label has it in the label's tooltip") : bad(`remaining: row label — "${lt}"`);
        await evalJs(`(() => { const g = document.querySelector('svg g[data-key="${key}"]'); g.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 200, bubbles: true })); })()`);
        const tip = await evalJs("document.querySelector('.pg .tip .nw')?.textContent ?? ''");
        tip.includes(cur) ? ok("remaining: Gantt tooltip") : bad(`remaining: Gantt tooltip — "${tip}"`);
        await go(path2);
        const qa = await evalJs(`(() => { const a = document.querySelector('.side.open .nowb a.qref'); return a && { href: a.getAttribute('href'), text: a.textContent }; })()`);
        qa && qa.text === qid && qa.href.endsWith(`/questions#q-${qid.replace("/Q-", "-")}`) ? ok(`remaining: "held by" ${qid} is a link to the question`) : bad(`remaining: link to the question — ${JSON.stringify(qa)}`);
        await evalJs("document.querySelector('.side.open .nowb a.qref').click()");
        (await until(`!!document.querySelector('.qc[data-q="${qid}"]') && location.pathname.endsWith('/questions')`, 8000)) ? ok(`remaining: following the link opens the Questions window, card ${qid}`) : bad(`remaining: following the link to the question — ${await evalJs("location.href")}`);
        await go("/hanging");
        const hv = await evalJs("[...document.querySelectorAll('.hang .nw')].map((x) => x.textContent)");
        hv.some((x) => x.startsWith("remaining: ") && x.includes(hang)) ? ok(`remaining: Hanging has the row "remaining: ${hang}"`) : bad(`remaining: Hanging — ${JSON.stringify(hv)}`);
        if (errors.length) bad(`remaining: page error — ${errors[0].split("\n")[0]}`); else ok("remaining: no page errors and no CSP violations");
    } else if (mode === "cutlint") {
        // "cut" (plan-cut-lint): the bar of a started stage that ends earlier than its open inputs has class cut and a line in the tooltip;
        // the panel has a "slicing:" block with a link to the input (a click switches the same panel to the input); a harmful input title is text, not DOM
        const [path, other, evil] = args;
        const plan = path.split("#")[0].replace(/^\/p\//, "");
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        await go(path);
        const key = path.split("#")[1];
        const bars = await evalJs(`(() => ({ b: document.querySelector('svg g[data-key="${key}"]')?.classList.contains("cut") ?? null,
            o: document.querySelector('svg g[data-key="${other}"]')?.classList.contains("cut") ?? null }))()`);
        bars.b === true ? ok(`cutlint ui: the bar ${key} with a cut has class cut`) : bad(`cutlint ui: bar ${key} — ${JSON.stringify(bars)}`);
        bars.o === false ? ok(`cutlint ui: the bar ${other} without a cut has no cut`) : bad(`cutlint ui: bar ${other} — ${JSON.stringify(bars)}`);
        await evalJs(`(() => { const g = document.querySelector('svg g[data-key="${key}"]'); g.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 200, bubbles: true })); })()`);
        const tip = await evalJs("document.querySelector('.pg .tip .cut')?.textContent ?? ''");
        tip.startsWith("cut: ") && tip.includes(`waits for ${other} (forecast `) && /\(forecast \d{2}\.\d{2}\)/.test(tip) ? ok(`cutlint ui: Gantt tooltip — "${tip}"`) : bad(`cutlint ui: Gantt tooltip — "${tip}"`);
        const p = await evalJs(`(() => { const b = document.querySelector('.side.open .cut'); if (!b) return null; const a = b.querySelector("a");
            return { text: b.textContent, label: a?.textContent ?? null, href: a?.getAttribute("href") ?? null, bad: b.querySelectorAll("img, script, iframe, [onerror]").length, xss: window.__xss ?? null }; })()`);
        p && p.text.startsWith("slicing: ") && p.text.includes(other) && p.text.includes("and the stage ends") && p.text.includes("fix the slicing") &&
        p.label === other && p.href?.endsWith(`/p/${plan}#${other}`) && !p.bad && p.xss === null ?
            ok(`cutlint ui: panel ${key} — "${p.text}"`) : bad(`cutlint ui: panel block ${key} — ${JSON.stringify(p)}`);
        await evalJs("document.querySelector('.side.open .cut a').click()");
        // the panel redraws on the answer of c.go: wait for the input's title, as in listpanel (otherwise a race with the redraw)
        const switched = await until(`(() => { const s = document.querySelector('.side.open'); return !!s && s.querySelector('h2')?.textContent === ${JSON.stringify(evil)}; })()`, 8000);
        const sw = await evalJs(`(() => { const s = document.querySelector('.side.open'); return { h2: s?.querySelector("h2")?.textContent ?? "", cut: !!s?.querySelector(".cut"),
            imgs: s?.querySelectorAll("img").length ?? -1, xss: window.__xss ?? null }; })()`);
        switched && sw.h2 === evil && !sw.cut ? ok(`cutlint ui: a click on the input link switched the panel to ${other}`) : bad(`cutlint ui: click on the input link — ${JSON.stringify(sw)}`);
        sw.xss === null && sw.imgs === 0 ? ok("cutlint ui: a harmful input title is text, not DOM, __xss is not set") : bad(`cutlint ui: harmful input title — ${JSON.stringify(sw)}`);
        if (errors.length) bad(`cutlint ui: page error — ${errors[0].split("\n")[0]}`); else ok("cutlint ui: no page errors and no CSP violations");
    } else if (mode === "progstate") {
        const [plan, critT, busyKey, remaining, pilotId, qid, incN] = args;
        const crit = critT.split("|"), P = "progstate ui:";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        await go(`/p/${plan}`);
        await evalJs("[...document.querySelectorAll('.top .tb')].find((b) => b.textContent.includes('about the plan'))?.click()");
        (await until("!!document.querySelector('.aboutbox:not([hidden]) .progstate')", 5000)) ? ok(`${P} the section is in the open "about the plan" box`) : bad(`${P} no .progstate in the about box`);
        const r = await evalJs(`(() => { const b = document.querySelector('.aboutbox .progstate'), q = (s) => [...b.querySelectorAll(s)];
            const after = b.compareDocumentPosition(document.querySelector('.aboutbox > .note, .aboutbox > .miss') ?? b) & Node.DOCUMENT_POSITION_PRECEDING;
            const inc = b.querySelector('details.inc');
            return { after: !!after, head: b.querySelector('.psh')?.textContent,
                crit: q('.psb.crit .psr .sl').map((a) => a.textContent), critHref: q('.psb.crit .psr .sl').map((a) => a.getAttribute('href')),
                busy: q('.psb.busy .psr').map((x) => ({ key: x.querySelector('.sl')?.getAttribute('href'), nwc: x.querySelector('.nwc')?.textContent ?? '', late: x.querySelector('.late')?.textContent ?? '', d: x.querySelector('.d')?.textContent ?? '' })),
                pil: q('.psb.pil a[data-p]').map((a) => ({ id: a.dataset.p, href: a.getAttribute('href') })), pilSt: q('.psb.pil .psr .pst:not(.only)').length,
                qs: q('.psb.qs a[data-q]').map((a) => ({ id: a.dataset.q, href: a.getAttribute('href'), row: a.closest('.psr').textContent })),
                inc: inc && { open: inc.open, sum: inc.querySelector('summary').textContent, rows: inc.querySelectorAll('.psr').length, more: inc.querySelector('.more')?.textContent ?? '' },
                imgs: document.querySelectorAll('.aboutbox img, .aboutbox script, .aboutbox [onerror]').length, xss: window.__xss ?? null }; })()`);
        r.after && r.head === "Program state" ? ok(`${P} the section is under the description`) : bad(`${P} place/heading — ${JSON.stringify({ after: r.after, head: r.head })}`);
        JSON.stringify(r.crit) === JSON.stringify(crit) && r.critHref.every((h) => h.includes(`/p/${plan}#`)) ? ok(`${P} critical path in date order — ${JSON.stringify(r.crit)}`) : bad(`${P} critical path — ${JSON.stringify(r.crit)} ${JSON.stringify(r.critHref)}, want ${JSON.stringify(crit)}`);
        r.busy.length === 1 && r.busy[0].key?.endsWith(`#${busyKey}`) && r.busy[0].nwc === `remaining: ${remaining}` && r.busy[0].late.startsWith(" — overdue by ") && r.busy[0].d.startsWith("by ") ?
            ok(`${P} in progress now — ${busyKey}, "${r.busy[0].nwc}", ${r.busy[0].d}`) : bad(`${P} in progress now — ${JSON.stringify(r.busy)}`);
        const pn = pilotId.slice(pilotId.lastIndexOf("/P-") + 3);
        r.pil.length === 1 && r.pil[0].id === pilotId && r.pil[0].href.endsWith(`/pilots?state=open#p-${plan}-${pn}`) && r.pilSt === 1 ? ok(`${P} open pilot ${pilotId} — a link to the Pilots screen with a state badge`) : bad(`${P} pilots — ${JSON.stringify({ pil: r.pil, st: r.pilSt })}`);
        r.qs.length === 1 && r.qs[0].id === qid && r.qs[0].href.endsWith(`/questions?state=open#q-${qid.replace("/Q-", "-")}`) && r.qs[0].row.includes("waits for the plan owner") ?
            ok(`${P} open question ${qid} — a link to the Questions screen, waits for the plan owner`) : bad(`${P} questions — ${JSON.stringify(r.qs)}`);
        const n = Number(incN);
        r.inc && !r.inc.open && r.inc.sum.endsWith(`(${n})`) && r.inc.rows === Math.min(8, n) && (n > 8 ? r.inc.more === `and more: ${n - 8}` : !r.inc.more) ?
            ok(`${P} incidental — folded, "${r.inc.sum}", ${r.inc.rows} rows${r.inc.more ? ` + "${r.inc.more}"` : ""}`) : bad(`${P} incidental — ${JSON.stringify(r.inc)}`);
        r.imgs === 0 && r.xss === null ? ok(`${P} a harmful title is text, not DOM, __xss is not set`) : bad(`${P} harmful title — ${JSON.stringify({ imgs: r.imgs, xss: r.xss })}`);
        await evalJs("document.querySelector('.aboutbox .progstate .psb.crit .sl').click()");
        (await until(`document.querySelector('.side.open h2')?.textContent === ${JSON.stringify(crit[0])}`, 5000)) && (await evalJs("location.pathname")) === `/p/${plan}` ?
            ok(`${P} a click on a critical stage opens it in the panel`) : bad(`${P} click on a stage link — ${await evalJs("JSON.stringify({ h2: document.querySelector('.side.open h2')?.textContent, at: location.href })")}`);
        await go("/all");
        await evalJs("[...document.querySelectorAll('.top .tb')].find((b) => b.textContent.includes('summary'))?.click()");
        const all = await evalJs("(() => { const b = document.querySelector('.aboutbox'); return b && { open: !b.hidden, ps: !!b.querySelector('.progstate') }; })()");
        all && all.open && !all.ps ? ok(`${P} "All plans" summary — no program state section`) : bad(`${P} "All plans" summary — ${JSON.stringify(all)}`);
        if (errors.length) bad(`${P} page error — ${errors[0].split("\n")[0]}`); else ok(`${P} no page errors and no CSP violations`);
    } else if (mode === "hangwho") {
        const [ka, na, kb, nb] = args, P = "hangwho ui:";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const look = () => evalJs(`(() => { const rs = [...document.querySelectorAll('.hang tr')];
            // title first: the row's title (b) comes before its id link (.kid a) in the same cell, not inside it; no separate id column
            const first = (r) => { const b = r.querySelector('td > b'), k = r.querySelector('td .kid a'); return !!(b && k && b.parentNode === k.closest('td') && !b.contains(k) && (b.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING)) && !r.querySelector('td.p'); };
            return { rows: rs.map((r) => ({ who: r.querySelector('td.w')?.dataset.who ?? null, text: r.querySelector('td.w')?.textContent ?? null, first: first(r), id: r.querySelector('td .kid a')?.textContent ?? null })),
                opts: [...document.querySelectorAll('.ctl select[data-f=who] option')].map((o) => [o.value, o.textContent]),
                sel: document.querySelector('.ctl select[data-f=who]')?.value ?? null, search: location.search,
                note: document.querySelector('.ctl [data-f=who-dropped]')?.textContent ?? null,
                imgs: document.querySelectorAll('.hang img, .ctl img, .hang [onerror], .ctl [onerror]').length, xss: window.__xss ?? null }; })()`);
        await go("/hanging");
        let v = await look();
        const by = (k) => v.rows.filter((r) => r.who === k);
        v.rows.length && v.rows.every((r) => r.who !== null) ? ok(`${P} every row has the "who" column (${v.rows.length} rows)`) : bad(`${P} rows without the "who" column — ${JSON.stringify(v.rows)}`);
        v.rows.every((r) => r.first && r.id) ? ok(`${P} title first: every row has its title, the id link under it (${v.rows.map((r) => r.id).slice(0, 3).join(", ")}…)`) : bad(`${P} title/id order — ${JSON.stringify(v.rows)}`);
        by(ka).length && by(ka).every((r) => r.text === na) ? ok(`${P} ${ka} is shown by name "${na}"`) : bad(`${P} ${ka} — ${JSON.stringify(by(ka))}`);
        by(kb).length && by(kb).every((r) => r.text === nb) ? ok(`${P} a harmful name is shown as text`) : bad(`${P} ${kb} — ${JSON.stringify(by(kb))}`);
        by("").length && by("").every((r) => r.text === "—") ? ok(`${P} a row without an assignee shows "—"`) : bad(`${P} a row without an assignee — ${JSON.stringify(by(""))}`);
        const want = JSON.stringify([["", "all"], ...[[ka, na], [kb, nb]].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))]);
        JSON.stringify(v.opts) === want ? ok(`${P} the select offers all and the assignees present in the rows`) : bad(`${P} select options — ${JSON.stringify(v.opts)}, want ${want}`);
        v.imgs === 0 && v.xss === null ? ok(`${P} no harmful DOM, __xss is not set`) : bad(`${P} harmful name — ${JSON.stringify({ imgs: v.imgs, xss: v.xss })}`);
        const total = v.rows.length;
        // the select: one person's rows, the filter in the address
        await evalJs(`(() => { const s = document.querySelector('.ctl select[data-f=who]'); s.value = ${JSON.stringify(ka)}; s.dispatchEvent(new Event('change')); })()`);
        v = await look();
        v.rows.length && v.rows.length < total && v.rows.every((r) => r.who === ka) && new URLSearchParams(v.search).get("who") === ka && v.sel === ka
            ? ok(`${P} the select keeps only ${ka}'s rows (${v.rows.length} of ${total}), ?who=${ka} is in the address`) : bad(`${P} the select — ${JSON.stringify(v)}`);
        // a link with ?who= opens filtered
        await go(`/hanging?who=${encodeURIComponent(kb)}`);
        v = await look();
        v.rows.length && v.rows.every((r) => r.who === kb) && v.sel === kb ? ok(`${P} ?who=${kb} in the address opens filtered`) : bad(`${P} ?who=${kb} — ${JSON.stringify(v)}`);
        // an unknown and a malformed key are dropped: all rows, the parameter leaves the address
        for (const q of ["nobody", "<img src=x onerror=window.__xss=1>"]) {
            await go(`/hanging?who=${encodeURIComponent(q)}`);
            v = await look();
            v.rows.length === total && v.sel === "" && !new URLSearchParams(v.search).has("who") && v.xss === null && v.note && v.note.startsWith("nothing hangs on ") ? ok(`${P} ?who=${JSON.stringify(q)} is dropped: all ${total} rows, with a note`) : bad(`${P} ?who=${JSON.stringify(q)} — ${JSON.stringify(v)}`);
        }
        if (errors.length) bad(`${P} page error — ${errors[0].split("\n")[0]}`); else ok(`${P} no page errors and no CSP violations`);
    } else if (mode === "zoom") {
        // Gantt zoom (?zoom=day|week|month): at each level the header and bars render without page errors, the today line stands where the formula puts it
        // relative to a stage started today (tx − barX = dayW/2 − inset), a bar's width is calendar days × dayW − 2 × inset (at least 4 px), the mark after
        // a bar does not overlap it; day is the default and ?zoom=bogus falls back to it; the choice is kept in the address and the browser; "All plans" and the stage panel work
        const [plan, todayKey, shortKey] = args, P = "zoom ui:";
        const DW = { day: 32, week: 12, month: 4 }, INS = { day: 3, week: 3, month: 1 };
        const geo = (key) => evalJs(`(() => { const sel = document.querySelector('.ctl select[data-zoom]'), hdr = document.querySelector('.grid .hdr svg');
            const bar = (k) => { const g = document.querySelector('.grid .body g[data-key="' + k + '"]'), r = g?.querySelector(':scope > g.body > rect'); if (!r) return null;
                const t = [...g.querySelectorAll(':scope > text')].map((e) => +e.getAttribute('x'));
                return { x: +r.getAttribute('x'), w: +r.getAttribute('width'), after: t }; };
            const tl = [...document.querySelectorAll('.grid .body svg line')].find((l) => l.getAttribute('stroke') === '#fbbf24');
            return { zoom: sel?.value, attr: sel?.dataset.zoom, search: location.search, W: +hdr?.getAttribute('width'), hdrTexts: hdr ? hdr.querySelectorAll('text').length : 0,
                months: hdr ? [...hdr.querySelectorAll('text[font-weight="600"]')].length : 0, tx: tl ? +tl.getAttribute('x1') : null,
                a: bar(${JSON.stringify(todayKey)}), s: bar(${JSON.stringify(key)}), bars: document.querySelectorAll('.grid .body g[data-key]').length,
                ls: localStorage.getItem('tools.plan.zoom') }; })()`);
        await go(`/p/${plan}`); await evalJs("localStorage.clear()");
        const res = {};
        for (const z of ["day", "week", "month"]) {
            await go(z === "day" ? `/p/${plan}` : `/p/${plan}?zoom=${z}`);
            const g = res[z] = await geo(shortKey);
            g.zoom === z && g.attr === z && g.a && g.s && g.hdrTexts > 0 && g.months > 0 ? ok(`${P} ${z}: the switch shows ${z}, the header and ${g.bars} bars are drawn`) : bad(`${P} ${z}: render — ${JSON.stringify(g)}`);
            g.tx != null && g.tx - g.a.x === DW[z] / 2 - INS[z] ? ok(`${P} ${z}: the today line is dayW/2 − inset (${g.tx - g.a.x}) from the bar of a stage started today`) : bad(`${P} ${z}: today line — ${JSON.stringify({ tx: g.tx, a: g.a })}`);
            g.s.w >= 4 && g.s.after.every((x) => x >= g.s.x + g.s.w) ? ok(`${P} ${z}: the short bar is ${g.s.w} px (at least 4), the text after it starts past its end`) : bad(`${P} ${z}: short bar — ${JSON.stringify(g.s)}`);
            if (errors.length) bad(`${P} ${z}: page error — ${errors[0].split("\n")[0]}`); else ok(`${P} ${z}: no page errors and no CSP violations`);
            // the stage panel opens from a bar at this zoom
            await evalJs(`document.querySelector('.grid .body g[data-key="${todayKey}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
            (await until("!!document.querySelector('.side.open h2')", 3000)) ? ok(`${P} ${z}: a click on a bar opens the stage panel`) : bad(`${P} ${z}: the stage panel did not open`);
        }
        const d = res.day, wk = res.week, mo = res.month;
        // the same calendar: the canvas width and the today bar's width scale with dayW (t0 does not depend on the zoom)
        d.W / 32 === wk.W / 12 && d.W / 32 === mo.W / 4 && (d.a.w + 6) / 32 === (wk.a.w + 6) / 12 && (d.a.w + 6) / 32 === (mo.a.w + 2) / 4 ?
            ok(`${P} canvas and bar widths scale with the day width (${d.W}/${wk.W}/${mo.W} px)`) : bad(`${P} scale — ${JSON.stringify({ W: [d.W, wk.W, mo.W], a: [d.a, wk.a, mo.a] })}`);
        // the default draws day numbers on every day (as before the zoom); week and month — far fewer header labels
        d.hdrTexts > d.W / 32 && wk.hdrTexts < d.hdrTexts / 3 && mo.hdrTexts < wk.hdrTexts && d.search === "" ? ok(`${P} header labels: day ${d.hdrTexts}, week ${wk.hdrTexts}, month ${mo.hdrTexts}; the default address has no zoom`) : bad(`${P} header labels — ${JSON.stringify([d.hdrTexts, wk.hdrTexts, mo.hdrTexts, d.search])}`);
        // ?zoom=bogus: day, the parameter is dropped from the address, the geometry is the default's
        await go(`/p/${plan}?zoom=bogus`);
        let g = await geo(shortKey);
        g.zoom === "day" && !g.search.includes("zoom") && g.W === d.W && JSON.stringify([g.a, g.s]) === JSON.stringify([d.a, d.s]) ? ok(`${P} ?zoom=bogus falls back to day and is dropped from the address`) : bad(`${P} ?zoom=bogus — ${JSON.stringify(g)}`);
        // the switch: the address and the browser keep the choice; a page without ?zoom opens at the last choice
        await evalJs("(() => { const s = document.querySelector('.ctl select[data-zoom]'); s.value = 'week'; s.dispatchEvent(new Event('change')); })()"); await sleep(200);
        g = await geo(shortKey);
        g.zoom === "week" && g.search.includes("zoom=week") && g.ls === '"week"' && g.W === wk.W ? ok(`${P} the switch to week: the address has zoom=week, the browser keeps it`) : bad(`${P} switch — ${JSON.stringify(g)}`);
        await go(`/p/${plan}`);
        g = await geo(shortKey);
        g.zoom === "week" && g.W === wk.W ? ok(`${P} a page without ?zoom opens at the browser's last choice`) : bad(`${P} remembered — ${JSON.stringify(g)}`);
        await go(`/p/${plan}?zoom=day`);
        g = await geo(shortKey);
        g.zoom === "day" && g.W === d.W ? ok(`${P} ?zoom= in the address wins over the browser's choice`) : bad(`${P} address over browser — ${JSON.stringify(g)}`);
        // "All plans" at every zoom: group bars drawn, no errors
        for (const z of ["day", "week", "month"]) {
            await go(`/all?zoom=${z}`);
            const a = await evalJs("(() => ({ zoom: document.querySelector('.ctl select[data-zoom]')?.value, groups: document.querySelectorAll('.labels .lgroup').length, bars: document.querySelectorAll('.grid .body g[data-key]').length }))()");
            a.zoom === z && a.groups > 0 && a.bars > 0 && !errors.length ? ok(`${P} "All plans" at ${z}: ${a.groups} plans, ${a.bars} bars, no page errors`) : bad(`${P} "All plans" at ${z} — ${JSON.stringify(a)} ${errors[0] ?? ""}`);
        }
        await evalJs("localStorage.clear()");
    } else if (mode === "rollup") {
        // "All plans" rollup: "plans only" folds every plan to one bar and "expand all" unfolds them; the folded plans are in the address (?collapse=*|a,b),
        // a reload and a link open in the same mode, a malformed value is dropped, the toggle makes no history entry; a folded plan has its milestone diamond and
        // the slip "+N wd" inside the canvas, arrows between plans; the group row shows the plan's dates; hovering a plan's bar shows the rich tooltip with
        // planned (baseline) and forecast dates computed here from the raw view /api/all, and leaving hides it
        const [pa, pb, pc, slip, slipC, who] = args, P = "rollup ui:";
        const view = await (await fetch(`${base}/api/all`)).json();
        const two = (s) => `${s.slice(8, 10)}.${s.slice(5, 7)}`;
        const mine = view.items.filter((i) => i.key.startsWith(`${pa}/`));
        const want = { planned: `planned (baseline): ${two(mine.map((i) => i.baseStart).sort()[0])} – ${two(mine.map((i) => i.baseEnd).sort().at(-1))}`,
            forecast: `forecast: ${two(mine.map((i) => i.start).sort()[0])} – ${two(mine.map((i) => i.end).sort().at(-1))}` };
        const look = () => evalJs(`(() => { const btn = document.querySelector('.ctl [data-rollup]'), q = new URLSearchParams(location.search);
            const grp = Object.fromEntries([...document.querySelectorAll('.labels .lgroup')].map((r) => [r.dataset.plan, { tw: r.querySelector('.tw')?.textContent, gd: r.querySelector('.gd')?.textContent ?? null }]));
            const sl = document.querySelector('g.plan[data-plan=${JSON.stringify(pa)}] text.slip'), W = +document.querySelector('.grid .body svg')?.getAttribute('width');
            return { btn: btn?.dataset.rollup ?? null, btnText: btn?.textContent, collapse: q.get('collapse'), search: location.search, grp, rows: document.querySelectorAll('.labels .lrow[data-key]').length,
                ms: !!document.querySelector('g.plan[data-plan=${JSON.stringify(pa)}] path.ms'), slip: sl?.textContent ?? null, slipRight: sl ? sl.getBBox().x + sl.getBBox().width : null, W,
                arrow: document.querySelectorAll('path.dep[data-from=${JSON.stringify(pa)}][data-to=${JSON.stringify(pb)}]').length, hist: history.length,
                ad: document.querySelector('path.dep[data-from=${JSON.stringify(pa)}][data-to=${JSON.stringify(pb)}]')?.getAttribute('d') ?? null,
                slipBox: sl ? { y: sl.getBBox().y, h: sl.getBBox().height } : null }; })()`);
        // the y of a stage bar's middle (the bar is 16 px high), and the start and end y of an arrow "M x,y H x V y H x"
        const barMid = (key) => evalJs(`(() => { const r = document.querySelector('g[data-key=' + JSON.stringify(${JSON.stringify(key)}) + '] .body rect'); return r ? +r.getAttribute('y') + 8 : null; })()`);
        const ends = (d) => { const m = /^M[-\d.]+,([-\d.]+) H[-\d.]+ V([-\d.]+) H[-\d.]+$/.exec(d ?? ""); return m ? { ay: +m[1], by: +m[2] } : null; };
        const hover = (plan) => evalJs(`(() => { const g = document.querySelector('g.plan[data-plan=' + JSON.stringify(${JSON.stringify(plan)}) + ']'), b = g?.querySelector('.pbar')?.getBoundingClientRect(); if (!g) return null;
            g.dispatchEvent(new MouseEvent('mousemove', { clientX: b.x + 4, clientY: b.y + 4, bubbles: true }));
            const t = document.querySelector('.pg .tip'), r = { shown: getComputedStyle(t).display === 'block', text: t.textContent, b: t.querySelector('b')?.textContent, kid: t.querySelector('.kid')?.textContent ?? null,
                psl: t.querySelector('.psl')?.textContent ?? null, pms: t.querySelector('.pms')?.textContent ?? null, html: t.innerHTML.includes('<script') || t.querySelectorAll('[onerror],img').length };
            g.dispatchEvent(new MouseEvent('mouseleave')); r.hidden = getComputedStyle(t).display === 'none'; return r; })()`);
        await go("/all"); await evalJs("localStorage.clear()"); await go("/all");
        let s = await look();
        s.btn === "collapse" && s.btnText === "plans only" && s.rows > 0 && !s.collapse && [pa, pb, pc].every((p) => s.grp[p]?.tw === "▾") ? ok(`${P} expanded by default — "plans only", ${s.rows} stage rows, no ?collapse`) : bad(`${P} default — ${JSON.stringify(s)}`);
        new RegExp(`^${pa} · \\d\\d\\.\\d\\d – \\d\\d\\.\\d\\d · \\+${slip} wd$`).test(s.grp[pa]?.gd ?? "") ? ok(`${P} the group row shows the plan's key and dates — "${s.grp[pa].gd}"`) : bad(`${P} group row dates — ${JSON.stringify(s.grp[pa])}`);
        // title first, id second: in a stage row and in a plan group row the title element comes before the key element
        // strictly: the key is after the title and not inside it (inside — CONTAINED_BY|FOLLOWING would pass a plain FOLLOWING test)
        const ord = await evalJs(`(() => { const before = (a, b) => !!(a && b && !a.contains(b) && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
            const row = document.querySelector('.labels .lrow[data-key] .t'), grp = document.querySelector('.labels .lgroup .t');
            return { row: before(row?.querySelector('.tx'), row?.querySelector('.k')), rowKey: row?.querySelector('.k')?.textContent ?? null,
                grp: before(grp?.querySelector('.tt'), grp?.querySelector('.k')), grpKey: grp?.querySelector('.k')?.textContent ?? null }; })()`);
        ord.row ? ok(`${P} title first, id second — a stage row (key "${ord.rowKey}" under the title)`) : bad(`${P} stage row title/key order — ${JSON.stringify(ord)}`);
        ord.grp ? ok(`${P} title first, id second — a plan group row (key "${ord.grpKey}" under the title, with the dates)`) : bad(`${P} group row title/key order — ${JSON.stringify(ord)}`);
        let t = await hover(pa);
        const title = view.groups.find((g) => g.key === pa)?.title;
        t && t.shown && t.b === title && t.kid === pa && t.text.includes(want.planned) && t.text.includes(want.forecast) ? ok(`${P} expanded: hovering the plan's bar — the tooltip with "${want.planned}" and "${want.forecast}"`) : bad(`${P} expanded tooltip — ${JSON.stringify({ t, want })}`);
        const h0 = s.hist;
        await evalJs("document.querySelector('.ctl [data-rollup]').click()"); await sleep(200);
        s = await look();
        s.btn === "expand" && s.btnText === "expand all" && s.collapse === "*" && s.rows === 0 && [pa, pb, pc].every((p) => s.grp[p]?.tw === "▸") ? ok(`${P} "plans only" folds every plan, the address has collapse=*`) : bad(`${P} collapse all — ${JSON.stringify(s)}`);
        s.hist === h0 ? ok(`${P} the toggle makes no history entry (like the other filters)`) : bad(`${P} history grew ${h0} → ${s.hist}`);
        s.ms && s.slip === `+${slip} wd` && s.slipRight != null && s.slipRight <= s.W ? ok(`${P} a folded plan — milestone diamond and "${s.slip}" inside the canvas (${Math.round(s.slipRight)} ≤ ${s.W})`) : bad(`${P} milestone and slip — ${JSON.stringify(s)}`);
        // the slip label of the rightmost plan at every zoom with labels: inside the canvas, not cut off at its right edge
        for (const z of ["week", "day"]) {
            await go(`/all?collapse=*&zoom=${z}`);
            const e = await look();
            e.slip === `+${slip} wd` && e.slipRight != null && e.slipRight <= e.W ? ok(`${P} ${z}: the slip label "${e.slip}" fits the canvas (${Math.round(e.slipRight)} ≤ ${e.W})`) : bad(`${P} ${z}: slip label — ${JSON.stringify(e)}`);
        }
        await go("/all?collapse=*");
        s = await look();
        s.arrow > 0 ? ok(`${P} an arrow between folded plans ${pa} → ${pb}`) : bad(`${P} no arrow ${pa} → ${pb} — ${JSON.stringify(s)}`);
        // the arrow leaves the folded plan under its bar: its first segment does not cross the "+N wd" label after the bar
        let e = ends(s.ad);
        e && s.slipBox && (e.ay > s.slipBox.y + s.slipBox.h || e.ay < s.slipBox.y) ? ok(`${P} the arrow ${pa} → ${pb} leaves past the slip label (y ${e.ay}, label ${Math.round(s.slipBox.y)}–${Math.round(s.slipBox.y + s.slipBox.h)})`) : bad(`${P} the arrow crosses the slip label — ${JSON.stringify({ e, box: s.slipBox })}`);
        // the filters choose rows, not the plan's dates: ?who= keeps the plan's dates and slip in its row and tooltip, folded and expanded
        const gdAll = s.grp[pa]?.gd, tAll = await hover(pa);
        for (const q of [`collapse=*&who=${who}`, `who=${who}`]) {
            await go(`/all?${q}`);
            const f = await look(), tf = await hover(pa);
            f.grp[pa]?.gd === gdAll && tf && tf.text.includes(want.planned) && tf.text.includes(want.forecast) && tf.psl === tAll?.psl && tf.pms === tAll?.pms && new URLSearchParams(f.search).get("who") === who
                ? ok(`${P} /all?${q} — ${pa} keeps its dates and slip "${f.grp[pa]?.gd}" and the same tooltip`) : bad(`${P} /all?${q} changes ${pa}'s dates — ${JSON.stringify({ gd: f.grp[pa]?.gd, gdAll, tf, tAll })}`);
        }
        // a milestone added after the baseline (no baseline of its own): the slip is the plan's last end against its latest baseline end, not "on baseline"
        await go("/all?collapse=*");
        s = await look();
        const tc = await hover(pc);
        new RegExp(`^${pc} · \\d\\d\\.\\d\\d – \\d\\d\\.\\d\\d · \\+${slipC} wd$`).test(s.grp[pc]?.gd ?? "") && tc?.psl === `slip against the baseline: +${slipC} working days` && tc.pms && !tc.pms.includes("baseline") && !tc.text.includes("on baseline")
            ? ok(`${P} a milestone without a baseline — ${pc} "${s.grp[pc].gd}", tooltip "${tc.psl}", the milestone line without a baseline`) : bad(`${P} a milestone without a baseline — ${JSON.stringify({ gd: s.grp[pc], tc })}`);
        t = await hover(pa);
        t && t.shown && t.hidden && !t.html && t.b === title && t.text.includes(want.planned) && t.text.includes(want.forecast) && t.text.includes(`slip against the baseline: +${slip} working days`) && t.text.includes("milestone: ") && t.text.includes(`${mine.length} stages · `)
            ? ok(`${P} folded: the plan tooltip — planned, forecast, slip +${slip}, milestone, stages; leaving hides it`) : bad(`${P} folded tooltip — ${JSON.stringify({ t, want })}`);
        // the address survives a reload: the same page opens folded
        await go("/all?collapse=*");
        s = await look();
        s.btn === "expand" && s.rows === 0 && s.collapse === "*" ? ok(`${P} /all?collapse=* opens with every plan folded`) : bad(`${P} reload — ${JSON.stringify(s)}`);
        await go(`/all?collapse=${pa}`);
        s = await look();
        s.grp[pa]?.tw === "▸" && s.grp[pb]?.tw === "▾" && s.collapse === pa && s.arrow > 0 ? ok(`${P} /all?collapse=${pa} — only ${pa} folded, the arrow to ${pb} stays (one of the two is folded)`) : bad(`${P} one plan — ${JSON.stringify(s)}`);
        // one side folded: the expanded side's end is on its stage's row (the middle of the bar), not on its plan's row
        const pbStage = view.items.find((i) => i.key.startsWith(`${pb}/`) && i.waits?.some((k) => k.startsWith(`${pa}/`)));
        const paStage = pbStage?.waits.find((k) => k.startsWith(`${pa}/`));
        e = ends(s.ad); let mid = await barMid(pbStage?.key);
        e && mid != null && e.by === mid ? ok(`${P} /all?collapse=${pa} — the arrow ends on the row of ${pbStage.key} (y ${mid})`) : bad(`${P} /all?collapse=${pa} — the arrow end ${JSON.stringify(e)}, the stage ${pbStage?.key} at ${mid}`);
        await go(`/all?collapse=${pb}`);
        s = await look(); e = ends(s.ad); mid = await barMid(paStage);
        s.arrow > 0 && e && mid != null && e.ay === mid ? ok(`${P} /all?collapse=${pb} — the arrow starts on the row of ${paStage} (y ${mid})`) : bad(`${P} /all?collapse=${pb} — the arrow start ${JSON.stringify(e)}, the stage ${paStage} at ${mid}`);
        await go(`/all?collapse=${encodeURIComponent(`${pb},nope,<img src=x onerror=alert(1)>`)}`);
        s = await look();
        s.grp[pb]?.tw === "▸" && s.grp[pa]?.tw === "▾" && s.collapse === pb ? ok(`${P} unknown and malformed names are dropped from the address (collapse=${s.collapse})`) : bad(`${P} malformed — ${JSON.stringify(s)}`);
        await go("/all?collapse=*&zoom=week");
        await evalJs("document.querySelector('.ctl [data-rollup]').click()"); await sleep(200);
        s = await look();
        s.btn === "collapse" && !s.collapse && s.rows > 0 && s.search.includes("zoom=week") ? ok(`${P} "expand all" unfolds and drops collapse, the other parameters stay (${s.search})`) : bad(`${P} expand all — ${JSON.stringify(s)}`);
        await evalJs("localStorage.clear()");
        if (errors.length) bad(`${P} page error — ${errors[0].split("\n")[0]}`); else ok(`${P} no page errors and no CSP violations`);
    } else if (mode === "agent") {
        // the stage's agent: an "agent" line in the panel (name, where the assignment came from) and in the Gantt tooltip; a stage without an agent has no line (selector control)
        const [path, want, other] = args;
        await go(path);
        const key = path.split("#")[1];
        const pa = await evalJs("(() => { const d = document.querySelector('.side.open dd.agent'); return d ? { text: d.textContent, dt: d.previousElementSibling?.textContent, html: d.innerHTML } : null; })()");
        pa && pa.dt === "agent" && pa.text.includes(want) && !pa.html.includes("<") ? ok(`agent: panel ${key} — "${pa.text}"`) : bad(`agent: panel ${key} — ${JSON.stringify(pa)}`);
        await evalJs(`(() => { const g = document.querySelector('svg g[data-key="${key}"]'); g.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 200, bubbles: true })); })()`);
        const tip = await evalJs("document.querySelector('.pg .tip .ag')?.textContent ?? ''");
        tip.startsWith("agent: ") && tip.includes(want) ? ok("agent: Gantt tooltip") : bad(`agent: Gantt tooltip — "${tip}"`);
        await go(`${path.split("#")[0]}#${other}`);
        const no = await evalJs("(() => ({ open: !!document.querySelector('.side.open h2'), agent: !!document.querySelector('.side.open dd.agent') }))()");
        no.open && !no.agent ? ok(`agent: ${other} without an agent has no line`) : bad(`agent: a stage without an agent — ${JSON.stringify(no)}`);
        if (errors.length) bad(`agent: page error — ${errors[0].split("\n")[0]}`); else ok("agent: no page errors and no CSP violations");
    } else if (mode === "pilots") {
        const [pOpen, pLate, pClosed, stagePath, uid, roPath, xssPath, pGoing, pToday, pLateN, pWait, pPauseN, pAcc, pRoll, pReop, pReopTo, pExt, pExtTo] = args;
        const toS = (id) => String(id).slice(String(id).lastIndexOf("/P-") + 1);
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const card = (id) => `document.querySelector('.qc.pc[data-p="${id}"]')`;
        await go("/pilots");
        const w = await evalJs(`(() => { const t = [...document.querySelectorAll('.qtabs .qtab')].map((a) => ({ t: a.dataset.tab, on: a.classList.contains('on'), text: a.textContent }));
            const cov = ${card(pOpen)}?.querySelector('.pcov'), track = cov?.querySelector('.cov'), fill = track?.querySelector('.covf');
            const tw = track ? parseFloat(getComputedStyle(track).width) : 0, fw = fill ? parseFloat(getComputedStyle(fill).width) : 0;
            return { t, open: !!${card(pOpen)}, late: ${card(pLate)}?.classList.contains('late') ?? null, closed: !!${card(pClosed)}, acts: document.querySelectorAll('.qc.pc button[data-act], .qc.pc textarea, .qc.pc input').length,
                bad: [...document.querySelectorAll('.qc.pc *')].filter((e) => /^(script|iframe|img|object|embed|form)$/i.test(e.localName) || [...e.attributes].some((a) => /^on/i.test(a.name))).length, xss: window.__xss ?? null,
                cov: cov?.textContent ?? '', ratio: tw ? fw / tw : null, unit: ${card(pLate)}?.querySelector('.pcov')?.textContent ?? '',
                order: [...document.querySelectorAll('.qc.pc')].map((x) => x.dataset.p) }; })()`);
        w.t.length === 2 && w.t[0].on && /^Open \(\d+\)$/.test(w.t[0].text) && /^Closed \(\d+\)$/.test(w.t[1].text) ? ok(`pilots: tabs — ${w.t.map((x) => x.text).join(" · ")}`) : bad(`pilots: tabs — ${JSON.stringify(w.t)}`);
        w.open && w.late === true && !w.closed ? ok(`pilots: "Open" has ${pOpen} and ${pLate} (overdue, highlighted), no closed one`) : bad(`pilots: open — ${JSON.stringify(w)}`);
        w.order.indexOf(pLate) < w.order.indexOf(pOpen) ? ok("pilots: the nearest check is on top") : bad(`pilots: order — ${w.order.join(",")}`);
        w.acts > 0 && !w.bad && w.xss === null ? ok("pilots: cards with write forms (buttons and fields by can), harmful markup in the text is not in the DOM and did not run") : bad(`pilots: buttons/harmful markup — ${JSON.stringify(w)}`);
        w.cov.includes("537 of 538 hosts") && w.cov.includes("99.8 %") && w.ratio > 0.99 && w.ratio <= 1 ? ok(`pilots: coverage in the card — ${w.cov}, bar ${(w.ratio * 100).toFixed(1)} %`) : bad(`pilots: coverage in the card — ${JSON.stringify(w)}`);
        const nul = await evalJs(`[...document.querySelectorAll('.qc.pc')].map((e) => e.textContent).filter((t) => /\\bnull\\b/.test(t) || /10 of 15/.test(t))`);
        nul.length === 1 && /10 of 15 · 66\.7 %/.test(nul[0]) && !/\bnull\b/.test(nul[0]) ? ok("pilots: coverage without a unit is \"10 of 15 · 66.7 %\", without \"null\"") : bad(`pilots: coverage without a unit — ${JSON.stringify(nul)}`);
        w.unit.includes("target 5 <img src=x onerror=window.__xss=1>") && w.xss === null ? ok("pilots: the target unit is shown as text, harmful markup did not run") : bad(`pilots: target unit — ${JSON.stringify(w)}`);
        // thresholds: the card has "thresholds k of n ✓" and the verdict of each threshold (the same form as in the cli), series are mini bars
        // with a height as a number 0…100 % and the value with a date in the tooltip; harmful markup in the title and criterion of the same fixture is text
        const th = await evalJs(`(() => { const e = ${card(pOpen)}; return e && { rows: [...e.querySelectorAll('.th')].map((x) => x.textContent), text: e.textContent,
            sparks: [...e.querySelectorAll('.spark')].map((sp) => [...sp.querySelectorAll('.sb')].map((b) => parseFloat(b.style.height))),
            sbTitles: [...e.querySelectorAll('.spark .sb')].map((b) => b.getAttribute('title') ?? ''), xss: window.__xss ?? null }; })()`);
        th && th.rows.some((t) => /^thresholds 1 of 2 ✓$/.test(t)) && th.rows.some((t) => /errors = 0 → 2 ✗/.test(t)) && th.rows.some((t) => /latency_s ≤ 60 → 12\.5 ✓/.test(t)) && !th.rows.some((t) => /no number/.test(t)) ? ok(`pilots: thresholds in the card — ${th.rows.filter((t) => /=|≤/.test(t)).join(" · ")}`) : bad(`pilots: thresholds in the card — ${JSON.stringify(th)}`);
        th && th.sparks.length === 2 && th.sparks.every((bs) => bs.length === 2 && bs.every((n) => Number.isFinite(n) && n >= 0 && n <= 100)) && th.sbTitles.length === 4 && th.sbTitles.every((t) => /^\d{2}\.\d{2} · /.test(t)) ? ok(`pilots: metric series — bars ${JSON.stringify(th.sparks)} with a height of 0…100 %, values and dates in the tooltip`) : bad(`pilots: metric series — ${JSON.stringify(th)}`);
        th && th.text.includes("<img src=x onerror=window.__xss=1>") && th.xss === null ? ok("pilots: threshold fixture — harmful markup in the title and criterion is shown as text, __xss is not set") : bad(`pilots: threshold fixture — ${JSON.stringify(th)?.slice(0, 300)}`);
        // state badge: an open pilot in each shown state has a class and a label in the card header;
        // "overdue N days" counts whole days in the plan time zone (the fixture has three); harmful markup in the pilot title is text, not DOM
        const bs = await evalJs(`(() => { const one = (id) => { const c = document.querySelector('.qc.pc[data-p="' + id + '"]'); const b = c?.querySelector('.qh .pst');
            return b && { cls: b.className, label: b.textContent.trim(), title: b.getAttribute('title') ?? '', text: c.textContent, img: c.querySelectorAll('img, script').length }; };
            return { going: one("${pGoing}"), today: one("${pToday}"), late: one("${pLateN}"), waiting: one("${pWait}"), paused: one("${pPauseN}"), xss: window.__xss ?? null }; })()`);
        bs.going?.cls === "pst pst-going" && bs.going.label === "going" && bs.today?.cls === "pst pst-today" && bs.today.label === "today" &&
        bs.late?.cls === "pst pst-late" && bs.late.label === "overdue 3 days" && bs.late.title.includes("overdue by 3 days") &&
        bs.waiting?.cls === "pst pst-waiting" && bs.waiting.label === "waits for a decision" &&
        bs.paused?.cls === "pst pst-paused" && bs.paused.label === "paused" ? ok("pilots: badge in the card — going/today/overdue 3 days/waits for a decision/paused") : bad(`pilots: state badges — ${JSON.stringify(bs)}`);
        bs.late?.text.includes("<img src=x onerror=window.__xss=1>") && bs.late.img === 0 && bs.xss === null ? ok("pilots: harmful markup in the pilot title is text, the badge is intact, __xss is not set") : bad(`pilots: badge with a harmful title — ${JSON.stringify(bs?.late)}`);
        const lg = await evalJs(`(() => { const b = [...document.querySelectorAll('.top .popw button.tb')].find((x) => x.textContent === '?'); b?.click();
            const rows = [...document.querySelectorAll('.pop .plg > div')].map((d) => d.textContent); return { n: rows.length, late: rows.some((t) => t.includes("overdue 3 days")) }; })()`);
        lg.n === 9 && lg.late ? ok("pilots: \"?\" in the header is a legend of the nine states with badges") : bad(`pilots: legend — ${JSON.stringify(lg)}`);
        (await evalJs("document.querySelector('.rail .ri[data-sec=pilots] .rn')?.textContent ?? ''")) === String(w.order.length) ? ok("pilots: the Pilots section in the section rail counts the open ones") : bad(`pilots: section icon — "${await evalJs("document.querySelector('.rail .ri[data-sec=pilots]')?.outerHTML ?? 'none'")}"`);
        await go("/pilots?state=closed");
        const c = await evalJs(`(() => { const e = ${card(pClosed)}; return e && { on: document.querySelector('.qtabs .qtab.on')?.dataset.tab, end: e.querySelector('.qa')?.textContent ?? '', checks: e.querySelectorAll('.pch').length, to: [...e.querySelectorAll('.qa a')].map((a) => a.textContent) }; })()`);
        c?.on === "closed" && /extended/.test(c.end) && c.checks >= 1 && c.to.length === 1 ? ok(`pilots: "Closed" — ${pClosed}: outcome, checks, a link to the next ${c.to[0]}`) : bad(`pilots: closed — ${JSON.stringify(c)}`);
        // "Closed" in the Pilots section is active, "All pilots" is not; the section panel draws one section (sec in localStorage is
        // "plans"), so open Pilots by a click on the rail icon, as a person would; closed badges — accepted/rolled back/reopened/extended → P-m
        await evalJs(`document.querySelector('.rail .ri[data-sec=pilots]')?.click()`);
        const nv = await evalJs(`[...document.querySelectorAll('.sp .ni.on')].map((a) => a.getAttribute('href'))`);
        nv.some((x) => x?.endsWith("/pilots?state=closed")) && !nv.some((x) => x?.endsWith("/pilots")) ? ok("pilots: section — \"Closed\" is highlighted, \"All pilots\" is not") : bad(`pilots: section at state=closed — ${JSON.stringify(nv)}`);
        const bc = await evalJs(`(() => { const one = (id) => { const b = document.querySelector('.qc.pc[data-p="' + id + '"] .qh .pst'); return b && { cls: b.className, label: b.textContent.trim() }; };
            return { acc: one("${pAcc}"), roll: one("${pRoll}"), reop: one("${pReop}"), ext: one("${pExt}") }; })()`);
        bc.acc?.cls === "pst pst-accepted" && bc.acc.label === "accepted" && bc.roll?.cls === "pst pst-rolled_back" && bc.roll.label === "rolled back" &&
        bc.reop?.cls === "pst pst-reopened" && bc.reop.label === `reopened → ${toS(pReopTo)}` &&
        bc.ext?.cls === "pst pst-extended" && bc.ext.label === `extended → ${toS(pExtTo)}` ? ok("pilots: closed — accepted/rolled back/reopened (over accepted)/extended → continuation") : bad(`pilots: closed badges — ${JSON.stringify(bc)}`);
        await evalJs(`${card(pClosed)}.querySelector('.qa a').click()`);
        const nx = c?.to?.[0];
        (await until(`document.activeElement !== null && !!${card(nx)} && Math.abs(${card(nx)}.getBoundingClientRect().top) < innerHeight`, 3000)) ? ok(`pilots: the link to the next one shows its card ${nx}`) : bad(`pilots: moving to the next ${nx} did not show the card`);
        await go("/hanging");
        const hv = await evalJs("[...document.querySelectorAll('.hang tr.pl')].map((r) => { const b = r.querySelector('td > b'), k = r.querySelector('td .kid a'); return { p: r.dataset.p, late: r.classList.contains('late'), href: k?.getAttribute('href') ?? '', id: k?.textContent ?? '', cov: r.querySelector('.pcov')?.textContent ?? '', th: r.querySelector('.th')?.textContent ?? '', cps: r.querySelectorAll('td .kid button.cp').length, first: !!(b && k && !b.contains(k) && (b.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING)) && !r.querySelector('td.p') }; })");
        const iO = hv.findIndex((r) => r.p === pOpen), iL = hv.findIndex((r) => r.p === pLate);
        iO >= 0 && iL >= 0 && iL < iO && hv[iL].late && !hv[iO].late && hv[iO].href.endsWith(`/pilots?state=open#p-${pOpen.replace("/P-", "-")}`) && hv[iO].cov.includes("537 of 538 hosts") ? ok("pilots: Hanging — pilot rows with coverage, the nearest on top, the overdue one highlighted, a link into the window") : bad(`pilots: Hanging — ${JSON.stringify(hv)}`);
        iO >= 0 && hv[iO].th.includes("thresholds 1 of 2 ✓") ? ok("pilots: Hanging — a pilot row with \"thresholds 1 of 2 ✓\"") : bad(`pilots: Hanging — thresholds: ${JSON.stringify(hv[iO] ?? null)}`);
        hv.length && hv.every((r) => r.first && r.id === r.p && r.cps === 2) ? ok("pilots: Hanging — title first, the pilot id (a link) with both copy buttons on the line under it") : bad(`pilots: Hanging — title/id order — ${JSON.stringify(hv)}`);
        await go(stagePath);
        const key = stagePath.split("#")[1];
        const pn = await evalJs(`(() => { const a = document.querySelector('.side.open .pflow a.fr[data-p="${pOpen}"]'); return { href: a?.getAttribute('href') ?? null, badge: document.querySelector('.lrow[data-key="${key}"] .bd .pst')?.textContent.trim() ?? '',
            cov: a?.querySelector('.pcov')?.textContent ?? '', rowCov: document.querySelector('.lrow[data-key="${key}"] .pilcov')?.textContent ?? '', th: a?.querySelector('.th')?.textContent ?? '' }; })()`);
        pn.href?.endsWith(`/pilots?state=open#p-${pOpen.replace("/P-", "-")}`) && pn.badge === "going" && pn.cov.includes("537 of 538 hosts") && pn.cov.includes("99.8 %") && pn.rowCov.includes("537 of 538 hosts") ? ok(`pilots: the stage panel and row — ${pOpen} with coverage, a link into the window, Gantt badge "${pn.badge}"`) : bad(`pilots: stage panel — ${JSON.stringify(pn)}`);
        // a pilot row in the panel: the first column (16 px) is only the state dot, the label is in fd; the dot does not overlap P-n
        const pl = await evalJs(`(() => { const a = document.querySelector('.side.open .pflow a.fr[data-p="${pOpen}"]'); const d = a?.firstElementChild, c = a?.querySelector('code');
            if (!d || !c) return null; const r1 = d.getBoundingClientRect(), r2 = c.getBoundingClientRect();
            return { first: d.className, right: Math.round(r1.right), code: Math.round(r2.left), label: a.querySelector('.fd .pst')?.textContent ?? '' }; })()`);
        pl && /\bonly\b/.test(pl.first) && pl.right <= pl.code && pl.label === "going" ? ok(`pilots: panel — the state dot does not overlap P-n, the label "${pl.label}" is in the row`) : bad(`pilots: panel — the badge overlaps P-n or there is no label: ${JSON.stringify(pl)}`);
        pn.th?.includes("thresholds 1 of 2 ✓") ? ok("pilots: stage panel — a pilot row with \"thresholds 1 of 2 ✓\"") : bad(`pilots: stage panel — thresholds: ${JSON.stringify(pn)}`);
        await evalJs(`(() => { const g = document.querySelector('svg g[data-key="${key}"]'); g.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 200, bubbles: true })); })()`);
        const pt = await evalJs(`({ text: document.querySelector('.pg .tip .pl')?.textContent ?? '', bar: !!document.querySelector('.pg .tip .cov') })`);
        pt.text.includes("537 of 538 hosts") && pt.text.includes("99.8 %") && !pt.bar ? ok("pilots: Gantt tooltip — coverage as text") : bad(`pilots: Gantt tooltip — ${JSON.stringify(pt)}`);
        pt.text.includes("thresholds 1 of 2 ✓") ? ok("pilots: Gantt tooltip — a pilot row with \"thresholds 1 of 2 ✓\"") : bad(`pilots: Gantt tooltip — thresholds: ${JSON.stringify(pt)}`);
        // rollout: a stage with a single pilot without a rollout target prints no "wave", neither in the panel nor in the Gantt row
        const noRo = await evalJs(`(() => ({ side: document.querySelector('.side.open')?.textContent ?? '', row: document.querySelector('.lrow[data-key="${key}"]')?.textContent ?? '' }))()`);
        !noRo.side.includes("wave") && !noRo.row.includes("wave") ? ok(`rollout: ${stagePath} — one pilot without a target: no "wave" printed`) : bad(`rollout: "wave" at a stage without a rollout — panel "${noRo.side.slice(0, 200)}", row "${noRo.row.slice(0, 120)}"`);
        await evalJs(`document.querySelector('.side.open .pflow a.fr[data-p="${pOpen}"]').click()`);
        (await until(`location.pathname.endsWith('/pilots') && !!${card(pOpen)}`, 8000)) ? ok(`pilots: from the panel to the Pilots window, card ${pOpen}`) : bad(`pilots: moving from the panel — ${await evalJs("location.href")}`);
        // a link with a stale tab (?state=open#p-<closed>): the tab follows the pilot
        await go(`/pilots?state=open#p-${pClosed.replace("/P-", "-")}`);
        (await until(`document.querySelector('.qtabs .qtab.on')?.dataset.tab === 'closed' && !!${card(pClosed)}`, 5000)) ? ok(`pilots: a link with a stale tab shows ${pClosed} on "Closed"`) : bad(`pilots: stale tab — ${await evalJs("document.querySelector('.qtabs .qtab.on')?.dataset.tab")}`);
        await page("Page.navigate", { url: "about:blank" }); await sleep(100); await page("Page.navigate", { url: `${base}/s/${uid}` });
        (await until(`location.pathname.endsWith('/pilots') && document.querySelector('.qtabs .qtab.on')?.dataset.tab === 'closed' && !!${card(pClosed)}`, 8000)) ? ok(`pilots: /s/<uuid> shows the card ${pClosed} on the "Closed" tab`) : bad(`pilots: permanent link — ${await evalJs("location.href")}`);
        // a stage rolled out in waves: target 1,699 hosts, waves 538 + 318 (an extension is the same wave) + 782, the fourth in "servers".
        // The panel has the total coverage with a bar and the current wave, the "different unit" is named, pilots have "· wave k of n"; the Gantt row has the same
        // text and bar, the tooltip has text; Hanging has pilot rows with the stage's rollout; a unit with harmful markup is text, not DOM
        const RO_TEXT = "rollout 1,638 of 1,699 hosts · 96.4 %";
        await go(roPath);
        const roKey = roPath.split("#")[1];
        const rl = await evalJs(`(() => { const f = document.querySelector('.side.open .roflow'); if (!f) return null;
            const ln = f.querySelector('.roline'), track = ln?.querySelector('.cov'), fill = track?.querySelector('.covf');
            const tw = track ? parseFloat(getComputedStyle(track).width) : 0, fw = fill ? parseFloat(getComputedStyle(fill).width) : 0;
            const row = document.querySelector('.lrow[data-key="${roKey}"] .roline');
            return { text: (ln?.textContent ?? '').replace(/\\u202f/g, ' '), ratio: tw ? fw / tw : null, excl: [...f.querySelectorAll('.roex')].map((x) => x.textContent),
                wnums: [...document.querySelectorAll('.side.open .pflow .fr')].map((x) => (x.textContent.match(/wave (\\d+) of (\\d+)/) ?? [])[1] ?? '?').join(","),
                rowText: (row?.textContent ?? '').replace(/\\u202f/g, ' '), rowBar: !!row?.querySelector('.cov') }; })()`);
        rl?.text.startsWith(`${RO_TEXT} · wave`) && rl.ratio > 0.95 && rl.ratio < 0.97 ? ok(`rollout: panel ${roKey} — "${rl.text}", bar ${(rl.ratio * 100).toFixed(1)} % of the track`) : bad(`rollout: panel ${roKey} — ${JSON.stringify(rl)}`);
        rl?.excl.includes("wave 4 — a different unit (servers)") ? ok("rollout: panel — a wave with a different unit is named") : bad(`rollout: different unit — ${JSON.stringify(rl?.excl)}`);
        rl?.wnums === "1,2,2,3,4" ? ok("rollout: pilot rows have \"· wave k of 4\", an extension in the same wave") : bad(`rollout: pilot rows — waves ${rl?.wnums}`);
        rl?.rowText.startsWith(`${RO_TEXT} · wave`) && rl.rowBar ? ok(`rollout: Gantt row — "${rl.rowText}" with a bar`) : bad(`rollout: Gantt row — ${JSON.stringify(rl)}`);
        await evalJs(`(() => { const g = document.querySelector('svg g[data-key="${roKey}"]'); g.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 200, bubbles: true })); })()`);
        const rt = await evalJs(`({ text: (document.querySelector('.pg .tip .ro')?.textContent ?? '').replace(/\\u202f/g, ' '), bar: !!document.querySelector('.pg .tip .ro .cov'), excl: (document.querySelector('.pg .tip .ro')?.textContent ?? '').includes('a different unit') })`);
        rt.text.startsWith(`${RO_TEXT} · wave`) && !rt.bar && !rt.excl ? ok("rollout: Gantt tooltip — the total coverage as text, without a bar") : bad(`rollout: Gantt tooltip — ${JSON.stringify(rt)}`);
        await go("/hanging");
        const hr = await evalJs(`[...document.querySelectorAll('.hang tr.pl')].map((r) => ({ ro: (r.querySelector('.roline')?.textContent ?? '').replace(/\\u202f/g, ' '), wave: (r.querySelector('td.d')?.textContent.match(/wave (\\d+) of (\\d+)/) ?? [])[1] ?? '' })).filter((x) => x.ro)`);
        if (hr.length === 4 && hr.every((x) => x.ro.startsWith(`${RO_TEXT} · wave 4 of 4`)) && hr.map((x) => x.wave).sort().join() === "1,2,3,4") ok("rollout: Hanging — pilot rows with the stage's total coverage and \"· wave k of n\"");
        else bad(`rollout: Hanging — ${JSON.stringify(hr)}`);
        await go(xssPath);
        const rx = await evalJs(`(() => { const f = document.querySelector('.side.open .roflow'); if (!f) return null;
            return { text: f.textContent, imgs: document.querySelectorAll('.side.open .roflow img, .side.open .roflow script').length, attrs: [...document.querySelectorAll('.side.open .roflow *')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length, xss: window.__xss ?? null }; })()`);
        rx && rx.text.includes("<img src=x onerror=window.__xss=1>") && rx.text.includes("rollout") && !rx.imgs && !rx.attrs && rx.xss === null ? ok("rollout: a unit with harmful markup is shown as text and did not run") : bad(`rollout: harmful unit — ${JSON.stringify(rx)}`);
        // the stage panel in the Pilots window (plan-list-stage-panel): a plain left click on a stage link in a pilot card
        // opens the stage panel on the right without leaving the window; href, Ctrl-click are the old link to the Gantt; a <plan>/<key> link
        // in the description loads the plan and opens right here; ✕ and Esc close it
        await go("/pilots");
        await until(`!!${card(pOpen)}`, 8000); // the pilot card with a stage link must be drawn before the click
        const lpLink = `${card(pOpen)}?.querySelector('a[href*="/p/pi#"]')`;
        const lpHref = await evalJs(`${lpLink}?.getAttribute('href') ?? ''`);
        const lpTitle = await evalJs(`${lpLink}?.title ?? ''`);
        const lpUrl0 = await evalJs("location.href");
        await evalJs(`${lpLink}?.click()`);
        const lpOpened = await until("document.querySelector('.side.open .ph h2')?.textContent ?? ''", 8000);
        const lp0 = await evalJs(`(() => { const s = document.querySelector('.side.open'); return s && { h2: s.querySelector('.ph h2')?.textContent ?? '', text: s.textContent ?? '', strong: !!s.querySelector('.md strong'),
            bad: [...s.querySelectorAll('*')].filter((e) => /^(script|iframe|img|object|embed|form)$/i.test(e.localName) || [...e.attributes].some((a) => /^on/i.test(a.name))).length, xss: window.__xss ?? null, href: location.href }; })()`);
        lpOpened && lpTitle && lp0?.h2 === lpTitle ? ok(`listpanel: Pilots — a click on the stage of ${pOpen} opens the panel "${lpTitle}" in this same window`) : bad(`listpanel: Pilots — the panel did not open by a click — ${JSON.stringify({ lpOpened, lpTitle, lp0 })}`);
        lp0?.text.includes("for the window panel") && lp0.strong ? ok("listpanel: Pilots — the panel has the stage description as markdown (the fixture marker and **bold** are visible)") : bad(`listpanel: Pilots — no description in the panel — ${String(lp0?.text ?? "").slice(0, 200)}`);
        lp0?.bad === 0 && lp0?.xss === null && lp0?.text.includes("<img src=x onerror=window.__xss=1>") ? ok("listpanel: Pilots — harmful markup in the panel description is text, did not run, __xss is not set") : bad(`listpanel: Pilots — harmful markup in the panel — ${JSON.stringify(lp0)?.slice(0, 300)}`);
        lp0?.href === lpUrl0 && lpHref.includes("/p/pi#") ? ok("listpanel: Pilots — the window's address did not change, the link's href still points to the Gantt") : bad(`listpanel: Pilots — address/href — ${JSON.stringify({ lpHref, now: lp0?.href, was: lpUrl0 })}`);
        const lpHasRef = await evalJs(`(() => { const a = [...document.querySelectorAll('.side.open a.sref')].find((x) => x.textContent === "pi/a"); a?.click(); return !!a; })()`);
        const lpSwitched = lpHasRef && await until("document.querySelector('.side.open .ph h2')?.textContent === 'stage a'", 8000);
        lpSwitched ? ok("listpanel: Pilots — the link \"pi/a\" inside the panel makes the same window panel show \"stage a\"") : bad(`listpanel: Pilots — link inside the panel — ${JSON.stringify({ lpHasRef, h2: await evalJs("document.querySelector('.side.open .ph h2')?.textContent ?? ''") })}`);
        await evalJs("document.querySelector('.side.open .ph .x')?.click()");
        await sleep(200);
        !(await evalJs("!!document.querySelector('.side.open')")) ? ok("listpanel: Pilots — ✕ closes the panel, the window stays") : bad("listpanel: Pilots — ✕ did not close the panel");
        await evalJs(`${lpLink}?.click()`);
        await until("document.querySelector('.side.open .ph h2')?.textContent ?? ''", 8000);
        await evalJs("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
        await sleep(200);
        !(await evalJs("!!document.querySelector('.side.open')")) ? ok("listpanel: Pilots — Esc closes the panel") : bad("listpanel: Pilots — Esc did not close the panel");
        const lpCtrl = await evalJs(`(() => { const a = ${lpLink}; if (!a) return null; const ev = new MouseEvent('click', { button: 0, ctrlKey: true, cancelable: true, bubbles: true }); a.dispatchEvent(ev); return { prevented: ev.defaultPrevented, open: !!document.querySelector('.side.open') }; })()`);
        lpCtrl && !lpCtrl.prevented && !lpCtrl.open ? ok("listpanel: Pilots — Ctrl-click does not open the panel, the link works as before (href to the Gantt)") : bad(`listpanel: Pilots — Ctrl-click — ${JSON.stringify(lpCtrl)}`);
        if (errors.length) bad(`pilots: page error — ${errors[0].split("\n")[0]}`); else ok("pilots: no page errors and no CSP violations");
    } else if (mode === "pilot-ops") {
        // the Pilots window on the loopback page (plan-pilot-ops), drawing only: buttons by can, the overdue one is marked,
        // a pilot paused from the cli shows "paused: <why>" as text and class paused in the card, Hanging, the panel and the Gantt
        // (tooltip and badge) instead of overdue, a harmful reason is text; a page without a token has no buttons and fields.
        // Pilot writes: loopback serve has no pilot routes, the write flow is in the gateway shell (mode pilotopsflow)
        const [pLate, pPaused, stagePath, notokPort] = args;
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const card = (id) => `document.querySelector('.qc.pc[data-p="${id}"]')`;
        await go("/pilots");
        const b1 = await evalJs(`(() => { const acts = [...document.querySelectorAll('.qc.pc button[data-act]')].map((x) => x.dataset.act);
            return { cards: document.querySelectorAll('.qc.pc').length, acts, late: ${card(pLate)}?.classList.contains('late') ?? null }; })()`);
        b1.cards === 5 && ["check", "pause", "resume", "next", "amend", "accept", "rollback", "extend"].every((a) => b1.acts.includes(a)) && !b1.acts.includes("reopen") ? ok("pilot-ops page: card buttons by can — check, pause, resume, reschedule, edit, accept/roll back/extend; open ones have no \"reopen\"") : bad(`pilot-ops page: buttons — ${JSON.stringify(b1)}`);
        b1.late === true ? ok(`pilot-ops page: ${pLate} is overdue (a check in the past), highlighted`) : bad(`pilot-ops page: ${pLate} is not marked overdue — ${JSON.stringify(b1)}`);
        // a pilot paused from the cli: the card has class paused, the "paused" badge and the reason <why> as text, no overdue and no "next check"
        const pz = await evalJs(`(() => { const c = ${card(pPaused)}; return { paused: c?.classList.contains('paused') ?? false, badge: c?.querySelector('.qh .pst')?.textContent.trim() ?? '', text: c?.querySelector('.qm .paused')?.textContent ?? '', title: c?.querySelector('.qm .paused')?.getAttribute('title') ?? '',
            late: c?.classList.contains('late'), label: c?.textContent.includes('next check:'), img: c?.querySelectorAll('img, script').length, xss: window.__xss ?? null }; })()`);
        pz.paused && pz.badge === "paused" && pz.text.startsWith("waiting from cli <img src=x onerror=window.__xss=1>") && pz.late === false && !pz.label && !pz.img && pz.xss === null ? ok("pilot-ops page: pause in the card — the \"paused\" badge, the reason <why> with class paused, overdue and \"next check\" hidden, harmful markup not in the DOM and did not run") : bad(`pilot-ops page: pause in the card — ${JSON.stringify(pz)}`);
        pz.title.includes("is not counted") ? ok("pilot-ops page: the pause tooltip — the previous check date is not counted") : bad(`pilot-ops page: pause tooltip — "${pz.title}"`);
        // Hanging: a paused row has the "paused" badge (the reason in the tooltip) without highlighting; an overdue open one is highlighted as before
        await go("/hanging");
        const hg = await evalJs(`(() => { const row = (id) => document.querySelector('.hang tr.pl[data-p="' + id + '"]'); const one = (r) => r && { paused: !!r.querySelector('td.d .pst-paused'), text: r.querySelector('td.d')?.textContent ?? '', title: r.querySelector('td.d .pst')?.getAttribute('title') ?? '', late: r.classList.contains('late') };
            return { pause: one(row('${pPaused}')), late: one(row('${pLate}')) }; })()`);
        hg.pause?.paused && hg.pause.text.includes("paused") && !hg.pause.text.includes("overdue") && hg.pause.title.includes("waiting from cli") && !hg.pause.late ? ok("pilot-ops page: Hanging — the \"paused\" badge instead of overdue, the reason in the tooltip, no highlighting") : bad(`pilot-ops page: Hanging — ${JSON.stringify(hg)}`);
        hg.late?.late === true && !hg.late.paused ? ok(`pilot-ops page: Hanging — the open ${pLate} is still highlighted as overdue`) : bad(`pilot-ops page: Hanging ${pLate} — ${JSON.stringify(hg)}`);
        // the stage panel and the Gantt: a paused pilot has the "paused" badge (the reason in the tooltip); the Gantt row badge is the worst state
        // of the open ones: stage b has a pause and "waits for a decision" without overdue, so the badge is "waits for a decision"; the open one keeps its check
        await go(stagePath);
        const key = stagePath.split("#")[1];
        const sg = await evalJs(`(() => { const fd = (id) => document.querySelector('.side .pflow a.fr[data-p="' + id + '"] .fd .pst'), dot = (id) => document.querySelector('.side .pflow a.fr[data-p="' + id + '"] .pst.only'); const badge = document.querySelector('.lrow[data-key="${key}"] .bd .pst');
            return { pause: fd('${pPaused}')?.textContent.trim() ?? '', ptitle: dot('${pPaused}')?.getAttribute('title') ?? '', cls: badge?.className ?? '', text: badge?.textContent.trim() ?? '', title: badge?.getAttribute('title') ?? '' }; })()`);
        sg.pause === "paused" && sg.ptitle.includes("waiting from cli") ? ok("pilot-ops page: stage panel — the \"paused\" badge at the paused pilot, the reason in the tooltip") : bad(`pilot-ops page: stage panel — ${JSON.stringify(sg)}`);
        sg.cls.includes("pst-waiting") && !sg.cls.includes("late") && sg.text === "waits for a decision" ? ok(`pilot-ops page: the badge on the Gantt row is the worst of the open ones, "waits for a decision" (${sg.cls})`) : bad(`pilot-ops page: Gantt badge — ${JSON.stringify(sg)}`);
        sg.title.includes("paused: waiting from cli") ? ok("pilot-ops page: the Gantt badge tooltip has \"paused: …\" at the paused pilot") : bad(`pilot-ops page: Gantt badge tooltip — "${sg.title}"`);
        await evalJs(`(() => { const g = document.querySelector('svg g[data-key="${key}"]'); g.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 200, bubbles: true })); })()`);
        const tp = await evalJs(`(() => { const rows = [...document.querySelectorAll('.pg .tip .pl')]; const one = (n) => rows.find((r) => r.textContent.startsWith('pilot P-' + n + ': '));
            const a = one(${+pPaused.split("P-")[1]}), b = one(${+pPaused.split("P-")[1]} + 1); return { pause: a?.querySelector('.paused')?.textContent ?? '', full: a?.textContent ?? '', open: b?.textContent ?? '' }; })()`);
        tp.pause.includes("paused: waiting from cli") && !tp.full.includes("overdue") && !tp.full.includes("check ") && tp.open.includes("check") ? ok("pilot-ops page: Gantt tooltip — \"paused: <why>\" instead of the check and overdue, the open pilot keeps its check") : bad(`pilot-ops page: Gantt tooltip — ${JSON.stringify(tp)}`);
        // a page without a write token (serve --host 0.0.0.0) has no buttons and fields
        await page("Page.navigate", { url: "about:blank" }); await sleep(100); await page("Page.navigate", { url: `http://127.0.0.1:${notokPort}/pilots` });
        const nt = await until(`document.querySelector('.pg') && document.querySelectorAll('.qc.pc').length > 0`, 10000);
        const nw = await evalJs(`(() => ({ cards: document.querySelectorAll('.qc.pc').length, fields: document.querySelectorAll('.qc.pc button[data-act], .qc.pc input, .qc.pc textarea').length,
            pw: (() => { try { return typeof PLAN_WRITE; } catch (e) { return "throw"; } })() }))()`);
        nt && nw.cards > 0 && nw.fields === 0 && nw.pw !== "function" ? ok("pilot-ops page: a page without a write token has cards, no buttons and no fields") : bad(`pilot-ops page: without a token — ${JSON.stringify(nw)}`);
        if (errors.length) bad(`pilot-ops page: page error — ${errors[0].split("\n")[0]}`); else ok("pilot-ops page: no page errors and no CSP violations");
    } else if (mode === "pilotopsflow") {
        // the full write flow of pilots from the page (plan-pilot-ops) in the gateway shell (gate.mjs) on behalf of the plan owner:
        // only the shared service has pilot routes (loopback serve writes only questions), so writes go through the gateway.
        // Pause with a harmful reason (as text), resume with a date, edit "where", a check with coverage and metrics by threshold,
        // accept and reopen with a link to the continuation and following it, all through PLAN_WRITE in the iframe
        const [path, pPause, pAccept, pResume, pAmend] = args;
        const plan = pPause.split("/")[0];
        const D = "document.querySelector('iframe')?.contentDocument";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const nav = async (p) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(p)}` }); };
        const card = (id) => `${D}?.querySelector('.qc.pc[data-p="${id}"]')`;
        const errOf = async (id) => await evalJs(`${card(id)}?.querySelector('.err')?.textContent ?? 'no .err'`);
        await nav(path);
        (await until(`!!${card(pPause)}`, 10000)) ? ok("pilot-ops page: (shell) the Pilots window through the gateway, the cards are drawn") : bad(`pilot-ops page: (shell) no card ${pPause} ${errors[0] ?? ""}`);
        const b1 = await evalJs(`(() => { const acts = [...${D}.querySelectorAll('.qc.pc[data-p^="${plan}/"] button[data-act]')].map((x) => x.dataset.act);
            return { acts, late: ${card(pPause)}?.classList.contains('late') ?? null }; })()`);
        ["check", "pause", "resume", "next", "amend", "accept", "rollback", "extend"].every((a) => b1.acts.includes(a)) && !b1.acts.includes("reopen") && b1.late === true ? ok(`pilot-ops page: (shell) the owner's buttons by can — all forms, open ones have no "reopen", ${pPause} is overdue`) : bad(`pilot-ops page: (shell) buttons — ${JSON.stringify(b1)}`);
        // a pause through the gateway with a harmful reason: the card is paused, the "paused" badge, the reason <why> as text, overdue and "next check" hidden
        await evalJs(`(() => { const d = ${card(pPause)}.querySelector('details[data-op=pause]'); d.open = true; const i = d.querySelector('input'); i.value = 'waiting for a window <img src=x onerror=window.__xss=1>'; i.dispatchEvent(new Event('input')); d.querySelector('button[data-act=pause]').click(); })()`);
        (await until(`${card(pPause)}?.classList.contains('paused')`, 8000)) ? ok(`pilot-ops page: (shell) a pause from the window through the gateway, ${pPause} is marked paused`) : bad(`pilot-ops page: (shell) ${pPause} did not pause — ${await errOf(pPause)}`);
        const pz = await evalJs(`(() => { const c = ${card(pPause)}; return { text: c.querySelector('.qm .paused')?.textContent ?? '', title: c.querySelector('.qm .paused')?.getAttribute('title') ?? '',
            late: c.classList.contains('late'), label: c.textContent.includes('next check:'), img: c.querySelectorAll('img, script').length, xss: ${D}.defaultView.__xss ?? null }; })()`);
        pz.text.startsWith("waiting for a window <img src=x onerror=window.__xss=1>") && !pz.late && !pz.label && !pz.img && pz.xss === null ? ok("pilot-ops page: (shell) pause in the card — the \"paused\" badge and the reason <why>, overdue and \"next check\" hidden, harmful markup not in the DOM and did not run") : bad(`pilot-ops page: (shell) pause in the card — ${JSON.stringify(pz)}`);
        pz.title.includes("is not counted") ? ok("pilot-ops page: (shell) the pause tooltip — the previous check date is not counted") : bad(`pilot-ops page: (shell) pause tooltip — "${pz.title}"`);
        // resume from the window (a pilot paused from the cli): the pause is lifted, the date from the form is the next check
        await evalJs(`(() => { const d = ${card(pResume)}.querySelector('details[data-op=resume]'); d.open = true; const i = d.querySelector('input[data-pk$=":rnext"]'); i.value = '2027-01-25'; i.dispatchEvent(new Event('input')); d.querySelector('button[data-act=resume]').click(); })()`);
        (await until(`!!${card(pResume)} && !${card(pResume)}.classList.contains('paused') && ${card(pResume)}.textContent.includes('25.01') && !${card(pResume)}.querySelector('.paused')`, 8000)) ? ok(`pilot-ops page: (shell) resume from the window — ${pResume}: the pause is lifted, next on 25.01`) : bad(`pilot-ops page: (shell) ${pResume} did not resume — ${await errOf(pResume)}`);
        // an edit of "where" from the window: the harmful value is text in the card's history ("amend <date> (<who>): …")
        await evalJs(`(() => { const c = ${card(pAmend)}; const d = c.querySelector('details[data-op=amend]'); d.open = true;
            const w = d.querySelector('input[data-pk$=":awhere"]'); w.value = 'host-4, host-5 <img src=x onerror=window.__xss=2>'; w.dispatchEvent(new Event('input'));
            const y = d.querySelector('input[data-pk$=":awhy"]'); y.value = 'narrowed the window'; y.dispatchEvent(new Event('input')); d.querySelector('button[data-act=amend]').click(); })()`);
        (await until(`!!${card(pAmend)}?.querySelector('.qamp')`, 8000)) ? ok(`pilot-ops page: (shell) an edit from the window — "amend" in the history of ${pAmend}`) : bad(`pilot-ops page: (shell) the edit of ${pAmend} did not appear — ${await errOf(pAmend)}`);
        const am = await evalJs(`(() => { const c = ${card(pAmend)}; return { line: c.querySelector('.qamp')?.textContent ?? '', imgs: c.querySelectorAll('img, script').length, xss: ${D}.defaultView.__xss ?? null }; })()`);
        am.line.includes("amend") && am.line.includes("narrowed the window") && am.line.includes("<img src=x onerror=window.__xss=2>") && !am.imgs && am.xss === null ? ok("pilot-ops page: (shell) edit — \"where\" with the new value, harmful markup as text and did not run") : bad(`pilot-ops page: (shell) edit in the card — ${JSON.stringify(am)}`);
        // a check from the window: result, coverage k/n, metrics one per line, the next date; coverage, the threshold verdict and the date are in the card
        await evalJs(`(() => { const c = ${card(pAmend)}; const d = c.querySelector('details[data-op=check]'); d.open = true;
            d.querySelector('textarea[data-pk$=":ctext"]').value = 'check from the window'; d.querySelector('textarea[data-pk$=":ctext"]').dispatchEvent(new Event('input'));
            d.querySelector('input[data-pk$=":ccov"]').value = '5/7'; d.querySelector('textarea[data-pk$=":cmet"]').value = 'errors=0\\ndelay=12.5'; d.querySelector('input[data-pk$=":cnext"]').value = '2027-01-20';
            d.querySelector('button[data-act=check]').click(); })()`);
        (await until(`${card(pAmend)}?.textContent.includes('5 of 7') && ${card(pAmend)}?.textContent.includes('errors = 0 → 0 ✓') && ${card(pAmend)}?.textContent.includes('thresholds 1 of 1 ✓')`, 8000)) ? ok("pilot-ops page: (shell) a check from the window — coverage 5 of 7, thresholds 1 of 1 ✓ with the metric comparison, \"check from the window\" in the history") : bad(`pilot-ops page: (shell) check of ${pAmend} — ${await evalJs(`${card(pAmend)}?.textContent.slice(0, 300) ?? ''`)} / ${await errOf(pAmend)}`);
        (await until(`${card(pAmend)}?.textContent.includes('20.01')`, 5000)) ? ok("pilot-ops page: (shell) the next check date from the check form is in the card") : bad(`pilot-ops page: (shell) date after the check — ${await errOf(pAmend)}`);
        // accept from the window, then reopen: the outcome, "reopened → P-m" with a link to the continuation and following it
        await evalJs(`(() => { const d = ${card(pAccept)}.querySelector('details[data-op=close]'); d.open = true; const i = d.querySelector('input[data-pk$=":cawhy"]'); i.value = 'accepted from the window'; i.dispatchEvent(new Event('input')); d.querySelector('button[data-act=accept]').click(); })()`);
        (await until(`!${card(pAccept)}`, 8000)) ? ok(`pilot-ops page: (shell) accept from the window — ${pAccept} left the "Open" tab`) : bad(`pilot-ops page: (shell) ${pAccept} was not accepted — ${await errOf(pAccept)}`);
        await nav(`${path}?state=closed`);
        (await until(`!!${card(pAccept)}?.querySelector('.qa')`, 10000)) ? ok(`pilot-ops page: (shell) the accepted ${pAccept} has its outcome on the "Closed" tab`) : bad(`pilot-ops page: (shell) ${pAccept} is not on "Closed"`);
        const cl = await evalJs(`(() => { const c = ${card(pAccept)}; return { acc: /accepted/.test(c.querySelector('.qa')?.textContent ?? ''), acts: [...c.querySelectorAll('button[data-act]')].map((x) => x.dataset.act) }; })()`);
        cl?.acc && cl.acts.join() === "reopen" ? ok(`pilot-ops page: (shell) the closed ${pAccept} has only "reopen" (the right is there), no outcome any more`) : bad(`pilot-ops page: (shell) closed ${pAccept} — ${JSON.stringify(cl)}`);
        await evalJs(`(() => { const d = ${card(pAccept)}.querySelector('details[data-op=reopen]'); d.open = true; const i = d.querySelector('input[data-pk$=":owhy"]'); i.value = 'errors came back'; i.dispatchEvent(new Event('input')); const x = d.querySelector('input[data-pk$=":onext"]'); x.value = '2027-01-05'; x.dispatchEvent(new Event('input')); d.querySelector('button[data-act=reopen]').click(); })()`);
        // wait for the outcome of the write itself, not for text: before the rewrite the card already has the summary "reopen" (it contains "reopen") —
        // the right sign: the reopen form is gone (can.reopen false) and a link appeared in the outcome
        (await until(`!!${card(pAccept)}?.querySelector('.qa a') && !${card(pAccept)}?.querySelector('details[data-op=reopen]')`, 8000)) ? ok(`pilot-ops page: (shell) reopen from the window — ${pAccept} is marked "reopened"`) : bad(`pilot-ops page: (shell) ${pAccept} did not reopen — ${await errOf(pAccept)}`);
        const rn = await evalJs(`(() => { const c = ${card(pAccept)}; const a = [...(c?.querySelectorAll('.qa a') ?? [])].pop(); const qa = [...(c?.querySelectorAll('.qa') ?? [])].pop();
            return { link: a?.textContent ?? '', imgs: (c?.querySelectorAll('img, script') ?? []).length, why: (qa?.textContent ?? '').includes('reopened') && (qa?.textContent ?? '').includes('errors came back') }; })()`);
        rn.link.startsWith(plan + "/P-") && /^P-\d+$/.test(rn.link.slice(plan.length + 1)) && !rn.imgs && rn.why ? ok(`pilot-ops page: (shell) "reopened → ${rn.link}" — a link to the continuation, "errors came back" as text`) : bad(`pilot-ops page: (shell) continuation link — ${JSON.stringify(rn)}`);
        await evalJs(`(() => { const a = [...(${card(pAccept)}?.querySelectorAll('.qa a') ?? [])].pop(); a.click(); })()`);
        (await until(`!!${card(rn.link)}`, 8000)) ? ok(`pilot-ops page: (shell) following the link — the continuation card ${rn.link} on the "Open" tab`) : bad(`pilot-ops page: (shell) moving to the continuation — ${await evalJs(`${D}?.location.href ?? ''`)}`);
        const cn = await evalJs(`(() => { const t = ${card(rn.link)}?.textContent ?? ''; return { from: t.includes('continuation of pilot'), ref: t.includes('${pAccept}'), where: t.includes('host-2'), next: t.includes('05.01') }; })()`);
        cn.from && cn.ref && cn.where && cn.next ? ok(`pilot-ops page: (shell) continuation ${rn.link} — "continuation of pilot ${pAccept}", where and the date from the reopen form`) : bad(`pilot-ops page: (shell) continuation card — ${JSON.stringify(cn)}`);
        if (errors.length) bad(`pilot-ops page: (shell) page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`); else ok("pilot-ops page: (shell) no page errors and no CSP violations");
    } else if (mode === "pilotopsrights") {
        // rights on pilot actions in the gateway shell (gate.mjs): a checker sees "check/pause/reschedule",
        // rights on the outcome and reopening are only for the one who opened it / the owner; a closed one without rights has no buttons
        const [path, pOpen, pClosed] = args;
        const D = "document.querySelector('iframe')?.contentDocument";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const nav = async (p) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(p)}` }); };
        const card = (id) => `${D}?.querySelector('.qc.pc[data-p="${id}"]')`;
        await nav(path);
        (await until(`!!${card(pOpen)}`, 10000)) ? ok(`pilot-ops page: (shell) the Pilots window through the gateway, card ${pOpen}`) : bad(`pilot-ops page: (shell) no card ${pOpen} ${errors[0] ?? ""}`);
        const rg = await evalJs(`(() => { const c = ${card(pOpen)}; return { acts: [...c.querySelectorAll('button[data-act]')].map((x) => x.dataset.act) }; })()`);
        ["check", "pause", "next"].every((a) => rg.acts.includes(a)) && ["amend", "accept", "rollback", "extend", "reopen"].every((a) => !rg.acts.includes(a)) ? ok(`pilot-ops page: (shell) ${pOpen} without a right on the outcome — ${rg.acts.join(", ")}, no "edit/accept/roll back/extend/reopen"`) : bad(`pilot-ops page: (shell) buttons of ${pOpen} — ${JSON.stringify(rg)}`);
        await evalJs(`(() => { const d = ${card(pOpen)}.querySelector('details[data-op=pause]'); d.open = true; const i = d.querySelector('input'); i.value = 'waiting from the window'; i.dispatchEvent(new Event('input')); d.querySelector('button[data-act=pause]').click(); })()`);
        (await until(`!!${card(pOpen)}?.querySelector('.qm .paused')`, 8000)) ? ok(`pilot-ops page: (shell) a pause from the window through the gateway — ${pOpen} "paused: waiting from the window"`) : bad(`pilot-ops page: (shell) the pause of ${pOpen} was not written — ${await evalJs(`${card(pOpen)}?.querySelector('.err')?.textContent ?? 'no .err'}`)}`);
        await nav(`${path}?state=closed`);
        (await until(`!!${card(pClosed)}`, 10000)) ? ok(`pilot-ops page: (shell) "Closed" through the gateway — ${pClosed}`) : bad(`pilot-ops page: (shell) no card ${pClosed}`);
        const cc = await evalJs(`(() => { const c = ${card(pClosed)}; return { acts: [...c.querySelectorAll('button[data-act]')].map((x) => x.dataset.act) }; })()`);
        !cc?.acts.length ? ok(`pilot-ops page: (shell) the closed ${pClosed} without rights has no buttons, no "reopen" either`) : bad(`pilot-ops page: (shell) closed ${pClosed} — ${JSON.stringify(cc)}`);
        if (errors.length) bad(`pilot-ops page: (shell) page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`); else ok("pilot-ops page: (shell) no page errors and no CSP violations");
    } else if (mode === "eventfix") {
        // event fixes: the stage panel and the feed (plan-event-fixes group 2). scenarios:
        // annulled|retimed|form|conflict|feedfix run in the gateway shell (/tools/plan/<route>, iframe);
        // hidden: there is no "fix" form, on a mirror (a plain page) or in the shell under another account (shell=shell)
        const [scn, ...rest] = args;
        const D = (scn === "hidden" && rest[2] !== "shell") || scn === "evparked" ? "document" : "document.querySelector('iframe')?.contentDocument";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const navShell = async (p) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/tools/plan${p}` }); };
        const openPanel = () => until(`!!${D}?.querySelector('.side .ev .el')`, 10000);
        // the only event of the target stage is the last .ev of the panel; the form is details.fxf inside it (fixCtl is nested in the event row)
        const lastEv = `(() => [...(${D}).querySelectorAll('.side .ev')].pop())()`;
        // "open the form + fill in + write"
        const openForm = async (why, op) => await evalJs(`(() => { const d = (${lastEv})?.querySelector('details.fxf');
            if (!d || !d.matches('details.fxf')) return "the event has no form"; d.open = true;
            ${op ? `d.querySelector('input[data-ff=op][value=${JSON.stringify(op)}]').click();` : ""}
            const w = d.querySelector('input[data-ff=why]'); w.value = ${JSON.stringify(why)}; w.dispatchEvent(new Event('input', { bubbles: true }));
            d.querySelector('[data-act=fix-go]').click(); return "ok"; })()`);
        if (scn === "annulled") {
            // an annulled event is struck through (the label and the time row), a note "annulled <who> <when>: <why>"; a harmful reason is text
            const [name, path, who, why] = rest;
            await navShell(path);
            (await openPanel()) ? null : bad(`${name}: the stage panel did not open ${errors[0] ?? ""}`);
            const st = await evalJs(`(() => { const ev = (${D}).querySelector('.side .ev.ann'); if (!ev) return null;
                return { label: ev.querySelector('.el')?.textContent ?? '', dec: getComputedStyle(ev.querySelector('.el')).textDecorationLine, decM: getComputedStyle(ev.querySelector('.m')).textDecorationLine,
                    fx: [...ev.querySelectorAll('.fx')].map((x) => x.textContent).join(" | "), imgs: ev.querySelectorAll('img, script').length, xss: (${D}).defaultView.__xss ?? null }; })()`);
            st && st.dec.includes("line-through") && st.decM.includes("line-through") && st.fx.includes("annulled") && st.fx.includes(who) && st.fx.includes(": ") && st.fx.includes(why) && !st.imgs && st.xss === null
                ? ok(`${name} (${st.label}: "${st.fx}")`) : bad(`${name} — ${JSON.stringify(st)}`);
        } else if (scn === "retimed") {
            // a moved event: the new date + "was <previous> · <who>: <why>", not struck through
            const [name, path, cur, was, why] = rest;
            await navShell(path);
            (await openPanel()) ? null : bad(`${name}: the stage panel did not open ${errors[0] ?? ""}`);
            const st = await evalJs(`(() => { const ev = (${D}).querySelector('.side .ev'); if (!ev) return null;
                return { cls: ev.className, label: ev.querySelector('.el')?.textContent ?? '', at: ev.querySelector('.m')?.textContent ?? '',
                    fx: [...ev.querySelectorAll('.fx')].map((x) => x.textContent).join(" | "), imgs: ev.querySelectorAll('img, script').length, xss: (${D}).defaultView.__xss ?? null }; })()`);
            st && !st.cls.includes("ann") && st.fx.includes(`was ${was}`) && st.fx.includes(" · ") && st.fx.includes(why) && st.fx.includes("Olga") && st.at.includes(cur) && !st.imgs && st.xss === null ? ok(`${name} (${st.at})`) : bad(`${name} — ${JSON.stringify(st)}`);
        } else if (scn === "hidden") {
            // no "fix": the events are drawn, but there are no fix forms, buttons or links (a non-author in the shell / a mirror)
            const [name, path] = rest;
            if (rest[2] === "shell") await navShell(path); else await go(path);
            if (!(await openPanel())) { bad(`${name}: the stage panel did not open ${errors[0] ?? ""}`); }
            else {
                const st = await evalJs(`(() => { const side = (${D}).querySelector('.side'); return { ev: side.querySelectorAll('.ev').length, fx: side.querySelectorAll('.fxf').length,
                    acts: (${D}).querySelectorAll('[data-act=fix],[data-act=fix-go]').length }; })()`);
                st.ev > 0 && !st.fx && !st.acts ? ok(`${name} (${st.ev} events, no forms)`) : bad(`${name} — ${JSON.stringify(st)}`);
            }
        } else if (scn === "form") {
            // the form right on the page: annul (a harmful reason is text), then restore; the panel refreshes itself
            const [nameA, nameB, path, whyA, whyB] = rest;
            await navShell(path);
            (await openPanel()) ? null : bad(`${nameA}: the stage panel did not open ${errors[0] ?? ""}`);
            const r1 = await openForm(whyA, "annul");
            r1 === "ok" && await until(`(() => { const ev = (${lastEv}); return !!ev?.classList.contains('ann') && [...ev.querySelectorAll('.fx')].some((x) => x.textContent.includes('annulled') && x.textContent.includes(${JSON.stringify(whyA)})); })()`, 9000) ? null : bad(`${nameA} — the event was not annulled from the form: ${await evalJs(`${D}?.querySelector('.side .fxf .err')?.textContent ?? 'no .err'}`)}`);
            const st = await evalJs(`(() => { const ev = (${lastEv}); return { imgs: ev.querySelectorAll('img, script').length, xss: (${D}).defaultView.__xss ?? null }; })()`);
            !st.imgs && st.xss === null ? ok(nameA) : bad(`${nameA} — harmful markup in the DOM: ${JSON.stringify(st)}`);
            const r2 = await openForm(whyB, "restore");
            r2 === "ok" && await until(`(() => { const ev = (${lastEv}); return !ev?.classList.contains('ann') && [...ev.querySelectorAll('.fx')].some((x) => x.textContent.includes('restored') && x.textContent.includes(${JSON.stringify(whyB)})); })()`, 9000) ? ok(nameB) : bad(`${nameB} — the event was not restored from the form: ${await evalJs(`${D}?.querySelector('.side .fxf .err')?.textContent ?? 'no .err'}`)}`);
        } else if (scn === "conflict") {
            // the server's refusal is shown in the panel: the event is already annulled from the cli, the "annul" form → 409 with the service's text
            const [name, path, why] = rest;
            await navShell(path);
            (await openPanel()) ? null : bad(`${name}: the stage panel did not open ${errors[0] ?? ""}`);
            const r = await openForm(why, "annul");
            r === "ok" && await until(`(${D})?.querySelector('.side .fxf .err')?.textContent?.length > 0`, 9000) ? null : bad(`${name}: ${r === "ok" ? "no .err in the panel after the refusal" : r}`);
            const err = await evalJs(`(${D})?.querySelector('.side .fxf .err')?.textContent ?? 'no .err'`);
            err.includes("already annulled") ? ok(`${name} ("${err}")`) : bad(`${name} — refusal text: ${err}`);
        } else if (scn === "feedfix") {
            // feed: an own row "event fix: <stage> — <what> · <why>" with the author; the original event is its own row;
            // the filters "kind: fixes" and "event: fix" give only fix rows
            const [name, namef, path] = rest;
            await navShell(path);
            if (!(await until(`!!(${D})?.querySelector('.feed tr')`, 10000))) bad(`${name}: the feed is not drawn ${errors[0] ?? ""}`);
            const rows = () => evalJs(`[...(${D}).querySelectorAll('.feed tr')].map((r) => ({ evk: r.querySelector('.evk')?.textContent ?? '', au: r.querySelector('.au')?.textContent ?? '', t: r.textContent }))`);
            let r = await rows();
            const fix = (op) => r.find((x) => x.evk.includes("fix") && x.t.includes(op));
            r.some((x) => x.evk.includes("fix")) && fix("started — annulled")?.au.includes("Olga") && fix("started — time") && fix("started — restored")
                && r.some((x) => !x.evk.includes("fix") && x.t.includes("fixes stage")) ? ok(name) : bad(`${name} — ${JSON.stringify(r.slice(0, 6))}`);
            const pick = async (f, v) => { await evalJs(`(() => { const s = (${D}).querySelector('select[data-f=${f}]'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
                await until(`(${D}).location.search.includes(${JSON.stringify(`${f}=${v}`)}) && !!(${D}).querySelector('.pg')`, 6000); await sleep(400); };
            await pick("kind", "fix");
            r = await rows();
            r.length && r.every((x) => x.evk.includes("fix")) ? ok(`${namef} (kind — ${r.length})`) : bad(`${namef}: kind fix — ${JSON.stringify(r.slice(0, 6))}`);
            await pick("ev", "fix");
            r = await rows();
            r.length && r.every((x) => x.evk.includes("fix")) ? ok(`${namef} (event — ${r.length})`) : bad(`${namef}: event fix — ${JSON.stringify(r.slice(0, 6))}`);
        } else if (scn === "evflow") {
            // stage events from the panel (ui-act): the assignee starts the stage, a refused "done" shows the server's text and keeps what was typed,
            // then "done" with a harmful effect closes it — the effect is text, the buttons are gone
            const [name, path, effect] = rest;
            const acts = () => evalJs(`[...(${D})?.querySelectorAll('.side .evb [data-act]') ?? []].map((b) => b.dataset.act).join(',')`);
            const click = (act) => evalJs(`(() => { const b = (${D}).querySelector('.side .evb [data-act=${act}]'); if (!b) return false; b.click(); return true; })()`);
            const type = (f, v) => evalJs(`(() => { const i = (${D}).querySelector('.side .evb input[data-ef=${f}]'); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await navShell(path);
            if (!(await until(`!!${D}?.querySelector('.side .evb')`, 10000))) { bad(`${name}: no event buttons in the panel ${errors[0] ?? ""} — ${await acts()}`); }
            else {
                const a0 = await acts();
                a0 === "ev-start,ev-done,ev-wait" ? ok(`${name}: a planned stage — start, done…, waiting…`) : bad(`${name}: buttons of a planned stage — ${a0}`);
                await click("ev-start");
                (await until(`!!(${D}).querySelector('.side .evb [data-act=ev-deployed]')`, 9000)) ? ok(`${name}: "start" from the panel — the stage is in progress (${await acts()})`) : bad(`${name}: start was not written — ${await evalJs(`(${D}).querySelector('.side .evb .err')?.textContent ?? 'no .err'`)}`);
                await click("ev-done");
                const typed = (await until(`!!(${D}).querySelector('.side .evb input[data-ef=effect]')`, 4000)) && await type("effect", effect) && await type("mr", "not an mr");
                await click("ev-go");
                const refused = await until(`((${D}).querySelector('.side .evb .err[role=alert]')?.textContent ?? '').length > 0`, 9000);
                const kept = await evalJs(`(() => { const s = (${D}).querySelector('.side .evb'); return { err: s.querySelector('.err')?.textContent ?? '', effect: s.querySelector('input[data-ef=effect]')?.value ?? null, go: !s.querySelector('[data-act=ev-go]')?.disabled }; })()`);
                typed && refused && kept.err.includes("repo!N") && kept.effect === effect && kept.go ? ok(`${name}: a refused "done" — the server's text (role=alert), the effect is kept ("${kept.err}")`) : bad(`${name}: refusal — ${JSON.stringify(kept)}`);
                await type("mr", "");
                await click("ev-go");
                const closed = await until(`!(${D}).querySelector('.side .evb') && [...(${D}).querySelectorAll('.side dd')].some((x) => x.textContent.includes(${JSON.stringify(effect)}))`, 9000);
                const st = await evalJs(`(() => { const side = (${D}).querySelector('.side'); return { imgs: side.querySelectorAll('img, script').length, xss: (${D}).defaultView.__xss ?? null }; })()`);
                closed && !st.imgs && st.xss === null ? ok(`${name}: "done" with an effect — the stage is closed, the effect is text, no buttons left`) : bad(`${name}: done — ${JSON.stringify({ closed, ...st, err: await evalJs(`(${D}).querySelector('.side .evb .err')?.textContent ?? 'no .err'`) })}`);
            }
        } else if (scn === "evhidden") {
            // no event buttons for a stranger (neither the assignee nor the plan owner): the panel opens, the events are drawn, no .evb
            const [name, path] = rest;
            await navShell(path);
            if (!(await openPanel())) bad(`${name}: the stage panel did not open ${errors[0] ?? ""}`);
            else {
                const st = await evalJs(`(() => ({ evb: (${D}).querySelectorAll('.side .evb').length, acts: (${D}).querySelectorAll('.side [data-act^=ev-]').length, ev: (${D}).querySelectorAll('.side .ev').length }))()`);
                !st.evb && !st.acts && st.ev > 0 ? ok(`${name} (${st.ev} events, no buttons)`) : bad(`${name} — ${JSON.stringify(st)}`);
            }
        } else if (scn === "evparked") {
            // a local serve page (no account: can.event everywhere): a parked stage keeps its buttons with a note that «start» unparks it, a stage
            // waiting for a parked one — a note that its input stays parked, a stage of a parked plan — no buttons and a note why; then «start»
            // from the panel (the note is gone) and a fix of that event from the panel's form (the fix route of the local serve). The test runs the
            // page in Russian: the fix form's op values must stay the REST words (annul | restore | at), only labels are translated
            const [name, plan, self, chain, pplan, pkey, why] = rest;
            const acts = () => evalJs(`[...document.querySelectorAll('.side .evb [data-act]')].map((b) => b.dataset.act).join(',')`);
            const note = (k) => evalJs(`document.querySelector('.side .evn[data-park=${k}]')?.textContent ?? null`);
            await go(`/p/${plan}?poll=400#${self}`);
            if (!(await until(`!!document.querySelector('.side .evb')`, 10000))) bad(`${name}: no event buttons on a parked stage ${errors[0] ?? ""}`);
            else {
                const n = await note("self"), a = await acts();
                n?.length > 0 && a === "ev-start,ev-done,ev-wait" ? ok(`${name}: a parked stage — buttons ${a} and the note "${n}"`) : bad(`${name}: parked stage — ${JSON.stringify({ n, a })}`);
            }
            await go(`/p/${plan}#${chain}`);
            const nc = (await until(`!!document.querySelector('.side .evb')`, 10000)) ? await note("chain") : null;
            nc?.length > 0 ? ok(`${name}: a stage waiting for a parked one — the note "${nc}"`) : bad(`${name}: chain note — ${nc}`);
            await go(`/p/${pplan}#${pkey}`);
            const pp = (await until(`!!document.querySelector('.side .ph')`, 10000)) ? await evalJs(`({ evb: document.querySelectorAll('.side .evb').length, n: document.querySelector('.side .evn[data-park=plan]')?.textContent ?? null })`) : null;
            pp && !pp.evb && pp.n?.includes(`aiplan unpark ${pplan}`) ? ok(`${name}: a stage of a parked plan — no buttons, the note "${pp.n}"`) : bad(`${name}: parked plan — ${JSON.stringify(pp)}`);
            await go(`/p/${plan}?poll=400#${self}`);
            await until(`!!document.querySelector('.side .evb [data-act=ev-start]')`, 10000);
            await evalJs(`document.querySelector('.side .evb [data-act=ev-start]').click()`);
            (await until(`!!document.querySelector('.side .evb [data-act=ev-deployed]') && !document.querySelector('.side .evn[data-park]')`, 9000))
                ? ok(`${name}: «start» on the parked stage — in progress, the note is gone`) : bad(`${name}: start — ${await evalJs(`document.querySelector('.side .evb .err')?.textContent ?? 'no .err'`)}`);
            const r = await evalJs(`(() => { const d = [...document.querySelectorAll('.side .ev details.fxf')][0]; if (!d) return "no fix form"; d.open = true;
                d.querySelector('input[data-ff=op][value=annul]').click();
                const w = d.querySelector('input[data-ff=why]'); w.value = ${JSON.stringify(why)}; w.dispatchEvent(new Event('input', { bubbles: true }));
                d.querySelector('[data-act=fix-go]').click(); return "ok"; })()`);
            r === "ok" && await until(`[...document.querySelectorAll('.side .ev.ann .fx')].some((x) => x.textContent.includes(${JSON.stringify(why)}))`, 9000)
                ? ok(`${name}: the fix form on a local serve page — the start is annulled`) : bad(`${name}: fix from the local page — ${r}: ${await evalJs(`document.querySelector('.side .fxf .err')?.textContent ?? 'no .err'`)}`);
        } else bad(`eventfix: unknown scenario ${scn}`);
        if (errors.length) bad(`eventfix ${scn}: page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`);
    } else if (mode === "goals") {
        // the Goals window on the loopback page (plan-outcomes group 3; goal states), drawing: state tabs
        // (Set · Paused · Reached · Cancelled), a goal card with a bar
        // base→now→goal (the width from pct is clamped to 0…100: at 150 % the width is 100, the real number is printed), "no measurement N d"
        // and "behind" only for set ones, a sparkline of measurements, a linked stage (a click opens the stage panel in this same window), buttons by can
        // and state, harmful title and reason as text. Loopback serve has no goal WRITE routes (it writes only questions); the write flow is in the gateway
        // shell, mode goalsflow below
        const [gLess, gOver, gStale, gLate, gTrack, gReached, gPaused, gCancelled, stagePath] = args;
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const card = (id) => `document.querySelector('.qc.gc[data-g="${id}"]')`;
        await go("/goals");
        const w = await evalJs(`(() => { const cc = (id) => document.querySelector(".qc.gc[data-g='" + id + "']");
            const t = [...document.querySelectorAll('.qtabs .qtab')].map((a) => ({ tab: a.dataset.tab, on: a.classList.contains('on'), text: a.textContent }));
            const bar = (id) => cc(id)?.querySelector('.gbar rect.gfg')?.getAttribute('width') ?? null;
            const pct = (id) => cc(id)?.querySelectorAll('.gpct')[1]?.textContent ?? '';
            const txt = (id) => cc(id)?.textContent ?? '';
            return { t, setCards: document.querySelectorAll('.qc.gc.set').length, otherCards: document.querySelectorAll('.qc.gc.paused, .qc.gc.reached, .qc.gc.cancelled').length,
                less: txt('${gLess}'), over: txt('${gOver}'), stale: txt('${gStale}'), lateText: txt('${gLate}'), trackText: txt('${gTrack}'),
                pctLess: pct('${gLess}'), pctOver: pct('${gOver}'), pctStale: pct('${gStale}'),
                wLess: bar('${gLess}'), wOver: bar('${gOver}'), wStale: bar('${gStale}'),
                reached: !!cc('${gOver}')?.querySelector('.to .greached'), staleSpan: cc('${gStale}')?.querySelector('.stale')?.textContent ?? '',
                lateSpan: cc('${gLate}')?.querySelector('.late')?.textContent ?? '', trackLate: !!cc('${gTrack}')?.querySelector('.late'),
                spark: !!cc('${gLess}')?.querySelector('svg.gspark polyline[points]'),
                link: cc('${gLess}')?.querySelector('a[href*="/p/go-plan#t1"]')?.getAttribute('href') ?? '', linkTitle: cc('${gLess}')?.querySelector('a[href*="/p/go-plan#t1"]')?.title ?? '',
                acts: [...document.querySelectorAll('.qc.gc button[data-act]')].map((x) => x.dataset.act),
                bad: [...document.querySelectorAll('.qc.gc *')].filter((e) => /^(script|iframe|img|object|embed|form)$/i.test(e.localName) || [...e.attributes].some((a) => /^on/i.test(a.name))).length,
                xss: window.__xss ?? null, rail: document.querySelector('.rail .ri[data-sec=goals] .rn')?.textContent ?? '' }; })()`);
        w.t.length === 4 && w.t[0].on && /^Set \(5\)$/.test(w.t[0].text) && /^Paused \(1\)$/.test(w.t[1].text) && /^Reached \(1\)$/.test(w.t[2].text) && /^Cancelled \(1\)$/.test(w.t[3].text) ? ok(`goals ui: tabs — ${w.t.map((x) => x.text).join(" · ")}`) : bad(`goals ui: tabs — ${JSON.stringify(w.t)}`);
        w.setCards === 5 && w.otherCards === 0 ? ok("goals ui: \"Set\" has five goals, no other tabs' cards here") : bad(`goals ui: set — ${JSON.stringify({ set: w.setCards, other: w.otherCards })}`);
        w.less.includes("295 errors") && w.pctLess === "27.2 %" && w.wLess === "27.2" && w.less.includes("base 405") && w.less.includes("→ goal 0") && w.less.includes("the metric falls to the goal") ? ok(`goals ui: ${gLess} — "295 errors · 27.2 %", base 405 → goal 0, bar ${w.wLess}`) : bad(`goals ui: ${gLess} — pct/bar: ${JSON.stringify({ pct: w.pctLess, w: w.wLess, text: w.less.slice(0, 200) })}`);
        w.pctOver === "150.0 %" && w.wOver === "100" && w.reached ? ok(`goals ui: ${gOver} — over the goal: the number "150.0 %", bar width ${w.wOver} (clamped to 0…100 only for drawing), "goal reached"`) : bad(`goals ui: ${gOver} — ${JSON.stringify({ pct: w.pctOver, w: w.wOver, reached: w.reached })}`);
        w.pctStale === "47.6 %" && w.wStale === "47.6" && w.stale.includes("10/21") && w.staleSpan === "no measurement 3 d" ? ok(`goals ui: ${gStale} — share "10/21 · 47.6 %", bar ${w.wStale}, an overdue measurement gives "no measurement 3 d"`) : bad(`goals ui: ${gStale} — ${JSON.stringify({ pct: w.pctStale, w: w.wStale, staleSpan: w.staleSpan, text: w.stale.slice(0, 200) })}`);
        w.lateSpan === "behind" && w.trackLate === false && w.trackText.includes("on track") ? ok(`goals ui: due date — ${gLate} "behind" (class late), ${gTrack} "on track" without highlighting`) : bad(`goals ui: due date — ${JSON.stringify({ lateSpan: w.lateSpan, trackLate: w.trackLate, track: w.trackText.slice(0, 150) })}`);
        w.spark ? ok("goals ui: the measurement series is an SVG sparkline in the card") : bad(`goals ui: sparkline — ${w.less.slice(0, 150)}`);
        ["measure", "amend", "pause", "cancel", "reach", "link", "unlink"].every((a) => w.acts.includes(a)) && !["close", "reopen", "resume"].some((a) => w.acts.includes(a)) ? ok(`goal states: buttons of set cards by can — ${[...new Set(w.acts)].join(", ")}; no "close/resume/reopen", "reached" at the one that got to the goal (${gOver})`) : bad(`goal states: buttons — ${JSON.stringify(w.acts)}`);
        w.link.includes("/p/go-plan#t1") && w.linkTitle === "stage t1" ? ok(`goals ui: ${gLess} — the linked stage as a link ${w.link} (the tooltip is the title)`) : bad(`goals ui: stage in the card — ${JSON.stringify({ link: w.link, title: w.linkTitle })}`);
        w.less.includes("created") && w.less.includes("owner") ? ok("goals ui: the card has the creation date and the owner") : bad(`goals ui: card header — ${w.less.slice(0, 150)}`);
        w.rail === "6" ? ok("goal states: the Goals section in the section rail counts set and paused ones (5 + 1)") : bad(`goal states: section icon — "${w.rail}"`);
        w.bad === 0 && w.xss === null && w.lateText.includes("<img src=x onerror=window.__xss=1>") ? ok("goals ui: a harmful goal title is text, not DOM, __xss is not set") : bad(`goals ui: harmful title — ${JSON.stringify({ bad: w.bad, xss: w.xss })}`);
        await evalJs(`document.querySelector('.rail .ri[data-sec=goals]')?.click()`);
        const nv = await evalJs(`[...document.querySelectorAll('.sp .ni.on')].map((a) => a.getAttribute('href'))`);
        nv.some((x) => x?.endsWith("/goals")) ? ok("goals ui: the Goals section — \"All goals\" is highlighted") : bad(`goals ui: section at /goals — ${JSON.stringify(nv)}`);
        await go("/goals?state=reached");
        const rd = await evalJs(`(() => { const e = ${card(gReached)}; return { on: document.querySelector('.qtabs .qtab.on')?.dataset.tab, has: !!e,
            qa: e?.querySelector('.qa')?.textContent ?? '', chip: e?.querySelector('.to .gstate.gs-reached')?.textContent ?? '',
            hist: [...(e?.querySelectorAll('details.qmore') ?? [])].map((d) => d.querySelector('summary')?.textContent),
            gst: e?.querySelectorAll('.qm.gst').length ?? 0,
            acts: [...(e?.querySelectorAll('button[data-act]') ?? [])].map((x) => x.dataset.act) }; })()`);
        rd?.on === "reached" && rd.has && /reached/.test(rd.qa) && rd.qa.includes("met without the window") && /reached/.test(rd.chip) && rd.acts.join() === "reopen" ? ok(`goal states: "Reached" — ${gReached}: the chip and the line "reached … matched without the window", no buttons except "reopen"`) : bad(`goal states: reached — ${JSON.stringify(rd)}`);
        rd?.hist?.some((x) => /^states \(2\)$/.test(x ?? "")) && rd.gst === 2 ? ok(`goal states: the state history of ${gReached} — "states (2)": set → reached`) : bad(`goal states: history of ${gReached} — ${JSON.stringify(rd)}`);
        await go("/goals?state=paused");
        const ps = await evalJs(`(() => { const e = ${card(gPaused)}; return { on: document.querySelector('.qtabs .qtab.on')?.dataset.tab, has: !!e,
            qa: e?.querySelector('.qa')?.textContent ?? '', acts: [...(e?.querySelectorAll('button[data-act]') ?? [])].map((x) => x.dataset.act),
            late: !!e?.querySelector('.late'), stale: !!e?.querySelector('.stale'),
            imgs: e?.querySelectorAll('img, script').length ?? -1, bad: [...(e?.querySelectorAll('*') ?? [])].filter((n) => [...n.attributes].some((a) => /^on/i.test(a.name))).length,
            xss: window.__xss ?? null }; })()`);
        ps?.on === "paused" && ps.has && /paused/.test(ps.qa) && ps.qa.includes("waiting <img src=x onerror=window.__xss=3>") && !ps.late && !ps.stale ? ok(`goal states: "Paused" — ${gPaused}: "paused …", the due date passed and the measurement is ancient, yet "behind"/"no measurement" do not hang`) : bad(`goal states: paused — ${JSON.stringify(ps)}`);
        ps?.acts.includes("resume") && !ps.acts.includes("pause") && !ps.acts.includes("reach") && ps.acts.includes("measure") ? ok(`goal states: buttons of the paused ${gPaused} — ${[...new Set(ps.acts)].join(", ")}: "Back to work" is there, "Pause"/"Mark reached" are not, a measurement is allowed`) : bad(`goal states: pause buttons — ${JSON.stringify(ps?.acts)}`);
        ps?.imgs === 0 && ps?.bad === 0 && ps?.xss === null ? ok(`goal states: a harmful pause reason is text, not DOM, __xss is not set`) : bad(`goal states: pause reason — ${JSON.stringify(ps)}`);
        await go("/goals?state=cancelled");
        const cx = await evalJs(`(() => { const e = ${card(gCancelled)}; return { on: document.querySelector('.qtabs .qtab.on')?.dataset.tab, has: !!e,
            qa: e?.querySelector('.qa')?.textContent ?? '', chip: e?.querySelector('.to .gstate.gs-cancelled')?.textContent ?? '',
            acts: [...(e?.querySelectorAll('button[data-act]') ?? [])].map((x) => x.dataset.act) }; })()`);
        cx?.on === "cancelled" && cx.has && /cancelled/.test(cx.qa) && cx.qa.includes("changed our minds") && /cancelled/.test(cx.chip) && cx.acts.join() === "reopen" ? ok(`goal states: "Cancelled" — ${gCancelled}: "cancelled … changed our minds", no buttons except "reopen"`) : bad(`goal states: cancelled — ${JSON.stringify(cx)}`);
        // the stage panel by a click on the goal's link (as in Pilots): a plain click opens the panel in this same window, href still goes to the plan, Esc closes
        await go("/goals");
        await until(`!!${card(gLess)}`, 8000);
        const gLink = `${card(gLess)}?.querySelector('a[href*="/p/go-plan#t1"]')`;
        const gHrefWas = await evalJs(`${gLink}?.getAttribute('href') ?? ''`);
        const urlWas = await evalJs("location.href");
        await evalJs(`${gLink}?.click()`);
        const opened = await until("document.querySelector('.side.open .ph h2')?.textContent ?? ''", 8000);
        const pn = await evalJs(`(() => { const s = document.querySelector('.side.open'); return s && { h2: s.querySelector('.ph h2')?.textContent ?? '', href: location.href }; })()`);
        opened && pn?.h2 === "stage t1" ? ok("goals ui: a click on the stage in the goal card opens the panel \"stage t1\" in this same window") : bad(`goals ui: stage panel — ${JSON.stringify({ opened, pn })}`);
        pn?.href === urlWas && gHrefWas.includes("/p/go-plan#t1") ? ok("goals ui: the window's address did not change, the link's href still points to the plan") : bad(`goals ui: address/href — ${JSON.stringify({ now: pn?.href, was: urlWas, href: gHrefWas })}`);
        await evalJs("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
        await sleep(200);
        !(await evalJs("!!document.querySelector('.side.open')")) ? ok("goals ui: Esc closes the stage panel") : bad("goals ui: Esc did not close the panel");
        if (errors.length) bad(`goals ui: page error — ${errors[0].split("\n")[0]}`); else ok("goals ui: no page errors and no CSP violations");
    } else if (mode === "goalsflow") {
        // the full write flow of goals from the page (plan-outcomes group 3) in the gateway shell (gate.mjs) on behalf of the goals' owner:
        // goal write routes are in the shared service (loopback serve writes only questions), so writes go through the gateway.
        // A measurement as a number and as a share updates pct on the card, an edit of the measure with a harmful title (as text), pause → "Paused" →
        // unpause, reach (for one that got there) → "Reached" → reopen from the window, link and unlink a stage
        const [path, gMeasure, gShare, gReach] = args;
        const D = "document.querySelector('iframe')?.contentDocument";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const nav = async (p) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(p)}` }); };
        const card = (id) => `${D}?.querySelector('.qc.gc[data-g="${id}"]')`;
        const errOf = async (id) => await evalJs(`${card(id)}?.querySelector('.err')?.textContent ?? 'no .err'`);
        await nav(path);
        (await until(`!!${card(gMeasure)}`, 10000)) ? ok("goals ui: (shell) the Goals window through the gateway, the cards are drawn") : bad(`goals ui: (shell) no card ${gMeasure} ${errors[0] ?? ""}`);
        const actsOf = (id) => evalJs(`[...${card(id)}?.querySelectorAll('button[data-act]') ?? []].map((x) => x.dataset.act)`);
        const b1 = await actsOf(gMeasure);
        ["measure", "amend", "pause", "cancel", "link", "unlink"].every((a) => b1.includes(a)) && !["close", "reopen", "resume", "reach"].some((a) => b1.includes(a)) ? ok(`goal states: (shell) the owner's buttons by can — ${[...new Set(b1)].join(", ")}, no "reach" at one that has not got there`) : bad(`goal states: (shell) buttons of ${gMeasure} — ${JSON.stringify(b1)}`);
        const b3 = await actsOf(gReach);   // G-3 is already measured up to the goal, "mark reached" appears only at it
        b3.includes("reach") ? ok(`goal states: (shell) "reach" on the card only at the one that got to the goal (${gReach})`) : bad(`goal states: (shell) reach on ${gReach} — ${JSON.stringify(b3)}`);
        // a measurement as a number: the card refreshes without a reload, "15.4 errors" and the recomputed pct
        await evalJs(`(() => { const d = ${card(gMeasure)}.querySelector('details[data-op=measure]'); d.open = true;
            const v = d.querySelector('input[data-pk$=":mval"]'); v.value = '15.4'; v.dispatchEvent(new Event('input'));
            const s = d.querySelector('input[data-pk$=":msrc"]'); s.value = 'logs'; s.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=measure]').click(); })()`);
        (await until(`${card(gMeasure)}?.textContent.includes('15.4') && ${card(gMeasure)}?.textContent.includes('54.0 %')`, 8000)) ? ok(`goals ui: (shell) a measurement from the window — ${gMeasure}: "15.4" and pct "54.0 %" on the card`) : bad(`goals ui: (shell) measurement of ${gMeasure} — ${await errOf(gMeasure)}`);
        // a measurement as a share (a ratio goal 0/21 → 21/21): "10/21 · 47.6 %"
        await evalJs(`(() => { const d = ${card(gShare)}.querySelector('details[data-op=measure]'); d.open = true;
            const v = d.querySelector('input[data-pk$=":mval"]'); v.value = '10/21'; v.dispatchEvent(new Event('input'));
            const s = d.querySelector('input[data-pk$=":msrc"]'); s.value = 'a run from the window'; s.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=measure]').click(); })()`);
        (await until(`${card(gShare)}?.textContent.includes('10/21') && ${card(gShare)}?.textContent.includes('47.6 %')`, 8000)) ? ok(`goals ui: (shell) a share measurement — ${gShare}: "10/21 · 47.6 %"`) : bad(`goals ui: (shell) share measurement of ${gShare} — ${await errOf(gShare)}`);
        // an edit of the measure with a harmful title: "amend dd.mm (who): title → …" as text in the history, __xss is not set
        await evalJs(`(() => { const d = ${card(gMeasure)}.querySelector('details[data-op=amend]'); d.open = true;
            const t = d.querySelector('input[data-pk$=":atitle"]'); t.value = 'goal <img src=x onerror=window.__xss=2>'; t.dispatchEvent(new Event('input'));
            const r = d.querySelector('input[data-pk$=":areason"]'); r.value = 'refined the wording'; r.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=amend]').click(); })()`);
        (await until(`!!${card(gMeasure)}?.querySelector('.qamp')`, 8000)) ? ok(`goals ui: (shell) an edit from the window — "amend" in the history of ${gMeasure}`) : bad(`goals ui: (shell) the edit of ${gMeasure} did not appear — ${await errOf(gMeasure)}`);
        const am = await evalJs(`(() => { const c = ${card(gMeasure)}; const d = [...c.querySelectorAll('details')].find((x) => !x.dataset.op);
            return { line: c.querySelector('.qamp')?.textContent ?? '', raw: d?.textContent ?? '', imgs: c.querySelectorAll('img, script').length, xss: ${D}.defaultView.__xss ?? null }; })()`);
        am.line.includes("amend") && am.line.includes("title →") && am.line.includes("refined the wording") && am.raw.includes("<img src=x onerror=window.__xss=2>") && !am.imgs && am.xss === null ? ok("goals ui: (shell) edit — the new title with harmful markup is shown as text, did not run") : bad(`goals ui: (shell) edit in the card — ${JSON.stringify(am)?.slice(0, 300)}`);
        // a pause from the window: the card leaves "Set"; "Paused" has the reason, "back to work" and a measurement (measurements are accepted while paused)
        await evalJs(`(() => { const d = ${card(gShare)}.querySelector('details[data-op=pause]'); d.open = true;
            const i = d.querySelector('input[data-pk$=":pwhy"]'); i.value = 'waiting for data from the window'; i.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=pause]').click(); })()`);
        (await until(`!${card(gShare)}`, 8000)) ? ok(`goal states: (shell) a pause from the window — ${gShare} left the "Set" tab`) : bad(`goal states: (shell) ${gShare} did not pause — ${await errOf(gShare)}`);
        await nav(`${path}?state=paused`);
        (await until(`!!${card(gShare)}?.querySelector('.qa')`, 10000)) ? ok(`goal states: (shell) the paused ${gShare} is on the "Paused" tab`) : bad(`goal states: (shell) ${gShare} is not on "Paused"`);
        const pc = await evalJs(`(() => { const c = ${card(gShare)}; return { why: /waiting for data from the window/.test(c.querySelector('.qa')?.textContent ?? ''), chip: !!c.querySelector('.to .gstate.gs-paused'), acts: [...c.querySelectorAll('button[data-act]')].map((x) => x.dataset.act) }; })()`);
        pc?.why && pc.chip && pc.acts.includes("resume") && pc.acts.includes("measure") && !["pause", "reach", "reopen"].some((a) => pc.acts.includes(a)) ? ok(`goal states: (shell) a paused card — the reason is visible, "back to work" and a measurement are there, no "pause/reach/reopen"`) : bad(`goal states: (shell) paused card — ${JSON.stringify(pc)}`);
        // unpause: it comes back to "Set"
        await evalJs(`(() => { const d = ${card(gShare)}.querySelector('details[data-op=resume]'); d.open = true;
            const i = d.querySelector('input[data-pk$=":swhy"]'); i.value = 'back from the window'; i.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=resume]').click(); })()`);
        (await until(`!${card(gShare)}`, 8000)) ? ok(`goal states: (shell) unpause — ${gShare} left "Paused"`) : bad(`goal states: (shell) ${gShare} did not unpause — ${await errOf(gShare)}`);
        await nav(path);
        (await until(`!!${card(gShare)}?.querySelector('details[data-op=pause]')`, 10000)) ? ok(`goal states: (shell) ${gShare} after the unpause is on "Set" again`) : bad(`goal states: (shell) ${gShare} did not come back to "Set"`);
        // reach for the one that got there: the card leaves "Set"; "Reached" has the outcome, the reason and the only button "reopen"
        await evalJs(`(() => { const d = ${card(gReach)}.querySelector('details[data-op=reach]'); d.open = true;
            const i = d.querySelector('input[data-pk$=":gwhy"]'); i.value = 'matched from the window'; i.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=reach]').click(); })()`);
        (await until(`!${card(gReach)}`, 8000)) ? ok(`goal states: (shell) reach from the window — ${gReach} left the "Set" tab`) : bad(`goal states: (shell) ${gReach} was not marked reached — ${await errOf(gReach)}`);
        await nav(`${path}?state=reached`);
        (await until(`!!${card(gReach)}?.querySelector('.qa')`, 10000)) ? ok(`goal states: (shell) the reached ${gReach} has its outcome on the "Reached" tab`) : bad(`goal states: (shell) ${gReach} is not on "Reached"`);
        const cc = await evalJs(`(() => { const c = ${card(gReach)}; const hs = [...c.querySelectorAll('details.qmore summary')].map((x) => x.textContent);
            return { why: /matched from the window/.test(c.querySelector('.qa')?.textContent ?? ''), chip: !!c.querySelector('.to .gstate.gs-reached'), acts: [...c.querySelectorAll('button[data-act]')].map((x) => x.dataset.act), hist: hs.includes('states (2)'), hs }; })()`); // as a string: a regex in the template loses the \\ before the bracket
        cc?.why && cc.chip && cc.acts.join() === "reopen" && cc.hist ? ok(`goal states: (shell) the reached ${gReach} has only "reopen" (the right is there), the reason and the state history are visible`) : bad(`goal states: (shell) reached ${gReach} — ${JSON.stringify(cc)}`);
        await evalJs(`(() => { const d = ${card(gReach)}.querySelector('details[data-op=reopen]'); d.open = true;
            const i = d.querySelector('input[data-pk$=":owhy"]'); i.value = 'the work came back'; i.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=reopen]').click(); })()`);
        (await until(`!${card(gReach)}`, 8000)) ? ok(`goal states: (shell) reopen from the window — ${gReach} left "Reached"`) : bad(`goal states: (shell) ${gReach} did not reopen — ${await errOf(gReach)}`);
        // link and unlink a stage from the window
        await nav(path);
        (await until(`!!${card(gMeasure)} && !!${card(gReach)}`, 10000)) ? ok("goal states: (shell) \"Set\" after the reopen, the cards are in place") : bad("goal states: (shell) no cards after the reopen");
        await evalJs(`(() => { const d = ${card(gMeasure)}.querySelector('details[data-op=link]'); d.open = true;
            const i = d.querySelector('input[data-pk$=":litem"]'); i.value = 'gop/t1'; i.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=link]').click(); })()`);
        (await until(`!!${card(gMeasure)}?.querySelector('a[href*="/p/gop#t1"]')`, 8000)) ? ok(`goals ui: (shell) link a stage from the window — ${gMeasure}: the link gop/t1 in the card`) : bad(`goals ui: (shell) linking ${gMeasure} — ${await errOf(gMeasure)}`);
        await evalJs(`(() => { const d = ${card(gMeasure)}.querySelector('details[data-op=unlink]'); d.open = true;
            const i = d.querySelector('input[data-pk$=":uitem"]'); i.value = 'gop/t1'; i.dispatchEvent(new Event('input'));
            const w = d.querySelector('input[data-pk$=":uwhy"]'); w.value = 'changed our minds'; w.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=unlink]').click(); })()`);
        (await until(`!${card(gMeasure)}?.querySelector('a[href*="/p/gop#t1"]')`, 8000)) ? ok(`goals ui: (shell) unlink a stage from the window — the link gop/t1 left ${gMeasure}`) : bad(`goals ui: (shell) unlinking ${gMeasure} — ${await errOf(gMeasure)}`);
        if (errors.length) bad(`goals ui: (shell) page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`); else ok("goals ui: (shell) no page errors and no CSP violations");
    } else if (mode === "goalsrights") {
        // rights on goals in the gateway shell (gate.mjs): edit/pause/cancel/reach/reopen only for the goal's owner; measure and
        // link stages for anyone who can reach the service; a cancelled one of someone else without rights has no buttons
        const [path, gOpen, gCancelled] = args;
        const D = "document.querySelector('iframe')?.contentDocument";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const nav = async (p) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(p)}` }); };
        const card = (id) => `${D}?.querySelector('.qc.gc[data-g="${id}"]')`;
        await nav(path);
        (await until(`!!${card(gOpen)}`, 10000)) ? ok(`goals ui: (shell) the Goals window through the gateway, card ${gOpen}`) : bad(`goals ui: (shell) no card ${gOpen} ${errors[0] ?? ""}`);
        const rg = await evalJs(`(() => { const c = ${card(gOpen)}; return { acts: [...c.querySelectorAll('button[data-act]')].map((x) => x.dataset.act) }; })()`);
        ["measure", "link", "unlink"].every((a) => rg.acts.includes(a)) && ["amend", "pause", "cancel", "reach", "resume", "reopen"].every((a) => !rg.acts.includes(a)) ? ok(`goal states: (shell) ${gOpen} without rights on the measure — ${rg.acts.join(", ")}; no "edit/pause/cancel/reach/reopen"`) : bad(`goal states: (shell) buttons of ${gOpen} — ${JSON.stringify(rg)}`);
        await evalJs(`(() => { const d = ${card(gOpen)}.querySelector('details[data-op=measure]'); d.open = true;
            const v = d.querySelector('input[data-pk$=":mval"]'); v.value = '16'; v.dispatchEvent(new Event('input'));
            const s = d.querySelector('input[data-pk$=":msrc"]'); s.value = 'Eve from the window'; s.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act=measure]').click(); })()`);
        (await until(`${card(gOpen)}?.textContent.includes('60.0 %') && !${card(gOpen)}?.querySelector('.err')`, 8000)) ? ok(`goals ui: (shell) a measurement from the window without rights on the measure goes through the gateway — ${gOpen} "60.0 %"`) : bad(`goals ui: (shell) measurement of ${gOpen} — ${await evalJs(`${card(gOpen)}?.querySelector('.err')?.textContent ?? 'no .err'}`)}`);
        await nav(`${path}?state=cancelled`);
        (await until(`!!${card(gCancelled)}`, 10000)) ? ok(`goal states: (shell) "Cancelled" through the gateway — ${gCancelled}`) : bad(`goal states: (shell) no card ${gCancelled}`);
        const cc = await evalJs(`(() => { const c = ${card(gCancelled)}; return { acts: [...c.querySelectorAll('button[data-act]')].map((x) => x.dataset.act) }; })()`);
        !cc?.acts.length ? ok(`goal states: (shell) the cancelled ${gCancelled} of someone else without rights has no buttons, no "reopen" either`) : bad(`goal states: (shell) cancelled ${gCancelled} — ${JSON.stringify(cc)}`);
        if (errors.length) bad(`goals ui: (shell) page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`); else ok("goals ui: (shell) no page errors and no CSP violations");
    } else if (mode === "goalunits") {
        // a goal that is a list of units in the Goals window on the loopback page (plan-goal-units gr. 2), drawing: the list "remaining N"
        // with todo units (key as code, title, stage as a link: a click opens the stage panel in this same window; without a stage,
        // a highlighted "no stage"), folded "done K" and "skipped S" (reason and date), the line "shift over a day" with keys
        // in details (two lists ≥ 24 h apart, --at); a numeric goal has no unit blocks; the owner has "skip" forms (loopback serve
        // has no goal write routes, the skip flow is in the gateway shell, goalunitsflow below); a harmful title is text
        const [gU, gPlain] = args;
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const card = (id) => `document.querySelector('.qc.gc[data-g="${id}"]')`;
        await go("/goals");
        (await until(`!!${card(gU)}`, 8000)) ? ok("goal units ui: the card of a list goal is drawn") : bad(`goal units ui: no card ${gU} ${errors[0] ?? ""}`);
        const w = await evalJs(`(() => { const c = ${card(gU)}; const unit = (k) => c?.querySelector('[data-gu="' + k + '"]');
            const det = (op) => { const d = [...(c?.querySelectorAll('details.qmore') ?? [])].find((x) => x.dataset.op === op); if (d) d.open = true; return d?.textContent ?? ""; };
            return { txt: c?.textContent ?? "", gu: [...(c?.querySelectorAll('[data-gu]') ?? [])].map((x) => x.dataset.gu),
                cab1: unit('cab-1')?.textContent ?? '', cab1href: unit('cab-1')?.querySelector('a')?.getAttribute('href') ?? '',
                cab3: unit('cab-3')?.textContent ?? '', cab3none: unit('cab-3')?.querySelector('.gunone')?.textContent ?? '',
                doneTxt: det('done-list'), skipTxt: det('skipped'), shiftTxt: det('shift'),
                gsh: c?.querySelector('.gsh')?.textContent ?? '', plainTxt: ${card(gPlain)}?.textContent ?? '',
                skips: [...(c?.querySelectorAll('details.qmore') ?? [])].map((x) => x.dataset.op).filter((x) => /^skip:/.test(x ?? "")),
                imgs: c?.querySelectorAll('img, script').length ?? -1,
                onattrs: [...(c?.querySelectorAll('*') ?? [])].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length,
                xss: window.__xss ?? null }; })()`);
        w.txt.includes("remaining 3:") && w.gu.join() === "cab-1,cab-3" ? ok(`goal units ui: "remaining 3" with todo units — ${w.gu.join(", ")}`) : bad(`goal units ui: "remaining" — ${JSON.stringify({ txt: w.txt.slice(0, 250), gu: w.gu })}`);
        w.cab1.includes("cab-1") && w.cab1.includes("Host 1") && w.cab1href.includes("/p/gou#u1") ? ok(`goal units ui: a unit with a stage — a link ${w.cab1href} and a title`) : bad(`goal units ui: unit with a stage — ${JSON.stringify({ cab1: w.cab1.slice(0, 150), href: w.cab1href })}`);
        w.cab3none === "no stage" && w.cab3.includes("cab-3") ? ok("goal units ui: a unit without a stage — a highlighted \"no stage\"") : bad(`goal units ui: unit without a stage — ${JSON.stringify({ cab3none: w.cab3none, cab3: w.cab3.slice(0, 150) })}`);
        w.gsh.includes("+1 done · −1 returned · +1 new · −1 gone") && w.shiftTxt.includes("cab-5") && w.shiftTxt.includes("cab-9") ? ok(`goal units ui: shift over a day — "${w.gsh.replace(/\s+/g, " ").trim()}", keys in details`) : bad(`goal units ui: shift — ${JSON.stringify({ gsh: w.gsh, shiftTxt: w.shiftTxt.slice(0, 250) })}`);
        w.doneTxt.includes("done 1") && w.doneTxt.includes("cab-2") ? ok("goal units ui: \"done 1\" is folded, cab-2 inside") : bad(`goal units ui: "done" — ${w.doneTxt.slice(0, 200)}`);
        // the date in the window is gDm, "dd.mm" without a year (as "closed", "measurement"); the regex checks dd.mm
        w.skipTxt.includes("skipped 1") && w.skipTxt.includes("cab-5") && w.skipTxt.includes("archived host") && /skipped \d{2}\.\d{2}(?!\d)/.test(w.skipTxt) ? ok("goal units ui: \"skipped 1\" with a reason and a date") : bad(`goal units ui: "skipped" — ${w.skipTxt.slice(0, 200)}`);
        w.skips.join() === "skip:cab-1,skip:cab-3" ? ok(`goal units ui: the owner has "skip" at each todo unit (${w.skips.join(", ")})`) : bad(`goal units ui: skip forms — ${JSON.stringify(w.skips)}`);
        !w.plainTxt.includes("remaining") && !w.plainTxt.includes("shift over a day") && w.plainTxt.includes("base 1") ? ok("goal units ui: a numeric goal has no unit blocks") : bad(`goal units ui: numeric goal — ${w.plainTxt.slice(0, 200)}`);
        // a click on a unit's stage opens the stage panel in this same window (as for linked stages), the address does not change, Esc closes
        const uLink = `${card(gU)}?.querySelector('[data-gu="cab-1"] a[href*="/p/gou#u1"]')`;
        const urlWas = await evalJs("location.href");
        await evalJs(`${uLink}?.click()`);
        const opened = await until("document.querySelector('.side.open .ph h2')?.textContent ?? ''", 8000);
        const pn = await evalJs(`(() => { const s = document.querySelector('.side.open'); return s && { h2: s.querySelector('.ph h2')?.textContent ?? '', href: location.href }; })()`);
        opened && pn?.h2 === "stage u1" ? ok("goal units ui: a click on a unit's stage opens the panel \"stage u1\" in this same window") : bad(`goal units ui: the unit's stage panel — ${JSON.stringify({ opened, pn })}`);
        pn?.href === urlWas ? ok("goal units ui: the window's address did not change after a click on a unit's stage") : bad(`goal units ui: address — ${pn?.href} (was ${urlWas})`);
        await evalJs("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
        await sleep(200);
        !(await evalJs("!!document.querySelector('.side.open')")) ? ok("goal units ui: Esc closes the unit's stage panel") : bad("goal units ui: Esc did not close the panel");
        w.txt.includes("<img src=x onerror=window.__xss=1>") && w.imgs === 0 && w.onattrs === 0 && w.xss === null ? ok("goal units ui: a harmful unit title is text, not DOM, __xss is not set") : bad(`goal units ui: harmful unit title — ${JSON.stringify({ imgs: w.imgs, onattrs: w.onattrs, xss: w.xss })}`);
        if (errors.length) bad(`goal units ui: page error — ${errors[0].split("\n")[0]}`); else ok("goal units ui: no page errors and no CSP violations");
    } else if (mode === "goalunitsflow") {
        // skipping goal units from the window (plan-goal-units gr. 2) in the gateway shell (gate.mjs) on behalf of the owner: "skip"
        // forms at each todo unit; without a reason, an error at the card, nothing is written; with a harmful reason, "remaining"
        // is smaller, the unit is in "skipped" (reason as text); "restore" puts the unit back into "remaining"
        const [path, gU] = args;
        const D = "document.querySelector('iframe')?.contentDocument";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const nav = async (p) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(p)}` }); };
        const card = (id) => `${D}?.querySelector('.qc.gc[data-g="${id}"]')`;
        await nav(path);
        (await until(`!!${card(gU)}`, 10000)) ? ok("goal units ui: (shell) a list goal through the gateway, the card is drawn") : bad(`goal units ui: (shell) no card ${gU} ${errors[0] ?? ""}`);
        const sk = await evalJs(`(() => { const c = ${card(gU)}; const det = (op) => [...(c?.querySelectorAll('details.qmore') ?? [])].find((x) => x.dataset.op === op);
            return { u1: !!det('skip:u-1'), u2: !!det('skip:u-2'), u3: !!det('skip:u-3'), gu: [...(c?.querySelectorAll('[data-gu]') ?? [])].map((x) => x.dataset.gu), txt: c?.textContent ?? "" }; })()`);
        sk.u1 && sk.u2 && !sk.u3 && sk.gu.join() === "u-1,u-2" && sk.txt.includes("remaining 3:") ? ok(`goal units ui: (shell) the owner has "skip" at each todo unit (${sk.gu.join(", ")}), not at a done one`) : bad(`goal units ui: (shell) skip forms — ${JSON.stringify(sk)?.slice(0, 300)}`);
        // "skip" without a reason: an error at the card, the unit stays in "remaining"
        await evalJs(`(() => { const d = ${card(gU)}.querySelector('details[data-op="skip:u-2"]'); d.open = true; d.querySelector('button[data-act="skip:u-2"]').click(); })()`);
        (await until(`!!${card(gU)}?.querySelector('.err')?.textContent?.includes('skip — reason: must be filled in')`, 8000)) ? ok("goal units ui: (shell) \"skip\" without a reason — an error, nothing written") : bad(`goal units ui: (shell) skip without a reason — ${await evalJs(`${card(gU)}?.querySelector('.err')?.textContent ?? 'no .err'}`)}`);
        // a skip with a harmful reason: "remaining 3" → "remaining 2", the unit with the reason (as text) in "skipped 1"
        await evalJs(`(() => { const c = ${card(gU)}; const d = c.querySelector('details[data-op="skip:u-2"]'); d.open = true;
            const i = d.querySelector('input[data-pk$=":swhy:u-2"]'); i.value = '<img src=x onerror=window.__xss=3>'; i.dispatchEvent(new Event('input'));
            d.querySelector('button[data-act="skip:u-2"]').click(); })()`);
        (await until(`(() => { const c = ${card(gU)}; const t = c?.textContent ?? ""; const d = [...(c?.querySelectorAll('details') ?? [])].find((x) => x.dataset.op === 'skipped');
            return t.includes('remaining 2:') && !!d && d.textContent.includes('u-2'); })()`, 10000)) ? ok(`goal units ui: (shell) a skip from the window — "remaining" 3 → 2, u-2 in "skipped"`) : bad(`goal units ui: (shell) skip of u-2 — ${await evalJs(`${card(gU)}?.querySelector('.err')?.textContent ?? 'no .err'}`)}`);
        const skd = await evalJs(`(() => { const c = ${card(gU)}; const d = [...(c?.querySelectorAll('details') ?? [])].find((x) => x.dataset.op === 'skipped'); if (d) d.open = true;
            return { txt: d?.textContent ?? '', raw: c?.textContent ?? "", imgs: c?.querySelectorAll('img, script').length ?? -1, xss: ${D}.defaultView.__xss ?? null }; })()`);
        skd.txt.includes("u-2") && skd.txt.includes("<img src=x onerror=window.__xss=3>") && !skd.imgs && skd.xss === null ? ok("goal units ui: (shell) the skip reason is text, did not run") : bad(`goal units ui: (shell) skipped unit — ${JSON.stringify(skd)?.slice(0, 300)}`);
        // "restore": the unit is back in "remaining", there is no "skipped" again
        await evalJs(`(() => { const c = ${card(gU)}; const d = [...(c?.querySelectorAll('details') ?? [])].find((x) => x.dataset.op === 'skipped'); d.open = true;
            d.querySelector('button[data-act="unskip:u-2"]').click(); })()`);
        (await until(`(() => { const c = ${card(gU)}; const t = c?.textContent ?? ""; return t.includes('remaining 3:') && ![...(c?.querySelectorAll('details') ?? [])].some((x) => x.dataset.op === 'skipped'); })()`, 10000)) ? ok("goal units ui: (shell) \"restore\" from the window — u-2 back in \"remaining 3\"") : bad(`goal units ui: (shell) restore u-2 — ${await evalJs(`${card(gU)}?.querySelector('.err')?.textContent ?? 'no .err'}`)}`);
        if (errors.length) bad(`goal units ui: (shell) page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`); else ok("goal units ui: (shell) no page errors and no CSP violations");
    } else if (mode === "goalunitsrights") {
        // rights on units in the gateway shell (gate.mjs): a non-owner of the goal sees the "remaining" list, but there is no "skip"/"restore"
        const [path, gU] = args;
        const D = "document.querySelector('iframe')?.contentDocument";
        const nav = async (p) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0; await page("Page.navigate", { url: `${base}/?path=${encodeURIComponent(p)}` }); };
        const card = (id) => `${D}?.querySelector('.qc.gc[data-g="${id}"]')`;
        await nav(path);
        (await until(`!!${card(gU)}`, 10000)) ? ok(`goal units ui: (shell) a list goal through the gateway without ownership — ${gU}`) : bad(`goal units ui: (shell) no card ${gU} ${errors[0] ?? ""}`);
        const rg = await evalJs(`(() => { const c = ${card(gU)}; return { acts: [...(c?.querySelectorAll('button[data-act]') ?? [])].map((x) => x.dataset.act),
            gu: [...(c?.querySelectorAll('[data-gu]') ?? [])].map((x) => x.dataset.gu), txt: c?.textContent ?? "" }; })()`);
        rg.gu.join() === "u-1,u-2" && rg.txt.includes("remaining 3:") && rg.acts.every((a) => !/^(skip|unskip)/.test(a)) && !/\bskip\b/i.test(rg.txt) && !rg.txt.includes("Restore") ? ok(`goal units ui: (shell) ${gU} without ownership — "remaining" is visible (${rg.gu.join(", ")}), no "skip"/"restore"`) : bad(`goal units ui: (shell) rights on units of ${gU} — ${JSON.stringify(rg)?.slice(0, 300)}`);
        if (errors.length) bad(`goal units ui: (shell) page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`); else ok("goal units ui: (shell) no page errors and no CSP violations");
    } else if (mode === "boards" || mode === "boardsshell") {
        // "Boards" (ui/boards.js): boards = the loopback page (its process token writes cards), boardsshell = the gateway shell (gate.mjs, the Bearer
        // over postMessage, PLAN_GET for the panel). A board with the fixture of plan.test.sh; harmful text in a title and a comment stays text
        const [path] = args, shell = mode === "boardsshell", P = shell ? "boards ui: (shell)" : "boards ui:";
        const D = shell ? "document.querySelector('iframe')?.contentDocument" : "document";
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; }, configurable: true }); }` });
        const nav = async (p) => { await page("Page.navigate", { url: "about:blank" }); await sleep(100); errors.length = 0;
            await page("Page.navigate", { url: shell ? `${base}/?path=${encodeURIComponent(p)}` : base + p }); await until(`!!${D}?.querySelector('.pg .wk h1')`, 10000); await sleep(300); };
        // the card's journal from the server (the place marks): the loopback page reads its own /api, the shell — through the gateway with its token
        const places = (k) => evalJs(`fetch('${shell ? "/api/tools/plan" : ""}/api/kcards/${k}', ${shell ? "{ headers: { authorization: 'Bearer test' } }" : "{}"}).then((r) => r.json()).then((v) => v.history.filter((m) => m.ev === 'place').length)`);
        const col = (c) => `[...(${D}?.querySelectorAll('.kl[data-col="${c}"] .kc') ?? [])].map((x) => x.dataset.k).join()`;
        const cols = async () => evalJs(`Object.fromEntries([...${D}.querySelectorAll('.kl')].map((l) => [l.dataset.col, [...l.querySelectorAll('.kc')].map((x) => x.dataset.k).join()]))`);
        const key = (k, name) => evalJs(`(() => { const el = ${D}.querySelector('.kc[data-k="${k}"]'); el.focus();
            el.dispatchEvent(new (${D}.defaultView.KeyboardEvent)('keydown', { key: '${name}', altKey: true, bubbles: true, cancelable: true })); })()`);
        const typeIn = (sel, v) => evalJs(`(() => { const n = ${D}.querySelector(${JSON.stringify(sel)}); n.value = ${JSON.stringify(v)}; n.dispatchEvent(new (${D}.defaultView.Event)('input', { bubbles: true })); })()`);
        const click = (sel) => evalJs(`${D}.querySelector(${JSON.stringify(sel)}).click()`);
        const cardText = (k) => `(${D}?.querySelector('.kc[data-k="${k}"]')?.textContent ?? '')`;
        if (!shell) {
            await nav("/boards");
            const bl = await evalJs(`(() => { const a = ${D}.querySelector('.kbr'); return { href: a?.getAttribute('href'), text: a?.textContent, imgs: ${D}.querySelectorAll('.wk img').length }; })()`);
            bl.href === "/b/root/dept/sprint" && bl.text.includes("<img src=x onerror=window.__xss=1>") && !bl.imgs ? ok(`${P} /boards — the board is a link to its page, a harmful title is text`) : bad(`${P} /boards — ${JSON.stringify(bl)}`);
        }
        await nav(path);
        const c0 = await cols();
        const k1 = shell ? null : await evalJs(`(() => { const el = ${D}.querySelector('.kc[data-k="K-1"]'); return { late: el.classList.contains('late'), labels: [...el.querySelectorAll('.klb')].map((x) => x.textContent).join(), text: el.textContent,
            imgs: ${D}.querySelectorAll('.wk img').length, wip: ${D}.querySelector('.kcol[data-col="doing"] .kn')?.textContent, h1: ${D}.querySelector('h1').textContent }; })()`);
        if (shell) Object.keys(c0).join() === "backlog,doing,done" && c0.backlog === "K-3" && c0.doing === "K-2" ? ok(`${P} the board through the gateway: columns and cards`) : bad(`${P} columns — ${JSON.stringify(c0)} ${errors[0] ?? ""}`);
        else Object.keys(c0).join() === "backlog,doing,done" && c0.backlog === "K-1,K-3" && c0.doing === "K-2" && !c0.done && k1.late && k1.labels === "bug,ui" && k1.text.includes("💬 1")
            && k1.text.includes("<img src=x onerror=window.__xss=2>") && k1.h1.includes("<img") && !k1.imgs && k1.wip === "1/1"
            ? ok(`${P} columns in order, cards by rank, overdue, labels, comment count, WIP "1/1"; harmful titles are text`) : bad(`${P} the board — ${JSON.stringify({ c0, k1 })} ${errors[0] ?? ""}`);
        if (!shell) {
            // title first, id second: on a card tile the title comes before the card id, and the id is on its own line under the title
            const ord = await evalJs(`(() => { const el = ${D}.querySelector('.kc[data-k="K-1"]'); const t = el?.querySelector('.kt'), k = el?.querySelector('.kid code');
                return { before: !!(t && k && (t.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING)), kt: t?.textContent ?? null, kid: k?.textContent ?? null }; })()`);
            ord.before && ord.kid === "K-1" ? ok(`${P} card tile — the title "${ord.kt}" comes before the card id "${ord.kid}" on its own line`) : bad(`${P} tile title/id order — ${JSON.stringify(ord)}`);
        }
        if (shell) {
            const out = await evalJs(`[...${D}.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).filter((x) => !x.startsWith('/api/tools/plan/ui'))`);
            !out.length ? ok(`${P} the page's links are under the prefix`) : bad(`${P} links outside the prefix — ${out.join(" ")}`);
            const p0 = await places("K-3");
            await key("K-3", "ArrowRight");
            (await until(`${col("doing")} === 'K-3,K-2'`, 8000)) && (await places("K-3")) === p0 + 1 ? ok(`${P} Alt+→ — a move through the gateway, one place mark`) : bad(`${P} Alt+→ — ${JSON.stringify(await cols())} ${await evalJs(`${D}.querySelector('.kerr')?.textContent ?? ''`)}`);
            (await until(`!!${D}.querySelector('.kcol.over[data-col="doing"]')`, 3000)) ? ok(`${P} the column over its WIP limit is marked`) : bad(`${P} no WIP overflow mark`);
            await click('.kc[data-k="K-2"]');
            (await until(`!!${D}.querySelector('.side.open #kf-title')`, 8000)) ? ok(`${P} the card panel reads the card through the gateway (PLAN_GET)`) : bad(`${P} the panel — ${await evalJs(`${D}.querySelector('.side')?.textContent ?? ''`)}`);
        } else {
            // the keyboard: on the top/bottom edge Alt+↑/↓ writes nothing; Alt+↑ lifts K-3 above K-1 (one place mark), the focus stays on the card
            await key("K-1", "ArrowUp"); await key("K-3", "ArrowDown"); await sleep(800);
            (await places("K-1")) === 1 && (await places("K-3")) === 1 ? ok(`${P} Alt+↑ on the top card and Alt+↓ on the bottom one write nothing`) : bad(`${P} a move to the same place wrote a mark`);
            await key("K-3", "ArrowUp");
            (await until(`${col("backlog")} === 'K-3,K-1'`, 8000)) && (await places("K-3")) === 2 ? ok(`${P} Alt+↑ — K-3 above K-1, one place mark`) : bad(`${P} Alt+↑ — ${JSON.stringify(await cols())}`);
            (await until(`${D}.activeElement?.dataset?.k === 'K-3'`, 3000)) ? ok(`${P} the focus stays on the moved card`) : bad(`${P} the focus is on ${await evalJs(`${D}.activeElement?.outerHTML?.slice(0, 80)`)}`);
            await key("K-1", "ArrowRight");
            (await until(`${col("doing")} === 'K-2,K-1' && ${D}.querySelector('.kcol[data-col="doing"] .kn').textContent === '2/1' && !!${D}.querySelector('.kcol.over[data-col="doing"]')`, 8000))
                ? ok(`${P} Alt+→ — K-1 to the neighbouring column; over the WIP limit — "2/1", marked`) : bad(`${P} Alt+→ — ${JSON.stringify(await cols())}`);
            // the mouse: K-2 into the empty "done", K-3 above K-2 (the drop place by the middles of the cards); the events are synthetic, the handlers are the page's
            const drag = (k, c, at) => evalJs(`(() => { const d = ${D}, W = d.defaultView, src = d.querySelector('.kc[data-k="${k}"]'), list = d.querySelector('.kl[data-col="${c}"]'), dt = new W.DataTransfer();
                const t = ${at ? `d.querySelector('.kc[data-k="${at}"]').getBoundingClientRect()` : "list.getBoundingClientRect()"}, o = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: t.left + 5, clientY: t.top + 2 };
                src.dispatchEvent(new W.DragEvent('dragstart', o)); list.dispatchEvent(new W.DragEvent('dragover', o)); list.dispatchEvent(new W.DragEvent('drop', o)); src.dispatchEvent(new W.DragEvent('dragend', o)); })()`);
            await drag("K-2", "done");
            (await until(`${col("done")} === 'K-2'`, 8000)) && (await places("K-2")) === 2 ? ok(`${P} drag — K-2 into the empty column, one place mark`) : bad(`${P} drag into done — ${JSON.stringify(await cols())}`);
            await drag("K-3", "done", "K-2");
            (await until(`${col("done")} === 'K-3,K-2'`, 8000)) ? ok(`${P} drag — K-3 above K-2 (before)`) : bad(`${P} drag above — ${JSON.stringify(await cols())}`);
            // "+" at the foot of a column: Enter adds (a harmful title stays text), Esc closes the field
            await click('.kcol[data-col="backlog"] button[data-act="add-open"]');
            (await until(`${D}.activeElement === ${D}.querySelector('.kaddf input')`, 3000)) ? ok(`${P} "+" opens the title field, focused`) : bad(`${P} "+" — no focused field`);
            await typeIn(".kaddf input", "Added <img src=x onerror=window.__xss=4>");
            await evalJs(`${D}.querySelector('.kaddf input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
            (await until(`[...${D}.querySelectorAll('.kl[data-col="backlog"] .kc .kt')].some((x) => x.textContent === 'Added <img src=x onerror=window.__xss=4>')`, 8000)) ? ok(`${P} "+" — the card is added to its column, the title as text`) : bad(`${P} "+" — ${JSON.stringify(await cols())}`);
            await until(`${D}.activeElement === ${D}.querySelector('.kaddf input') && ${D}.querySelector('.kaddf input').value === ''`, 3000);
            await evalJs(`${D}.querySelector('.kaddf input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
            (await until(`!${D}.querySelector('.kaddf')`, 3000)) ? ok(`${P} Esc closes the title field`) : bad(`${P} Esc — the field is still open`);
            // the panel: the comment as text, a field edit, a comment, a refusal with the server's text, Esc → the focus back on the card
            await click('.kc[data-k="K-1"]');
            (await until(`(${D}.querySelector('.side.open .kct')?.textContent ?? '') === '<img src=x onerror=window.__xss=3>' && !${D}.querySelector('.side img')`, 8000)) ? ok(`${P} the card panel — a harmful comment is text`) : bad(`${P} the panel — ${await evalJs(`${D}.querySelector('.side')?.textContent?.slice(0, 200) ?? ''`)}`);
            (await evalJs(`${D}.activeElement === ${D}.querySelector('.side .ph .x')`)) ? ok(`${P} the panel takes the focus (✕)`) : bad(`${P} the focus after opening — ${await evalJs(`${D}.activeElement?.outerHTML?.slice(0, 80)`)}`);
            await typeIn("#kf-title", "Renamed <b>x</b>"); await click('.side button[data-act="save"]');
            (await until(`${D}.querySelector('.kc[data-k="K-1"] .kt')?.textContent === 'Renamed <b>x</b>'`, 8000)) ? ok(`${P} a title edit from the panel`) : bad(`${P} the edit — ${await evalJs(`${D}.querySelector('.side .kerr')?.textContent ?? ''`)}`);
            await typeIn("#kf-comment", "a comment from the page"); await click('.side button[data-act="comment"]');
            (await until(`[...${D}.querySelectorAll('.side .kct')].some((x) => x.textContent === 'a comment from the page') && ${cardText("K-1")}.includes('💬 2')`, 8000)) ? ok(`${P} a comment from the panel, the count on the card`) : bad(`${P} the comment — ${await evalJs(`${D}.querySelector('.side .kerr')?.textContent ?? ''`)}`);
            // the card's stage: an unknown stage is refused with the server's text; a link shows "<plan>/<key>" as a link to the stage; empty unlinks
            await typeIn("#kf-stage", "bs/nope"); await click('.side button[data-act="save"]');
            (await until(`/no stage bs\\/nope/.test(${D}.querySelector('.side .kerr[role=alert]')?.textContent ?? '')`, 8000)) ? ok(`${P} an unknown stage — the server's refusal in the panel`) : bad(`${P} unknown stage — ${await evalJs(`${D}.querySelector('.side')?.textContent?.slice(0, 300) ?? ''`)}`);
            await typeIn("#kf-stage", "bs/s1"); await click('.side button[data-act="save"]');
            const stageLink = `${D}.querySelector('.side .knote a[data-stage="bs/s1"]')`;
            (await until(`${stageLink}?.textContent === 'bs/s1' && ${stageLink}.getAttribute('href').endsWith('/p/bs#s1') && ${stageLink}.title === 'Linked <img src=x onerror=window.__xss=5>'
                && ${D}.querySelector('#kf-stage').value === 'bs/s1' && !!${D}.querySelector('.kc[data-k="K-1"] [title="linked to a plan stage"]') && !${D}.querySelector('.side img')`, 8000))
                ? ok(`${P} a stage linked from the panel — "bs/s1" as a link to the stage, the title as text, ⛓ on the card`) : bad(`${P} the stage link — ${await evalJs(`${D}.querySelector('.side')?.textContent?.slice(0, 300) ?? ''`)}`);
            await typeIn("#kf-stage", ""); await click('.side button[data-act="save"]');
            (await until(`!${D}.querySelector('.side .knote a[data-stage]') && ${D}.querySelector('#kf-stage')?.value === '' && !${D}.querySelector('.kc[data-k="K-1"] [title="linked to a plan stage"]')`, 8000))
                ? ok(`${P} an empty stage field unlinks the card`) : bad(`${P} unlink — ${await evalJs(`${D}.querySelector('.side')?.textContent?.slice(0, 300) ?? ''`)}`);
            await typeIn("#kf-assignee", "nobody-here"); await click('.side button[data-act="save"]');
            (await until(`/no person/.test(${D}.querySelector('.side .kerr[role=alert]')?.textContent ?? '')`, 8000)) && (await evalJs(`!!${D}.querySelector('.kb .kc')`)) ? ok(`${P} a refused write — the server's text in the panel, the board stays`) : bad(`${P} the refusal — ${await evalJs(`${D}.querySelector('.side')?.textContent?.slice(0, 300) ?? ''`)}`);
            await evalJs(`${D}.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
            (await until(`!${D}.querySelector('.side.open') && ${D}.activeElement?.dataset?.k === 'K-1'`, 3000)) ? ok(`${P} Esc closes the panel, the focus is back on the card`) : bad(`${P} Esc — ${await evalJs(`${D}.activeElement?.outerHTML?.slice(0, 80)`)}`);
            // filters in the address: the server filters, the bar shows them
            for (const [q, want] of [["?label=bug", "K-1"], ["?q=renamed", "K-1"], ["?overdue=1", "K-1"], ["?assignee=me", ""]]) {
                await nav(path + q);
                const got = Object.values(await cols()).filter(Boolean).join();
                got === want ? ok(`${P} filter ${q} — ${want || "no cards"}`) : bad(`${P} filter ${q} — ${got}`);
            }
            (await evalJs(`${D}.querySelector('select[data-f="assignee"]').value`)) === "me" ? ok(`${P} the bar shows the filter from the address`) : bad(`${P} the bar does not show assignee=me`);
            await nav(path); await typeIn('.ksr input[type=search]', 'third');
            await evalJs(`${D}.querySelector('.ksr input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
            (await until(`location.search === '?q=third'`, 5000)) && (await until(`!!document.querySelector('.kb') && ${col("done")} === 'K-3'`, 8000))
                ? ok(`${P} search from the bar — Enter puts it into the address, the server filters`) : bad(`${P} search from the bar — ${await evalJs("location.search")} ${JSON.stringify(await cols())}`);
            // column editing (the loopback serve without PLAN_ACTOR may do everything: view.can.board): "⋯" in a header, "+ column" at the end
            await nav(path);
            const order = `[...${D}.querySelectorAll('.kcol[data-col]')].map((x) => x.dataset.col).join()`;
            const head = (c) => `(${D}.querySelector('.kcol[data-col="${c}"] .kch > span')?.textContent ?? null)`;
            const wipOf = (c) => `(${D}.querySelector('.kcol[data-col="${c}"] .kch .kn')?.textContent ?? null)`;
            const kerr = `(${D}.querySelector('.wk .kerr[role=alert]')?.textContent ?? '')`;
            const menu = (c) => click(`.kcol[data-col="${c}"] button[data-act="col-menu"]`);
            const enter = (key = "Enter") => evalJs(`${D}.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true }))`);
            const cm = await evalJs(`(() => { const b = [...${D}.querySelectorAll('.kch button[data-act="col-menu"]')]; return { n: b.length, aria: b[0]?.getAttribute('aria-label'), add: !!${D}.querySelector('.kcnew button[data-act="col-add-open"][aria-label]') }; })()`);
            cm.n === 3 && cm.aria === "column tools: Backlog" && cm.add ? ok(`${P} a board writer — "⋯" in every column header (with aria-label) and "+ column"`) : bad(`${P} column controls — ${JSON.stringify(cm)}`);
            await click('.kcnew button[data-act="col-add-open"]');
            (await until(`${D}.activeElement === ${D}.querySelector('.kcnew input')`, 3000)) ? ok(`${P} "+ column" opens the title field, focused`) : bad(`${P} "+ column" — no focused field`);
            await typeIn(".kcnew input", "Review <img src=x onerror=window.__xss=6>"); await typeIn('.kcnew input[type=number]', "3"); await enter();
            (await until(`/^backlog,doing,done,review[\\w-]*$/.test(${order})`, 8000)) ? ok(`${P} "+ column" — added at the end`) : bad(`${P} add a column — ${await evalJs(order)} ${await evalJs(kerr)}`);
            const rk = (await evalJs(order)).split(",").at(-1);
            (await evalJs(`${head(rk)} === 'Review <img src=x onerror=window.__xss=6>' && ${wipOf(rk)} === '0/3' && !${D}.querySelector('.wk img')`)) ? ok(`${P} the new column — its title as text, WIP "0/3"`) : bad(`${P} the new column — ${await evalJs(head(rk))} ${await evalJs(wipOf(rk))}`);
            // rename: Esc cancels, Enter saves
            await menu(rk); await click(`.kct2 button[data-act="col-rename"]`);
            (await until(`${D}.activeElement === ${D}.querySelector('.kct2 input')`, 3000)) ? ok(`${P} rename — the field opens focused`) : bad(`${P} rename — no focused field`);
            await typeIn(".kct2 input", "Not saved"); await enter("Escape");
            (await until(`!${D}.querySelector('.kct2') && ${head(rk)} === 'Review <img src=x onerror=window.__xss=6>'`, 3000)) ? ok(`${P} rename — Esc cancels, nothing written`) : bad(`${P} rename Esc — ${await evalJs(head(rk))}`);
            await menu(rk); await click(`.kct2 button[data-act="col-rename"]`); await until(`!!${D}.querySelector('.kct2 input')`, 3000);
            await typeIn(".kct2 input", "In review"); await enter();
            (await until(`${head(rk)} === 'In review' && !${D}.querySelector('.kct2')`, 8000)) ? ok(`${P} rename — Enter saves the title`) : bad(`${P} rename — ${await evalJs(head(rk))} ${await evalJs(kerr)}`);
            // WIP: a bad number — a hint, nothing written; empty clears the limit; a number sets it
            await menu(rk); await click(`.kct2 button[data-act="col-wip"]`); await until(`!!${D}.querySelector('.kct2 input')`, 3000);
            await typeIn(".kct2 input", "0"); await enter();
            (await until(`/WIP limit: an integer/.test(${kerr}) && ${wipOf(rk)} === '0/3'`, 3000)) ? ok(`${P} WIP 0 — a hint, nothing written`) : bad(`${P} WIP 0 — ${await evalJs(kerr)}`);
            await typeIn(".kct2 input", ""); await enter();
            (await until(`${wipOf(rk)} === '0'`, 8000)) ? ok(`${P} WIP empty — the limit is cleared`) : bad(`${P} WIP clear — ${await evalJs(wipOf(rk))} ${await evalJs(kerr)}`);
            await menu(rk); await click(`.kct2 button[data-act="col-wip"]`); await until(`!!${D}.querySelector('.kct2 input')`, 3000);
            await typeIn(".kct2 input", "5"); await enter();
            (await until(`${wipOf(rk)} === '0/5'`, 8000)) ? ok(`${P} WIP 5 — "0/5"`) : bad(`${P} WIP 5 — ${await evalJs(wipOf(rk))} ${await evalJs(kerr)}`);
            // move: ← twice (the tools stay open), → once; on the edge the button is disabled
            await menu(rk);
            (await evalJs(`${D}.querySelector('.kct2 button[data-act="col-right"]').disabled && !${D}.querySelector('.kct2 button[data-act="col-left"]').disabled`)) ? ok(`${P} the last column — → is disabled`) : bad(`${P} → on the last column is not disabled`);
            await click(`.kct2 button[data-act="col-left"]`);
            (await until(`${order} === 'backlog,doing,${rk},done'`, 8000)) ? ok(`${P} ← — one place left`) : bad(`${P} ← — ${await evalJs(order)} ${await evalJs(kerr)}`);
            await until(`!!${D}.querySelector('.kct2 button[data-act="col-left"]:not([disabled])')`, 3000); await click(`.kct2 button[data-act="col-left"]`);
            (await until(`${order} === 'backlog,${rk},doing,done'`, 8000)) ? ok(`${P} ← again — after the first column`) : bad(`${P} ← again — ${await evalJs(order)} ${await evalJs(kerr)}`);
            await until(`!!${D}.querySelector('.kct2 button[data-act="col-right"]:not([disabled])')`, 3000); await click(`.kct2 button[data-act="col-right"]`);
            (await until(`${order} === 'backlog,doing,${rk},done'`, 8000)) ? ok(`${P} → — one place right`) : bad(`${P} → — ${await evalJs(order)} ${await evalJs(kerr)}`);
            // remove: a column with cards — the server's refusal in the alert line; an empty one — removed
            await menu("done"); await click(`.kct2 button[data-act="col-rm"]`);
            (await until(`/holds \\d+ card/.test(${kerr}) && ${order}.endsWith(',done')`, 8000)) ? ok(`${P} remove a column with cards — the server's refusal in the alert line`) : bad(`${P} remove a held column — ${await evalJs(kerr)} ${await evalJs(order)}`);
            await menu(rk); await click(`.kct2 button[data-act="col-rm"]`);
            (await until(`${order} === 'backlog,doing,done' && ${kerr} === ''`, 8000)) ? ok(`${P} remove an empty column`) : bad(`${P} remove — ${await evalJs(order)} ${await evalJs(kerr)}`);
        }
        const xss = await evalJs(`${D}.defaultView.__xss ?? null`);
        xss === null ? ok(`${P} harmful markup did not run`) : bad(`${P} ran — ${xss}`);
        if (errors.length) bad(`${P} page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`); else ok(`${P} no page errors and no CSP violations`);
    } else if (mode === "boardsdev") {
        // a card writer who is not a board writer (PLAN_ACTOR without a grant — the role DEV: can.card, not can.board): no column tools on the
        // page; a column write sent by hand through PLAN_WRITE is the core's refusal
        const [path, addr] = args, P = "boards ui (DEV):";
        await page("Page.navigate", { url: base + path }); await until("!!document.querySelector('.pg .wk h1')", 10000);
        const c = await evalJs(`({ menu: document.querySelectorAll('[data-act="col-menu"]').length, add: !!document.querySelector('.kcnew'), cards: document.querySelectorAll('[data-act="add-open"]').length })`);
        c.menu === 0 && !c.add && c.cards > 0 ? ok(`${P} cards are writable, but no "⋯" and no "+ column"`) : bad(`${P} controls — ${JSON.stringify(c)}`);
        const r = await evalJs(`PLAN_WRITE('/api/boards/col', { board: ${JSON.stringify(addr)}, op: 'add', title: 'X' }).then(() => 'written', (e) => String(e?.message ?? e))`);
        /no rights|forbidden|role/i.test(r) ? ok(`${P} a column write by hand — the server refuses (${r.slice(0, 60)})`) : bad(`${P} a column write by hand — ${r}`);
        if (errors.length) bad(`${P} page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`); else ok(`${P} no page errors`);
    } else if (mode === "boardsru") {
        // the card panel on a Russian page: the stage field's label and the linked stage are translated; the link is "<plan>/<key>" as text
        const [path, card, ref] = args, P = "boards ui (ru):";
        await page("Page.navigate", { url: base + path }); await until("!!document.querySelector('.pg .wk h1')", 10000);
        await evalJs(`document.querySelector('.kc[data-k="${card}"]').click()`);
        (await until("!!document.querySelector('.side.open #kf-stage')", 8000)) && (await evalJs("document.querySelector('label[for=kf-stage]').textContent")) === "этап (план/ключ)"
            ? ok(`${P} the stage field is labelled in Russian`) : bad(`${P} the stage field — ${await evalJs("document.querySelector('.side')?.textContent?.slice(0, 300) ?? ''")}`);
        await evalJs(`(() => { const n = document.querySelector('#kf-stage'); n.value = ${JSON.stringify(ref)}; n.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.side button[data-act="save"]').click(); })()`);
        (await until(`(document.querySelector('.side .knote a[data-stage]')?.parentNode.textContent ?? '') === ${JSON.stringify(`этап: ${ref}`)}`, 8000))
            ? ok(`${P} the linked stage — "этап: ${ref}"`) : bad(`${P} the linked stage — ${await evalJs("document.querySelector('.side')?.textContent?.slice(0, 300) ?? ''")}`);
        if (errors.length) bad(`${P} page error — ${errors[0].split("\n").slice(0, 2).join(" ")}`); else ok(`${P} no page errors`);
    } else if (mode === "csp") {
        const [want, ...paths] = args;
        const origin = base.startsWith("file:") ? null : new URL(base).origin;
        const out = [];
        listeners.push((m) => {
            if (m.method !== "Fetch.requestPaused" || m.sessionId !== sessionId) return;
            const u = m.params.request.url, own = origin ? u.startsWith(origin + "/") : u.startsWith("file:");
            if (!own && !/^(data|blob|about):/.test(u)) { out.push(u.slice(0, 120)); page("Fetch.failRequest", { requestId: m.params.requestId, errorReason: "BlockedByClient" }).catch(() => {}); }
            else page("Fetch.continueRequest", { requestId: m.params.requestId }).catch(() => {});
        });
        // interception is on the tab session: it does not see processes of foreign iframes (OOPIF), DNS prefetch and preconnect; the fixture has no foreign iframes
        await page("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
        // __xss collects all assignments (each payload writes its own name): it shows WHICH vectors ran
        await page("Page.addScriptToEvaluateOnNewDocument", { source: `{ let v = null; const all = []; Object.defineProperty(window, "__xss", { get: () => v, set: (x) => { v = x; all.push(String(x)); }, configurable: true }); window.__xssAll = all; }` });
        const seen = [];
        for (const p of paths) {
            await go(p);
            if (p.includes("#")) await until("document.querySelectorAll('.side.open .mmd.ok, .side.open .mmd-err').length >= 1", 15000);
            await sleep(500);
            const pre = await evalJs("window.__xss ?? null").catch(() => null); // before the clicks: what ran while drawing
            // javascript: links get clicked (without DOMPurify they are in the DOM); a click on javascript: is a navigation, wait for its outcome
            const clicked = await evalJs(`(() => { const a = [...document.querySelectorAll('a[href]')].filter((x) => /^\\s*javascript:/i.test(x.getAttribute('href')));
                for (const x of a) { x.removeAttribute('target'); x.click(); } return a.length; })()`).catch(() => -1);
            await sleep(500);
            // the first wall separately from the second: harmful markup in the live DOM (and in the diagrams' shadow roots), even if CSP stopped it. Without this clean
            // cannot be told from blocked: the report on a blocked handler carries the fixture marker and does not count as a violation
            const live = await evalJs(`(() => { const roots = [document, ...[...document.querySelectorAll('.mmd')].map((x) => x.shadowRoot).filter(Boolean)]; const bad = [];
                for (const r of roots) for (const e of r.querySelectorAll('*')) {
                    if (/^(script|iframe|object|embed|form|link|base|meta|img|image|foreignobject)$/i.test(e.localName) && !e.closest('head') && !(e.localName === 'script' && e.nonce && e.nonce === PLAN_NONCE)) bad.push(e.localName); // own scripts have the page's nonce
                    for (const a of e.attributes) if (/^on/i.test(a.name) || (/href$/i.test(a.name) && /^\\s*javascript:/i.test(a.value)) || (a.name === 'style' && /url\\(/i.test(a.value))) bad.push(e.localName + '[' + a.name + ']');
                } return bad; })()`).catch((e) => [`DOM check: ${e.message}`]);
            const r = await evalJs(`({ xss: window.__xss ?? null, xssAll: window.__xssAll ?? [], v: window.__cspv ?? [], drawn: !!document.querySelector('.pg') })`).catch((e) => ({ err: e.message }));
            r.live = live;
            seen.push({ p, clicked, ...r, xss: r.xss ?? pre });
        }
        await page("Fetch.disable");
        const xss = seen.filter((x) => x.xss !== null), all = seen.flatMap((x) => x.v ?? []), viol = all.filter((v) => !v.fixture), script = all.filter((v) => /^script-src/.test(v.dir));
        const where = `${paths.join(" ")}`;
        if (seen.some((x) => !x.drawn)) bad(`csp ${want}: the page is not drawn — ${JSON.stringify(seen.map((x) => [x.p, x.drawn, x.err]))}`);
        if (want === "exec") {
            // each vector of md-csp.md that runs without both walls must run: blocked proves protection from exactly these
            // (onclick without a click and mermaid labels, which mermaid cleans itself, are not in the list)
            const EXPECT = ["img-onerror", "script", "md-js-link", "a-js-href", "iframe-js", "srcdoc", "svg-script", "svg-onload", "ontoggle"];
            const got = new Set(seen.flatMap((x) => x.xssAll ?? [])), miss = EXPECT.filter((k) => !got.has(k));
            !miss.length ? ok(`csp exec (without DOMPurify and without CSP): the probe catches each vector running — ${EXPECT.join(", ")}`)
                : bad(`csp exec: without DOMPurify and CSP these did not run: ${miss.join(", ")} (ran: ${[...got].join(", ") || "nothing"}) — blocked proves nothing about them`);
        } else {
            !xss.length ? ok(`csp ${want}: harmful markdown did not run (${where})`) : bad(`csp ${want}: ran — ${JSON.stringify(xss.map((x) => [x.p, x.xss]))}`);
            !out.length ? ok(`csp ${want}: no outward requests`) : bad(`csp ${want}: outward requests — ${[...new Set(out)].join(" ")}`);
            if (want === "clean") { const lv = seen.flatMap((x) => (x.live ?? []).map((b) => `${x.p}: ${b}`)); !lv.length ? ok("csp clean: no harmful markup in the live DOM (DOMPurify, the first wall, is in place)") : bad(`csp clean: harmful markup in the live DOM — ${lv.slice(0, 8).join("; ")}`); }
            if (want === "blocked") seen.some((x) => x.live?.length) ? ok("csp blocked: harmful markup is in the live DOM (the mutation removed DOMPurify), only CSP holds") : bad("csp blocked: no harmful markup in the live DOM — the mutation did not remove DOMPurify, the control proves nothing");
            if (want === "clean") !viol.length ? ok(`csp clean: no CSP violations except reports on DOMPurify parsing harmful markup (${all.length})`) : bad(`csp clean: CSP violations — ${JSON.stringify(viol.slice(0, 5))}`);
            if (want === "blocked") script.length ? ok(`csp blocked (without DOMPurify): CSP stopped the execution — ${script.length} script-src violations (${[...new Set(script.map((v) => v.dir + " " + (v.uri || v.sample)))].slice(0, 6).join("; ")})`)
                : bad(`csp blocked: no script-src violations — the harmful markup did not reach CSP, the control proves nothing (${JSON.stringify(viol.slice(0, 5))})`);
            if (want === "blocked" && seen.every((x) => !x.clicked)) bad("csp blocked: no javascript: links in the DOM — the click is not checked");
        }
        if (want === "clean" && errors.length) bad(`csp clean: page error — ${errors[0].split("\n")[0]}`);
    } else bad(`unknown mode ${mode}`);
} catch (e) { bad(`browser: ${e.message}`); }
done(failed ? 1 : 0);
