// ui/route.mjs — a route of the shared service's shell page → view address and title. One source for both sides: the server (shared.mjs,
// serving the shell /ui/*) imports it as a module, the page gets it glued in UI_FILES (core.mjs renderPage) and calls it on a soft
// navigation (ui/shell.js). Pure functions without DOM and without a database; the address formats (plan name, uuid, feed cursor) live here too, the core takes them
// from here. Top-level names are shared with all ui/ files (one <script>): do not repeat others' names.
export const PLAN_NAME_RE = /^[A-Za-z0-9_][\w.~-]{0,63}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const FEED_CURSOR_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z~[elpqanrs]~\d{1,15}$/;
// a draft share token (aiplan draft share): 32 random bytes in base64url, 43 characters; never a uuid, so /s/<token> and /s/<uuid> do not mix
export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
// a real calendar date YYYY-MM-DD (2026-13-01 and 2026-02-30 are not)
export const isDate = (x) => typeof x === "string" && /^\d{4}-\d\d-\d\d$/.test(x) && ((t) => !Number.isNaN(+t) && t.toISOString().slice(0, 10) === x)(new Date(`${x}T00:00:00Z`));
// a path segment with a plan name → { name } | { error: [code, text] } (broken percent-encoding — bad_request, not a plan name — invalid)
export function planSegment(x) {
    let n;
    try { n = decodeURIComponent(x); } catch { return { error: ["bad_request", "path: broken percent-encoding"] }; }
    if (!PLAN_NAME_RE.test(n)) return { error: ["invalid", `plan name ${JSON.stringify(n.slice(0, 80))}: Latin letters, digits, _ . ~ -, not starting with a dot, up to 64 characters`] };
    return { name: n };
}
// feed filter vocabulary: vocab = { vias, events, kinds } — arrays of allowed values (core: FEED_VOCAB; the page gets it in boot)
// feed page filters (?plan=&who=&via=&ev=&kind=&before=) → /api/feed query: only known ones and well-formed (the /ui shell does not go to the
// database and gives no error answer); the substantive check (the plan exists, is visible) is feedView's
export function feedQueryOf(query, vocab) {
    const q = new URLSearchParams();
    const put = (k, v, ok) => { if (v != null && v !== "" && ok(v)) q.set(k, v); };
    put("plan", query.get("plan"), (v) => PLAN_NAME_RE.test(v));
    put("actor", query.get("who"), (v) => /^[\w.~-]{1,64}$/.test(v));
    put("via", query.get("via"), (v) => vocab.vias.includes(v));
    put("ev", query.get("ev"), (v) => vocab.events.includes(v));
    put("kind", query.get("kind"), (v) => vocab.kinds.includes(v));
    put("before", query.get("before"), (v) => FEED_CURSOR_RE.test(v));
    const t = q.toString();
    return t ? `?${t}` : "";
}
// "Questions" page filters (?plan=&state=&who=&to=&mine=) → /api/questions query: only known ones and well-formed. State is always
// all: the page's state is a tab (open | done), the page picks it, and both tabs need the counters
export function questionsQueryOf(query) {
    const q = new URLSearchParams();
    const put = (k, v, ok) => { if (v != null && v !== "" && ok(v)) q.set(k, v); };
    put("plan", query.get("plan"), (v) => PLAN_NAME_RE.test(v));
    q.set("state", "all");
    put("who", query.get("who"), (v) => /^[\w.~-]{1,64}$/.test(v));
    put("to", query.get("to"), (v) => /^[\w.~-]{1,64}$/.test(v));
    put("mine", query.get("mine"), (v) => v === "1");
    return `?${q.toString()}`;
}
// "Pilots" page filters (?plan=&state=) → /api/pilots query: only the plan, well-formed; state is always all (the tab, open or
// closed, is picked by the page, both tabs need the counters)
export function pilotsQueryOf(query) {
    const q = new URLSearchParams();
    const plan = query.get("plan");
    if (plan && PLAN_NAME_RE.test(plan)) q.set("plan", plan);
    q.set("state", "all");
    return `?${q.toString()}`;
}
// "Hanging" page filter (?who=<person key>): the page filters the rows it already has (the view is the same /api/hanging, the parameter
// does not go to the server); a well-formed key or null — an unknown one (not among the rows) is dropped by the page
export const PERSON_KEY_RE = /^[\w.~-]{1,64}$/;
export function hangingWhoOf(query) {
    const v = query.get("who");
    return v != null && PERSON_KEY_RE.test(v) ? v : null;
}
// Gantt zoom (?zoom=day|week|month on a plan page and "All plans"): the page's own setting (the view address does not change); a known level or
// null — anything else is dropped by the page
export const GANTT_ZOOMS = ["day", "week", "month"];
export function zoomOf(query) {
    const v = query.get("zoom");
    return v != null && GANTT_ZOOMS.includes(v) ? v : null;
}
// collapsed plans on "All plans" (?collapse=* — every plan, or ?collapse=a,b — these): the page's own setting (the view address does not change).
// → "*" | array of well-formed plan names (no repeats, at most COLLAPSE_MAX) | null; malformed names are dropped, names not on the canvas —
// by the page. collapseParam — the reverse: the set of collapsed plans and the plans on the canvas → the parameter value or null (nothing collapsed)
export const COLLAPSE_MAX = 500;
export function collapseOf(query) {
    const v = query.get("collapse");
    if (v == null || v === "") return null;
    if (v === "*") return "*";
    const names = [...new Set(v.split(",").map((x) => x.trim()).filter((n) => PLAN_NAME_RE.test(n)))].slice(0, COLLAPSE_MAX);
    return names.length ? names : null;
}
export function collapseParam(collapsed, keys) {
    const on = keys.filter((k) => collapsed.has(k));
    if (!on.length) return null;
    return on.length === keys.length ? "*" : on.join(",");
}
// a forecast end e against a baseline end be (Dates at UTC midnight) in working days: + later, − earlier, 0 — on it, or either is missing.
// The working days strictly after the earlier date up to the later one are counted (isOff(d) — a day off), so a weekend edge is no shift:
// Sun against Sat is 0, Mon against Sat is +1, Sat against Mon is −1. The Gantt's plan header, plan rollup and stage tooltip use it
export function slipWorkDays(e, be, isOff) {
    if (!e || !be || +e === +be) return 0;
    const [a, b, sign] = e > be ? [be, e, 1] : [e, be, -1];
    let n = 0;
    for (let t = +a + 86_400_000; t <= +b; t += 86_400_000) if (!isOff(new Date(t))) n++;
    return n ? sign * n : 0;
}
// a board address in a page path (/b/<space…>/<key>): 1…8 segments of lowercase Latin letters, digits and dashes, each up to 40 characters
// (the core's space and board keys); taken raw, without decoding: nothing else (a dot, a percent sign, an empty segment) gets into the view address
export const BOARD_ADDR_RE = /^[a-z0-9-]{1,40}(?:\/[a-z0-9-]{1,40}){0,7}$/;
export const boardAddr = (x) => (typeof x === "string" && BOARD_ADDR_RE.test(x) ? { addr: x }
    : { error: ["invalid", "board address: <space>/<key>, segments of a-z 0-9 -, up to 8"] });
