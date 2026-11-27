// The views of one database twice, by the usual calendar (prefix sums, the view cache) and by a direct pass over days without a cache (s.naiveCalendar):
// hanging, done, all, plan by plan, plan rows (slip) and the feed must match byte for byte. Called from plan.test.sh: "ok …" / "FAIL …",
// code 1 on a mismatch.
//   node views-equal.mjs <database> [path to core.mjs of another core version [nobase]]
// nobase (a live database against an old core): the baseline without a snapshot for unplanned stages and stages added after it is different on purpose (it is no longer
// made up): baseline fields and the slip derived from them ("late" in Hanging and in plan counters) are not compared on either side
// With another core (an old one, before a schema migration): first the old core's views, then the same database is opened by this core (migration); the views
// before and after the migration must match; fields the old core does not have (new ones: uid…) are not compared.
// Resetting the view cache by generation (plan_gen) from a second connection: core.test.mjs; across processes: serve --shared in plan.test.sh
import { fileURLToPath } from "node:url";
const [db, other, opt] = process.argv.slice(2);
const BASE_KEYS = new Set(["baseStart", "baseEnd", "slip"]);
const noBase = (v) => {
    if (Array.isArray(v)) return v.filter((x) => !(x && typeof x === "object" && x.kind === "late")).map(noBase);
    if (!v || typeof v !== "object") return v;
    const o = Object.fromEntries(Object.entries(v).filter(([k]) => !BASE_KEYS.has(k)).map(([k, x]) => [k, noBase(x)]));
    if (o.kinds && typeof o.kinds === "object" && o.kinds.late) { if (typeof o.hanging === "number") o.hanging -= o.kinds.late; delete o.kinds.late; }
    return o;
};
const here = fileURLToPath(new URL("../../src/core.mjs", import.meta.url));
const ctx0 = { actor: null, via: "cli" };
const views = (c, s, ctx = ctx0) => {
    const out = { hanging: c.hangingView(s, ctx), done: c.doneView(s, ctx, { since: "2000-01-01" }), all: c.allView(s, ctx) };
    for (const n of c.planNames(s, ctx)) { out[`plan ${n}`] = c.planView(s, ctx, n); out[`rows ${n}`] = c.rows(s, ctx, n); }
    if (c.feedView) out.feed = c.feedView(s, ctx, { limit: 500 });
    return out;
};
const byKey = (x) => `${x.plan ?? ""}/${x.key}\n${JSON.stringify(x)}`;
// as a set: only stage rows (items of the page and of "All plans", rows of plan rows and of Hanging) and people's load (loadAll: person → day →
// lines "plan/key — title"; days and lines in the order of plan rows); other arrays (tracks, people, feed…) as they are
const ROW_ARRAYS = new Set(["items", "rows"]);
const unordered = (v, load = false, parent = null) => {
    if (Array.isArray(v)) {
        const a = v.map((x) => unordered(x, load));
        if (load && a.every((x) => typeof x === "string")) return a.sort();
        return ROW_ARRAYS.has(parent) && a.every((x) => x && typeof x === "object" && typeof x.key === "string") ? a.sort((x, y) => (byKey(x) < byKey(y) ? -1 : byKey(x) > byKey(y) ? 1 : 0)) : a;
    }
    if (!v || typeof v !== "object") return v;
    const e = Object.entries(v).map(([k, x]) => [k, unordered(x, load || k === "loadAll", k)]);
    return Object.fromEntries(load ? e.sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)) : e);
};
const noEstPair = (a, b) => {
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return;
    if (!Array.isArray(a) && a.est === null && "est" in b) { delete a.est; delete b.est; }
    for (const k of Object.keys(a)) if (k in b) noEstPair(a[k], b[k]);
};
// the new core without fields the old one lacks (objects by the old one's keys, arrays element by element)
const like = (n, o) => {
    if (Array.isArray(n) && Array.isArray(o)) return n.map((x, i) => like(x, o[i]));
    if (n && o && typeof n === "object" && typeof o === "object") return Object.fromEntries(Object.keys(n).filter((k) => k in o).map((k) => [k, like(n[k], o[k])]));
    return n;
};
let va, vb, setwise = false;
if (other) {
    const Bc = await import(other);
    vb = views(Bc, Bc.openStore(db));
    const A = await import(here);
    va = views(A, A.openStore(db));
    // feed rows the old core does not know (the parking journal in the feed) are not compared, like new fields: the old core's page
    // (up to limit rows) against the new one's pages without them, row for row. Cursor next: the old one's is the last of its limit rows, the new one's
    // page with park ends earlier, so not the cursor text is compared but the continuation: the new core's page from the old one's cursor
    // (before = the old one's next) starts with the row after the last compared one; no next in the old one: the new one has no more rows
    if (va.feed && vb.feed && va.feed.rows.some((r) => r.src === "park")) {
        const s = A.openStore(db), rows = [], want = vb.feed.rows.length;
        for (let page = A.feedView(s, ctx0, { limit: 500 }); ; page = A.feedView(s, ctx0, { limit: 500, before: page.next })) {
            rows.push(...page.rows.filter((r) => r.src !== "park"));
            if (rows.length > want || !page.next) break;
        }
        const tail = vb.feed.next ? A.feedView(s, ctx0, { limit: 500, before: vb.feed.next }).rows.find((r) => r.src !== "park") ?? null : null;
        const nextOk = JSON.stringify(tail) === JSON.stringify(rows[want] ?? null);
        va.feed = { ...va.feed, rows: rows.slice(0, want), next: nextOk ? vb.feed.next : `the continuation differs: ${JSON.stringify(tail)?.slice(0, 80)}` };
    }
    // the order of plan rows (an input above the waiting one inside a track: rowOrder) differs in the old core on purpose: stages, Hanging rows and
    // load are compared as sets (by plan and key), the content byte for byte; before like, which matches arrays element by element
    setwise = Bc.rowOrder !== A.rowOrder;
    if (setwise) for (const v of [va, vb]) for (const k of Object.keys(v)) v[k] = unordered(v[k]);
    for (const k of Object.keys(va)) if (k in vb) va[k] = like(va[k], vb[k]);
    // a stage without an estimate (est null): the old core without "no estimate" (no NO_EST_ONLY) shows it with estimate 1; est of such stages is not compared
    if (!Bc.NO_EST_ONLY) for (const k of Object.keys(va)) if (k in vb) noEstPair(va[k], vb[k]);
    if (opt === "nobase") for (const v of [va, vb]) for (const k of Object.keys(v)) v[k] = noBase(v[k]);
} else {
    const A = await import(here);
    const sa = A.openStore(db), sb = A.openStore(db);
    sb.naiveCalendar = true;
    va = views(A, sa); vb = views(A, sb);
}
let bad = 0;
// a view on one side and not on the other is a mismatch (not a silent skip: a skipped view proves nothing)
const compare = (a, b, what, missA, missB) => {
    for (const k of Object.keys(a)) {
        if (!(k in b)) { bad++; console.log(`FAIL views: ${k}: ${missB}`); continue; }
        if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) { bad++; console.log(`FAIL views: ${k} differs from ${what}`); }
    }
    for (const k of Object.keys(b)) if (!(k in a)) { bad++; console.log(`FAIL views: ${k}: ${missA}`); }
};
compare(va, vb, other ? "the other core" : "the direct pass over days", other ? "missing after the migration" : "missing with the cache and sums", other ? "missing in the other core" : "missing in the direct pass");
console.log(bad ? `FAIL views: ${bad} mismatches` : `ok   views: ${Object.keys(va).length} views match byte for byte with ${other ? `the other core (before the migration)${setwise ? ", row order as a set" : ""}` : "the direct pass over days without a cache"}`);
process.exit(bad ? 1 : 0);