// board page filters (?q=&assignee=&label=&overdue=1) → /api/boards/view query: the board and only well-formed filters (the meaning is boardView's)
export function boardQueryOf(addr, query) {
    const q = new URLSearchParams({ board: addr });
    const put = (k, v, ok) => { if (v != null && v !== "" && ok(v)) q.set(k, v); };
    put("q", query.get("q"), (v) => v.length <= 200);
    put("assignee", query.get("assignee"), (v) => /^[\w.~-]{1,64}$/.test(v));
    put("label", query.get("label"), (v) => /^[^\s,][^,]{0,29}$/.test(v));
    put("overdue", query.get("overdue"), (v) => v === "1");
    return `?${q.toString()}`;
}
// the "All plans" set (?plans=a,b,c): names separated by commas, no repeats, at most PLANS_MAX → array | null (no parameter or empty) |
// { error } (not a plan name, or too many). Invisible and missing names are dropped by the core (allView), as if they were not there
export const PLANS_MAX = 50;
export function plansParam(v) {
    if (v == null || v === "") return null;
    const names = [...new Set(String(v).split(",").map((x) => x.trim()).filter(Boolean))];
    if (!names.length) return null;
    if (names.length > PLANS_MAX) return { error: ["invalid", `plans: at most ${PLANS_MAX} plans`] };
    const bad = names.find((n) => !PLAN_NAME_RE.test(n));
    return bad ? { error: ["invalid", `plans: plan name ${JSON.stringify(bad.slice(0, 80))}`] } : names;
}
// a program's area (plans.area): one line, up to AREA_MAX characters after trimming spaces; control characters and text direction marks
// (bidi) are refused — the name is seen in lists by everyone. The core and the query strings of the "All plans" screen use this rule
export const AREA_MAX = 64;
export const areaOk = (a) => typeof a === "string" && !!a.trim() && a.trim().length <= AREA_MAX && !/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(a);
// the area screen of "All plans" (?area=<name>): the trimmed area name | null (no parameter or empty) | { error } (not an area name)
export function areaParam(v) {
    if (v == null || v === "") return null;
    return areaOk(v) ? v.trim() : { error: ["invalid", `area is an area name on one line, up to ${AREA_MAX} characters`] };
}
// the task report page state (?from=&to=&area=) → the /api/task-report query: only well-formed values go to the server (both dates, from ≤ to
// and a period no longer than 366 days, an area name); a malformed value is dropped as for the feed filters, the server falls back to the defaults
// (this week, all areas) — the page never gets the API refusal for a long period, the API itself still answers 422
export const TASK_REPORT_MAX_DAYS = 366;
export function taskReportQueryOf(query) {
    const q = new URLSearchParams();
    const from = query.get("from"), to = query.get("to");
    if (isDate(from) && isDate(to) && from <= to && (+new Date(`${to}T00:00:00Z`) - +new Date(`${from}T00:00:00Z`)) / 86400000 <= TASK_REPORT_MAX_DAYS) { q.set("from", from); q.set("to", to); }
    const a = areaParam(query.get("area"));
    if (a && typeof a === "string") q.set("area", a);
    const t = q.toString();
    return t ? `?${t}` : "";
}
// a route under <service>/ui → { title, live } (live — the view address from the service root, always /api/… from this table) | { error: [code, text] } |
// null (no such page). path — the raw path after /ui ("" and "/" — the root), query — URLSearchParams. "Done" without its own date — without
// since: the default start of the period is counted by the server (its clock and the plan time zone), not by the page
export function shellRoute(path, query, vocab) {
    const p = path || "/";
    const m = p.match(/^\/p\/([^/]+)\/?$/);
    if (m) { const r = planSegment(m[1]); return r.error ? r : { title: "Plan", live: `/api/plans/${encodeURIComponent(r.name)}` }; }
    if (/^\/all\/?$/.test(p)) {
        const ps = plansParam(query.get("plans")), ar = areaParam(query.get("area"));
        if (ps?.error) return ps;
        if (ar?.error) return ar;
        const qs = [ps ? `plans=${encodeURIComponent(ps.join(","))}` : "", ar ? `area=${encodeURIComponent(ar)}` : ""].filter(Boolean).join("&");
        return { title: ar ? `Area: ${ar}` : ps ? "Selected plans" : "All plans", live: `/api/all${qs ? `?${qs}` : ""}` };
    }
    if (/^\/done\/?$/.test(p)) { const sn = query.get("since"); return { title: "Done", live: isDate(sn) ? `/api/done?since=${sn}` : "/api/done" }; }
    if (/^\/task-report\/?$/.test(p)) return { title: "Task report", live: `/api/task-report${taskReportQueryOf(query)}` };
    if (/^\/feed\/?$/.test(p)) return { title: "Feed", live: `/api/feed${feedQueryOf(query, vocab)}` };
    if (/^\/questions\/?$/.test(p)) return { title: "Questions", live: `/api/questions${questionsQueryOf(query)}` };
    if (/^\/pilots\/?$/.test(p)) return { title: "Pilots", live: `/api/pilots${pilotsQueryOf(query)}` };
    if (/^\/goals\/?$/.test(p)) return { title: "Goals", live: "/api/outcomes?state=all" }; // the page picks the tab (open | closed), both tabs need the counters
    if (/^\/boards\/?$/.test(p)) return { title: "Boards", live: "/api/boards" };
    const bm = p.match(/^\/b\/(.*?)\/?$/);
    if (bm) { const r = boardAddr(bm[1]); return r.error ? r : { title: "Board", live: `/api/boards/view${boardQueryOf(r.addr, query)}` }; }
    // a permanent link inside the shell: the page address — with a token through /api/link (redirect view)
    const sl = p.match(/^\/s\/([^/]+)\/?$/);
    if (sl && UUID_RE.test(sl[1])) return { title: "Link", live: `/api/link/${sl[1].toLowerCase()}` };
    // a shared draft (aiplan draft share): the draft's Gantt, read-only, by the link's token; unknown or expired — the view answers 404
    if (sl && SHARE_TOKEN_RE.test(sl[1])) return { title: "Shared draft", live: `/api/share/${sl[1]}` };
    if (/^\/hanging\/?$/.test(p)) return { title: "Hanging", live: "/api/hanging" }; // ?who= is the page's own filter (hangingWhoOf)
    if (p === "/") return { title: "For me", live: "/api/for-me" };
    return null;
}
