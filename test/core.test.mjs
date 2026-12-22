// The plan core without the CLI: a temporary base, operations and views as functions; rights and refusals are a PlanError with a code, a refusal writes nothing.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PLAN_TZ ??= "Europe/Moscow"; const { createDraft, draftDiff, applyDraft, dropDraft, hangingView, openStore, PlanError, withActor, withAgent, agentKey, eventShape, upsertPlan, initPlan, importPlan, patchPlan, setOff, removeOff, offList, upsertTrack, addItem, addEvent, addLog, planView, itemView, applyStructure, exportPlan, checkPlan, listPlans, doneView, feedView,
    findView, snippetOf, closePlan, createMirror, refreshMirror, syncPlan, allView, plansIndexView, loadAllView, sideView, UUID_RE, scriptSafe, reloadStore, VENDOR, renderPage, pageLang, rows, rebaseline, renamePlan, rekeyItem, rekeyTrack, rekeyPerson, dbLabel, resolvePlan, resolveAny, removeItem, patchItem, upsertPerson, ownerAdd, ownerRemove, ownerList, observeNames, lookupName, park, unpark, todayTz, rowOrder }
    = await import("../src/core.mjs");

import { openPgSync } from "../src/pgsync.mjs";
import { migrate } from "../src/migrate.mjs";

// The regression runs on Postgres (there is no SQLite engine): the run reaches the last line
// and ends with the overall "core ok" (the pg cleanup of bases comes before it). Each base comes from the template plan_tmpl (migrations applied once per run): create database … template
// plan_tmpl (tens of ms); removal is in cleanupPg before the summary, and a base left undropped fails the run. Without PLAN_TEST_PG_URL it refuses.
// PLAN_TEST_ENGINE is the old switch: only pg is allowed (or unset)
if ((process.env.PLAN_TEST_ENGINE ?? "pg") !== "pg") { console.error(`PLAN_TEST_ENGINE=${process.env.PLAN_TEST_ENGINE}: the regression engine is pg only (there is no SQLite engine)`); process.exit(1); }
const PG_URL = process.env.PLAN_TEST_PG_URL;
if (!PG_URL) { console.error("PLAN_TEST_PG_URL is required (postgres://…/postgres)"); process.exit(1); }
const pgDbs = new Set();
let pgSeq = 0, admin = null;
const pgUrl = (name) => { const u = new URL(PG_URL); u.pathname = `/${name}`; return u.href; };
{
    admin = openPgSync(PG_URL);
    admin.exec("drop database if exists plan_tmpl (force)");
    admin.exec("create database plan_tmpl template template0");
    const tmpl = openPgSync(pgUrl("plan_tmpl"));
    migrate(tmpl);
    tmpl.close();
}
const pgDb = (name) => {
    const id = `plan_core_${process.pid}_${++pgSeq}_${name.replace(/[^A-Za-z0-9]+/g, "_")}`;
    admin.exec(`create database ${id} template plan_tmpl`);
    pgDbs.add(id);
    return pgUrl(id);
};
const cleanupPg = () => {
    let bad = null;
    try { s.db.close(); } catch { /* the connection is already lost — the server closes it itself */ }
    for (const d of [...pgDbs, "plan_tmpl"]) { try { admin.exec(`drop database if exists ${d} (force)`); } catch (e) { bad ??= `${d}: ${e.message}`; } }
    try { admin.close(); } catch { /* the admin connection may stay open — the process is exiting */ }
    if (bad) { console.error(`pg cleanup: a base was not dropped — ${bad}`); process.exit(1); }
};
const newStore = (name) => openStore(pgDb(name));
// a failed run on PG removes its bases too (otherwise every failure leaves plan_core_<pid>_* on the server)
for (const ev of ["uncaughtException", "unhandledRejection"]) process.on(ev, (e) => { console.error(e); try { cleanupPg(); } catch { /* cleanup is best effort */ } process.exit(1); });

const dir = mkdtempSync(join(tmpdir(), "plan-core-"));
const s = newStore("plan.db");
const local = { actor: null, via: "cli" };
const code = (c) => (e) => e instanceof PlanError && e.code === c;
// checking the trigger list by a name mask — pg_trigger (only enabled triggers of the current schema; internal FK triggers,
// tgisinternal, as in core.triggerCount)
const trgN = (db, ...pats) => db.prepare(`select count(*)::int n from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace ns on ns.oid = c.relnamespace
        where not t.tgisinternal and t.tgenabled <> 'D' and ns.nspname = current_schema() and (${pats.map(() => "t.tgname like ?").join(" or ")})`).get(...pats).n;
const count = (t) => s.db.prepare(`select count(*) n from ${t}`).get().n;

initPlan(s, local, { name: "p", title: "Plan" });
upsertTrack(s, local, "p", { key: "A", title: "Track" });
addItem(s, local, "p", { key: "a", track: "A", title: "Stage", dur: 2 });
addEvent(s, local, "p", "a", { ev: "start" });
assert.equal(planView(s, local, "p").items.find((i) => i.key === "a").status, "progress", "start → in progress");
assert.equal(itemView(s, local, "p", "a").item.status, "progress");
assert.deepEqual(checkPlan(s, local, "p").errors, []);

const n0 = count("events");
assert.throws(() => addEvent(s, local, "p", "a", { ev: "done" }), code("invalid"), "done without an effect is invalid");
assert.equal(count("events"), n0, "a refusal does not write to the journal");
assert.throws(() => addEvent(s, local, "p", "nope", { ev: "start" }), code("not_found"));
assert.throws(() => addItem(s, local, "p", { key: "a", track: "A", title: "duplicate", dur: 1 }), code("conflict"));

// a color goes into the page's style attributes: only #hex is written, and a row written before the check is shown with the default
assert.throws(() => upsertTrack(s, local, "p", { key: "A", color: "red;background:url(https://x.invalid/)" }), code("invalid"), "track color not hex: refused");
assert.throws(() => upsertPerson(s, local, { key: "cx", name: "C", color: "red}" }), code("invalid"), "person color not hex: refused");
upsertTrack(s, local, "p", { key: "A", color: "#0f0" });
assert.equal(planView(s, local, "p").tracks.find((t) => t.key === "A").color, "#0f0", "a hex color is kept");
s.db.prepare("update tracks set color = ? where plan = 'p' and key = 'A'").run("red;background:url(https://x.invalid/)");
reloadStore(s);
assert.equal(planView(s, local, "p").tracks.find((t) => t.key === "A").color, "#64748b", "a non-hex color in the base: the default in the view");
assert.equal(exportPlan(s, local, "p").tracks.find((t) => t.key === "A").color, "#64748b", "… and in the export");
assert.throws(() => importPlan(s, local, { name: "pc", plan: { title: "C", tracks: [{ key: "A", title: "A", color: "x;y" }], items: [] } }), code("invalid"), "import: a non-hex color is refused");
s.db.prepare("update tracks set color = null where plan = 'p' and key = 'A'").run();
reloadStore(s);

// the base address in output has no password (the serve start log goes to container logs; once a role password ended up there)
assert.equal(dbLabel("postgres://plan:s3cr%40t-x@plan-pg:5432/plan"), "postgres://plan:***@plan-pg:5432/plan", "dbLabel: password masked");
assert.equal(dbLabel("postgresql://u@h/db"), "postgresql://u@h/db", "dbLabel: without a password, as is");
assert.equal(dbLabel("/data/plan.db"), "/data/plan.db", "dbLabel: a file, as is");
// identity: the author of a write, the owner's rights, visibility of a private plan
const owner = { actor: withActor(s, { id: "1", email: "own@x.ru", name: "Owner", roles: [] }), via: "agent" };
const bob = { actor: withActor(s, { id: "2", email: "bob@x.ru", name: "Bob", roles: [] }), via: "ui" };
assert.equal(owner.actor.key, "own");
initPlan(s, owner, { name: "o", title: "Foreign", inbox: true }); // a log entry without a stage only goes into an "outside programs" plan
upsertTrack(s, owner, "o", { key: "T", title: "Track" });
addItem(s, owner, "o", { key: "k", track: "T", title: "stage", dur: 1 });
assert.throws(() => addItem(s, bob, "o", { key: "k2", track: "T", title: "foreign", dur: 1 }), code("forbidden"), "not the owner: structure is forbidden");
addEvent(s, bob, "o", "k", { ev: "start" });
assert.equal(s.db.prepare("select actor_user_id a, via from events where plan = 'o'").get().a, "2", "the event author is the account");
const log = addLog(s, bob, "o", { text: "log entry", item: "k" });
assert.ok(log.id > 0);
// agents: a compound key <account>.<name>, created lazily, when the journal is written; someone else's is forbidden; an agent is not an assignee
const own2 = withAgent(s, { ...owner }, "bot1");
const agentLog = addLog(s, own2, "o", { text: "by agent" });
assert.equal(s.db.prepare("select actor_agent a from logs where id = ?").get(agentLog.id).a, "own.bot1", "journal: the agent's compound key");
assert.deepEqual({ ...s.db.prepare("select kind, owner_key from people where key = 'own.bot1'").get() }, { kind: "agent", owner_key: "own" });
assert.equal(agentKey(s, owner.actor, "bot1").create, false, "own agent already exists");
assert.equal(agentKey(s, bob.actor, "bot1").key, "bob.bot1", "another account has its own");
assert.throws(() => agentKey(s, bob.actor, "own.bot1"), code("forbidden"), "someone else's compound key");
assert.throws(() => agentKey(s, bob.actor, "../x"), code("bad_request"));
assert.deepEqual(agentKey(s, null, "ghost"), { key: "ghost", create: false }, "locally the name is as is");
const refused = withAgent(s, { ...owner }, "bot2");
assert.throws(() => addEvent(s, refused, "o", "k", { ev: "done" }), code("invalid"));
assert.equal(s.db.prepare("select 1 from people where key = 'own.bot2'").get(), undefined, "a refused write does not create the agent");
assert.throws(() => addItem(s, owner, "o", { key: "k9", track: "T", title: "to agent", dur: 1, who: "own.bot1" }), code("invalid"), "an agent is not an assignee");
// stage agent: the assignment is a directory agent by uid; someone else's agent is a conflict, take writes and moves it to the writer; a human always may;
// a refusal does not create the agent row; the owner assigns
addItem(s, owner, "o", { key: "ka", track: "T", title: "agentic", dur: 1, agent: "bot1" });
assert.deepEqual(itemView(s, owner, "o", "ka").item.agent, { key: "own.bot1", name: "bot1", from: "item" }, "a short name is the account's agent");
assert.throws(() => addItem(s, owner, "o", { key: "kb", track: "T", title: "x", dur: 1, agent: "bob.nope" }), code("not_found"), "a full key must exist");
assert.throws(() => addEvent(s, withAgent(s, { ...bob }, "bb"), "o", "ka", { ev: "start" }), code("conflict"), "someone else's agent is a conflict");
assert.equal(s.db.prepare("select 1 from people where key = 'bob.bb'").get(), undefined, "refusal: the agent is not created");
assert.throws(() => addEvent(s, withAgent(s, { ...bob }, "bb"), "o", "ka", { ev: "start", take: " " }), code("invalid"), "take without a reason");
addEvent(s, bob, "o", "ka", { ev: "start" });
assert.deepEqual(addEvent(s, withAgent(s, { ...bob }, "bb"), "o", "ka", { ev: "mr", mr: "x!9", take: "own.bot1 left" }).took, { from: "own.bot1", to: "bob.bb" }, "take moves it");
assert.equal(itemView(s, owner, "o", "ka").item.agent.key, "bob.bb", "the stage assignment goes to the writer");
assert.ok(s.db.prepare("select 1 from logs where text like 'took the stage from agent own.bot1: own.bot1 left'").get(), "the take reason is a log entry of the stage");
assert.throws(() => patchPlan(s, bob, "o", { agent: "x" }), code("forbidden"), "the plan agent: owner only");
assert.throws(() => upsertTrack(s, bob, "o", { key: "T", agent: "x" }, "update"), code("forbidden"), "the track agent: owner only");
// the author in views: an event and a log entry carry actor { key, name, kind, owner_key } and via; an agent comes with its owner
const ko = planView(s, owner, "o").items.find((i) => i.key === "k").events;
assert.deepEqual(ko.find((e) => e.ev === "start").actor, { key: "bob", name: "Bob", kind: "human", owner_key: null }, "event author in the view: a human");
assert.deepEqual([ko.find((e) => e.ev === "log").actor?.key, ko.find((e) => e.ev === "log").via], ["bob", "ui"], "log entry author in the stage journal");
assert.deepEqual(doneView(s, owner, { since: "2000-01-01", plan: "o" }).rows.find((r) => r.title === "by agent").actor, { key: "own.bot1", name: "bot1", kind: "agent", owner_key: "own" }, "an agent comes with its owner");
assert.deepEqual(planView(s, local, "p").items.find((i) => i.key === "a").events[0].actor, null, "a local write without an account: actor null");
// event requirements: one function for all paths
assert.throws(() => eventShape(null, { key: "a", ev: "review" }), code("invalid"));
assert.throws(() => eventShape(null, { key: "a", ev: "shift", why: "x" }), code("invalid"));
assert.deepEqual(eventShape(null, { key: "a", ev: "shift", days: "2", why: "x" }), { key: "a", ev: "shift", days: 2, why: "x" });
assert.throws(() => eventShape({ items: [] }, { key: "a", ev: "start" }), code("invalid"), "no stage");
// publish on the server: create → a repeat is idempotent → a sync appends the new → another owner / another uid is a conflict
const up = { plan: { uid: "0b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b", title: "P", tracks: [{ key: "A", title: "A" }], items: [{ key: "a", track: "A", title: "S", dur: 1 }] },
    events: [{ at: "2026-11-02", key: "a", ev: "start", uid: "core-e1" }], logs: [] };
assert.equal(upsertPlan(s, owner, { name: "up1", ...up }).created, true);
assert.deepEqual([upsertPlan(s, owner, { name: "up1", ...up }).created, upsertPlan(s, owner, { name: "up1", ...up }).added], [false, 0]);
upsertPlan(s, owner, { name: "up1", ...up, plan: { ...up.plan, area: "First" } });
upsertPlan(s, owner, { name: "up1", ...up, plan: { ...up.plan, area: "Second" } });
assert.equal(listPlans(s, owner).find((p) => p.name === "up1").area, "Second", "a repeated publish updates the area");
const r2 = upsertPlan(s, owner, { name: "up1", ...up, logs: [{ at: "2026-11-03", text: "new", uid: "core-l1" }] });
assert.deepEqual([r2.added, r2.logs], [1, 1]);
assert.equal(s.db.prepare("select actor_user_id || '/' || via a from logs where uid = 'core-l1'").get().a, "1/legacy", "the author of uploaded data is the account");
assert.throws(() => upsertPlan(s, bob, { name: "up1", ...up }), code("conflict"), "another owner");
assert.throws(() => upsertPlan(s, owner, { name: "up1", ...up, plan: { ...up.plan, uid: "1b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b" } }), code("conflict"), "another plan");
assert.throws(() => upsertPlan(s, owner, { name: "up1", ...up, events: [{ ...up.events[0], ev: "deployed" }] }), code("conflict"), "the uid is taken by another record");
assert.throws(() => upsertPlan(s, owner, { name: "up2", ...up, events: [up.events[0], { ...up.events[0], at: "2026-11-03" }] }), code("bad_request"), "a duplicate uid in the body");
s.db.prepare("update plans set visibility = 'private' where name = 'o'").run();
assert.throws(() => planView(s, bob, "o"), code("not_found"), "someone else's private plan does not exist");
assert.ok(planView(s, owner, "o").items.length);
assert.ok(!listPlans(s, bob, { all: true }).some((p) => p.name === "o"));

// apply: a dry run writes nothing, with dry: false it writes
const struct = exportPlan(s, local, "p", { structure: true });
struct.items.push({ key: "b", track: "A", title: "New", dur: 1, waits: ["a"] });
const before = JSON.stringify(exportPlan(s, local, "p", {}));
const r = applyStructure(s, local, "p", { structure: struct, dry: true });
assert.deepEqual(r.added, ["b"]);
assert.equal(r.applied, false);
assert.equal(JSON.stringify(exportPlan(s, local, "p", {})), before, "dry: the base did not change");
assert.equal(applyStructure(s, local, "p", { structure: struct, dry: false }).applied, true);
assert.ok(exportPlan(s, local, "p", {}).items.some((i) => i.key === "b"));

// a plan name has one format everywhere: no paths, no leading dot, not empty; ~ only for drafts (createDraft)
for (const bad of ["../x", "", ".x", "a/b", "a b", "x".repeat(65), null, 5])
    assert.throws(() => initPlan(s, local, { name: bad, title: "t" }), code("invalid"), `name ${JSON.stringify(bad)} is invalid`);
assert.throws(() => initPlan(s, local, { name: "p~me", title: "Draft" }), (e) => code("invalid")(e) && /only for drafts/.test(e.message), "~ in a name: only for drafts");
assert.throws(() => importPlan(s, local, { name: "p~x", plan: { title: "t", tracks: [], items: [] } }), code("invalid"), "import with ~ is invalid");
assert.throws(() => upsertPlan(s, local, { name: "p~x", plan: { title: "t", uid: "2b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b", tracks: [], items: [] } }), code("invalid"), "publish with ~ is invalid");
assert.equal(createDraft(s, local, "p").name, "p~me", "only a draft gets a name with ~");
assert.throws(() => initPlan(s, local, { name: "p", title: "duplicate" }), code("conflict"), "init of an existing plan is a conflict");
assert.throws(() => initPlan(s, local, { name: "q", title: 5 }), code("invalid"), "title not a string is invalid");

// import: the shape is checked before writing; an existing name is a conflict; a log entry is imported (the uid is kept, a clashing one gets a fresh one),
// the journal's author and via are as given, otherwise legacy / null
const src = { title: "I", tracks: [{ key: "A", title: "A" }], items: [{ key: "a", track: "A", title: "Stage", dur: 1 }] };
for (const bad of [null, "x", { ...src, tracks: "x" }, { ...src, items: null }, { ...src, title: 1 }, { ...src, items: [null] }, { ...src, items: [{ key: "a", track: "A", title: "Stage", dur: 1, waits: "b" }] }])
    assert.throws(() => importPlan(s, local, { name: "imp", plan: bad }), code("invalid"), `bad plan ${JSON.stringify(bad)} is invalid`);
assert.throws(() => importPlan(s, local, { name: "imp", plan: src, events: "x" }), code("invalid"));
assert.throws(() => importPlan(s, local, { name: "imp", plan: src, logs: [{ text: 1, at: "2026-11-01" }] }), code("invalid"));
assert.throws(() => importPlan(s, local, { name: "imp", plan: src, logs: [{ text: "x", at: "2026-11-01", item: "nope" }] }), code("invalid"), "a log entry for a missing stage");
assert.throws(() => importPlan(s, local, { name: "../imp", plan: src }), code("invalid"));
assert.throws(() => importPlan(s, local, { name: "imp-a", plan: { ...src, area: "a\nb" } }), code("invalid"), "an area in two lines is invalid");
assert.throws(() => importPlan(s, local, { name: "p", plan: src }), code("conflict"), "import into an existing name is a conflict");
assert.equal(count("plans"), 4, "import refusals wrote nothing (three plans + up1 from the publish check)");
importPlan(s, local, { name: "imp", plan: src, events: [{ at: "2026-11-02", key: "a", ev: "start", uid: "ev-1", via: "agent", actor_user_id: "7" }],
    logs: [{ at: "2026-11-02", text: "log entry", item: "a", uid: "log-1" }, { at: "2026-11-03", text: "without uid" }] });
const il = s.db.prepare("select uid, via, actor_user_id a, item, text from logs where plan = 'imp' order by id").all();
assert.equal(il.length, 2, "log entries imported");
assert.deepEqual([il[0].uid, il[0].via, il[0].a, il[0].item], ["log-1", "legacy", null, "a"]);
assert.ok(il[1].uid && il[1].uid !== "log-1", "a log entry without uid gets a fresh uid");
assert.deepEqual({ ...s.db.prepare("select uid, via, actor_user_id a from events where plan = 'imp'").get() }, { uid: "ev-1", via: "agent", a: "7" }, "event: uid, via, author as given");
assert.deepEqual(doneView(s, local, { since: "2000-01-01", plan: "imp" }).rows.map((r) => [r.via, r.actor]), [["legacy", null], ["legacy", null]], "moved data is \"before the move\": via legacy, actor null");
importPlan(s, local, { name: "imp2", plan: src, logs: [{ at: "2026-11-02", text: "log entry", uid: "log-1" }] });
importPlan(s, local, { name: "imp3", plan: { ...src, area: " Storage " } });
assert.equal(listPlans(s, local).find((p) => p.name === "imp3").area, "Storage", "import carries the area");
assert.equal(exportPlan(s, local, "imp3", {}).area, "Storage", "export carries the area");
assert.notEqual(s.db.prepare("select uid from logs where plan = 'imp2'").get().uid, "log-1", "a log entry uid already in the base gets a fresh one");

// applyStructure: the shape of structure → invalid
for (const bad of [null, "x", {}, { items: "x" }, { items: [], tracks: "x" }])
    assert.throws(() => applyStructure(s, local, "p", { structure: bad, dry: true }), code("invalid"), `bad structure ${JSON.stringify(bad)}`);

// addEvent: an event outside the allow list is bad_request before rights (someone else's private plan gives no rights refusal)
assert.throws(() => addEvent(s, bob, "o", "k", { ev: "hack" }), code("bad_request"));
assert.throws(() => addEvent(s, bob, "o", "k", { ev: "start" }), code("not_found"));

// patchPlan: empty and goal: null are invalid
assert.throws(() => patchPlan(s, local, "p", {}), code("invalid"), "patchPlan({}): nothing to change");
assert.throws(() => patchPlan(s, local, "p", { goal: null }), code("invalid"));
assert.throws(() => patchPlan(s, local, "p", { title: null }), code("invalid"));
for (const bad of ["a\tb", "a\u202eb", "a\u2066b", "a\u200fb", "a\u0000b", " ", "x".repeat(65)])
    assert.throws(() => patchPlan(s, local, "p", { area: bad }), code("invalid"), `area ${JSON.stringify(bad)} is invalid`);
assert.equal(patchPlan(s, local, "p", { area: " Storage " }).area, "Storage");
patchPlan(s, local, "p", { area: null });

// ── the plan's milestone: milestone is the name, goal the old one; the view carries both fields, the core writes both columns ──
initPlan(s, local, { name: "ms1", title: "Milestone", milestone: "a" });   // add "a" below: add checks the plan's milestone against the whole plan
assert.deepEqual({ ...s.db.prepare("select goal, milestone from plans where name = 'ms1'").get() }, { goal: "a", milestone: "a" }, "init with milestone writes both columns");
assert.throws(() => initPlan(s, local, { name: "ms2", title: "x", goal: "a", milestone: "b" }), code("invalid"), "init: milestone and goal differ");
upsertTrack(s, local, "ms1", { key: "A", title: "Track" });
addItem(s, local, "ms1", { key: "a", track: "A", title: "Stage", dur: 1 });
addItem(s, local, "ms1", { key: "b", track: "A", title: "More", dur: 1 });
// a milestone whose stage is gone (as after the old code: init did not validate the key) — the check text about the milestone
s.db.prepare("update plans set goal = 'z', milestone = 'z' where name = 'ms1'").run();
assert.ok(checkPlan(s, local, "ms1").errors.some((e) => e === "milestone z: no such stage"), "check: \"milestone …: no such stage\"");
assert.equal(patchPlan(s, local, "ms1", { milestone: "a" }).milestone, "a", "patchPlan milestone");
assert.deepEqual({ ...s.db.prepare("select goal, milestone from plans where name = 'ms1'").get() }, { goal: "a", milestone: "a" }, "patchPlan writes both columns");
assert.throws(() => removeItem(s, local, "ms1", "a"), (e) => code("conflict")(e) && /is the plan's milestone/.test(e.message), "rm of the milestone: refused \"the plan's milestone\"");
assert.throws(() => patchPlan(s, local, "ms1", { goal: "a", milestone: "zz" }), code("invalid"), "patchPlan: milestone and goal differ");
assert.equal(patchPlan(s, local, "ms1", { goal: "a" }).milestone, "a", "goal is the old name: the answer has the same milestone");
const msv = planView(s, local, "ms1");
assert.deepEqual([msv.milestone.key, msv.goal.key], ["a", "a"], "the Gantt view carries milestone and goal as one value");
assert.deepEqual(listPlans(s, local).filter((p) => p.name === "ms1").map((p) => [p.milestone, p.goal]), [["a", "a"]], "listPlans: milestone and goal");
const msg = allView(s, local, {}).groups.find((x) => x.key === "ms1");
assert.deepEqual([msg.milestone.key, msg.goal.key], ["a", "a"], "\"All plans\" groups: milestone and goal");
assert.equal(exportPlan(s, local, "ms1", { structure: true }).milestone, "a", "export --structure carries milestone");
const msStruct = (x) => ({ title: "Milestone", ...x, tracks: [{ key: "A", title: "Track" }], items: [{ key: "a", track: "A", title: "Stage", dur: 1 }, { key: "b", track: "A", title: "More", dur: 1 }] });
applyStructure(s, local, "ms1", { structure: msStruct({ goal: "b" }), why: "milestone", dry: false });   // an old client: only goal
assert.deepEqual({ ...s.db.prepare("select goal, milestone from plans where name = 'ms1'").get() }, { goal: "b", milestone: "b" }, "apply with the old goal: both columns");
applyStructure(s, local, "ms1", { structure: msStruct({ milestone: "a" }), why: "milestone", dry: false });
assert.deepEqual({ ...s.db.prepare("select milestone from plans where name = 'ms1'").get() }, { milestone: "a" }, "apply with milestone");
assert.throws(() => applyStructure(s, local, "ms1", { structure: msStruct({ goal: "a", milestone: "b" }), dry: true }), code("invalid"), "apply: milestone and goal differ");
assert.throws(() => patchPlan(s, local, "ms1", { milestone: "q" }), code("not_found"), "milestone outside the stage list is not_found");
const msd = createDraft(s, local, "ms1");
assert.equal(planView(s, local, msd.name).milestone.key, "a", "a draft copies the milestone");
dropDraft(s, local, msd.name);
// a row of the old code (goal set, milestone empty) is copied into milestone when the base is opened
s.db.prepare("update plans set milestone = null where name = 'ms1'").run();
const sMs = openStore(s.path);   // reopening the same base, like a new process after the old code
assert.equal(planView(sMs, local, "ms1").milestone.key, "a", "after reopening, milestone is read from goal (in the view)");
assert.equal(sMs.db.prepare("select milestone from plans where name = 'ms1'").get().milestone, "a", "on opening the base milestone is copied from goal");

// off: the date is a real calendar date; the write is visible in memory at once (s.off / s.poff)
assert.throws(() => setOff(s, local, { from: "2026-13-01" }), code("invalid"));
assert.throws(() => setOff(s, local, { from: "2026-02-30" }), code("invalid"));
assert.throws(() => removeOff(s, local, { day: "2026-13-01" }), code("invalid"));
setOff(s, local, { from: "2026-12-30", to: "2026-12-31" });
assert.ok(s.off.has("2026-12-30") && s.off.has("2026-12-31"), "common days off are in memory");
removeOff(s, local, { day: "2026-12-30" });
assert.ok(!s.off.has("2026-12-30"), "a removed day off left memory");
setOff(s, local, { from: "2026-12-29", who: "own" });
assert.ok(s.poff.get("own")?.has("2026-12-29"), "a personal day off is in memory");
removeOff(s, local, { day: "2026-12-29", who: "own" });
assert.ok(!s.poff.get("own")?.has("2026-12-29"));

// reading the calendar needs no rights
assert.ok(Array.isArray(offList(s, bob, {}).common), "offList without write rights");

// drafts: a copy for the author (private, fresh uids), diff and apply against the source, the source owner's right, closed afterwards
initPlan(s, owner, { name: "dq", title: "Source", inbox: true }); upsertTrack(s, owner, "dq", { key: "T", title: "Track" });
addItem(s, owner, "dq", { key: "k", track: "T", title: "stage", dur: 1 }); addEvent(s, owner, "dq", "k", { ev: "start" });
const dr = createDraft(s, bob, "dq");
assert.equal(dr.name, "dq~bob");
assert.equal(listPlans(s, owner).some((p) => p.name === "dq~bob"), false, "someone else's draft is not visible");
assert.equal(s.db.prepare("select count(*) n from events a join events b on a.uid = b.uid and a.id <> b.id").get().n, 0, "draft uids are fresh");
addItem(s, bob, "dq~bob", { key: "nb", track: "T", title: "from the draft", dur: 1 });
addEvent(s, bob, "dq~bob", "nb", { ev: "review", why: "a question in a draft does not get into Hanging, not even for the draft's author and the owner" });
assert.deepEqual(draftDiff(s, bob, "dq~bob").added, ["nb"]);
assert.ok(!hangingView(s, bob).rows.some((r) => r.plan === "dq~bob"), "a draft does not hang");
addLog(s, bob, "dq~bob", { text: "log entry in a draft" });
assert.ok(!feedView(s, owner, { limit: 500 }).rows.some((r) => r.plan.includes("~")), "feed: events of someone else's draft are not visible");
assert.ok(!feedView(s, bob, { limit: 500 }).rows.some((r) => r.plan === "dq~bob"), "feed: one's own draft is not in the feed");
assert.ok(feedView(s, bob, { limit: 500 }).rows.some((r) => r.plan === "dq"), "feed: the draft's source is in the feed");
{ // feed authors are by key on any engine (select distinct sets no order: the SQLite→PG move changed the order of the "author" filter)
    const ks = feedView(s, owner, { limit: 500 }).authors.map((a) => a.key);
    assert.deepEqual(ks, [...ks].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), "feed: authors by key");
    assert.ok(ks.length >= 2, "feed: at least two authors, so the order has something to check");
}
assert.throws(() => feedView(s, bob, { plan: "dq~bob" }), code("not_found"), "feed: ?plan=<draft> is like no plan");
assert.throws(() => applyDraft(s, bob, "dq~bob"), code("forbidden"), "apply: the source owner's right");
assert.throws(() => draftDiff(s, owner, "dq~bob"), code("not_found"), "someone else's draft is not visible even to the source owner");
assert.throws(() => draftDiff(s, local, "p"), code("invalid"), "not a draft is invalid");
const od = createDraft(s, owner, "dq", { as: "dq-own" });
addItem(s, owner, "dq-own", { key: "no", track: "T", title: "own", dur: 1 });
assert.equal(applyDraft(s, owner, "dq-own").applied, true);
assert.ok(itemView(s, owner, "dq", "no"), "the draft's stage is in the source");
assert.throws(() => applyDraft(s, owner, od.name), code("conflict"), "a closed draft is not applied");
assert.equal(dropDraft(s, bob, "dq~bob").closed, true);
assert.equal(createDraft(s, bob, "dq").name, "dq~bob~2", "the name after a closed draft is the next one, through ~");
assert.deepEqual({ ...s.db.prepare("select actor_user_id a, via from events where plan = 'dq~bob' order by id limit 1").get() }, { a: "1", via: "agent" }, "the journal copy keeps the source's authors");
assert.throws(() => createDraft(s, owner, "dq", { as: "dq~bob" }), code("forbidden"), "someone else's space <plan>~<key> is refused");
assert.throws(() => createDraft(s, owner, "dq", { as: "dq~bobx" }), code("forbidden"), "a key prefix is not one's own key");
assert.throws(() => createDraft(s, bob, "dq", { as: "dq-own" }), (e) => code("conflict")(e) && !/draft/.test(e.message), "a name taken by someone else: no draft hint");
// the service boundary: an unexpected exception (here a closed base) → 500 with a general text, without the exception's message and stack
const { createHandler } = await import("../src/shared.mjs");
const { createServer } = await import("node:http");
const KEY = "k".repeat(40);
const handler = createHandler({ s, key: KEY });
s.db.close();
const srv = createServer(handler).listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const errs = []; const origErr = console.error; console.error = (...a) => errs.push(a.join(" "));
const r500 = await fetch(`http://127.0.0.1:${srv.address().port}/api/plans/p`, { headers: { "x-service-key": KEY, "x-acting-user-id": "1" } });
const t500 = await r500.text();
console.error = origErr; srv.close();
assert.equal(r500.status, 500);
assert.deepEqual(JSON.parse(t500), { error: { code: "internal", message: "internal service error" } }, "500: a general text");
assert.ok(!/database|sqlite|\.mjs|at /i.test(t500), "the answer has no exception text");
assert.ok(errs.some((x) => /\.mjs/.test(x)), "the details go to the service's stderr");
// mirror: the sync answer's shape, skipping someone else's uid, the server fell behind the cursor
{
    const src = newStore("src.db"), m = newStore("mirror.db");
    initPlan(src, local, { name: "ms", title: "Source", inbox: true });
    upsertTrack(src, local, "ms", { key: "A", title: "Track" });
    addItem(src, local, "ms", { key: "a", track: "A", title: "Stage", dur: 1 });
    addLog(src, local, "ms", { text: "one" }); addLog(src, local, "ms", { text: "two" });
    const calls = [];
    const fetch = (x = null) => async (cur) => { calls.push(cur); return x ?? syncPlan(src, local, "ms", cur); };
    await assert.rejects(createMirror(m, "ms", "http://srv", fetch({ plan: { title: 1, tracks: [], items: [] }, cursor: {} })), code("bad_request"), "a bad sync shape is bad_request");
    await assert.rejects(createMirror(m, "ms", "http://srv", fetch({ plan: { title: "x", tracks: [], items: [] }, events: [{ at: "2026-01-01" }], cursor: {} })), code("bad_request"), "a bad event is bad_request");
    assert.equal(m.db.prepare("select count(*) n from plans").get().n, 0, "a shape refusal created no row");
    // the uid of a source log entry already belongs to another plan of the copy: the record is skipped and counted
    initPlan(m, local, { name: "other", title: "Other" });
    const u = src.db.prepare("select uid from logs where plan = 'ms' order by id limit 1").get().uid;
    m.db.prepare("insert into logs (plan, at, text, recorded_at, uid) values ('other', '2026-01-01', 'foreign', 'x', ?)").run(u);
    const r = await createMirror(m, "ms", "http://srv", fetch());
    assert.equal(r.skipped, 1, "a skip by someone else's uid is counted");
    assert.equal(r.logs, 1);
    await assert.rejects(createMirror(m, "a~b", "http://srv", fetch()), code("invalid"), "a draft is not mirrored");
    // the server was restored from a backup: max id is below the cursor — reload from zero, without duplicates
    m.db.prepare("update plans set mirror_cursor = ? where name = 'ms'").run(JSON.stringify({ e: 0, l: 999, c: 0, b: 0 }));
    addLog(src, local, "ms", { text: "three" });
    const info = {};
    calls.length = 0;
    assert.equal(await refreshMirror(m, "ms", fetch(), info), true);
    assert.equal(info.resynced, true, "a lagging server: reload from zero");
    assert.equal(calls.at(-1).l, 0, "the second request is from a zero cursor");
    assert.equal(m.db.prepare("select count(*) n from logs where plan = 'ms'").get().n, 2, "no duplicates after reloading from zero (two own, the foreign uid skipped)");
    assert.equal(JSON.parse(m.db.prepare("select mirror_cursor c from plans where name = 'ms'").get().c).l, src.db.prepare("select max(id) m from logs").get().m, "the cursor follows the server");
    // a 403/404 refusal: access lost; a repeated createMirror clears the mark
    const lost = {};
    assert.equal(await refreshMirror(m, "ms", async () => { throw Object.assign(new PlanError("not_found", "no plan ms"), { status: 404 }); }, lost), true);
    assert.match(lost.lost, /no plan/);
    assert.ok(m.db.prepare("select mirror_lost_at a from plans where name = 'ms'").get().a, "the access lost mark");
    assert.ok(listPlans(m, local).find((p) => p.name === "ms").mirror.lost, "plans sees the loss");
    assert.equal(plansIndexView(m, local).some((p) => p.name === "ms"), false, "a plan that lost access is outside the views");
    assert.equal((await createMirror(m, "ms", "http://srv", fetch())).restored, true, "a repeated mirror restores access");
    assert.equal(m.db.prepare("select mirror_lost_at a from plans where name = 'ms'").get().a, null);
}
// parked: park / unpark of a plan and a stage — the plan_parks journal, dates are not computed, "≈ N" is the longest chain by estimate
{
    const k = newStore("park.db");
    const cnt = (t) => k.db.prepare(`select count(*) n from ${t}`).get().n;
    const own = { actor: withActor(k, { id: "10", email: "own@x.ru", name: "Vlad", roles: [] }), via: "cli" };
    const bob = { actor: withActor(k, { id: "11", email: "bob@x.ru", name: "Bob", roles: [] }), via: "ui" };
    const today = todayTz();
    initPlan(k, own, { name: "pk", title: "Parked" });
    upsertTrack(k, own, "pk", { key: "A", title: "Track" });
    // a(2) → b(3) → d(1); a → e(2); c(4) is independent: the longest chain is 2 + 3 + 1 = 6
    addItem(k, own, "pk", { key: "a", track: "A", title: "First", dur: 2, who: "own" });
    addItem(k, own, "pk", { key: "b", track: "A", title: "Second", dur: 3, waits: ["a"], who: "own" });
    addItem(k, own, "pk", { key: "c", track: "A", title: "Independent", dur: 4, who: "bob" });
    addItem(k, own, "pk", { key: "d", track: "A", title: "Third", dur: 1, waits: ["b"] });
    addItem(k, own, "pk", { key: "e", track: "A", title: "Side", dur: 2, waits: ["a"] });
    const item = (key, ctx = own) => planView(k, ctx, "pk").items.find((i) => i.key === key);
    const row = (key) => rows(k, own, "pk").rows.find((r) => r.key === key);
    assert.throws(() => park(k, bob, "pk", { why: "not my plan" }), code("forbidden"), "only the owner parks a plan");
    assert.throws(() => park(k, own, "pk", {}), code("invalid"), "park without --why");
    assert.equal(cnt("plan_parks"), 0, "a refusal does not write");
    const pr = park(k, own, "pk", { why: "not a priority, as needed" });
    assert.deepEqual([pr.ev, pr.at, pr.key], ["park", today, null]);
    assert.throws(() => park(k, own, "pk", { why: "once more" }), code("conflict"), "already parked");
    let v = planView(k, own, "pk");
    assert.equal(v.parked.at, today, "view: the plan is parked since today");
    assert.equal(v.parked.actor.key, "own", "view: who parked it");
    assert.equal(v.estimate, 6, "≈ N is the longest chain by estimate");
    for (const i of v.items) assert.equal(i.start, undefined, `${i.key}: no dates`);
    assert.deepEqual([item("d").parked.kind, item("d").pos, item("d").chain, item("c").chain], ["plan", { from: 5, len: 1 }, 6, 4], "place in the chain without a calendar");
    assert.ok(v.items.every((i) => i.slack == null && !i.critical), "no slack and no critical path");
    assert.ok(rows(k, own, "pk").rows.every((r) => r.start === null && r.slip === null && r.park === "plan"), "rows: no dates and no slip");
    assert.equal(rows(k, own, "pk").estimate, 6);
    const la = loadAllView(k, own);
    assert.equal(Object.keys(la.own ?? {}).length + Object.keys(la.bob ?? {}).length, 0, "no load for people");
    assert.deepEqual(plansIndexView(k, own).find((p) => p.name === "pk").parked, true, "plan list: parked");
    assert.ok(listPlans(k, own).find((p) => p.name === "pk").parked, "plans: parked");
    addEvent(k, own, "pk", "c", { ev: "wait", why: "waiting for a window" });
    assert.equal(hangingView(k, own).rows.length, 0, "waiting for something external while parked does not hang");
    addEvent(k, own, "pk", "b", { ev: "review", why: "what first: growing the disks or removing?" });
    const hb = hangingView(k, own).rows;
    assert.deepEqual(hb.map((r) => [r.key, r.kind, r.parked, r.end]), [["b", "owner", "plan", null]], "a parked question hangs as a question, with a mark");
    assert.throws(() => k.db.exec("update plan_parks set why = 'x'"), /is append-only/, "the journal is not edited");
    assert.throws(() => k.db.exec("delete from plan_parks"), /is append-only/, "the journal is not deleted");
    // start in a parked plan: the plan is in progress, dates from today, a baseline is taken on that day
    const b0 = cnt("baselines");
    const st = addEvent(k, bob, "pk", "c", { ev: "start" });
    assert.deepEqual(st.unparked, ["pk"], "start brought the plan back");
    v = planView(k, own, "pk");
    assert.equal(v.parked, undefined, "the plan is in progress again");
    assert.equal(v.estimate, undefined);
    assert.equal(item("c").start, today, "a started one is from today");
    assert.ok(item("a").start >= today, "an unstarted one is not earlier than today");
    assert.equal(cnt("baselines"), b0 + 1, "a baseline is taken");
    const bl = k.db.prepare("select at, why, data from baselines where plan = 'pk' order by id desc limit 1").get();
    assert.equal(bl.at, today);
    // the snapshot is by stage uids (a rename does not lose the baseline)
    const keyOf = new Map(k.db.prepare("select uid, key from items where plan = 'pk'").all().map((r) => [r.uid, r.key]));
    assert.deepEqual(Object.keys(JSON.parse(bl.data)).map((u) => keyOf.get(u)).sort(), ["a", "b", "c", "d", "e"]);
    assert.ok(rows(k, own, "pk").rows.every((r) => r.slip === 0), "slip counts from the real start");
    const up = k.db.prepare("select key, ev, why, actor_user_id a, via, uid from plan_parks where plan = 'pk' order by id desc limit 1").get();
    assert.deepEqual([up.key, up.ev, up.a, up.via], [null, "unpark", "11", "ui"], "an implicit unpark is a record with an author");
    assert.match(up.why, /start c/);
    assert.ok(up.uid);
    // a parked stage in a live plan: it and its dependents have no dates, an independent one is as before
    assert.throws(() => park(k, own, "pk", { why: "stages in progress" }), code("conflict"), "a plan with a stage in progress is not parked");
    const cEnd = item("c").end;
    park(k, bob, "pk", { key: "a", why: "a disk is needed first, there is none" });
    assert.deepEqual(["a", "b", "d", "e"].map((x) => item(x).parked.kind), ["self", "chain", "chain", "chain"]);
    assert.equal(item("a").parked.actor.key, "bob", "anyone who sees the plan parks a stage");
    assert.equal(item("c").end, cEnd, "an independent one is as before");
    assert.equal(planView(k, own, "pk").estimate, 6);
    assert.equal(row("b").start, null);
    assert.deepEqual(hangingView(k, own).rows.map((r) => [r.key, r.kind, r.parked]), [["b", "owner", "chain"]], "a question of a stage parked by the chain hangs");
    assert.ok(item("a").events.some((e) => e.ev === "park" && e.actor?.key === "bob"), "stage journal: who parked it");
    assert.throws(() => unpark(k, own, "pk", {}), code("conflict"), "the plan is not parked");
    assert.throws(() => unpark(k, own, "pk", { key: "b" }), code("conflict"), "b is parked only by the chain");
    const b1 = cnt("baselines");
    unpark(k, own, "pk", { key: "a" });
    assert.ok(["a", "b", "d", "e"].every((x) => item(x).start), "unpark: dates appeared");
    assert.equal(cnt("baselines"), b1 + 1, "the baseline is extended with the returned stages");
    assert.deepEqual(Object.keys(JSON.parse(k.db.prepare("select data from baselines where plan = 'pk' order by id desc limit 1").get().data)).map((u) => keyOf.get(u)).sort(), ["a", "b", "c", "d", "e"]);
    assert.equal(row("a").slip, 0, "a returned one has no slip");
    // a stage with a parked record cannot be removed: the journal refers to it
    addItem(k, own, "pk", { key: "f", track: "A", title: "Extra", dur: 1 });
    park(k, own, "pk", { key: "f", why: "a typo?" });
    assert.throws(() => removeItem(k, own, "pk", "f"), code("conflict"), "rm of a stage with a parked record");
    // transfer: export → import, draft, sync/mirror — by uid, without duplicates
    const x = exportPlan(k, own, "pk", { logs: true });
    assert.equal(x.parks.length, cnt("plan_parks"), "export carries the parked journal");
    park(k, own, "pk", { key: "e", why: "later" });
    const n1 = cnt("plan_parks");
    importPlan(k, own, { name: "pk2", plan: x, events: x.events, logs: x.logs, baselines: x.baselines, parks: x.parks });
    assert.equal(cnt("plan_parks"), n1 + x.parks.length, "import moved the journal");
    assert.equal(planView(k, own, "pk2").items.find((i) => i.key === "f").parked.kind, "self", "the state after import is the same");
    const dr = createDraft(k, own, "pk");
    assert.equal(planView(k, own, dr.name).items.find((i) => i.key === "e").parked.kind, "self", "a draft carries the parked journal");
    const m = newStore("park-mirror.db");
    const fs = async (cur) => syncPlan(k, own, "pk", cur);
    await createMirror(m, "pk", "http://srv", fs);
    const mp = m.db.prepare("select count(*) n from plan_parks where plan = 'pk'").get().n;
    assert.equal(mp, k.db.prepare("select count(*) n from plan_parks where plan = 'pk'").get().n, "the mirror moved the journal");
    assert.equal(planView(m, local, "pk").items.find((i) => i.key === "e").parked.kind, "self");
    unpark(k, own, "pk", { key: "e", why: "got around to it" });
    await refreshMirror(m, "pk", fs);
    await refreshMirror(m, "pk", fs);
    assert.equal(m.db.prepare("select count(*) n from plan_parks where plan = 'pk'").get().n, mp + 1, "the reload has no duplicates");
    assert.equal(JSON.parse(m.db.prepare("select mirror_cursor c from plans where name = 'pk'").get().c).p, k.db.prepare("select max(id) m from plan_parks").get().m, "the parked journal cursor");
    assert.equal(planView(m, local, "pk").items.find((i) => i.key === "e").parked, undefined);
    // publish (upsertPlan): a repeat without duplicates
    const body = (src) => { const e = exportPlan(k, own, src, { logs: true }); return { plan: { uid: e.uid, title: e.title, tracks: e.tracks, items: e.items, removed: e.removed }, events: e.events, logs: e.logs.map(({ at, text, item, mr, who, uid, item_uid }) => ({ at, text, item, mr, who, uid, item_uid })), baselines: e.baselines, closes: e.closes, parks: e.parks }; };
    const srv = newStore("park-srv.db");
    const sOwn = { actor: withActor(srv, { id: "10", email: "own@x.ru", name: "Vlad", roles: [] }), via: "cli" };
    withActor(srv, { id: "11", email: "bob@x.ru", name: "Bob", roles: [] });
    const b = body("pk");
    upsertPlan(srv, sOwn, { name: "pk", ...b });
    const sp = srv.db.prepare("select count(*) n from plan_parks").get().n;
    assert.equal(sp, b.parks.length, "publish moved the journal");
    assert.equal(upsertPlan(srv, sOwn, { name: "pk", ...b }).added, 0, "a repeated publish has no duplicates");
    assert.equal(srv.db.prepare("select count(*) n from plan_parks").get().n, sp);
    // a stage got its dates back not through unpark/start: done of a parked stage, a removed dependency (set, apply) — the baseline is extended, slip from the return
    // (an old snapshot of 09-01: without a new snapshot a dependent would "slip" by dozens of days and hang in late)
    const old = (name) => importPlan(k, own, { name, plan: { title: "Old baseline", tracks: [{ key: "A", title: "Track" }], items: [
        { key: "a", track: "A", title: "First", dur: 2 }, { key: "b", track: "A", title: "Second", dur: 3, waits: ["a"] }] },
        baselines: [{ at: "2026-09-01", why: "old snapshot", data: JSON.stringify({ a: { start: "2026-09-01", end: "2026-09-02" }, b: { start: "2026-09-03", end: "2026-09-07" } }) }] });
    const slipOf = (n, key) => rows(k, own, n).rows.find((r) => r.key === key).slip;
    const late = (n) => hangingView(k, own).rows.filter((r) => r.plan === n && r.kind === "late").map((r) => r.key);
    old("rb1"); park(k, own, "rb1", { key: "a", why: "a disk first" });
    addEvent(k, own, "rb1", "a", { ev: "done", effect: "done without a start" });
    assert.equal(slipOf("rb1", "b"), 0, "done of a parked stage: the dependent has no false slip");
    assert.deepEqual(late("rb1"), [], "done: the dependent is not in late");
    old("rb2"); park(k, own, "rb2", { key: "a", why: "a disk first" });
    patchItem(k, own, "rb2", "b", { waits: null });
    assert.equal(slipOf("rb2", "b"), 0, "set --waits -: the returned one has no false slip");
    assert.deepEqual(late("rb2"), [], "set: not in late");
    old("rb3"); park(k, own, "rb3", { key: "a", why: "a disk first" });
    const st3 = exportPlan(k, own, "rb3", { structure: true });
    const nb3 = cnt("baselines");
    applyStructure(k, own, "rb3", { structure: { ...st3, items: st3.items.map((i) => (i.key === "b" ? { ...i, waits: [] } : i)) }, dry: true });
    assert.equal(cnt("baselines"), nb3, "a dry apply does not write the baseline");
    applyStructure(k, own, "rb3", { structure: { ...st3, items: st3.items.map((i) => (i.key === "b" ? { ...i, waits: [] } : i)) }, dry: false, why: "without the dependency" });
    assert.equal(slipOf("rb3", "b"), 0, "apply without the dependency: the returned one has no false slip");
    // park is one transaction: the check and the write; an empty why for unpark is refused
    assert.throws(() => unpark(k, own, "rb3", { key: "a", why: "" }), code("invalid"), "unpark with an empty why is refused");
}

// gluing libraries into the build file: text unsafe for <script> is refused; real libraries pass
assert.equal(scriptSafe("a = 1; // <!-- no tag"), true);
assert.equal(scriptSafe("x = '</SCRIPT>'"), false, "</script is refused");
assert.equal(scriptSafe("x = '<!--'; y = '<script>'"), false, "<!-- together with <script is refused");
assert.match(renderPage({ title: "t", tracks: [], items: [], today: "2026-11-06" }), new RegExp(`marked v18\\.1\\.3[\\s\\S]*DOMPurify`), "build glues in marked and DOMPurify");
// page language: the gateway's x-acting-user-locale → PLAN_LANG of the page; Russian only for a ru locale, the catalog is glued in
assert.deepEqual(["ru", "ru-RU", "ru_RU", "RU", "en", "de", "", null, "rus", "russian"].map((x) => pageLang(x)), ["ru", "ru", "ru", "ru", "en", "en", "en", "en", "en", "en"], "pageLang: ru locales only");
assert.match(renderPage({ title: "t", tracks: [], items: [], today: "2026-11-06" }, { lang: "ru-RU" }), /<html lang="ru">[\s\S]*PLAN_LANG = "ru"[\s\S]*const PLAN_RU = \{[\s\S]*"waits for a decision": "ждёт решения"/, "lang ru: the page is Russian, the catalog is in it");
assert.match(renderPage({ title: "t", tracks: [], items: [], today: "2026-11-06" }, { lang: "<script>" }), /<html lang="en">[\s\S]*PLAN_LANG = "en"/, "an unknown locale is English, never echoed");
// "Boards" shell routes (ui/route.mjs): /boards, /b/<board address> — the address strictly by segments, filters only well-formed
{
    const { shellRoute, hangingWhoOf, zoomOf, collapseOf, collapseParam, COLLAPSE_MAX, slipWorkDays } = await import("../src/ui/route.mjs");
    const r = (p, q = "") => shellRoute(p, new URLSearchParams(q), { vias: [], events: [], kinds: [] });
    assert.deepEqual(r("/boards"), { title: "Boards", live: "/api/boards" }, "boards: the list");
    assert.deepEqual(r("/boards/"), { title: "Boards", live: "/api/boards" }, "boards: a trailing slash");
    assert.deepEqual(r("/b/team/main"), { title: "Board", live: "/api/boards/view?board=team%2Fmain" }, "board: an address with a slash");
    assert.deepEqual(r("/b/main/"), { title: "Board", live: "/api/boards/view?board=main" }, "board: one segment (the root space)");
    assert.equal(r("/b/root/a/b/c/d/e/f/g").live, "/api/boards/view?board=root%2Fa%2Fb%2Fc%2Fd%2Fe%2Ff%2Fg", "board: 8 segments");
    assert.equal(r("/b/team/main", "q=a b&assignee=me&label=bug fix&overdue=1&junk=x").live, "/api/boards/view?board=team%2Fmain&q=a+b&assignee=me&label=bug+fix&overdue=1", "board: filters");
    assert.equal(r("/b/team/main", "assignee=<x>&label=a,b&overdue=yes&q=" + "x".repeat(201)).live, "/api/boards/view?board=team%2Fmain", "board: malformed filters are dropped");
    for (const p of ["/b/", "/b/a/b/c/d/e/f/g/h/i", "/b/..", "/b/team/../x", "/b/team//main", "/b/Team/main", "/b/team%2Fmain", "/b/team/ma.in", "/b/team/%2e%2e", `/b/${"a".repeat(41)}`, "/b/a?b"])
        assert.deepEqual(r(p).error?.[0], "invalid", `board: ${p} is refused`);
    assert.equal(r("/boards/x"), null, "boards: no such page"); assert.equal(r("/b"), null, "board: no address — no such page");
    // the first page is "For me"; the full Hanging stays at /hanging
    for (const p of ["", "/"]) assert.deepEqual(r(p), { title: "For me", live: "/api/for-me" }, `root ${JSON.stringify(p)}: For me`);
    for (const p of ["/hanging", "/hanging/"]) assert.deepEqual(r(p), { title: "Hanging", live: "/api/hanging" }, `${p}: Hanging`);
    // Hanging ?who=<person key>: the page's own filter — the view address does not change; hangingWhoOf takes only a well-formed key
    assert.deepEqual(r("/hanging", "who=ann"), { title: "Hanging", live: "/api/hanging" }, "hanging ?who= does not go to the server");
    assert.deepEqual(["ann", "ann.bot", "a_b-c~1"].map((w) => hangingWhoOf(new URLSearchParams({ who: w }))), ["ann", "ann.bot", "a_b-c~1"], "hangingWhoOf: well-formed keys");
    for (const w of ["", "<img src=x onerror=alert(1)>", "a b", "a/b", "a,b", "x".repeat(65), "ann\n"]) assert.equal(hangingWhoOf(new URLSearchParams({ who: w })), null, `hangingWhoOf: ${JSON.stringify(w)} is dropped`);
    assert.equal(hangingWhoOf(new URLSearchParams("")), null, "hangingWhoOf: no parameter");
    assert.equal(r("/me"), null, "no /me alias: the root is the page");
    // Gantt ?zoom=day|week|month: the page's own setting — the view address does not change; zoomOf takes only a known level
    assert.deepEqual(r("/p/x", "zoom=week"), { title: "Plan", live: "/api/plans/x" }, "plan ?zoom= does not go to the server");
    assert.deepEqual(r("/all", "zoom=month"), { title: "All plans", live: "/api/all" }, "all ?zoom= does not go to the server");
    assert.deepEqual(["day", "week", "month"].map((z) => zoomOf(new URLSearchParams({ zoom: z }))), ["day", "week", "month"], "zoomOf: known levels");
    for (const z of ["", "bogus", "Day", "week ", "year", "<img src=x onerror=alert(1)>", "toString", "__proto__"]) assert.equal(zoomOf(new URLSearchParams({ zoom: z })), null, `zoomOf: ${JSON.stringify(z)} is dropped`);
    assert.equal(zoomOf(new URLSearchParams("")), null, "zoomOf: no parameter");
    // "All plans" ?collapse=*|a,b: the page's own setting — the view address does not change; collapseOf takes * or well-formed plan names
    assert.deepEqual(r("/all", "collapse=*"), { title: "All plans", live: "/api/all" }, "all ?collapse= does not go to the server");
    const co = (v) => collapseOf(new URLSearchParams({ collapse: v }));
    assert.equal(co("*"), "*", "collapseOf: * — every plan");
    assert.deepEqual(co("core,web"), ["core", "web"], "collapseOf: names");
    assert.deepEqual(co(" core , core,web.2,"), ["core", "web.2"], "collapseOf: spaces, repeats and empty names are dropped");
    assert.deepEqual(co("core,<img src=x onerror=alert(1)>,a/b,.x"), ["core"], "collapseOf: malformed names are dropped");
    for (const v of ["", ",", "**", "<img src=x onerror=alert(1)>", "a b"]) assert.equal(co(v), null, `collapseOf: ${JSON.stringify(v)} — nothing`);
    assert.equal(collapseOf(new URLSearchParams("")), null, "collapseOf: no parameter");
    assert.equal(co(Array.from({ length: COLLAPSE_MAX + 5 }, (_, i) => `p${i}`).join(",")).length, COLLAPSE_MAX, "collapseOf: at most COLLAPSE_MAX names");
    assert.equal(collapseParam(new Set(), ["a", "b"]), null, "collapseParam: nothing collapsed — no parameter");
    assert.equal(collapseParam(new Set(["b", "a"]), ["a", "b"]), "*", "collapseParam: every plan — *");
    assert.equal(collapseParam(new Set(["c", "a", "gone"]), ["a", "b", "c"]), "a,c", "collapseParam: in canvas order, plans not on the canvas dropped");
    // slipWorkDays: a forecast end against a baseline end in working days (2026-12-12 is a Saturday, 2026-12-25 — an extra day off)
    {
        const d = (s) => new Date(`${s}T00:00:00Z`), off = (x) => [0, 6].includes(x.getUTCDay()) || x.toISOString().slice(0, 10) === "2026-12-25";
        const sl = (e, be) => slipWorkDays(e && d(e), be && d(be), off);
        assert.equal(sl("2026-12-13", "2026-12-12"), 0, "slipWorkDays: Sun against Sat — no shift");
        assert.equal(sl("2026-12-14", "2026-12-12"), 1, "slipWorkDays: Mon against Sat — +1");
        assert.equal(sl("2026-12-12", "2026-12-14"), -1, "slipWorkDays: Sat against Mon — −1");
        assert.equal(sl("2026-12-12", "2026-12-13"), 0, "slipWorkDays: Sat against Sun — no shift");
        assert.equal(sl("2026-12-14", "2026-12-11"), 1, "slipWorkDays: Mon against Fri — +1");
        assert.equal(sl("2026-12-11", "2026-12-14"), -1, "slipWorkDays: Fri against Mon — −1");
        assert.equal(sl("2026-12-18", "2026-12-14"), 4, "slipWorkDays: Fri against Mon of the same week — +4");
        assert.equal(sl("2026-12-28", "2026-12-24"), 1, "slipWorkDays: over a weekend and an extra day off — +1");
        assert.equal(sl("2026-12-14", "2026-12-14"), 0, "slipWorkDays: on the baseline");
        assert.equal(sl("2026-12-14", null), 0, "slipWorkDays: no baseline — 0");
        assert.equal(sl(null, "2026-12-14"), 0, "slipWorkDays: no forecast — 0");
    }
}
assert.ok(VENDOR.mermaid.startsWith("mermaid-"));
// ── identity: entity uids, rename, removal as a mark, transfer with uids ──
{
    const s2 = newStore("id.db");
    const UU = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    initPlan(s2, local, { name: "ip", title: "Identity", inbox: true });
    upsertTrack(s2, local, "ip", { key: "T", title: "Track" });
    addItem(s2, local, "ip", { key: "a", track: "T", title: "First", dur: 2 });
    addItem(s2, local, "ip", { key: "b", track: "T", title: "Second", dur: 1, waits: ["a"] });
    patchPlan(s2, local, "ip", { goal: "b" });
    addEvent(s2, local, "ip", "a", { ev: "start", at: "2026-11-02" });
    rebaseline(s2, local, "ip", { why: "baseline" });
    addEvent(s2, local, "ip", "a", { ev: "shift", days: 2, why: "takes longer" });
    addLog(s2, local, "ip", { text: "to the first", item: "a" });
    const p0 = exportPlan(s2, local, "ip");
    assert.ok(UU.test(p0.uid) && p0.items.every((i) => UU.test(i.uid)) && p0.tracks.every((t) => UU.test(t.uid)), "uids on the plan, stages, tracks");
    const slip0 = rows(s2, local, "ip").rows.map((r) => [r.key, r.slip]);
    // rename: the same uid, the journal by uid, the old name is an alias
    const rn = renamePlan(s2, local, "ip", "ip2");
    assert.deepEqual([rn.from, rn.name, rn.uid], ["ip", "ip2", p0.uid]);
    assert.equal(itemView(s2, local, "ip2", "a").item.status, "progress", "the journal follows the plan after rename");
    assert.equal(resolvePlan(s2, local, "ip").name, "ip2", "the old name is an alias");
    assert.equal(resolvePlan(s2, local, p0.uid).name, "ip2", "a uuid is an address");
    assert.throws(() => renamePlan(s2, local, "ip2", p0.uid), code("invalid"), "a name in uuid form is refused");
    assert.throws(() => initPlan(s2, local, { name: "0b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c", title: "x" }), code("invalid"), "init with a name in uuid form is refused");
    // rekey: the journal, "waits", the goal and the baseline (slip) follow the uid; the old key is an alias
    const rk = rekeyItem(s2, local, "ip2", "a", "aa");
    assert.equal(rk.uid, p0.items.find((i) => i.key === "a").uid);
    assert.deepEqual(rows(s2, local, "ip2").rows.map((r) => [r.key, r.slip]), slip0.map(([k, v]) => [k === "a" ? "aa" : k, v]), "slip kept after rekey");
    assert.deepEqual(exportPlan(s2, local, "ip2").items.find((i) => i.key === "b").waits, ["aa"], "\"waits\" has the new key");
    assert.equal(itemView(s2, local, "ip2", "a").key, "aa", "the old key leads to the stage");
    assert.equal(planView(s2, local, "ip2").items.find((i) => i.key === "aa").events.some((e) => e.ev === "log"), true, "the log entry follows the stage");
    assert.throws(() => rekeyItem(s2, local, "ip2", "aa", "b"), code("conflict"), "the key is taken");
    assert.throws(() => rekeyItem(s2, local, "ip2", "aa", "1b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c"), code("invalid"), "a key in uuid form is refused");
    assert.throws(() => addItem(s2, local, "ip2", { key: "2b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c", track: "T", title: "x", dur: 1 }), code("invalid"), "add with a key in uuid form is refused");
    // the key is taken again: the alias is dropped, the old stage's history does not stick to the new one
    addItem(s2, local, "ip2", { key: "a", track: "T", title: "New a", dur: 1 });
    assert.equal(itemView(s2, local, "ip2", "a").item.title, "New a", "the current key beats an alias");
    assert.equal(itemView(s2, local, "ip2", "a").events.length, 0, "the new a has no journal");
    removeItem(s2, local, "ip2", "a");
    assert.throws(() => itemView(s2, local, "ip2", "a"), code("not_found"), "the alias is dropped when the key is taken again");
    // removal is a mark: the removed one's log entry stays (feed, Done) with its last key; the key can be taken again
    addItem(s2, local, "ip2", { key: "x", track: "T", title: "To remove", dur: 1 });
    addLog(s2, local, "ip2", { text: "to the removed one", item: "x" });
    removeItem(s2, local, "ip2", "x");
    assert.equal(planView(s2, local, "ip2").items.some((i) => i.key === "x"), false, "a removed one is outside the Gantt");
    assert.equal(feedView(s2, local, { plan: "ip2" }).rows.find((r) => r.text === "to the removed one").key, "x", "the feed has the last key");
    addItem(s2, local, "ip2", { key: "x", track: "T", title: "New x", dur: 1 });
    assert.equal(planView(s2, local, "ip2").items.find((i) => i.key === "x").events.length, 0, "the removed one's log entry did not stick to the new x");
    assert.equal(s2.db.prepare("select count(*) n from items where plan = 'ip2' and removed_key = 'x'").get().n, 1, "the removed x is a row with a mark");
    // apply by uid: a changed key is a rename, the journal stays in place
    const st = exportPlan(s2, local, "ip2", { structure: true });
    st.items = st.items.map((i) => (i.key === "aa" ? { ...i, key: "a1" } : i));
    const dry = applyStructure(s2, local, "ip2", { structure: st, dry: true });
    assert.deepEqual([dry.renamed, dry.added, dry.toRm, dry.toDrop], [[{ from: "aa", to: "a1" }], [], [], []], "apply sees a rename, not \"remove + add\"");
    applyStructure(s2, local, "ip2", { structure: st, dry: false });
    assert.equal(itemView(s2, local, "ip2", "a1").item.status, "progress", "the journal follows the stage after an apply rename");
    assert.equal(itemView(s2, local, "ip2", "aa").key, "a1", "the key before apply is an alias");
    // a structure without uids (an old export file) matches by key
    const st1 = exportPlan(s2, local, "ip2", { structure: true });
    const old = { ...st1, items: st1.items.map(({ uid, ...i }) => i), tracks: st1.tracks.map(({ uid, ...t }) => t) };
    assert.deepEqual(applyStructure(s2, local, "ip2", { structure: old, dry: true }).changed, [], "without uids: matching by key");
    // a draft: its own uids + draft_of_uid; rekey in the draft → diff is a rename, apply renames the source, history is intact
    const dr = createDraft(s2, local, "ip2");
    assert.notEqual(exportPlan(s2, local, dr.name).uid, p0.uid, "a draft has its own uid");
    rekeyItem(s2, local, dr.name, "a1", "a2");
    assert.deepEqual(draftDiff(s2, local, dr.name).renamed, [{ from: "a1", to: "a2" }], "draft diff: a rename");
    const evs0 = s2.db.prepare("select count(*) n from events where plan_uid = ?").get(p0.uid).n;
    applyDraft(s2, local, dr.name, {});
    assert.equal(itemView(s2, local, "ip2", "a2").item.status, "progress", "applying the draft renamed it, the source journal is intact");
    assert.equal(s2.db.prepare("select count(*) n from events where plan_uid = ?").get(p0.uid).n, evs0, "the source has as many events");
    // addressing by uid: a stage, a journal record
    const evu = s2.db.prepare("select uid from events where plan_uid = ? order by id limit 1").get(p0.uid).uid;
    assert.deepEqual([resolveAny(s2, local, evu).kind, resolveAny(s2, local, evu).key], ["event", "a2"]);
    assert.equal(resolveAny(s2, local, "ip/a2").plan, "ip2", "plan/key by the old plan name");
    assert.equal(resolveAny(s2, local, rk.uid).key, "a2");
    // track and person
    rekeyTrack(s2, local, "ip2", "T", "TT");
    assert.equal(exportPlan(s2, local, "ip2").items.every((i) => i.track === "TT"), true, "stages are on the new track key");
    upsertPerson(s2, local, { key: "ann", name: "Anya" });
    patchItem(s2, local, "ip2", "b", { who: "ann" });
    addLog(s2, local, "ip2", { text: "with an assignee", who: "ann" });
    const own7 = { actor: withActor(s2, { id: "7", email: "own7@x.ru" }), via: "agent" };
    withAgent(s2, own7, "bot");
    addLog(s2, own7, "ip2", { text: "by agent own7" });
    rekeyPerson(s2, local, "ann", "anna");
    assert.equal(exportPlan(s2, local, "ip2").items.find((i) => i.key === "b").who, "anna", "the assignee has the new key");
    assert.equal(doneView(s2, local, { since: "2000-01-01", plan: "ip2" }).rows.find((r) => r.title === "with an assignee").who, "anna", "the log entry has the assignee's new key");
    s2.db.prepare("insert into people (key, name, sort, uid, kind, owner_key) values ('legacy7', 'Legacy', 99, '5b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c', 'agent', 'own7')").run();
    rekeyPerson(s2, local, "own7", "o7");
    assert.deepEqual({ ...s2.db.prepare("select key, owner_key from people where uid = '5b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c'").get() }, { key: "legacy7", owner_key: "o7" }, "an agent without the owner prefix keeps its key, the owner is new");
    const byAgent = doneView(s2, local, { since: "2000-01-01", plan: "ip2" }).rows.find((r) => r.title === "by agent own7").actor;
    assert.deepEqual([byAgent.key, byAgent.owner_key], ["o7.bot", "o7"], "the agent follows its owner, the journal is read by the old key");
    assert.equal(feedView(s2, local, { actor: "o7" }).rows.some((r) => r.text === "by agent own7"), true, "the feed by owner also has the agent's records under the old key");
    assert.throws(() => upsertPerson(s2, local, { key: "3b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c", name: "x" }), code("invalid"), "a person with a key in uuid form is refused");
    // publish: the plan and stages keep the uid; a repeat after a rename on the server finds the plan by uid
    const srv = newStore("idsrv.db");
    const who = { actor: withActor(srv, { id: "9", email: "pub@x.ru" }), via: "cli" };
    patchPlan(s2, local, "ip2", { milestone: "b" });   // the copy's milestone: the publish below goes with the old goal field
    const ex = exportPlan(s2, local, "ip2", { logs: true });
    srv.people.add("anna"); srv.db.prepare("insert into people (key, name, sort, uid) values ('anna', 'Anya', 9, '4b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c')").run();
    const body = { plan: { uid: ex.uid, title: ex.title, goal: ex.goal, tracks: ex.tracks, items: ex.items, removed: ex.removed }, events: ex.events, logs: ex.logs.map(({ at, text, item, mr, who: w, uid, item_uid }) => ({ at, text, item, mr, who: w, uid, item_uid })), baselines: ex.baselines };
    assert.equal(upsertPlan(srv, who, { name: "ip2", ...body }).created, true);
    assert.equal(exportPlan(srv, who, "ip2").uid, ex.uid, "the plan uid is the same on the server");
    assert.deepEqual(exportPlan(srv, who, "ip2").items.map((i) => i.uid), ex.items.map((i) => i.uid), "stage uids are the same");
    assert.deepEqual(rows(srv, who, "ip2").rows.map((r) => r.slip), rows(s2, local, "ip2").rows.map((r) => r.slip), "slip on the server is as in the copy");
    renamePlan(srv, who, "ip2", "ip3");
    const again = upsertPlan(srv, who, { name: "ip2", ...body });
    assert.deepEqual([again.created, again.name, again.added], [false, "ip3", 0], "a repeated publish is by uid, under the current name");
    // publish with the old goal field: the server sets milestone to the same value (both columns), the view gives both fields
    assert.deepEqual({ ...srv.db.prepare("select goal, milestone from plans where name = 'ip3'").get() }, { goal: "b", milestone: "b" }, "publish with the old goal: milestone in both columns");
    assert.deepEqual([planView(srv, who, "ip3").milestone.key, planView(srv, who, "ip3").goal.key], ["b", "b"], "publish: milestone and goal in the view are one");
    // mirror: the server's uid; a stage rename on the server keeps the uid, the copy's journal follows it
    const mir = newStore("idmir.db");
    mir.people.add("anna"); mir.db.prepare("insert into people (key, name, sort, uid) values ('anna', 'Anya', 1, '5b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c')").run();
    const fs = (cur) => syncPlan(srv, who, "ip3", cur);
    await createMirror(mir, "ip3", "http://srv", async (c) => fs(c));
    assert.equal(exportPlan(mir, local, "ip3").uid, ex.uid, "the mirror has the server's uid");
    assert.equal(exportPlan(mir, local, "ip3", { structure: true }).milestone, "b", "mirror: the milestone goes into the copy's milestone");
    rekeyItem(srv, who, "ip3", "a2", "a3");
    await refreshMirror(mir, "ip3", async (c) => fs(c));
    assert.equal(itemView(mir, local, "ip3", "a3").item.status, "progress", "mirror: a stage renamed on the server keeps the uid, the journal follows it");
    assert.equal(itemView(mir, local, "ip3", "a3").item.uid, rk.uid);
}
// the server's name directory: a new name is current, the old one an alias; a slug the server gave to another entity is dropped
{
    const sn = newStore("names.db");
    const U1 = "6b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c", U2 = "7b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c", I1 = "8b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c";
    observeNames(sn, "http://srv", [{ kind: "plan", slug: "h", uid: U1 }, { kind: "item", slug: "t1", scope: U1, uid: I1 }]);
    observeNames(sn, "http://srv", [{ kind: "plan", slug: "h2", uid: U1 }, { kind: "item", slug: "t2", scope: U1, uid: I1 }]);
    assert.deepEqual(lookupName(sn, "h/t1", "http://srv"), { kind: "item", plan: "h2", key: "t2", uid: I1, place: "http://srv", by: "alias" }, "old names of the plan and stage lead to the current ones");
    assert.equal(lookupName(sn, I1).key, "t2", "a stage uuid via the directory");
    observeNames(sn, "http://srv", [{ kind: "plan", slug: "h", uid: U2 }]);
    assert.equal(lookupName(sn, "h", "http://srv").uid, U2, "a slug taken by another entity: the old alias is dropped");
    assert.equal(lookupName(sn, "h2", "http://other"), null, "another place is not this one");
}
// ── fix round 1: a writer's race with rekey, parked by uid, a draft rename, a journal without a plan uid, rekey of a track and a person ──
{
    // two stores on one base: the same url (pgDb creates a new base on every call)
    const path = pgDb("race.db");
    const s1 = openStore(path), s2 = openStore(path);
    // waiting on a record busy at the neighbour: lock_timeout (waits for the writer's advisory lock)
    s2.db.exec("set lock_timeout = '100ms'");
    initPlan(s1, local, { name: "rc", title: "Race" });
    upsertTrack(s1, local, "rc", { key: "T", title: "Track" });
    addItem(s1, local, "rc", { key: "a", track: "T", title: "A", dur: 1 });
    addItem(s1, local, "rc", { key: "b", track: "T", title: "B", dur: 1 });
    // between reading the plan and writing, a neighbour (another connection) swaps keys: a ↔ b. The write holds the lock, the neighbour waits and gives up,
    // the write goes to the stage that was read
    const swap = () => { try { rekeyItem(s2, local, "rc", "a", "tmp"); rekeyItem(s2, local, "rc", "b", "a"); rekeyItem(s2, local, "rc", "tmp", "b"); return "swapped"; } catch (e) { return /locked|busy|lock timeout/i.test(e.message) ? "blocked" : e.message; } };
    const uA = exportPlan(s1, local, "rc").items.find((i) => i.key === "a").uid;
    let raced = null;
    s1.afterRead = () => { if (raced == null) raced = swap(); };
    addEvent(s1, local, "rc", "a", { ev: "start" });
    s1.afterRead = null;
    assert.equal(raced, "blocked", "the neighbour did not get in between the read and the write");
    assert.equal(s1.db.prepare("select item_uid u from events where plan_uid = (select uid from plans where name = 'rc')").get().u, uA, "the event goes to the stage that was read");
    raced = null;
    s1.afterRead = () => { if (raced == null) raced = swap(); };
    patchItem(s1, local, "rc", "b", { title: "B2" });
    s1.afterRead = null;
    assert.equal(raced, "blocked");
    assert.equal(exportPlan(s1, local, "rc").items.find((i) => i.key === "b").title, "B2", "the edit is not 0 rows");
    raced = null;
    s1.afterRead = () => { if (raced == null) raced = (() => { try { rekeyItem(s2, local, "rc", "b", "b9"); return "renamed"; } catch (e) { return /locked|busy|lock timeout/i.test(e.message) ? "blocked" : e.message; } })(); };
    removeItem(s1, local, "rc", "b");
    s1.afterRead = null;
    assert.equal(raced, "blocked");
    assert.equal(exportPlan(s1, local, "rc").items.some((i) => i.key === "b" || i.key === "b9"), false, "the stage that was read is removed");
    // parked is by the stage and plan uids: rekey and rename do not lose it
    addItem(s1, local, "rc", { key: "p", track: "T", title: "Postponed", dur: 2 });
    park(s1, local, "rc", { key: "p", why: "later" });
    rekeyItem(s1, local, "rc", "p", "p2");
    renamePlan(s1, local, "rc", "rc2");
    assert.equal(planView(s1, local, "rc2").items.find((i) => i.key === "p2").parked?.kind, "self", "rekey + rename: parked stays in place");
    unpark(s1, local, "rc2", { key: "p" }); // the old key is an alias
    assert.equal(planView(s1, local, "rc2").items.find((i) => i.key === "p2").parked, undefined, "unpark by the old key");
    // a draft rename: a name in uuid form or without ~ is refused
    const dr = createDraft(s1, local, "rc2");
    assert.throws(() => renamePlan(s1, local, dr.name, "9b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c"), code("invalid"), "draft: a name in uuid form");
    assert.throws(() => renamePlan(s1, local, dr.name, "plain"), code("invalid"), "draft: a name without ~");
    assert.equal(renamePlan(s1, local, dr.name, "rc2~me~x").name, "rc2~me~x");
    // a journal without a plan uid: a loud refusal, not a record with plan_uid null
    const raw = (fn) => { try { fn(); return "written"; } catch (e) { return e.message; } };
    // a plan without a uid is created by a direct write: plans.uid is nullable, the core gives the refusal
    const before = s1.db.prepare("select count(*) n from logs where plan_uid is null").get().n;
    s1.db.prepare("insert into plans (name, title, created_at, inbox) values ('nouid', 'without uid', 'x', 1)").run();
    assert.match(raw(() => addLog(s1, local, "nouid", { text: "into nowhere" })), /plan uid not found/, "a write into a plan without a uid is refused");
    assert.equal(s1.db.prepare("select count(*) n from logs where plan_uid is null").get().n, before, "no row with plan_uid null");
    // rekey of a track rewrites removed stages too; rekey of a person only own plans (not a mirror, not a published copy)
    addItem(s1, local, "rc2", { key: "z", track: "T", title: "to remove", dur: 1 });
    removeItem(s1, local, "rc2", "z");
    rekeyTrack(s1, local, "rc2", "T", "T2");
    assert.equal(s1.db.prepare("select track from items where plan = 'rc2' and removed_key = 'z'").get().track, "T2", "a removed one is on the new track key");
    upsertPerson(s1, local, { key: "eve", name: "Eve" });
    patchItem(s1, local, "rc2", "a", { who: "eve" });
    s1.db.prepare("insert into plans (name, title, created_at, uid, mirror_of) values ('mz', 'mirror', 'x', 'ab6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c', 'http://srv')").run();
    s1.db.prepare("insert into tracks (plan, key, title, sort, uid) values ('mz', 'T', 'T', 1, 'bb6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c')").run();
    s1.db.prepare("insert into items (plan, key, track, title, dur, sort, who, uid) values ('mz', 'm', 'T', 'M', 1, 1, 'eve', 'cb6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c')").run();
    rekeyPerson(s1, local, "eve", "eva");
    assert.equal(s1.db.prepare("select who from items where plan = 'rc2' and key = 'a'").get().who, "eva", "an own plan gets the new key");
    assert.equal(s1.db.prepare("select who from items where plan = 'mz'").get().who, "eve", "mirror: the server's assignee is untouched");
}
// ── structure links by uid: "waits" (both ends), MR, track, assignee, days off are by uid; the text is a derived address ──
{
    const s3 = newStore("refs.db");
    initPlan(s3, local, { name: "r", title: "Links" });
    upsertTrack(s3, local, "r", { key: "T", title: "Track" });
    upsertPerson(s3, local, { key: "zoe", name: "Zoe" });
    addItem(s3, local, "r", { key: "a", track: "T", title: "A", dur: 1, mr: ["x!1"] });
    addItem(s3, local, "r", { key: "b", track: "T", title: "B", dur: 1, waits: ["a"], who: "zoe" });
    setOff(s3, local, { from: "2026-12-01", who: "zoe" });
    const e0 = exportPlan(s3, local, "r");
    const uA = e0.items.find((i) => i.key === "a").uid, uB = e0.items.find((i) => i.key === "b").uid, uT = e0.tracks[0].uid;
    const uZ = s3.db.prepare("select uid from people where key = 'zoe'").get().uid;
    const refs = () => ({ w: { ...s3.db.prepare("select plan, key, waits, item_uid, waits_uid from waits").get() }, m: { ...s3.db.prepare("select plan, key, mr, item_uid from item_mr").get() },
        i: { ...s3.db.prepare("select track, track_uid, who, who_uid from items where uid = ?").get(uB) }, o: { ...s3.db.prepare("select person, person_uid from people_off").get() } });
    assert.deepEqual(refs(), { w: { plan: "r", key: "b", waits: "a", item_uid: uB, waits_uid: uA }, m: { plan: "r", key: "a", mr: "x!1", item_uid: uA },
        i: { track: "T", track_uid: uT, who: "zoe", who_uid: uZ }, o: { person: "zoe", person_uid: uZ } }, "links are written with uids, the text comes from the uid");
    assert.deepEqual(checkPlan(s3, local, "r").errors, [], "check is clean");
    // export carries the link uids additively
    const eb = exportPlan(s3, local, "r", { structure: true }).items.find((i) => i.key === "b");
    assert.deepEqual([eb.track_uid, eb.who_uid, eb.waits_uid], [uT, uZ, { a: uA }], "export: track_uid, who_uid, waits_uid { target: uid }");
    // rekey/rename change only the address: link uids are the same, derived keys are new
    rekeyItem(s3, local, "r", "a", "a2"); rekeyItem(s3, local, "r", "b", "b2"); rekeyTrack(s3, local, "r", "T", "T2"); rekeyPerson(s3, local, "zoe", "zo");
    assert.deepEqual(checkPlan(s3, local, "r").errors, [], "check after rekey (before rename) is clean");
    assert.deepEqual([refs().w.key, refs().w.waits, refs().m.key], ["b2", "a2", "a2"], "rekey: the \"waits\" and MR addresses come from the uid");
    renamePlan(s3, local, "r", "r2");
    assert.deepEqual(refs(), { w: { plan: "r2", key: "b2", waits: "a2", item_uid: uB, waits_uid: uA }, m: { plan: "r2", key: "a2", mr: "x!1", item_uid: uA },
        i: { track: "T2", track_uid: uT, who: "zo", who_uid: uZ }, o: { person: "zo", person_uid: uZ } }, "rekey/rename: link uids are the same, addresses are derived");
    assert.deepEqual(checkPlan(s3, local, "r2").errors, [], "check after rekey/rename is clean");
    assert.deepEqual(offList(s3, local, { who: "zo" }).personal.map((o) => o.day), ["2026-12-01"], "the day off follows the person");
    // a uid ⇔ key mismatch is a loud check error; the views read the uid
    s3.db.prepare("update waits set waits = 'zz' where item_uid = ?").run(uB);
    s3.db.prepare("update items set track = 'X' where uid = ?").run(uB);
    s3.db.prepare("update item_mr set key = 'b2' where item_uid = ?").run(uA);
    upsertPerson(s3, local, { key: "q", name: "Kew" });
    s3.db.prepare("update people_off set person = 'q' where person_uid = ?").run(uZ);
    const errs = checkPlan(s3, local, "r2").errors;
    for (const what of ["«waits» b2 → zz: by uid — b2 → a2", "track of stage b2 (X): by uid — r2:T2", "MR b2 x!1: by uid — r2/a2", "day off q 2026-12-01: by uid — zo"])
        assert.ok(errs.some((e) => e.includes(what)), `check catches the mismatch: ${what} (got: ${errs.join(" | ")})`);
    const vb = planView(s3, local, "r2").items.find((i) => i.key === "b2");
    assert.deepEqual([vb.waits, vb.track], [["a2"], "T2"], "the views go by uid, not by the spoiled text");
    s3.db.prepare("update items set who_uid = null where uid = ?").run(uB);
    assert.ok(checkPlan(s3, local, "r2").errors.some((e) => e.includes("assignee of stage b2 (zo): no uid")), "an own plan's assignee without a uid is an error");
    s3.db.prepare("update waits set waits = 'a2' where item_uid = ?").run(uB); s3.db.prepare("update items set track = 'T2', who_uid = ? where uid = ?").run(uZ, uB);
    s3.db.prepare("update item_mr set key = 'a2' where item_uid = ?").run(uA); s3.db.prepare("update people_off set person = 'zo' where person_uid = ?").run(uZ);
    assert.deepEqual(checkPlan(s3, local, "r2").errors, [], "fixed: check is clean");
    // apply: swapping keys a2 ↔ b2 in the file — the "waits" link follows the target uid (by key, b2 would wait for itself)
    const st = exportPlan(s3, local, "r2", { structure: true });
    const sw = { ...st, items: st.items.map((i) => ({ ...i, key: i.key === "a2" ? "b2" : "a2" })) };
    const dsw = applyStructure(s3, local, "r2", { structure: sw, dry: true });
    assert.deepEqual([dsw.renamed.length, dsw.changed, dsw.added, dsw.toRm], [2, [], [], []], "a key swap is two renames, the links are the same");
    applyStructure(s3, local, "r2", { structure: sw, dry: false });
    assert.deepEqual({ ...s3.db.prepare("select key, waits, item_uid, waits_uid from waits").get() }, { key: "a2", waits: "b2", item_uid: uB, waits_uid: uA }, "after the swap: the same link by uid, new addresses");
    assert.deepEqual(checkPlan(s3, local, "r2").errors, []);
    // a link key edited by hand beats a stale uid: waits_uid { b2: uA } stayed, waits points to the new stage c
    addItem(s3, local, "r2", { key: "c", track: "T2", title: "C", dur: 1 });
    const st2 = exportPlan(s3, local, "r2", { structure: true });
    const ed = { ...st2, items: st2.items.map((i) => (i.key === "a2" ? { ...i, waits: ["c"] } : i)) };
    assert.deepEqual(applyStructure(s3, local, "r2", { structure: ed, dry: true }).changed, ["a2"], "a hand edit of waits is a change, the uid does not override it");
    applyStructure(s3, local, "r2", { structure: ed, dry: false });
    assert.deepEqual(exportPlan(s3, local, "r2").items.find((i) => i.key === "a2").waits, ["c"]);
    // an old export file without link uids (and without entity uids) goes by keys
    const st3 = exportPlan(s3, local, "r2", { structure: true });
    const bare = { ...st3, tracks: st3.tracks.map(({ uid, ...t }) => t), items: st3.items.map(({ uid, track_uid, who_uid, waits_uid, ...i }) => i) };
    assert.deepEqual(applyStructure(s3, local, "r2", { structure: bare, dry: true }).changed, [], "without link uids: by keys, no difference");
    // importing an old export (without link uids) into a new base: links by keys, with uids; check is clean
    const full = exportPlan(s3, local, "r2", { logs: true });
    const s4 = newStore("refs-import.db");
    upsertPerson(s4, local, { key: "zo", name: "Zoe" });
    importPlan(s4, local, { name: "ri", plan: { ...full, items: full.items.map(({ track_uid, who_uid, waits_uid, ...i }) => i), removed: (full.removed ?? []).map(({ track_uid, ...r }) => r) } });
    assert.equal(s4.db.prepare("select count(*) n from waits where item_uid is null or waits_uid is null").get().n, 0, "import without link uids: \"waits\" has uids");
    assert.deepEqual(checkPlan(s4, local, "ri").errors, [], "import of an old export: check is clean");
    assert.equal(s4.db.prepare("select who_uid from items where plan = 'ri' and key = 'a2'").get().who_uid, s4.db.prepare("select uid from people where key = 'zo'").get().uid, "the assignee is this base's person by key");
    // a draft: rekey of the target in the draft — diff sees a rename, apply keeps the source link by the same uid
    const dr = createDraft(s3, local, "r2");
    rekeyItem(s3, local, dr.name, "c", "c9");
    assert.deepEqual(draftDiff(s3, local, dr.name).renamed, [{ from: "c", to: "c9" }], "draft diff: the target is renamed");
    const uC = exportPlan(s3, local, "r2").items.find((i) => i.key === "c").uid;
    applyDraft(s3, local, dr.name, {});
    assert.deepEqual({ ...s3.db.prepare("select key, waits, waits_uid from waits where item_uid = ?").get(uB) }, { key: "a2", waits: "c9", waits_uid: uC }, "draft apply: the target renamed, the link uid is the same");
    assert.deepEqual(checkPlan(s3, local, "r2").errors, []);
    // the target was removed from the input and another stage took its key in the input: refused "waits for the removed", not a silent move of the link to another stage
    const st4 = exportPlan(s3, local, "r2", { structure: true });
    const taken = { ...st4, items: st4.items.filter((i) => i.key !== "c9").map((i) => (i.key === "b2" ? { ...i, key: "c9" } : i)) };
    assert.throws(() => applyStructure(s3, local, "r2", { structure: taken, dry: true }), (e) => e.code === "invalid" && /a2: waits for the removed c9 \(uid /.test(e.message), "waits for the removed: refused");
    // a link key fixed to another one is an edit, not a refusal
    const fixed = { ...taken, items: taken.items.map((i) => (i.key === "a2" ? { ...i, waits: [] } : i)) };
    assert.equal(applyStructure(s3, local, "r2", { structure: fixed, dry: true }).applied, false, "without a link to the removed target the dry run passes");
    // a mirror after rekey on the server: the copy's links are by the server's uid, the addresses are new
    const srv = newStore("refs-srv.db");
    const who = { actor: withActor(srv, { id: "31", email: "rs@x.ru" }), via: "cli" };
    initPlan(srv, who, { name: "rm", title: "Links mirror" });
    upsertTrack(srv, who, "rm", { key: "T", title: "Track" });
    addItem(srv, who, "rm", { key: "a", track: "T", title: "A", dur: 1 });
    addItem(srv, who, "rm", { key: "b", track: "T", title: "B", dur: 1, waits: ["a"] });
    const mir = newStore("refs-mir.db");
    const fs = async (c) => syncPlan(srv, who, "rm", c);
    await createMirror(mir, "rm", "http://srv", fs);
    const sa = exportPlan(srv, who, "rm").items.find((i) => i.key === "a").uid;
    rekeyItem(srv, who, "rm", "a", "a1"); rekeyTrack(srv, who, "rm", "T", "T1");
    await refreshMirror(mir, "rm", fs);
    assert.deepEqual({ ...mir.db.prepare("select key, waits, waits_uid from waits").get() }, { key: "b", waits: "a1", waits_uid: sa }, "a mirror after rekey on the server: the target is the server's uid, the address is new");
    assert.equal(mir.db.prepare("select track from items where plan = 'rm' and key = 'b'").get().track, "T1");
    assert.deepEqual(checkPlan(mir, local, "rm").errors, [], "mirror: check is clean");
}

// "cut": a started stage ends earlier than its open inputs — cut in the views, a late row in Hanging; the transitive
// closure of waits, a cross-plan target only directly; a done/dropped/parked input is skipped
{
    const k = newStore("cut.db");
    const own = { actor: withActor(k, { id: "70", email: "cut@x.ru" }), via: "cli" };
    initPlan(k, own, { name: "cl", title: "Cut" });
    upsertTrack(k, own, "cl", { key: "A", title: "Track" });
    initPlan(k, own, { name: "cl2", title: "Other" });
    upsertTrack(k, own, "cl2", { key: "T", title: "Track" });
    addItem(k, own, "cl2", { key: "z", track: "T", title: "zed", dur: 5 });
    addItem(k, own, "cl", { key: "a2", track: "A", title: "a two", dur: 3 });
    addItem(k, own, "cl", { key: "b", track: "A", title: "bee", dur: 1, waits: ["a2"] });
    addItem(k, own, "cl", { key: "c", track: "A", title: "cee", dur: 1, waits: ["b"] });
    addEvent(k, own, "cl", "b", { ev: "start" });
    addEvent(k, own, "cl", "c", { ev: "start" });
    const cutOf = (key) => planView(k, own, "cl").items.find((x) => x.key === key).cut ?? [];
    // a direct input: b started today and ends earlier than a2
    assert.deepEqual(cutOf("b").map((x) => x.id), ["a2"], "cut: b waits for a2");
    assert.ok(cutOf("b")[0].end > todayTz(), "cut: the input's end is an ISO day later than the stage's end");
    // transitively: c waits for b (which ends on the same day) — the cut comes through b to a2
    assert.deepEqual(cutOf("c").map((x) => x.id), ["a2"], "cut: the transitive closure of waits, an input of the same day is not listed");
    const hr = hangingView(k, own).rows.filter((x) => x.plan === "cl");
    assert.deepEqual(hr.map((x) => [x.key, x.kind, !!x.cut]), [["b", "late", true], ["c", "late", true]], "cut: late rows in Hanging with cut");
    assert.match(hr[0].why, /^cut: waits for a2 \(forecast \d{2}\.\d{2}\), but itself ends \d{2}\.\d{2}$/, "cut: why with dd.mm dates");
    // a done input is not an input, the closure does not go through it
    addEvent(k, own, "cl", "a2", { ev: "done", effect: "input closed" });
    assert.deepEqual([cutOf("b"), cutOf("c")], [[], []], "cut: a closed input does not count");
    assert.ok(!hangingView(k, own).rows.some((x) => x.plan === "cl"), "cut: a closed input — Hanging is empty");
    // a cross-plan target only directly, by the address plan/key
    addItem(k, own, "cl", { key: "g", track: "A", title: "gee", dur: 1, waits: ["cl2/z"] });
    addEvent(k, own, "cl", "g", { ev: "start" });
    assert.deepEqual(cutOf("g").map((x) => x.id), ["cl2/z"], "cut: a cross-plan input by the address plan/key");
    assert.deepEqual(rows(k, own, "cl").rows.find((x) => x.key === "g").cut.map((x) => x.id), ["cl2/z"], "rows: cut on the stage");
    assert.deepEqual(itemView(k, own, "cl", "g").item.cut.map((x) => x.id), ["cl2/z"], "show: cut on the stage");
    // a parked input has no forecast, so no cut
    addItem(k, own, "cl", { key: "p", track: "A", title: "pi", dur: 2 });
    addItem(k, own, "cl", { key: "f", track: "A", title: "ef", dur: 1, waits: ["p"] });
    addEvent(k, own, "cl", "f", { ev: "start" });
    park(k, own, "cl", { key: "p", why: "cut test: the input has no deadline and no forecast" });
    assert.equal(rows(k, own, "cl").rows.find((x) => x.key === "f").cut, undefined, "cut: a parked input is skipped");
}

// ── dependencies between plans ──
{
    const xs = newStore("cross.db");
    const L = local;
    const mk = (st, ctx, name, title, items, extra = {}) => { initPlan(st, ctx, { name, title }); upsertTrack(st, ctx, name, { key: "T", title: "Track" }); for (const i of items) addItem(st, ctx, name, { track: "T", ...i }); if (extra.private) st.db.prepare("update plans set visibility = 'private' where name = ?").run(name); };
    mk(xs, L, "cc", "Goal", [{ key: "z", title: "Root", dur: 3 }]);
    mk(xs, L, "cb", "Middle", [{ key: "y", title: "Middle", dur: 2, waits: ["cc/z"] }]);
    mk(xs, L, "ca", "Tail", [{ key: "x", title: "Tail", dur: 1 }, { key: "x0", title: "Own", dur: 1 }]);
    patchItem(xs, L, "ca", "x", { waits: ["x0", "cb/y"] });
    const row = (n, k) => rows(xs, L, n).rows.find((r) => r.key === k);
    const nextDay = (dd) => { let t = new Date(`${dd}T00:00:00Z`); do t = new Date(+t + 86_400_000); while ([0, 6].includes(t.getUTCDay())); return t.toISOString().slice(0, 10); };
    // dates along a chain through two plans: x after y, y after z
    assert.equal(row("cb", "y").start, nextDay(row("cc", "z").end), "dates: a stage waits for the end of another plan's stage");
    assert.equal(row("ca", "x").start, nextDay(row("cb", "y").end), "dates: a chain through two plans");
    assert.deepEqual(itemView(xs, L, "ca", "x").item.waits, ["cb/y", "x0"], "\"waits\" in the full form of another plan's target");
    // a change in the target plan is visible in the dependent at once (the network cache is by base generation)
    const x0end = row("ca", "x").end;
    addEvent(xs, L, "cc", "z", { ev: "shift", days: 2, why: "shifting a target in another plan — checking that dependents are recomputed" });
    assert.notEqual(row("ca", "x").end, x0end, "shifting a target in another plan shifts the dependent (cache reset)");
    assert.equal(row("ca", "x").start, nextDay(row("cb", "y").end));
    // another connection (a session, serve): the network and view caches are also reset by a neighbour's write (data_version); on PG the same url (pgDb would create a new base)
    const xs2 = openStore(xs.path);
    const far = () => rows(xs2, L, "ca").rows.find((r) => r.key === "x").end, f0 = far();
    addEvent(xs, L, "cc", "z", { ev: "shift", days: 1, why: "shifting a target from another connection — checking the plan network cache" });
    assert.notEqual(far(), f0, "another connection's write to the target plan: the dependent is recomputed");
    assert.equal(JSON.stringify(planView(xs2, L, "ca").items.find((i) => i.key === "x").end), JSON.stringify(far()), "the plan view has the new dates");
    // views: a ghost input, outputs in the target's card, load and Hanging without other plans' stages
    const va = planView(xs, L, "ca");
    assert.deepEqual(va.external.map((e) => [e.key, e.title, e.plan, e.end]), [["cb/y", "Middle", "cb", row("cb", "y").end]], "Gantt: an input from another plan is a ghost bar");
    assert.equal(va.items.length, 2, "the plan has only its own stages");
    assert.deepEqual(planView(xs, L, "cc").items[0].outs.map((o) => [o.key, o.title]), [["cb/y", "Middle"]], "the target's outputs are dependent stages of other plans");
    assert.deepEqual(itemView(xs, L, "cb", "y").item.outs.map((o) => o.key), ["ca/x"]);
    assert.equal(Object.values(loadAllView(xs, L)).flatMap((d) => Object.values(d).flat()).filter((t) => t.startsWith("ca/")).length, 0, "load: without assignees it is empty, no other plans' stages");
    // the cross-plan parts are out of the views (plan-view-light): their own answers, and the build-file view keeps people inline
    assert.deepEqual(["people", "plans", "loadAll"].filter((k) => k in va), [], "plan view: no people, plans or loadAll in the view");
    const side = sideView(xs, L);
    assert.ok(Array.isArray(side.plans) && side.plans.length > 0 && Array.isArray(side.people) && typeof side.loadAll === "object", "sideView: the three parts of the endpoints");
    assert.ok(Array.isArray(planView(xs, L, "ca", { standalone: true }).people), "the build-file view keeps people inline");
    const all = allView(xs, L);
    assert.deepEqual(all.items.find((i) => i.key === "ca/x").waits, ["cb/y", "ca/x0"], "\"All plans\": a cross-plan target by the canvas key");
    assert.equal(all.external, undefined, "\"All plans\": a target on the canvas is an arrow, no ghost");
    assert.equal(all.items.filter((i) => i.key === "cb/y").length, 1, "\"All plans\": another plan's stage is not duplicated");
    // a cycle across plans is refused as a conflict with the chain
    assert.throws(() => patchItem(xs, L, "cc", "z", { waits: ["ca/x"] }), (e) => e.code === "conflict" && /dependency cycle across plans: .*cc\/z.*ca\/x.*cb\/y/.test(e.message), "a cycle across plans: a conflict with the chain");
    // no target: refused with a hint about one base; a target of one's own plan in full form becomes a key
    assert.throws(() => patchItem(xs, L, "ca", "x0", { waits: ["nope/z"] }), (e) => e.code === "invalid" && /waits for a nonexistent nope\/z — the target is a stage of the same base/.test(e.message));
    assert.throws(() => patchItem(xs, L, "ca", "x0", { waits: ["cb/nokey"] }), code("invalid"));
    // rekey of the target and rename of the target plan: the link by uid, a new address, check is clean
    rekeyItem(xs, L, "cb", "y", "y2"); renamePlan(xs, L, "cb", "cb2");
    assert.deepEqual(itemView(xs, L, "ca", "x").item.waits, ["cb2/y2", "x0"], "rekey and rename of the target: the address follows it");
    for (const n of ["ca", "cb2", "cc"]) assert.deepEqual(checkPlan(xs, L, n).errors, [], `check ${n} is clean`);
    patchItem(xs, L, "ca", "x0", { waits: ["cb/y"] }); // old addresses are aliases
    assert.deepEqual(itemView(xs, L, "ca", "x0").item.waits, ["cb2/y2"], "the target's old address is an alias");
    patchItem(xs, L, "ca", "x0", { waits: null });
    // export → apply: no changes; the cross-plan target's uid is in the structure
    const st = exportPlan(xs, L, "ca", { structure: true });
    assert.ok(UUID_RE.test(st.items.find((i) => i.key === "x").waits_uid["cb2/y2"]), "export: the cross-plan target's uid");
    const d0 = applyStructure(xs, L, "ca", { structure: st, dry: true });
    assert.deepEqual([d0.added, d0.changed, d0.toDrop, d0.toRm], [[], [], [], []], "applying its own export: no changes");
    // a parked target: the dependent is parked by the chain (through two plans), the return brings dates
    park(xs, L, "cc", { key: "z", why: "a parked target: dependent stages of other plans are parked by the chain" });
    assert.deepEqual([row("cb2", "y2").park, row("ca", "x").park, row("ca", "x").start], ["chain", "chain", null], "a parked target: dependents are parked by the chain");
    assert.ok(row("ca", "x").chain >= 3 + 2 + 1, "≈ N: the chain length across plans");
    assert.deepEqual(planView(xs, L, "ca").items.find((i) => i.key === "x").parked.waits, ["cb2/y2"], "what it waits for: the parked cross-plan target");
    assert.ok(!hangingView(xs, L).rows.some((r) => r.key === "x"), "parked is not in Hanging");
    unpark(xs, L, "cc", { key: "z" });
    assert.ok(row("ca", "x").start, "the target is back in dates, so is the dependent");
    // a draft carries the cross-plan link; diff has no changes
    const dr = createDraft(xs, L, "ca");
    assert.deepEqual(itemView(xs, L, dr.name, "x").item.waits, ["cb2/y2", "x0"], "draft: the cross-plan target follows it");
    const dd = draftDiff(xs, L, dr.name);
    assert.deepEqual([dd.added, dd.changed], [[], []], "draft diff: no changes");
    dropDraft(xs, L, dr.name);
    // import (transfer) by uid
    importPlan(xs, L, { name: "ca3", plan: exportPlan(xs, L, "ca") });
    assert.deepEqual(itemView(xs, L, "ca3", "x").item.waits, ["cb2/y2", "x0"], "import: the cross-plan target by uid");
    // a removed target is "unavailable": it sets no dates, the key has a mark, check has no error
    addItem(xs, L, "cc", { key: "w", track: "T", title: "To remove", dur: 9 });
    addItem(xs, L, "cb2", { key: "v", track: "T", title: "Waits for the removed", dur: 1, waits: ["cc/w"] });
    const vStart0 = row("cb2", "v").start;
    removeItem(xs, L, "cc", "w");
    assert.ok(row("cb2", "v").start < vStart0, "a removed target sets no dates");
    assert.deepEqual(itemView(xs, L, "cb2", "v").item.waitsUnavailable, [{ key: "cc/w", why: "the stage was removed" }], "a removed one: the key with a mark");
    assert.equal(itemView(xs, L, "cb2", "v").item.waits, undefined);
    assert.deepEqual(checkPlan(xs, L, "cb2").errors, [], "a removed target is not a check error");
    assert.ok(checkPlan(xs, L, "cb2").warnings.some((w) => /dependency unavailable — cc\/w/.test(w)), "a warning about the unavailable one");
    const vs = exportPlan(xs, L, "cb2", { structure: true }).items.find((i) => i.key === "v");
    assert.equal(vs.waits_unavailable.length, 1, "export: an unavailable one is a uid without an address");
    patchItem(xs, L, "cb2", "v", { title: "Waits for the removed (edited)" });
    assert.equal(itemView(xs, L, "cb2", "v").item.waitsUnavailable.length, 1, "set of another field does not lose the unavailable link");
    const dv = applyStructure(xs, L, "cb2", { structure: exportPlan(xs, L, "cb2", { structure: true }), dry: true });
    assert.deepEqual(dv.changed, [], "applying an export with an unavailable one: no changes");
    const noNa = exportPlan(xs, L, "cb2", { structure: true });
    noNa.items = noNa.items.map(({ waits_unavailable, ...i }) => i);
    assert.deepEqual(applyStructure(xs, L, "cb2", { structure: noNa, dry: true }).changed, ["v"], "removing the unavailable one is a change");
    // a dropped target of another plan: it sets no dates, a warning
    addItem(xs, L, "cc", { key: "u", track: "T", title: "To drop", dur: 1 });
    addItem(xs, L, "cb2", { key: "t", track: "T", title: "Waits for the dropped", dur: 1, waits: ["cc/u"] });
    addEvent(xs, L, "cc", "u", { ev: "drop", why: "dropped in another plan" });
    assert.ok(checkPlan(xs, L, "cb2").warnings.some((w) => /t waits for dropped cc\/u \(another plan\)/.test(w)), "a dropped target: a warning");
    assert.throws(() => addItem(xs, L, "cb2", { key: "t2", track: "T", title: "to the dropped", dur: 1, waits: ["cc/u"] }), (e) => e.code === "invalid" && /waits for a dropped cc\/u/.test(e.message), "a new link to a dropped one is refused");
    for (const n of ["ca", "cb2", "cc", "ca3"]) assert.deepEqual(checkPlan(xs, L, n).errors.filter((e) => /uid link differs/.test(e)), [], `${n}: check without "uid link differs"`);

    // visibility: another account's private plan is not a target; one that became private is "unavailable" without a leak
    const vx = newStore("cross-shared.db");
    const u1 = { actor: withActor(vx, { id: "41", email: "u1@x.ru" }), via: "cli" }, u2 = { actor: withActor(vx, { id: "42", email: "u2@x.ru" }), via: "cli" };
    mk(vx, u2, "secret", "Top secret", [{ key: "k", title: "Secret stage", dur: 4 }], { private: true });
    mk(vx, u2, "open2", "Second's shared", [{ key: "k", title: "Shared stage", dur: 4 }]);
    mk(vx, u1, "mine", "First", [{ key: "m", title: "Waiting", dur: 1 }]);
    assert.throws(() => patchItem(vx, u1, "mine", "m", { waits: ["secret/k"] }), (e) => e.code === "invalid" && /waits for a nonexistent secret\/k/.test(e.message), "an invisible target is as if absent");
    mk(vx, u2, "pub2", "Shared plan of the secret's owner", [{ key: "q", title: "q", dur: 1 }]);
    assert.throws(() => patchItem(vx, u2, "pub2", "q", { waits: ["secret/k"] }), (e) => e.code === "invalid" && /is private, readers of plan pub2 cannot see it/.test(e.message), "a shared plan depending on a private one is refused");
    mk(vx, u2, "priv2", "Private of the same owner", [{ key: "q", title: "q", dur: 1 }], { private: true });
    patchItem(vx, u2, "priv2", "q", { waits: ["secret/k"] });
    assert.deepEqual(itemView(vx, u2, "priv2", "q").item.waits, ["secret/k"], "a private plan depending on a private one of the same owner is allowed");
    patchItem(vx, u1, "mine", "m", { waits: ["open2/k"] });
    const mStart = rows(vx, u1, "mine").rows[0].start;
    vx.db.prepare("update plans set visibility = 'private' where name = 'open2'").run();
    for (const who of [u1, u2]) {
        const r = rows(vx, who, "mine").rows[0];
        assert.ok(r.start < mStart, `a target that became invisible sets no dates (reader ${who.actor.key})`);
    }
    const leak = JSON.stringify([planView(vx, u1, "mine"), itemView(vx, u1, "mine", "m"), exportPlan(vx, u1, "mine"), rows(vx, u1, "mine"), checkPlan(vx, u1, "mine"), allView(vx, u1), hangingView(vx, u1), syncPlan(vx, u1, "mine")]);
    assert.ok(!/open2|Shared stage|Second's shared/.test(leak), "a reader without access: neither the name nor the title of someone else's private plan");
    assert.deepEqual(itemView(vx, u1, "mine", "m").item.waitsUnavailable, [{ key: null }], "unavailable without a key");
    assert.deepEqual(itemView(vx, u2, "mine", "m").item.waitsUnavailable, [{ key: "open2/k", why: "the plan is private — readers of this plan cannot see it" }], "the target's owner sees what exactly is unavailable");
    assert.equal(JSON.stringify(rows(vx, u1, "mine")), JSON.stringify(rows(vx, u2, "mine")), "dates are the same for any reader");
    assert.deepEqual(itemView(vx, u2, "open2", "k").item.outs, [{ key: "mine/m", plan: "mine", title: "Waiting", unavailable: true }], "the target's outputs: a dependent stage, the link is unavailable");
    assert.equal(itemView(vx, u1, "mine", "m").item.outs, undefined);
    // a mirror: a cross-plan target in a plan that is not in the local base is "unavailable", not an error; once the target's mirror appears it comes alive
    const srv = newStore("cross-srv.db"), who = { actor: withActor(srv, { id: "51", email: "ms@x.ru" }), via: "cli" };
    mk(srv, who, "ma", "Target on the server", [{ key: "a", title: "Server target", dur: 5 }]);
    mk(srv, who, "mb", "Dependent on the server", [{ key: "b", title: "Waits for ma/a", dur: 1, waits: ["ma/a"] }]);
    const mir = newStore("cross-mir.db");
    await createMirror(mir, "mb", "http://srv", async (c) => syncPlan(srv, who, "mb", c));
    assert.deepEqual(itemView(mir, L, "mb", "b").item.waitsUnavailable, [{ key: "ma/a", why: "the target plan is not in this base (mirror: aiplan mirror <plan>)" }], "a mirror without the target plan: unavailable");
    assert.deepEqual(checkPlan(mir, L, "mb").errors, [], "a mirror without the target plan is not an error");
    await createMirror(mir, "ma", "http://srv", async (c) => syncPlan(srv, who, "ma", c));
    assert.deepEqual(itemView(mir, L, "mb", "b").item.waits, ["ma/a"], "the target's mirror appeared: the link came alive by uid");
    assert.equal(rows(mir, L, "mb").rows[0].start, rows(srv, who, "mb").rows[0].start, "the mirror's dates are as on the server");
    assert.deepEqual([...checkPlan(mir, L, "mb").errors, ...checkPlan(mir, L, "ma").errors], [], "check of the mirrors is clean");
    // a local plan depending on a stage on the server without a mirror is refused with a hint (the name directory knows the server's plan)
    observeNames(mir, "http://srv", [{ kind: "plan", slug: "mc", uid: "11111111-1111-4111-8111-111111111111" }]);
    mk(mir, L, "loc", "Local", [{ key: "l", title: "l", dur: 1 }]);
    assert.throws(() => patchItem(mir, L, "loc", "l", { waits: ["mc/a"] }), (e) => e.code === "invalid" && /plan mc is on http:\/\/srv: .*aiplan mirror mc/.test(e.message), "a target on the server: a hint about the mirror");
    patchItem(mir, L, "loc", "l", { waits: ["ma/a"] });
    assert.deepEqual(itemView(mir, L, "loc", "l").item.waits, ["ma/a"], "a local plan depending on a mirror is allowed");
    // publish: a cross-plan link by uid; the target is not on the server yet — "unavailable", the target published — alive; a repeated publish has no mismatch
    const ps = newStore("cross-pub.db"), pw = { actor: withActor(ps, { id: "61", email: "pw@x.ru" }), via: "cli" };
    const pub = (name) => { const e = exportPlan(xs, L, name, { logs: true }); return upsertPlan(ps, pw, { name, plan: { uid: e.uid, title: e.title, tracks: e.tracks, items: e.items, ...(e.removed ? { removed: e.removed } : {}) }, events: e.events, logs: e.logs ?? [] }); };
    assert.equal(pub("ca").created, true, "publishing the dependent before the target");
    assert.deepEqual(itemView(ps, pw, "ca", "x").item.waitsUnavailable, [{ key: "cb2/y2", why: "the target plan is not in this base (mirror: aiplan mirror <plan>)" }], "the target is not on the server: unavailable");
    assert.equal(pub("ca").created, false, "a repeated publish: a sync without a mismatch");
    pub("cc"); pub("cb2");
    assert.deepEqual(itemView(ps, pw, "ca", "x").item.waits, ["cb2/y2", "x0"], "the target was published: the link came alive by uid");
    assert.equal(rows(ps, pw, "ca").rows.find((r) => r.key === "x").start, row("ca", "x").start, "dates on the server are as local");
    for (const n of ["ca", "cb2"]) assert.deepEqual(checkPlan(ps, pw, n).errors.filter((e) => /uid link differs/.test(e)), [], `publish ${n}: check without "uid link differs"`);
    assert.equal(pub("ca").created, false, "a repeated publish after the target: no mismatch");

    // Fix round 1 — I1: an unavailable target that is not in the base (only a uid from a transfer) is kept, visible, survives set/apply, check is clean
    const fr = newStore("cross-fr1.db");
    const U = "22222222-2222-4222-8222-222222222222";
    importPlan(fr, L, { name: "na1", plan: { title: "With an unavailable one", tracks: [{ key: "T", title: "T" }], items: [{ key: "a", track: "T", title: "a", dur: 1, waits_unavailable: [U] }, { key: "b", track: "T", title: "b", dur: 1 }] } });
    const naOf = () => itemView(fr, L, "na1", "a").item.waitsUnavailable;
    assert.deepEqual(naOf(), [{ key: null, why: "the target plan is not in this base (mirror: aiplan mirror <plan>)" }], "I1: an unavailable one without an address is visible");
    assert.deepEqual(exportPlan(fr, L, "na1", { structure: true }).items[0].waits_unavailable, [U], "I1: export has waits_unavailable");
    patchItem(fr, L, "na1", "a", { waits: ["b"] });
    assert.equal(naOf().length, 1, "I1: set --waits does not lose it");
    patchItem(fr, L, "na1", "a", { title: "a2" });
    assert.equal(naOf().length, 1, "I1: set of another field does not lose it");
    assert.deepEqual(applyStructure(fr, L, "na1", { structure: exportPlan(fr, L, "na1", { structure: true }), dry: false }).changed, [], "I1: apply of the export: no changes");
    assert.equal(naOf().length, 1, "I1: in place after apply");
    assert.deepEqual(checkPlan(fr, L, "na1").errors, [], "I1: check: not an error");
    importPlan(fr, L, { name: "na2", plan: { title: "The target appeared", tracks: [{ key: "T", title: "T" }], items: [{ key: "z", uid: U, track: "T", title: "z", dur: 2 }] } });
    assert.deepEqual(itemView(fr, L, "na1", "a").item.waits, ["b", "na2/z"], "I1: the target appeared, the link came alive");
    assert.deepEqual(checkPlan(fr, L, "na1").errors, [], "I1: alive again, check is clean");
    // a mirror: on the server the target is unavailable (the owner's private plan) — the copy gets a uid without an address; the copy keeps and shows it, check is clean
    const fs1 = newStore("cross-fr1-srv.db"), fo = { actor: withActor(fs1, { id: "71", email: "fo@x.ru" }), via: "cli" };
    mk(fs1, fo, "fsec", "Private target", [{ key: "s", title: "s", dur: 1 }], { private: false });
    mk(fs1, fo, "fdep", "Dependent", [{ key: "d", title: "d", dur: 1, waits: ["fsec/s"] }]);
    fs1.db.prepare("update plans set visibility = 'private' where name = 'fsec'").run();
    const fm = newStore("cross-fr1-mir.db");
    await createMirror(fm, "fdep", "http://fs1", async (c) => syncPlan(fs1, fo, "fdep", c));
    assert.deepEqual(itemView(fm, L, "fdep", "d").item.waitsUnavailable, [{ key: null, why: "the target plan is not in this base (mirror: aiplan mirror <plan>)" }], "I1 mirror: an unavailable one without an address is visible");
    assert.deepEqual(checkPlan(fm, L, "fdep").errors, [], "I1 mirror: check is clean");
    await refreshMirror(fm, "fdep", async (c) => syncPlan(fs1, fo, "fdep", c));
    assert.equal(itemView(fm, L, "fdep", "d").item.waitsUnavailable.length, 1, "I1 mirror: the reload does not lose it");
    // I2: a link to a removed target and a new one to a recreated key are distinguishable, no stack; apply from export: no changes
    mk(fr, L, "ra", "Targets", [{ key: "k", title: "old k", dur: 1 }]);
    mk(fr, L, "rb", "Waiting", [{ key: "x", title: "x", dur: 1, waits: ["ra/k"] }]);
    removeItem(fr, L, "ra", "k");
    addItem(fr, L, "ra", { key: "k", track: "T", title: "new k", dur: 3 });
    patchItem(fr, L, "rb", "x", { waits: ["ra/k"] });
    const rx = itemView(fr, L, "rb", "x").item;
    assert.deepEqual([rx.waits, rx.waitsUnavailable], [["ra/k"], [{ key: "ra/k", why: "the stage was removed" }]], "I2: the new one is available, the removed one is unavailable under the same key");
    assert.deepEqual(applyStructure(fr, L, "rb", { structure: exportPlan(fr, L, "rb", { structure: true }), dry: false }).changed, [], "I2: apply of the export: no changes");
    assert.deepEqual(checkPlan(fr, L, "rb").errors, [], "I2: check is clean");
    // I3: a cycle through import — via a link to a stage that is not in the base yet
    const U2 = "33333333-3333-4333-8333-333333333333";
    importPlan(fr, L, { name: "cy1", plan: { title: "Cycle 1", tracks: [{ key: "T", title: "T" }], items: [{ key: "a", track: "T", title: "a", dur: 1, waits: ["cy2/b"], waits_uid: { "cy2/b": U2 } }] } });
    assert.throws(() => importPlan(fr, L, { name: "cy2", plan: { title: "Cycle 2", tracks: [{ key: "T", title: "T" }], items: [{ key: "b", uid: U2, track: "T", title: "b", dur: 1, waits: ["cy1/a"] }] } }),
        (e) => e.code === "conflict" && /dependency cycle across plans: cy2\/b → cy1\/a → cy2\/b/.test(e.message), "I3: import with a cycle is a conflict");
    assert.equal(fr.db.prepare("select 1 from plans where name = 'cy2'").get(), undefined, "I3: nothing written");
    // an oracle: a planted uid of someone else's stage (taken in the base) is not this stage, there is no cycle
    mk(fr, L, "or1", "Goal", [{ key: "t", title: "t", dur: 1 }]);
    mk(fr, L, "or2", "Waits", [{ key: "w", title: "w", dur: 1, waits: ["or1/t"] }]);
    const tU = exportPlan(fr, L, "or1").items[0].uid;
    importPlan(fr, L, { name: "or3", plan: { title: "Planted", tracks: [{ key: "T", title: "T" }], items: [{ key: "e", uid: tU, track: "T", title: "e", dur: 1, waits: ["or2/w"] }] } });
    assert.notEqual(exportPlan(fr, L, "or3").items[0].uid, tU, "oracle: a taken uid gets a fresh one, no cycle");
    // a cycle that already exists in the base (a write around the core) is a check warning
    const cyU = exportPlan(fr, L, "cy1").items[0].uid;
    importPlan(fr, L, { name: "cy3", plan: { title: "Cycle 3", tracks: [{ key: "T", title: "T" }], items: [{ key: "b", uid: U2, track: "T", title: "b", dur: 1 }] } });
    fr.db.prepare("insert into waits (plan, key, waits, item_uid, waits_uid) values ('cy3', 'b', 'cy1/a', ?, ?)").run(U2, cyU);
    assert.ok(checkPlan(fr, L, "cy1").warnings.some((w) => /dependency cycle across plans: cy1\/a → cy3\/b → cy1\/a/.test(w)), "an existing cycle is a check warning");
    assert.ok(rows(fr, L, "cy1").rows[0].start, "an existing cycle: dates are computed");
    // a target in a draft is refused on write
    const drf = createDraft(fr, L, "ra");
    assert.throws(() => patchItem(fr, L, "rb", "x", { waits: ["ra/k", `${drf.name}/k`] }), (e) => e.code === "invalid" && /is a draft/.test(e.message), "a draft target is refused");
    // a parked input is among the Gantt's external stages (a ghost without dates)
    park(fr, L, "ra", { key: "k", why: "a parked target: a ghost input without a bar, labelled parked" });
    const ext = planView(fr, L, "rb").external;
    assert.deepEqual(ext.map((e) => [e.key, !!e.parked, e.start]), [["ra/k", true, undefined]], "a parked input is among the external ones without dates");
}
// the view cache on the shared service: a slot per account (LRU), the base generation is shared. One account's view is not given to another — a draft and a private
// plan of A are computed first and sit in the cache, B in the same generation does not see them; three accounts in turn — misses only in the first round
{
    const m = newStore("memo.db");
    const ua = { actor: withActor(m, { id: "11", email: "ma@x.ru", name: "MA", roles: [] }), via: "ui" };
    const ub = { actor: withActor(m, { id: "12", email: "mb@x.ru", name: "MB", roles: [] }), via: "ui" };
    const uc = { actor: withActor(m, { id: "13", email: "mc@x.ru", name: "MC", roles: [] }), via: "ui" };
    initPlan(m, ua, { name: "ms", title: "Shared" }); upsertTrack(m, ua, "ms", { key: "T", title: "T" });
    addItem(m, ua, "ms", { key: "k", track: "T", title: "stage", dur: 1, who: ua.actor.key });
    initPlan(m, ua, { name: "mp", title: "Private A" }); upsertTrack(m, ua, "mp", { key: "T", title: "T" });
    addItem(m, ua, "mp", { key: "q", track: "T", title: "secret A", dur: 1, who: ua.actor.key });
    addEvent(m, ua, "mp", "q", { ev: "review", why: "a question in A's private plan — visible only to A" });
    m.db.prepare("update plans set visibility = 'private' where name = 'mp'").run();
    createDraft(m, ua, "ms");
    const views = (ctx) => { const h = hangingView(m, ctx), ix = plansIndexView(m, ctx); return JSON.stringify([h.rows, ix, loadAllView(m, ctx)]); };
    m.memoStats = { hit: 0, miss: 0 };
    const va = views(ua);
    assert.ok(va.includes("ms~ma") && va.includes("secret A"), "A sees its draft and private plan");
    const missA = m.memoStats.miss;
    const vb = views(ub);
    assert.ok(m.memoStats.miss > missA, "B in the same generation: a miss, not A's slot");
    assert.ok(!vb.includes("ms~ma") && !vb.includes("mp") && !vb.includes("secret A"), "B does not see A's draft and private plan from the cache");
    assert.equal(views(ua), va, "A after B: its own view");
    assert.equal(views(local), views(local), "locally: its own slot");
    for (const ctx of [ua, ub, uc]) views(ctx);
    m.memoStats = { hit: 0, miss: 0 };
    for (let i = 0; i < 3; i++) for (const ctx of [ua, ub, uc]) views(ctx);
    assert.deepEqual([m.memoStats.miss, m.memoStats.hit > 0], [0, true], "three accounts in turn: no misses");
    // an account without an id does not share a slot with the base's local owner (who sees everything)
    assert.ok(!views({ actor: { key: "x" }, via: "ui" }).includes("secret A"), "an account without an id is not the local slot");
    // the slot limit (16): the 17th account evicts the least recently asked one, not the current one
    const many = Array.from({ length: 16 }, (_, i) => ({ actor: withActor(m, { id: String(100 + i), email: `m${i}@x.ru`, name: `M${i}`, roles: [] }), via: "ui" }));
    views(ua);
    for (const ctx of many) views(ctx);
    m.memoStats = { hit: 0, miss: 0 };
    views(many[15]);
    assert.equal(m.memoStats.miss, 0, "the last account is in the cache");
    views(ua);
    assert.ok(m.memoStats.miss > 0, "the least recently asked one is evicted");
    assert.ok(m.memo.size <= 16, `no more slots than the limit: ${m.memo.size}`);
    // a generation change empties the whole cache
    addLog(m, ub, "ms", { text: "a write resets the cache of all accounts", unplanned: "test: any journal write changes the base generation — a write is needed, and this plan has no stage for it" });
    m.memoStats = { hit: 0, miss: 0 };
    views(many[15]);
    assert.ok(m.memoStats.miss > 0 && m.memo.size === 1, "a new generation: the cache from zero");
    m.db.close();
}
// stage search (find, show by a key prefix): case folding in JS (non-ASCII), fields, visibility, closed and erased
{
    const f = newStore("find.db");
    const fo = { actor: withActor(f, { id: "11", email: "fo@x.ru", name: "F", roles: [] }), via: "cli" };
    const fb = { actor: withActor(f, { id: "12", email: "fb@x.ru", name: "B", roles: [] }), via: "cli" };
    initPlan(f, fo, { name: "fp", title: "Search" });
    upsertTrack(f, fo, "fp", { key: "W", title: "Loaders" });
    addItem(f, fo, "fp", { key: "t1a", track: "W", title: "Moving Leftovers", dur: 1, note: `${"opener ".repeat(20)}Order Hashes${" trail".repeat(20)}` });
    addItem(f, fo, "fp", { key: "t1b", track: "W", title: "Second", dur: 1 });
    addItem(f, fo, "fp", { key: "z", track: "W", title: "Erased stage", dur: 1 });
    removeItem(f, fo, "fp", "z");
    addEvent(f, fo, "fp", "t1b", { ev: "start" }); addEvent(f, fo, "fp", "t1b", { ev: "done", effect: "ready" });
    const keys = (v) => v.rows.map((r) => `${r.plan}/${r.key}`);
    assert.deepEqual(keys(findView(f, fo, { q: "LEFTOVERS" })), ["fp/t1a"], "case does not matter");
    const n = findView(f, fo, { q: "order hashes" }).rows[0];
    assert.deepEqual(n.match, ["note"], "the match is in the description");
    assert.ok(n.snippet.startsWith("…") && n.snippet.endsWith("…") && n.snippet.includes("Order Hashes") && n.snippet.length <= 82, `snippet: ${n.snippet}`);
    assert.equal(snippetOf("briefly on hashes", "hashes"), "briefly on hashes", "a short description has no ellipses");
    assert.deepEqual(keys(findView(f, fo, { q: "loaders" })), ["fp/t1a"], "by the track title: open stages");
    assert.deepEqual(findView(f, fo, { q: "w" }).rows[0].match, ["track"], "by the track key");
    assert.deepEqual(keys(findView(f, fo, { q: "second" })), [], "done ones only with all");
    assert.deepEqual(keys(findView(f, fo, { q: "second", all: true })), ["fp/t1b"], "all includes closed stages");
    assert.deepEqual(keys(findView(f, fo, { q: "erased", all: true })), [], "erased ones (rm) are not searched");
    assert.deepEqual(keys(findView(f, fo, { prefix: "t1", plan: "fp" })), ["fp/t1a", "fp/t1b"], "prefix: the plan's stages with that key start, closed ones too");
    assert.deepEqual(keys(findView(f, fo, { prefix: "T1", plan: "fp" })), [], "prefix: exact case, like an address");
    assert.throws(() => findView(f, fo, {}), code("bad_request"), "without a text: refused");
    // a closed plan only with all
    initPlan(f, fo, { name: "fc", title: "Closed" });
    upsertTrack(f, fo, "fc", { key: "A", title: "Track" });
    addItem(f, fo, "fc", { key: "c1", track: "A", title: "Leftovers in the closed one", dur: 1 });
    closePlan(f, fo, "fc", { why: "test", force: true });
    assert.deepEqual(keys(findView(f, fo, { q: "leftover" })), ["fp/t1a"], "a closed plan: not by default");
    assert.deepEqual(keys(findView(f, fo, { q: "leftover", all: true })), ["fp/t1a", "fc/c1"], "all includes closed plans");
    // another account's private plan: not searched, plan= is not_found (like ls)
    f.db.exec("update plans set visibility = 'private' where name = 'fp'");
    assert.deepEqual(keys(findView(f, fb, { q: "moving leftovers", all: true })), [], "someone else's private plan is not visible");
    assert.throws(() => findView(f, fb, { q: "moving leftovers", plan: "fp" }), code("not_found"), "someone else's private plan by plan: not_found");
    assert.deepEqual(keys(findView(f, fo, { q: "leftovers" })), ["fp/t1a"], "one's own private plan is visible");
    f.db.close();
}
// row order: inside a track an input is above the one waiting (along a chain, also through another track), unrelated ones by manual order;
// manual order is set/add --before|--after-item, inside a track, the rule "an input above the one waiting" wins; the journal is not touched
{
    const s = newStore("ord.db"), count = (t) => s.db.prepare(`select count(*) n from ${t}`).get().n;
    const owner = { actor: withActor(s, { id: "1", email: "own@x.ru", name: "Owner", roles: [] }), via: "agent" };
    const bob = { actor: withActor(s, { id: "2", email: "bob@x.ru", name: "Bob", roles: [] }), via: "ui" };
    initPlan(s, owner, { name: "ord", title: "Order" });
    for (const t of ["A", "B"]) upsertTrack(s, owner, "ord", { key: t, title: t });
    const add = (key, track, waits, extra = {}) => addItem(s, owner, "ord", { key, track, title: key, dur: 1, ...(waits ? { waits } : {}), ...extra });
    add("c", "A", null); add("b", "A", null); add("a", "A", null); add("x", "B", null); add("u", "A", null);
    // the track's rows (ls and the Gantt group by tracks)
    const order = (t = "A", v = rows(s, owner, "ord").rows) => v.filter((r) => r.track === t).map((r) => r.key).join(" ");
    const pv = () => planView(s, owner, "ord").items.filter((i) => i.track === "A").map((i) => i.key).join(" ");
    assert.equal(order(), "c b a u", "without \"waits\": manual order (the order of creation)");
    // a chain a ← b ← c (c waits for b, b waits for a), created in reverse order: inputs go above the ones waiting
    patchItem(s, owner, "ord", "c", { waits: ["b"] }); patchItem(s, owner, "ord", "b", { waits: ["a"] });
    assert.equal(order(), "a b c u", "a chain a ← b ← c: inputs above the ones waiting (ls)");
    assert.equal(pv(), "a b c u", "the page and the Gantt: the same order");
    // an input created late goes right above the one waiting, not to the end; through another track it is also an input (along the chain)
    add("b0", "A", null); patchItem(s, owner, "ord", "b", { waits: ["a", "b0"] });
    assert.equal(order(), "a b0 b c u", "a late input: above the one waiting");
    add("y", "B", ["u"]); patchItem(s, owner, "ord", "a", { waits: ["y"] });
    assert.equal(order(), "u a b0 b c", "an input through another track (a ← y ← u): u above a");
    patchItem(s, owner, "ord", "a", { waits: null });
    const ev0 = count("events"), pk0 = count("plan_parks");
    // manual order: u before a — it moves; unrelated ones by manual order
    patchItem(s, owner, "ord", "u", { before: "a" });
    assert.equal(order(), "u a b0 b c", "set --before");
    patchItem(s, owner, "ord", "u", { after_item: "c" });
    assert.equal(order(), "a b0 b c u", "set --after-item");
    // before a pulled-up input: b0 is an input of the chain b ← c and stands above it — "before b0" means "above c" (the first by manual order among
    // those waiting for b0), the anchor is named
    assert.equal(patchItem(s, owner, "ord", "u", { before: "b0" }).placed?.anchor, "c", "the anchor is the waiting one the input is pulled up to");
    assert.equal(order(), "u a b0 b c", "before a pulled-up input: above the chain");
    // refusals: breaking the rule, another track, no neighbour, a cross-plan address, itself, both flags — they write nothing
    const sort0 = JSON.stringify(s.db.prepare("select key, sort from items where plan = 'ord' and removed_at is null order by key").all());
    assert.throws(() => patchItem(s, owner, "ord", "c", { before: "a" }), (e) => code("invalid")(e) && /c waits for a/.test(e.message), "before its own input: refused");
    assert.throws(() => patchItem(s, owner, "ord", "a", { after_item: "c" }), (e) => code("invalid")(e) && /c waits for a/.test(e.message), "after its own waiting one: refused");
    assert.throws(() => patchItem(s, owner, "ord", "u", { before: "x" }), (e) => code("invalid")(e) && /track/.test(e.message), "another track: refused");
    assert.throws(() => patchItem(s, owner, "ord", "u", { before: "nope" }), code("not_found"), "no neighbour: not_found");
    assert.throws(() => patchItem(s, owner, "ord", "u", { before: "p/a" }), code("invalid"), "a stage of another plan: refused");
    assert.throws(() => patchItem(s, owner, "ord", "u", { before: "u" }), code("invalid"), "itself: refused");
    assert.throws(() => patchItem(s, owner, "ord", "u", { before: "a", after_item: "c" }), code("invalid"), "both flags: refused");
    // after X, when the stage is pulled up by its waiting one above X: refused with the waiting one's name
    add("w", "A", null); patchItem(s, owner, "ord", "u", { waits: ["w"] });
    assert.throws(() => patchItem(s, owner, "ord", "w", { after_item: "b" }), (e) => code("invalid")(e) && /w is an input of u/.test(e.message), "pulled up by a waiting one above the neighbour: refused");
    patchItem(s, owner, "ord", "u", { waits: null }); removeItem(s, owner, "ord", "w");
    assert.equal(JSON.stringify(s.db.prepare("select key, sort from items where plan = 'ord' and removed_at is null order by key").all()), sort0, "refusals did not touch the order");
    // not the plan owner: no rights (structure)
    assert.throws(() => patchItem(s, bob, "ord", "u", { after_item: "c" }), code("forbidden"), "order is the owner's right");
    // add --before / --after-item: right into place
    addItem(s, owner, "ord", { key: "n1", track: "A", title: "n1", dur: 1, before: "a" });
    addItem(s, owner, "ord", { key: "n2", track: "A", title: "n2", dur: 1, after_item: "c" });
    assert.equal(order(), "u n1 a b0 b c n2", "add --before / --after-item");
    assert.throws(() => addItem(s, owner, "ord", { key: "n3", track: "A", title: "n3", dur: 1, waits: ["c"], before: "c" }), code("invalid"), "add before its own input: refused");
    assert.equal(rows(s, owner, "ord").rows.some((r) => r.key === "n3"), false, "a refused add is not written");
    assert.equal(count("events"), ev0, "order does not touch the journal (events)"); assert.equal(count("plan_parks"), pk0, "order does not touch the journal (parked)");
    // export → apply keeps the order; a swap in the file is "stage order: changes"
    const before = order(), st = exportPlan(s, owner, "ord", { structure: true });
    assert.equal(applyStructure(s, owner, "ord", { structure: st, dry: true }).reordered, undefined, "the same file: the order does not change");
    applyStructure(s, owner, "ord", { structure: st, dry: false });
    assert.equal(order(), before, "export → apply: the same order");
    const sw = { ...st, items: [...st.items].sort((p1, p2) => (p1.key === "n2" ? -1 : p2.key === "n2" ? 1 : 0)) };
    assert.equal(applyStructure(s, owner, "ord", { structure: sw, dry: true }).reordered, true, "a swap in the file is visible in the diff");
    applyStructure(s, owner, "ord", { structure: sw, dry: false });
    assert.equal(order(), "n2 u n1 a b0 b c", "apply: the order of the file's items");
    // --after-item of a pulled-up input: x is an input of r (r is higher by manual order), rows "x r q" — after x means right below r
    initPlan(s, owner, { name: "ord2", title: "Order 2" }); upsertTrack(s, owner, "ord2", { key: "A", title: "A" });
    for (const k of ["r", "q", "x", "d", "k"]) addItem(s, owner, "ord2", { key: k, track: "A", title: k, dur: 1 });
    patchItem(s, owner, "ord2", "r", { waits: ["x"] });
    const o2 = () => rows(s, owner, "ord2").rows.map((r) => r.key).join(" ");
    assert.equal(o2(), "x r q d k");
    assert.equal(patchItem(s, owner, "ord2", "k", { after_item: "x" }).placed?.anchor, "r", "after a pulled-up input: the anchor is its waiting one");
    assert.equal(o2(), "x r k q d", "after a pulled-up input: right below its waiting one");
    // a dropped stage (drop) has no row: it sets no order and is never a neighbour or an anchor
    patchItem(s, owner, "ord2", "d", { waits: ["q"] }); addEvent(s, owner, "ord2", "d", { ev: "drop", why: "dropped" });
    assert.equal(o2(), "x r k q", "a dropped one is not in the rows");
    patchItem(s, owner, "ord2", "q", { after_item: "k" });
    assert.equal(o2(), "x r k q", "the dropped waiting one does not pull q up and does not block the move");
    assert.throws(() => patchItem(s, owner, "ord2", "k", { before: "d" }), (e) => code("invalid")(e) && /d is dropped/.test(e.message), "a dropped neighbour: refused");
    assert.equal(findView(s, owner, { q: "A", plan: "ord2", all: true }).rows.map((r) => r.key).join(" "), "x r k q d", "find: in row order, dropped ones after");
    // a loop (there should be none; the date calculation refuses on it anyway) and a cross-plan target do not break the order: each stage exactly once
    const loop = rowOrder([{ key: "a", track: "A", waits: ["c"] }, { key: "b", track: "A", waits: ["a", "q/z"] }, { key: "c", track: "A", waits: ["b"] }, { key: "d", track: "A" }]);
    assert.deepEqual(loop.map((i) => i.key).sort(), ["a", "b", "c", "d"], "a loop: all stages, no repeats");
    assert.equal(loop.at(-1).key, "d", "a loop: the unrelated one by manual order");
    s.db.close();
}
// ── questions to a decider: the entity, the addressee, the answer, rights, "waits for a decision" from open questions, transfer and migration of hanging reviews ──
{
    const C = await import("../src/core.mjs");
    const qs = newStore("q.db");
    const L0 = { actor: null, via: "cli" };
    const own = { actor: C.withActor(qs, { id: "11", email: "own@x.ru", name: "Olga" }), via: "cli" };
    const bob = { actor: C.withActor(qs, { id: "12", email: "bob@x.ru", name: "Bob" }), via: "ui" };
    const carl = { actor: C.withActor(qs, { id: "13", email: "carl@x.ru", name: "Carl" }), via: "cli" };
    const carlAgent = C.withAgent(qs, { actor: carl.actor, via: "agent" }, "claude");
    C.initPlan(qs, own, { name: "q", title: "Questions" }); C.upsertTrack(qs, own, "q", { key: "A", title: "A" });
    for (const k of ["a", "b", "c"]) C.addItem(qs, own, "q", { key: k, track: "A", title: `stage ${k}`, dur: 1 });
    const T = "A window on Saturday or on Sunday? Options below, the recommendation is Saturday, waiting costs a day";
    const q1 = C.askQuestion(qs, bob, "q", { text: T, items: ["a", "b"], options: ["Saturday", "Sunday"], rec: "Saturday", cost: "a day" });
    assert.deepEqual([q1.id, q1.n, q1.items, q1.to], ["q/Q-1", 1, ["a", "b"], "own"], "ask: id, stages; a human asks — the addressee is the plan owner");
    const q2 = C.askQuestion(qs, carlAgent, "q", { text: "an agent's question without a stage — the addressee is the agent's owner, not the plan owner" });
    assert.deepEqual([q2.id, q2.items, q2.to], ["q/Q-2", [], "carl"], "an agent asks — the addressee is its owner; a question without a stage");
    const q3 = C.askQuestion(qs, carl, "q", { text: "a question with an explicit addressee: to Bob, stage a", items: ["a"], to: "bob" });
    assert.equal(q3.to, "bob", "--to: an explicit addressee");
    assert.throws(() => C.askQuestion(qs, carl, "q", { text: "not to an agent", to: "carl.claude" }), code("invalid"), "the addressee is a human, not an agent");
    assert.throws(() => C.askQuestion(qs, carl, "q", { text: "no such one", to: "nobody" }), code("not_found"));
    assert.throws(() => C.askQuestion(qs, carl, "q", { text: "no stage", items: ["zz"] }), code("not_found"));
    assert.throws(() => C.askQuestion(qs, carl, "q", { text: "" }), code("invalid"));
    assert.equal(qs.db.prepare("select actor_agent a, via from questions where n = 2").get().a, "carl.claude", "the author of an agent's question is its key");
    // "waits for a decision": a stage with an open question; start / wait / mr do not clear it; an answer clears it; two questions — it hangs until the last one
    const wo = (k) => C.rows(qs, L0, "q").rows.find((r) => r.key === k);
    assert.equal(wo("a").waitingOwner, true, "a waits for a decision (Q-1, Q-3)");
    assert.deepEqual(wo("a").waitingFor.map((x) => x.key).sort(), ["bob", "own"], "waits for the addressees of open questions");
    C.addEvent(qs, bob, "q", "a", { ev: "start" }); C.addEvent(qs, bob, "q", "a", { ev: "wait", why: "waiting in the queue" });
    assert.equal(wo("a").waitingOwner, true, "start and wait do not clear the wait for a decision");
    assert.throws(() => C.answerQuestion(qs, carl, "q", "Q-1", { option: 1 }), (e) => code("forbidden")(e) && /answering the question/.test(e.message), "neither the addressee nor the owner: 403");
    assert.throws(() => C.answerQuestion(qs, own, "q", "Q-1", { option: 3 }), code("invalid"), "an option outside the list");
    assert.throws(() => C.answerQuestion(qs, own, "q", "Q-1", {}), code("invalid"), "an answer is a text or an option");
    const a1 = C.answerQuestion(qs, own, "q", "Q-1", { option: 1 });
    assert.equal(a1.state, "answered");
    assert.throws(() => C.answerQuestion(qs, own, "q", "Q-1", { option: 1 }), code("invalid"), "the same answer: nothing to change");
    assert.throws(() => C.dropQuestion(qs, own, "q", "Q-1", { why: "too late" }), code("conflict"), "an answered one is not dropped");
    assert.equal(wo("b").waitingOwner, false, "b: the only question is answered — it does not wait");
    assert.equal(wo("a").waitingOwner, true, "a: Q-3 is still open — it hangs until the last one");
    // redirect: the addressee (Bob) → to Carl; the history is in the view; the new addressee answers, the old one no longer can
    assert.throws(() => C.redirectQuestion(qs, carl, "q", "Q-3", { to: "carl" }), code("forbidden"), "redirecting: the addressee or the owner, not the asker");
    const r3 = C.redirectQuestion(qs, bob, "q", "Q-3", { to: "carl", why: "Carl knows better" });
    assert.deepEqual([r3.from, r3.to], ["bob", "carl"]);
    assert.throws(() => C.redirectQuestion(qs, carl, "q", "Q-3", { to: "carl" }), code("invalid"), "already addressed to him");
    assert.throws(() => C.answerQuestion(qs, bob, "q", "Q-3", { text: "me" }), code("forbidden"), "the old addressee after a redirect does not answer");
    const v3 = C.questionView(qs, carl, "q", "Q-3");
    assert.deepEqual([v3.to.key, v3.routes.length, v3.routes[0].to.key, v3.routes[0].why, v3.can.answer, v3.mine], ["carl", 1, "carl", "Carl knows better", true, true], "redirect history, can, mine");
    assert.equal(C.questionView(qs, bob, "q", "Q-3").can.answer, false, "can: not for the old addressee");
    C.answerQuestion(qs, carl, "q", "Q-3", { text: "**yes**, we take it" });
    assert.equal(wo("a").waitingOwner, false, "an answer to the last one: a no longer waits");
    // dropping: the asker drops their own; the number is not reused
    assert.throws(() => C.dropQuestion(qs, bob, "q", "Q-2", { why: "x" }), code("forbidden"), "someone else's question, not to the addressee: cannot drop");
    assert.throws(() => C.dropQuestion(qs, carl, "q", "Q-2", {}), code("invalid"), "drop needs a reason");
    C.dropQuestion(qs, carlAgent, "q", "Q-2", { why: "figured it out myself" });
    const q4 = C.askQuestion(qs, own, "q", { text: "after a drop the number is the next one, not reused: Q-4", items: ["c"] });
    assert.equal(q4.n, 4, "the number runs through");
    // the journal is immutable: UPDATE / DELETE on both tables is refused by a trigger
    for (const sql of ["update questions set text = 'x'", "delete from questions", "update question_events set text = 'x'", "delete from question_events"])
        assert.throws(() => qs.db.exec(sql), /is append-only/, sql);
    // review stays compatible: a question to the stage, no review event
    const ev0 = qs.db.prepare("select count(*) n from events where ev = 'review'").get().n;
    const rv = C.addEvent(qs, bob, "q", "b", { ev: "review", why: "a compatible review: a question to stage b, options and the cost of waiting are in the text" });
    assert.deepEqual([rv.question, rv.ev, rv.to], ["q/Q-5", "review", "own"]);
    assert.equal(qs.db.prepare("select count(*) n from events where ev = 'review'").get().n, ev0, "review no longer writes an event");
    assert.equal(wo("b").waitingOwner, true);
    // views: hanging (by stage and a question without a stage), the list, the report, the feed, the Gantt, show of a stage, the address <plan>/Q-<n> and a uuid
    const q6 = C.askQuestion(qs, bob, "q", { text: "a plan question without a stage — in Hanging on its own row, linking to the questions window" });
    const hv = C.hangingView(qs, L0).rows.filter((r) => r.plan === "q" && r.kind === "owner");
    assert.ok(hv.some((r) => r.key === "b" && r.questions.includes("q/Q-5")) && hv.some((r) => r.key === null && r.question === q6.id), "hanging: a stage and a question without a stage");
    assert.ok(hv.some((r) => r.key === "c" && r.to[0].key === "own"), "hanging: the addressee");
    assert.deepEqual(C.questionsView(qs, L0, {}).rows.map((r) => r.id).sort(), ["q/Q-4", "q/Q-5", "q/Q-6"], "questions: open ones by default");
    assert.equal(C.questionsView(qs, L0, { state: "all" }).rows.length, 6);
    assert.deepEqual(C.questionsView(qs, own, { mine: true }).rows.map((r) => r.id).sort(), ["q/Q-4", "q/Q-5", "q/Q-6"], "mine: addressed to the owner");
    assert.deepEqual(C.questionsView(qs, L0, { to: "carl", state: "all" }).rows.map((r) => r.id).sort(), ["q/Q-2", "q/Q-3"], "--to: by addressee (after a redirect, the new one)");
    assert.deepEqual(C.questionsView(qs, L0, { who: "carl", state: "all" }).rows.map((r) => r.id).sort(), ["q/Q-2", "q/Q-3"], "--who: the asker (an agent counts as its owner)");
    const rep = C.reportView(qs, L0, { from: C.todayTz(), plan: "q" });
    assert.deepEqual(rep.owner.map((r) => r.id).sort(), ["q/Q-4", "q/Q-5", "q/Q-6"], "report: \"Waits for a decision\" — open questions with ids");
    assert.equal(rep.questions.asked.length, 6); assert.equal(rep.questions.resolved.length, 3); assert.equal(rep.questions.redirected.length, 1);
    assert.ok(rep.questions.resolved.some((r) => r.id === "q/Q-1" && r.answer === "Saturday" && r.option === 1), "report: an answer with an option");
    const fd = C.feedView(qs, L0, { plan: "q", kind: "question" }).rows;
    assert.deepEqual([...new Set(fd.map((r) => r.ev))].sort(), ["answer", "ask", "redirect", "unask"], "feed: questions — asked, answer, redirect, drop");
    assert.ok(fd.some((r) => r.ev === "answer" && r.id === "q/Q-3" && r.key === "a" && r.actor?.key === "carl"), "feed: an answer with the author and the stage");
    const ga = C.planView(qs, L0, "q").items.find((i) => i.key === "a");
    assert.ok(ga.questions.length === 2 && ga.events.some((e) => e.ev === "answer" && e.why.startsWith("Q-1: Saturday")), "Gantt: the stage's questions and the answer in the journal");
    assert.ok(C.itemView(qs, L0, "q", "a").events.some((e) => e.ev === "redirect"), "show of a stage: the redirect in the journal");
    assert.equal(C.resolveAny(qs, L0, "q/Q-3").uid, v3.uid, "the address <plan>/Q-<n>");
    assert.equal(C.resolveAny(qs, L0, v3.uid).id, "q/Q-3", "a question uuid");
    assert.equal(C.permalink(qs, L0, v3.uid).href, "/questions?state=done#q-q-3", "a permalink: the questions window, the tab by state");
    assert.throws(() => C.addItem(qs, own, "q", { key: "Q-7", track: "A", title: "a key in question form", dur: 1 }), code("invalid"), "a stage key Q-<n> is refused");
    assert.throws(() => C.removeItem(qs, own, "q", "c"), (e) => code("conflict")(e) && /question/.test(e.message), "rm of a stage with a question is refused");
    // transfer: export → import into another plan — numbers, state, answers, redirects; sync → mirror; publish to the "server"
    const ex = C.exportPlan(qs, L0, "q", { logs: true });
    assert.equal(ex.questions.length, 6); assert.equal(ex.question_events.length, 4);
    const { events: e1, logs: l1, baselines: b1, closes: c1, parks: p1, questions: qq1, question_events: qe1, ...pl1 } = ex;
    C.importPlan(qs, L0, { name: "q2", plan: { ...pl1, uid: undefined }, events: e1, logs: l1, closes: c1, parks: p1, questions: qq1, question_events: qe1 });
    const iv = C.questionsView(qs, L0, { plan: "q2", state: "all" }).rows;
    assert.deepEqual(iv.map((r) => `${r.id}:${r.state}`).sort(), ["q2/Q-1:answered", "q2/Q-2:dropped", "q2/Q-3:answered", "q2/Q-4:open", "q2/Q-5:open", "q2/Q-6:open"], "import: numbers and states");
    assert.ok(iv.find((r) => r.n === 3).routes.length === 1 && C.rows(qs, L0, "q2").rows.find((r) => r.key === "b").waitingOwner, "import: the redirect and \"waits for a decision\"");
    // the transfer shape: an answer without a text and an option, an option outside the list, a drop without a reason are refused; the list ?plan= missing / someone else's — the same not_found
    const qbad = (qe) => () => C.importPlan(qs, L0, { name: "q3", plan: { ...pl1, uid: undefined }, questions: qq1, question_events: qe });
    const q1u = qq1.find((q) => q.n === 4).uid;
    assert.throws(qbad([{ question_uid: q1u, ev: "answer", at: "2026-11-09" }]), code("invalid"), "an answer without a text and an option");
    assert.throws(qbad([{ question_uid: q1u, ev: "drop", at: "2026-11-09" }]), code("invalid"), "a drop without a reason");
    assert.throws(qbad([{ question_uid: qq1.find((q) => q.n === 1).uid, ev: "answer", option: 3, at: "2026-11-09" }]), code("invalid"), "an option outside the list");
    assert.throws(() => C.questionsView(qs, L0, { plan: "nope" }), code("not_found"), "list: no plan — not_found");
    const srv = newStore("q-srv.db");
    const sown = { actor: C.withActor(srv, { id: "11", email: "own@x.ru", name: "Olga" }), via: "cli" };
    const pub = C.exportPlan(qs, L0, "q", { logs: true });
    const { events: e2, logs: l2, baselines: b2, closes: c2, parks: p2, questions: qq2, question_events: qe2, ...pl2 } = pub;
    const up = C.upsertPlan(srv, sown, { name: "q", plan: pl2, events: e2, logs: l2, baselines: b2, closes: c2, parks: p2, questions: qq2, question_events: qe2 });
    assert.equal(up.created, true);
    assert.equal(C.upsertPlan(srv, sown, { name: "q", plan: pl2, events: e2, logs: l2, baselines: b2, closes: c2, parks: p2, questions: qq2, question_events: qe2 }).added, 0, "a repeated publish has no duplicates");
    assert.equal(C.questionsView(srv, sown, { plan: "q", state: "all" }).rows.length, 6, "publish: questions on the server");
    const mir = newStore("q-mir.db");
    await C.createMirror(mir, "q", "http://srv", async (cur) => JSON.parse(JSON.stringify(C.syncPlan(srv, sown, "q", cur))));
    assert.equal(C.questionsView(mir, L0, { plan: "q", state: "all" }).rows.length, 6, "mirror: questions by sync");
    assert.equal(C.rows(mir, L0, "q").rows.find((r) => r.key === "b").waitingOwner, true, "mirror: \"waits for a decision\"");
    C.answerQuestion(srv, sown, "q", "Q-5", { text: "an answer on the server" });
    await C.refreshMirror(mir, "q", async (cur) => JSON.parse(JSON.stringify(C.syncPlan(srv, sown, "q", cur))));
    assert.equal(C.rows(mir, L0, "q").rows.find((r) => r.key === "b").waitingOwner, false, "mirror: the answer is reloaded by the cursor");
    assert.throws(() => C.answerQuestion(mir, L0, "q", "Q-6", { text: "into the mirror" }), code("conflict"), "a write into a mirror: the core refuses");
    // changing an answer and reopening go by sync: the mirror sees the current state, the old answer and the reopen (reopen is transferred)
    C.answerQuestion(srv, sown, "q", "Q-5", { text: "the answer changed on the server" });
    C.reopenQuestion(srv, sown, "q", "Q-5", { why: "reopened on the server" });
    await C.refreshMirror(mir, "q", async (cur) => JSON.parse(JSON.stringify(C.syncPlan(srv, sown, "q", cur))));
    const mv = C.questionView(mir, L0, "q", "Q-5");
    assert.deepEqual([mv.state, mv.past.map((x) => x.kind), mv.can.reopen, mv.can.answer], ["open", ["answer", "answer", "reopen"], false, false], "mirror: the change and the reopen are reloaded; no writes into the mirror");
    assert.equal(C.rows(mir, L0, "q").rows.find((r) => r.key === "b").waitingOwner, true, "mirror: reopened — the stage waits again");
    // migration: a review by the old code (as an event) — a hanging one becomes an open question when the base is opened; not one cleared by a later event,
    // one on a dropped stage, or one already converted
    const pu = qs.db.prepare("select uid from plans where name = 'q'").get().uid, iu = (k) => qs.db.prepare("select uid from items where plan = 'q' and key = ?").get(k).uid;
    C.addItem(qs, own, "q", { key: "d", track: "A", title: "stage d", dur: 1 }); C.addItem(qs, own, "q", { key: "e", track: "A", title: "stage e", dur: 1 }); C.addItem(qs, own, "q", { key: "f", track: "A", title: "stage f", dur: 1 });
    const oldEv = (k, ev, why = null) => qs.db.prepare("insert into events (plan, at, key, ev, why, recorded_at, uid, plan_uid, item_uid, actor_user_id, via) values ('q', '2026-11-05', ?, ?, ?, ?, ?, ?, ?, '12', 'cli')").run(k, ev, why, new Date().toISOString(), crypto.randomUUID(), pu, iu(k));
    oldEv("d", "review", "a hanging question of the old code: stage d — take it? I recommend yes, waiting costs a day");
    oldEv("e", "review", "a cleared question: a start after it"); oldEv("e", "start");
    oldEv("f", "review", "a question on a dropped stage"); oldEv("f", "drop", "dropped");
    qs.db.close();
    const qs2 = C.openStore(qs.path);
    // closing a plan with an open question is refused with the list; --force closes anyway
    C.initPlan(qs2, L0, { name: "qc", title: "Close with a question" });
    C.askQuestion(qs2, L0, "qc", { text: "a plan question without stages: closing must name it, not bury it" });
    assert.throws(() => C.closePlan(qs2, L0, "qc", { why: "the end" }), (e) => code("conflict")(e) && /open questions:\n  qc\/Q-1/.test(e.message), "close: an open question is refused");
    assert.equal(C.closePlan(qs2, L0, "qc", { why: "the end", force: true }).closed, true, "close --force closes anyway");
    // a draft copies questions with their state; the migration does not turn a draft's hanging review into a question (the draft has its own copies)
    const dr = C.createDraft(qs2, L0, "q", { as: "q~d" });
    const dq = C.questionsView(qs2, L0, { plan: "q~d", state: "all" }).rows;
    assert.equal(dq.length, C.questionsView(qs2, L0, { plan: "q", state: "all" }).rows.length, "draft: questions copied");
    assert.ok(dq.every((r) => !qs2.db.prepare("select 1 from questions q join plans p on p.uid = q.plan_uid where q.uid = ? and p.name = 'q'").get(r.uid)), "draft: the question uids are its own");
    qs2.db.close();
    const qs3 = C.openStore(qs.path);
    assert.equal(C.questionsView(qs3, L0, { plan: "q~d", state: "all" }).rows.length, dq.length, "draft: reopening the base creates no questions from reviews");
    assert.ok(dr.name === "q~d");
    // changing an answer and reopening: an answer to an answered one is a new record (the current is the last, the old ones are past); prev guards against
    // a race; the right to change is as for an answer, to reopen as for a drop (and the asker); an answer to a dropped one is refused; the report has changed / reopened
    const qx = C.askQuestion(qs3, bob, "q", { text: "a question for changing the answer: take the window on Saturday or on Sunday?", items: ["c"], options: ["Saturday", "Sunday"] });
    const ax = C.answerQuestion(qs3, own, "q", qx.id.split("/")[1], { option: 1, prev: "none" });
    assert.equal(ax.changed, undefined, "the first answer is not a change");
    const vx0 = C.questionView(qs3, own, "q", qx.id.split("/")[1]);
    assert.deepEqual([vx0.can.answer, vx0.can.reopen, vx0.can.drop, vx0.can.redirect], [true, true, false, false], "can: an answered one — change and reopen");
    assert.throws(() => C.answerQuestion(qs3, carl, "q", qx.id.split("/")[1], { option: 2 }), code("forbidden"), "changing the answer: not allowed for a non-addressee");
    assert.throws(() => C.answerQuestion(qs3, own, "q", qx.id.split("/")[1], { option: 2, prev: "none" }), code("conflict"), "prev: the answer changed — refused");
    const cx = C.answerQuestion(qs3, own, "q", qx.id.split("/")[1], { option: 2, prev: vx0.answer.uid });
    assert.deepEqual([cx.changed, cx.was.text, cx.was.option], [true, "Saturday", 1], "change: the old answer in the result");
    const vx1 = C.questionView(qs3, own, "q", qx.id.split("/")[1]);
    assert.deepEqual([vx1.answer.text, vx1.answer.option, vx1.past.length, vx1.past[0].kind, vx1.past[0].text], ["Sunday", 2, 1, "answer", "Saturday"], "the current is the last, the old is in past");
    assert.equal(C.rows(qs3, L0, "q").rows.find((r) => r.key === "c").waitingOwner, true, "c: Q-4 is still open");
    assert.throws(() => C.reopenQuestion(qs3, carl, "q", qx.id.split("/")[1], { why: "someone else's" }), (e) => code("forbidden")(e) && /reopening the question/.test(e.message), "reopening: not the asker, not the addressee, not the owner — not allowed");
    assert.throws(() => C.reopenQuestion(qs3, bob, "q", qx.id.split("/")[1], {}), code("invalid"), "reopening needs a reason");
    const ox = C.reopenQuestion(qs3, bob, "q", qx.id.split("/")[1], { why: "the answer is outdated" });
    assert.deepEqual([ox.state, ox.was], ["open", "answered"], "the asker reopens their own");
    assert.throws(() => C.reopenQuestion(qs3, own, "q", qx.id.split("/")[1], { why: "again" }), code("conflict"), "an open one is not reopened");
    const vx2 = C.questionView(qs3, own, "q", qx.id.split("/")[1]);
    assert.deepEqual([vx2.state, vx2.answer, vx2.past.map((x) => x.kind), vx2.to.key], ["open", undefined, ["answer", "answer", "reopen"], "own"], "reopened: no answer, the history is in past, the same addressee");
    C.dropQuestion(qs3, own, "q", qx.id.split("/")[1], { why: "no longer relevant" });
    assert.throws(() => C.answerQuestion(qs3, own, "q", qx.id.split("/")[1], { text: "too late" }), (e) => code("conflict")(e) && /reopen it first/.test(e.message), "an answer to a dropped one: refused with a hint");
    C.reopenQuestion(qs3, own, "q", qx.id.split("/")[1], { why: "came back" });
    C.answerQuestion(qs3, own, "q", qx.id.split("/")[1], { text: "finally — Saturday" });
    const rx = C.reportView(qs3, L0, { from: C.todayTz(), plan: "q" }).questions;
    assert.ok(rx.changed.some((r) => r.id === qx.id && r.was === "Saturday" && r.answer === "Sunday"), "report: changed — before and after");
    assert.deepEqual(rx.reopened.filter((r) => r.id === qx.id).map((r) => r.was), ["answered", "dropped"], "report: reopened — from which state");
    assert.deepEqual(rx.resolved.filter((r) => r.id === qx.id).map((r) => r.state), ["answered", "dropped", "answered"], "report: resolved — every closing of an open one");
    const fx = C.feedView(qs3, L0, { plan: "q", kind: "question" }).rows.filter((r) => r.id === qx.id && r.ev !== "ask").map((r) => r.ev).reverse(); // asked and answered in the same ms — the order between journals is not set
    assert.deepEqual(fx, ["answer", "reanswer", "reopen", "unask", "reopen", "answer"], "feed: reanswer and reopen");
    const jx = C.itemView(qs3, L0, "q", "c").events.filter((e) => e.why?.startsWith(`${qx.id.split("/")[1]}:`)).map((e) => e.ev);
    assert.deepEqual(jx, ["ask", "answer", "reanswer", "reopen", "unask", "reopen", "answer"], "the stage journal: reanswer and reopen");
    // transfer: the order of continuation is checked — an answer to a dropped one, a reopen of an open one, reopen not on redirect — refused
    const exq = C.exportPlan(qs3, L0, "q", { logs: true });
    const { events: e3, logs: l3, baselines: b3, closes: c3, parks: p3, questions: qq3, question_events: qe3, ...pl3 } = exq;
    assert.ok(qe3.some((e) => e.reopen === true && e.ev === "redirect"), "export: a reopen is a redirect with reopen");
    C.importPlan(qs3, L0, { name: "q5", plan: { ...pl3, uid: undefined }, events: e3, logs: l3, closes: c3, parks: p3, questions: qq3, question_events: qe3 });
    const ivx = C.questionView(qs3, L0, "q5", qx.id.split("/")[1]);
    assert.deepEqual([ivx.state, ivx.answer.text, ivx.past.length], ["answered", "finally — Saturday", 5], "import: the state and the history of changes");
    const xq = qq3.find((q) => q.n === 4).uid, bad3 = (qe) => () => C.importPlan(qs3, L0, { name: "q6", plan: { ...pl3, uid: undefined }, questions: qq3, question_events: qe });
    assert.throws(bad3([{ question_uid: xq, ev: "drop", at: "2026-11-09", text: "dropped" }, { question_uid: xq, ev: "answer", at: "2026-11-09", text: "to a dropped one" }]), code("invalid"), "transfer: an answer to a dropped one");
    assert.throws(bad3([{ question_uid: xq, ev: "redirect", reopen: true, to: "own", at: "2026-11-09" }]), code("invalid"), "transfer: a reopen of an open one");
    assert.throws(bad3([{ question_uid: xq, ev: "answer", reopen: true, text: "x", at: "2026-11-09" }]), code("invalid"), "transfer: reopen not on redirect");
    qs3.db.close();
    for (const x of [srv, mir]) x.db.close();
}
// ── "For me" (meView, the first page): questions to me, my stages by group, my open questions to others; without an account nothing is mine ──
{
    const C = await import("../src/core.mjs");
    const ms = newStore("me.db");
    const L0 = { actor: null, via: "cli" };
    const own = { actor: C.withActor(ms, { id: "21", email: "own@x.ru", name: "Olga" }), via: "cli" };
    const bob = { actor: C.withActor(ms, { id: "22", email: "bob@x.ru", name: "Bob" }), via: "ui" };
    C.initPlan(ms, own, { name: "me", title: "Mine" }); C.upsertTrack(ms, own, "me", { key: "A", title: "A" });
    for (const k of ["a", "b", "c", "d", "e"]) C.addItem(ms, own, "me", { key: k, track: "A", title: `stage ${k}`, dur: 1, who: "bob" });
    const ago = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    C.addEvent(ms, bob, "me", "a", { ev: "start" });
    C.addEvent(ms, bob, "me", "b", { ev: "start", at: ago });
    C.addEvent(ms, bob, "me", "c", { ev: "start" }); C.addEvent(ms, bob, "me", "c", { ev: "deployed" });
    const toOwn = C.askQuestion(ms, bob, "me", { text: "bob asks the owner about stage e", items: ["e"] });
    const toBob = C.askQuestion(ms, own, "me", { text: "the owner asks bob, no stage", to: "bob" });
    const none = C.meView(ms, L0);
    assert.deepEqual([none.kind, none.me, none.questions, none.asked, none.stages], ["me", null, [], [], []], "me: without an account nothing is mine");
    assert.ok(Array.isArray(C.plansIndexView(ms, L0)) && C.plansIndexView(ms, L0).some((p) => p.name === "me"), "me: the sections panel still gets the plans (plansIndexView)");
    const mb = C.meView(ms, bob);
    assert.deepEqual(mb.questions.map((r) => r.id), [toBob.id], "me: questions addressed to me");
    assert.equal(mb.questions[0].can.answer, true, "me: the card carries can, as in Questions");
    assert.deepEqual(mb.asked.map((r) => r.id), [toOwn.id], "me: my open questions to others");
    assert.deepEqual(Object.fromEntries(mb.stages.map((r) => [r.key, r.kind])), { a: "progress", b: "stale", c: "observe", e: "owner" }, "me: my stages by group, a planned one is not there");
    const mo = C.meView(ms, own);
    assert.deepEqual([mo.questions.map((r) => r.id), mo.asked.map((r) => r.id)], [[toOwn.id], [toBob.id]], "me: the owner — to the plan owner is to me");
    assert.ok(!mo.stages.some((r) => r.key === "e"), "me: a stage waiting only for my answer is not repeated under my stages");
    assert.ok(!C.hangingView(ms, bob, { mine: true }).rows.some((r) => r.kind === "progress"), "hanging --mine: no progress rows (unchanged)");
    C.answerQuestion(ms, bob, "me", toBob.id.split("/")[1], { text: "done" });
    assert.deepEqual([C.meView(ms, bob).questions, C.meView(ms, own).asked], [[], []], "me: an answered question leaves both lists");
    // a third account sees nothing of the others' private plans, even with a stage assigned to them or a question addressed to them
    const eve = { actor: C.withActor(ms, { id: "23", email: "eve@x.ru", name: "Eve" }), via: "ui" };
    C.initPlan(ms, own, { name: "priv", title: "Private" }); C.upsertTrack(ms, own, "priv", { key: "A", title: "A" });
    C.addItem(ms, own, "priv", { key: "p1", track: "A", title: "private stage", dur: 1, who: "eve" });
    ms.db.prepare("update plans set visibility = 'private' where name = 'priv'").run();
    const me3 = C.meView(ms, eve);
    assert.ok(!me3.stages.some((r) => r.plan === "priv") && !me3.questions.some((r) => String(r.id).startsWith("priv/")), "me: a private plan of another is not in my view");
    ms.db.close();
}
// ── chat bridge: the bridge's identity is a directory person by email (case-insensitive) with an account; via = chat in the journal and views ──
{
    const C = await import("../src/core.mjs");
    assert.ok(C.VIAS.has("chat") && C.FEED_VIAS.has("chat"), "chat bridge: VIAS and the feed filter accept chat");
    const bs = newStore("bridge.db");
    const L0b = { actor: null, via: "cli" };
    const ownb = { actor: C.withActor(bs, { id: "21", email: "own@br.example", name: "Owner" }), via: "cli" };
    C.initPlan(bs, ownb, { name: "b", title: "Bridge" }); C.upsertTrack(bs, ownb, "b", { key: "A", title: "A" });
    C.addItem(bs, ownb, "b", { key: "i", track: "A", title: "stage", dur: 1 });
    C.withActor(bs, { id: "22", email: "olga@br.example", name: "Olga" });
    bs.db.exec("insert into people (key, name, sort, kind, email, account_id) values ('bot','Bot',90,'agent','bot@br.example','29'),('noid','No account',91,'human','noid@br.example',null)");
    const oa = C.bridgeActor(bs, " OLGA@BR.EXAMPLE ");
    assert.deepEqual([oa.id, oa.name, oa.roles], ["22", "Olga", []], "chat bridge: the identity is a directory person, email case-insensitive, roles empty");
    assert.equal(C.bridgeActor(bs, "bot@br.example"), null, "chat bridge: an agent with that email is not a bridge identity");
    assert.equal(C.bridgeActor(bs, "noid@br.example"), null, "chat bridge: a person without an account is not an identity");
    assert.equal(C.bridgeActor(bs, "gone@nowhere.example"), null, "chat bridge: an unknown email is null");
    assert.equal(C.bridgeActor(bs, ""), null, "chat bridge: an empty email is null");
    assert.equal(C.bridgeActor(bs, undefined), null, "chat bridge: no header is null");
    // a write through the bridge: ctx from bridgeActor, via chat — the author in the journal and in the question view
    C.askQuestion(bs, ownb, "b", { text: "a question for the bridge: roll out on Saturday or wait for Monday, the recommendation is Saturday", to: "olga" });
    const bctx = { actor: C.withActor(bs, oa), via: "chat" };
    C.answerQuestion(bs, bctx, "b", "Q-1", { text: "rolling out" });
    assert.deepEqual(Object.values(bs.db.prepare("select actor_user_id a, via from question_events order by id desc limit 1").get()), ["22", "chat"], "chat bridge: the journal has the addressee's account, via chat");
    assert.equal(C.questionView(bs, bctx, "b", "Q-1").answer.via, "chat", "chat bridge: the question view carries via chat");
    assert.ok(C.feedView(bs, L0b, { via: "chat" }).rows.some((r) => r.ev === "answer" && r.via === "chat"), "chat bridge: feed: the filter ?via=chat finds the answer from the chat");
    // old code (VIAS without chat) on a base with via = chat: the base opens, the row reads as text with the old fallback "legacy", no crash
    const OLD_VIAS = new Set(["ui", "cli", "agent", "legacy"]);
    const bs2 = C.openStore(bs.path);
    assert.ok(bs2.db.prepare("select via from question_events where via = 'chat'").all().length > 0, "chat bridge: the base with via chat opened");
    for (const r of bs2.db.prepare("select via from question_events").all()) assert.equal(OLD_VIAS.has(r.via) ? r.via : "legacy", "legacy", "chat bridge: the old reading falls back to legacy, no refusal");
    assert.equal(C.rows(bs2, L0b, "b").rows.length > 0, true, "chat bridge: old code builds the rollup of a base with via chat");
    bs2.db.close(); bs.db.close();
}
// ── question parts: a question of 1…10 parts, checks, answers by part, the rollup (a partial answer keeps it open), views, transfer ──
{
    const C = await import("../src/core.mjs");
    const ps = newStore("pq.db");
    const L0 = { actor: null, via: "cli" };
    const own = { actor: C.withActor(ps, { id: "31", email: "own@x.ru", name: "Olga" }), via: "cli" };
    const bob = { actor: C.withActor(ps, { id: "32", email: "bob@x.ru", name: "Bob" }), via: "ui" };
    C.initPlan(ps, own, { name: "pq", title: "Parts" }); C.upsertTrack(ps, own, "pq", { key: "A", title: "A" });
    C.addItem(ps, own, "pq", { key: "b", track: "A", title: "stage b", dur: 1 });
    const Q = (n) => C.questionView(ps, L0, "pq", `Q-${n}`);
    const waiting = (k) => C.rows(ps, L0, "pq").rows.find((r) => r.key === k).waitingOwner;
    const qcount = () => ps.db.prepare("select count(*) n from questions").get().n;
    // a question of parts: a shared context and two parts — titles, options with a description, a recommendation; in the base, questions.parts without options/rec
    const ctx = "Requirements check app!4637";
    const q1 = C.askQuestion(ps, bob, "pq", { text: ctx, parts: [
        { title: "E-75", text: "phase 2 moves completed_at — does that break decision 34?", options: [{ label: "defect", description: "check and fix" }, { label: "fine" }], rec: { options: [1] } },
        { title: "E-83", text: "dataflow.trigger — an order source or a class?", options: [{ label: "source" }, { label: "class" }], rec: { options: [1] } }] });
    assert.deepEqual([q1.n, q1.total], [1, 2], "ask with parts: one question of two parts");
    const v1 = Q(q1.n);
    assert.deepEqual([v1.total, v1.answered, v1.state], [2, 0, "open"], "view: two parts, not answered");
    assert.deepEqual(v1.parts.map((p) => [p.n, p.title, p.multi, p.options.map((o) => o.label)]),
        [[1, "E-75", false, ["defect", "fine"]], [2, "E-83", false, ["source", "class"]]], "view: parts, titles and options");
    assert.deepEqual([v1.parts[0].options[0].description, v1.parts[0].rec], ["check and fix", { options: [1] }], "view: the option's description and the part's recommendation");
    assert.equal(v1.options.length, 0, "a multi-part question has an empty options field");
    const row1 = ps.db.prepare("select parts, options, rec from questions where n = ?").get(q1.n);
    assert.deepEqual([JSON.parse(row1.parts).length, row1.options, row1.rec], [2, null, null], "in the base: parts in parts, the question's options/rec are empty");
    // refusals of the part checks: an empty text, repeated labels, a recommendation number, several recommendations without multi, >10 parts, >Q_OPTIONS_MAX
    const askBad = (parts, re = /part/) => () => C.askQuestion(ps, bob, "pq", { text: "a bad question: the part checks refuse it", parts });
    const n0 = qcount();
    assert.throws(askBad([{ text: "ok" }, { text: "  " }], /part 2/), code("invalid"), "an empty part text: invalid with the part number");
    assert.throws(askBad([{ text: "ok", options: [{ label: "a" }, { label: "a" }] }], /labels/), code("invalid"), "repeated labels in a part");
    assert.throws(askBad([{ text: "ok", options: [{ label: "a" }, { label: "b" }], rec: { options: [3] } }], /part 1/), code("invalid"), "a recommendation number outside the options");
    assert.throws(askBad([{ text: "ok", options: [{ label: "a" }, { label: "b" }], rec: { options: [1, 2] } }], /multi/), code("invalid"), "several recommendations without multi");
    assert.throws(askBad(Array.from({ length: 11 }, (_, i) => ({ text: `part ${i + 1}` }))), code("invalid"), "more than 10 parts");
    assert.throws(askBad([{ text: "ok", options: Array.from({ length: 21 }, (_, i) => ({ label: `v${i}` })) }]), code("invalid"), "more options than Q_OPTIONS_MAX");
    assert.throws(askBad([{ text: "ok", title: "x".repeat(61) }]), code("invalid"), "a title longer than 60");
    assert.throws(askBad([]), code("invalid"), "an empty list of parts");
    assert.throws(() => C.askQuestion(ps, bob, "pq", { text: "a mix", options: ["a"], parts: [{ text: "part" }] }), code("invalid"), "question options together with parts are refused");
    assert.equal(qcount(), n0, "part refusals do not write the question");
    // a question of the old form: one part without new properties and with the question's text — the old columns text/options/rec, parts = null
    const q2 = C.askQuestion(ps, bob, "pq", { text: "Take the window on Saturday?", parts: [{ text: "Take the window on Saturday?", options: [{ label: "Saturday" }, { label: "Sunday" }], rec: { text: "Saturday" } }] });
    const row2 = ps.db.prepare("select parts, options, rec from questions where n = ?").get(q2.n);
    assert.deepEqual([row2.parts, row2.options, row2.rec], [null, JSON.stringify(["Saturday", "Sunday"]), "Saturday"], "one simple part: the old write form");
    const v2 = Q(q2.n);
    assert.deepEqual([v2.total, v2.parts.length, v2.parts[0].text, v2.parts[0].options.map((o) => o.label), v2.parts[0].rec, v2.options],
        [1, 1, "Take the window on Saturday?", ["Saturday", "Sunday"], { text: "Saturday" }, ["Saturday", "Sunday"]], "the old form reads as one part; the options/answer fields are as before");
    const q2b = C.askQuestion(ps, bob, "pq", { text: "a shared context", parts: [{ text: "the question itself as one part", options: [{ label: "a" }] }] });
    const row2b = ps.db.prepare("select parts, text, options from questions where n = ?").get(q2b.n);
    assert.equal(row2b.text, "a shared context", "one part with a different context: the context is not lost");
    assert.equal(JSON.parse(row2b.parts)[0].text, "the question itself as one part", "one part with a different context is written as parts");
    const q2c = C.askQuestion(ps, bob, "pq", { text: "the question itself", parts: [{ text: "the question itself", options: [{ label: "a" }] }] });
    const row2c = ps.db.prepare("select parts, text, options from questions where n = ?").get(q2c.n);
    assert.deepEqual([row2c.parts, row2c.text, row2c.options], [null, "the question itself", JSON.stringify(["a"])], "one simple part with the same text: the old form");
    // an old-form answer to a one-part question is an answer to part 1 (as before); the label text and the number go into the record's old columns
    const a2 = C.answerQuestion(ps, own, "pq", `Q-${q2.n}`, { option: 1 });
    assert.equal(a2.state, "answered", "an answer without parts to one part: as before");
    const v2a = Q(q2.n);
    assert.deepEqual([v2a.answered, v2a.parts[0].answer.options, v2a.parts[0].answer.text], [1, [1], "Saturday"], "an answer without parts is an answer to part 1");
    const row2a = ps.db.prepare("select text, option, parts from question_events where ev = 'answer' and question_uid = (select uid from questions where n = ?)").get(q2.n);
    assert.deepEqual([row2a.text, row2a.option, row2a.parts], ["Saturday", 1, null], "an answer without parts is written in the old form");
    // three parts on stage b: a partial answer keeps the question open and the stage waiting; the last part closes it
    const q3 = C.askQuestion(ps, bob, "pq", { text: "Three decisions on stage b", items: ["b"], parts: [
        { title: "P1", text: "first: take the option?", options: [{ label: "yes" }, { label: "no" }] },
        { title: "P2", text: "second: how many?", options: [{ label: "one" }, { label: "two" }] },
        { title: "P3", text: "third: a free answer without options" }] });
    assert.equal(waiting("b"), true, "a question of parts holds the stage");
    const pa = C.answerQuestion(ps, own, "pq", `Q-${q3.n}`, { parts: [{ n: 1, options: [2] }, { n: 3, text: "decide in C" }] });
    assert.deepEqual([pa.state, pa.answered, pa.total], ["open", 2, 3], "a partial answer does not close the question");
    const v3 = Q(q3.n);
    assert.deepEqual([v3.state, v3.answered], ["open", 2], "view: 2 of 3 answered");
    assert.deepEqual([v3.parts[0].answer.options, v3.parts[2].answer.text, v3.parts[1].answer], [[2], "decide in C", undefined], "view: answers by part, an unanswered one has no answer");
    assert.equal(waiting("b"), true, "a partial answer does not release the stage");
    assert.throws(() => C.answerQuestion(ps, own, "pq", `Q-${q3.n}`, { text: "without a part" }), (e) => code("invalid")(e) && /--part N/.test(e.message), "an answer without parts to a multi-part one: refused with the hint --part N");
    const pb = C.answerQuestion(ps, own, "pq", `Q-${q3.n}`, { parts: [{ n: 2, options: [1] }] });
    assert.equal(pb.state, "answered", "the last part closes the question");
    assert.equal(waiting("b"), false, "an answered question clears \"waits for a decision\"");
    // refusals of answers by part: a number outside the parts, two options without multi, a number outside the options, an empty part, a repeated part, the same answer
    const ansBad = (parts) => () => C.answerQuestion(ps, own, "pq", `Q-${q3.n}`, { parts });
    assert.throws(ansBad([{ n: 4, text: "no such part" }]), code("invalid"), "a part number outside the question");
    assert.throws(ansBad([{ n: 1, options: [1, 2] }]), code("invalid"), "two options for a part without multi");
    assert.throws(ansBad([{ n: 1, options: [3] }]), code("invalid"), "an option number outside the part's list");
    assert.throws(ansBad([{ n: 2 }]), code("invalid"), "a named part without an option and a text");
    assert.throws(ansBad([{ n: 1, text: "a" }, { n: 1, text: "b" }]), code("invalid"), "a part named twice");
    assert.throws(ansBad([{ n: 2, options: [1] }]), (e) => code("invalid")(e) && /nothing to change/.test(e.message), "the answer equals the current one: nothing to change");
    assert.throws(ansBad([{ n: 1 }]), code("invalid"), "an empty answer by part");
    // a free text instead of an option is allowed for a part with options; changing one part does not touch the others
    const pc = C.answerQuestion(ps, own, "pq", `Q-${q3.n}`, { parts: [{ n: 1, text: "a free answer instead of an option" }] });
    assert.equal(pc.state, "answered", "a free text for a part with options is accepted");
    const v3c = Q(q3.n);
    assert.deepEqual([v3c.parts[0].answer.text, v3c.parts[0].answer.options], ["a free answer instead of an option", []], "the current answer of part 1 is the free text");
    assert.deepEqual([v3c.parts[1].answer.options, v3c.parts[2].answer.text], [[1], "decide in C"], "the other parts did not change");
    assert.equal(v3c.past.some((x) => x.kind === "answer"), true, "the part's old answer is in the history");
    // prev: the uid of the last answer record after the boundary; a stale one is refused
    assert.throws(() => C.answerQuestion(ps, own, "pq", `Q-${q3.n}`, { parts: [{ n: 2, options: [2] }], prev: "none" }), code("conflict"), "prev: there were answers already — refused");
    const pd = C.answerQuestion(ps, own, "pq", `Q-${q3.n}`, { parts: [{ n: 2, options: [2] }], prev: v3c.parts[0].answer.uid });
    assert.equal(pd.state, "answered", "prev: the fresh uid of the last answer — the write goes through");
    // one part written into parts (a title): the old options/rec come from the part, an answer without parts is an answer to part 1
    const q6 = C.askQuestion(ps, bob, "pq", { text: "One part with a title", parts: [{ title: "T", text: "A question with a title and options", options: [{ label: "x" }, { label: "y" }], rec: { options: [2] } }] });
    assert.notEqual(ps.db.prepare("select parts from questions where n = ?").get(q6.n).parts, null, "one part with a title is written into parts");
    const v6 = Q(q6.n);
    assert.deepEqual([v6.options, v6.parts[0].title, v6.rec, v6.parts[0].rec], [["x", "y"], "T", "y", { options: [2] }], "one part in parts: the old options/rec fields come from the part");
    C.answerQuestion(ps, own, "pq", `Q-${q6.n}`, { option: 2 });
    const v6a = Q(q6.n);
    assert.deepEqual([v6a.state, v6a.answered, v6a.parts[0].answer.options], ["answered", 1, [2]], "an answer without parts to one part is an answer to part 1");
    // a multi part: several options and several recommendations are allowed
    const q7 = C.askQuestion(ps, bob, "pq", { text: "A multi part", parts: [{ text: "what do we take?", options: [{ label: "a" }, { label: "b" }, { label: "c" }], multi: true, rec: { options: [1, 2] } }] });
    C.answerQuestion(ps, own, "pq", `Q-${q7.n}`, { parts: [{ n: 1, options: [1, 3] }] });
    const v7 = Q(q7.n);
    assert.deepEqual([v7.state, v7.parts[0].multi, v7.parts[0].answer.options, v7.parts[0].rec], ["answered", true, [1, 3], { options: [1, 2] }], "a multi part: several options in the answer");
    // reopening: the current answers of the parts are cleared, the question is open again and the stage waits; the history is in past
    C.reopenQuestion(ps, bob, "pq", `Q-${q3.n}`, { why: "the decisions are outdated" });
    const v3r = Q(q3.n);
    assert.deepEqual([v3r.state, v3r.answered, v3r.parts.map((p) => p.answer)], ["open", 0, [undefined, undefined, undefined]], "reopening clears the parts' current answers");
    assert.ok(v3r.past.some((x) => x.kind === "reopen"), "the reopen is in the history");
    assert.equal(waiting("b"), true, "a reopened question holds the stage again");
    // an answer record of the old code (without parts) on a multi-part question is an answer to part 1
    const pu = ps.db.prepare("select uid from plans where name = 'pq'").get().uid, q3u = ps.db.prepare("select uid from questions where n = ?").get(q3.n).uid;
    ps.db.prepare(`insert into question_events (uid, question_uid, plan, plan_uid, ev, text, option, to_key, at, recorded_at, actor_user_id, via)
        values (?, ?, 'pq', ?, 'answer', 'yes', 1, 'own', ?, ?, '31', 'legacy')`).run(crypto.randomUUID(), q3u, pu, C.todayTz(), new Date().toISOString());
    const v3l = Q(q3.n);
    assert.deepEqual([v3l.answered, v3l.parts[0].answer.text, v3l.parts[0].answer.options, v3l.state], [1, "yes", [1], "open"], "an old answer record is an answer to part 1");
    // transfer: export → import carries the question's parts and the answers by part; publish and a draft too
    const ex = C.exportPlan(ps, L0, "pq", { logs: true });
    assert.equal(ex.questions.find((q) => q.n === q1.n).parts.length, 2, "export: the question's parts");
    assert.ok(ex.question_events.some((e) => Array.isArray(e.parts) && e.parts.some((a) => a.n === 3 && a.text === "decide in C")), "export: answers by part");
    const { events: e1, logs: l1, baselines: b1, closes: c1, parks: p1, questions: qq1, question_events: qe1, ...pl1 } = ex;
    C.importPlan(ps, L0, { name: "pq2", plan: { ...pl1, uid: undefined }, events: e1, logs: l1, closes: c1, parks: p1, questions: qq1, question_events: qe1 });
    const iv = C.questionsView(ps, L0, { plan: "pq2", state: "all" }).rows;
    const iv1 = iv.find((r) => r.n === q1.n), iv3 = iv.find((r) => r.n === q3.n);
    assert.deepEqual([iv1.total, iv1.parts[1].title, iv1.parts[1].text], [2, "E-83", "dataflow.trigger — an order source or a class?"], "import: the question's parts");
    assert.deepEqual([iv3.answered, iv3.parts[0].answer.text, iv3.state], [1, "yes", "open"], "import: answers by part and the state");
    const srv = newStore("pq-srv.db");
    const sown = { actor: C.withActor(srv, { id: "31", email: "own@x.ru", name: "Olga" }), via: "cli" };
    C.upsertPlan(srv, sown, { name: "pq", plan: pl1, events: e1, logs: l1, closes: c1, parks: p1, questions: qq1, question_events: qe1 });
    assert.deepEqual(C.questionsView(srv, sown, { plan: "pq", state: "all" }).rows.find((r) => r.n === q1.n).parts.map((p) => p.title), ["E-75", "E-83"], "publish: parts on the server");
    const mir = newStore("pq-mir.db");
    await C.createMirror(mir, "pq", "http://srv", async (cur) => JSON.parse(JSON.stringify(C.syncPlan(srv, sown, "pq", cur))));
    assert.deepEqual(C.questionsView(mir, L0, { plan: "pq", state: "all" }).rows.find((r) => r.n === q1.n).parts.map((p) => p.title), ["E-75", "E-83"], "mirror: parts by sync");
    const dr = C.createDraft(ps, own, "pq", { as: "pq~own" });
    const dv = C.questionsView(ps, L0, { plan: dr.name, state: "all" }).rows.find((r) => r.n === q1.n);
    assert.deepEqual([dv.total, dv.parts[0].title], [2, "E-75"], "draft: the question's parts");
    // the Gantt and show of a stage: the short question view carries the parts and "k of n answered"
    const gb = C.planView(ps, L0, "pq").items.find((i) => i.key === "b").questions.find((q) => q.n === q3.n);
    assert.deepEqual([gb.total, gb.answered, gb.parts.length], [3, 1, 3], "Gantt: the question has parts, answered and total");
    assert.ok(C.itemView(ps, L0, "pq", "b").item.questions.find((q) => q.n === q3.n).parts[0].answer, "show of a stage: a part's answer in the short view");
    ps.db.close(); srv.db.close(); mir.db.close();
}
// ── a stage's "remaining": the item_now journal, the current one is the last record, rights as for an event, views, feed, transfer, mirror ──
{
    const C = await import("../src/core.mjs");
    const ns = newStore("now.db");
    const L0 = { actor: null, via: "cli" };
    const own = { actor: C.withActor(ns, { id: "21", email: "own@x.ru", name: "Olga" }), via: "cli" };
    const bob = { actor: C.withActor(ns, { id: "22", email: "bob@x.ru", name: "Bob" }), via: "ui" };
    const eve = { actor: C.withActor(ns, { id: "23", email: "eve@x.ru", name: "Eve" }), via: "cli" };
    C.initPlan(ns, own, { name: "n", title: "Remaining" }); C.upsertTrack(ns, own, "n", { key: "A", title: "A" });
    for (const k of ["a", "b", "c"]) C.addItem(ns, own, "n", { key: k, track: "A", title: `stage ${k}`, dur: 1 });
    C.addEvent(ns, own, "n", "a", { ev: "start" }); C.addEvent(ns, own, "n", "b", { ev: "deployed" });
    C.askQuestion(ns, own, "n", { text: "a question that \"remaining\" refers to: a window on Saturday or Sunday?", items: ["c"] });
    const r1 = C.setNow(ns, bob, "n", "a", { text: "finish the rollout on host-3, waiting for n/Q-1", by: "2026-11-20", held: "window n/Q-1" });
    assert.deepEqual(r1.now, { text: "finish the rollout on host-3, waiting for n/Q-1", by: "2026-11-20", held: "window n/Q-1" }, "now: set");
    assert.equal(ns.db.prepare("select actor_user_id a, via from item_now").get().a, "22", "the record's author is the account (the right is as for an event: anyone who sees the plan)");
    C.setNow(ns, own, "n", "b", { text: "observe for a day" });
    assert.throws(() => C.setNow(ns, own, "n", "b", { text: "observe for a day" }), code("invalid"), "the same: nothing to change");
    assert.throws(() => C.setNow(ns, own, "n", "c", { text: null }), code("conflict"), "clearing an unset one is refused");
    assert.throws(() => C.setNow(ns, own, "n", "c", { text: "x", by: "2026-13-01" }), code("invalid"), "by is a real date");
    assert.throws(() => C.setNow(ns, own, "n", "c", { text: null, by: "2026-11-20" }), code("invalid"), "clearing goes without by");
    assert.throws(() => C.setNow(ns, own, "n", "zz", { text: "x" }), code("not_found"));
    assert.throws(() => C.setNow(ns, own, "n", "c", { text: "x".repeat(C.NOW_TEXT_MAX + 1) }), code("invalid"), "the text length is limited");
    // an overdue "remaining": "by" has passed and there are no records on the stage after it — "late" with a number of days; any record after "by" clears it
    C.initPlan(ns, own, { name: "nl", title: "Overdue" }); C.upsertTrack(ns, own, "nl", { key: "A", title: "A" });
    for (const k of ["a", "b"]) C.addItem(ns, own, "nl", { key: k, track: "A", title: `stage ${k}`, dur: 30 });
    for (const k of ["a", "b"]) { C.addEvent(ns, own, "nl", k, { ev: "start", at: "2026-01-05" }); C.setNow(ns, own, "nl", k, { text: "close the loose ends", by: "2026-01-07", at: "2026-01-05" }); }
    const od = Math.round((Date.parse(`${C.todayTz()}T00:00:00Z`) - Date.parse("2026-01-07T00:00:00Z")) / C.DAY);
    const nlRow = (k) => C.hangingView(ns, own).rows.find((r) => r.plan === "nl" && r.key === k);
    assert.deepEqual([nlRow("a")?.kind, nlRow("a")?.overdue, nlRow("a")?.now?.overdue], ["late", od, od], "an overdue \"remaining\" is \"late\", with the days overdue");
    assert.match(nlRow("a").why, /overdue by \d+ days/, "the reason is the overdue \"remaining\"");
    assert.equal(C.itemView(ns, own, "nl", "a").item.now.overdue, od, "the panel and the Gantt: overdue on \"remaining\"");
    C.addLog(ns, own, "nl", { text: "loose end closed", item: "b" });
    assert.notEqual(nlRow("b")?.overdue, od, "a log entry after \"by\" clears the overdue");
    assert.equal(C.itemView(ns, own, "nl", "b").item.now.overdue, undefined, "after a record: not overdue");
    // a private plan is not visible to someone else: "no plan"
    C.initPlan(ns, own, { name: "np", title: "Private" }); C.upsertTrack(ns, own, "np", { key: "A", title: "A" }); C.addItem(ns, own, "np", { key: "a", track: "A", title: "x", dur: 1 });
    ns.db.prepare("update plans set visibility = 'private' where name = 'np'").run();
    assert.throws(() => C.setNow(ns, eve, "np", "a", { text: "foreign" }), code("not_found"), "an invisible plan: not_found");
    // views: the Gantt (now + history), the panel (itemView), ls (rows), Hanging (by "by"), show
    C.setNow(ns, own, "n", "a", { text: "finish the rollout on host-3", by: "2026-11-18" });
    const ga = C.planView(ns, L0, "n").items.find((i) => i.key === "a");
    assert.deepEqual([ga.now.text, ga.now.by, ga.now.held, ga.nowLog.length, ga.nowLog[1].text], ["finish the rollout on host-3", "2026-11-18", null, 2, "finish the rollout on host-3, waiting for n/Q-1"], "Gantt: the current one and the history (newest first)");
    assert.equal(ga.now.author.actor.key, "own", "the author of the current record");
    assert.equal(C.itemView(ns, L0, "n", "a").item.now.text, "finish the rollout on host-3", "panel/show: the current one");
    assert.equal(C.rows(ns, L0, "n").rows.find((r) => r.key === "a").now.by, "2026-11-18", "ls: \"remaining\" in the row");
    assert.equal(C.rows(ns, L0, "n").rows.find((r) => r.key === "c").now, undefined, "without \"remaining\": no field");
    const hv = C.hangingView(ns, L0).rows.filter((r) => r.plan === "n");
    // b is deployed (observe), "remaining" without a date; a is in progress: it does not hang in Hanging; c waits for a decision
    assert.ok(hv.some((r) => r.key === "b" && r.kind === "observe" && r.now?.text === "observe for a day"), "Hanging: \"remaining\" on the row");
    // sorting inside a view: with a date first, without a date at the end
    C.addItem(ns, own, "n", { key: "d", track: "A", title: "stage d", dur: 1 }); C.addEvent(ns, own, "n", "d", { ev: "deployed" });
    C.setNow(ns, own, "n", "d", { text: "close", by: "2026-11-15" });
    const ob = C.hangingView(ns, L0).rows.filter((r) => r.plan === "n" && r.kind === "observe").map((r) => r.key);
    assert.deepEqual(ob, ["d", "b"], "Hanging: inside a view by \"by\", without a date at the end");
    // clearing: there is no current one, the history has the clearing record
    C.setNow(ns, own, "n", "d", { text: null });
    const gd = C.planView(ns, L0, "n").items.find((i) => i.key === "d");
    assert.deepEqual([gd.now, gd.nowLog.length, gd.nowLog[0].text], [undefined, 2, null], "cleared: no current one, the clearing is in the history");
    // a done stage cannot get one, clearing is allowed
    C.addEvent(ns, own, "n", "b", { ev: "done", effect: "e" });
    assert.throws(() => C.setNow(ns, own, "n", "b", { text: "more" }), code("conflict"), "a done stage gets no \"remaining\"");
    C.setNow(ns, own, "n", "b", { text: null });
    // feed: kind now, ev now, the text and the fields
    const fd = C.feedView(ns, L0, { plan: "n", kind: "now" }).rows;
    assert.ok(fd.length === 6 && fd.every((r) => r.src === "now" && r.ev === "now"), "feed: kind now is only \"remaining\"");
    assert.deepEqual(fd.find((r) => r.key === "a" && r.now?.by === "2026-11-18").now, { text: "finish the rollout on host-3", by: "2026-11-18", held: null }, "feed: the record's fields");
    assert.equal(fd.find((r) => r.key === "d").now, null, "feed: a clearing is now null");
    assert.equal(C.feedView(ns, L0, { plan: "n", ev: "now" }).rows.length, 6, "feed: ev now");
    assert.ok(C.feedView(ns, L0, { plan: "n", kind: "event" }).rows.every((r) => r.src === "event"), "feed: kind event without \"remaining\"");
    // the journal is append-only
    for (const sql of ["update item_now set text = 'x'", "delete from item_now"]) assert.throws(() => ns.db.exec(sql), /is append-only/, `trigger: ${sql}`);
    // rm of a stage with "remaining": only drop
    C.addItem(ns, own, "n", { key: "e", track: "A", title: "stage e", dur: 1 }); C.setNow(ns, own, "n", "e", { text: "x" });
    assert.throws(() => C.removeItem(ns, own, "n", "e"), code("conflict"), "rm: there is a \"remaining\" — only drop");
    // rekey of a stage: "remaining" follows it (by uid)
    C.rekeyItem(ns, own, "n", "a", "a2");
    assert.equal(C.itemView(ns, L0, "n", "a2").item.now.text, "finish the rollout on host-3", "rekey: \"remaining\" follows the stage");
    // transfer: export → import (a new plan), publish (upsert, a repeat without duplicates), mirror (sync), draft
    const ex = C.exportPlan(ns, L0, "n", { logs: true });
    assert.equal(ex.nows.length, 7, "export: the \"remaining\" records");
    assert.ok(!("nows" in C.exportPlan(ns, L0, "np")), "export without records: no field");
    const { events: e1, logs: l1, closes: c1, parks: p1, questions: q1, question_events: qe1, nows: n1, baselines: b1, ...pl1 } = ex;
    C.importPlan(ns, L0, { name: "n2", plan: { ...pl1, uid: undefined }, events: e1, logs: l1, closes: c1, parks: p1, questions: q1, question_events: qe1, nows: n1 });
    assert.equal(C.itemView(ns, L0, "n2", "a2").item.now.text, "finish the rollout on host-3", "import: \"remaining\" follows the stage");
    assert.throws(() => C.importPlan(ns, L0, { name: "n3", plan: { ...pl1, uid: undefined }, nows: [{ at: "2026-11-10", key: "nope", text: "x" }] }), code("invalid"), "import: no stage — refused");
    assert.throws(() => C.importPlan(ns, L0, { name: "n3", plan: { ...pl1, uid: undefined }, nows: [{ at: "2026-11-10", key: "c", by: "2026-11-11" }] }), code("invalid"), "import: a clearing with by — refused");
    const srv = newStore("now-srv.db");
    const sown = { actor: C.withActor(srv, { id: "21", email: "own@x.ru", name: "Olga" }), via: "cli" };
    const up = C.upsertPlan(srv, sown, { name: "n", plan: pl1, events: e1, logs: l1, baselines: b1, closes: c1, parks: p1, questions: q1, question_events: qe1, nows: n1 });
    assert.ok(up.created && C.itemView(srv, sown, "n", "a2").item.nowLog.length === 2, "publish: \"remaining\" on the server");
    assert.equal(C.upsertPlan(srv, sown, { name: "n", plan: pl1, events: e1, logs: l1, baselines: b1, closes: c1, parks: p1, questions: q1, question_events: qe1, nows: n1 }).added, 0, "a repeated publish has no duplicates");
    C.setNow(srv, sown, "n", "c", { text: "on the server", held: "n/Q-1" });
    const mir = newStore("now-mir.db");
    await C.createMirror(mir, "n", "http://srv", async (cur) => C.syncPlan(srv, sown, "n", cur));
    assert.equal(C.itemView(mir, L0, "n", "c").item.now.held, "n/Q-1", "mirror: \"remaining\" by sync");
    C.setNow(srv, sown, "n", "c", { text: "on the server, later" });
    await C.refreshMirror(mir, "n", async (cur) => C.syncPlan(srv, sown, "n", cur));
    assert.deepEqual([C.itemView(mir, L0, "n", "c").item.now.text, C.itemView(mir, L0, "n", "c").item.nowLog.length], ["on the server, later", 2], "mirror: catch-up by the n cursor");
    assert.throws(() => C.setNow(mir, L0, "n", "c", { text: "into the mirror" }), code("conflict"), "write to a mirror: refused by the core");
    const dr = C.createDraft(ns, own, "n", {});
    assert.equal(C.itemView(ns, own, dr.name, "a2").item.now.text, "finish the rollout on host-3", "draft: \"remaining\" copied");
    assert.ok(!ns.db.prepare("select 1 from item_now x join item_now y on x.uid = y.uid and x.id <> y.id").get(), "draft: record uids are its own");
    // a closed plan is read-only
    C.initPlan(ns, own, { name: "nc", title: "Closed" }); C.upsertTrack(ns, own, "nc", { key: "A", title: "A" }); C.addItem(ns, own, "nc", { key: "a", track: "A", title: "x", dur: 1 });
    C.addEvent(ns, own, "nc", "a", { ev: "done", effect: "e" }); C.closePlan(ns, own, "nc", { why: "test" });
    assert.throws(() => C.setNow(ns, own, "nc", "a", { text: null }), code("conflict"), "closed plan: writing \"remaining\" is refused");
    for (const x of [ns, srv, mir]) x.db.close();
}
// ── pilots inside a stage: create, check, close; stage in observation; Hanging; rights; feed; permalink; transfer; mirror ──
{
    const C = await import("../src/core.mjs");
    const ps = newStore("pilot.db");
    const L0 = { actor: null, via: "cli" };
    const own = { actor: C.withActor(ps, { id: "41", email: "own@x.ru", name: "Olga" }), via: "cli" };
    const bob = { actor: C.withActor(ps, { id: "42", email: "bob@x.ru", name: "Bob" }), via: "ui" };
    const eve = { actor: C.withActor(ps, { id: "43", email: "eve@x.ru", name: "Eve" }), via: "cli" };
    const dan = { actor: C.withActor(ps, { id: "44", email: "dan@x.ru", name: "Dan" }), via: "cli" };
    C.initPlan(ps, own, { name: "pp", title: "Pilots" }); C.upsertTrack(ps, own, "pp", { key: "A", title: "A" });
    for (const k of ["a", "b", "c"]) C.addItem(ps, own, "pp", { key: k, track: "A", title: `stage ${k}`, dur: 1, ...(k === "a" ? { who: "dan" } : {}) });
    const F = { where: "host-3, customers 42 and 77", next: "2026-11-11 10:00", criterion: "0 errors in a day, p95 no worse" };
    // stage not started: an open pilot puts it in observation (like deployed), with no event
    const p1 = C.openPilotOn(ps, bob, "pp", "a", { title: "canary on host-3", ...F });
    assert.deepEqual([p1.id, p1.n, p1.key], ["pp/P-1", 1, "a"], "pilot: id <plan>/P-<n> on the stage");
    assert.equal(C.itemView(ps, L0, "pp", "a").item.status, "observe", "open pilot: stage in observation without deployed");
    assert.equal(C.rows(ps, L0, "pp").rows.find((r) => r.key === "a").status, "observe", "ls: observation");
    const p2 = C.openPilotOn(ps, eve, "pp", "a", { title: "second pilot of the same stage", ...F, next: "2026-11-01" });
    assert.equal(p2.id, "pp/P-2", "several pilots on a stage at once, numbering runs through");
    for (const bad of [{ ...F, title: "" }, { title: "x", ...F, where: undefined }, { title: "x", ...F, next: "11.11.2026" }, { title: "x", ...F, next: "2026-11-11 25:00" }, { title: "x", ...F, criterion: undefined }])
        assert.throws(() => C.openPilotOn(ps, own, "pp", "b", bad), code("invalid"), `pilot: shape — ${JSON.stringify(bad).slice(0, 60)}`);
    assert.throws(() => C.openPilotOn(ps, own, "pp", "zz", { title: "x", ...F }), code("not_found"));
    // Hanging: a row per open pilot, nearest check on top, an overdue one is overdue; no "deployed, not closed" for a pilot
    let hv = C.hangingView(ps, L0).rows.filter((r) => r.plan === "pp");
    assert.deepEqual(hv.filter((r) => r.kind === "pilot").map((r) => r.pilot.id), ["pp/P-2", "pp/P-1"], "Hanging: pilots, nearest check on top");
    assert.deepEqual([hv.find((r) => r.pilot?.id === "pp/P-2").pilot.overdue, hv.find((r) => r.pilot?.id === "pp/P-1").pilot.overdue], [true, C.pilotOverdue("2026-11-11 10:00")], "Hanging: an overdue one is overdue");
    assert.deepEqual([C.pilotOverdue("2000-01-01"), C.pilotOverdue("2999-01-01 00:00"), C.pilotOverdue(null), C.pilotOverdue("2026-11-10", "2026-11-10 23:58"), C.pilotOverdue("2026-11-10", "2026-11-11 00:00"), C.pilotOverdue("2026-11-10 12:00", "2026-11-10 12:01")],
        [true, false, false, false, true, true], "overdue: a date without time counts to the end of the day, with time from the minute");
    assert.ok(!hv.some((r) => r.key === "a" && r.kind === "observe"), "observation by a pilot: pilot rows, not \"deployed, not closed\"");
    assert.deepEqual(Object.keys(hv.find((r) => r.pilot?.id === "pp/P-1").pilot).sort(), ["criterion", "id", "n", "next", "overdue", "since", "state", "title", "uid", "waiting", "wave", "where"], "pilot row: where, check, criterion, wave");
    assert.deepEqual(hv.find((r) => r.pilot?.id === "pp/P-1").pilot.wave, { n: 1, of: 2 }, "pilot row: \"wave 1 of 2\" (same stage, pilots are waves)");
    // check: result, next check; without --next it "waits for a decision"
    const ck1 = C.checkPilot(ps, bob, "pp", "P-1", { text: "0 errors, p95 120 ms", next: "2026-11-12" });
    assert.deepEqual([ck1.state, ck1.next], ["open", "2026-11-12"], "check: the next check moves with the same event");
    C.checkPilot(ps, bob, "pp", "1", { text: "ok, decide" });
    let v1 = C.pilotOne(ps, L0, "pp", "P-1");
    assert.deepEqual([v1.next, v1.waiting, v1.checks.length, v1.checks[0].next], [null, true, 2, "2026-11-12"], "check without next: \"waits for a decision\"; history of checks");
    assert.equal(v1.checks[0].actor.key, "bob", "author of the check");
    assert.throws(() => C.checkPilot(ps, bob, "pp", "P-1", { text: "" }), code("invalid"), "check: result is required");
    assert.throws(() => C.checkPilot(ps, bob, "pp", "P-9", { text: "x" }), code("not_found"));
    // done of a stage with an open pilot is refused
    assert.throws(() => C.addEvent(ps, own, "pp", "a", { ev: "done", effect: "e" }), code("conflict"), "done: open pilot, outcome first");
    // who may close: the stage assignee (dan), the opener (bob for P-1), the plan owner; someone else (eve for P-1) may not
    assert.throws(() => C.closePilot(ps, eve, "pp", "P-1", { outcome: "rollback", why: "someone else" }), code("forbidden"), "pilot-close: someone else has no rights");
    assert.throws(() => C.closePilot(ps, bob, "pp", "P-1", { outcome: "accept" }), code("invalid"), "accept needs a reason");
    assert.throws(() => C.closePilot(ps, bob, "pp", "P-1", { outcome: "rollback", why: "x", next: "2026-11-20" }), code("invalid"), "--next only with extend");
    const ex1 = C.closePilot(ps, bob, "pp", "P-1", { outcome: "extend", title: "rollout on host-4", next: "2026-11-14 12:00" });
    assert.deepEqual([ex1.state, ex1.extended.id, ex1.extended.next], ["extended", "pp/P-3", "2026-11-14 12:00"], "extend: the opener closes, the next one is on the same stage");
    const v3 = C.pilotOne(ps, L0, "pp", "P-3");
    assert.deepEqual([v3.where, v3.criterion, v3.from, v3.item.key, v3.opener.actor.key], [F.where, F.criterion, "pp/P-1", "a", "bob"], "extend: where and criterion are inherited, link to the predecessor");
    assert.equal(C.pilotOne(ps, L0, "pp", "P-1").end.to, "pp/P-3", "extended: link to the next one");
    assert.throws(() => C.checkPilot(ps, bob, "pp", "P-1", { text: "after the outcome" }), code("conflict"), "check of a closed pilot is refused");
    assert.throws(() => C.closePilot(ps, own, "pp", "P-1", { outcome: "accept", why: "once more" }), code("conflict"), "one outcome only");
    C.closePilot(ps, dan, "pp", "P-2", { outcome: "rollback", why: "stage assignee: rollback" });
    const acc = C.closePilot(ps, own, "pp", "P-3", { outcome: "accept", why: "criterion met" });
    assert.equal(acc.lastOpen, true, "last open one accepted: done hint");
    // stage after acceptance: observation until done ("close with an effect"), with the day of acceptance
    const ia = C.itemView(ps, L0, "pp", "a").item;
    assert.equal(ia.status, "observe", "last one accepted: stage in observation until done");
    hv = C.hangingView(ps, L0).rows.filter((r) => r.plan === "pp");
    assert.ok(hv.some((r) => r.key === "a" && r.kind === "observe" && /P-3 accepted/.test(r.why)), "Hanging: accepted, \"close with an effect\"");
    assert.deepEqual(ia.pilots.map((p) => [p.id, p.state]), [["pp/P-1", "extended"], ["pp/P-2", "rolled_back"], ["pp/P-3", "accepted"]], "panel/show: pilots of the stage");
    C.addEvent(ps, own, "pp", "a", { ev: "done", effect: "pilot effect" });
    assert.equal(C.itemView(ps, L0, "pp", "a").item.status, "done");
    // rollback of the last one: status from events (deployed: observation, otherwise as it was)
    C.addEvent(ps, own, "pp", "b", { ev: "start" });
    C.openPilotOn(ps, own, "pp", "b", { title: "rolled back", ...F });
    C.closePilot(ps, own, "pp", "P-4", { outcome: "rollback", why: "errors" });
    assert.equal(C.itemView(ps, L0, "pp", "b").item.status, "progress", "rollback: stage \"in progress\" again");
    // no pilot on a done or dropped stage; closed plan is refused
    assert.throws(() => C.openPilotOn(ps, own, "pp", "a", { title: "x", ...F }), code("conflict"), "done stage: refused");
    // list: open ones by nearest check; --all also closed ones
    C.openPilotOn(ps, own, "pp", "c", { title: "late", ...F, next: "2026-12-01" }); C.openPilotOn(ps, own, "pp", "c", { title: "early", ...F, next: "2026-11-20 09:00" });
    assert.deepEqual(C.pilotsView(ps, L0, {}).rows.map((r) => r.id), ["pp/P-6", "pp/P-5"], "pilots: open ones by nearest check");
    assert.equal(C.pilotsView(ps, L0, { state: "all" }).rows.length, 6);
    assert.deepEqual(C.pilotsView(ps, L0, { state: "closed" }).rows.map((r) => r.state).sort(), ["accepted", "extended", "rolled_back", "rolled_back"], "pilots --closed");
    assert.throws(() => C.pilotsView(ps, L0, { state: "answered" }), code("invalid"));
    assert.throws(() => C.pilotsView(ps, L0, { plan: "nope" }), code("not_found"));
    // can: close/amend/reopen by the outcome right; pause/resume/next by state (pause and next need the check right)
    const pv = C.pilotsView(ps, eve, {}).rows.find((r) => r.id === "pp/P-5");
    assert.deepEqual(pv.can, { check: true, close: false, pause: true, resume: false, next: true, amend: false, reopen: false }, "can: someone else may check/pause, not close or amend");
    assert.deepEqual(C.pilotsView(ps, own, {}).rows.find((r) => r.id === "pp/P-5").can, { check: true, close: true, pause: true, resume: false, next: true, amend: true, reopen: false }, "can: owner closes, amends, pauses; reopen only when closed");
    // feed: kind pilot, ev check / accept / rollback / extend, id P-n
    const fd = C.feedView(ps, L0, { plan: "pp", kind: "pilot" }).rows;
    assert.ok(fd.length > 0 && fd.every((r) => r.src === "pilot" && /^pp\/P-\d+$/.test(r.id)), "feed: kind pilot, only pilots, id P-n");
    assert.deepEqual([...new Set(fd.map((r) => r.ev))].sort(), ["accept", "check", "extend", "pilot", "rollback"], "feed: kinds of pilot records");
    assert.equal(fd.find((r) => r.ev === "extend").pilot.to, "pp/P-3", "feed: extended → the next one");
    assert.equal(C.feedView(ps, L0, { plan: "pp", ev: "check" }).rows.length, 2, "feed: ev check");
    // permalink and resolve: a pilot and a follow-up record
    assert.equal(C.permalink(ps, L0, v3.uid).href, "/pilots?state=closed#p-pp-3", "permalink: the pilots window, tab by state");
    assert.equal(C.permalink(ps, L0, C.pilotOne(ps, L0, "pp", "P-5").uid).href, "/pilots?state=open#p-pp-5");
    assert.equal(C.resolveAny(ps, L0, "pp/P-5").kind, "pilot", "resolve <plan>/P-<n>");
    assert.equal(C.resolveAny(ps, L0, v1.checks[0].uid).id, "pp/P-1", "resolve the uid of a check: its pilot");
    assert.throws(() => C.addItem(ps, own, "pp", { key: "P-7", track: "A", title: "x", dur: 1 }), code("invalid"), "a stage key of the form P-<n> is not allowed");
    // private plan: no plan for someone else; the journal is immutable; rm of a stage with a pilot is refused
    C.initPlan(ps, own, { name: "ppx", title: "Private" }); C.upsertTrack(ps, own, "ppx", { key: "A", title: "A" }); C.addItem(ps, own, "ppx", { key: "a", track: "A", title: "x", dur: 1 });
    ps.db.prepare("update plans set visibility = 'private' where name = 'ppx'").run();
    assert.throws(() => C.openPilotOn(ps, eve, "ppx", "a", { title: "x", ...F }), code("not_found"), "invisible plan: not_found");
    for (const sql of ["update pilots set title = 'x'", "delete from pilots", "update pilot_events set text = 'x'", "delete from pilot_events"]) assert.throws(() => ps.db.exec(sql), /append-only/, `trigger: ${sql}`);
    // /unique/i: PG says "duplicate key value violates unique constraint" (lowercase)
    assert.throws(() => ps.db.prepare("insert into pilot_events (uid, pilot_uid, plan, plan_uid, ev, text, at, recorded_at) select 'x1', uid, plan, plan_uid, 'accept', 'second outcome', '2026-11-10', 'x' from pilots where n = 3").run(), /unique/i, "second outcome: unique index");
    assert.throws(() => C.removeItem(ps, own, "pp", "c"), code("conflict"), "rm: has a pilot, only drop");
    // closing a plan with an open pilot is refused (--force closes anyway)
    C.initPlan(ps, own, { name: "pc", title: "To close" }); C.upsertTrack(ps, own, "pc", { key: "A", title: "A" }); C.addItem(ps, own, "pc", { key: "a", track: "A", title: "x", dur: 1 });
    // the core does not write a drop with an open pilot (drop is refused), but old code and transfer bring such a state: the event bypasses the core
    C.openPilotOn(ps, own, "pc", "a", { title: "hanging", ...F });
    ps.db.prepare("insert into events (plan, at, key, ev, why, recorded_at, uid, plan_uid, item_uid) select 'pc', '2026-11-10', 'a', 'drop', 'by old code', 'x', 'pc-drop-ev', p.uid, i.uid from plans p join items i on i.plan = p.name where p.name = 'pc' and i.key = 'a'").run();
    assert.throws(() => C.closePlan(ps, own, "pc", { why: "test" }), (e) => e.code === "conflict" && /open pilots/.test(e.message), "close: open pilot, refused");
    C.closePlan(ps, own, "pc", { why: "test", force: true });
    assert.throws(() => C.checkPilot(ps, own, "pc", "P-1", { text: "in a closed one" }), code("conflict"), "closed plan: check refused");
    // transfer: export → import, publish (repeat without duplicates), mirror, draft
    const ex = C.exportPlan(ps, L0, "pp", { logs: true });
    assert.deepEqual([ex.pilots.length, ex.pilot_events.length], [6, 6], "export: pilots and follow-ups");
    const { events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1, baselines: b1, ...pl } = ex;
    C.importPlan(ps, L0, { name: "pp2", plan: { ...pl, uid: undefined }, events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1 });
    const iv = C.pilotsView(ps, L0, { plan: "pp2", state: "all" }).rows;
    assert.deepEqual([iv.length, iv.find((r) => r.n === 1).end.to, iv.find((r) => r.n === 3).from, iv.find((r) => r.n === 1).checks.length], [6, "pp2/P-3", "pp2/P-1", 2], "import: state, checks and extension links");
    assert.ok(!ps.db.prepare("select 1 from pilots x join pilots y on x.uid = y.uid and x.id <> y.id").get(), "import into the same base: own uids");
    const badImp = (pe) => () => C.importPlan(ps, L0, { name: "pp3", plan: { ...pl, uid: undefined }, pilots: pl1, pilot_events: pe });
    assert.throws(badImp([...pe1, { pilot_uid: pl1[0].uid, ev: "check", at: "2026-11-10", text: "after the outcome" }]), code("invalid"), "transfer: a record after the outcome is refused");
    assert.throws(badImp([{ pilot_uid: "nope", ev: "check", at: "2026-11-10", text: "x" }]), code("invalid"), "transfer: no such pilot, refused");
    const srv = newStore("pilot-srv.db");
    const sown = { actor: C.withActor(srv, { id: "41", email: "own@x.ru", name: "Olga" }), via: "cli" };
    C.withActor(srv, { id: "44", email: "dan@x.ru", name: "Dan" }); // the assignee of stage a is a person of this base too
    const up = C.upsertPlan(srv, sown, { name: "pp", plan: pl, events: e1, logs: l1, baselines: b1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1 });
    assert.ok(up.created && C.pilotsView(srv, sown, { plan: "pp", state: "all" }).rows.length === 6, "publish: pilots on the server");
    assert.equal(C.upsertPlan(srv, sown, { name: "pp", plan: pl, events: e1, logs: l1, baselines: b1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1 }).added, 0, "repeated publish: no duplicates");
    const mir = newStore("pilot-mir.db");
    await C.createMirror(mir, "pp", "http://srv", async (cur) => C.syncPlan(srv, sown, "pp", cur));
    assert.equal(C.pilotsView(mir, L0, { plan: "pp", state: "all" }).rows.length, 6, "mirror: pilots by sync");
    C.checkPilot(srv, sown, "pp", "P-5", { text: "on the server", next: "2026-11-21" });
    await C.refreshMirror(mir, "pp", async (cur) => C.syncPlan(srv, sown, "pp", cur));
    assert.deepEqual([C.pilotOne(mir, L0, "pp", "P-5").next, C.pilotOne(mir, L0, "pp", "P-5").checks.length], ["2026-11-21", 1], "mirror: catch-up by the j cursor");
    assert.throws(() => C.checkPilot(mir, L0, "pp", "P-5", { text: "into the mirror" }), code("conflict"), "write to a mirror: refused by the core");
    const dr = C.createDraft(ps, own, "pp", {});
    const dv = C.pilotsView(ps, own, { plan: dr.name, state: "all" }).rows;
    assert.ok(dv.length === 6 && dv.find((r) => r.n === 1).end.to === `${dr.name}/P-3`, "draft: pilots with state and links");
    // transfer: an extension link to a foreign pilot is refused; repeated publish with other content under the same uid is refused
    const foreign = C.pilotOne(ps, L0, "pp2", "P-1").uid;
    assert.throws(badImp(pe1.map((e) => (e.ev === "extend" ? { ...e, to_uid: foreign } : e))), code("invalid"), "transfer: the next pilot is neither from the body nor from the plan");
    assert.throws(() => C.importPlan(ps, L0, { name: "pp3", plan: { ...pl, uid: undefined }, pilots: pl1.map((x) => (x.n === 3 ? { ...x, from_uid: foreign } : x)), pilot_events: pe1 }), code("invalid"), "transfer: the predecessor is neither from the body nor from the plan");
    assert.throws(() => C.upsertPlan(srv, sown, { name: "pp", plan: pl, events: e1, logs: l1, baselines: b1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1.map((x) => (x.n === 1 ? { ...x, title: "substituted" } : x)), pilot_events: pe1 }),
        code("conflict"), "repeated publish: same uid, other content, refused");
    // a stage under a pilot: apply drops it instead of erasing it (with an open pilot: refused); drop and park with an open pilot: refused
    C.initPlan(ps, own, { name: "pz", title: "Pilot and structure" }); C.upsertTrack(ps, own, "pz", { key: "A", title: "A" });
    for (const k of ["a", "b", "c", "d"]) C.addItem(ps, own, "pz", { key: k, track: "A", title: `stage ${k}`, dur: 1, ...(k === "c" ? { waits: ["a"] } : {}) });
    C.openPilotOn(ps, own, "pz", "a", { title: "open", ...F, at: "2026-11-02" });
    C.openPilotOn(ps, own, "pz", "b", { title: "closed", ...F }); C.closePilot(ps, own, "pz", "P-2", { outcome: "rollback", why: "rollback" });
    C.setNow(ps, own, "pz", "d", { text: "only \"remaining\"" });
    assert.equal(C.rows(ps, L0, "pz").rows.find((r) => r.key === "a").start, "2026-11-02", "dates: a stage under a pilot without events starts on the pilot's day, not today");
    const stz = C.exportPlan(ps, own, "pz", { structure: true });
    const dry = C.applyStructure(ps, own, "pz", { structure: { ...stz, items: stz.items.filter((i) => ["a", "c"].includes(i.key)) }, why: "remove b and d" });
    assert.deepEqual([dry.toDrop.sort(), dry.toRm], [["b", "d"], []], "apply: a stage with a pilot or \"remaining\" is dropped, not erased");
    assert.throws(() => C.applyStructure(ps, own, "pz", { structure: { ...stz, items: stz.items.filter((i) => i.key !== "a") }, why: "remove a" }), code("conflict"), "apply: dropping a stage with an open pilot is refused");
    assert.throws(() => C.addEvent(ps, own, "pz", "a", { ev: "drop", why: "drop" }), code("conflict"), "drop: open pilot, refused");
    assert.throws(() => C.park(ps, own, "pz", { key: "a", why: "parked" }), code("conflict"), "park: a stage under a pilot is in observation, not parked");
    assert.throws(() => C.park(ps, own, "pz", { why: "plan parked" }), code("conflict"), "park of a plan: a stage under a pilot is in progress");
    // early start: an input under an open pilot is "in observation", the one waiting for it is not started too early
    C.addEvent(ps, own, "pz", "c", { ev: "start" });
    assert.ok(!C.checkPlan(ps, own, "pz").warnings.some((w) => /c started, but a/.test(w)) && !C.planView(ps, own, "pz").items.find((i) => i.key === "c").early, "early start: an input under a pilot counts as deployed");
    // --mine: an accepted pilot is mine for whoever opened or accepted it
    C.addItem(ps, own, "pz", { key: "e", track: "A", title: "stage e", dur: 1 });
    C.openPilotOn(ps, bob, "pz", "e", { title: "Bob's pilot", ...F }); C.closePilot(ps, bob, "pz", "P-3", { outcome: "accept", why: "ok" });
    assert.ok(C.hangingView(ps, bob, { mine: true }).rows.some((r) => r.plan === "pz" && r.key === "e" && r.kind === "observe"), "--mine: a pilot accepted by me is mine");
    assert.ok(!C.hangingView(ps, eve, { mine: true }).rows.some((r) => r.plan === "pz" && r.key === "e"), "--mine: someone else's accepted one is not mine");
    for (const x of [ps, srv, mir]) x.db.close();
}
// ── pilot status operations: pause, resume, next, amend, reopen; pilot_marks journal; transfer of marks ──
{
    const C = await import("../src/core.mjs");
    const ps = newStore("pilot-ops.db"), L0 = { actor: null, via: "cli" };
    const own = { actor: C.withActor(ps, { id: "41", email: "own@x.ru", name: "Olga" }), via: "cli" };
    const bob = { actor: C.withActor(ps, { id: "42", email: "bob@x.ru", name: "Bob" }), via: "ui" };
    const eve = { actor: C.withActor(ps, { id: "43", email: "eve@x.ru", name: "Eve" }), via: "cli" };
    const dan = { actor: C.withActor(ps, { id: "44", email: "dan@x.ru", name: "Dan" }), via: "cli" };
    C.initPlan(ps, own, { name: "po", title: "Operations" }); C.upsertTrack(ps, own, "po", { key: "A", title: "A" });
    C.addItem(ps, own, "po", { key: "a", track: "A", title: "stage a", dur: 1, who: "dan" });
    C.addItem(ps, own, "po", { key: "b", track: "A", title: "stage b", dur: 1 });
    const F = { where: "host-3", next: "2026-11-11 10:00", criterion: "0 errors" };
    // pause: the check is overdue; a pause clears overdue and "waits for a decision" (pause/resume/next need the check right; eve here is not the opener)
    C.openPilotOn(ps, bob, "po", "a", { title: "canary", ...F });
    assert.equal(C.pilotOne(ps, L0, "po", "P-1").overdue, true, "before the pause: the check is overdue");
    assert.throws(() => C.pausePilot(ps, eve, "po", "P-1", {}), code("invalid"), "pause: --why is required");
    const pz = C.pausePilot(ps, eve, "po", "P-1", { why: "waiting for a window", at: "2026-11-12" });
    assert.deepEqual([pz.state, pz.paused], ["open", { since: "2026-11-12", why: "waiting for a window" }], "pause: state open, pause has a day and a reason");
    const v0 = C.pilotOne(ps, L0, "po", "P-1");
    assert.deepEqual([v0.next, v0.paused, "overdue" in v0, "waiting" in v0], ["2026-11-11 10:00", { since: "2026-11-12", why: "waiting for a window" }, false, false], "paused: no overdue and no \"waits for a decision\"");
    const hb = C.hangingView(ps, L0).rows.find((r) => r.pilot?.id === "po/P-1").pilot;
    assert.deepEqual([hb.paused, "overdue" in hb, "waiting" in hb], [{ since: "2026-11-12", why: "waiting for a window" }, false, false], "Hanging: pause instead of overdue");
    assert.throws(() => C.pausePilot(ps, eve, "po", "P-1", { why: "once more" }), code("conflict"), "pause: already paused, refused");
    assert.throws(() => C.resumePilot(ps, eve, "po", "P-1", {}), code("invalid"), "resume: --next is required");
    const rs = C.resumePilot(ps, eve, "po", "P-1", { next: "2026-11-13", why: "the window opened", at: "2026-11-12" });
    assert.deepEqual([rs.paused, rs.next], [null, "2026-11-13"], "resume: pause cleared, the next check from --next");
    assert.throws(() => C.resumePilot(ps, eve, "po", "P-1", { next: "2026-11-14" }), code("conflict"), "resume: not paused, refused");
    assert.equal(C.pilotOne(ps, L0, "po", "P-1").overdue, true, "after resume: overdue counts again");
    // next: no check is recorded
    assert.throws(() => C.nextPilot(ps, eve, "po", "P-1", { next: "2026-11-20" }), code("invalid"), "next: --why is required");
    assert.equal(C.nextPilot(ps, eve, "po", "P-1", { next: "2026-11-20", why: "moved on" }).next, "2026-11-20", "next: moved");
    const v1 = C.pilotOne(ps, L0, "po", "P-1");
    assert.deepEqual([v1.next, v1.checks.length], ["2026-11-20", 0], "next: no check recorded");
    // the next check comes from the latest: a check while paused is allowed and does not clear the pause; after resume, from resume
    C.pausePilot(ps, eve, "po", "P-1", { why: "again", at: "2026-11-13" });
    assert.throws(() => C.nextPilot(ps, eve, "po", "P-1", { next: "2026-11-21", why: "not allowed" }), code("conflict"), "next: paused, refused");
    C.checkPilot(ps, bob, "po", "P-1", { text: "looked while paused", next: "2026-11-25" });
    const v2 = C.pilotOne(ps, L0, "po", "P-1");
    assert.deepEqual([v2.paused?.why, v2.next, v2.checks.length], ["again", "2026-11-25", 1], "check: allowed while paused and does not clear the pause");
    C.resumePilot(ps, eve, "po", "P-1", { next: "2026-11-26" });
    assert.equal(C.pilotOne(ps, L0, "po", "P-1").next, "2026-11-26", "after resume: the next one from its --next");
    // an outcome from a pause is allowed
    C.pausePilot(ps, eve, "po", "P-1", { why: "close from a pause" });
    assert.equal(C.closePilot(ps, bob, "po", "P-1", { outcome: "accept", why: "accepted" }).state, "accepted", "outcome: accepted from a pause");
    assert.throws(() => C.pausePilot(ps, eve, "po", "P-1", { why: "not allowed" }), code("conflict"), "pause: closed pilot, refused");
    assert.deepEqual(ps.db.prepare("select m.ev, m.why, m.next from pilot_marks m join pilots x on x.uid = m.pilot_uid where x.n = 1 order by m.id").all().map((r) => ({ ...r })),
        [{ ev: "pause", why: "waiting for a window", next: null }, { ev: "resume", why: "the window opened", next: "2026-11-13" }, { ev: "next", why: "moved on", next: "2026-11-20" },
        { ev: "pause", why: "again", next: null }, { ev: "resume", why: null, next: "2026-11-26" }, { ev: "pause", why: "close from a pause", next: null }], "pilot_marks: the journal is appended in order");
    for (const sql of ["update pilot_marks set why = 'x'", "delete from pilot_marks"]) assert.throws(() => ps.db.exec(sql), /append-only/, `trigger: ${sql}`);
    // reopen on a done stage is refused (reopen the stage first)
    C.addEvent(ps, own, "po", "a", { ev: "done", effect: "effect" });
    assert.throws(() => C.reopenPilot(ps, own, "po", "P-1", { why: "too early" }), (e) => code("conflict")(e) && /stage a is done/.test(e.message), "reopen: done stage, refused, the stage first");
    // amend: fields, history, rights; thresholds are set as a whole; a check is compared with the thresholds at the time of the check
    C.openPilotOn(ps, bob, "po", "b", { title: "wave", ...F, target: 100, unit: "customers", thresholds: ["er>=10"] });
    assert.throws(() => C.amendPilot(ps, bob, "po", "P-2", { why: "empty" }), code("invalid"), "amend: no fields, refused");
    assert.throws(() => C.amendPilot(ps, bob, "po", "P-2", { target: 120, why: "no unit" }), code("invalid"), "amend: target goes with unit");
    assert.throws(() => C.amendPilot(ps, eve, "po", "P-2", { where: "someone else", why: "no" }), code("forbidden"), "amend: someone else has no rights");
    assert.throws(() => C.amendPilot(ps, dan, "po", "P-2", { where: "not my stage", why: "no" }), code("forbidden"), "amend: not the assignee of this stage, no rights");
    const am = C.amendPilot(ps, bob, "po", "P-2", { where: "host-3, host-4", criterion: "0 errors, p95", target: 120, unit: "customers", why: "clarified", at: "2026-11-13" });
    assert.deepEqual(am.amended, { where: "host-3, host-4", criterion: "0 errors, p95", target: 120, unit: "customers" }, "amend: returns the amended fields");
    const v3 = C.pilotOne(ps, L0, "po", "P-2");
    assert.deepEqual([v3.where, v3.criterion, v3.target, v3.unit], ["host-3, host-4", "0 errors, p95", 120, "customers"], "amend: the view shows values after the last amend");
    assert.deepEqual(v3.amends.map((a) => [a.at, a.why, a.actor.key]), [["2026-11-13", "clarified", "bob"]], "amend: history with reason and author");
    assert.deepEqual(C.checkPilot(ps, bob, "po", "P-2", { text: "first numbers", at: "2026-11-13", metrics: [{ name: "er", value: 5 }] }).thresholdsOk, { ok: 0, total: 1 }, "check: threshold er>=10, er=5: 0 of 1");
    C.amendPilot(ps, own, "po", "P-2", { thresholds: ["er>=4"], why: "softer threshold", at: "2026-11-13" });
    const v4 = C.pilotOne(ps, L0, "po", "P-2");
    assert.deepEqual(v4.thresholds, [{ metric: "er", op: ">=", value: 4 }], "amend --threshold sets the thresholds as a whole");
    assert.deepEqual(v4.checks[0].verdicts.map((z) => [z.state, z.value]), [["fail", 10]], "a check is compared with the thresholds at its time");
    assert.deepEqual(C.checkPilot(ps, bob, "po", "P-2", { text: "after the threshold amend", at: "2026-11-14", next: "2026-11-30", metrics: [{ name: "er", value: 5 }] }).thresholdsOk, { ok: 1, total: 1 }, "a new check uses the new thresholds");
    // reopen by continuation: accepted → P-m with the current fields, the same wave
    C.closePilot(ps, own, "po", "P-2", { outcome: "accept", why: "seemed accepted", at: "2026-11-14" });
    assert.throws(() => C.reopenPilot(ps, eve, "po", "P-2", { why: "someone else" }), code("forbidden"), "reopen: someone else has no rights");
    const rp = C.reopenPilot(ps, bob, "po", "P-2", { why: "failures came back", at: "2026-11-14" });
    assert.deepEqual([rp.reopened.id, rp.reopened.next], ["po/P-3", "2026-11-30"], "reopen: the continuation takes the next check from the last one");
    const v5 = C.pilotOne(ps, L0, "po", "P-2"), w3 = C.pilotOne(ps, L0, "po", "P-3");
    assert.deepEqual([v5.state, v5.reopened.to, v5.reopened.why], ["accepted", "po/P-3", "failures came back"], "reopened: \"accepted · reopened → P-3\"");
    assert.deepEqual([w3.from, w3.where, w3.criterion, w3.target, w3.unit], ["po/P-2", "host-3, host-4", "0 errors, p95", 120, "customers"], "continuation: the current fields of the reopened one");
    assert.deepEqual(w3.thresholds, [{ metric: "er", op: ">=", value: 4 }], "continuation: thresholds after the amend");
    const bps = C.itemView(ps, L0, "po", "b").item.pilots;
    assert.deepEqual([bps.find((x) => x.id === "po/P-2").wave, bps.find((x) => x.id === "po/P-3").wave], [{ n: 1, of: 1 }, { n: 1, of: 1 }], "reopen: the continuation is the same wave");
    assert.throws(() => C.reopenPilot(ps, own, "po", "P-2", { why: "second time" }), (e) => code("conflict")(e) && /is already reopened/.test(e.message), "reopen: already reopened, refused");
    assert.throws(() => C.reopenPilot(ps, own, "po", "P-3", { why: "open" }), (e) => code("conflict")(e) && /no outcome is written yet/.test(e.message), "reopen: an open one has nothing to reopen");
    // an extended one is refused (it already has a continuation)
    C.closePilot(ps, own, "po", "P-3", { outcome: "extend", title: "next wave", next: "2026-12-05" });
    assert.throws(() => C.reopenPilot(ps, own, "po", "P-3", { why: "why" }), (e) => code("conflict")(e) && /already has a continuation po\/P-4/.test(e.message), "reopen: extended, refused");
    C.pausePilot(ps, bob, "po", "P-4", { why: "waiting", at: "2026-11-15" });
    // transfer: export/import, publish (repeat by uid), mirror, draft
    const ex = C.exportPlan(ps, L0, "po", { logs: true });
    assert.deepEqual(Object.fromEntries([...new Set(ex.pilot_marks.map((m) => m.ev))].map((e) => [e, ex.pilot_marks.filter((m) => m.ev === e).length])),
        { pause: 4, resume: 2, next: 1, amend: 2, reopen: 1 }, "export: pilot_marks, all status records");
    const { events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1, pilot_marks: pm1, baselines: b1, ...pl } = ex;
    C.importPlan(ps, L0, { name: "po2", plan: { ...pl, uid: undefined }, events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1, pilot_marks: pm1 });
    assert.equal(C.pilotOne(ps, L0, "po2", "P-2").reopened.to, "po2/P-3", "import: reopen with the new plan address");
    assert.equal(C.pilotOne(ps, L0, "po2", "P-2").amends.length, 2, "import: amend history");
    assert.deepEqual(C.pilotOne(ps, L0, "po2", "P-4").paused, { since: "2026-11-15", why: "waiting" }, "import: the pause is in place");
    const badPm = (mut) => () => C.importPlan(ps, L0, { name: "po3", plan: { ...pl, uid: undefined }, pilots: pl1, pilot_events: pe1, pilot_marks: mut(pm1) });
    assert.throws(badPm((m) => m.map((x) => (x.ev === "pause" ? { ...x, ev: "halt" } : x))), code("invalid"), "transfer: unknown mark kind, refused");
    assert.throws(badPm((m) => m.map((x) => (x.ev === "pause" ? { ...x, why: null } : x))), code("invalid"), "transfer: pause without why, refused");
    assert.throws(badPm((m) => m.map((x) => (x.ev === "pause" ? { ...x, fields: { where: "x" } } : x))), code("invalid"), "transfer: fields on something other than an amend, refused");
    assert.throws(badPm((m) => m.map((x) => (x.ev === "resume" ? { ...x, next: null } : x))), code("invalid"), "transfer: resume without next, refused");
    assert.throws(badPm((m) => m.map((x) => (x.ev === "amend" ? { ...x, fields: undefined } : x))), code("invalid"), "transfer: amend without fields, refused");
    assert.throws(badPm((m) => m.map((x) => (x.ev === "reopen" ? { ...x, to_uid: "nope" } : x))), code("invalid"), "transfer: reopen to a missing pilot, refused");
    assert.throws(badPm((m) => [...m, { pilot_uid: "00000000-0000-4000-8000-000000000000", ev: "pause", why: "no such one", at: "2026-11-10" }]), code("invalid"), "transfer: a mark of an unknown pilot, refused");
    const srv = newStore("pilot-ops-srv.db");
    const sown = { actor: C.withActor(srv, { id: "41", email: "own@x.ru", name: "Olga" }), via: "cli" };
    C.withActor(srv, { id: "44", email: "dan@x.ru", name: "Dan" }); // the assignee of stage a is a person of this base too
    const body = { name: "po", plan: pl, events: e1, logs: l1, baselines: b1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1, pilot_marks: pm1 };
    assert.ok(C.upsertPlan(srv, sown, body).created, "publish: marks on the server");
    assert.equal(C.upsertPlan(srv, sown, body).added, 0, "repeated publish: same uids and content, no duplicates");
    assert.throws(() => C.upsertPlan(srv, sown, { ...body, pilot_marks: pm1.map((x) => (x.ev === "reopen" ? { ...x, why: "another reason" } : x)) }), code("conflict"), "repeated publish: other mark content under the same uid, refused");
    assert.equal(C.pilotOne(srv, sown, "po", "P-2").reopened.to, "po/P-3", "publish: reopen and continuation on the server");
    const mir = newStore("pilot-ops-mir.db");
    await C.createMirror(mir, "po", "http://srv", async (cur) => C.syncPlan(srv, sown, "po", cur));
    assert.deepEqual(C.pilotOne(mir, L0, "po", "P-4").paused, { since: "2026-11-15", why: "waiting" }, "mirror: pause by sync");
    C.resumePilot(srv, sown, "po", "P-4", { next: "2026-11-20", at: "2026-11-16" });
    await C.refreshMirror(mir, "po", async (cur) => C.syncPlan(srv, sown, "po", cur));
    assert.equal(C.pilotOne(mir, L0, "po", "P-4").paused, undefined, "mirror: resume, catch-up by the k cursor");
    const dr = C.createDraft(ps, own, "po", {});
    assert.equal(C.pilotOne(ps, own, dr.name, "P-4").paused?.why, "waiting", "draft: a paused pilot");
    assert.ok(C.pilotOne(ps, own, dr.name, "P-2").reopened.to.startsWith(dr.name), "draft: reopen with the new address");
    for (const x of [ps, srv, mir]) x.db.close();
}
// ── pilot coverage: target, checks k[/n], inheritance, transfer ──
{
    const C = await import("../src/core.mjs");
    const ps = newStore("pilot-coverage.db"), L0 = { actor: null, via: "cli" };
    C.initPlan(ps, L0, { name: "cov", title: "Coverage" }); C.upsertTrack(ps, L0, "cov", { key: "A", title: "A" });
    for (const k of ["a", "b"]) C.addItem(ps, L0, "cov", { key: k, track: "A", title: `stage ${k}`, dur: 1 });
    const F = { where: "host-12, host-8, host-10", next: "2026-11-11", criterion: "0 mismatches" };
    const p1 = C.openPilotOn(ps, L0, "cov", "a", { title: "cards, wave 1", ...F, target: 538, unit: "customers" });
    assert.deepEqual([p1.target, p1.unit], [538, "customers"], "pilot: target and unit are saved");
    let v = C.pilotOne(ps, L0, "cov", "P-1");
    assert.deepEqual([v.target, v.unit, v.coverage], [538, "customers", undefined], "pilot with a target: no coverage yet");
    for (const bad of [{ target: 538 }, { unit: "customers" }, { target: 0, unit: "customers" }, { target: 1_000_000_001, unit: "customers" }, { target: 1.5, unit: "customers" }, { target: 538, unit: "" }, { target: 538, unit: "x".repeat(41) }])
        assert.throws(() => C.openPilotOn(ps, L0, "cov", "b", { title: "wrong target", ...F, ...bad }), code("invalid"), `pilot target: ${JSON.stringify(bad)}`);
    C.openPilotOn(ps, L0, "cov", "b", { title: "no target", ...F });
    const before = ps.db.prepare("select count(*) n from pilot_events").get().n;
    assert.throws(() => C.checkPilot(ps, L0, "cov", "P-2", { text: "no target", covered: 10 }), (e) => e.code === "invalid" && /--covered k\/n/.test(e.message), "covered k without a target: invalid and a hint");
    assert.equal(ps.db.prepare("select count(*) n from pilot_events").get().n, before, "a refused check without a target writes no record");
    assert.throws(() => C.checkPilot(ps, L0, "cov", "P-1", { text: "more than the target", covered: 540, total: 538 }), code("invalid"), "covered > total: refused");
    for (const bad of [{ covered: -1 }, { covered: 1.5 }, { covered: 1, total: 0 }, { covered: 1, total: 1_000_000_001 }, { total: 538 }])
        assert.throws(() => C.checkPilot(ps, L0, "cov", "P-1", { text: "wrong coverage", ...bad }), code("invalid"), `check coverage: ${JSON.stringify(bad)}`);
    const ck1 = C.checkPilot(ps, L0, "cov", "P-1", { text: "second pass", covered: 537, at: "2026-11-10" });
    assert.deepEqual(ck1.coverage, { covered: 537, total: 538, unit: "customers", pct: 99.8, at: "2026-11-10" }, "covered k: the denominator is the pilot target, percent to one decimal");
    C.checkPilot(ps, L0, "cov", "P-1", { text: "check without coverage", at: "2026-11-11" });
    v = C.pilotOne(ps, L0, "cov", "P-1");
    assert.deepEqual(v.coverage, ck1.coverage, "a check without covered does not change the current coverage");
    assert.equal(v.checks.length, 2, "a check without covered is still written");
    const ck2 = C.checkPilot(ps, L0, "cov", "P-1", { text: "all hosts", covered: 1638, total: 1699, at: "2026-11-12" });
    assert.deepEqual(ck2.coverage, { covered: 1638, total: 1699, unit: "customers", pct: 96.4, at: "2026-11-12" }, "covered k/n: new coverage and percent");
    assert.equal(C.checkPilot(ps, L0, "cov", "P-2", { text: "almost all", covered: 26034, total: 26047, at: "2026-11-12" }).coverage.pct, 99.9, "not all covered: not 100 % (rounding 99.95 → 99.9)");
    assert.equal(C.checkPilot(ps, L0, "cov", "P-2", { text: "all", covered: 26047, total: 26047, at: "2026-11-12" }).coverage.pct, 100, "all covered: 100 %");
    assert.equal(C.checkPilot(ps, L0, "cov", "P-2", { text: "start", covered: 1, total: 26047, at: "2026-11-12" }).coverage.pct, 0.1, "anything covered: not 0 %");
    v = C.pilotOne(ps, L0, "cov", "P-1");
    assert.deepEqual([v.target, v.unit, v.coverage.total], [1699, "customers", 1699], "an explicit total becomes the current target");
    const brief = C.itemView(ps, L0, "cov", "a").item.pilots.find((p) => p.id === "cov/P-1");
    assert.deepEqual([brief.target, brief.unit, brief.coverage], [1699, "customers", ck2.coverage], "pilotBrief: target and coverage on the stage");
    // repeated publish: the pilot is already on the server, the body has only a new check "covered k" without a denominator; the target comes from the server base
    {
        const cs = newStore("cov-srv.db");
        const cown = { actor: C.withActor(cs, { id: "41", email: "own@x.ru", name: "Olga" }), via: "cli" };
        const x1 = C.exportPlan(ps, L0, "cov", { logs: true });
        const { events: ce, logs: cl, closes: cc, parks: cp, questions: cq, question_events: cqe, nows: cn, pilots: cpl, pilot_events: cpe, baselines: cb, ...cplan } = x1;
        C.upsertPlan(cs, cown, { name: "cov", plan: cplan, events: ce, logs: cl, baselines: cb, closes: cc, parks: cp, questions: cq, question_events: cqe, nows: cn, pilots: cpl, pilot_events: cpe });
        const p1 = cpl.find((p) => p.n === 1);
        const fresh = [{ pilot_uid: p1.uid, ev: "check", at: "2026-11-13", text: "another pass", covered: 1650, uid: "6b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5c" }];
        const r2 = C.upsertPlan(cs, cown, { name: "cov", plan: cplan, pilots: [], pilot_events: fresh });
        assert.ok(r2.added >= 1, "repeated publish: a covered k check of a pilot from the server is accepted");
        assert.deepEqual(C.pilotOne(cs, cown, "cov", "P-1").coverage, { covered: 1650, total: 1699, unit: "customers", pct: 97.1, at: "2026-11-13" }, "coverage on the server: from the target in its base");
    }
    const ex1 = C.closePilot(ps, L0, "cov", "P-1", { outcome: "extend", title: "cards, wave 2", next: F.next });
    assert.deepEqual([ex1.extended.target, ex1.extended.unit], [1699, "customers"], "extend inherits the current target and unit");
    assert.deepEqual([C.pilotOne(ps, L0, "cov", "P-3").target, C.pilotOne(ps, L0, "cov", "P-3").coverage], [1699, undefined], "the new pilot has a target, coverage is not copied");
    const ex2 = C.closePilot(ps, L0, "cov", "P-3", { outcome: "extend", title: "another unit", target: 100, unit: "hosts" });
    assert.deepEqual([ex2.extended.target, ex2.extended.unit], [100, "hosts"], "extend: a new target/unit pair replaces inheritance");
    assert.throws(() => C.closePilot(ps, L0, "cov", "P-4", { outcome: "rollback", why: "rollback", target: 10, unit: "hosts" }), code("invalid"), "target/unit on an outcome other than extend: refused");
    const ck0 = C.checkPilot(ps, L0, "cov", "P-2", { text: "the target appeared in a check", covered: 10, total: 20, at: "2026-11-12" });
    assert.deepEqual(ck0.coverage, { covered: 10, total: 20, unit: null, pct: 50, at: "2026-11-12" }, "coverage without a unit: unit null");
    assert.throws(() => C.closePilot(ps, L0, "cov", "P-2", { outcome: "extend", title: "needs a unit" }), code("invalid"), "inheriting a target without a unit needs an explicit pair");
    const ex3 = C.closePilot(ps, L0, "cov", "P-2", { outcome: "extend", title: "with a unit", next: F.next, target: 20, unit: "clients" });
    assert.deepEqual([ex3.extended.target, ex3.extended.unit], [20, "clients"], "a target without an original unit can be extended with an explicit pair");
    // transfer: export → import, publish (repeat without duplicates), mirror, draft
    const ex = C.exportPlan(ps, L0, "cov", { logs: true });
    assert.deepEqual([ex.pilots.find((p) => p.n === 1).target, ex.pilots.find((p) => p.n === 1).unit], [538, "customers"], "export: the original pilot target");
    assert.deepEqual([ex.pilot_events.find((e) => e.text === "second pass").covered, ex.pilot_events.find((e) => e.text === "second pass").total], [537, undefined], "export: covered k is kept without an explicit total");
    assert.deepEqual([ex.pilot_events.find((e) => e.text === "all hosts").covered, ex.pilot_events.find((e) => e.text === "all hosts").total], [1638, 1699], "export: covered k/n carries both numbers");
    const { events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1, baselines: b1, ...pl } = ex;
    C.importPlan(ps, L0, { name: "cov2", plan: { ...pl, uid: undefined }, events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1 });
    const iv = C.pilotOne(ps, L0, "cov2", "P-1");
    assert.deepEqual([iv.target, iv.unit, iv.coverage.covered, iv.coverage.total, iv.coverage.pct], [1699, "customers", 1638, 1699, 96.4], "import: the current target and coverage are restored");
    const srv = newStore("pilot-coverage-srv.db");
    const body = { name: "cov", plan: pl, events: e1, logs: l1, baselines: b1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1 };
    assert.ok(C.upsertPlan(srv, L0, body).created && C.pilotOne(srv, L0, "cov", "P-1").coverage.pct === 96.4, "publish: coverage on the server");
    assert.equal(C.upsertPlan(srv, L0, body).added, 0, "repeated publish with coverage: no duplicates");
    assert.throws(() => C.upsertPlan(srv, L0, { ...body, pilots: pl1.map((p) => p.n === 1 ? { ...p, target: 539 } : p) }), code("conflict"), "repeated publish: another target under the uid, conflict");
    assert.throws(() => C.upsertPlan(srv, L0, { ...body, pilot_events: pe1.map((e) => e.text === "all hosts" ? { ...e, covered: 1637 } : e) }), code("conflict"), "repeated publish: another covered under the uid, conflict");
    const mir = newStore("pilot-coverage-mir.db");
    await C.createMirror(mir, "cov", "http://srv", async (cur) => C.syncPlan(srv, L0, "cov", cur));
    assert.deepEqual([C.pilotOne(mir, L0, "cov", "P-1").target, C.pilotOne(mir, L0, "cov", "P-1").coverage.total], [1699, 1699], "mirror: target and coverage by sync");
    C.checkPilot(srv, L0, "cov", "P-4", { text: "half of the hosts", covered: 50 });
    await C.refreshMirror(mir, "cov", async (cur) => C.syncPlan(srv, L0, "cov", cur));
    assert.deepEqual(C.pilotOne(mir, L0, "cov", "P-4").coverage, { covered: 50, total: 100, unit: "hosts", pct: 50, at: C.pilotOne(srv, L0, "cov", "P-4").coverage.at }, "mirror: catch-up of covered by the cursor");
    const dr = C.createDraft(ps, L0, "cov", {});
    assert.deepEqual([C.pilotOne(ps, L0, dr.name, "P-1").target, C.pilotOne(ps, L0, dr.name, "P-1").coverage.covered], [1699, 1638], "draft: target and coverage copied");
    const badImp = (pilots, pilot_events) => () => C.importPlan(ps, L0, { name: "cov3", plan: { ...pl, uid: undefined }, pilots, pilot_events });
    assert.throws(badImp(pl1.map((p) => p.n === 1 ? { ...p, unit: undefined } : p), pe1), code("invalid"), "transfer: target without unit, refused");
    assert.throws(badImp(pl1, pe1.map((e) => e.ev === "extend" ? { ...e, covered: 1 } : e)), code("invalid"), "transfer: covered only on a check");
    assert.throws(badImp(pl1, pe1.map((e) => e.text === "all hosts" ? { ...e, covered: 1700 } : e)), code("invalid"), "transfer: covered above total, refused");
    for (const x of [ps, srv, mir]) x.db.close();
}
// check metrics and criterion thresholds: parsing, comparison, series, extension, transfer
{
    const C = await import("../src/core.mjs");
    const ps = newStore("pilot-metrics.db"), L0 = { actor: null, via: "cli" };
    C.initPlan(ps, L0, { name: "pm", title: "Metrics" }); C.upsertTrack(ps, L0, "pm", { key: "A", title: "A" });
    for (const k of ["a", "b", "c"]) C.addItem(ps, L0, "pm", { key: k, track: "A", title: `stage ${k}`, dur: 1 });
    const F = { where: "host-1", next: "2026-11-20", criterion: "a metric threshold" };
    const p1 = C.openPilotOn(ps, L0, "pm", "a", { title: "graph on the engine", ...F, thresholds: ["failures=0", "latency_s <= 60"] });
    assert.deepEqual(p1.thresholds, [{ metric: "failures", op: "=", value: 0 }, { metric: "latency_s", op: "<=", value: 60 }], "pilot: thresholds parsed and saved (spaces around op)");
    const v0 = C.pilotOne(ps, L0, "pm", "P-1");
    assert.deepEqual([v0.thresholds, v0.last, v0.series], [p1.thresholds, undefined, undefined], "pilot with thresholds: no comparison and no series yet");
    // parsing a threshold string: all operators, spaces; an unknown operator is invalid
    assert.deepEqual(C.pilotThresholdOf("m <=1"), { metric: "m", op: "<=", value: 1 }, "threshold: a space before op and none after");
    for (const op of C.PILOT_OPS) assert.equal(C.pilotThresholdOf(`m${op}2`).op, op, `threshold: operator ${op}`);
    assert.throws(() => C.pilotThresholdOf("m <> 2"), code("invalid"), "threshold: unknown operator, invalid");
    assert.throws(() => C.pilotThresholdOf("m=12,5"), (e) => code("invalid")(e) && /the decimal sign is a dot/.test(e.message), "threshold: a comma gives a hint about the dot");
    assert.throws(() => C.openPilotOn(ps, L0, "pm", "b", { title: "duplicate threshold", ...F, thresholds: ["x=1", "x=2"] }), code("invalid"), "threshold: repeated name, invalid");
    assert.throws(() => C.openPilotOn(ps, L0, "pm", "b", { title: "many thresholds", ...F, thresholds: Array.from({ length: 11 }, (_, i) => `x${i}=0`) }), code("invalid"), "at most 10 thresholds");
    assert.throws(() => C.openPilotOn(ps, L0, "pm", "b", { title: "name with a space", ...F, thresholds: ["x y=1"] }), code("invalid"), "metric name with a space: invalid");
    const pNoTh = C.openPilotOn(ps, L0, "pm", "b", { title: "no thresholds", ...F });
    assert.equal(pNoTh.thresholds, undefined, "pilot without thresholds: no field");
    // comparing a check: ok / fail / missing
    const ck1 = C.checkPilot(ps, L0, "pm", "P-1", { text: "many failures", at: "2026-11-11", metrics: [{ name: "failures", value: 2 }, { name: "latency_s", value: 12.5 }] });
    assert.deepEqual(ck1.thresholdsOk, { ok: 1, total: 2 }, "check: thresholds 1 of 2");
    const v1 = C.pilotOne(ps, L0, "pm", "P-1");
    assert.deepEqual(v1.checks[0].metrics, [{ name: "failures", value: 2 }, { name: "latency_s", value: 12.5 }], "check: metrics saved");
    assert.deepEqual(v1.checks[0].verdicts.map((z) => [z.metric, z.state, z.actual]), [["failures", "fail", 2], ["latency_s", "ok", 12.5]], "comparison: failures ✗ (2), latency_s ✓ (12.5)");
    assert.deepEqual(v1.last, { ok: 1, total: 2, at: "2026-11-11" }, "last comparison: k of n by the check date");
    assert.deepEqual(v1.series, { "failures": [{ at: "2026-11-11", value: 2 }], "latency_s": [{ at: "2026-11-11", value: 12.5 }] }, "metric series: a point (check date, value)");
    const ck2 = C.checkPilot(ps, L0, "pm", "P-1", { text: "no failures", at: "2026-11-12", metrics: [{ name: "failures", value: 0 }] });
    assert.deepEqual(ck2.thresholdsOk, { ok: 1, total: 2 }, "check with one metric: also 1 of 2");
    assert.deepEqual(C.pilotOne(ps, L0, "pm", "P-1").checks[1].verdicts[1], { metric: "latency_s", op: "<=", value: 60, state: "missing" }, "no metric in the check: missing");
    C.checkPilot(ps, L0, "pm", "P-1", { text: "checked by eye", at: "2026-11-13" });
    const v3 = C.pilotOne(ps, L0, "pm", "P-1");
    assert.deepEqual(v3.last, { ok: 1, total: 2, at: "2026-11-12" }, "a check without metrics does not move the last comparison");
    assert.equal(v3.checks[2].verdicts, undefined, "a check without metrics has no verdicts");
    assert.equal(v3.series["failures"].length, 2, "a check without metrics does not add to series");
    // pilotBrief and pilotsView: thresholdsOk by the last comparison
    assert.deepEqual(C.itemView(ps, L0, "pm", "a").item.pilots.find((p) => p.id === "pm/P-1").thresholdsOk, { ok: 1, total: 2 }, "pilotBrief: thresholdsOk");
    assert.deepEqual(C.pilotsView(ps, L0, { plan: "pm" }).rows.find((r) => r.id === "pm/P-1").thresholdsOk, { ok: 1, total: 2 }, "pilotsView: thresholdsOk on the row");
    // metrics: checks of value and name
    const badMet = (metrics) => () => C.checkPilot(ps, L0, "pm", "P-1", { text: "broken metric", metrics });
    assert.throws(badMet([{ name: "m", value: "12,5" }]), (e) => code("invalid")(e) && /the decimal sign is a dot/.test(e.message), "metric: a comma gives a hint about the dot");
    assert.throws(badMet([{ name: "m", value: 2 }, { name: "m", value: 3 }]), code("invalid"), "metric: repeated name in a check, invalid");
    assert.throws(badMet([{ name: "m", value: Number.NaN }]), code("invalid"), "metric: non-finite value, invalid");
    assert.throws(badMet(Array.from({ length: 21 }, (_, i) => ({ name: `m${i}`, value: i }))), code("invalid"), "at most 20 metrics");
    assert.throws(badMet([{ name: "x".repeat(41), value: 1 }]), code("invalid"), "metric name longer than 40: invalid");
    assert.throws(badMet([{ name: "m n", value: 1 }]), code("invalid"), "metric name with a space: invalid");
    assert.deepEqual(C.pilotMetricOf("latency_s=12.5"), { name: "latency_s", value: 12.5 }, "parsing --metric name=number");
    assert.throws(() => C.pilotMetricOf("m=12,5"), (e) => /the decimal sign is a dot/.test(e.message), "--metric: a comma is invalid with a hint");
    // metrics without thresholds: metrics and series exist, no comparison or verdicts; names are case-sensitive
    C.checkPilot(ps, L0, "pm", "P-2", { text: "case matters", at: "2026-11-15", metrics: [{ name: "Failures", value: 0 }, { name: "failures", value: 1 }] });
    const vp2 = C.pilotOne(ps, L0, "pm", "P-2");
    assert.equal(vp2.last, undefined, "no thresholds: no last field");
    assert.equal(vp2.checks[0].verdicts, undefined, "no thresholds: no verdicts");
    assert.deepEqual(vp2.series, { "Failures": [{ at: "2026-11-15", value: 0 }], "failures": [{ at: "2026-11-15", value: 1 }] }, "series without thresholds; names in different case are different");
    // extension: inherits thresholds; --threshold sets them as a whole; without extend: refused
    const ex1 = C.closePilot(ps, L0, "pm", "P-1", { outcome: "extend", title: "wave 2", next: F.next });
    assert.deepEqual(ex1.extended.thresholds, p1.thresholds, "extend inherits thresholds");
    assert.equal(C.pilotOne(ps, L0, "pm", "P-3").last, undefined, "the extended pilot starts comparing anew");
    const ex2 = C.closePilot(ps, L0, "pm", "P-3", { outcome: "extend", title: "wave 3", next: F.next, thresholds: ["cpu>=90"] });
    assert.deepEqual(ex2.extended.thresholds, [{ metric: "cpu", op: ">=", value: 90 }], "extend --threshold sets thresholds as a whole (does not add)");
    assert.throws(() => C.closePilot(ps, L0, "pm", "P-4", { outcome: "rollback", why: "rollback", thresholds: ["x=1"] }), (e) => code("invalid")(e) && /--threshold only with --extend/.test(e.message), "thresholds on an outcome other than extend: refused");
    assert.deepEqual(C.checkPilot(ps, L0, "pm", "P-4", { text: "engine ok", at: "2026-11-16", metrics: [{ name: "cpu", value: 95 }] }).thresholdsOk, { ok: 1, total: 1 }, "the extended pilot is compared with the new thresholds");
    // an empty list of thresholds: no field (like "no thresholds"); a separate pilot so as not to shift the numbers above
    assert.equal(C.openPilotOn(ps, L0, "pm", "c", { title: "empty thresholds", ...F, thresholds: [] }).thresholds, undefined, "empty list of thresholds: no fields");
    // transfer: export → import
    const exAll = C.exportPlan(ps, L0, "pm", { logs: true });
    assert.deepEqual(exAll.pilots.find((p) => p.n === 1).thresholds, p1.thresholds, "export: pilot thresholds");
    assert.deepEqual(exAll.pilot_events.find((e) => e.text === "many failures").metrics, [{ name: "failures", value: 2 }, { name: "latency_s", value: 12.5 }], "export: check metrics");
    const { events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1, baselines: b1, ...pl } = exAll;
    C.importPlan(ps, L0, { name: "pm2", plan: { ...pl, uid: undefined }, events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1 });
    const iv = C.pilotOne(ps, L0, "pm2", "P-1");
    assert.deepEqual([iv.thresholds, iv.last, iv.checks[0].verdicts[0].state], [p1.thresholds, { ok: 1, total: 2, at: "2026-11-12" }, "fail"], "import: thresholds, last comparison and verdicts restored");
    assert.deepEqual(iv.series, C.pilotOne(ps, L0, "pm", "P-1").series, "import: metric series restored");
    // publish: thresholds and metrics on the server; repeated publish without duplicates; a new check with metrics for a pilot already on the server is accepted
    const srv = newStore("pilot-metrics-srv.db");
    const body = { name: "pm", plan: pl, events: e1, logs: l1, baselines: b1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1 };
    assert.ok(C.upsertPlan(srv, L0, body).created && C.pilotOne(srv, L0, "pm", "P-1").thresholds.length === 2, "publish: thresholds on the server");
    assert.equal(C.upsertPlan(srv, L0, body).added, 0, "repeated publish with thresholds and metrics: no duplicates");
    const fresh = [{ uid: "7b6f4a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b", pilot_uid: pl1.find((p) => p.n === 4).uid, ev: "check", at: "2026-11-17", text: "a run on the server", metrics: [{ name: "cpu", value: 95 }] }];
    assert.ok(C.upsertPlan(srv, L0, { ...body, pilots: [], pilot_events: fresh }).added >= 1, "repeated publish: a check with metrics for a pilot already on the server is not rejected");
    assert.deepEqual(C.pilotOne(srv, L0, "pm", "P-4").last, { ok: 1, total: 1, at: "2026-11-17" }, "server: compared with the transferred pilot thresholds");
    assert.throws(() => C.upsertPlan(srv, L0, { ...body, pilots: [], pilot_events: [{ ...fresh[0], metrics: [{ name: "cpu", value: 1 }] }] }), code("conflict"), "repeated publish: the same check uid with other metrics, conflict");
    // mirror and draft
    const mir = newStore("pilot-metrics-mir.db");
    await C.createMirror(mir, "pm", "http://srv", async (cur) => C.syncPlan(srv, L0, "pm", cur));
    assert.deepEqual([C.pilotOne(mir, L0, "pm", "P-1").thresholds, C.pilotOne(mir, L0, "pm", "P-4").last], [p1.thresholds, { ok: 1, total: 1, at: "2026-11-17" }], "mirror: thresholds, metrics and comparison by sync");
    const dr = C.createDraft(ps, L0, "pm", {});
    assert.deepEqual(C.pilotOne(ps, L0, dr.name, "P-1").thresholds, p1.thresholds, "draft: thresholds copied");
    assert.deepEqual(C.pilotOne(ps, L0, dr.name, "P-1").last, { ok: 1, total: 2, at: "2026-11-12" }, "draft: last comparison copied");
    // transfer: broken thresholds and metrics are invalid
    const badImp = (pilots, pilot_events) => () => C.importPlan(ps, L0, { name: "pm3", plan: { ...pl, uid: undefined }, pilots, pilot_events });
    assert.throws(badImp(pl1.map((p) => p.n === 1 ? { ...p, thresholds: [...p.thresholds, { metric: "failures", op: "<", value: 5 }] } : p), pe1), code("invalid"), "transfer: repeated threshold name, refused");
    assert.throws(badImp(pl1.map((p) => p.n === 1 ? { ...p, thresholds: Array.from({ length: 11 }, (_, i) => ({ metric: `m${i}`, op: "=", value: 0 })) } : p), pe1), code("invalid"), "transfer: more than 10 thresholds, refused");
    assert.throws(badImp(pl1.map((p) => p.n === 1 ? { ...p, thresholds: [{ metric: "x", op: "~", value: 1 }] } : p), pe1), code("invalid"), "transfer: unknown operator, refused");
    assert.throws(badImp(pl1, pe1.map((e) => e.ev === "extend" ? { ...e, metrics: [{ name: "m", value: 1 }] } : e)), code("invalid"), "transfer: metrics on something other than a check, refused");
    assert.throws(badImp(pl1, pe1.map((e) => e.text === "many failures" ? { ...e, metrics: [{ name: "m", value: "12,5" }] } : e)), code("invalid"), "transfer: a metric with a string value, refused");
    for (const x of [ps, srv, mir]) x.db.close();
}
// ── wave rollout, goals/units/states, links of goals with pilots, event fixes, access list,
// query count of hot views: the regression runs to the last line on Postgres (no core change was needed:
// the SQL of these blocks is already in portable form) ──
// ── stage rollout: target, waves, total coverage, inheritance, transfer ──
{   // folding a pilot follows journal order, not at: a dated outcome does not reorder a check that is later by at
    const C = await import("../src/core.mjs");
    const ps = newStore("foldorder.db"), L0 = { actor: null, via: "cli" };
    C.initPlan(ps, L0, { name: "fo", title: "Order" }); C.upsertTrack(ps, L0, "fo", { key: "A", title: "A" });
    C.addItem(ps, L0, "fo", { key: "a", track: "A", title: "stage a", dur: 1 });
    C.openPilotOn(ps, L0, "fo", "a", { title: "p", where: "w", next: "2026-11-10", criterion: "c", at: "2026-11-01" });
    C.checkPilot(ps, L0, "fo", "P-1", { text: "a check later by date", next: "2026-11-25", at: "2026-11-20" });
    C.closePilot(ps, L0, "fo", "P-1", { outcome: "accept", why: "accepted backdated", at: "2026-11-15" });
    const v = C.pilotOne(ps, L0, "fo", "P-1");
    assert.equal(v.state, "accepted", "a dated outcome after a check in the journal: accepted");
    assert.equal(v.checks.length, 1, "the check written before the outcome stays in the history");
    C.closeStore?.(ps);
}
{
    const C = await import("../src/core.mjs");
    const ps = newStore("rollout.db"), L0 = { actor: null, via: "cli" };
    C.initPlan(ps, L0, { name: "rw", title: "Rollout" }); C.upsertTrack(ps, L0, "rw", { key: "A", title: "A" });
    for (const k of ["a", "b", "c", "d", "e", "z"]) C.addItem(ps, L0, "rw", { key: k, track: "A", title: `stage ${k}`, dur: 1 });
    const F = { where: "host-12, host-8", next: "2026-11-11", criterion: "0 errors in a day" };
    // the target goes only as a pair, a number 1…10⁹, a unit of 1…40 characters
    assert.throws(() => C.patchItem(ps, L0, "rw", "b", { rollout_target: 1699 }), (e) => e.code === "invalid" && /go together/.test(e.message), "rollout without unit: invalid");
    assert.throws(() => C.patchItem(ps, L0, "rw", "b", { rollout_unit: "customers" }), code("invalid"), "unit without rollout: invalid");
    for (const bad of [{ rollout_target: 0, rollout_unit: "customers" }, { rollout_target: 1e9 + 1, rollout_unit: "customers" }, { rollout_target: 1.5, rollout_unit: "customers" },
        { rollout_target: 10, rollout_unit: "" }, { rollout_target: 10, rollout_unit: "x".repeat(41) }])
        assert.throws(() => C.patchItem(ps, L0, "rw", "b", bad), code("invalid"), `wrong rollout target: ${JSON.stringify(bad)}`);
    assert.ok(!C.itemView(ps, L0, "rw", "b").item.rollout, "a wrong target wrote nothing");
    C.patchItem(ps, L0, "rw", "a", { rollout_target: 1699, rollout_unit: "customers" });
    let it = C.itemView(ps, L0, "rw", "a").item;
    assert.deepEqual(it.rollout, { target: 1699, unit: "customers", covered: 0, pct: 0, waves: [] }, "target set, no pilots: a target without waves, coverage 0");
    assert.throws(() => C.patchItem(ps, L0, "rw", "a", { rollout_target: 1699, rollout_unit: "customers" }), (e) => e.code === "invalid" && /nothing to change/.test(e.message), "the same target again: nothing to change");
    // waves as in the spec scenario: P-2, P-3 → P-9, P-8 (P-1 and P-4…P-7 are filler on another stage)
    C.openPilotOn(ps, L0, "rw", "z", { title: "another stage", ...F });
    C.openPilotOn(ps, L0, "rw", "a", { title: "wave 1", ...F, target: 538, unit: "customers", thresholds: [{ metric: "errors", op: "=", value: 0 }] });
    C.openPilotOn(ps, L0, "rw", "a", { title: "wave 2", ...F, target: 318, unit: "customers" });
    for (let i = 0; i < 4; i++) C.openPilotOn(ps, L0, "rw", "z", { title: `filler ${i + 2}`, ...F });
    C.openPilotOn(ps, L0, "rw", "a", { title: "wave 3", ...F, target: 782, unit: "customers" });
    C.checkPilot(ps, L0, "rw", "P-2", { text: "done", covered: 538 });
    C.closePilot(ps, L0, "rw", "P-2", { outcome: "accept", why: "criterion met" });
    C.checkPilot(ps, L0, "rw", "P-3", { text: "part", covered: 318 });
    C.closePilot(ps, L0, "rw", "P-3", { outcome: "extend", title: "wave 2, continued", next: "2026-11-20" }); // P-9 is the same wave, no coverage yet
    C.checkPilot(ps, L0, "rw", "P-8", { text: "done", covered: 782 });
    it = C.itemView(ps, L0, "rw", "a").item;
    assert.deepEqual(it.rollout.waves, [
        { n: 1, pilots: ["rw/P-2"], covered: 538, total: 538, unit: "customers", state: "accepted" },
        { n: 2, pilots: ["rw/P-3", "rw/P-9"], covered: 318, total: 318, unit: "customers", state: "open" },
        { n: 3, pilots: ["rw/P-8"], covered: 782, total: 782, unit: "customers", state: "open" }],
    "waves in creation order; P-3 → P-9 is one wave; coverage of the last pilot of the wave that has coverage");
    assert.deepEqual([it.rollout.target, it.rollout.unit, it.rollout.covered, it.rollout.pct], [1699, "customers", 1638, 96.4], "sum: 538+318+782 = 1,638 of 1,699 customers · 96.4 %");
    const brief = Object.fromEntries(it.pilots.map((p) => [p.id, p.wave]));
    assert.deepEqual([brief["rw/P-2"], brief["rw/P-9"], brief["rw/P-8"]], [{ n: 1, of: 3 }, { n: 2, of: 3 }, { n: 3, of: 3 }], "pilot brief: \"wave k of n\"");
    assert.equal(C.planView(ps, L0, "rw").items.find((i) => i.key === "a").rollout.covered, 1638, "Gantt: the stage row with total coverage");
    assert.equal(C.rows(ps, L0, "rw").rows.find((r) => r.key === "a").rollout.pct, 96.4, "ls: the stage row with rollout");
    // a wave in another unit: named, its coverage is given, not included in the sum
    C.openPilotOn(ps, L0, "rw", "a", { title: "wave in hosts", ...F, target: 10, unit: "hosts", thresholds: [{ metric: "hosts", op: "=", value: 0 }] }); // P-10
    it = C.itemView(ps, L0, "rw", "a").item; // before the first check: the wave unit comes from the pilot target, the wave is already named
    assert.deepEqual([it.rollout.waves[3].excluded, it.rollout.waves[3].unit, it.rollout.waves[3].covered], [true, "hosts", undefined], "a wave in another unit without coverage: excluded by the pilot target");
    C.checkPilot(ps, L0, "rw", "P-10", { text: "hosts", covered: 5, total: 10 });
    it = C.itemView(ps, L0, "rw", "a").item;
    assert.deepEqual([it.rollout.waves[3].excluded, it.rollout.waves[3].unit, it.rollout.waves[3].covered, it.rollout.waves[3].total], [true, "hosts", 5, 10], "a wave in another unit: excluded, its coverage shown");
    assert.equal(it.rollout.covered, 1638, "a wave in another unit is not in the sum");
    const hr = C.hangingView(ps, L0).rows.find((r) => r.pilot?.id === "rw/P-9");
    assert.deepEqual([hr.rollout.target, hr.rollout.covered, hr.pilot.wave], [1699, 1638, { n: 2, of: 4 }], "Hanging: a stage with an open wave, the stage rollout and wave number on the pilot row");
    // the next wave: without criterion and thresholds it takes them from the last wave; with no pilots on the stage the criterion is required
    C.openPilotOn(ps, L0, "rw", "a", { title: "wave 4", where: "host-1…2", next: "2026-12-01" }); // P-11
    const nx = C.pilotOne(ps, L0, "rw", "P-11");
    assert.deepEqual([nx.criterion, nx.thresholds], ["0 errors in a day", [{ metric: "hosts", op: "=", value: 0 }]], "the next wave without --criterion/--threshold: the criterion and thresholds of the last wave");
    assert.throws(() => C.openPilotOn(ps, L0, "rw", "e", { title: "first pilot", where: "w", next: "2026-12-01" }), code("invalid"), "the stage has no pilots yet: criterion is required");
    // a wave without a unit counts in the sum; without a target only wave numbers; no target and no pilots: no field
    C.patchItem(ps, L0, "rw", "c", { rollout_target: 20, rollout_unit: "customers" });
    C.openPilotOn(ps, L0, "rw", "c", { title: "no unit", ...F }); // P-12
    C.checkPilot(ps, L0, "rw", "P-12", { text: "5 of 20", covered: 5, total: 20 });
    it = C.itemView(ps, L0, "rw", "c").item;
    assert.deepEqual([it.rollout.covered, it.rollout.waves[0].unit, it.rollout.waves[0].excluded], [5, undefined, undefined], "a wave without a unit: unit not shown, counts in the sum");
    C.openPilotOn(ps, L0, "rw", "d", { title: "no target", ...F }); // P-13
    assert.deepEqual(C.itemView(ps, L0, "rw", "d").item.rollout, { waves: [{ n: 1, pilots: ["rw/P-13"], state: "open" }] }, "no rollout target: waves are numbered, no total coverage");
    const zv = C.itemView(ps, L0, "rw", "z").item.rollout;
    assert.ok(!("target" in zv) && zv.waves.length === 5, "a stage with pilots and no target: only wave numbers");
    assert.ok(!C.itemView(ps, L0, "rw", "e").item.rollout, "no target and no pilots: no rollout field");
    // withdrawing the target: waves stay
    C.patchItem(ps, L0, "rw", "a", { rollout_target: null, rollout_unit: null });
    it = C.itemView(ps, L0, "rw", "a").item;
    assert.ok(!("target" in it.rollout) && !("covered" in it.rollout) && it.rollout.waves.length === 5, "target withdrawn: no total coverage, waves stay");
    assert.throws(() => C.patchItem(ps, L0, "rw", "e", { rollout_target: null, rollout_unit: null }), (e) => e.code === "invalid" && /nothing to change/.test(e.message), "withdrawing an unset target: nothing to change");
    C.patchItem(ps, L0, "rw", "e", { rollout_target: 5, rollout_unit: "groups" });
    C.patchItem(ps, L0, "rw", "e", { rollout_target: null, rollout_unit: null });
    assert.ok(!C.itemView(ps, L0, "rw", "e").item.rollout, "target withdrawn on a stage without pilots: no rollout field");
    C.patchItem(ps, L0, "rw", "a", { rollout_target: 1699, rollout_unit: "customers" });
    // transfer by structure: export --structure → apply (into a new plan and into the diff on withdrawal)
    const struct = C.exportPlan(ps, L0, "rw", { structure: true });
    assert.deepEqual([struct.items.find((i) => i.key === "a").rollout_target, struct.items.find((i) => i.key === "a").rollout_unit], [1699, "customers"], "export --structure carries the target");
    assert.ok(!("rollout_target" in struct.items.find((i) => i.key === "b")), "a stage without a target: no rollout_target in the structure");
    C.initPlan(ps, L0, { name: "rw2", title: "Copy" });
    assert.equal(C.applyStructure(ps, L0, "rw2", { structure: struct, dry: false }).applied, true, "apply of a target into an empty plan");
    assert.equal(C.exportPlan(ps, L0, "rw2", { structure: true }).items.find((i) => i.key === "a").rollout_target, 1699, "apply: target transferred");
    const st2 = { ...struct, items: struct.items.map((i) => i.key === "a" ? (({ rollout_target, rollout_unit, ...x }) => x)(i) : i) };
    assert.ok(C.applyStructure(ps, L0, "rw2", { structure: st2, dry: true }).changed.includes("a"), "apply: withdrawing the target is in the diff");
    assert.throws(() => C.applyStructure(ps, L0, "rw2", { structure: { ...st2, items: st2.items.map((i) => i.key === "b" ? { ...i, rollout_target: 0, rollout_unit: "customers" } : i) }, dry: true }), code("invalid"), "structureShape: rollout_target 0, invalid");
    assert.throws(() => C.applyStructure(ps, L0, "rw2", { structure: { ...st2, items: st2.items.map((i) => i.key === "b" ? { ...i, rollout_target: 1699 } : i) }, dry: true }), code("invalid"), "structureShape: rollout_target without rollout_unit, invalid");
    // transfer: import, publish, mirror, draft
    const ex = C.exportPlan(ps, L0, "rw", { logs: true });
    const { events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1, baselines: b1, ...pl } = ex;
    C.importPlan(ps, L0, { name: "rw3", plan: { ...pl, uid: undefined }, events: e1, logs: l1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1 });
    assert.deepEqual(C.itemView(ps, L0, "rw3", "a").item.rollout.covered, 1638, "import: target and waves transferred");
    const srv = newStore("rollout-srv.db");
    const up = { name: "rw", plan: pl, events: e1, logs: l1, baselines: b1, closes: c1, parks: p1x, questions: q1, question_events: qe1, nows: n1, pilots: pl1, pilot_events: pe1 };
    assert.ok(C.upsertPlan(srv, L0, up).created && C.itemView(srv, L0, "rw", "a").item.rollout.target === 1699, "publish: target on the server");
    assert.equal(C.upsertPlan(srv, L0, up).added, 0, "repeated publish with a target: no duplicates");
    const mir = newStore("rollout-mir.db");
    await C.createMirror(mir, "rw", "http://srv", async (cur) => C.syncPlan(srv, L0, "rw", cur));
    assert.deepEqual([C.itemView(mir, L0, "rw", "a").item.rollout.target, C.itemView(mir, L0, "rw", "a").item.rollout.covered], [1699, 1638], "mirror: target and waves by sync");
    const dr = C.createDraft(ps, L0, "rw", {});
    assert.equal(C.exportPlan(ps, L0, dr.name, { structure: true }).items.find((i) => i.key === "a").rollout_target, 1699, "draft: target copied");
    for (const x of [ps, srv, mir]) x.db.close();
}
// goals above plans: folding, computation, refusals, rights by goal, hidden stages, the journal is append-only
{
    const C = await import("../src/core.mjs");
    const ps = newStore("outcomes.db"), L0 = { actor: null, via: "cli" };
    const a1 = C.withActor(ps, { id: "91", email: "own1@x.ru", name: "Goal owner", roles: [] }), a2 = C.withActor(ps, { id: "92", email: "bob2@x.ru", name: "Stranger", roles: [] });
    const W1 = { actor: a1, via: "cli" }, W2 = { actor: a2, via: "ui" };
    const cnt = (t) => ps.db.prepare(`select count(*) n from ${t}`).get().n;
    const dayAgo = (n) => new Date(Date.parse(`${C.todayTz()}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
    // the goal schema is created by the migration on a clean base; the journal uses append triggers outside the frozen mask (names *_append_*)
    assert.equal(trgN(ps.db, "%_no_update", "%_no_delete"), 19, "the frozen trigger mask is untouched");
    // goal units added outcome_units and outcome_unit_marks: two journals, the same append triggers;
    // goal states added outcome_state_marks: one more pair
    assert.equal(trgN(ps.db, "outcome%_append%"), 12, "goal states: the state journal is append-only too (12 triggers)");
    // the update/delete ban fires per row: checked below, when all three journals have data
    // the spec example: 405 → 0, point 295 → 27.2 %; going back gives a negative percent without clipping
    const g1 = C.outcomeAdd(ps, L0, { title: "Fewer errors", why: "stabilise the night", metric: "errors_per_day", unit: "errors", base: 405, target: 0, better: "less" });
    assert.deepEqual([g1.id, g1.cur, g1.kind, g1.every], ["G-1", 405, "value", 7], "creation: cur is the base, no points");
    assert.equal(g1.pct, 0, "percent from the base: 0");
    assert.equal(C.measure(ps, L0, "G-1", { value: 295, source: "logs" }).pct, 27.2);
    assert.equal(C.measure(ps, L0, "G-1", { value: 295, source: "logs" }).duplicate, true, "a repeat on the same day from the same source");
    assert.equal(cnt("outcome_points"), 1, "the duplicate added no row");
    assert.throws(() => C.measure(ps, L0, "G-1", { value: 1, total: 2, source: "x" }), (e) => code("invalid")(e) && /no denominator needed/.test(e.message), "values: no denominator");
    assert.throws(() => C.measure(ps, L0, "G-1", { value: 1, source: "x", at: "2026-13-99" }), code("invalid"), "--at is a real date");
    // fraction: base 0/21, goal 21/21; 10/21 → 47.6 %, then the denominator moved: 10/25 → 40 %
    const g2 = C.outcomeAdd(ps, L0, { title: "All customers", metric: "cabinet_share", base: 0, base_total: 21, target: 21, target_total: 21, better: "more" });
    assert.equal(g2.kind, "ratio");
    assert.equal(C.measure(ps, L0, "G-2", { value: 10, total: 21, source: "run" }).pct, 47.6);
    assert.equal(C.measure(ps, L0, "G-2", { value: 10, total: 25, source: "run" }).pct, 40, "another denominator: a new point on the same day from the same source");
    assert.equal(C.measure(ps, L0, "G-2", { value: 10, total: 25, source: "run" }).duplicate, true);
    assert.equal(C.measure(ps, L0, "G-2", { value: 21, total: 21, source: "result" }).reached?.at.slice(0, 10), C.todayTz(), "reached: the first point that got to the goal");
    assert.throws(() => C.measure(ps, L0, "G-2", { value: 1, source: "x" }), (e) => code("invalid")(e) && /k\/N/.test(e.message), "fraction: a measurement of the form k/N is needed");
    assert.throws(() => C.measure(ps, L0, "G-2", { value: 1, total: 0, source: "x" }), code("invalid"), "zero denominator");
    // creation refusals happen before writing, numbers are not spent
    assert.throws(() => C.outcomeAdd(ps, L0, { title: "x", metric: "m", base: 5, target: 5, better: "more" }), (e) => code("invalid")(e) && /the base equals the goal/.test(e.message));
    assert.throws(() => C.outcomeAdd(ps, L0, { title: "x", metric: "m", base: 0, base_total: 21, target: 21, better: "more" }), (e) => code("invalid")(e) && /the denominator is given on the base and the goal together/.test(e.message));
    assert.throws(() => C.outcomeAdd(ps, L0, { title: "x", metric: "m", base: "12,5", target: 1, better: "more" }), (e) => code("invalid")(e) && /dot/.test(e.message), "the decimal sign is a dot");
    assert.throws(() => C.outcomeAdd(ps, L0, { title: "x", metric: "m", base: 1, target: 2, better: "anyhow" }), code("invalid"));
    assert.throws(() => C.outcomeAdd(ps, L0, { title: "x", metric: "m", base: 1, target: 2, better: "more", every: 0 }), code("invalid"));
    assert.throws(() => C.outcomeAdd(ps, L0, { metric: "m", base: 1, target: 2, better: "more" }), code("invalid"), "title is required");
    assert.equal(cnt("outcomes"), 2, "a refusal writes nothing");
    // rights by goal: anyone signed in may measure; amend/close only the owner (authz through core)
    const g3 = C.outcomeAdd(ps, W1, { title: "Other hands", metric: "m3", base: 1, target: 2, better: "more" });
    assert.equal(C.outcomeView(ps, L0, g3.id).owner?.actor?.key, "own1", "the owner is the creating account");
    assert.deepEqual([C.outcomeView(ps, W2, g3.id).can.amend, C.outcomeView(ps, W1, g3.id).can.amend, C.outcomeView(ps, L0, g3.id).can.amend],
        [false, true, true], "can: not for someone else, yes for the owner and locally");
    assert.throws(() => C.outcomeAmend(ps, W2, g3.id, { target: 3, reason: "someone else's" }), (e) => code("forbidden")(e) && /is only for the goal owner/.test(e.message));
    assert.throws(() => C.outcomeClose(ps, W2, g3.id, { why: "someone else's" }), code("forbidden"));
    assert.ok(C.measure(ps, W2, g3.id, { value: 1.5, source: "someone else's measurement" }).pct > 0, "anyone may measure");
    assert.equal(ps.db.prepare("select actor_user_id a from outcome_points order by id desc limit 1").get().a, "92", "a measurement carries its author");
    assert.throws(() => C.outcomeAmend(ps, W1, g3.id, { target: 10 }), (e) => code("invalid")(e) && /--reason/.test(e.message), "--reason is required");
    assert.throws(() => C.outcomeAmend(ps, W1, g3.id, { reason: "empty" }), (e) => code("invalid")(e) && /at least one field/.test(e.message));
    const am = C.outcomeAmend(ps, W1, g3.id, { target: 10, every: 1, reason: "goal further, measure more often" });
    assert.deepEqual(am.amended, { target: 10, every: 1 });
    assert.equal(am.pct, 5.6, "percent recomputed from the new goal");
    assert.throws(() => C.outcomeAmend(ps, W1, g3.id, { base: 10, reason: "r" }), (e) => code("invalid")(e) && /the base equals the goal/.test(e.message), "base = goal after an amend");
    const v3 = C.outcomeView(ps, L0, g3.id);
    assert.deepEqual([v3.target, v3.base, v3.every, v3.amends.length, v3.amends[0].why], [10, 1, 1, 1, "goal further, measure more often"], "an amend evolves the fields");
    // the journals are append-only: the BEFORE trigger fires per row; by now the tables in all three are not empty
    for (const q of ["update outcomes set title = 'x'", "delete from outcomes", "update outcome_marks set why = 'x'", "delete from outcome_marks",
        "update outcome_points set value = 0", "delete from outcome_points"])
        assert.throws(() => ps.db.exec(q), /append-only/, q);
    // stale: more days since the last point than every
    const g4 = C.outcomeAdd(ps, L0, { title: "Freshness", metric: "m4", base: 100, target: 0, better: "less", every: 1 });
    assert.equal("stale" in C.outcomeView(ps, L0, g4.id), false, "created today: not stale");
    C.measure(ps, L0, g4.id, { value: 90, at: dayAgo(3), source: "back" });
    assert.equal(C.outcomeView(ps, L0, g4.id).stale, 3, "stale: days without a measurement above every");
    // onTrack/late: only with a due date
    C.outcomeAdd(ps, L0, { title: "By the date", metric: "m5", base: 0, target: 100, better: "more", base_at: dayAgo(10), due: dayAgo(1) });
    assert.deepEqual([C.outcomeView(ps, L0, "G-5").late, C.outcomeView(ps, L0, "G-5").onTrack], [true, false], "the due date passed, the goal is not reached");
    C.outcomeAdd(ps, L0, { title: "On schedule", metric: "m6", base: 0, target: 100, better: "more", base_at: dayAgo(10), due: dayAgo(-10) });
    assert.equal(C.outcomeView(ps, L0, "G-6").onTrack, false, "no measurement: behind the line");
    C.measure(ps, L0, "G-6", { value: 60, source: "ok" });
    assert.deepEqual([C.outcomeView(ps, L0, "G-6").onTrack, "late" in C.outcomeView(ps, L0, "G-6")], [true, false], "ahead of the line: on track");
    // links: stage <plan>/<key>, view, refusals
    C.initPlan(ps, L0, { name: "gplans", title: "G plans" });
    C.upsertTrack(ps, L0, "gplans", { key: "A", title: "A" });
    C.addItem(ps, L0, "gplans", { key: "s", track: "A", title: "Stage", dur: 2 });
    assert.equal(C.outcomeLink(ps, L0, g4.id, { item: "gplans/s" }).item, "gplans/s");
    const iv = C.outcomeView(ps, L0, g4.id).items;
    assert.deepEqual([iv.length, iv[0].id, iv[0].title], [1, "gplans/s", "Stage"]);
    assert.ok(iv[0].status && "end" in iv[0], "a stage in the view: with status and end forecast");
    assert.throws(() => C.outcomeLink(ps, L0, g4.id, { item: "gplans/s" }), (e) => code("conflict")(e) && /is already linked/.test(e.message));
    assert.throws(() => C.outcomeLink(ps, L0, g4.id, { item: "gplans/nope" }), code("not_found"), "no stage");
    assert.throws(() => C.outcomeUnlink(ps, L0, g4.id, { item: "noplan/s" }), (e) => code("not_found")(e) && /no plan noplan/.test(e.message));
    C.outcomeUnlink(ps, L0, g4.id, { item: "gplans/s", why: "changed my mind" });
    assert.deepEqual(C.outcomeView(ps, L0, g4.id).items, [], "unlink: the view is empty");
    assert.throws(() => C.outcomeUnlink(ps, L0, g4.id, { item: "gplans/s" }), (e) => code("conflict")(e) && /is not linked/.test(e.message));
    // an invisible plan: the goal owner can link the stage, someone else sees hidden, linking by someone else gives "no plan" (no leak)
    C.initPlan(ps, W1, { name: "gpriv", title: "Private" });
    C.upsertTrack(ps, W1, "gpriv", { key: "A", title: "A" });
    C.addItem(ps, W1, "gpriv", { key: "x", track: "A", title: "Hidden stage", dur: 1 });
    ps.db.prepare("update plans set visibility = 'private' where name = 'gpriv'").run();
    const g8 = C.outcomeAdd(ps, W1, { title: "A goal about the private one", metric: "m8", base: 1, target: 2, better: "more" });
    C.outcomeLink(ps, W1, g8.id, { item: "gpriv/x" });
    assert.deepEqual(C.outcomeView(ps, W2, g8.id).items, [{ hidden: true }], "a stage of an invisible plan: hidden, no leak");
    assert.equal(C.outcomeView(ps, W1, g8.id).items[0].id, "gpriv/x", "the owner gets the full stage");
    assert.throws(() => C.outcomeLink(ps, W2, g8.id, { item: "gpriv/x" }), (e) => code("not_found")(e) && /no plan gpriv/.test(e.message));
    assert.throws(() => C.outcomeUnlink(ps, W2, g8.id, { item: "gpriv/x" }), (e) => code("not_found")(e) && /no plan gpriv/.test(e.message), "unlinking an invisible one: also \"no plan\"");
    // the goal's own owner does not link a stage of a plan invisible to them either: an existing and a missing stage answer the same "no plan"
    const g9 = C.outcomeAdd(ps, W2, { title: "W2 probes the private one", metric: "m9", base: 1, target: 2, better: "more" });
    const marks9 = cnt("outcome_marks");
    for (const it of ["gpriv/x", "gpriv/nope"]) {
        assert.throws(() => C.outcomeLink(ps, W2, g9.id, { item: it }), (e) => code("not_found")(e) && /no plan gpriv/.test(e.message), `own goal, invisible plan: ${it} — "no plan", no oracle`);
        assert.throws(() => C.outcomeUnlink(ps, W2, g9.id, { item: it }), (e) => code("not_found")(e) && /no plan gpriv/.test(e.message), `own goal, invisible plan, not linked: unlink ${it} — "no plan"`);
    }
    assert.equal(cnt("outcome_marks"), marks9, "own goal, invisible plan: refusals write nothing");
    assert.deepEqual(C.outcomeView(ps, W2, g9.id).items, [], "own goal, invisible plan: nothing linked");
    // linked while visible, the plan then closed to the owner: the owner can still unlink it (only a linked stage)
    ps.db.prepare("update plans set visibility = 'shared' where name = 'gpriv'").run();
    C.outcomeLink(ps, W2, g9.id, { item: "gpriv/x" });
    ps.db.prepare("update plans set visibility = 'private' where name = 'gpriv'").run();
    assert.deepEqual(C.outcomeView(ps, W2, g9.id).items, [{ hidden: true }], "linked, then hidden: the owner sees hidden");
    C.outcomeUnlink(ps, W2, g9.id, { item: "gpriv/x", why: "the plan is closed to me now" });
    assert.deepEqual(C.outcomeView(ps, W2, g9.id).items, [], "the owner unlinked a stage of a plan now hidden from them");
    // goal states: there is no close any more; reach only by an actual measurement, cancel/pause/resume/reopen
    assert.throws(() => C.outcomeClose(ps, W1, g3.id, { why: "done" }), (e) => code("invalid")(e) && /there is no goal close any more/.test(e.message) && /reach/.test(e.message) && /cancel/.test(e.message), "goal states: close is refused with a reach/cancel hint");
    assert.equal(cnt("outcome_state_marks"), 0, "goal states: a refusal writes nothing");
    assert.throws(() => C.outcomeReach(ps, W1, g3.id), (e) => code("conflict")(e) && /now 5\.6 %/.test(e.message) && /the goal is not reached/.test(e.message), "goal states: reach without getting there is refused with the current percent");
    assert.throws(() => C.outcomePause(ps, W2, g3.id, { why: "someone else's" }), (e) => code("forbidden")(e) && /pausing the goal/.test(e.message), "goal states: pause of someone else's goal, no rights");
    assert.equal(C.outcomePause(ps, W1, g3.id, { why: "waiting for data" }).state, "paused", "goal states: pause, paused");
    assert.throws(() => C.outcomePause(ps, W1, g3.id, { why: "again" }), (e) => code("conflict")(e) && /is already paused/.test(e.message), "goal states: a repeated pause is refused");
    assert.ok(C.measure(ps, L0, g3.id, { value: 1.6, source: "while paused" }).pct > 0, "goal states: a measurement while paused is accepted");
    assert.throws(() => C.outcomeReach(ps, W1, g3.id), (e) => code("conflict")(e) && /the goal is not reached/.test(e.message), "goal states: reach while paused without getting there is refused");
    assert.deepEqual([C.outcomeView(ps, W1, g3.id).can.pause, C.outcomeView(ps, W1, g3.id).can.resume], [false, true], "goal states: can while paused: resume, not pause");
    assert.equal(C.outcomeResume(ps, W1, g3.id, { due: dayAgo(-3) }).state, "set", "goal states: resume, set again");
    assert.equal(C.outcomeView(ps, L0, g3.id).due, dayAgo(-3), "goal states: resume --due became the due date");
    assert.throws(() => C.outcomeResume(ps, W1, g3.id, { why: "not paused" }), (e) => code("conflict")(e) && /goal resume only for a paused goal/.test(e.message), "goal states: resume of a set goal is refused");
    assert.throws(() => C.outcomeReopen(ps, W1, g3.id, { why: "nowhere" }), (e) => code("conflict")(e) && /nothing to reopen/.test(e.message), "goal states: reopen of an active one is refused");
    C.measure(ps, L0, g3.id, { value: 10, source: "got to the goal" });
    assert.throws(() => C.outcomeReach(ps, W2, g3.id, { why: "someone else's" }), code("forbidden"), "goal states: reach of someone else's goal, no rights");
    assert.equal(C.outcomeReach(ps, W1, g3.id, { why: "it added up" }).state, "reached", "goal states: reach by a measurement that got there: reached");
    assert.throws(() => C.measure(ps, L0, g3.id, { value: 9, source: "x" }), (e) => code("conflict")(e) && /reopen/.test(e.message), "goal states: writing to a reached one is refused with reopen");
    assert.throws(() => C.outcomeAmend(ps, W1, g3.id, { target: 20, reason: "r" }), code("conflict"), "an amend of a reached one");
    assert.throws(() => C.outcomeLink(ps, W1, g3.id, { item: "gplans/s" }), code("conflict"), "a link to a reached one");
    assert.throws(() => C.outcomePause(ps, W1, g3.id, { why: "why" }), (e) => code("conflict")(e) && /goal pause only for a set goal/.test(e.message), "goal states: pause of a reached one is refused");
    assert.throws(() => C.outcomeResume(ps, W1, g3.id), (e) => code("conflict")(e) && /reopen/.test(e.message), "goal states: resume of a reached one: reopen hint");
    assert.throws(() => C.outcomeReach(ps, W1, g3.id), (e) => code("conflict")(e) && /goal reach only for a set or paused goal/.test(e.message), "goal states: reach of a reached one is refused");
    const st = C.outcomesView(ps, L0, { state: "all" }).rows.map((r) => r.state);
    assert.equal(C.outcomesView(ps, L0, { state: "all" }).kind, "outcomes");
    assert.deepEqual(st, st.filter((x) => x === "set" || x === "paused").concat(st.filter((x) => x === "reached" || x === "cancelled")), "goal states: state=all, active first, then finished");
    assert.ok(C.outcomesView(ps, L0).rows.every((r) => r.state === "set" || r.state === "paused"), "goal states: the default filter is set and paused");
    assert.deepEqual(C.outcomesView(ps, L0, { state: "reached" }).rows.map((r) => r.id), ["G-3"], "goal states: reached filter");
    assert.throws(() => C.outcomesView(ps, L0, { state: "krivoe" }), code("invalid"), "goal states: state only from the list");
    assert.throws(() => C.outcomeReopen(ps, W2, g3.id, { why: "someone else's" }), code("forbidden"), "reopening someone else's: no");
    assert.equal(C.outcomeReopen(ps, W1, g3.id, { why: "the work came back" }).state, "set", "goal states: reopen, set again");
    assert.ok(C.measure(ps, L0, g3.id, { value: 1.6, source: "after reopen" }).pct > 0, "after reopen measuring is allowed again");
    const v3s = C.outcomeView(ps, L0, g3.id);
    assert.deepEqual(v3s.states.map((e) => e.state), ["set", "paused", "set", "reached", "set"], "goal states: state history since creation");
    assert.equal(v3s.states[1].why, "waiting for data", "goal states: a transition carries a reason");
    assert.ok(!("ended" in v3s), "goal states: a set one after reopen has no ended");
    assert.equal(C.outcomeCancel(ps, W1, g3.id, { why: "changed our minds" }).state, "cancelled", "goal states: cancel, cancelled");
    assert.throws(() => C.outcomeCancel(ps, W1, g3.id, { why: "again" }), (e) => code("conflict")(e) && /cancel only for a set or paused goal/.test(e.message), "goal states: cancel of a cancelled one is refused");
    assert.ok(C.outcomesView(ps, L0, { state: "cancelled" }).rows.some((r) => r.id === "G-3"), "goal states: cancelled filter");
    assert.equal(C.outcomeView(ps, L0, g3.id).can.measure, false, "goal states: a cancelled one has can.measure false");
    // the state journal is append-only (rows exist from the transitions above)
    for (const q of ["update outcome_state_marks set why = 'x'", "delete from outcome_state_marks"])
        assert.throws(() => ps.db.exec(q), /append-only/, "goal states: " + q);
    // addresses and view: G-<n>, a bare number, uid; points: newest last
    assert.equal(C.outcomeView(ps, L0, "3").id, "G-3", "a number without G-: the same goal");
    assert.equal(C.outcomeView(ps, L0, g3.uid).id, "G-3", "uid: the same goal");
    assert.throws(() => C.outcomeView(ps, L0, "G-9"), (e) => code("not_found")(e) && /no goal/.test(e.message));
    assert.throws(() => C.outcomeView(ps, L0, "G-0"), code("not_found"), "there is no G-0");
    const v4 = C.outcomeView(ps, L0, g4.id);
    assert.ok(v4.points.every((p, i, a) => i === 0 || a[i - 1].at <= p.at) && v4.points.at(-1).source, "points: newest last, with a source");
    assert.equal(C.measure(ps, L0, "G-1", { value: 430, source: "went back" }).pct, -6.2, "went back: a negative percent, no clipping");
    ps.db.close();
}
// goal states: old close/reopen from outcome_marks fold by time together with the new marks
{
    const C = await import("../src/core.mjs");
    const ps = newStore("outstates-legacy.db"), L0 = { actor: null, via: "cli" };
    const a1 = C.withActor(ps, { id: "131", email: "lg@x.ru", name: "Ownerlegacy" });
    const W1 = { actor: a1, via: "cli" };
    const oldMark = (tag, oUid, ev, why, rec) => ps.db.prepare("insert into outcome_marks (uid, outcome_uid, ev, why, at, recorded_at) values (?,?,?,?,?,?)")
        .run(`${tag}-${oUid}`, oUid, ev, why, rec.slice(0, 16).replace("T", " "), rec);
    // old code wrote points with a day at-date; oldMark is a close/reopen of past days (recorded_at in the past: new transitions
    // of today fold AFTER them)
    const oldPoint = (oUid, value, at) => ps.db.prepare("insert into outcome_points (uid, outcome_uid, value, at, source) values (?,?,?,?,?)")
        .run(`pt-${oUid}-${at}`, oUid, value, at, "old code");
    // G-1: a measurement reached the goal before the old close mark: folding gives reached
    const a = C.outcomeAdd(ps, W1, { title: "Got there", metric: "l1", base: 0, target: 100, better: "more" });
    oldPoint(a.uid, 100, "2024-06-01");
    oldMark("lc1", a.uid, "close", "done", "2024-06-02T10:00:00.000Z");
    const va = C.outcomeView(ps, L0, a.id);
    assert.deepEqual([va.state, va.states.at(-1).state, va.states.at(-1).why], ["reached", "reached", "done"], "goal states: an old close with a measurement that got there: reached");
    assert.equal(va.ended.state, "reached", "goal states: a reached one has ended with a date");
    // G-2: closed without a measurement: cancelled
    const b = C.outcomeAdd(ps, W1, { title: "No measurement", metric: "l2", base: 100, target: 0, better: "less" });
    oldMark("lc2", b.uid, "close", "no longer relevant", "2024-06-03T10:00:00.000Z");
    assert.equal(C.outcomeView(ps, L0, b.id).state, "cancelled", "goal states: an old close without a measurement: cancelled");
    assert.throws(() => C.measure(ps, L0, b.id, { value: 1, source: "x" }), (e) => code("conflict")(e) && /reopen/.test(e.message), "goal states: writing to a cancelled old close is refused");
    assert.throws(() => C.outcomeReach(ps, W1, b.id), (e) => code("conflict")(e) && /reopen/.test(e.message), "goal states: reach of a cancelled one: reopen hint");
    // G-3: close without a measurement, then an old reopen: set, the history is visible
    const c = C.outcomeAdd(ps, W1, { title: "Came back", metric: "l3", base: 100, target: 0, better: "less" });
    oldMark("lc3", c.uid, "close", "gone", "2024-06-04T10:00:00.000Z");
    oldMark("lr3", c.uid, "reopen", "the work came back", "2024-06-05T10:00:00.000Z");
    assert.equal(C.outcomeView(ps, L0, c.id).state, "set", "goal states: an old reopen: set");
    assert.deepEqual(C.outcomeView(ps, L0, c.id).states.map((e) => e.state), ["set", "cancelled", "set"], "goal states: the history is built from old marks");
    // a new transition over the old history: also in states, with an author
    C.outcomePause(ps, W1, c.id, { why: "window" });
    const lastSt = C.outcomeView(ps, L0, c.id).states.at(-1);
    assert.deepEqual([lastSt.state, lastSt.why, lastSt.actor?.key], ["paused", "window", "lg"], "goal states: a new transition with an author and a reason");
    assert.deepEqual(C.outcomeView(ps, L0, c.id).states.map((e) => e.state), ["set", "cancelled", "set", "paused"], "goal states: the old history plus a new transition");
    ps.db.close();
}
// goal units: a goal as a unit list: measurement k/N with a shift, skip/unskip, conversion by amend, append journals
{
    const C = await import("../src/core.mjs");
    const ps = newStore("units.db"), L0 = { actor: null, via: "cli" };
    const a1 = C.withActor(ps, { id: "111", email: "uo@x.ru", name: "Units owner" }), a2 = C.withActor(ps, { id: "112", email: "ub@x.ru", name: "Neighbour" });
    const W1 = { actor: a1, via: "cli" }, W2 = { actor: a2, via: "ui" };
    const cnt = (t) => ps.db.prepare(`select count(*) n from ${t}`).get().n;
    const dayAgo = (n) => new Date(Date.parse(`${C.todayTz()}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
    C.initPlan(ps, L0, { name: "ug", title: "Units" });
    C.upsertTrack(ps, L0, "ug", { key: "A", title: "A" });
    C.addItem(ps, L0, "ug", { key: "r", track: "A", title: "Rollout", dur: 2 });
    C.addItem(ps, L0, "ug", { key: "v", track: "A", title: "Check", dur: 1 });
    // creation: no numbers needed, the kind is ratio with base 0 and goal "the whole list"
    const g = C.outcomeAdd(ps, W1, { title: "All customers rolled out", metric: "cabinets", unit: "pcs", units: true });
    assert.deepEqual([g.id, g.units, g.kind, g.base, g.target, g.better, g.cur, g.cur_total, g.pct], ["G-1", true, "ratio", 0, 0, "more", 0, 0, 0], "goal units: creation, a list, no points");
    assert.throws(() => C.outcomeAdd(ps, L0, { title: "x", metric: "m", base: 1, target: 2, better: "more", units: true }), (e) => code("invalid")(e) && /--base\/--target are not needed/.test(e.message), "goal units: numbers with --units are refused");
    assert.throws(() => C.outcomeAdd(ps, L0, { title: "x", metric: "m", base_total: 10, target_total: 10, units: true }), code("invalid"), "goal units: denominators with --units are refused");
    assert.ok(C.outcomeAdd(ps, L0, { title: "y", metric: "my", units: true, base_at: "2026-01-01", due: "2027-01-01" }).id, "goal units: base_at and due with --units are allowed");
    const v0 = C.outcomeView(ps, L0, "G-1");
    assert.ok(v0.units && v0.units.done === 0 && v0.units.todo.length === 0 && v0.units.shift === null, "goal units: the view has a units object without lists");
    // a measurement by list: k/N at the time of writing, points carry the number and the denominator
    const listA = [{ key: "cab-1", title: "Customer 1", status: "done", item: "ug/r" }, { key: "cab-2", title: "Customer 2", status: "todo", item: "ug/v" }, { key: "cab-3", status: "todo" }];
    const m1 = C.measure(ps, W2, "G-1", { items: listA, at: `${dayAgo(2)} 10:00`, source: "run" });
    assert.deepEqual([m1.value, m1.total, !!m1.duplicate], [1, 3, false], "goal units: measurement #1, k/N from the list");
    assert.equal(m1.pct, 33.3, "goal units: percent 1/3");
    assert.deepEqual([m1.units, cnt("outcome_units")], [true, 3], "goal units: unit rows saved together with the point");
    assert.equal(C.measure(ps, W2, "G-1", { items: listA, at: `${dayAgo(2)} 10:00`, source: "run" }).duplicate, true, "goal units: the same list on the same day from the same source: duplicate");
    assert.equal(cnt("outcome_units"), 3, "goal units: the duplicate added no rows");
    assert.throws(() => C.measure(ps, L0, "G-1", { value: 1, source: "x" }), (e) => code("invalid")(e) && /goal G-1 has a unit list: aiplan measure G-1 --items/.test(e.message), "goal units: a number for such a goal is refused with a hint");
    assert.throws(() => C.measure(ps, L0, "G-1", { items: [{ key: "z", status: "todo", item: "ug/nope" }], source: "x" }), (e) => code("invalid")(e) && /unknown stage — ug\/nope/.test(e.message), "goal units: unknown stage is refused with a list");
    assert.throws(() => C.measure(ps, L0, "G-1", { items: [{ key: "z", status: "todo" }, { key: "z", status: "done" }], source: "x" }), (e) => code("invalid")(e) && /repeats in the list/.test(e.message), "goal units: a repeated key in the list");
    assert.throws(() => C.measure(ps, L0, "G-1", { items: [], source: "x" }), code("invalid"), "goal units: an empty list is refused");
    assert.throws(() => C.measure(ps, L0, "G-1", { items: [{ key: "z", status: "todo", extra: 1 }], source: "x" }), (e) => code("invalid")(e) && /extra fields extra/.test(e.message), "goal units: an extra unit field");
    // measurement #2 today: cab-2 became done, cab-4 added; the shift against the list from two days ago (threshold ≥ 24 h)
    const m2 = C.measure(ps, W1, "G-1", { items: [{ key: "cab-1", title: "Customer 1", status: "done", item: "ug/r" },
        { key: "cab-2", title: "Customer 2", status: "done", item: "ug/v" }, { key: "cab-3", status: "todo" }, { key: "cab-4", title: "Customer 4", status: "todo", item: "ug/r" }], source: "run today" });
    assert.deepEqual([m2.value, m2.total, m2.pct], [2, 4, 50], "goal units: measurement #2, a new k/N");
    const u2 = C.outcomeView(ps, L0, "G-1").units;
    assert.deepEqual([u2.done, u2.doneList.length, u2.todo.map((x) => x.key)], [2, 2, ["cab-3", "cab-4"]], "goal units: the view, done and remaining");
    assert.deepEqual([u2.todo[0].item, u2.todo[1].item?.id], [undefined, "ug/r"], "goal units: a stage on a todo unit, none on a unit without a stage");
    assert.ok(u2.todo[1].item.status, "goal units: the unit's stage has a status");
    assert.deepEqual([u2.shift.done.map((x) => x.key), u2.shift.back, u2.shift.added.map((x) => x.key), u2.shift.removed], [["cab-2"], [], ["cab-4"], []], "goal units: the shift over a day, +done and new ones");
    assert.equal(u2.shift.since, `${dayAgo(2)} 10:00`, "goal units: the shift against a list older than a day");
    // skip and unskip (the owner): skip removes from N and recomputes the percent, unskip brings it back
    const sk = C.outcomeSkip(ps, W1, "G-1", { key: "cab-3", why: "archived customer" });
    assert.deepEqual([sk.skipped, sk.cur, sk.cur_total, sk.pct], [true, 2, 3, 66.7], "goal units: skip, the unit left N, percent recomputed");
    const v1 = C.outcomeView(ps, L0, "G-1");
    assert.deepEqual(v1.units.skipped.map((x) => [x.key, x.why]), [["cab-3", "archived customer"]], "goal units: skipped ones are in the view with a reason");
    assert.deepEqual([v1.can.skip, C.outcomeView(ps, W2, "G-1").can.skip], [true, false], "goal units: can.skip only for the owner");
    assert.throws(() => C.outcomeSkip(ps, W2, "G-1", { key: "cab-4", why: "other hands" }), (e) => code("forbidden")(e) && /is only for the goal owner/.test(e.message), "goal units: skip by another account is refused");
    assert.throws(() => C.outcomeUnskip(ps, W2, "G-1", { key: "cab-3" }), code("forbidden"), "goal units: unskip by another account is refused");
    assert.throws(() => C.outcomeSkip(ps, W1, "G-1", { key: "cab-4" }), (e) => code("invalid")(e) && /--why/.test(e.message), "goal units: skip without --why");
    assert.throws(() => C.outcomeSkip(ps, W1, "G-1", { key: "no-such", why: "x" }), (e) => code("invalid")(e) && /unit no-such is not in the last list/.test(e.message), "goal units: a key outside the last list");
    assert.throws(() => C.outcomeSkip(ps, W1, "G-1", { key: "cab-3", why: "again" }), (e) => code("conflict")(e) && /is already skipped/.test(e.message), "goal units: a double skip is refused");
    const un = C.outcomeUnskip(ps, W1, "G-1", { key: "cab-3" });
    assert.deepEqual([un.unskipped, un.cur, un.cur_total, un.pct], [true, 2, 4, 50], "goal units: unskip, the unit is back in work");
    assert.throws(() => C.outcomeUnskip(ps, W1, "G-1", { key: "cab-3" }), (e) => code("conflict")(e) && /is not skipped/.test(e.message), "goal units: unskip of one that is not skipped");
    // an ordinary goal: neither a list nor a skip
    const gnum = C.outcomeAdd(ps, W1, { title: "Numbers", metric: "num", base: 100, target: 0, better: "less" });
    assert.throws(() => C.measure(ps, L0, gnum.id, { items: [{ key: "z", status: "todo" }], source: "x" }), (e) => code("invalid")(e) && /is not a unit list/.test(e.message), "goal units: a list for an ordinary goal is refused");
    assert.throws(() => C.outcomeSkip(ps, W1, gnum.id, { key: "z", why: "y" }), (e) => code("conflict")(e) && /is not a unit list/.test(e.message), "goal units: skip of an ordinary goal is refused");
    assert.equal("units" in C.outcomeView(ps, L0, gnum.id), false, "goal units: an ordinary goal has no units object");
    // converting an ordinary goal to a list: amend --units; a repeat and someone else are refused; old numbers stay in the journal
    const g3 = C.outcomeAdd(ps, W1, { title: "Moves to a list", metric: "m3", base: 100, target: 0, better: "less" });
    C.measure(ps, L0, g3.id, { value: 80, source: "old number" });
    const conv = C.outcomeAmend(ps, W1, g3.id, { units: true, reason: "moved to units" });
    assert.equal(conv.units, true, "goal units: amend converts the goal to a list");
    assert.deepEqual(C.outcomeView(ps, L0, g3.id).amends[0].fields, { units: true }, "goal units: the mark is in the amend journal");
    const v3 = C.outcomeView(ps, L0, g3.id);
    assert.equal(v3.points.length, 1, "goal units: the old number point stays in the journal");
    assert.deepEqual([v3.cur, v3.cur_total, v3.pct, "reached" in v3], [0, 0, 0, false], "goal units: after conversion without a list: 0/0");
    assert.equal(v3.better, "more", "goal units: a list's direction is always \"more\", despite less in the column");
    assert.throws(() => C.outcomeAmend(ps, W1, g3.id, { units: true, reason: "again" }), (e) => code("conflict")(e) && /is already a unit-list goal/.test(e.message), "goal units: a repeated conversion is refused");
    assert.throws(() => C.outcomeAmend(ps, W2, g3.id, { units: true, reason: "someone else's" }), code("forbidden"), "goal units: converting someone else's goal is refused");
    assert.throws(() => C.outcomeAmend(ps, W1, g3.id, { units: false, reason: "back" }), (e) => code("invalid")(e) && /there is no conversion back/.test(e.message), "goal units: there is no conversion back");
    // a measurement after conversion: a share of the list; better less of the old goal does not matter ("more" up to the whole list)
    C.measure(ps, L0, g3.id, { items: [{ key: "q1", status: "done" }, { key: "q2", status: "todo" }], source: "units after conversion" });
    const v3b = C.outcomeView(ps, L0, g3.id);
    assert.deepEqual([v3b.cur, v3b.cur_total, v3b.pct, "reached" in v3b], [1, 2, 50, false], "goal units: a measurement after conversion, a share of the list");
    C.measure(ps, L0, g3.id, { items: [{ key: "q1", status: "done" }, { key: "q2", status: "done" }], source: "result" });
    assert.equal(C.outcomeView(ps, L0, g3.id).reached?.at.slice(0, 10), C.todayTz(), "goal units: the whole list reached: reached");
    // the unit journals are append-only (both tables already have rows)
    for (const q of ["update outcome_units set status = 'todo'", "delete from outcome_units", "update outcome_unit_marks set why = 'x'", "delete from outcome_unit_marks"])
        assert.throws(() => ps.db.exec(q), /append-only/, q);
    ps.db.close();
}
// goal × pilot × Hanging × stage panel: a check metric is a goal point, goal rows, goals on a stage
{
    const C = await import("../src/core.mjs");
    const ps = newStore("goal-links.db"), L0 = { actor: null, via: "cli" };
    const a1 = C.withActor(ps, { id: "101", email: "g1@x.ru", name: "Goal owner" }), a2 = C.withActor(ps, { id: "102", email: "g2@x.ru", name: "Neighbour" });
    const W1 = { actor: a1, via: "cli" }, W2 = { actor: a2, via: "ui" };
    const cnt = (t) => ps.db.prepare(`select count(*) n from ${t}`).get().n;
    const dayAgo = (n) => new Date(Date.parse(`${C.todayTz()}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
    C.initPlan(ps, L0, { name: "gl", title: "Goal and pilot" });
    C.upsertTrack(ps, L0, "gl", { key: "A", title: "A" });
    C.addItem(ps, L0, "gl", { key: "s", track: "A", title: "Rollout", dur: 1 });
    C.addItem(ps, L0, "gl", { key: "t", track: "A", title: "Another stage", dur: 1 });
    C.outcomeAdd(ps, W1, { title: "Fewer errors", metric: "err", unit: "errors", base: 100, target: 0, better: "less" });
    C.outcomeAdd(ps, W1, { title: "Share", metric: "share", base: 0, base_total: 10, target: 10, target_total: 10, better: "more" });
    const gC = C.outcomeAdd(ps, W1, { title: "Closed", metric: "err", base: 100, target: 0, better: "less" });
    for (const g of ["G-1", "G-2", gC.id]) C.outcomeLink(ps, W1, g, { item: "gl/s" });
    C.outcomeCancel(ps, W1, gC.id, { why: "no longer relevant" });
    const goalIds = (v) => (v.item.goals ?? []).map((x) => x.id).join(",");
    assert.equal(goalIds(C.itemView(ps, L0, "gl", "s")), "G-1,G-2", "goal links: the stage panel, open goals in creation order");
    assert.ok(!("goals" in C.itemView(ps, L0, "gl", "t").item), "goal links: an unlinked stage has no goals field");
    assert.ok(!("goals" in C.planView(ps, L0, "gl").items.find((i) => i.key === "t")), "goal links: in the plan view an unlinked stage has no goals");
    C.openPilotOn(ps, L0, "gl", "s", { title: "wave 1", where: "host-3", next: C.todayTz(), criterion: "no errors" });
    const ck = C.checkPilot(ps, L0, "gl", "P-1", { text: "first numbers", at: dayAgo(2), metrics: [{ name: "err", value: 40 }, { name: "share", value: 3 }, { name: "other", value: 1 }] });
    assert.deepEqual(ck.goalPoints, ["G-1"], "goal links: a point is written only for an open goal of the value kind");
    assert.deepEqual(ck.goalWrites, [{ id: "G-1", metric: "err", value: 40 }], "goal links: goalWrites carries the id, metric and value for the CLI");
    const pt = ps.db.prepare("select * from outcome_points order by id desc limit 1").get();
    assert.deepEqual([pt.value, pt.at, pt.source, pt.pilot_event_uid], [40, dayAgo(2), "gl/P-1", ck.uid], "goal links: the point carries the check day, the source plan/P-n and the pilot event uid");
    assert.equal(cnt("outcome_points"), 1, "goal links: ratio, closed and a metric with another name: no points");
    assert.equal(C.outcomeView(ps, L0, "G-1").pct, 60, "goal links: the goal percent recomputed from the check point");
    const ck2 = C.checkPilot(ps, L0, "gl", "P-1", { text: "timer restart", at: dayAgo(2), metrics: [{ name: "err", value: 40 }] });
    assert.ok(!ck2.goalPoints, "goal links: a repeated check with the same metric: no goalPoints");
    assert.equal(cnt("outcome_points"), 1, "goal links: a repeated check: no second goal point");
    assert.equal(C.checkPilot(ps, L0, "gl", "P-1", { text: "metrics past the goals", at: dayAgo(1), metrics: [{ name: "other", value: 2 }] }).goalPoints, undefined, "goal links: a metric without a stage goal: no goalPoints");
    // Hanging: stale (no measurement for N d.) and late (due passed, X %) for open goals; locally all, on the server only one's own (mine + owner)
    C.outcomeAdd(ps, W1, { title: "Freshness", metric: "fresh", base: 100, target: 0, better: "less", every: 1 });
    C.measure(ps, L0, "G-4", { value: 90, at: dayAgo(3), source: "back" });
    C.outcomeAdd(ps, W1, { title: "Overdue", metric: "late8", base: 0, target: 100, better: "more", due: dayAgo(1) });
    const goalRows = (v) => v.rows.filter((r) => r.kind === "goal");
    const rows = goalRows(C.hangingView(ps, L0));
    assert.deepEqual(rows.map((r) => r.goal.id), ["G-4", "G-5"], "goal links: Hanging, stale before late, sorted by date");
    assert.deepEqual([rows[0].why, rows[0].since, rows[0].goal.title, rows[0].goal.stale, rows[0].goal.pct],
        [`goal G-4: no measurement for 3 d.`, dayAgo(3), "Freshness", 3, 10], "goal links: a stale row: text, the date of the last point and goal fields");
    assert.match(rows[1].why, /^goal G-5: due \d{2}\.\d{2} has passed, 0 %$/, "goal links: a late row: \"due dd.mm has passed, X %\"");
    assert.deepEqual([rows[1].since, rows[1].goal.id, rows[1].goal.pct, rows[1].goal.late, rows[1].plan], [C.todayTz(), "G-5", 0, true, null], "goal links: late, since is the creation day, plan null, goal.late");
    assert.deepEqual(goalRows(C.hangingView(ps, W1, { mine: true })).map((r) => r.goal.id), ["G-4", "G-5"], "goal links: on the server --mine gives the owner's own goals");
    assert.deepEqual(goalRows(C.hangingView(ps, W1)), [], "goal links: on the server without --mine no goals are shown");
    assert.deepEqual(goalRows(C.hangingView(ps, W2, { mine: true })), [], "goal links: other people's goals do not hang in the neighbour's --mine");
    assert.ok(!C.hangingView(ps, L0).rows.some((r) => r.kind === "goal" && r.goal.id === "G-3"), "goal links: a cancelled goal does not hang");
    // goal states: Hanging shows only set goals: a pause removes both stale and late; resume --due sets a new due date
    C.outcomePause(ps, W1, "G-4", { why: "waiting for data" });
    C.outcomePause(ps, W1, "G-5", { why: "a break" });
    assert.deepEqual(goalRows(C.hangingView(ps, L0)), [], "goal states: paused goals have no \"no measurement\" and \"due passed\" rows");
    C.outcomeResume(ps, W1, "G-4", { why: "back" });
    assert.deepEqual(goalRows(C.hangingView(ps, L0)).map((r) => r.goal.id), ["G-4"], "goal states: after resume the stale row is back");
    C.outcomeResume(ps, W1, "G-5", { due: dayAgo(-5), why: "the due date moved" });
    assert.deepEqual([C.outcomeView(ps, L0, "G-5").due, !!C.outcomeView(ps, L0, "G-5").late], [dayAgo(-5), false], "goal states: resume --due, a new due date, late cleared");
    // a cancelled goal also leaves the stage panel
    assert.equal(C.outcomeCancel(ps, W1, "G-2", { why: "not that share" }).state, "cancelled", "goal states: cancelling a goal works");
    assert.equal(goalIds(C.itemView(ps, L0, "gl", "s")), "G-1", "goal links: the cancelled goal left the stage panel");
    ps.db.close();
}
// stage event fixes: the event_fixes journal, the events_live view, folding, fixEvent
{
    const C = await import("../src/core.mjs");
    const fs = newStore("fixes.db"), L0 = { actor: null, via: "cli" };
    const fx = C.withActor(fs, { id: "11", email: "fx@x.ru", name: "Fixer" }), U = { actor: fx, via: "cli" };
    const ag = C.withAgent(fs, { ...U }, "botA");
    const today = C.todayTz(), dayAgo = (n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    const fcnt = () => fs.db.prepare("select count(*) n from event_fixes").get().n;
    const evUid = (key, ev) => fs.db.prepare("select uid from events where item_uid = (select uid from items where plan = 'fx' and key = ?) and ev = ? order by id desc limit 1").get(key, ev).uid;
    const itemV = (k) => C.planView(fs, U, "fx").items.find((i) => i.key === k);
    C.initPlan(fs, U, { name: "fx", title: "Fixes" });
    C.upsertTrack(fs, U, "fx", { key: "A", title: "A" });
    for (const k of ["a1", "a2", "a3", "a4", "a5", "a7"]) C.addItem(fs, U, "fx", { key: k, track: "A", title: `stage ${k}`, dur: 3 });

    // A: annulling a wrong start: the stage is planned again, the view does not count the event, the stage agent is not derived from it
    C.addEvent(fs, U, "fx", "a1", { ev: "start" });
    assert.equal(itemV("a1").status, "progress", "event fix: start, in progress");
    const r1 = C.fixEvent(fs, U, "fx", "a1", evUid("a1", "start"), { ev: "annul", why: "wrong stage" });
    assert.equal(r1.state.annulled, true, "event fix: folding after annul: annulled");
    assert.equal(itemV("a1").status, "plan", "event fix: an annulled start: the stage is planned again");
    const iu1 = fs.db.prepare("select uid from items where plan = 'fx' and key = 'a1'").get().uid;
    assert.deepEqual([fs.db.prepare("select count(*) n from events where item_uid = ?").get(iu1).n, fs.db.prepare("select count(*) n from events_live where item_uid = ?").get(iu1).n], [1, 0], "event fix: the journal is intact, events_live does not count the annulled one");
    const fr = fs.db.prepare("select * from event_fixes where event_uid = ?").get(evUid("a1", "start"));
    assert.deepEqual([fr.ev, fr.why, fr.actor_user_id, fr.via, fr.at_new], ["annul", "wrong stage", "11", "cli", null], "event fix: the fix record: ev, why, author, via; at_new only for at");
    assert.ok(C.eventFixes(fs.db, [evUid("a1", "start")]).get(evUid("a1", "start")).length === 1, "event fix: eventFixes returns the event's fixes");
    C.addEvent(fs, ag, "fx", "a2", { ev: "start" });
    assert.deepEqual([C.itemView(fs, U, "fx", "a2").item.agent?.key, C.itemView(fs, U, "fx", "a2").item.agent?.from], ["fx.botA", "start"], "event fix: the stage agent from start");
    C.fixEvent(fs, U, "fx", "a2", evUid("a2", "start"), { ev: "annul", why: "the agent picked the wrong stage" });
    assert.equal(C.itemView(fs, U, "fx", "a2").item.agent, undefined, "event fix: an annulled start does not derive the agent");
    const r2 = C.fixEvent(fs, U, "fx", "a2", evUid("a2", "start"), { ev: "restore", why: "the stage is right" });
    assert.equal(r2.state.annulled, false, "event fix: restore, in force again");
    assert.equal(C.itemView(fs, U, "fx", "a2").item.agent?.key, "fx.botA", "event fix: after restore the agent is back");
    assert.deepEqual(C.eventFixes(fs.db, ["no-such-uid"]).get("no-such-uid"), [], "event fix: a uid without fixes: an empty list");

    // B: annulling done after deployed: the stage is "deployed" again and hangs "close with an effect"; C: restore brings the close back
    C.addEvent(fs, U, "fx", "a3", { ev: "start", at: dayAgo(5) });
    C.addEvent(fs, U, "fx", "a3", { ev: "deployed", at: dayAgo(2) });
    C.addEvent(fs, U, "fx", "a3", { ev: "done", effect: "done", at: dayAgo(1) });
    assert.equal(itemV("a3").status, "done", "event fix: done, done");
    C.fixEvent(fs, U, "fx", "a3", evUid("a3", "done"), { ev: "annul", why: "the wrong done was closed" });
    assert.equal(itemV("a3").status, "observe", "event fix: an annulled done: observation again");
    const hb = C.hangingView(fs, L0).rows.find((x) => x.plan === "fx" && x.key === "a3");
    assert.deepEqual([hb?.kind, hb?.why], ["observe", "deployed: close with an effect"], "event fix: an annulled done hangs \"close with an effect\"");
    C.fixEvent(fs, U, "fx", "a3", evUid("a3", "done"), { ev: "restore", why: "it was the right one after all" });
    assert.equal(itemV("a3").status, "done", "event fix: restore done, done again");
    assert.ok(!C.hangingView(fs, L0).rows.some((x) => x.plan === "fx" && x.key === "a3"), "event fix: a restored done does not hang");

    // D, E: a time fix: the computation takes the new time; neighbour order, the future and the format are refused without a write
    C.addEvent(fs, U, "fx", "a4", { ev: "start", at: dayAgo(10) });
    assert.equal(itemV("a4").start, dayAgo(10), "event fix: computation by the event time");
    const r4 = C.fixEvent(fs, U, "fx", "a4", evUid("a4", "start"), { ev: "at", at: dayAgo(4), why: "started on another day" });
    assert.equal(r4.state.at, dayAgo(4), "event fix: folding, the effective time");
    assert.equal(itemV("a4").start, dayAgo(4), "event fix: an at fix moves the date in the computation");
    assert.equal(fs.db.prepare("select at from events where uid = ?").get(evUid("a4", "start")).at, dayAgo(10), "event fix: the original event is not rewritten");
    C.addEvent(fs, U, "fx", "a5", { ev: "start", at: dayAgo(8) });
    C.addEvent(fs, U, "fx", "a5", { ev: "mr", mr: "x!1", at: dayAgo(6) });
    C.addEvent(fs, U, "fx", "a5", { ev: "deployed", at: dayAgo(4) });
    const nFix0 = fcnt(), mr = evUid("a5", "mr");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a5", mr, { ev: "at", at: dayAgo(9), why: "x" }), (e) => e instanceof C.PlanError && e.code === "conflict" && e.message.includes(dayAgo(8)), "event fix: at before the previous one: 409 with the neighbour");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a5", mr, { ev: "at", at: dayAgo(3), why: "x" }), (e) => e instanceof C.PlanError && e.code === "conflict" && e.message.includes(dayAgo(4)), "event fix: at after the next one: 409 with the neighbour");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a5", mr, { ev: "at", at: tomorrow, why: "x" }), code("conflict"), "event fix: at in the future: 409");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a5", mr, { ev: "at", at: "2026-13-45", why: "x" }), code("invalid"), "event fix: at, date format");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a5", mr, { ev: "at", at: "05.11", why: "x" }), code("invalid"), "event fix: at, not a format");
    assert.equal(fcnt(), nFix0, "event fix: refused at fixes are not written");
    assert.equal(C.fixEvent(fs, U, "fx", "a5", mr, { ev: "at", at: dayAgo(7), why: "the mr moved by a day" }).state.at, dayAgo(7), "event fix: at between the neighbours: written");
    assert.equal(C.fixEvent(fs, U, "fx", "a5", mr, { ev: "at", at: dayAgo(8), why: "right next to the previous one" }).state.at, dayAgo(8), "event fix: the neighbour's time inclusive: allowed");
    assert.equal(fcnt(), nFix0 + 2, "event fix: allowed at fixes are written");

    // F: states and arguments: 409 with the current state, amend refusals
    const s1 = evUid("a1", "start");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a1", s1, { ev: "annul", why: "x" }), (e) => e instanceof C.PlanError && e.code === "conflict" && /is already annulled/.test(e.message), "event fix: annul of an annulled one: 409 with the state");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a1", s1, { ev: "at", at: dayAgo(2), why: "x" }), (e) => e.code === "conflict" && /restore/.test(e.message), "event fix: at of an annulled one: 409 pointing to restore");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a2", evUid("a2", "start"), { ev: "restore", why: "x" }), (e) => e instanceof C.PlanError && e.code === "conflict" && /in force/.test(e.message), "event fix: restore of one in force: 409 with the state");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a1", s1, { ev: "text", why: "x" }), code("bad_request"), "event fix: unknown fix kind");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a1", s1, { ev: "annul" }), code("invalid"), "event fix: a reason is required");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a1", s1, { ev: "annul", why: "   " }), code("invalid"), "event fix: an empty reason");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a1", "no-such-uid", { ev: "annul", why: "x" }), code("not_found"), "event fix: no event");
    assert.throws(() => C.fixEvent(fs, U, "fx", "a2", s1, { ev: "annul", why: "x" }), code("not_found"), "event fix: an event of another stage, not the one in the address");
    assert.equal(fs.db.prepare("select count(*) n from event_fixes where why = 'x'").get().n, 0, "event fix: refused attempts wrote no fixes");

    // G: the fix journal is append-only
    for (const sql of ["update event_fixes set why = 'x'", "delete from event_fixes"]) assert.throws(() => fs.db.exec(sql), /append-only/, `event fix: the trigger forbids ${sql}`);


    // I: folding order by id: annul, at (on an annulled one: a direct write, the fixEvent rule forbids it), restore → in force with the new time
    C.addEvent(fs, U, "fx", "a7", { ev: "start", at: dayAgo(6) });
    const a7 = evUid("a7", "start"), iu7 = fs.db.prepare("select uid from items where plan = 'fx' and key = 'a7'").get().uid;
    const direct = (n, ev, atNew) => fs.db.prepare(`insert into event_fixes (uid, event_uid, plan, plan_uid, item_uid, ev, at_new, why, at, recorded_at, actor_user_id, via, actor_agent)
        values (?, ?, 'fx', (select uid from plans where name = 'fx'), ?, ?, ?, 'folding order', ?, ?, null, 'cli', null)`)
        .run(`fix-direct-${n}`, a7, iu7, ev, atNew, today, new Date().toISOString());
    direct(1, "annul", null);
    assert.equal(itemV("a7").status, "plan", "event fix: annul removed from readers");
    direct(2, "at", dayAgo(5));
    const r7 = C.fixEvent(fs, U, "fx", "a7", a7, { ev: "restore", why: "bring back" });
    assert.deepEqual(r7.state, { annulled: false, at: dayAgo(5) }, "event fix: an at on an annulled one is visible after restore (the last at wins)");
    assert.equal(itemV("a7").start, dayAgo(5), "event fix: folding annul, at, restore: in force with the new time");
    assert.deepEqual(C.eventFixes(fs.db, [a7]).get(a7).map((f) => f.ev), ["annul", "at", "restore"], "event fix: eventFixes, append order by id");
    assert.equal(C.fixEvent(fs, U, "fx", "a7", a7, { ev: "at", at: dayAgo(4), why: "clarified the day" }).state.at, dayAgo(4), "event fix: the last at wins");

    // J: counters and the report (a test per reader): an annulled event is not counted and not shown
    const fxEv = fs.db.prepare("select count(*) n from events e join plans p on p.uid = e.plan_uid where p.name = 'fx'").get().n;
    const fxLive = fs.db.prepare("select count(*) n from events_live e join plans p on p.uid = e.plan_uid where p.name = 'fx'").get().n;
    const lpRow = C.listPlans(fs, U).find((r) => r.name === "fx");
    assert.deepEqual([lpRow.events, fxEv, fxLive], [fxLive, fxLive + 1, fxLive], "event fix: the plan counter does not count the annulled one, the journal is intact");
    const rDay = dayAgo(1);
    assert.ok(C.reportView(fs, U, { from: rDay, to: rDay, plan: "fx" }).done.some((x) => x.key === "a3"), "event fix: report, a done in force is in Done");
    C.fixEvent(fs, U, "fx", "a3", evUid("a3", "done"), { ev: "annul", why: "rechecked: closed too early" });
    assert.ok(!C.reportView(fs, U, { from: rDay, to: rDay, plan: "fx" }).done.some((x) => x.key === "a3"), "event fix: report, an annulled done leaves Done");

    // K: the stage view: n, uid, state, effective at, at_was and fixes with an author; numbering is stable (by id, annulled ones count)
    const vA1 = C.itemView(fs, U, "fx", "a1").events;
    assert.deepEqual(vA1.map((e) => [e.n, e.ev, e.state]), [[1, "start", "annulled"]], "event fix: itemView, an annulled event in the history with a number and a state");
    assert.equal(vA1[0].uid, evUid("a1", "start"), "event fix: itemView, the event uid");
    assert.ok(typeof vA1[0].at === "string" && /^\d{4}-\d\d-\d\d/.test(vA1[0].at), "event fix: itemView, the effective at of an event in the history");
    const fA1 = vA1[0].fixes;
    assert.deepEqual(fA1.map((f) => [f.ev, f.at_new, f.why]), [["annul", null, "wrong stage"]], "event fix: itemView.fixes, ev, at_new, why");
    assert.deepEqual([fA1[0].author?.actor?.name, fA1[0].author?.via, typeof fA1[0].at === "string"], ["Fixer", "cli", true], "event fix: itemView.fixes, the author and time of the fix");
    assert.deepEqual([vA1[0].at_was, "at_was" in vA1[0]], [undefined, false], "event fix: without a time fix there is no at_was");
    assert.equal(C.itemView(fs, U, "fx", "a2").events[0].fixes.length, 2, "event fix: itemView, annul and restore in the fixes of one event");
    assert.equal(C.itemView(fs, U, "fx", "a2").events[0].state, "in force", "event fix: itemView, restore puts the event back in force");
    const vA5 = C.itemView(fs, U, "fx", "a5").events, mrV = vA5.find((e) => e.ev === "mr");
    assert.deepEqual(vA5.map((e) => e.n), [1, 2, 3], "event fix: itemView, numbers in write order, including neighbouring events");
    assert.deepEqual([mrV.at, mrV.at_was, mrV.at_new ?? null], [dayAgo(8), dayAgo(6), null], "event fix: itemView, at is effective, at_was is the former one (the last at wins, no extra field)");
    const vA7 = C.itemView(fs, U, "fx", "a7").events[0];
    assert.deepEqual([vA7.n, vA7.state, vA7.at, vA7.at_was], [1, "in force", dayAgo(4), dayAgo(6)], "event fix: itemView, folding annul/at/restore/at in the effective form");
    assert.deepEqual(vA7.fixes.map((f) => [f.ev, f.at_new]), [["annul", null], ["at", dayAgo(5)], ["restore", null], ["at", dayAgo(4)]], "event fix: itemView, all fixes in append order");
    assert.deepEqual([vA7.fixes[0].author?.actor, vA7.fixes[2].author?.actor?.name], [null, "Fixer"], "event fix: itemView, the fix author (a direct write has no account)");
    C.addEvent(fs, U, "fx", "a4", { ev: "drop", why: "the stage was dropped as unneeded" });
    const vD = C.itemView(fs, U, "fx", "a4");
    assert.equal(vD.dropped, true, "event fix: itemView of a dropped stage, the journal with fixes");
    assert.deepEqual(vD.events.map((e) => [e.n, e.ev, e.state]), [[1, "start", "in force"], [2, "drop", "in force"]], "event fix: itemView of a dropped one, the same numbers and states");
    assert.deepEqual([vD.events[0].at_was, vD.events[0].at], [dayAgo(10), dayAgo(4)], "event fix: itemView of a dropped one, the time fix is visible in the journal");
    fs.db.close();
}
// rights, transfer, sync and mirror of fixes
{
    const C = await import("../src/core.mjs");
    const rs = newStore("fixes-1c.db"), L0 = { actor: null, via: "cli" };
    const own = { actor: C.withActor(rs, { id: "21", email: "own@x.ru", name: "Owner", roles: [] }), via: "cli" };
    const aut = { actor: C.withActor(rs, { id: "22", email: "aut@x.ru", name: "Author", roles: [] }), via: "cli" };
    const otr = { actor: C.withActor(rs, { id: "23", email: "otr@x.ru", name: "Stranger", roles: [] }), via: "cli" };
    const fc = (t = rs, n = "fr") => t.db.prepare("select count(*) n from event_fixes where plan = ?").get(n).n;
    const evOf = (t, plan, key) => t.db.prepare(`select uid from events where item_uid = (select uid from items where plan = ? and key = ?) order by id desc limit 1`).get(plan, key).uid;
    C.initPlan(rs, own, { name: "fr", title: "Rights" });
    C.upsertTrack(rs, own, "fr", { key: "A", title: "A" });
    for (const k of ["b1", "b2"]) C.addItem(rs, own, "fr", { key: k, track: "A", title: k, dur: 1 });
    // A: rights: the event author and the plan owner; someone else gets 403 without a write; an agent's event is under the owner's account
    const agb = C.withAgent(rs, aut, "botB");
    C.addEvent(rs, aut, "fr", "b1", { ev: "start" });
    C.addEvent(rs, agb, "fr", "b2", { ev: "start" });   // the record author is the agent owner's account (22)
    const e1 = evOf(rs, "fr", "b1"), e2 = evOf(rs, "fr", "b2");
    assert.equal(rs.db.prepare("select actor_user_id a from events where uid = ?").get(e2).a, "22", "event fix: the agent's event is written under the owner's account");
    assert.throws(() => C.fixEvent(rs, otr, "fr", "b1", e1, { ev: "annul", why: "not that" }), (e) => code("forbidden")(e) && /a fix of an event is for its author or the plan owner/.test(e.message), "event fix: someone else's event in someone else's plan: refused with the rights text");
    assert.equal(fc(), 0, "event fix: a refusal by rights: no row in the fix journal");
    assert.equal(C.fixEvent(rs, aut, "fr", "b1", e1, { ev: "annul", why: "my mistake" }).state.annulled, true, "event fix: the event author fixed their own");
    assert.equal(C.fixEvent(rs, own, "fr", "b1", e1, { ev: "restore", why: "the owner brought it back" }).state.annulled, false, "event fix: the plan owner fixed someone else's event");
    assert.equal(C.fixEvent(rs, aut, "fr", "b2", e2, { ev: "annul", why: "the agent made a mistake" }).state.annulled, true, "event fix: the agent's owner fixed its event");
    assert.throws(() => C.fixEvent(rs, otr, "fr", "b2", e2, { ev: "restore", why: "x" }), code("forbidden"), "event fix: someone else's agent event: also refused");
    // a plan without an owner (local base) and locally without an actor: anyone may fix
    C.initPlan(rs, L0, { name: "fo", title: "No owner" });
    C.upsertTrack(rs, L0, "fo", { key: "A", title: "A" });
    C.addItem(rs, L0, "fo", { key: "c1", track: "A", title: "c1", dur: 1 });
    C.addEvent(rs, aut, "fo", "c1", { ev: "start" });
    assert.equal(C.fixEvent(rs, otr, "fo", "c1", evOf(rs, "fo", "c1"), { ev: "annul", why: "a shared plan" }).state.annulled, true, "event fix: a plan without an owner: anyone may fix");
    assert.equal(C.fixEvent(rs, L0, "fr", "b1", e1, { ev: "at", at: C.todayTz(), why: "locally it is allowed" }).state.at, C.todayTz(), "event fix: locally without an actor the fix goes through");

    // B: export → import: views match, authors arrive, re-appending by uid does not duplicate; a fix to a foreign event is refused
    const src = C.exportPlan(rs, own, "fr", { logs: true });
    assert.ok(Array.isArray(src.event_fixes) && src.event_fixes.length === fc(), "event fix: export, event_fixes whole, with authors");
    assert.ok(src.event_fixes.every((f) => f.uid && f.event_uid && f.why && f.at && f.recorded_at !== undefined), "event fix: an export fix: uid, event, why, at, recorded_at");
    assert.ok(src.event_fixes.some((f) => f.actor_user_id === "22" && f.via === "cli"), "event fix: export, the fix author (account, via)");
    const journals = ["logs", "baselines", "closes", "parks", "questions", "question_events", "nows", "pilots", "pilot_events", "pilot_marks"];
    const asStructure = (x) => { const p = { ...x }; for (const j of journals) delete p[j]; delete p.event_fixes; return p; };
    const rt = newStore("fixes-rt.db");
    const imp = C.importPlan(rt, L0, { name: "fr", plan: asStructure(src), events: src.events, ...(src.logs ? { logs: src.logs } : {}), ...(src.baselines ? { baselines: src.baselines } : {}), ...(src.closes ? { closes: src.closes } : {}), ...(src.parks ? { parks: src.parks } : {}), event_fixes: src.event_fixes });
    assert.equal(imp.event_fixes, src.event_fixes.length, "event fix: import, the fix count in the answer");
    const vSrc = C.planView(rs, own, "fr").items.map((i) => [i.key, i.status]);
    const vRt = C.planView(rt, L0, "fr").items.map((i) => [i.key, i.status]);
    assert.deepEqual(vRt, vSrc, "event fix: statuses after export→import match the source");
    const hist = (t, k) => C.itemView(t, t === rs ? own : L0, "fr", k).events.map((e) => [e.n, e.ev, e.state, e.at === C.todayTz() ? "T" : e.at, e.at_was === C.todayTz() ? "T" : e.at_was ?? null, (e.fixes ?? []).map((f) => [f.ev, f.at_new, f.why])]);
    assert.deepEqual(hist(rt, "b1"), hist(rs, "b1"), "event fix: the stage history after transfer is the same (numbers, states, fixes)");
    assert.deepEqual(hist(rt, "b2"), hist(rs, "b2"), "event fix: the second stage history is the same");
    assert.deepEqual(rt.db.prepare("select actor_user_id a, via v from event_fixes order by id").all().map((r) => [r.a, r.v]),
        rs.db.prepare("select actor_user_id a, via v from event_fixes where plan = 'fr' order by id").all().map((r) => [r.a, r.v]), "event fix: a local import kept the fix authors");
    // a fix of an event that is not in the plan: refused with a clear error, the import is not partial
    const rt2 = newStore("fixes-rt2.db");
    assert.throws(() => C.importPlan(rt2, L0, { name: "frb", plan: asStructure(src), events: src.events, event_fixes: [{ uid: "11111111-1111-4111-8111-111111111111", event_uid: "22222222-2222-4222-8222-222222222222", ev: "annul", why: "no such event", at: C.todayTz() }] }),
        (e) => code("invalid")(e) && /no event 22222222/.test(e.message), "event fix: importing a fix of an absent event: refused with the event uid");
    assert.equal(rt2.db.prepare("select count(*) n from plans where name = 'frb'").get().n, 0, "event fix: refused, the plan is not created at all");
    // a duplicate fix uid in one body: a clear refusal, not a 500 from the unique index
    const rt3 = newStore("fixes-rt3.db");
    assert.throws(() => C.importPlan(rt3, L0, { name: "frd", plan: asStructure(src), events: src.events, event_fixes: [src.event_fixes[0], src.event_fixes[0]] }),
        (e) => code("bad_request")(e) && /event_fixes: uid .* repeats in the body/.test(e.message), "event fix: a duplicate fix uid in the body: bad_request");
    // a repeated import of the same fixes by uid: 0 new rows
    const fixRows = () => rt.db.prepare("select count(*) n from event_fixes").get().n, before3 = fixRows();
    try { C.importPlan(rt, L0, { name: "fr", plan: asStructure(src), events: src.events, event_fixes: src.event_fixes }); } catch { /* the plan already exists: what matters is that no fixes were added */ }
    assert.equal(fixRows(), before3, "event fix: a repeated import added no fixes");
    // draft: events in their effective form, statuses match the source (an annulled one in the source is not "in force" in the copy)
    const drf = C.createDraft(rs, own, "fr", { as: "fr~own~fx" });
    assert.deepEqual(C.planView(rs, own, drf.name).items.map((i) => [i.key, i.status]), vSrc, "event fix: draft, statuses as in the source");

    // C: publish: fixes arrive (the author is the transferring account, legacy), a repeat does not duplicate, an extra fix is refused
    const pb = newStore("fixes-pub.db");
    const pctx = { actor: C.withActor(pb, { id: "31", email: "pub@x.ru", name: "Publisher", roles: [] }), via: "cli" };
    const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));
    const body = { name: "fr", plan: { ...pick(src, ["uid", "title", "goal", "milestone", "baseline", "area"]), tracks: src.tracks.map((t) => pick(t, ["key", "title", "color", "uid"])), items: src.items },
        events: src.events.map((e) => pick(e, ["at", "key", "ev", "mr", "why", "effect", "days", "uid", "item_uid"])),
        event_fixes: src.event_fixes.map((f) => pick(f, ["uid", "event_uid", "ev", "at_new", "why", "at"])) };
    const up1 = C.upsertPlan(pb, pctx, body);
    assert.equal(up1.created, true, "event fix: publish, the plan is created");
    assert.equal(pb.db.prepare("select count(*) n from event_fixes").get().n, src.event_fixes.length, "event fix: publish, fixes on the server");
    assert.deepEqual(pb.db.prepare("select distinct actor_user_id a, via v from event_fixes").all().map((r) => [r.a, r.v]), [["31", "legacy"]], "event fix: publish, the fix author is the transferring account, legacy");
    const up2 = C.upsertPlan(pb, pctx, body);
    assert.deepEqual([up2.created, up2.added], [false, 0], "event fix: repeated publish, no fixes added");
    assert.throws(() => C.upsertPlan(pb, pctx, { ...body, event_fixes: [...body.event_fixes, { uid: "33333333-3333-4333-8333-333333333333", event_uid: "44444444-4444-4444-8444-444444444444", ev: "annul", why: "no event", at: C.todayTz() }] }),
        (e) => code("invalid")(e) && /no event 44444444/.test(e.message), "event fix: publish of a fix of an absent event: refused");
    assert.equal(pb.db.prepare("select count(*) n from event_fixes").get().n, src.event_fixes.length, "event fix: a refused publish, not a single extra row");

    // D: sync: the f cursor returns new fixes
    const sy1 = C.syncPlan(rs, own, "fr", {});
    assert.equal(sy1.event_fixes.length, fc(), "event fix: sync from zero, all fixes of the plan");
    assert.ok(sy1.event_fixes.every((f) => f.id && f.uid && f.recorded_at && f.event_uid), "event fix: a sync fix: id, uid, event, record time");
    assert.equal(sy1.cursor.f, sy1.max.f, "event fix: sync, cursor f = max id of the fix journal");
    C.fixEvent(rs, own, "fr", "b2", e2, { ev: "restore", why: "a fresh fix" });
    const sy2 = C.syncPlan(rs, own, "fr", sy1.cursor);
    assert.deepEqual(sy2.event_fixes.map((f) => f.why), ["a fresh fix"], "event fix: sync by cursor, only the new fix");
    assert.ok(sy2.cursor.f > sy1.cursor.f, "event fix: the f cursor moved forward");

    // E: mirror: appends fixes by uid, a repeat without duplicates, writing to the copy is not accepted
    const ms = newStore("fixes-mir.db");
    const fetcher = async (cur) => C.syncPlan(rs, own, "fr", cur);
    await C.createMirror(ms, "fr", "http://srv", fetcher);
    assert.equal(fc(ms), fc(), "event fix: mirror, each fix appended by uid");
    assert.throws(() => C.fixEvent(ms, L0, "fr", "b1", e1, { ev: "restore", why: "locally" }), (e) => code("conflict")(e) && /is a mirror of/.test(e.message), "event fix: a fix to a mirror: the core does not write");
    assert.equal(await C.refreshMirror(ms, "fr", fetcher), true, "event fix: the mirror catch-up went through");
    assert.equal(fc(ms), fc(), "event fix: a repeated catch-up, no duplicate fixes by uid");
    assert.deepEqual(C.planView(ms, L0, "fr").items.map((i) => [i.key, i.status]), C.planView(rs, own, "fr").items.map((i) => [i.key, i.status]), "event fix: mirror views, statuses as on the server");
    assert.deepEqual(hist(ms, "b1"), hist(rs, "b1"), "event fix: the history in the mirror, fixes are visible");

    // F: feed: a fix is its own row (src/ev/text/fix with an author), filters kind=fix and ev=fix, the original event does not change
    assert.ok(C.FEED_VOCAB.kinds.includes("fix") && C.FEED_VOCAB.events.includes("fix"), "event fix: feed, the filter vocabulary knows fix");
    const fd = C.feedView(rs, own, { limit: 500 });
    const fxRows = fd.rows.filter((r) => r.src === "fix");
    assert.equal(fxRows.length, rs.db.prepare("select count(*) n from event_fixes").get().n, "event fix: feed, a row per fix of visible plans");
    const rowRest = fxRows.find((r) => r.text === "a fresh fix");
    assert.ok(rowRest, "event fix: feed, the fix is in the feed");
    assert.deepEqual([rowRest.ev, rowRest.plan, rowRest.key, rowRest.fix.op, rowRest.fix.ev, rowRest.fix.at_new], ["fix", "fr", "b2", "restore", "start", null], "event fix: feed, fields of the fix row: ev, plan, stage, what was done");
    assert.deepEqual([rowRest.actor?.name, rowRest.via], ["Owner", "cli"], "event fix: feed, the fix author");
    const rowAt = fxRows.find((r) => r.plan === "fr" && r.fix.op === "at");
    assert.equal(rowAt.fix.at_new, C.todayTz(), "event fix: feed, at_new in the time fix row");
    assert.ok(fd.rows.some((r) => r.src === "event" && r.ev === "start" && r.key === "b2"), "event fix: feed, the original event stays its own row");
    const onlyKind = C.feedView(rs, own, { kind: "fix", limit: 500 });
    assert.ok(onlyKind.rows.length && onlyKind.rows.every((r) => r.src === "fix"), "event fix: feed, the \"fixes\" kind filter");
    const onlyEv = C.feedView(rs, own, { ev: "fix", limit: 500 });
    assert.deepEqual(onlyEv.rows.map((r) => r.text).sort(), onlyKind.rows.map((r) => r.text).sort(), "event fix: feed, the fix event filter = the fix kind filter");
    ms.db.close(); rt.db.close(); rt2.db.close(); pb.db.close(); rs.db.close();
}
// access list: the "by list" mode is the access_marks journal (on/off), grants are the access_grants journal; both are append-only,
// the last record wins (the mode for the whole base, a grant per account)
{
    const C = await import("../src/core.mjs");
    const as = newStore("access.db");
    const cnt = (t = "access_grants") => as.db.prepare(`select count(*) n from ${t}`).get().n;
    assert.deepEqual([cnt(), cnt("access_marks")], [0, 0], "access list: the journals are created by the migration and empty");
    assert.equal(trgN(as.db, "access_%_append%"), 4, "access list: both journals are append-only (4 triggers)");
    assert.equal(trgN(as.db, "%_no_update", "%_no_delete"), 19, "access list: the frozen trigger mask is untouched");
    const adm = { id: "1", email: "adm@x.ru", name: "Admin", roles: ["admin"] }, bob = { id: "244", email: "bob@x.ru", roles: ["support_read"] }, eve = { id: "300", roles: [] };
    const A = { actor: C.withActor(as, adm), via: "cli" }, E = { actor: C.withActor(as, eve), via: "cli" }, L0 = { actor: null, via: "cli" };
    assert.equal(C.accessOn(as), false, "access list: off by default, no mode records");
    // switching on with an empty list is allowed, granted 0 (the CLI warns)
    assert.deepEqual([C.accessEnable(as, A, { why: "moving off the gateway" }).granted, C.accessOn(as)], [0, true], "access list: on with an empty list: on, 0 granted");
    assert.equal(C.accessEnable(as, A, { why: "once more" }).unchanged, true, "access list: a repeated on: no record");
    assert.equal(cnt("access_marks"), 1);
    assert.throws(() => C.accessEnable(as, E, { why: "myself" }), code("forbidden"), "access list: on only for admin");
    assert.throws(() => C.accessDisable(as, E, { why: "myself" }), code("forbidden"), "access list: off only for admin");
    assert.throws(() => C.accessDisable(as, A, {}), code("invalid"), "access list: off without a reason is refused");
    assert.equal(C.hasAccess(as, bob), false, "access list: no record, no access");
    assert.equal(C.hasAccess(as, adm), true, "access list: admin without a record");
    assert.equal(C.hasAccess(as, { id: "2", roles: ["super_admin"] }), false, "access list: super_admin gives no admin rights");
    assert.equal(C.hasAccess(as, { id: "abc", roles: [] }), false, "access list: an id without a grant has no access");
    const g = C.accessGrant(as, A, { ids: ["244", "500"], why: "into the team's tracking" });
    assert.deepEqual([g.granted, g.unchanged], [["244", "500"], []], "access list: grant");
    assert.equal(C.hasAccess(as, bob), true, "access list: granted passes");
    assert.deepEqual(C.accessGrant(as, A, { ids: ["244"], why: "once more" }).unchanged, ["244"], "access list: a repeat: no record");
    assert.equal(cnt(), 2);
    assert.throws(() => C.accessGrant(as, E, { ids: ["300"], why: "to myself" }), code("forbidden"), "access list: non-admin cannot grant");
    assert.throws(() => C.accessList(as, E), code("forbidden"), "access list: non-admin does not see the list");
    assert.throws(() => C.accessGrant(as, A, { ids: ["244"] }), code("invalid"), "access list: no reason, refused");
    assert.throws(() => C.accessGrant(as, A, { ids: ["bad id"], why: "x" }), code("invalid"), "access list: an id is [A-Za-z0-9_-]{1,64}");
    assert.throws(() => C.accessRevoke(as, A, { ids: ["555"], why: "x" }), code("conflict"), "access list: revoking one never granted is refused");
    C.accessRevoke(as, A, { ids: ["244"], why: "left" });
    assert.equal(C.hasAccess(as, bob), false, "access list: revoke takes effect");
    C.accessDisable(as, A, { why: "rollback" });
    assert.equal(C.accessOn(as), false, "access list: off, the mode is off");
    C.accessEnable(as, L0, { why: "locally" });
    assert.equal(C.accessOn(as), true, "access list: locally without an account it is allowed (the base owner)");
    for (const t of ["access_grants", "access_marks"]) for (const q of [`update ${t} set why = 'x'`, `delete from ${t}`])
        assert.throws(() => as.db.exec(q), /append-only/, `access list: journal append-only — ${q}`);
    const v = C.accessList(as, A);
    assert.deepEqual([v.on, v.mode.why, v.mode.by], [true, "locally", null], "access list: ls, mode, reason, author (locally without an account)");
    assert.deepEqual(v.rows.map((r) => [r.id, r.active]), [["244", false], ["500", true]], "access list: ls, the last record per account");
    assert.deepEqual([v.rows[0].by, v.rows[0].email, v.rows[0].why], ["adm", null, "left"], "access list: ls, who and why (bob has no people row)");
    as.db.close();
}
// cards: their own entity, a mirror of Kaiten cards: the journal is append-only, links and snapshots
// (a snapshot only when fields change), holder/owner rights, a roll-up by stages, transfer and mirror
{
    const C = await import("../src/core.mjs");
    const cd = newStore("cards.db");
    const cl = { actor: null, via: "cli" };
    const cnt = (t, st = cd) => st.db.prepare(`select count(*) n from ${t}`).get().n;
    const sn = (id, over = {}) => ({ ext_id: String(id), url: `https://kaiten.example/card/${id}`, title: "Card", type: "card",
        board: "Board", column: "In progress", state: "in_progress", members: [{ id: "1", name: "Bob" }], due: "2026-12-01",
        src_updated_at: "2026-11-20T10:00:00Z", ...over });
    // migration: four tables are created, empty; append-only triggers are outside the frozen mask *_no_update/*_no_delete
    assert.deepEqual([cnt("cards"), cnt("card_snaps"), cnt("item_cards"), cnt("card_links")], [0, 0, 0, 0], "cards: the tables are created by the migration and empty");
    assert.equal(trgN(cd.db, "cards_append%", "card_snaps_append%", "item_cards_append%", "card_links_append%"), 8, "cards: all four journals are append-only (8 triggers)");
    assert.equal(trgN(cd.db, "%_no_update", "%_no_delete"), 19, "cards: the frozen trigger mask is untouched");
    initPlan(cd, cl, { name: "ck", title: "Cards plan" });
    upsertTrack(cd, cl, "ck", { key: "A", title: "Lane" });
    addItem(cd, cl, "ck", { key: "a", track: "A", title: "Stage a", dur: 1 });
    addItem(cd, cl, "ck", { key: "b", track: "A", title: "Stage b", dur: 1 });
    const link = C.cardLink(cd, cl, "ck", "a", { snap: sn(101), why: "the stage was created from a card" });
    assert.deepEqual([link.created, link.card.n, link.card.title], [true, 1, "Card"], "cards: the first link creates card C-1");
    assert.deepEqual([cnt("cards"), cnt("card_snaps"), cnt("item_cards")], [1, 1, 1], "cards: one card, one snapshot and one link record");
    assert.equal(cd.db.prepare("select url from cards where n = 1").get().url, "https://kaiten.example/card/101", "cards: the Kaiten link is in cards.url");
    assert.deepEqual(planView(cd, cl, "ck").items.find((i) => i.key === "a").card, { n: 1, title: "Card", column: "In progress", state: "in_progress", url: "https://kaiten.example/card/101" }, "cards: the card is in the stage view");
    const again = C.cardLink(cd, cl, "ck", "a", { snap: sn(101), why: "repeat" });
    assert.deepEqual([again.noop, again.snapChanged], [true, undefined], "cards: linking the same card again: the link existed, nothing to snapshot");
    assert.deepEqual([cnt("cards"), cnt("card_snaps"), cnt("item_cards")], [1, 1, 1], "cards: a repeated read without changes: not a single new record");
    assert.throws(() => C.cardLink(cd, cl, "ck", "a", { snap: sn(202), why: "another" }), (e) => code("conflict")(e) && /is already linked to C-1 \(Kaiten 101\)/.test(e.message), "cards: the stage already has another card: refused with a --move hint");
    const moved = C.cardLink(cd, cl, "ck", "a", { snap: sn(202, { column: "Queue", state: "queued" }), why: "move", move: true });
    assert.deepEqual([moved.moved.from, moved.card.n, moved.snapChanged], [1, 2, true], "cards: --move, moved from C-1, the new card's snapshot is written");
    assert.deepEqual([cnt("cards"), cnt("card_snaps"), cnt("item_cards")], [2, 2, 3], "cards: a move: two new journal records (unlink and link)");
    assert.equal(C.cardView(cd, cl, "C-1").snap.column, "In progress", "cards: the first card's snapshot is not rewritten");
    C.cardLink(cd, cl, "ck", "b", { snap: sn(202, { column: "Queue", state: "queued" }), why: "the same card" });
    assert.equal(cnt("card_snaps"), 2, "cards: the same snapshot on the second stage: the card is not rewritten");
    const upd = C.cardLink(cd, cl, "ck", "b", { snap: sn(202, { column: "Queue", state: "queued", src_updated_at: "2026-11-21T10:00:00Z" }), why: "updated in Kaiten" });
    assert.deepEqual([upd.noop, upd.snapChanged], [true, true], "cards: a changed field: the link existed, the snapshot is updated");
    assert.equal(cnt("card_snaps"), 3, "cards: a changed snapshot: a second row (the last one is in effect)");
    assert.equal(C.cardView(cd, cl, "C-2").snap.src_updated_at, "2026-11-21T10:00:00Z", "cards: the view reads the last snapshot");
    const keep = [cnt("cards"), cnt("card_snaps"), cnt("item_cards")];
    assert.throws(() => C.cardLink(cd, cl, "ck", "b", { why: "the core does not call Kaiten" }), code("invalid"), "cards: the caller brings the snapshot, without one: invalid");
    assert.throws(() => C.cardLink(cd, cl, "ck", "b", { snap: { ext_id: "01" }, why: "x" }), code("invalid"), "cards: ext_id is a numeric Kaiten id without a leading zero");
    assert.throws(() => C.cardLink(cd, cl, "ck", "a", { snap: sn(303, { state: "backlog" }), why: "x" }), code("invalid"), "cards: state outside queued|in_progress|done is refused");
    assert.throws(() => C.cardLink(cd, cl, "ck", "a", { snap: sn(101) }), code("invalid"), "cards: a reason is required");
    assert.deepEqual([cnt("cards"), cnt("card_snaps"), cnt("item_cards")], keep, "cards: a refusal writes nothing");
    // unlinking is a new journal record; earlier rows do not change
    const un = C.cardUnlink(cd, cl, "ck", "b", { why: "unlinked" });
    assert.deepEqual([un.was, un.title], [2, "Card"], "cards: unlinking names the card and its title");
    assert.equal(cnt("item_cards"), 5, "cards: unlinking is a new record, not an edit");
    assert.equal(cd.db.prepare("select card_uid from item_cards where id = 1").get().card_uid, cd.db.prepare("select uid from cards where n = 1").get().uid, "cards: the first journal record still points to C-1");
    assert.throws(() => C.cardUnlink(cd, cl, "ck", "b", { why: "again" }), code("conflict"), "cards: not linked, nothing to unlink");
    // card_links is written by the back link to Kaiten; here the journal is checked on a probe row: on an empty table
    // update/delete fire no row trigger
    cd.db.prepare("insert into card_links (card_uid, ext_link_id, at, state, error) values ('probe', null, '2026-11-22T12:00:00Z', 'failed', null)").run();
    for (const [t, col] of [["cards", "url"], ["card_snaps", "title"], ["item_cards", "why"], ["card_links", "error"]]) for (const q of [`update ${t} set ${col} = 'x'`, `delete from ${t}`])
        assert.throws(() => cd.db.exec(q), /append-only/, `cards: journal append-only — ${q}`);
    // a card address: C-n, Kaiten id, Kaiten link, uid
    assert.deepEqual([C.cardView(cd, cl, "202").n, C.cardView(cd, cl, "https://kaiten.ru/space/card/202").n,
        C.cardView(cd, cl, cd.db.prepare("select uid from cards where n = 2").get().uid).n], [2, 2, 2], "cards: address: C-n, id, Kaiten link and uid");
    assert.throws(() => C.cardView(cd, cl, "C-9"), code("not_found"), "cards: there are no cards without linked stages in the base");
    // a card's stages across plans and the roll-up
    initPlan(cd, cl, { name: "ck2", title: "Second" });
    upsertTrack(cd, cl, "ck2", { key: "A", title: "Lane" });
    addItem(cd, cl, "ck2", { key: "c", track: "A", title: "Stage c", dur: 1 });
    C.cardLink(cd, cl, "ck2", "c", { snap: sn(202, { column: "Queue", state: "queued" }), why: "the same card from the second plan" });
    addEvent(cd, cl, "ck2", "c", { ev: "start" });
    const v2 = C.cardView(cd, cl, "C-2");
    assert.deepEqual(v2.stages.map((x) => x.id), ["ck/a", "ck2/c"], "cards: the card's stages, across plans, in link order");
    assert.equal(v2.roll, "in_progress", "cards: roll-up, there is a started stage");
    addEvent(cd, cl, "ck", "a", { ev: "done", effect: "done" });
    addEvent(cd, cl, "ck2", "c", { ev: "done", effect: "also done" });
    assert.equal(C.cardView(cd, cl, "C-2").roll, "done", "cards: roll-up, all stages done");
    assert.deepEqual(C.cardsView(cd, cl, {}).rows.map((r) => [r.id, r.roll, r.items]), [["C-2", "done", 2]], "cards: list, only cards with a link in effect");
    assert.deepEqual(C.cardsView(cd, cl, { open: true }).rows, [], "cards: open, a finished card is not shown");
    assert.deepEqual(C.cardsView(cd, cl, { plan: "ck2" }).rows.map((r) => r.id), ["C-2"], "cards: a list with a plan, the card is chosen by a stage of the plan");
    // rights on someone else's plan: the plan owner or the stage holder (the assignee's account); a reader of a private plan does not see its stages
    const ownC = { actor: withActor(cd, { id: "77", email: "own@cards.ru", name: "Owner" }), via: "cli" };
    const petC = { actor: withActor(cd, { id: "88", email: "pet@cards.ru", name: "Peter" }), via: "cli" };
    const bobC = { actor: withActor(cd, { id: "99", email: "bob@cards.ru", name: "Bob" }), via: "cli" };
    upsertPerson(cd, cl, { key: "bob", name: "Bob" });
    cd.db.prepare("update people set account_id = '99' where key = 'bob'").run();
    initPlan(cd, ownC, { name: "co", title: "The owner's" });
    upsertTrack(cd, ownC, "co", { key: "A", title: "Lane" });
    addItem(cd, ownC, "co", { key: "a", track: "A", title: "her stage", dur: 1, who: "bob" });
    C.cardLink(cd, ownC, "co", "a", { snap: sn(303), why: "the owner may" });
    assert.throws(() => C.cardLink(cd, petC, "co", "a", { snap: sn(303), why: "someone else" }), code("forbidden"), "cards: link, another account without rights");
    assert.throws(() => C.cardUnlink(cd, petC, "co", "a", { why: "someone else" }), code("forbidden"), "cards: unlink, the same rights");
    C.cardUnlink(cd, bobC, "co", "a", { why: "the holder unlinks" });
    C.cardLink(cd, bobC, "co", "a", { snap: sn(303), why: "the holder links" });
    assert.equal(C.cardsView(cd, bobC, {}).rows.map((r) => r.id).includes("C-3"), true, "cards: the holder sees the card by their stage");
    cd.db.prepare("update plans set visibility = 'private' where name = 'co'").run();
    assert.deepEqual(C.cardView(cd, bobC, "C-3").stages, [], "cards: a stage of a private plan is not visible to someone else");
    assert.deepEqual(C.cardView(cd, ownC, "C-3").stages.map((x) => x.id), ["co/a"], "cards: the owner sees the stage of their plan");
    assert.deepEqual(C.cardsView(cd, bobC, {}).rows.map((r) => r.id), ["C-2"], "cards: a card of only a private plan is not shown to someone else");
    C.cardUnlink(cd, ownC, "co", "a", { why: "the owner unlinks" });
    // transfer: export carries the plan's cards and the link journal; import: the same card by (source, ext_id), no duplicates
    const ex = exportPlan(cd, cl, "ck");
    assert.deepEqual(ex.cards.map((c) => c.ext_id).sort(), ["101", "202"], "cards: export carries the plan's cards");
    assert.equal(ex.item_cards.length, 5, "cards: export carries all link records of the plan");
    const im = newStore("cards-im.db");
    importPlan(im, cl, { name: "ck", plan: { uid: ex.uid, title: ex.title, tracks: ex.tracks, items: ex.items, ...(ex.removed ? { removed: ex.removed } : {}) }, events: ex.events, cards: ex.cards, item_cards: ex.item_cards });
    assert.deepEqual([cnt("cards", im), cnt("card_snaps", im), cnt("item_cards", im)], [2, 2, 5], "cards: import, cards, snapshots in effect and links");
    assert.deepEqual(planView(im, cl, "ck").items.find((i) => i.key === "a").card.n, 2, "cards: import, the stage is linked to C-2 again");
    const before9 = [cnt("cards"), cnt("card_snaps"), cnt("item_cards")];
    importPlan(cd, cl, { name: "ck9", plan: { title: ex.title, tracks: ex.tracks, items: ex.items }, events: [], cards: ex.cards, item_cards: ex.item_cards });
    assert.deepEqual([cnt("cards"), cnt("card_snaps")], before9.slice(0, 2), "cards: a repeated import into the same base, the card is reused by (source, ext_id), no duplicates");
    assert.deepEqual(cnt("item_cards") - before9[2], ex.item_cards.length, "cards: a repeated import, the same records appended to the second plan");
    // mirror: sync carries cards, snapshots and the link journal; the copy sees the card and the stage
    const srv = newStore("cards-srv.db");
    const who = { actor: withActor(srv, { id: "9", email: "pub@x.ru" }), via: "cli" };
    initPlan(srv, who, { name: "cm", title: "Server plan" });
    upsertTrack(srv, who, "cm", { key: "A", title: "Lane" });
    addItem(srv, who, "cm", { key: "a", track: "A", title: "stage", dur: 1 });
    C.cardLink(srv, who, "cm", "a", { snap: sn(700), why: "to a card" });
    const mir = newStore("cards-mir.db");
    await createMirror(mir, "cm", "http://srv", async (cur) => syncPlan(srv, who, "cm", cur));
    assert.deepEqual([cnt("cards", mir), cnt("item_cards", mir)], [1, 1], "cards: mirror, the card and the link record arrived");
    assert.equal(cnt("card_snaps", mir), 1, "cards: mirror, the card snapshot in effect is transferred");
    assert.deepEqual(C.cardView(mir, cl, "C-1").stages.map((x) => x.id), ["cm/a"], "cards: mirror, the card view knows the copy's stage");
    C.cardLink(srv, who, "cm", "a", { snap: sn(701), why: "move", move: true });
    await refreshMirror(mir, "cm", async (cur) => syncPlan(srv, who, "cm", cur));
    assert.deepEqual([cnt("cards", mir), cnt("item_cards", mir)], [2, 3], "cards: mirror refresh, a new card and two move records");
    assert.equal(C.cardView(mir, cl, "C-2").ext_id, "701", "cards: mirror, the C-n address matches the server");
    srv.db.close(); mir.db.close(); im.db.close(); cd.db.close();
}
// the back link to Kaiten, re-reading and Hanging: the state is in the core, the requests in kaiten.mjs
// (fake add/remove/read), the service timer with fake every/refresh/retry; the core makes no network calls
{
    const C = await import("../src/core.mjs");
    const K = await import("../src/kaiten.mjs");
    const cl = { actor: null, via: "cli" };
    const sn = (id, over = {}) => ({ ext_id: String(id), url: `https://kaiten.example/card/${id}`, title: "Card", type: "card",
        board: "Board", column: "In progress", state: "in_progress", members: [{ id: "1", name: "Bob" }], due: "2026-12-01",
        src_updated_at: "2026-11-20T10:00:00Z", ...over });
    const dayShift = (n) => new Date(Date.parse(`${C.todayTz()}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    // a card's address in the plan: by default PLAN_URL; PLAN_PUBLIC_URL is the base address, trailing slashes are cut
    assert.equal(K.planCardUrl(7, { env: {} }), `${K.PLAN_APP.replace(/\/+$/, "")}/c/C-7`, "cards 2: a card's address in the plan, by default");
    assert.equal(K.planCardUrl(7, { env: { PLAN_PUBLIC_URL: "https://x.test/plan//" } }), "https://x.test/plan/c/C-7", "cards 2: PLAN_PUBLIC_URL, trailing slashes are removed");
    assert.equal(K.planCardUrl(7, { env: { PLAN_PUBLIC_URL: "  " } }), `${K.PLAN_APP.replace(/\/+$/, "")}/c/C-7`, "cards 2: an empty PLAN_PUBLIC_URL, the default address");
    const bk = newStore("cards-back.db");
    initPlan(bk, cl, { name: "ck", title: "Cards plan" });
    upsertTrack(bk, cl, "ck", { key: "A", title: "Lane" });
    for (const k of ["a", "b", "c"]) addItem(bk, cl, "ck", { key: k, track: "A", title: `Stage ${k}`, dur: 1 });
    const calls = [];
    let failAdd = false, failRemove = false, seq = 0;
    const add = async (ref, body) => { calls.push(["add", ref, body.url, body.description]); if (failAdd) throw new Error("kaiten: the service answered HTTP 500"); return "L" + (++seq); };
    const rem = async (ref, lid) => { calls.push(["del", ref, lid]); if (failRemove) throw new Error("kaiten: the service is unavailable: network error"); return true; };
    const urlp = (n) => `https://plan.test/c/C-${n}`;
    const back = (uid) => C.cardBacklink(bk, uid);
    // the first link: exactly one POST with a link to the plan and the description "plan: stages", outcome set with an id
    const l1 = C.cardLink(bk, cl, "ck", "a", { snap: sn(101), why: "to a card" });
    assert.deepEqual(await K.syncCardBacklink(bk, l1.cardUid, { add, remove: rem, publicUrl: urlp }), { state: "set", ext_link_id: "L1" }, "cards 2: the first link, the back link is set");
    assert.deepEqual(calls, [["add", "101", "https://plan.test/c/C-1", "plan: stages"]], "cards 2: for the first link exactly one POST, the plan address and the description \"plan: stages\"");
    assert.deepEqual([back(l1.cardUid).last.state, back(l1.cardUid).last.ext_link_id], ["set", "L1"], "cards 2: set with the link id in card_links");
    // a second stage of the same card: no second link; unlinking one of two: the link lives on
    const l2 = C.cardLink(bk, cl, "ck", "b", { snap: sn(101), why: "the same snapshot" });
    assert.deepEqual(await K.syncCardBacklink(bk, l2.cardUid, { add, remove: rem, publicUrl: urlp }), { state: "set", ext_link_id: "L1", noop: true }, "cards 2: a second stage of the same card, the link is already set");
    assert.equal(calls.filter((x) => x[0] === "add").length, 1, "cards 2: no second POST went out");
    C.cardUnlink(bk, cl, "ck", "b", { why: "unlinked" });
    assert.deepEqual(await K.syncCardBacklink(bk, l1.cardUid, { add, remove: rem }), { state: "set", ext_link_id: "L1", noop: true }, "cards 2: a link remains, the back link is not removed");
    assert.equal(calls.filter((x) => x[0] === "del").length, 0, "cards 2: there was no DELETE");
    // unlinking the last one: DELETE by id, removed
    C.cardUnlink(bk, cl, "ck", "a", { why: "unlinked the last one" });
    assert.deepEqual(await K.syncCardBacklink(bk, l1.cardUid, { add, remove: rem }), { state: "removed", ext_link_id: "L1" }, "cards 2: the last unlink, the link is removed");
    assert.deepEqual(calls.at(-1), ["del", "101", "L1"], "cards 2: unlinking, DELETE by the link id");
    assert.equal(back(l1.cardUid).last.state, "removed", "cards 2: removed in card_links");
    // a write refusal: the plan link stays, outcome failed with a text; the card shows failed; a retry sets the link
    failAdd = true;
    const l3 = C.cardLink(bk, cl, "ck", "c", { snap: sn(102), why: "a refusing card" });
    const fr = await K.syncCardBacklink(bk, l3.cardUid, { add, remove: rem, publicUrl: urlp });
    assert.deepEqual([fr.state, /HTTP 500/.test(fr.error)], ["failed", true], "cards 2: a Kaiten refusal, failed with the error text");
    assert.deepEqual([C.cardView(bk, cl, "C-2").ext_link.state, /HTTP 500/.test(C.cardView(bk, cl, "C-2").ext_link.error)], ["failed", true], "cards 2: the card shows the back link failed");
    assert.equal(bk.db.prepare("select card_uid from item_cards where item_uid = (select uid from items where plan = 'ck' and key = 'c') order by id desc limit 1").get().card_uid, l3.cardUid, "cards 2: on a refusal the plan link stays");
    assert.deepEqual(C.cardsFailedBacklinks(bk), [l3.cardUid], "cards 2: cardsFailedBacklinks, the card with the last failed");
    failAdd = false;
    assert.deepEqual(await K.cardLinksRetry(bk, { add, remove: rem, publicUrl: urlp }), { retried: 1, set: 1, removed: 0, errors: [] }, "cards 2: a retry sets the link and returns a summary");
    assert.equal(C.cardView(bk, cl, "C-2").ext_link.state, "set", "cards 2: after the retry, set");
    // a removal refusal: the id is kept, a retry removes it
    const l4 = C.cardLink(bk, cl, "ck", "a", { snap: sn(102), why: "the same stage to the same card" });
    assert.equal(l4.cardUid, l3.cardUid, "cards 2: the stage came back to the same card, the same uid");
    C.cardUnlink(bk, cl, "ck", "c", { why: "unlinked" });
    failRemove = true;
    C.cardUnlink(bk, cl, "ck", "a", { why: "unlinked the last one" });
    const rr = await K.syncCardBacklink(bk, l3.cardUid, { add, remove: rem, publicUrl: urlp });
    assert.deepEqual([rr.state, rr.action, !!rr.ext_link_id], ["failed", "remove", true], "cards 2: a refused removal, failed with the link id kept");
    assert.equal(back(l3.cardUid).last.ext_link_id, "L2", "cards 2: on a refused removal the link id is kept in the record");
    failRemove = false;
    assert.deepEqual(await K.cardLinksRetry(bk, { add, remove: rem }), { retried: 1, set: 0, removed: 1, errors: [] }, "cards 2: a retry removes the link that was not removed");
    assert.equal(back(l3.cardUid).last.state, "removed", "cards 2: after the retry, the removal is removed");
    // a re-link after a failed removal: the link is alive in Kaiten, the journal appends set; otherwise the card would
    // forever be "not set", and cardLinksRetry would retry the same noop forever
    const l6 = C.cardLink(bk, cl, "ck", "c", { snap: sn(104), why: "a new card" });
    assert.deepEqual(await K.syncCardBacklink(bk, l6.cardUid, { add, remove: rem, publicUrl: urlp }), { state: "set", ext_link_id: "L3" }, "cards 2: linking a new card, one POST, set with an id");
    C.cardUnlink(bk, cl, "ck", "c", { why: "unlinked" });
    failRemove = true;
    assert.equal((await K.syncCardBacklink(bk, l6.cardUid, { add, remove: rem })).state, "failed", "cards 2: a refused removal, failed with an id");
    failRemove = false;
    const l7 = C.cardLink(bk, cl, "ck", "c", { snap: sn(104), why: "brought the same card back before the retry" });
    assert.equal(l7.cardUid, l6.cardUid, "cards 2: the same card, the same uid");
    const nAdd4 = calls.filter((x) => x[0] === "add" && x[1] === "104").length;
    assert.deepEqual(await K.syncCardBacklink(bk, l6.cardUid, { add, remove: rem, publicUrl: urlp }), { state: "set", ext_link_id: "L3", noop: true }, "cards 2: a re-link after a failed removal, set without a new POST");
    assert.equal(calls.filter((x) => x[0] === "add" && x[1] === "104").length, nAdd4, "cards 2: a re-link, the POST was not repeated");
    assert.deepEqual([back(l6.cardUid).last.state, back(l6.cardUid).last.ext_link_id], ["set", "L3"], "cards 2: the journal caught up with Kaiten, the last record is set, not failed");
    assert.equal(C.cardView(bk, cl, "C-3").ext_link.state, "set", "cards 2: the card after a re-link is not \"not set\"");
    assert.deepEqual(C.cardsFailedBacklinks(bk), [], "cards 2: after a re-link there is nothing to retry");
    assert.deepEqual(await K.cardLinksRetry(bk, { add, remove: rem, publicUrl: urlp }), { retried: 0, set: 0, removed: 0, errors: [] }, "cards 2: cardLinksRetry after a re-link, an empty pass, not an endless noop");
    // two simultaneous links of different stages to one new card: exactly one POST; the decision is made under
    // a per-card queue, from the journal; otherwise Kaiten gets two links, the journal remembers the last one, and the second stays forever
    const cq = newStore("cards-conc.db");
    initPlan(cq, cl, { name: "cc", title: "Parallel" });
    upsertTrack(cq, cl, "cc", { key: "A", title: "Lane" });
    for (const k of ["x", "y"]) addItem(cq, cl, "cc", { key: k, track: "A", title: `Stage ${k}`, dur: 1 });
    const cx = C.cardLink(cq, cl, "cc", "x", { snap: sn(105), why: "first stage" });
    C.cardLink(cq, cl, "cc", "y", { snap: sn(105), why: "second stage" });
    assert.equal(C.cardBacklink(cq, cx.cardUid).active, 2, "cards 2: both links are on one card");
    let posts = 0;
    const slowAdd = async () => { posts++; await new Promise((r) => setTimeout(r, 30)); return "S" + posts; };
    const both = await Promise.all([K.syncCardBacklink(cq, cx.cardUid, { add: slowAdd, remove: rem, publicUrl: urlp }),
        K.syncCardBacklink(cq, cx.cardUid, { add: slowAdd, remove: rem, publicUrl: urlp })]);
    assert.deepEqual([posts, both.map((r) => [r.state, !!r.noop])], [1, [["set", false], ["set", true]]], "cards 2: two simultaneous syncs, exactly one POST, the second sees the link in the journal");
    assert.deepEqual([C.cardBacklink(cq, cx.cardUid).last.state, C.cardBacklink(cq, cx.cardUid).last.ext_link_id], ["set", "S1"], "cards 2: the journal of simultaneous links, the id of the link that was set");
    cq.db.close();
    // a failed POST and no links left: removed is appended without a new request (Kaiten did not accept the link)
    failAdd = true;
    const l5 = C.cardLink(bk, cl, "ck", "b", { snap: sn(103), why: "a failing card" });
    assert.equal((await K.syncCardBacklink(bk, l5.cardUid, { add, remove: rem, publicUrl: urlp })).state, "failed", "cards 2: the POST failed, failed without an id");
    C.cardUnlink(bk, cl, "ck", "b", { why: "unlinked" });
    const nCalls = calls.length;
    assert.deepEqual(await K.syncCardBacklink(bk, l5.cardUid, { add, remove: rem }), { state: "removed", reconciled: true }, "cards 2: a failed link and no links: removed without calling Kaiten");
    assert.equal(calls.length, nCalls, "cards 2: reconciled, not a single new request");
    failAdd = false;
    // recordCardBacklink: state only set|failed|removed; the error is one line and at most 400 characters
    assert.throws(() => C.recordCardBacklink(bk, { cardUid: l5.cardUid, state: "broken" }), code("invalid"), "cards 2: state outside the set is refused");
    C.recordCardBacklink(bk, { cardUid: l5.cardUid, state: "failed", error: "a\nb  c\n" + "d".repeat(500) });
    const errRow = bk.db.prepare("select error from card_links order by id desc limit 1").get().error;
    assert.deepEqual([/\n/.test(errRow), errRow.length <= 400, errRow.startsWith("a b c")], [false, true, true], "cards 2: the error text is one line, at most 400");
    assert.equal(C.cardBacklink(bk, "no-such-uid"), null, "cards 2: no such uid, cardBacklink null");
    assert.equal(await K.syncCardBacklink(bk, "no-such-uid", { add, remove: rem }), null, "cards 2: no card, nothing to write (null)");
    // re-reading: candidates are linked, not done or younger than a week, oldest first, budget limit; a snapshot only on change
    const rf = newStore("cards-refresh.db");
    initPlan(rf, cl, { name: "r", title: "Re-read" });
    upsertTrack(rf, cl, "r", { key: "A", title: "Lane" });
    for (const k of ["a", "b", "c"]) addItem(rf, cl, "r", { key: k, track: "A", title: `Stage ${k}`, dur: 1 });
    C.cardLink(rf, cl, "r", "a", { snap: sn(501), why: "in progress" });
    C.cardLink(rf, cl, "r", "b", { snap: sn(502), why: "in progress" });
    C.cardLink(rf, cl, "r", "c", { snap: sn(503, { column: "Done", state: "done" }), why: "done" });
    C.putPolledSnap(rf, C.cardView(rf, cl, "C-2").uid, sn(502, { column: "Queue" }), { at: "2026-11-01T09:00:00+03:00" });
    assert.deepEqual(C.cardRefreshCandidates(rf, {}).map((x) => x.n), [2, 1, 3], "cards 2: candidates, oldest snapshot first, the age of done does not get in the way without a snapshot");
    const cur = { "501": sn(501), "502": sn(502, { column: "Queue" }), "503": sn(503, { column: "Done", state: "done" }) };
    const upd = sn(502, { column: "Done", state: "done", src_updated_at: "2026-11-23T12:00:00Z" });
    const snapsN = () => rf.db.prepare("select count(*) n from card_snaps").get().n;
    const reads = [];
    const lim = await K.cardsRefresh(rf, { limit: 1, read: async (id) => { reads.push(id); return cur[id]; }, put: C.putPolledSnap });
    assert.deepEqual([lim.candidates, lim.checked, lim.changed, reads], [1, 1, 0, ["502"]], "cards 2: budget limit, oldest first, exactly one card per call");
    const nBefore = snapsN();
    const far = await K.cardsRefresh(rf, { read: async (id) => { reads.push(id); return cur[id]; }, put: C.putPolledSnap, today: () => dayShift(10) });
    assert.deepEqual([far.candidates, reads.slice(-2)], [2, ["502", "501"]], "cards 2: a done snapshot older than a week is out of the queue, an open one is read");
    const refreshed = await K.cardsRefresh(rf, { read: async (id) => { reads.push(id); if (id === "501") throw new Error("kaiten: card 501 does not exist or there is no access"); return id === "502" ? upd : cur[id]; }, put: C.putPolledSnap });
    assert.deepEqual([refreshed.candidates, refreshed.checked, refreshed.changed, refreshed.errors.map((e) => e.id)], [3, 2, 1, ["C-1"]], "cards 2: three candidates, an error on one is a row in errors, the batch goes on");
    assert.equal(snapsN(), nBefore + 1, "cards 2: a snapshot is written only when fields change");
    assert.equal(C.cardView(rf, cl, "C-2").snap.via, "poll", "cards 2: a re-read snapshot, via poll");
    const again = await K.cardsRefresh(rf, { read: async (id) => (id === "502" ? upd : cur[id]), put: C.putPolledSnap });
    assert.deepEqual([again.candidates, again.checked, again.changed, again.errors.length], [3, 3, 0, 0], "cards 2: without field changes, not a single snapshot");
    assert.equal(snapsN(), nBefore + 1, "cards 2: a repeated re-read, the base does not grow");
    assert.throws(() => C.cardRefreshCandidates(rf, { limit: 0 }), code("invalid"), "cards 2: limit is a natural number");
    assert.throws(() => C.putPolledSnap(rf, C.cardView(rf, cl, "C-1").uid, { ext_id: "0501", title: "x" }), code("invalid"), "cards 2: a snapshot from re-reading passes the same ext_id check");
    // the service timer is gone: the service has no Kaiten key, an agent re-reads with its own key;
    // startCardPoll/cardPollMinutes are removed, and neither PLAN_KAITEN_TOKEN nor PLAN_KAITEN_URL are read in the server modules
    assert.equal(typeof K.startCardPoll, "undefined", "agent refresh: the re-read timer is removed from the service");
    assert.equal(typeof K.cardPollMinutes, "undefined", "agent refresh: the timer minutes setting is removed");
    // the back link decision is in the core, the CLI performs the action; the REST form (cardLinkApi/cardUnlinkApi) is exactly put/remove|null
    const ar = newStore("cards-action.db");
    initPlan(ar, cl, { name: "ca", title: "Decided" });
    upsertTrack(ar, cl, "ca", { key: "A", title: "Lane" });
    for (const k of ["a", "b"]) addItem(ar, cl, "ca", { key: k, track: "A", title: `Stage ${k}`, dur: 1 });
    const urlA = (n) => `https://plan.test/c/C-${n}`;
    const a1 = C.cardLink(ar, cl, "ca", "a", { snap: sn(701), why: "first stage" });
    assert.deepEqual(C.cardBacklinkAction(ar, a1.cardUid, { urlOf: urlA }), { kind: "put", card: "C-1", ext_id: "701", url: "https://plan.test/c/C-1" }, "agent refresh: a link without a back link, a put action with the plan address");
    C.recordCardBacklink(ar, { cardUid: a1.cardUid, extLinkId: "X1", state: "set" });
    assert.equal(C.cardBacklinkAction(ar, a1.cardUid, { urlOf: urlA }).kind, "noop", "agent refresh: set and a link exists, nothing to write");
    const r2 = C.cardLinkApi(ar, cl, "ca", "a", { snap: sn(701), why: "repeat" });
    assert.equal(r2.backlink, undefined, "agent refresh: a repeated link with the back link in place, no backlink in the answer");
    // REST wrapping: a new card gets put in the answer; unlinking the last link gives remove with the link id from the journal
    const rv = C.cardLinkApi(ar, cl, "ca", "b", { snap: sn(702), why: "second card" });
    assert.deepEqual(rv.backlink, { action: "put", card: "C-2", ext_id: "702", url: C.planCardUrl(2, { env: {} }) }, "agent refresh: cardLinkApi, put with a link to the plan in the answer");
    C.recordCardBacklink(ar, { cardUid: rv.cardUid, extLinkId: "X2", state: "set" });
    const ru = C.cardUnlinkApi(ar, cl, "ca", "b", { why: "unlinked the card's last stage" });
    assert.deepEqual(ru.backlink, { action: "remove", card: "C-2", ext_id: "702", link_id: "X2" }, "agent refresh: cardUnlinkApi, unlinking the last link gives remove with an id");
    // a failure report without an id and the link removed: the core appends removed, no action
    C.recordCardBacklink(ar, { cardUid: a1.cardUid, state: "failed", error: "kaiten: the service answered HTTP 500" });
    C.cardUnlink(ar, cl, "ca", "a", { why: "unlinked" });
    assert.deepEqual(C.cardBacklinkAction(ar, a1.cardUid, { urlOf: urlA }), { kind: "reconciled", card: "C-1", ext_id: "701" }, "agent refresh: failed without an id and no links, reconciled");
    assert.equal(ar.db.prepare("select state from card_links where card_uid = ? order by id desc limit 1").get(a1.cardUid).state, "removed", "agent refresh: reconciled, removed in the journal without a request");
    // reports: cardSnapUpdate (via=poll, only on change, someone else's plan is forbidden), cardHookSnap (via=hook, an unknown card is ignored),
    // cardBacklinkRecord (the right is to see a plan with a stage that was ever linked)
    const sn2 = { actor: withActor(rf, { id: "41", email: "own@cards2.ru", name: "Owner" }), via: "cli" };
    const st2 = { actor: withActor(rf, { id: "42", email: "pet@cards2.ru", name: "Peter" }), via: "cli" };
    initPlan(rf, sn2, { name: "own", title: "Ownership" });
    rf.db.prepare("update plans set visibility = 'shared' where name = 'own'").run();
    upsertTrack(rf, sn2, "own", { key: "A", title: "Lane" });
    addItem(rf, sn2, "own", { key: "a", track: "A", title: "Stage", dur: 1 });
    const oc = C.cardLink(rf, sn2, "own", "a", { snap: sn(555), why: "to a card" });
    const ocId = `C-${oc.card.n}`;
    const u1 = C.cardSnapUpdate(rf, st2, ocId, sn(555, { title: "Re-read from Kaiten" }));
    assert.deepEqual([u1.changed, C.cardView(rf, sn2, ocId).snap.title], [true, "Re-read from Kaiten"], "agent refresh: a snap from an agent, the snapshot is appended (the right is to see the stage's plan)");
    assert.equal(C.cardView(rf, sn2, ocId).snap.via, "poll", "agent refresh: a snap from an agent, via poll");
    assert.deepEqual(C.cardSnapUpdate(rf, st2, ocId, sn(555, { title: "Re-read from Kaiten" })), { id: ocId, ext_id: "555", changed: false }, "agent refresh: a snap without changes adds no rows");
    assert.throws(() => C.cardSnapUpdate(rf, st2, ocId, sn(556, { title: "another card" })), code("invalid"), "agent refresh: a snap of another card (ext_id) is refused");
    assert.equal(C.cardSnapUpdate(rf, { actor: withActor(rf, { id: "77", email: "nobody@cards2.ru", name: "Stranger" }), via: "cli" }, ocId, sn(555, { due: "2026-12-02" })).changed, true, "agent refresh: a snap from anyone who can see a plan with the card's stage (everyone sees a shared plan)");
    initPlan(rf, sn2, { name: "priv2", title: "Private report" });
    rf.db.prepare("update plans set visibility = 'private' where name = 'priv2'").run();
    upsertTrack(rf, sn2, "priv2", { key: "A", title: "Lane" });
    addItem(rf, sn2, "priv2", { key: "p", track: "A", title: "Stage", dur: 1 });
    const pc = C.cardLink(rf, sn2, "priv2", "p", { snap: sn(557), why: "a card of a private plan" });
    assert.throws(() => C.cardSnapUpdate(rf, st2, `C-${pc.card.n}`, sn(557, { title: "not for others" })), code("forbidden"), "agent refresh: a snap by one who cannot see the private plan, forbidden");
    assert.throws(() => C.cardBacklinkRecord(rf, st2, `C-${pc.card.n}`, { state: "set", link_id: "Z1" }), code("forbidden"), "agent refresh: a backlink report needs the same right");
    assert.equal(C.cardSnapUpdate(rf, sn2, `C-${pc.card.n}`, sn(557, { title: "the owner may" })).changed, true, "agent refresh: a snap of a private card, for the plan owner");
    assert.deepEqual(C.cardHookSnap(rf, C.kaitenCardSnap({ id: 555, name: "The webhook said", column: { name: "In progress", type: 2 } })), { id: ocId, changed: true }, "agent refresh: webhook, a linked card is updated");
    assert.equal(C.cardView(rf, sn2, ocId).snap.via, "hook", "agent refresh: a snapshot from a webhook, via hook");
    assert.deepEqual(C.cardHookSnap(rf, C.kaitenCardSnap({ id: 999001, name: "not in plan" })), { changed: false, ignored: true }, "agent refresh: a webhook about an unlinked card, ignore");
    assert.deepEqual(C.cardHookSnap(rf, null), { changed: false, ignored: true }, "agent refresh: a webhook without a card, ignore");
    // the outcome of unlinking the last link still has to be reported: unlink + a remove report, the right by the plan whose stage WAS linked
    C.recordCardBacklink(rf, { cardUid: oc.cardUid, extLinkId: "P1", state: "set" });
    C.cardUnlink(rf, sn2, "own", "a", { why: "unlinked" });
    const rec = C.cardBacklinkRecord(rf, st2, ocId, { state: "failed", link_id: "P2", error: "a\n b\t" + "u".repeat(500) });
    assert.equal(rec.state, "failed", "agent refresh: a failed report after unlinking is written (the right by a stage that was ever linked)");
    const errR = rf.db.prepare("select error from card_links order by id desc limit 1").get().error;
    assert.deepEqual([/\n/.test(errR), errR.length <= 400], [false, true], "agent refresh: the report text is one line and at most 400 (structurally there is no key in it)");
    // parsing the body: the same fields as fetchCard; shared unwraps the data/card wrappers, here only the mapping
    assert.deepEqual([C.kaitenCardSnap({ id: 7, name: "N", column: { type: 3 } }).state, C.kaitenCardSnap({ id: 7, title: "T", users: [{ user_id: 5, full_name: "B" }] }).members],
        ["done", [{ id: "5", name: "B" }]], "agent refresh: kaitenCardSnap, the former fetchCard mapping moved into the core");
    assert.equal(C.kaitenCardSnap(null), null, "agent refresh: kaitenCardSnap without an object, null");
    assert.equal(C.kaitenCardSnap({ name: "no id" }), null, "agent refresh: kaitenCardSnap without an id, null");
    // the list for refresh (cardRefreshView): candidates of visible plans + failed ones with actions; a bad limit is invalid
    const crv = C.cardRefreshView(rf, st2, { limit: 50 });
    assert.ok(crv.candidates.some((x) => x.ext_id === "555" || x.ext_id === "501"), "agent refresh: cardRefreshView, re-read candidates");
    const fRow = crv.failed.find((x) => x.ext_id === "555");
    assert.ok(fRow && fRow.backlink?.action === "remove" && fRow.backlink.link_id === "P2", "agent refresh: cardRefreshView, a failed card with a retry action");
    assert.throws(() => C.cardRefreshView(rf, st2, { limit: 0 }), code("invalid"), "agent refresh: cardRefreshView limit is a natural number");
    assert.equal(typeof (await import("../src/shared.mjs")).createHandler, "function", "agent refresh: shared.mjs loads without kaiten.mjs");
    const sharedSrc = readFileSync(new URL("../src/shared.mjs", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(sharedSrc, /kaiten\.mjs/, "agent refresh: shared.mjs does not import kaiten.mjs");
    assert.doesNotMatch(sharedSrc, /PLAN_KAITEN_(TOKEN|URL|POLL_MIN)/, "agent refresh: shared.mjs does not read the Kaiten key, API address or timer minutes");
    assert.doesNotMatch(sharedSrc, /startCardPoll|\bfetchCard\b|addExternalLink|removeExternalLink/, "agent refresh: shared.mjs does not call Kaiten");
    // Hanging: a card is done while a stage is open; all stages are done, but the card has not been closed for more than 2 working days
    const hg = newStore("cards-hang.db");
    initPlan(hg, cl, { name: "h", title: "Hanging plan" });
    upsertTrack(hg, cl, "h", { key: "A", title: "Lane" });
    addItem(hg, cl, "h", { key: "a", track: "A", title: "Work by the card", dur: 1 });
    addItem(hg, cl, "h", { key: "b", track: "A", title: "Prepare the release", dur: 1 });
    C.cardLink(hg, cl, "h", "a", { snap: sn(601, { column: "Done", state: "done" }), why: "Kaiten says done" });
    const hang = () => hangingView(hg, cl).rows.filter((r) => r.kind === "card");
    assert.deepEqual(hang().map((r) => [r.title, r.why]), [["C-1 «Card»", "done in Kaiten, a stage is open: h/a"]], "cards 2: Hanging, the card is done, a stage is open");
    // a card row carries the plans of the linked stages: by them the CLI merge ("local" + "server") hides
    // the mirror copy the same way as the other mirror rows
    assert.deepEqual(hang().map((r) => [r.card.id, r.plan, r.plans]), [["C-1", "h", ["h"]]], "cards 2: a card row knows the plan of its stages");
    addEvent(hg, cl, "h", "a", { ev: "done", effect: "done" });
    assert.deepEqual(hang(), [], "cards 2: the stage is done, the mismatch is gone");
    C.cardLink(hg, cl, "h", "b", { snap: sn(602), why: "work by the card" });
    addEvent(hg, cl, "h", "b", { ev: "done", effect: "done", at: dayShift(-10) });
    assert.deepEqual(hang().map((r) => [r.title, /\d+ working days/.test(r.why), r.card.allDone]), [["C-2 «Card»", true, true]], "cards 2: Hanging, the stages are done, the card is not closed in Kaiten");
    C.putPolledSnap(hg, C.cardView(hg, cl, "C-2").uid, sn(602, { column: "Done", state: "done" }));
    assert.deepEqual(hang(), [], "cards 2: the card is closed in Kaiten, the mismatch is gone");
    addItem(hg, cl, "h", { key: "c", track: "A", title: "Follow-up", dur: 1 });
    C.cardLink(hg, cl, "h", "c", { snap: sn(602, { column: "Done", state: "done" }), why: "back to work" });
    assert.match(hang()[0]?.why ?? "", /^done in Kaiten, a stage is open: h\/c$/, "cards 2: a closed card and a new stage, hanging again");
    // stages of a private plan do not give away the mismatch to someone else (visibility as in cardStages)
    const pvC = { actor: withActor(hg, { id: "7", email: "own@cards.ru", name: "Owner" }), via: "cli" };
    initPlan(hg, pvC, { name: "hp", title: "Private" });
    hg.db.prepare("update plans set visibility = 'private' where name = 'hp'").run();
    upsertTrack(hg, pvC, "hp", { key: "A", title: "Lane" });
    addItem(hg, pvC, "hp", { key: "p", track: "A", title: "Hidden stage", dur: 1 });
    C.cardLink(hg, pvC, "hp", "p", { snap: sn(603, { column: "Done", state: "done" }), why: "done according to Kaiten" });
    const bobHang = { actor: withActor(hg, { id: "8", email: "bob@cards.ru", name: "Bob" }), via: "cli" };
    assert.equal(hangingView(hg, bobHang).rows.filter((r) => r.kind === "card").some((r) => r.why.includes("hp/p")), false, "cards 2: a stage of a private plan does not show the mismatch to someone else");
    assert.equal(hangingView(hg, pvC).rows.filter((r) => r.kind === "card").some((r) => r.why.includes("hp/p")), true, "cards 2: the private plan owner sees the mismatch");
    // "stages done, the card is not closed" after aiplan rm: the term counts from removed_at, not from the snapshot day;
    // a ten-day-old snapshot does not create the row at once, and a fresh poll does not move one that is already due
    const rmh = newStore("cards-rm.db");
    initPlan(rmh, cl, { name: "z", title: "Removed" });
    upsertTrack(rmh, cl, "z", { key: "A", title: "Lane" });
    addItem(rmh, cl, "z", { key: "a", track: "A", title: "A stage under a card", dur: 1 });
    const zc = C.cardLink(rmh, cl, "z", "a", { snap: sn(801), why: "by the card" });
    C.putPolledSnap(rmh, zc.cardUid, sn(801, { column: "Queue" }), { at: dayShift(-10) + "T09:00:00+03:00" }); // a snapshot "from 10 days ago"
    assert.deepEqual(hangingView(rmh, cl).rows.filter((r) => r.kind === "card"), [], "cards 2: rm: before removal the card does not hang");
    C.removeItem(rmh, cl, "z", "a");
    assert.deepEqual(hangingView(rmh, cl).rows.filter((r) => r.kind === "card"), [], "cards 2: rm today, \"stages done\" does not hang, however old the snapshot");
    rmh.db.prepare("update items set removed_at = ? where plan = 'z' and removed_key = 'a'").run(dayShift(-10) + "T09:00:00+03:00");
    const zRow = () => hangingView(rmh, cl).rows.find((r) => r.kind === "card" && r.card?.allDone);
    assert.ok(zRow(), "cards 2: more than two working days since rm, the \"stages done\" row is there");
    assert.equal(zRow().since, dayShift(-10), "cards 2: the mismatch term after rm counts from removed_at, not from the snapshot day");
    C.putPolledSnap(rmh, zc.cardUid, sn(801, { column: "Queue", due: "2027-01-01" }), { at: dayShift(0) + "T09:00:00+03:00" });
    assert.equal(zRow()?.since, dayShift(-10), "cards 2: a fresh poll does not move a row that is already due after rm");
    rmh.db.close();
    bk.db.close(); rf.db.close(); hg.db.close();
}
// ── queries: the query count of hot views ──
// On Postgres every query is a network round trip (~110 µs), so time depends on the number of queries,
// not on the engine. We count executions of all statements (get/all/run/iterate) on our own fixture; the limits:
// Hanging ≤ 60, the plan view ≤ 40, and the number does not grow with the number of stages/plans (batches, not a loop over stages).
{
    const C = await import("../src/core.mjs");
    let QN = 0;
    // pgsync's prepare returns a fresh object every time, there is no shared prototype, so we count through a prepare wrapper
    // of the measured store (get/all/run/iterate; exec is not counted).
    // get/iterate inside the adapter call the original all through a closure: a logical statement counts once.
    // genOf is 1 query, the tx advisory lock goes through exec (not counted).
    const pgMeasure = (store) => { const raw = store.db.prepare.bind(store.db);
        store.db.prepare = (sql) => { const st = raw(sql), w = { ...st };
            for (const m of ["get", "all", "run", "iterate"]) { const f = st[m]; w[m] = (...a) => { QN++; return f(...a); }; }
            return w; }; };
    const measure = (fn) => { QN = 0; fn(); return QN; };
    const PF = { where: "host-12", next: "2099-11-11", criterion: "0 errors in a day" };
    // the plan view: 10 stages, grown to 40 (events, logs, a question, a pilot, a cross-plan wait)
    const qs = newStore("planview.db"); pgMeasure(qs);
    const own = { actor: C.withActor(qs, { id: "91", email: "q91@x.ru", name: "Q" }), via: "cli" };
    C.initPlan(qs, own, { name: "dep", title: "Goal" }); C.upsertTrack(qs, own, "dep", { key: "T", title: "T" });
    C.addItem(qs, own, "dep", { key: "d", track: "T", title: "goal", dur: 2 }); C.addEvent(qs, own, "dep", "d", { ev: "start" });
    C.initPlan(qs, own, { name: "big", title: "Big" }); C.upsertTrack(qs, own, "big", { key: "T", title: "T" });
    const grow = (from, to) => { for (let n = from; n <= to; n++) { const k = `k${n}`;
        C.addItem(qs, own, "big", { key: k, track: "T", title: `stage ${k}`, dur: 1, ...(n === 2 ? { waits: ["dep/d"] } : {}) });
        C.addEvent(qs, own, "big", k, { ev: "start" }); C.addLog(qs, own, "big", { text: `log ${k}`, item: k }); } };
    grow(1, 10);
    C.askQuestion(qs, own, "big", { text: "a question of the big plan: which option to choose so that the check is meaningful", items: ["k1"], options: ["a", "b"] });
    C.openPilotOn(qs, own, "big", "k1", { title: "canary", ...PF });
    const n10 = measure(() => C.planView(qs, local, "big"));
    grow(11, 40);
    const n40 = measure(() => C.planView(qs, local, "big"));
    assert.ok(n40 - n10 <= 2,`queries: the plan view grows with the number of stages (${n10} → ${n40}, delta ${n40 - n10} > 2)`);
    assert.ok(n40 <= 31, `queries: the plan view takes ${n40} queries, limit 31 (plan/stage dates, starts, the promises journal and the directory in a batch/memo)`);
    // Hanging: 3 open plans against 9, growth of at most 3 queries per added plan
    const hs = newStore("hanging.db"); pgMeasure(hs);
    const mkP = (i) => { C.initPlan(hs, local, { name: `h${i}`, title: `P ${i}` }); C.upsertTrack(hs, local, `h${i}`, { key: "T", title: "T" }); C.addItem(hs, local, `h${i}`, { key: "a", track: "T", title: "stage", dur: 1 }); C.addEvent(hs, local, `h${i}`, "a", { ev: "start" }); };
    for (let i = 1; i <= 3; i++) mkP(i);
    const m3 = measure(() => C.hangingView(hs, local));
    for (let i = 4; i <= 9; i++) mkP(i);
    const m9 = measure(() => C.hangingView(hs, local));
    assert.ok(m9 - m3 <= 18,`queries: Hanging grows by ${((m9 - m3) / 6).toFixed(1)} queries per plan (${m3} → ${m9}, limit 3 per plan)`);
    assert.ok(m9 <= 41, `queries: Hanging on 9 plans takes ${m9} queries, limit 41 (plan dates, starts and the promises journal in a batch)`);
    // Questions: an open question in each plan, 3 against 9: plans are read in a batch, growth ≤ 1 query per plan
    const xs = newStore("questions.db"); pgMeasure(xs);
    const mkQ = (i) => { C.initPlan(xs, local, { name: `q${i}`, title: `Plan ${i}` }); C.upsertTrack(xs, local, `q${i}`, { key: "T", title: "T" });
        C.addItem(xs, local, `q${i}`, { key: "a", track: "T", title: "stage", dur: 1 });
        C.askQuestion(xs, local, `q${i}`, { text: `question ${i}: which option to choose so that the check is meaningful, a long text`, items: ["a"], options: ["a", "b"] }); };
    for (let i = 1; i <= 3; i++) mkQ(i);
    const w3 = measure(() => C.questionsView(xs, local));
    for (let i = 4; i <= 9; i++) mkQ(i);
    const w9 = measure(() => C.questionsView(xs, local));
    assert.ok(w9 - w3 <= 6, `queries: Questions grow by ${((w9 - w3) / 6).toFixed(1)} queries per plan (${w3} → ${w9}, limit 1 per plan)`);
    assert.ok(w9 <= 41, `queries: Questions on 9 plans take ${w9} queries, limit 41 (the promises journal is part of the batch)`);
    // the stage view: the same plan grew from 10 to 40 stages (with a cross-plan wait the plan network is rebuilt, but not per stage)
    const ivs = newStore("itemview.db"); pgMeasure(ivs);
    const iGrow = (from, to) => { for (let n = from; n <= to; n++) { const k = `k${n}`;
        C.addItem(ivs, own, "big", { key: k, track: "T", title: `stage ${k}`, dur: 1, ...(n === 2 ? { waits: ["dep/d"] } : {}) });
        C.addEvent(ivs, own, "big", k, { ev: "start" }); } };
    C.initPlan(ivs, own, { name: "dep", title: "Goal" }); C.upsertTrack(ivs, own, "dep", { key: "T", title: "T" });
    C.addItem(ivs, own, "dep", { key: "d", track: "T", title: "goal", dur: 2 }); C.addEvent(ivs, own, "dep", "d", { ev: "start" });
    C.initPlan(ivs, own, { name: "big", title: "Big" }); C.upsertTrack(ivs, own, "big", { key: "T", title: "T" });
    iGrow(1, 10);
    const v10 = measure(() => C.itemView(ivs, local, "big", "k3"));
    iGrow(11, 40);
    const v40 = measure(() => C.itemView(ivs, local, "big", "k3"));
    assert.ok(v40 - v10 <= 2, `queries: the stage view grows with the number of stages (${v10} → ${v40}, delta ${v40 - v10} > 2)`);
    assert.ok(v40 <= 41, `queries: the stage view on 40 stages takes ${v40} queries, limit 41 (the promises journal is part of the batch)`);
    // any write resets the readScope cache, not only tx: a direct exec/run inside an active scope must not leave old rows to a reader
    {
        const cs = newStore("scopeclear.db");
        C.initPlan(cs, local, { name: "p", title: "Plan" });
        const seq = (mutate) => C.readScope(cs, () => { const a = C.planRow(cs, "p").area; mutate(); return [a, C.planRow(cs, "p").area]; });
        assert.deepEqual(seq(() => cs.db.exec("update plans set area = 'changed by exec' where name = 'p'")), [null, "changed by exec"],
            "queries: an exec write inside a scope resets the read cache");
        assert.deepEqual(seq(() => cs.db.prepare("update plans set area = 'changed by run' where name = 'p'").run()), ["changed by exec", "changed by run"],
            "queries: a direct run inside a scope resets the read cache");
    }
}
// co-owners: owner add|rm|ls, the rights of a co-owner, refusals that write nothing
{
    const k = newStore("coown.db");
    const mk = (id, key, roles = []) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles }), via: "cli" });
    const own = mk("20", "own"), co = mk("21", "co"), other = mk("22", "other"), adm = mk("23", "adm", ["admin"]);
    for (const x of [own, co, other, adm]) upsertPerson(k, adm, { key: x.actor.name, name: x.actor.name, email: `${x.actor.name}@x.ru`, account_id: x.actor.id });
    initPlan(k, own, { name: "cp", title: "Shared" });
    upsertTrack(k, own, "cp", { key: "T", title: "T" });
    const marks = () => k.db.prepare("select count(*) n from plan_owner_marks").get().n;
    assert.throws(() => addItem(k, co, "cp", { key: "x", track: "T", title: "X", dur: 1 }), code("forbidden"), "co-owners: a stranger cannot add a stage");
    assert.throws(() => ownerAdd(k, other, "cp", { person: "co", why: "try" }), code("forbidden"), "co-owners: a stranger cannot grant");
    assert.throws(() => ownerAdd(k, own, "cp", { person: "co" }), (e) => e instanceof PlanError, "co-owners: why is required");
    assert.equal(marks(), 0, "co-owners: refusals write nothing");
    assert.equal(ownerAdd(k, own, "cp", { person: "co", why: "epic together" }).granted, true);
    assert.equal(ownerAdd(k, own, "cp", { person: "co", why: "again" }).unchanged, true, "co-owners: a repeat is unchanged");
    assert.equal(marks(), 1, "co-owners: a repeat writes nothing");
    addItem(k, co, "cp", { key: "x", track: "T", title: "X", dur: 1 });
    assert.ok(listPlans(k, co).find((p) => p.name === "cp").own, "co-owners: the plan is own for a co-owner");
    assert.ok(!listPlans(k, other).find((p) => p.name === "cp")?.own, "co-owners: not own for a stranger");
    const l = ownerList(k, co, "cp");
    assert.deepEqual([l.owner.key, l.co.map((x) => x.key), l.can], ["own", ["co"], true], "co-owners: the list");
    assert.equal(ownerList(k, other, "cp").can, false, "co-owners: a stranger cannot grant (can)");
    // a co-owner grants; the primary owner is not removed by anyone
    assert.equal(ownerAdd(k, co, "cp", { person: "other", why: "invite" }).granted, true, "co-owners: a co-owner grants");
    assert.throws(() => ownerRemove(k, co, "cp", { person: "own", why: "x" }), code("conflict"), "co-owners: the primary owner is not removed");
    assert.throws(() => ownerRemove(k, adm, "cp", { person: "own", why: "x" }), code("conflict"), "co-owners: not even by an admin");
    assert.equal(ownerRemove(k, adm, "cp", { person: "other", why: "left" }).revoked, true, "co-owners: an admin revokes");
    assert.equal(ownerRemove(k, own, "cp", { person: "other", why: "x" }).unchanged, true, "co-owners: a repeated revoke is unchanged");
    assert.throws(() => ownerRemove(k, own, "cp", { person: "adm", why: "x" }), code("conflict"), "co-owners: never a co-owner: conflict");
    assert.throws(() => addItem(k, other, "cp", { key: "y", track: "T", title: "Y", dur: 1 }), code("forbidden"), "co-owners: a revoked co-owner loses the rights");
    assert.equal(ownerRemove(k, co, "cp", { person: "co", why: "bye" }).revoked, true, "co-owners: a co-owner may remove themselves");
    assert.throws(() => addItem(k, co, "cp", { key: "z", track: "T", title: "Z", dur: 1 }), code("forbidden"));
    // private plan is visible to a co-owner
    ownerAdd(k, own, "cp", { person: "co", why: "back" });
    k.db.prepare("update plans set visibility = 'private' where name = 'cp'").run();
    assert.ok(planView(k, co, "cp"), "co-owners: a private plan is visible to a co-owner");
    assert.throws(() => planView(k, other, "cp"), code("not_found"), "co-owners: and not to a stranger");
    k.db.prepare("update plans set visibility = 'public' where name = 'cp'").run();
    // refusals: draft, no owner
    const d = createDraft(k, own, "cp");
    assert.throws(() => ownerAdd(k, own, d.name, { person: "co", why: "x" }), code("conflict"), "co-owners: a draft takes none");
    initPlan(k, { actor: null, via: "cli" }, { name: "free", title: "Free" });
    assert.throws(() => ownerAdd(k, adm, "free", { person: "co", why: "x" }), code("conflict"), "co-owners: a plan without an owner takes none");
    assert.throws(() => ownerAdd(k, own, "cp", { person: "nobody", why: "x" }), code("not_found"), "co-owners: unknown person");
}
// spaces: the tree, roles, closed spaces, moving a plan; refusals write nothing
{
    const SP = await import("../src/core.mjs");
    const k = newStore("spaces.db");
    const mk = (id, key, roles = []) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles }), via: "cli" });
    const adm = mk("30", "sadm", ["admin"]), pm = mk("31", "spm"), dev = mk("32", "sdev"), rd = mk("33", "srd"), out = mk("34", "sout");
    for (const x of [adm, pm, dev, rd, out]) upsertPerson(k, adm, { key: x.actor.name, name: x.actor.name, email: `${x.actor.name}@x.ru`, account_id: x.actor.id });
    assert.deepEqual(SP.spaceList(k, adm).map((x) => x.space), ["root"], "spaces: only the root at the start");
    SP.spaceAdd(k, adm, { parent: "root", key: "team", title: "Team" });
    SP.spaceAdd(k, adm, { parent: "team", key: "sec", title: "Secret", visibility: "closed" });
    assert.throws(() => SP.spaceAdd(k, adm, { parent: "root", key: "team", title: "Dup" }), code("conflict"), "spaces: a sibling key is unique");
    assert.throws(() => SP.spaceAdd(k, adm, { parent: "root", key: "Bad Key", title: "x" }), code("invalid"), "spaces: key form");
    SP.spaceGrant(k, adm, "team", { person: "spm", role: "PM", why: "lead" });
    SP.spaceGrant(k, adm, "team", { person: "srd", role: "reader", why: "guest" });
    assert.equal(SP.spaceGrant(k, adm, "team", { person: "srd", role: "reader", why: "again" }).unchanged, true);
    assert.throws(() => SP.spaceGrant(k, pm, "team", { person: "sdev", role: "DEV", why: "x" }), code("forbidden"), "spaces: PM does not grant");
    assert.deepEqual(SP.spaceList(k, dev).map((x) => x.space), ["root", "root/team"], "spaces: a closed space is not in the list without a role");
    assert.deepEqual(SP.spaceList(k, pm).map((x) => x.space), ["root", "root/team", "root/team/sec"], "spaces: a role at team is inherited into the closed subspace");
    assert.equal(SP.spaceList(k, pm).find((x) => x.space === "root/team/sec").role, "PM");
    assert.throws(() => SP.spaceShow(k, dev, "team/sec"), code("not_found"), "spaces: a closed space is not found without a role");
    // roles on stages
    initPlan(k, pm, { name: "tp", title: "T" }); upsertTrack(k, pm, "tp", { key: "T", title: "T" });
    SP.planMoveSpace(k, pm, "tp", "team", { why: "to the team" });
    addItem(k, pm, "tp", { key: "s1", track: "T", title: "S", dur: 2 });
    assert.equal(SP.spaceShow(k, pm, "team").plans.includes("tp"), true);
    addEvent(k, dev, "tp", "s1", { ev: "start" });
    assert.throws(() => addEvent(k, rd, "tp", "s1", { ev: "done" }), code("forbidden"), "spaces: a reader writes no stage events");
    assert.throws(() => addItem(k, dev, "tp", { key: "s2", track: "T", title: "S2", dur: 1 }), code("forbidden"), "spaces: DEV does not change the structure of another's plan");
    addItem(k, pm, "tp", { key: "s2", track: "T", title: "S2", dur: 1 });
    // moving a plan
    assert.throws(() => SP.planMoveSpace(k, dev, "tp", "root", { why: "x" }), code("forbidden"), "spaces: DEV does not move another's plan");
    assert.equal(SP.planMoveSpace(k, pm, "tp", "root", { why: "own" }).space, "root", "spaces: the owner moves their own plan where they have DEV");
    SP.planMoveSpace(k, pm, "tp", "team", { why: "back" });
    initPlan(k, adm, { name: "ap", title: "A" });
    assert.throws(() => SP.planMoveSpace(k, pm, "ap", "team", { why: "x" }), code("forbidden"), "spaces: PM in one space only does not move another's plan");
    SP.planMoveSpace(k, adm, "tp", "root", { why: "back" }); SP.planMoveSpace(k, adm, "tp", "team/sec", { why: "secret" });
    // visibility, close/open, rm
    assert.throws(() => SP.spaceSetVisibility(k, pm, "team", "closed", { why: "x" }), code("forbidden"), "spaces: PM does not close");
    assert.throws(() => SP.spaceRemove(k, adm, "team/sec", { why: "x" }), code("conflict"), "spaces: not removed with plans");
    assert.throws(() => SP.spaceMove(k, adm, "team", "team/sec", { why: "x" }), code("conflict"), "spaces: no cycles");
    SP.planMoveSpace(k, adm, "tp", "team", { why: "back" });
    assert.equal(SP.spaceRemove(k, adm, "team/sec", { why: "empty" }).removed, true);
    SP.spaceAdd(k, adm, { parent: "team", key: "sec", title: "again" });
    assert.equal(SP.spaceRename(k, adm, "team/sec", { key: "sec2", why: "r" }).space, "root/team/sec2");
    assert.equal(SP.spaceMove(k, adm, "team/sec2", "root", { why: "up" }).space, "root/sec2");
    SP.spaceRevoke(k, adm, "team", { person: "srd", why: "left" });
    assert.throws(() => SP.spaceRevoke(k, adm, "team", { person: "srd", why: "again" }), code("conflict"));
    assert.throws(() => SP.spaceRemove(k, adm, "root", { why: "x" }), code("conflict"), "spaces: the root stays");
    // a plan in a closed space: seen with a role on the path (and by its owner), hidden from the others in lists and by name
    SP.spaceAdd(k, adm, { parent: "team", key: "vault", title: "Vault", visibility: "closed" });
    initPlan(k, pm, { name: "vp", title: "V" }); SP.planMoveSpace(k, pm, "vp", "team/vault", { why: "secret" });
    assert.equal(SP.planNames(k, pm).includes("vp"), true, "spaces: a role on the path sees the plan in a closed space");
    assert.equal(SP.planNames(k, dev).includes("vp"), false, "spaces: without a role the closed space's plan is not in the list");
    assert.equal(resolvePlan(k, dev, "vp"), null, "spaces: nor by name");
    SP.spaceGrant(k, adm, "team/vault", { person: "sdev", role: "reader", why: "peek" });
    assert.equal(SP.planNames(k, dev).includes("vp"), true, "spaces: a grant at the closed space opens it");
    assert.ok(k.db.prepare("select count(*) n from space_marks").get().n >= 6, "spaces: changes are journaled");
    // init in a space: the role needs plan-create (a reader cannot), the plan is born there
    assert.equal(initPlan(k, pm, { name: "ip", title: "I", space: "team" }).space, "root/team", "spaces: init --space puts the plan in the space");
    assert.ok(SP.spaceShow(k, pm, "team").plans.includes("ip"), "spaces: the plan is in the space");
    assert.throws(() => initPlan(k, rd, { name: "ip2", title: "I", space: "team/vault" }), code("not_found"), "spaces: init into a space one cannot see");
    SP.spaceGrant(k, adm, "team", { person: "srd", role: "reader", why: "ro" });
    assert.throws(() => initPlan(k, rd, { name: "ip3", title: "I", space: "team" }), code("forbidden"), "spaces: a reader creates no plans");
    assert.equal(initPlan(k, adm, { name: "ip4", title: "I", space: "root" }).space, "root", "spaces: init into the root by name");
    // review findings: show lists only visible plans, a reader creates no plan without --space, the journal is for space admins, visibility is validated, the root stays open
    initPlan(k, adm, { name: "hid", title: "H" }); k.db.prepare("update plans set visibility = 'private' where name = 'hid'").run();
    assert.equal(SP.spaceShow(k, out, "root").plans.includes("hid"), false, "spaces: show does not list a private plan of another");
    assert.equal(SP.spaceShow(k, adm, "root").plans.includes("hid"), true, "spaces: ... the admin sees it");
    assert.deepEqual(SP.spaceShow(k, dev, "team").log, [], "spaces: the journal is only for space admins");
    SP.spaceGrant(k, adm, "root", { person: "srd", role: "reader", why: "ro" });
    assert.throws(() => initPlan(k, rd, { name: "ip5", title: "I" }), code("forbidden"), "spaces: a reader creates no plan in the root either");
    assert.throws(() => SP.spaceSetVisibility(k, adm, "team", "x", { why: "x" }), code("invalid"), "spaces: visibility is open or closed");
    assert.throws(() => SP.spaceSetVisibility(k, adm, "root", "closed", { why: "x" }), code("conflict"), "spaces: the root is not closed");
    // a grant on a nested space opens that space only (not the closed parent or its neighbours); the closed parent is shown as "…"
    SP.spaceAdd(k, adm, { parent: "root", key: "deep", title: "Deep", visibility: "closed" });
    SP.spaceAdd(k, adm, { parent: "deep", key: "leaf", title: "Leaf" }); SP.spaceAdd(k, adm, { parent: "deep", key: "other", title: "Other" });
    assert.throws(() => SP.spaceShow(k, out, "deep/leaf"), code("not_found"), "spaces: no grant, no leaf");
    SP.spaceGrant(k, adm, "deep/leaf", { person: "sout", role: "DEV", why: "just the leaf" });
    assert.equal(SP.spaceShow(k, out, "deep/leaf").role, "DEV", "spaces: a grant on the leaf opens the leaf");
    assert.throws(() => SP.spaceShow(k, out, "deep"), code("not_found"), "spaces: ... not the closed parent");
    assert.throws(() => SP.spaceShow(k, out, "deep/other"), code("not_found"), "spaces: ... nor the neighbour");
    assert.deepEqual(SP.spaceList(k, out).map((x) => x.space).filter((x) => x.includes("deep") || x.includes("…")), ["root/…/leaf"], "spaces: the list names the closed parent as …");
    // the nearest grant wins: writer on the parent, reader on the child → reader in the child, writer elsewhere; reader above, writer below → writer below
    SP.spaceAdd(k, adm, { parent: "root", key: "nest", title: "Nest" }); SP.spaceAdd(k, adm, { parent: "nest", key: "kid", title: "Kid" });
    SP.spaceGrant(k, adm, "nest", { person: "sdev", role: "writer", why: "w" }); SP.spaceGrant(k, adm, "nest/kid", { person: "sdev", role: "reader", why: "r" });
    assert.equal(SP.spaceShow(k, dev, "nest").role, "writer", "spaces: the parent grant");
    assert.equal(SP.spaceShow(k, dev, "nest/kid").role, "reader", "spaces: a narrower grant overrides a wider one, down as well");
    SP.spaceGrant(k, adm, "nest/kid", { person: "sdev", role: "PM", why: "pm" });
    assert.equal(SP.spaceShow(k, dev, "nest/kid").role, "PM", "spaces: re-granting the child changes the role there");
    // a PM fixes the events of others in their space, DEV does not (authorizeFix gets the space role)
    initPlan(k, adm, { name: "fxp", title: "F" }); upsertTrack(k, adm, "fxp", { key: "T", title: "T" }); addItem(k, adm, "fxp", { key: "s", track: "T", title: "S", dur: 1 });
    addEvent(k, adm, "fxp", "s", { ev: "start" }); SP.planMoveSpace(k, adm, "fxp", "nest/kid", { why: "x" });
    const evUid = k.db.prepare("select uid from events where plan = 'fxp' limit 1").get().uid;
    SP.spaceGrant(k, adm, "nest/kid", { person: "sdev", role: "DEV", why: "dev here" });
    assert.throws(() => SP.fixEvent(k, dev, "fxp", "s", evUid, { ev: "annul", why: "x" }), code("forbidden"), "spaces: DEV does not fix someone else's event");
    SP.spaceGrant(k, adm, "nest/kid", { person: "sdev", role: "PM", why: "pm here" });
    assert.ok(SP.fixEvent(k, dev, "fxp", "s", evUid, { ev: "annul", why: "mistake" }), "spaces: PM fixes someone else's event");
    // a dependency of a plan on a stage in a closed space readers of the source cannot see is refused (like on a private plan); inside the same closed space it is fine
    for (const n of ["dp_open", "dp_closed", "dp_closed2"]) { initPlan(k, adm, { name: n, title: n }); upsertTrack(k, adm, n, { key: "T", title: "T" }); addItem(k, adm, n, { key: "s", track: "T", title: "S", dur: 1 }); }
    SP.planMoveSpace(k, adm, "dp_closed", "deep/leaf", { why: "x" }); SP.planMoveSpace(k, adm, "dp_closed2", "deep/leaf", { why: "x" });
    assert.throws(() => addItem(k, adm, "dp_open", { key: "w", track: "T", title: "W", dur: 1, waits: ["dp_closed/s"] }), (e) => /is in a closed space, readers of plan dp_open cannot see it/.test(e.message), "spaces: an open plan does not wait for a stage of a closed space");
    addItem(k, adm, "dp_closed2", { key: "w", track: "T", title: "W", dur: 1, waits: ["dp_closed/s"] });
}
// bots as participants (plan-bot-reader): a bot's right is the LOWER of its own and its lead's (spaces.mjs roleIn), so a bot never sees more
// than its lead — not even a plan it created; its entries are shown with its lead as of the entry's time, and the lead journal (bot_leads)
// records a change of the lead once. Identity from the gateway: a bot without a lead has none, a bot's roles carry no admin.
{
    const SP = await import("../src/core.mjs");
    const { isAdmin } = await import("../src/authz.mjs");
    const { actorOf } = await import("../src/shared.mjs");
    const k = newStore("bots.db");
    const mk = (id, key, roles = []) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles }), via: "cli" });
    const adm = mk("80", "badm", ["admin"]), sam = mk("81", "bsam"), ann = mk("82", "bann");
    // a bot: its own account, its own roles and the lead of the gateway (actorOf builds the same shape from x-acting-lead-*)
    const bot = (id, key, lead, roles = ["bot"]) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles, bot: true, lead }), via: "cli" });
    const pm = bot("83", "bpm", { id: "81", name: "bsam", email: "bsam@x.ru" });
    SP.spaceAdd(k, adm, { parent: "root", key: "team", title: "Team" });
    SP.spaceAdd(k, adm, { parent: "root", key: "vault", title: "Vault", visibility: "closed" });
    SP.spaceAdd(k, adm, { parent: "root", key: "deep", title: "Deep", visibility: "closed" });
    SP.spaceGrant(k, adm, "team", { person: "bsam", role: "DEV", why: "the lead" });
    SP.spaceGrant(k, adm, "team", { person: "bpm", role: "PM", why: "the bot" });
    initPlan(k, adm, { name: "tp", title: "T" }); upsertTrack(k, adm, "tp", { key: "T", title: "T" }); addItem(k, adm, "tp", { key: "s1", track: "T", title: "S", dur: 1 });
    SP.planMoveSpace(k, adm, "tp", "team", { why: "to the team" });
    // the cap: a bot with PM under a DEV lead acts as DEV — the PM-only right (the structure of another's plan) is refused, the DEV one is not
    assert.equal(SP.spaceShow(k, pm, "team").role, "DEV", "bots: a bot with PM under a DEV lead acts as DEV");
    assert.throws(() => addItem(k, pm, "tp", { key: "s2", track: "T", title: "S2", dur: 1 }), code("forbidden"), "bots: acting as DEV, it does not change the structure of another plan");
    addEvent(k, pm, "tp", "s1", { ev: "start" });
    assert.ok(k.db.prepare("select count(*) n from events where plan = 'tp'").get().n >= 1, "bots: a DEV command of the bot is written");
    // a closed space: the lead with a role, the bot with one too — the lower of the two; then the lead's role is revoked and the bot loses it
    SP.spaceGrant(k, adm, "vault", { person: "bsam", role: "PM", why: "the lead" });
    SP.spaceGrant(k, adm, "vault", { person: "bpm", role: "PM", why: "the bot" });
    initPlan(k, pm, { name: "bp", title: "B", space: "vault" }); upsertTrack(k, pm, "bp", { key: "T", title: "T" }); addItem(k, pm, "bp", { key: "s1", track: "T", title: "S", dur: 1 });
    assert.equal(SP.planNames(k, pm).includes("bp"), true, "bots: with a role in the vault the bot sees the plan born there");
    SP.spaceGrant(k, adm, "vault", { person: "bsam", role: "reader", why: "the lead peeks" });
    assert.equal(SP.spaceShow(k, pm, "vault").role, "reader", "bots: the lower of PM and reader is reader");
    assert.throws(() => addEvent(k, pm, "bp", "s1", { ev: "start" }), code("forbidden"), "bots: a reader bot writes no stage events");
    assert.ok(SP.planView(k, pm, "bp"), "bots: a reader bot reads the plan");
    SP.spaceRevoke(k, adm, "vault", { person: "bsam", why: "the lead left" });
    assert.equal(SP.planNames(k, pm).includes("bp"), false, "bots: the lead lost its role — the bot loses the plan at once, its own too");
    // a closed space the lead is not in at all: the bot sees nothing there, not even a plan it created (the owner exception is not a bot's)
    SP.spaceGrant(k, adm, "deep", { person: "bpm", role: "PM", why: "the bot alone" });
    initPlan(k, adm, { name: "dp", title: "D" });
    k.db.prepare("update plans set owner_user_id = '83', space_uid = (select uid from spaces where key = 'deep') where name = 'dp'").run();
    assert.equal(SP.planNames(k, pm).includes("dp"), false, "bots: a bot sees nothing in a closed space its lead is not in");
    assert.equal(resolvePlan(k, pm, "dp"), null, "bots: … nor by name");
    assert.throws(() => SP.planView(k, pm, "dp"), code("not_found"), "bots: … nor by show, not even the plan it created");
    assert.equal(SP.me(k, pm).owns.includes("dp"), false, "bots: … nor in the list of plans it owns (/api/me)");
    // a private plan the bot owns and its lead does not: the lead does not see it, so neither does the bot (visible for both)
    initPlan(k, pm, { name: "pv", title: "P", space: "team" });
    assert.equal(SP.planNames(k, pm).includes("pv"), true, "bots: a plan of the bot in an open space of its lead is seen");
    k.db.prepare("update plans set visibility = 'private' where name = 'pv'").run();
    assert.equal(SP.planNames(k, sam).includes("pv"), false, "bots: the lead does not see the bot's private plan");
    assert.equal(SP.planNames(k, pm).includes("pv"), false, "bots: … so the bot does not see it either");
    assert.equal(SP.me(k, pm).owns.includes("pv"), false, "bots: … nor lists it as its own");
    // identity from the gateway: a bot without a lead has none; a bot's roles carry no admin, so it is no admin of ai-plan
    const head = (x) => ({ headers: x });
    assert.deepEqual(actorOf(head({ "x-acting-user-id": "83", "x-acting-roles": "bot,admin", "x-acting-lead-id": "81", "x-acting-lead-name": encodeURIComponent("bsam"), "x-acting-lead-email": "bsam@x.ru" })),
        { id: "83", email: null, name: "", roles: ["bot"], bot: true, lead: { id: "81", name: "bsam", email: "bsam@x.ru" } }, "identity: a bot carries its lead and no admin");
    // the lead of a bot is lead: { id, name, email } of the gateway (x-acting-lead-*), the name decoded as the user's one
    assert.deepEqual(actorOf(head({ "x-acting-user-id": "83", "x-acting-roles": "bot", "x-acting-lead-id": "81", "x-acting-lead-name": encodeURIComponent("bsam") })).lead, { id: "81", name: "bsam", email: null }, "identity: the lead of the bot");
    assert.equal(actorOf(head({ "x-acting-user-id": "83", "x-acting-roles": "bot" })), null, "identity: a bot without a lead header has no identity");
    assert.equal(actorOf(head({ "x-acting-user-id": "83", "x-acting-roles": "bot", "x-acting-lead-id": "../x" })), null, "identity: a malformed lead id has no identity");
    assert.equal(actorOf(head({ "x-acting-user-id": "81", "x-acting-roles": "admin" })).roles[0], "admin", "identity: admin stays for a person");
    const gate = { actor: withActor(k, actorOf(head({ "x-acting-user-id": "87", "x-acting-user-name": encodeURIComponent("badm-bot"), "x-acting-roles": "bot,admin", "x-acting-lead-id": "81" }))), via: "cli" };
    assert.equal(isAdmin(gate.actor), false, "bots: a bot actor with admin in its roles is not an admin");
    // the guard of isAdmin itself, not through actorOf (which already drops admin): an actor marked bot with admin in its roles is no admin
    assert.equal(isAdmin({ id: "87", roles: ["bot", "admin"], bot: true, lead: { id: "81" } }), false, "bots: isAdmin refuses a bot whatever its roles");
    assert.throws(() => SP.spaceGrant(k, gate, "team", { person: "bsam", role: "reader", why: "x" }), code("forbidden"), "bots: such a bot grants no roles");
    assert.throws(() => SP.accessList(k, gate), code("forbidden"), "bots: … and the access list is for an admin only");
    // the lead journal (bot_leads): noteBotLead appends a row only when the lead of the bot changes, one statement per request
    SP.noteBotLead(k, pm.actor); SP.noteBotLead(k, pm.actor);
    assert.equal(k.db.prepare("select count(*) n from bot_leads where bot_user_id = '83'").get().n, 1, "bots: the same lead twice — one row");
    // the same lead again writes nothing and does not bump the database generation (a statement trigger fires even on an empty insert)
    const gen = () => k.db.prepare("select n from plan_gen where id = 1").get().n;
    const g0 = gen(); SP.noteBotLead(k, pm.actor);
    assert.equal(gen(), g0, "bots: a request of a bot under the same lead does not drop the cached views");
    assert.deepEqual(k.db.prepare("select bot_user_id, lead_user_id from bot_leads order by id").all(), [{ bot_user_id: "83", lead_user_id: "81" }], "bots: the row names the bot and its lead");
    addLog(k, pm, "tp", { text: "under sam", item: "s1" });
    // the moments of the journal are by the clock (a millisecond): the two leads must not share one, or the first entry would read the second
    const spin = Date.now() + 5; while (Date.now() < spin) { /* the clock moves on */ }
    const pmAnn = { ...pm, actor: { ...pm.actor, lead: { id: "82", name: "bann", email: "bann@x.ru" } } };
    SP.noteBotLead(k, pmAnn.actor); SP.noteBotLead(k, pmAnn.actor);
    assert.equal(k.db.prepare("select count(*) n from bot_leads where bot_user_id = '83'").get().n, 2, "bots: a change of the lead is a new row, the same lead again — nothing");
    assert.deepEqual(k.db.prepare("select lead_user_id from bot_leads where bot_user_id = '83' order by id").all().map((r) => r.lead_user_id), ["81", "82"], "bots: the journal keeps both leads, in order");
    addLog(k, pmAnn, "tp", { text: "under ann", item: "s1" });
    addLog(k, adm, "tp", { text: "by a person", item: "s1" });
    const rows = SP.feedView(k, adm, { plan: "tp" }).rows;
    const actorOfText = (t) => rows.find((r) => r.text === t)?.actor;
    // an author of a bot entry carries lead: { id, key, name } — the lead of the last bot_leads row at the moment of the entry
    assert.deepEqual(actorOfText("under sam").lead, { id: "81", key: "bsam", name: "bsam" }, "bots: an entry shows the lead it was written under");
    assert.deepEqual(actorOfText("under ann").lead, { id: "82", key: "bann", name: "bann" }, "bots: … and the new lead after the change");
    assert.equal(actorOfText("by a person").lead, undefined, "bots: a person's entry names no lead");
    // the people list (views' people, the People section and the pickers) names the bot's CURRENT lead — bot: true, lead: { id, key, name };
    // a person's row has no bot mark and no lead
    const pl = SP.people(k), pBot = pl.find((p) => p.key === "bpm"), pSam = pl.find((p) => p.key === "bsam"), pAnn = pl.find((p) => p.key === "bann");
    assert.deepEqual(pBot && { bot: pBot.bot, lead: pBot.lead }, { bot: true, lead: { id: "82", key: "bann", name: "bann" } }, "bots: the people list names the bot's current lead");
    assert.deepEqual([pSam.bot, pSam.lead, pAnn.bot, pAnn.lead], [undefined, undefined, undefined, undefined], "bots: a person's row in the people list has no bot mark and no lead");
    // export and sync carry the lead journal of the bots among the authors (bot_leads), so a reader names the lead as the views do
    assert.deepEqual(SP.exportPlan(k, adm, "tp", { logs: true }).bot_leads?.map((r) => [r.bot_user_id, r.lead_user_id]), [["83", "81"], ["83", "82"]], "bots: export carries the leads of the bot authors");
    assert.deepEqual(SP.syncPlan(k, adm, "tp").bot_leads?.map((r) => r.lead_user_id), ["81", "82"], "bots: … and so does sync");
    assert.equal(SP.exportPlan(k, adm, "tp", { structure: true }).bot_leads, undefined, "bots: the structure export has no authors and no leads");
    k.db.close();
}
// boards: columns of their own, cards K-n, rank order, filters, rights by the role of the space
{
    const BD = await import("../src/core.mjs");
    const k = newStore("boards.db");
    const mk = (id, key, roles = []) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles }), via: "cli" });
    const adm = mk("50", "badm", ["admin"]), dev = mk("51", "bdev"), rd = mk("52", "brd"), out = mk("53", "bout");
    for (const x of [adm, dev, rd, out]) upsertPerson(k, adm, { key: x.actor.name, name: x.actor.name, email: `${x.actor.name}@x.ru`, account_id: x.actor.id });
    BD.spaceAdd(k, adm, { parent: "root", key: "team", title: "Team" }); BD.spaceAdd(k, adm, { parent: "team", key: "vault", title: "V", visibility: "closed" });
    BD.spaceGrant(k, adm, "team", { person: "brd", role: "reader", why: "ro" });
    assert.throws(() => BD.boardAdd(k, dev, { space: "team", key: "main", title: "Main" }), code("forbidden"), "boards: DEV does not make boards");
    assert.deepEqual(BD.boardAdd(k, adm, { space: "team", key: "main", title: "Main" }).columns, ["to-do", "doing", "done"], "boards: the default columns");
    assert.throws(() => BD.boardAdd(k, adm, { space: "team", key: "main", title: "Dup" }), code("conflict"), "boards: the key is unique in the space");
    const a = BD.cardAdd(k, dev, "team/main", { title: "First", labels: "bug,ui", due: "2020-01-01" }).card, b = BD.cardAdd(k, dev, "team/main", { title: "Second", assignee: "bdev" }).card;
    const c = BD.cardAdd(k, dev, "team/main", { title: "Third", col: "doing" }).card;
    assert.deepEqual([a, b, c], ["K-1", "K-2", "K-3"], "boards: card numbers");
    assert.throws(() => BD.cardAdd(k, rd, "team/main", { title: "Nope" }), code("forbidden"), "boards: a reader adds no cards");
    const order = (col) => BD.boardView(k, adm, "team/main").columns.find((x) => x.key === col).cards.map((x) => x.card);
    assert.deepEqual(order("to-do"), ["K-1", "K-2"], "boards: new cards go to the end of the first column");
    BD.cardMove(k, dev, "K-2", { col: "to-do", before: "K-1" }); assert.deepEqual(order("to-do"), ["K-2", "K-1"], "boards: before");
    BD.cardMove(k, dev, "K-3", { col: "to-do", after: "K-2" }); assert.deepEqual(order("to-do"), ["K-2", "K-3", "K-1"], "boards: after puts it between neighbours, they stay");
    BD.cardMove(k, dev, "K-1", { col: "done" }); assert.deepEqual(order("done"), ["K-1"], "boards: to another column");
    assert.equal(k.db.prepare("select count(*) n from kcard_marks where ev = 'place'").get().n, 3 + 3, "boards: a move is one mark");
    // wip, columns
    BD.colWip(k, adm, "team/main", "doing", { wip: 1 }); assert.equal(BD.cardMove(k, dev, "K-2", { col: "doing" }).card, "K-2");
    assert.equal(BD.cardMove(k, dev, "K-2", { col: "doing" }).wip_exceeded, undefined, "boards: moving within the column");
    assert.equal(BD.cardAdd(k, dev, "team/main", { title: "Over", col: "doing" }).wip_exceeded, true, "boards: the WIP overflow is flagged");
    assert.throws(() => BD.colRemove(k, adm, "team/main", "doing"), code("conflict"), "boards: a column with cards is not removed");
    BD.colAdd(k, adm, "team/main", { title: "Review", after: "doing" }); BD.colRename(k, adm, "team/main", "review", { title: "In review" }); BD.colMove(k, adm, "team/main", "done", { after: "to-do" });
    assert.deepEqual(BD.boardView(k, adm, "team/main").columns.map((x) => x.key), ["to-do", "done", "doing", "review"], "boards: columns add, move");
    BD.colRemove(k, adm, "team/main", "review"); assert.equal(BD.boardView(k, adm, "team/main").columns.length, 3, "boards: an empty column is removed");
    assert.throws(() => BD.colAdd(k, dev, "team/main", { title: "X" }), code("forbidden"), "boards: DEV does not manage columns");
    // the column body of POST /api/boards/col (REST and the loopback page share it) and its one dispatch to the core
    {
        const { colBody, colWrite } = await import("../src/shared.mjs");
        const br = (e) => e?.code === "bad_request";
        for (const [b, why] of [[null, "null"], ["x", "a string"], [[], "an array"], [{ board: "team/main", op: "drop", col: "done" }, "an op not from the list"],
            [{ board: "team/main", op: "add" }, "add without a title"] /* passes the body, the core refuses — checked below */, [{ board: "team/main", op: "wip", col: "done", wip: 0 }, "wip 0"],
            [{ board: "team/main", op: "wip", col: "done", wip: 1000 }, "wip 1000"], [{ board: "team/main", op: "wip", col: "done", wip: 1.5 }, "wip 1.5"],
            [{ board: "team/main", op: "wip", col: "done", wip: "3" }, "wip as a string"], [{ board: "team/main", op: "rename", title: "X" }, "rename without col"],
            [{ board: "team/main", op: "rm", col: "done", junk: 1 }, "an extra field"], [{ op: "rm", col: "done" }, "no board"]]) {
            if (why === "add without a title") { assert.throws(() => colWrite(k, adm, colBody(b)), code("invalid"), "colBody: add without a title — the core's refusal"); continue; }
            assert.throws(() => colBody(b), br, `colBody: ${why} — bad_request`);
        }
        assert.deepEqual(colBody({ board: "team/main", op: "wip", col: "done", wip: null }), { board: "team/main", op: "wip", col: "done", wip: null }, "colBody: wip null clears the limit");
        assert.equal(colWrite(k, adm, colBody({ board: "team/main", op: "add", title: "Body check", wip: 2 })).column, "body-check", "colWrite: add");
        colWrite(k, adm, colBody({ board: "team/main", op: "move", col: "body-check", after: null }));
        assert.equal(BD.boardView(k, adm, "team/main").columns[0].key, "body-check", "colWrite: move after null — first");
        assert.throws(() => colWrite(k, dev, colBody({ board: "team/main", op: "rm", col: "body-check" })), code("forbidden"), "colWrite: the core checks the role");
        colWrite(k, adm, colBody({ board: "team/main", op: "rm", col: "body-check" }));
        assert.ok(!BD.boardView(k, adm, "team/main").columns.some((c) => c.key === "body-check"), "colWrite: rm");
        // a column is found by its key first: a title may repeat another column's key (a page always sends keys)
        const dupKeys = () => BD.boardView(k, adm, "team/main").columns.map((c) => c.key);
        const first = dupKeys()[0], last = dupKeys().at(-1);
        colWrite(k, adm, colBody({ board: "team/main", op: "rename", col: first, title: last }));
        colWrite(k, adm, colBody({ board: "team/main", op: "wip", col: last, wip: 7 }));
        assert.equal(BD.boardView(k, adm, "team/main").columns.at(-1).wip, 7, "wip by key sets the limit on that column, not the first one with the same title");
        colWrite(k, adm, colBody({ board: "team/main", op: "wip", col: last, wip: null }));
        colWrite(k, adm, colBody({ board: "team/main", op: "rename", col: first, title: "To do" }));
    }
    // edit, comments, filters
    BD.cardSet(k, dev, "K-1", { title: "First!", assignee: "brd", addLabels: "urgent", due: "2999-01-01" }); BD.cardComment(k, dev, "K-1", "needs a look at the footer");
    assert.equal(BD.cardShow(k, rd, "K-1").comments.length, 1, "boards: a reader sees comments");
    assert.deepEqual(BD.cardShow(k, rd, "K-1").labels, ["bug", "ui", "urgent"], "boards: labels add");
    BD.cardSet(k, dev, "K-1", { rmLabels: "ui" }); assert.deepEqual(BD.cardShow(k, rd, "K-1").labels, ["bug", "urgent"]);
    const find = (f) => BD.boardView(k, adm, "team/main", f).columns.flatMap((x) => x.cards.map((y) => y.card)).sort();
    assert.deepEqual(find({ q: "footer" }), ["K-1"], "boards: search finds in comments"); assert.deepEqual(find({ assignee: "bdev" }), ["K-2"]); assert.deepEqual(find({ label: "urgent" }), ["K-1"]);
    assert.deepEqual(find({ overdue: true }), [], "boards: overdue");
    assert.deepEqual(BD.boardView(k, { actor: null, via: "cli" }, "team/main", { assignee: "me" }).columns.flatMap((x) => x.cards), [], "boards: \"me\" without an account is nobody (not the unassigned cards)");
    assert.throws(() => BD.cardSet(k, dev, "K-1", { assignee: "nobody" }), code("not_found"), "boards: the assignee is from the directory");
    assert.throws(() => BD.cardSet(k, dev, "K-1", {}), code("invalid"), "boards: nothing to change");
    BD.cardArchive(k, dev, "K-1", { why: "done" }); assert.deepEqual(find({}).includes("K-1"), false, "boards: archived cards are out of the view");
    assert.deepEqual(find({ archived: true }), ["K-1"]); BD.cardArchive(k, dev, "K-1", { restore: true }); assert.equal(find({}).includes("K-1"), true, "boards: restore");
    // closed space: a board of a closed space is invisible without a role
    BD.boardAdd(k, adm, { space: "team/vault", key: "sec", title: "Secret" }); BD.cardAdd(k, adm, "team/vault/sec", { title: "Hidden" });
    assert.deepEqual(BD.boardList(k, dev).map((x) => x.board), ["root/team/main"], "boards: the list hides the closed space's board");
    assert.throws(() => BD.boardView(k, dev, "team/vault/sec"), code("not_found"), "boards: ... and by address"); assert.throws(() => BD.cardShow(k, dev, "K-5"), code("not_found"), "boards: ... and its cards");
    // a card's stage: cardShow gives the readable address only to a reader who sees the plan; a hidden plan or a removed stage — nothing readable
    for (const n of ["bp_open", "bp_hid"]) { initPlan(k, adm, { name: n, title: n }); upsertTrack(k, adm, n, { key: "T", title: "T" }); addItem(k, adm, n, { key: "s", track: "T", title: `Secret ${n}`, dur: 1 }); addItem(k, adm, n, { key: "g", track: "T", title: "G", dur: 1 }); }
    BD.planMoveSpace(k, adm, "bp_hid", "team/vault", { why: "x" });
    BD.cardSet(k, dev, "K-3", { stage: "bp_open/s" });
    const s3 = BD.cardShow(k, rd, "K-3");
    assert.equal(s3.stage_ref, "bp_open/s", "boards: the card shows its stage as <plan>/<key>"); assert.equal(s3.stage_title, "Secret bp_open", "boards: ... and the stage's title");
    assert.throws(() => BD.cardSet(k, dev, "K-2", { stage: "bp_hid/s" }), code("not_found"), "boards: no link to a stage of a hidden plan");
    BD.cardSet(k, adm, "K-2", { stage: "bp_hid/s" });
    assert.equal(BD.cardShow(k, adm, "K-2").stage_ref, "bp_hid/s", "boards: whoever sees the plan sees the stage");
    const hid = BD.cardShow(k, dev, "K-2");
    assert.ok(hid.stage && hid.stage_ref === undefined && hid.stage_title === undefined && !/bp_hid|Secret/.test(JSON.stringify(hid)), "boards: a hidden plan's stage — linked, but neither the plan nor the stage is named");
    removeItem(k, adm, "bp_open", "s");
    assert.equal(BD.cardShow(k, rd, "K-3").stage_ref, undefined, "boards: a removed stage — nothing readable");
    BD.cardSet(k, dev, "K-3", { stage: null }); assert.equal(BD.cardShow(k, rd, "K-3").stage, null, "boards: stage null unlinks");
    const probe = (ref) => { try { BD.cardSet(k, dev, "K-3", { stage: ref }); } catch (e) { return `${e.code}:${e.message.replace(ref.split("/")[0], "X")}`; } return "ok"; };
    assert.equal(probe("bp_hid/s"), probe("bp_nope/s"), "boards: a hidden plan and a missing one refuse with the same text");
    assert.deepEqual(BD.rankMid(null, null) < BD.rankMid("i", null), true, "boards: ranks grow");
    assert.ok(k.db.prepare("select count(*) n from board_marks").get().n >= 10 && k.db.prepare("select count(*) n from kcard_marks").get().n >= 20, "boards: everything is journaled");
}
// a green signal matters more than cleaning the temp directory: by this line the test has fully passed, and a throw from
// can.event: the stage panel's event buttons — own stages only (the assignee or the plan owner / co-owner) with the "event" right;
// false on a closed plan, a mirror, a parked plan, a draft; locally without an account — every stage
{
    const C = await import("../src/core.mjs");
    const k = newStore("canevent.db");
    const mk = (id, key, roles = []) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles }), via: "ui" });
    const own = mk("40", "eown"), co = mk("41", "eco"), as = mk("42", "eas"), str = mk("43", "estr"), rd = mk("44", "erd"), adm = mk("45", "eadm", ["admin"]);
    for (const x of [own, co, as, str, rd, adm]) upsertPerson(k, adm, { key: x.actor.name, name: x.actor.name, email: `${x.actor.name}@x.ru`, account_id: x.actor.id });
    const mkPlan = (name) => { initPlan(k, own, { name, title: name }); upsertTrack(k, own, name, { key: "T", title: "T" });
        addItem(k, own, name, { key: "s1", track: "T", title: "S1", dur: 2, who: "eas" }); addItem(k, own, name, { key: "s2", track: "T", title: "S2", dur: 2 }); };
    mkPlan("ce"); ownerAdd(k, own, "ce", { person: "eco", why: "help" });
    const ev = (who, name = "ce") => Object.fromEntries(planView(k, who, name).items.map((i) => [i.key, i.can?.event]));
    assert.deepEqual(ev(own), { s1: true, s2: true }, "can.event: the plan owner — every stage");
    assert.deepEqual(ev(co), { s1: true, s2: true }, "can.event: a co-owner — every stage");
    assert.deepEqual(ev(as), { s1: true, s2: false }, "can.event: the assignee — only their own stage");
    assert.deepEqual(ev(str), { s1: false, s2: false }, "can.event: a stranger — none");
    assert.deepEqual(ev({ actor: null, via: "ui" }), { s1: true, s2: true }, "can.event: locally without an account — every stage");
    assert.equal(itemView(k, as, "ce", "s1").item.can.event, true, "can.event: the stage view has it too (assignee)");
    assert.equal(itemView(k, str, "ce", "s1").item.can.event, false, "can.event: the stage view (stranger)");
    // the flag narrows the PAGE only: the write keeps the authz rule (anyone with the "event" right who sees the plan, as the CLI); the assignee writes
    addEvent(k, as, "ce", "s1", { ev: "start" });
    assert.equal(planView(k, as, "ce").items.find((i) => i.key === "s1").status, "progress", "can.event: the assignee's start is written");
    // a reader of the space role: the role lacks "event" — false even for the assignee and the owner's co-owner
    C.spaceAdd(k, adm, { parent: "root", key: "ces", title: "S" });
    mkPlan("cr"); C.planMoveSpace(k, own, "cr", "ces", { why: "team" }); ownerAdd(k, own, "cr", { person: "eco", why: "help" });
    C.spaceGrant(k, adm, "ces", { person: "eas", role: "reader", why: "ro" });
    C.spaceGrant(k, adm, "ces", { person: "eco", role: "reader", why: "ro" });
    assert.deepEqual(ev(as, "cr"), { s1: false, s2: false }, "can.event: an assignee with the reader role — none");
    assert.deepEqual(ev(co, "cr"), { s1: false, s2: false }, "can.event: a co-owner with the reader role — none");
    C.spaceGrant(k, adm, "ces", { person: "eas", role: "DEV", why: "dev" });
    assert.deepEqual(ev(as, "cr"), { s1: true, s2: false }, "can.event: the assignee with DEV — their stage");
    assert.throws(() => addEvent(k, co, "cr", "s1", { ev: "start" }), code("forbidden"), "can.event: the reader role's write is refused by the core");
    // a private plan: a stranger does not see it at all (no view, the write is not_found)
    mkPlan("cpv"); k.db.prepare("update plans set visibility = 'private' where name = 'cpv'").run();
    assert.throws(() => addEvent(k, str, "cpv", "s1", { ev: "start" }), code("not_found"), "can.event: a stranger cannot write to a private plan");
    // a closed plan, a parked plan, a draft, a mirror: false for everyone, the owner too
    mkPlan("cc"); closePlan(k, own, "cc", { why: "over", force: true });
    assert.deepEqual(ev(own, "cc"), { s1: false, s2: false }, "can.event: a closed plan — none");
    mkPlan("cp2"); park(k, own, "cp2", { why: "later" });
    assert.deepEqual(ev(own, "cp2"), { s1: false, s2: false }, "can.event: a parked plan — none");
    assert.ok(planView(k, own, "cp2").items.every((i) => i.parked?.kind === "plan"), "can.event: stages of a parked plan carry parked.kind plan (the panel's note why there are no buttons)");
    // a parked stage (not the plan): the core takes its events, so the buttons stay (the panel adds a note); a start is an implicit unpark
    mkPlan("cps"); park(k, own, "cps", { key: "s1", why: "later" });
    const ps1 = planView(k, own, "cps").items.find((i) => i.key === "s1");
    assert.equal(ps1.parked?.kind, "self", "can.event: a parked stage is parked.kind self");
    assert.equal(ps1.can.event, true, "can.event: a parked stage keeps its buttons — the write takes its events");
    assert.deepEqual(addEvent(k, as, "cps", "s1", { ev: "start" }).unparked, ["cps/s1"], "can.event: a start of a parked stage is an implicit unpark (the panel's note)");
    const d = createDraft(k, own, "ce");
    assert.deepEqual(ev(own, d.name), { s1: false, s2: false }, "can.event: a draft — none");
    mkPlan("cm"); k.db.prepare("update plans set mirror_of = 'http://127.0.0.1:1/cm' where name = 'cm'").run();
    assert.deepEqual(ev(own, "cm"), { s1: false, s2: false }, "can.event: a mirror — none");
}
// draft shares (aiplan draft share): a read-only link for anyone logged in; the owner shares and revokes; one active link; expiry, revocation and a
// closed draft are 404; the reader stays the actor (a cross-plan link to a plan they cannot see stays hidden); no writes and no lists through the share
{
    const C = await import("../src/core.mjs");
    const { shellRoute } = await import("../src/ui/route.mjs");
    const { createHash } = await import("node:crypto");
    const k = newStore("share.db");
    const own = { actor: C.withActor(k, { id: "90", email: "shr@x.ru", name: "Sara" }), via: "cli" };
    const rd = { actor: C.withActor(k, { id: "91", email: "rdr@x.ru", name: "Reader" }), via: "ui" };
    const anon = { actor: null, via: "ui" };
    const mk = (name, key, title) => { C.initPlan(k, own, { name, title: name }); C.upsertTrack(k, own, name, { key: "T", title: "Track" }); C.addItem(k, own, name, { key, track: "T", title, dur: 1 }); };
    mk("secret", "x", "Hidden target title"); k.db.prepare("update plans set visibility = 'private' where name = 'secret'").run();
    mk("pub", "y", "Public target");
    mk("src", "a", "Stage A"); C.addEvent(k, own, "src", "a", { ev: "start" });
    C.addItem(k, own, "src", { key: "b", track: "T", title: "Stage B", dur: 1 });
    const d = C.createDraft(k, own, "src").name;
    assert.equal(d, "src~shr", "share: the draft's name");
    // in the draft (private, the owner's) a link to the owner's private plan is reachable: the owner sees it, a reader of the share must not
    C.patchItem(k, own, d, "b", { waits: ["secret/x", "pub/y"] });
    assert.ok(C.planView(k, own, d).items.find((i) => i.key === "b").waits.includes("secret/x"), "share: the owner's own view has the private link");

    assert.throws(() => C.shareDraft(k, rd, d), code("not_found"), "share: not the owner — no such draft (404)");
    assert.throws(() => C.shareDraft(k, anon, d), (e) => code("bad_request")(e) && /needs the server/.test(e.message), "share: without an account (a local base) — refused, the server is needed");
    assert.throws(() => C.shareDraft(k, own, "src"), code("not_found"), "share: not a draft — no such draft");
    for (const days of [0, 91, 1.5, "3"]) assert.throws(() => C.shareDraft(k, own, d, { days }), code("bad_request"), `share: days ${days} — refused`);
    const sh = C.shareDraft(k, own, d);
    assert.ok(C.SHARE_TOKEN_RE.test(sh.token) && sh.path === `/s/${sh.token}`, "share: a 43-character base64url token, the page path /s/<token>");
    assert.equal(sh.replaced, false, "share: the first link replaces nothing");
    const days14 = Math.round((Date.parse(sh.expires) - Date.now()) / 86_400_000);
    assert.equal(days14, 14, "share: 14 days by default");
    assert.equal(k.db.prepare("select count(*)::int n from draft_shares where token_hash = ?").get(sh.token).n, 0, "share: the token itself is not stored");
    assert.equal(k.db.prepare("select count(*)::int n from draft_shares where token_hash = ?").get(createHash("sha256").update(sh.token).digest("hex")).n, 1, "share: only its sha256 is stored");

    // the view: the draft for another account, read-only, the private link hidden
    const v = C.sharedView(k, rd, sh.token);
    assert.deepEqual([v.plan, v.share.draft, v.share.src, v.share.until], [d, d, "src", sh.until], "share: the reader gets the draft with the banner data");
    const b = v.items.find((i) => i.key === "b");
    assert.deepEqual(b.waits, ["pub/y"], "share: a link to a plan the reader cannot see is not in waits");
    assert.deepEqual(b.waitsUnavailable, [{ key: null }], "share: … it is an unavailable link without an address");
    assert.ok(!JSON.stringify(v).includes("secret") && !JSON.stringify(v).includes("Hidden target title"), "share: neither the private plan's name nor its stage's title is in the view");
    assert.ok((v.external ?? []).every((g) => g.plan === "pub"), "share: ghost bars only of plans the reader sees");
    for (const who of [rd, own]) {
        const w = C.sharedView(k, who, sh.token);
        assert.ok(w.items.every((i) => Object.values(i.can).every((x) => x === false)), "share: no stage event rights in the shared view");
        assert.ok(w.items.flatMap((i) => i.events).every((e) => !e.can || Object.values(e.can).every((x) => x === false)), "share: no event fix rights in the shared view (the owner too)");
    }
    assert.ok(C.planView(k, own, d).items.flatMap((i) => i.events).some((e) => e.can?.fix), "share: (control) the owner's own view of the draft has a fix right");
    assert.throws(() => C.sharedView(k, anon, sh.token), code("not_found"), "share: no account — no view");
    assert.throws(() => C.sharedView(k, rd, "A".repeat(43)), code("not_found"), "share: an unknown token — 404");
    assert.throws(() => C.sharedView(k, rd, "not-a-token"), code("not_found"), "share: a malformed token — 404");
    // a live view: the owner's later change is in the next answer
    C.addItem(k, own, d, { key: "late", track: "T", title: "Added after sharing", dur: 1 });
    assert.ok(C.sharedView(k, rd, sh.token).items.some((i) => i.key === "late"), "share: the view is the draft's current state");

    // the share lifts nothing else: the reader neither reads the draft by name nor writes to it, and it is in none of their lists
    assert.throws(() => C.planView(k, rd, d), code("not_found"), "share: the plan route stays 404 for the reader");
    assert.throws(() => C.addEvent(k, rd, d, "a", { ev: "done", effect: "x" }), code("not_found"), "share: no stage events through the share");
    assert.throws(() => C.addLog(k, rd, d, { text: "x" }), code("not_found"), "share: no log entries through the share");
    assert.throws(() => C.askQuestion(k, rd, d, { text: "x" }), code("not_found"), "share: no questions through the share");
    assert.throws(() => C.addItem(k, rd, d, { key: "z", track: "T", title: "z", dur: 1 }), code("not_found"), "share: no structure through the share");
    assert.ok(!C.listPlans(k, rd, { all: true }).some((p) => p.name === d), "share: not in the reader's plans");
    assert.ok(!C.plansIndexView(k, rd).some((p) => p.name === d), "share: not in the reader's plan list of the page");
    assert.ok(!C.hangingView(k, rd).rows.some((r) => r.plan === d), "share: not in Hanging");
    assert.ok(!(C.allView(k, rd).groups ?? []).some((g) => g.key === d), "share: not in All plans");
    assert.ok(!Object.values(C.loadAllView(k, rd)).some((days) => JSON.stringify(days).includes(d)), "share: not in people's load");
    // the owner's plans: "shared until"; another account's list has no such field
    assert.equal(C.listPlans(k, own).find((p) => p.name === d).shared?.until, sh.until, "share: the owner's plans show the expiry");

    // one active link: a new one revokes the previous; --days
    const sh2 = C.shareDraft(k, own, d, { days: 1 });
    assert.equal(sh2.replaced, true, "share: a new link says it replaced the previous one");
    assert.equal(Math.round((Date.parse(sh2.expires) - Date.now()) / 86_400_000), 1, "share: days 1");
    assert.throws(() => C.sharedView(k, rd, sh.token), code("not_found"), "share: the previous link is 404 after a new one");
    assert.equal(C.sharedView(k, rd, sh2.token).plan, d, "share: the new link works");
    // expiry
    k.db.prepare("update draft_shares set expires_at = ? where token_hash = ?").run(new Date(Date.now() - 1000).toISOString(), createHash("sha256").update(sh2.token).digest("hex"));
    assert.throws(() => C.sharedView(k, rd, sh2.token), code("not_found"), "share: an expired link is 404");
    assert.equal(C.listPlans(k, own).find((p) => p.name === d).shared, undefined, "share: an expired link is not \"shared until\"");
    // revocation: only by the owner
    const sh3 = C.shareDraft(k, own, d, { days: 90 });
    assert.equal(sh3.replaced, false, "share: an expired link is not counted as replaced");
    assert.throws(() => C.unshareDraft(k, rd, d), code("not_found"), "share --rm: not the owner — 404");
    assert.equal(C.sharedView(k, rd, sh3.token).plan, d, "share --rm: another account's attempt changed nothing");
    assert.equal(C.unshareDraft(k, own, d).revoked, true, "share --rm: revoked");
    assert.throws(() => C.sharedView(k, rd, sh3.token), code("not_found"), "share --rm: the link is 404");
    assert.equal(C.unshareDraft(k, own, d).revoked, false, "share --rm again: nothing active");
    // a closed draft (applied or dropped): its links stop working, a new one is refused
    const sh4 = C.shareDraft(k, own, d);
    C.dropDraft(k, own, d);
    assert.throws(() => C.sharedView(k, rd, sh4.token), code("not_found"), "share: a dropped draft's link is 404");
    assert.throws(() => C.shareDraft(k, own, d), code("conflict"), "share: a closed draft is not shared");
    // closing revokes for good: reopening the draft does not bring the old link back
    C.reopenPlan(k, own, d, { why: "back" });
    assert.throws(() => C.sharedView(k, rd, sh4.token), code("not_found"), "share: a reopened draft's old link stays 404");
    const sh5 = C.shareDraft(k, own, d);
    C.closePlan(k, own, d, { why: "plain close", force: true });
    C.reopenPlan(k, own, d, { why: "back again" });
    assert.throws(() => C.sharedView(k, rd, sh5.token), code("not_found"), "share: a plain close revokes too");
    C.dropDraft(k, own, d);

    // the service: /api/share/<token> for anyone logged in, nothing for the anonymous; the share routes are the owner's; the draft's routes stay 404
    const d2 = C.createDraft(k, own, "src").name;
    const { createHandler: mkHandler } = await import("../src/shared.mjs");
    const { createServer: mkServer } = await import("node:http");
    const SK = "s".repeat(40);
    const hs = mkServer(mkHandler({ s: k, key: SK })).listen(0, "127.0.0.1");
    await new Promise((r) => hs.once("listening", r));
    const base = `http://127.0.0.1:${hs.address().port}`;
    const call = (method, path, id, body) => fetch(`${base}${path}`, { method, redirect: "manual", headers: { "x-service-key": SK, ...(id ? { "x-acting-user-id": id } : {}), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    try {
        // a GET view: an ETag and "private, no-cache" (the page revalidates every poll), 304 without a body when it did not change,
        // gzip when accepted; a write changes the view and so the ETag
        const gv = (h = {}) => fetch(`${base}/api/plans/src`, { headers: { "x-service-key": SK, "x-acting-user-id": "90", ...h } });
        const v1 = await gv({ "accept-encoding": "identity" }), et = v1.headers.get("etag"), body1 = await v1.text();
        assert.equal(v1.status, 200, "etag: the view is given");
        assert.ok(/^W\/"[\w-]+"$/.test(et ?? ""), "etag: a weak ETag of the body");
        assert.equal(v1.headers.get("cache-control"), "private, no-cache", "etag: the browser keeps it privately and revalidates");
        const v2 = await gv({ "if-none-match": et, "accept-encoding": "identity" });
        assert.equal(v2.status, 304, "etag: an unchanged view is 304");
        assert.equal(await v2.text(), "", "etag: … without a body");
        const vz = await gv({ "accept-encoding": "gzip" });
        assert.equal(vz.headers.get("content-encoding"), "gzip", "gzip: a view over 1 KB is compressed when accepted");
        assert.equal(await vz.text(), body1, "gzip: … and reads back the same");
        assert.equal((await gv({ "if-none-match": "W/\"other\"", "accept-encoding": "identity" })).status, 200, "etag: another tag gets the body");
        C.patchPlan(k, own, "src", { about: "changes the view" });
        const v3 = await gv({ "if-none-match": et, "accept-encoding": "identity" });
        assert.equal(v3.status, 200, "etag: after a write the old tag gets the new body");
        assert.notEqual(v3.headers.get("etag"), et, "etag: … with a new tag");
        assert.equal((await call("POST", "/api/plans/src/drafts/nope/share", "90", {})).headers.get("cache-control"), "no-store", "etag: not on writes");
        // the cross-plan parts (plan-view-light): their own GET endpoints with the same ETag/304; a view carries none of them
        const gs = (p, h = {}) => fetch(`${base}${p}`, { headers: { "x-service-key": SK, "x-acting-user-id": "90", ...h } });
        for (const p of ["/api/plans-index", "/api/load-all", "/api/people"]) {
            const a1 = await gs(p, { "accept-encoding": "identity" }), aet = a1.headers.get("etag");
            assert.equal(a1.status, 200, `etag ${p}: given`);
            assert.ok(/^W\/"[\w-]+"$/.test(aet ?? ""), `etag ${p}: a weak ETag of the body`);
            assert.equal(a1.headers.get("cache-control"), "private, no-cache", `etag ${p}: revalidated, not refetched`);
            assert.equal((await gs(p, { "if-none-match": aet, "accept-encoding": "identity" })).status, 304, `etag ${p}: an unchanged answer is 304`);
        }
        const pv0 = await (await call("GET", "/api/plans/src", "90")).json();
        assert.deepEqual(["people", "plans", "loadAll"].filter((x) => x in pv0), [], "a view carries no people, plans or loadAll");
        const [epP, epX, epL] = [await (await gs("/api/people")).json(), await (await gs("/api/plans-index")).json(), await (await gs("/api/load-all")).json()];
        assert.ok(Array.isArray(epP) && Array.isArray(epX) && epL && typeof epL === "object", "the three endpoints answer their parts");
        assert.equal((await gs("/api/load-all?plans=src")).status, 200, "load-all?plans: a set is accepted");
        assert.equal((await gs("/api/load-all?plans=..%2Fx")).status, 400, "load-all?plans: a bad name is 400");
        // the area screen (plan-area-view): /api/all?area=<name> — only the open visible plans of the area; the same ETag/304 path;
        // a bad area is 400; the intersection with plans=; the load over the area's plans
        for (const [p, a] of [["src", "Ops"], ["pub", "Ops"], ["secret", "Ops"]]) assert.equal((await call("PATCH", `/api/plans/${p}`, "90", { area: a })).status, 200, `area: set ${p}`);
        const ga = (q, id = "90") => fetch(`${base}/api/all?${q}`, { headers: { "x-service-key": SK, "x-acting-user-id": id, "accept-encoding": "identity" } });
        const av = await (await ga("area=Ops")).json();
        assert.equal(av.area, "Ops", "REST area: the view carries the name");
        assert.equal(av.title, "Area: Ops", "REST area: the title is the area");
        assert.deepEqual(av.groups.map((g) => g.key).sort(), ["pub", "secret", "src"], "REST area: the owner's area screen has the area's plans");
        assert.equal(Object.hasOwn(av, "subset"), false, "REST area: no subset");
        const avr = await (await ga("area=Ops", "91")).json();
        assert.deepEqual(avr.groups.map((g) => g.key).sort(), ["pub", "src"], "REST area: another account's private plan of the area is not there");
        const avs = await (await ga("area=Ops&plans=pub,src,secret", "91")).json();
        assert.deepEqual(avs.groups.map((g) => g.key).sort(), ["pub", "src"], "REST area: the set is limited to the visible plans of the area");
        assert.deepEqual(avs.subset, ["pub", "src"], "REST area: the set stays the subset");
        const ave = await (await ga("area=Nope")).json();
        assert.deepEqual([ave.groups.length, ave.title], [0, "Area: Nope"], "REST area: an unknown area is an empty Gantt with the title");
        const av0 = await (await ga("area=")).json();
        assert.equal(av0.title, "All plans", "REST area: an empty area parameter is no filter");
        assert.equal((await ga("area=a%0Ab")).status, 400, "REST area: a two-line area is 400");
        assert.equal((await ga(`area=${"x".repeat(65)}`)).status, 400, "REST area: an area over 64 characters is 400");
        const ar1 = await ga("area=Ops"), aet = ar1.headers.get("etag");
        assert.ok(/^W\/"[\w-]+"$/.test(aet ?? ""), "REST area: a weak ETag of the body");
        assert.equal((await ga("area=Ops", "90")).status, 200);
        assert.equal((await fetch(`${base}/api/all?area=Ops`, { headers: { "x-service-key": SK, "x-acting-user-id": "90", "if-none-match": aet, "accept-encoding": "identity" } })).status, 304, "REST area: an unchanged area answer is 304");
        const ll1 = await gs("/api/load-all?area=Ops"), letg = ll1.headers.get("etag");
        assert.equal(ll1.status, 200, "REST load-all?area: given");
        assert.equal((await fetch(`${base}/api/load-all?area=Ops`, { headers: { "x-service-key": SK, "x-acting-user-id": "90", "if-none-match": letg, "accept-encoding": "identity" } })).status, 304, "REST load-all?area: an unchanged answer is 304");
        assert.equal((await gs("/api/load-all?area=a%0Ab")).status, 400, "REST load-all?area: a bad area is 400");
        assert.deepEqual([shellRoute("/all", new URLSearchParams("area=Ops"), {}).title, shellRoute("/all", new URLSearchParams("area=Ops"), {}).live], ["Area: Ops", "/api/all?area=Ops"], "route /all?area: the title and the live address");
        assert.equal(shellRoute("/all", new URLSearchParams("area=a%0Ab"), {}).error?.[0], "invalid", "route /all?area: a bad area is an error");
        assert.equal(shellRoute("/all", new URLSearchParams("area=Ops&plans=pub,src"), {}).live, "/api/all?plans=pub%2Csrc&area=Ops", "route /all?area&plans: both go to the live address");
        const sp = `/api/plans/src/drafts/${encodeURIComponent(d2)}/share`;
        assert.equal((await call("POST", sp, "91", {})).status, 404, "REST share: not the owner — 404");
        assert.equal((await call("POST", sp, "90", { days: 91 })).status, 400, "REST share: days 91 — 400");
        assert.equal((await call("POST", sp, "90", { days: 2, x: 1 })).status, 400, "REST share: an extra field — 400");
        const rs = await (await call("POST", sp, "90", { days: 2 })).json();
        assert.ok(C.SHARE_TOKEN_RE.test(rs.token), "REST share: the owner gets a token");
        const g = await call("GET", `/api/share/${rs.token}`, "91");
        assert.equal(g.status, 200, "REST share: another account with the link — 200");
        assert.equal((await g.json()).share.draft, d2, "REST share: the shared draft's view");
        assert.equal((await call("GET", `/api/share/${rs.token}`, null)).status, 401, "REST share: no identity — 401");
        assert.equal((await call("GET", `/api/plans/${encodeURIComponent(d2)}`, "91")).status, 404, "REST share: the draft's own route stays 404 for the reader");
        assert.equal((await call("POST", `/api/plans/${encodeURIComponent(d2)}/items/a/events`, "91", { ev: "start" })).status, 404, "REST share: no event write for the reader");
        assert.equal((await call("POST", `/api/plans/${encodeURIComponent(d2)}/logs`, "91", { text: "x" })).status, 404, "REST share: no log write for the reader");
        assert.equal((await call("DELETE", sp, "91")).status, 404, "REST share --rm: not the owner — 404");
        const root = await call("GET", `/s/${rs.token}`, "91");
        assert.equal(root.status, 302, "REST share: /s/<token> redirects for a logged-in account");
        assert.ok(root.headers.get("location").endsWith(`/ui/s/${rs.token}`), "REST share: … to the read-only page /ui/s/<token>");
        assert.equal((await call("GET", `/ui/s/${rs.token}`, null)).status, 200, "REST share: the page shell (no data without identity)");
        assert.equal((await call("DELETE", sp, "90")).status, 200, "REST share --rm: the owner revokes");
        assert.equal((await call("GET", `/api/share/${rs.token}`, "91")).status, 404, "REST share: a revoked link — 404 at once (no view cache)");
        assert.equal((await call("GET", `/s/${rs.token}`, "91")).status, 404, "REST share: /s/<token> of a revoked link — 404");
    } finally { hs.close(); }
    const tk = "B".repeat(43);
    assert.deepEqual(shellRoute(`/s/${tk}`, new URLSearchParams(), C.FEED_VOCAB), { title: "Shared draft", live: `/api/share/${tk}` }, "shell: /s/<token> is the shared draft page");
    assert.equal(shellRoute(`/s/${"B".repeat(42)}`, new URLSearchParams(), C.FEED_VOCAB), null, "shell: a token of the wrong length is no page");
    k.db.close();
}
// external references (ext_refs): create with a reference is idempotent (one row, the same object, existed: true); one external id points to
// one target forever; ref add needs the right to change the target; ref / ref ls follow the visibility of show; a removed target stays
// referenced; the journal is append-only
{
    const ER = await import("../src/core.mjs");
    const k = newStore("extrefs.db");
    const mk = (id, key, roles = []) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles }), via: "cli" });
    const own = mk("60", "erown", ["admin"]), other = mk("61", "eroth"), third = mk("62", "erthird");
    for (const x of [own, other]) upsertPerson(k, own, { key: x.actor.name, name: x.actor.name, email: `${x.actor.name}@x.ru`, account_id: x.actor.id });
    const rowsOf = (kind, ext) => k.db.prepare("select * from ext_refs where kind = ? and ext_id = ?").all(kind, ext);
    // idempotent create: a plan — the retry returns the existing one, one row, the arguments of the retry are ignored
    const p1 = ER.initPlan(k, own, { name: "erp", title: "E", ref: "mm-post:123" });
    const p2 = ER.initPlan(k, own, { name: "erp2", title: "Other", ref: "mm-post:123" });
    assert.deepEqual([p1.name, p2.name, p2.existed], ["erp", "erp", true], "ext refs: a repeated init with the same reference returns the existing plan");
    assert.equal(rowsOf("mm-post", "123").length, 1, "ext refs: one row, the retry writes nothing");
    assert.equal(rowsOf("mm-post", "123")[0].target_type, "plan", "ext refs: the target is the plan");
    // idempotent create: a stage — the same key a retry would conflict on without the reference
    ER.upsertTrack(k, own, "erp", { key: "T", title: "T" });
    const s1 = ER.addItem(k, own, "erp", { key: "a", track: "T", title: "A", dur: 1, ref: "mm-post:st-1" });
    const s2 = ER.addItem(k, own, "erp", { key: "a", track: "T", title: "A", dur: 1, ref: "mm-post:st-1" });
    assert.deepEqual([s1.key, s2.key, s2.existed], ["a", "a", true], "ext refs: a repeated add with the same reference returns the existing stage");
    assert.equal(rowsOf("mm-post", "st-1").length, 1, "ext refs: one stage and one reference");
    // idempotent create: a K-card
    ER.boardAdd(k, own, { space: "root", key: "main", title: "Main" });
    const c1 = ER.cardAdd(k, own, "main", { title: "First", ref: "gitlab-issue:42" });
    const c2 = ER.cardAdd(k, own, "main", { title: "Second", ref: "gitlab-issue:42" });
    assert.deepEqual([c1.card, c2.card, c2.existed], ["K-1", "K-1", true], "ext refs: a repeated kcard add with the same reference returns the existing card");
    assert.equal(rowsOf("gitlab-issue", "42").length, 1, "ext refs: one card reference");
    // a different target type — conflict, nothing is written
    assert.throws(() => ER.cardAdd(k, own, "main", { title: "X", ref: "mm-post:123" }), (e) => code("conflict")(e) && /already refers to a plan/.test(e.message), "ext refs: a reference of a plan is not a card");
    assert.throws(() => ER.addItem(k, own, "erp", { key: "z", track: "T", title: "Z", dur: 1, ref: "gitlab-issue:42" }), code("conflict"), "ext refs: a reference of a card is not a stage");
    assert.equal(rowsOf("gitlab-issue", "42").length, 1, "ext refs: the conflict writes nothing");
    // ref find: the target as show sees it; the first ":" splits, the ext_id keeps the rest
    const f = ER.refFind(k, own, "mm-post:123");
    assert.deepEqual([f.kind, f.ext_id, f.type, f.plan, f.uid === rowsOf("mm-post", "123")[0].target_uid, f.author.via], ["mm-post", "123", "plan", "erp", true, "cli"], "ext refs: ref find answers the target");
    ER.initPlan(k, own, { name: "erp3", title: "P3", ref: "mm-post:a:b:c" });
    assert.equal(ER.refFind(k, own, "mm-post:a:b:c").ext_id, "a:b:c", "ext refs: an ext_id may contain :");
    assert.throws(() => ER.refFind(k, own, "mm-post:b"), code("not_found"), "ext refs: the rest of a split ext_id is no reference of its own");
    // a removed stage stays referenced: the lookup returns it with its removed state, the retry never re-creates it
    ER.removeItem(k, own, "erp", "a");
    const f2 = ER.refFind(k, own, "mm-post:st-1");
    assert.deepEqual([f2.type, f2.key, f2.removed], ["stage", "a", true], "ext refs: a removed stage is returned with its removed state");
    const s3 = ER.addItem(k, own, "erp", { key: "a", track: "T", title: "A", dur: 1, ref: "mm-post:st-1" });
    assert.deepEqual([s3.existed, s3.removed, s3.key], [true, true, "a"], "ext refs: a retry of a removed stage returns it, does not re-create");
    assert.equal(k.db.prepare("select count(*) n from items where plan = 'erp' and removed_at is null").get().n, 0, "ext refs: the removed stage stays removed");
    // ref add: the right to change the target — the structure right for a plan or stage, the card edit right for a K-card
    assert.throws(() => ER.refAdd(k, other, "erp", "jira:1"), code("forbidden"), "ext refs: DEV in the open root who does not own the plan does not attach a reference");
    ER.spaceGrant(k, own, "root", { person: "eroth", role: "reader", why: "ro" });
    assert.throws(() => ER.refAdd(k, other, "erp", "jira:1"), code("forbidden"), "ext refs: a reader does not attach a reference to another's plan");
    assert.throws(() => ER.refAdd(k, other, "K-1", "jira:2"), code("forbidden"), "ext refs: a reader does not attach a reference to a card");
    assert.equal(ER.refAdd(k, own, "erp", "jira:1").kind, "jira", "ext refs: the owner attaches a reference to a plan");
    assert.equal(ER.refAdd(k, own, "erp", "jira:1").existed, true, "ext refs: the same target again — no-op, existed");
    assert.throws(() => ER.refAdd(k, own, "erp3", "jira:1"), code("conflict"), "ext refs: another target — conflict");
    ER.addItem(k, own, "erp", { key: "b", track: "T", title: "B", dur: 1 });
    ER.refAdd(k, own, "erp/b", "jira:3");
    assert.ok(ER.refList(k, own, "erp/b").some((x) => x.kind === "jira" && x.ext_id === "3"), "ext refs: ref ls lists the stage's references");
    assert.ok(ER.refList(k, own, "erp").some((x) => x.kind === "mm-post" && x.ext_id === "123"), "ext refs: ref ls lists the plan's references");
    // invisible target — not_found, no leak that the reference exists (a closed space, as the spaces tests)
    ER.spaceAdd(k, own, { parent: "root", key: "vault", title: "V", visibility: "closed" });
    ER.initPlan(k, own, { name: "erv", title: "V", ref: "mm-post:v1" });
    ER.planMoveSpace(k, own, "erv", "root/vault", { why: "secret" });
    assert.throws(() => ER.refFind(k, third, "mm-post:v1"), code("not_found"), "ext refs: a reference of a plan in a closed space — not_found without a role");
    assert.throws(() => ER.initPlan(k, third, { name: "erv2", title: "V2", ref: "mm-post:v1" }), code("not_found"), "ext refs: a create with an invisible reference — not_found, no second plan");
    assert.equal(rowsOf("mm-post", "v1").length, 1, "ext refs: the invisible create writes nothing");
    assert.equal(ER.refFind(k, own, "mm-post:v1").plan, "erv", "ext refs: the owner sees it");
    // a retry of init returns what init returns: the space, inbox and agent of the existing plan too
    const ib1 = ER.initPlan(k, own, { name: "erib", title: "Ib", inbox: true, space: "root/vault", ref: "mm-post:ib" });
    const ib2 = ER.initPlan(k, own, { name: "erib2", title: "Other", ref: "mm-post:ib" });
    assert.deepEqual([ib2.name, ib2.space, ib2.inbox, ib2.existed], ["erib", ib1.space, true, true], "ext refs: a retry of init returns the space and inbox of the existing plan");
    // a concurrent creator: the reference committed after the lookup outside the transaction is found again under the write lock
    // (simulated: the row is written while the lookup outside sees nothing — the second init must return the first plan, not a unique violation)
    {
        const real = k.db.prepare.bind(k.db); let once = true;
        k.db.prepare = (sql) => {
            const st = real(sql);
            if (once && /from ext_refs where kind = \? and ext_id = \?/.test(sql)) {
                once = false;
                return { ...st, get: (...a) => { const r = st.get(...a); ER.initPlan(k, own, { name: "errace1", title: "R1", ref: "mm-post:race" }); return r; } };
            }
            return st;
        };
        let r2; try { r2 = ER.initPlan(k, own, { name: "errace2", title: "R2", ref: "mm-post:race" }); } finally { k.db.prepare = real; }
        assert.deepEqual([r2.name, r2.existed], ["errace1", true], "ext refs: a concurrent init with the same reference returns the first plan");
        assert.equal(k.db.prepare("select 1 from plans where name = 'errace2'").get(), undefined, "ext refs: no second plan after the race");
    }
    // refFind: a plan with its title, a card with its board and column
    assert.equal(ER.refFind(k, own, "mm-post:123").title, "E", "ext refs: ref of a plan carries the title");
    const fc = ER.refFind(k, own, "gitlab-issue:42");
    assert.ok(fc.card && fc.board && fc.board.endsWith("/main"), "ext refs: ref of a card carries its board");
    // the mirror stores the references it gets by sync (the cursor x does not skip them)
    {
        const mir = newStore("extrefs-mir.db");
        await ER.createMirror(mir, "erp", "http://srv", async (cur) => JSON.parse(JSON.stringify(ER.syncPlan(k, own, "erp", cur))));
        assert.equal(ER.refFind(mir, { actor: null, via: "cli" }, "mm-post:123").plan, "erp", "ext refs: the mirror has the plan's reference");
        ER.refAdd(k, own, "erp", "jira:77");
        await ER.refreshMirror(mir, "erp", async (cur) => JSON.parse(JSON.stringify(ER.syncPlan(k, own, "erp", cur))));
        assert.equal(ER.refFind(mir, { actor: null, via: "cli" }, "jira:77").plan, "erp", "ext refs: a reference added later comes with the next sync");
        mir.db.close();
    }
    // a bad reference is refused before anything is written
    for (const bad of ["nopostcolon", "MM-POST:1", "1post:1", "po st:1", "-post:1", "post:", `post:${"x".repeat(201)}`, "post:a\nb"])
        assert.throws(() => ER.refFind(k, own, bad), code("invalid"), `ext refs: «${bad.slice(0, 24)}» is invalid`);
    assert.throws(() => ER.initPlan(k, own, { name: "erp4", title: "P4", ref: "MM:1" }), code("invalid"), "ext refs: init with a bad kind — invalid");
    assert.equal(k.db.prepare("select 1 from plans where name = 'erp4'").get(), undefined, "ext refs: the refused create writes nothing");
    // append-only: the triggers refuse update and delete (as the other journals); (kind, ext_id) is unique
    const row = rowsOf("mm-post", "123")[0];
    assert.throws(() => k.db.prepare("update ext_refs set ext_id = '9' where uid = ?").run(row.uid), /append-only/, "ext refs: update is refused");
    assert.throws(() => k.db.prepare("delete from ext_refs where uid = ?").run(row.uid), /append-only/, "ext refs: delete is refused");
    assert.throws(() => k.db.prepare("insert into ext_refs (uid, kind, ext_id, target_type, target_uid, recorded_at) values ('dup', 'mm-post', '123', 'plan', 'x', '2026-01-01')").run(), /unique|duplicate/i, "ext refs: one external id points to at most one target");
    // export and sync carry the references of the plan and its stages (a card's reference goes with the board, if one exists)
    const ex = ER.exportPlan(k, own, "erp", { logs: true });
    assert.deepEqual(ex.refs.map((r) => [r.kind, r.ext_id, r.type]), [["mm-post", "123", "plan"], ["mm-post", "st-1", "stage"], ["jira", "1", "plan"], ["jira", "3", "stage"], ["jira", "77", "plan"]],
        "ext refs: the export carries the plan's and its stages' references, a removed stage stays referenced");
    assert.ok(ex.refs.every((r) => r.uid === rowsOf(r.kind, r.ext_id)[0].target_uid && typeof r.recorded_at === "string"), "ext refs: an export reference is { kind, ext_id, type, uid, recorded_at }");
    // sync: the rows after the cursor x, the cursor follows the last reference id of the plan
    const sy = ER.syncPlan(k, own, "erp", {});
    assert.deepEqual(sy.refs.map((r) => r.ext_id), ["123", "st-1", "1", "3", "77"], "ext refs: sync carries the references of the plan");
    assert.equal(sy.cursor.x, sy.max.x, "ext refs: the sync cursor is the last reference id");
    assert.deepEqual(ER.syncPlan(k, own, "erp", { x: sy.cursor.x }).refs, [], "ext refs: sync after the cursor — no rows");
    ER.refAdd(k, own, "erp", "jira:9");
    const sy2 = ER.syncPlan(k, own, "erp", { x: sy.cursor.x });
    assert.deepEqual(sy2.refs.map((r) => [r.kind, r.ext_id, r.type]), [["jira", "9", "plan"]], "ext refs: sync after the cursor — only the new row");
    assert.equal(sy2.cursor.x, sy2.max.x, "ext refs: the cursor follows");
    k.db.close();
}
// named snapshots (plan_snaps): a snapshot fixes the structure and the rows under a name; the diff names the changes (duration,
// add, remove, rename, a cross-plan wait); the name is unique per plan (the same name in two plans is fine); several plans in
// one transaction, a conflict writes nothing; the right as rebaseline; the journal is append-only; a closed plan's snapshots stay readable
{
    const SN = await import("../src/core.mjs");
    const k = newStore("snaps.db");
    const mk = (id, key, roles = []) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles }), via: "cli" });
    const own = mk("70", "swn"), reader = mk("71", "sread");
    // two plans and a cross-plan wait: sp/c waits for sq/z
    SN.initPlan(k, own, { name: "sq", title: "Other" });
    SN.upsertTrack(k, own, "sq", { key: "T", title: "T" });
    SN.addItem(k, own, "sq", { key: "z", track: "T", title: "Z", dur: 3 });
    SN.initPlan(k, own, { name: "sp", title: "Snap" });
    SN.upsertTrack(k, own, "sp", { key: "T", title: "T" });
    SN.addItem(k, own, "sp", { key: "a", track: "T", title: "A", dur: 2 });
    SN.addItem(k, own, "sp", { key: "b", track: "T", title: "B", dur: 1, waits: ["a"] });
    SN.addItem(k, own, "sp", { key: "e", track: "T", title: "E", dur: 1 });
    SN.addItem(k, own, "sp", { key: "c", track: "T", title: "C", dur: 1, waits: ["sq/z"] });
    // the snapshot: the answer, the structure (uids, the cross-plan wait as { plan_uid, item_uid, addr }, no journals) and the rows by uid
    const t1 = SN.snapTake(k, own, ["sp"], "s1", { why: "at the start" });
    assert.deepEqual([t1.length, t1[0].plan, t1[0].name, t1[0].items], [1, "sp", "s1", 4], "snap: one snapshot of the plan, the stages counted");
    assert.ok(t1[0].uid && SN.UUID_RE.test(t1[0].uid) && /^\d{4}-\d{2}-\d{2}T/.test(t1[0].at), "snap: the answer is { plan, name, at, uid, items }");
    const sh1 = SN.snapShow(k, own, "sp", "s1");
    assert.equal(sh1.why, "at the start", "snap show: the why of the snapshot");
    assert.equal(sh1.structure.events, undefined, "snap: the structure carries no journals");
    const ai = sh1.structure.items.find((i) => i.key === "a");
    assert.ok(SN.UUID_RE.test(ai.uid), "snap: the structure has stage uids (a rename is seen as a rename)");
    const zu = k.db.prepare("select uid from items where plan = 'sq' and key = 'z'").get().uid;
    const qu = k.db.prepare("select uid from plans where name = 'sq'").get().uid;
    assert.deepEqual(sh1.structure.items.find((i) => i.key === "c").waits_x, [{ plan_uid: qu, item_uid: zu, addr: "sq/z" }],
        "snap: a cross-plan wait keeps { plan_uid, item_uid, addr }");
    const r1 = sh1.rows[ai.uid];
    assert.ok(r1 && typeof r1.start === "string" && typeof r1.end === "string" && r1.status && "slack" in r1 && "days" in r1 && "baseStart" in r1,
        "snap: the rows are keyed by stage uid and carry dates, days, slack, status and the baseline dates");
    assert.throws(() => SN.snapShow(k, own, "sp", "nope"), code("not_found"), "snap show: an unknown name is not_found");
    // the changes: a duration, an add, a remove, a rename and a cross-plan wait — the diff against "now" names each
    SN.patchItem(k, own, "sp", "a", { dur: 5 });
    SN.addItem(k, own, "sp", { key: "d", track: "T", title: "D", dur: 1 });
    SN.removeItem(k, own, "sp", "b");
    SN.rekeyItem(k, own, "sp", "e", "e2");
    SN.addItem(k, own, "sq", { key: "z2", track: "T", title: "Z2", dur: 3 });
    SN.patchItem(k, own, "sp", "c", { waits: ["sq/z2"] });
    const df = SN.snapDiff(k, own, "sp", "s1");
    assert.deepEqual([df.plan, df.a, df.b], ["sp", "s1", "now"], "snap diff: the plan and the two moments");
    assert.deepEqual([df.added, df.removed, df.renamed], [["d"], ["b"], [{ from: "e", to: "e2" }]], "snap diff: add, remove and rename are named");
    assert.deepEqual(df.changed, [{ key: "a", field: "dur", from: 2, to: 5 }, { key: "c", field: "waits", from: ["sq/z"], to: ["sq/z2"] }],
        "snap diff: the duration and the cross-plan wait are named per field");
    assert.ok(df.moved.some((m) => m.key === "a" && m.start === 0 && m.end === 3), "snap diff: the duration change moves the end by 3 working days");
    assert.deepEqual(df.status, [], "snap diff: no status change without events");
    // the diff of two snapshots: the same changes as against "now"
    const t2 = SN.snapTake(k, own, ["sp"], "s2");
    const df2 = SN.snapDiff(k, own, "sp", "s1", "s2");
    assert.deepEqual([df2.added, df2.removed, df2.renamed, df2.changed], [df.added, df.removed, df.renamed, df.changed], "snap diff of two snapshots: the same changes");
    assert.throws(() => SN.snapDiff(k, own, "sp", "nope"), code("not_found"), "snap diff: an unknown snapshot a is not_found");
    assert.throws(() => SN.snapDiff(k, own, "sp", "s1", "nope"), code("not_found"), "snap diff: an unknown snapshot b is not_found");
    // the list: by the moment, { name, at, why, author, items }
    const ls = SN.snapList(k, own, "sp");
    assert.deepEqual(ls.map((x) => x.name), ["s1", "s2"], "snap list: the snapshots by the moment");
    assert.deepEqual([ls[0].why, ls[0].items, ls[1].items, ls[0].author.via], ["at the start", 4, 4, "cli"], "snap list: { name, at, why, author, items }");
    // the name is unique per plan; the same name in two plans is fine
    SN.snapTake(k, own, ["sq"], "s1");
    assert.throws(() => SN.snapTake(k, own, ["sp"], "s1"), (e) => code("conflict")(e) && /already taken in plan sp/.test(e.message), "snap: a name is unique per plan");
    // several plans in one transaction: a name taken in one of them — conflict naming it, and nothing is written
    SN.initPlan(k, own, { name: "sr", title: "R" });
    SN.upsertTrack(k, own, "sr", { key: "T", title: "T" });
    SN.addItem(k, own, "sr", { key: "r1", track: "T", title: "R1", dur: 1 });
    const n0 = k.db.prepare("select count(*) n from plan_snaps").get().n;
    assert.throws(() => SN.snapTake(k, own, ["sr", "sp"], "s1"), (e) => code("conflict")(e) && /plan sp/.test(e.message), "snap: a name taken in one of the plans — conflict naming it");
    assert.equal(k.db.prepare("select count(*) n from plan_snaps").get().n, n0, "snap: the conflict writes nothing (one transaction)");
    const t3 = SN.snapTake(k, own, ["sr", "sq"], "both");
    assert.deepEqual([t3.map((x) => x.plan), t3.map((x) => x.items), t3[0].at === t3[1].at], [["sr", "sq"], [1, 2], true], "snap: several plans — one snapshot per plan, the same moment");
    // the name: 1–80 characters, no control characters
    for (const bad of ["", "x".repeat(81), "a\nb", "a\tb"]) assert.throws(() => SN.snapTake(k, own, ["sq"], bad), code("invalid"), `snap: «${bad.length ? bad.slice(0, 4) : "empty"}» is an invalid name`);
    // the right as rebaseline: a reader cannot take, but can list and show (the grant as in the spaces block: an admin grants a person of the directory)
    const adm = mk("72", "swadm", ["admin"]);
    SN.upsertPerson(k, adm, { key: "sread", name: "sread", email: "sread@x.ru", account_id: reader.actor.id });
    SN.spaceGrant(k, adm, "root", { person: "sread", role: "reader", why: "ro" });
    assert.throws(() => SN.snapTake(k, reader, ["sp"], "rx"), code("forbidden"), "snap: a reader cannot take a snapshot (the right as rebaseline)");
    assert.deepEqual(SN.snapList(k, reader, "sp").map((x) => x.name), ["s1", "s2"], "snap: a reader can list the snapshots");
    assert.equal(SN.snapShow(k, reader, "sp", "s1").name, "s1", "snap: a reader can show a snapshot");
    // "now" is reserved; a plan named twice is one snapshot; the length is in characters, not UTF-16 units
    assert.throws(() => SN.snapTake(k, own, ["sq"], "now"), code("invalid"), "snap: the name now is reserved");
    assert.equal(SN.snapTake(k, own, ["sq", "sq"], "twice").length, 1, "snap: a plan named twice is one snapshot, not a conflict");
    assert.equal(SN.snapTake(k, own, ["sq"], "\u{1F600}".repeat(80))[0].items, 2, "snap: 80 emoji are 80 characters");
    // a cross-plan wait into a plan the reader stopped seeing (its space closed after the snapshot): the reader gets neither its
    // address nor its plan uid (as in export); the taker still sees it in full
    SN.spaceAdd(k, adm, { parent: "root", key: "snaphid", title: "Hidden" });
    SN.upsertPerson(k, adm, { key: "swn", name: "swn", email: "swn@x.ru", account_id: own.actor.id });
    SN.spaceGrant(k, adm, "root/snaphid", { person: "swn", role: "writer", why: "owns a hidden plan" });
    SN.initPlan(k, own, { name: "sh", title: "Hidden", space: "root/snaphid" });
    SN.upsertTrack(k, own, "sh", { key: "T", title: "T" });
    SN.addItem(k, own, "sh", { key: "h", track: "T", title: "H", dur: 1 });
    SN.patchItem(k, own, "sp", "c", { waits: ["sq/z2", "sh/h"] });
    SN.snapTake(k, own, ["sp"], "s3");
    SN.spaceSetVisibility(k, adm, "root/snaphid", "closed", { why: "hide after the snapshot" });
    const hu = k.db.prepare("select uid from items where plan = 'sh' and key = 'h'").get().uid;
    const cOwn = SN.snapShow(k, own, "sp", "s3").structure.items.find((i) => i.key === "c");
    assert.ok(cOwn.waits.includes("sh/h") && cOwn.waits_x.some((x) => x.addr === "sh/h" && x.plan_uid), "snap: the taker sees the hidden plan's wait in full");
    const outsider = mk("73", "sout");   // no role anywhere: sees the open root, not the closed space
    const cRd = SN.snapShow(k, outsider, "sp", "s3").structure.items.find((i) => i.key === "c");
    assert.deepEqual([cRd.waits, cRd.waits_unavailable, cRd.waits_x.find((x) => x.item_uid === hu)], [["sq/z2"], [hu], { plan_uid: null, item_uid: hu, addr: null }],
        "snap: a person without the hidden plan gets the wait as unavailable, without address or plan uid");
    assert.ok(!JSON.stringify(SN.snapDiff(k, outsider, "sp", "s2", "s3")).includes("sh/h"), "snap diff: the hidden address does not reach the reader");
    assert.throws(() => SN.snapDiff(k, own, "sp", undefined), code("invalid"), "snap diff: a missing first name is invalid, not an internal error");
    // export and sync carry the snapshot as the reader may see it: the hidden address does not leave through the transfer either
    assert.ok(JSON.stringify(SN.exportPlan(k, own, "sp").plan_snaps).includes("sh/h"), "snap transfer: the taker exports the hidden wait in full");
    assert.ok(!JSON.stringify(SN.exportPlan(k, outsider, "sp").plan_snaps).includes("sh/h"), "snap transfer: export hides the wait the reader cannot see");
    assert.ok(!JSON.stringify(SN.syncPlan(k, outsider, "sp", {}).plan_snaps).includes("sh/h"), "snap transfer: sync hides the wait the reader cannot see");
    // append-only: the triggers refuse update and delete (as the other journals); (plan_uid, name) is unique
    assert.throws(() => k.db.prepare("update plan_snaps set why = 'x'").run(), /append-only/, "snap: update of plan_snaps is refused");
    assert.throws(() => k.db.prepare("delete from plan_snaps").run(), /append-only/, "snap: delete of plan_snaps is refused");
    assert.throws(() => k.db.prepare("insert into plan_snaps (uid, plan_uid, name, at, structure, rows, recorded_at) values ('dup', (select uid from plans where name = 'sp'), 's1', '2026-01-01', '{}', '{}', '2026-01-01')").run(), /unique|duplicate/i,
        "snap: a name is unique per plan by the index");
    // a closed plan's snapshots stay readable
    SN.closePlan(k, own, "sp", { why: "frozen for the snapshot check", force: true });
    assert.deepEqual(SN.snapList(k, own, "sp").map((x) => x.name), ["s1", "s2", "s3"], "snap: a closed plan's snapshots stay listed");
    assert.equal(SN.snapShow(k, own, "sp", "s1").name, "s1", "snap: a closed plan's snapshot stays shown");
    assert.deepEqual(SN.snapDiff(k, own, "sp", "s1", "s2").changed, df.changed, "snap: a closed plan's snapshots stay diffable");
    k.db.close();
}
// named snapshots in the transfer (export, sync by the cursor y, the mirror): export carries all of them, sync only the rows
// after the cursor (as the references of ext_refs by the cursor x), the mirror stores them by their own uid (a repeat is ignored)
{
    const EX = await import("../src/core.mjs");
    const k = newStore("snapsync.db");
    const mk = (id, key) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key }), via: "cli" });
    const own = mk("80", "sexp");
    EX.initPlan(k, own, { name: "sex", title: "S" });
    EX.upsertTrack(k, own, "sex", { key: "T", title: "T" });
    EX.addItem(k, own, "sex", { key: "a", track: "T", title: "A", dur: 2 });
    EX.snapTake(k, own, ["sex"], "s1", { why: "w1" });
    // export: all the snapshots of the plan, the structure and the rows as the stored JSON, the author as in the journal
    const ex = EX.exportPlan(k, own, "sex", { logs: true });
    assert.equal(ex.plan_snaps.length, 1, "snap transfer: the export carries the snapshots");
    const e1 = ex.plan_snaps[0];
    assert.deepEqual([e1.name, e1.why, e1.actor_user_id, e1.via], ["s1", "w1", own.actor.id, "cli"], "snap transfer: an export snapshot is { uid, name, at, why, structure, rows, recorded_at, author }");
    assert.ok(EX.UUID_RE.test(e1.uid) && typeof e1.at === "string" && typeof e1.structure === "string" && typeof e1.rows === "string" && typeof e1.recorded_at === "string",
        "snap transfer: uid, at, structure, rows and recorded_at are there (structure and rows — the stored JSON)");
    assert.deepEqual(JSON.parse(e1.structure).items.map((i) => i.key), ["a"], "snap transfer: the structure is the plan's structure at the moment");
    // sync: the rows after the cursor y, the cursor follows the last snapshot id of the plan
    const sy = EX.syncPlan(k, own, "sex", {});
    assert.deepEqual(sy.plan_snaps.map((r) => r.name), ["s1"], "snap transfer: sync carries the snapshots from the cursor");
    assert.equal(sy.cursor.y, sy.max.y, "snap transfer: the sync cursor is the last snapshot id");
    assert.deepEqual(EX.syncPlan(k, own, "sex", { y: sy.cursor.y }).plan_snaps, [], "snap transfer: sync after the cursor — no rows");
    EX.snapTake(k, own, ["sex"], "s2");
    const sy2 = EX.syncPlan(k, own, "sex", { y: sy.cursor.y });
    assert.deepEqual(sy2.plan_snaps.map((r) => r.name), ["s2"], "snap transfer: sync after the cursor — only the new row");
    assert.equal(sy2.cursor.y, sy2.max.y, "snap transfer: the cursor follows");
    // the mirror stores them (by their own uid, a repeat is ignored)
    const mir = newStore("snapsync-mir.db");
    await EX.createMirror(mir, "sex", "http://srv", async (cur) => JSON.parse(JSON.stringify(EX.syncPlan(k, own, "sex", cur))));
    const namesOf = (db) => db.prepare("select name from plan_snaps where plan_uid = (select uid from plans where name = 'sex') order by name").all().map((r) => r.name);
    assert.deepEqual(namesOf(mir.db), ["s1", "s2"], "snap transfer: the mirror stores the snapshots");
    await EX.refreshMirror(mir, "sex", async (cur) => JSON.parse(JSON.stringify(EX.syncPlan(k, own, "sex", cur))));
    assert.deepEqual(namesOf(mir.db), ["s1", "s2"], "snap transfer: a repeated sync stores nothing twice");
    mir.db.close();
    k.db.close();
}
// promises (009): the effort in hours and a promised deadline of a plan, a stage or a question — parseDue of every <when> form,
// the carry-over and the withdrawal, the rights, --hours/--due at creation, the hanging rules 1–4, the view fields, the
// append-only journal. Hours never move the forecast. Fixed dates: 2020 (passed), 2030 (future), a 2030-01-07 start (a forecast).
{
    const C = await import("../src/core.mjs");
    const { parseDue, dueLabel } = C;
    const k = newStore("promises.db");
    const mk = (id, key) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles: [] }), via: "cli" });
    const own = mk("80", "pown"), bob = mk("81", "pbob"), carl = mk("82", "pcarl");
    // ── parseDue: every form of the "Parsing <when>" table (the plan zone is Europe/Moscow, +03:00 all year) ──
    assert.deepEqual(parseDue("2026-12-15 18:00"), { due: "2026-12-15T18:00:00+03:00", due_tz: "Europe/Moscow" }, "parseDue: a wall time in the plan zone");
    assert.deepEqual(parseDue("2026-12-15 18:00 America/New_York"), { due: "2026-12-15T18:00:00-05:00", due_tz: "America/New_York" }, "parseDue: a wall time in a named zone");
    assert.equal(Date.parse(parseDue("2026-12-15T18:00Z").due), Date.parse("2026-12-15T18:00Z"), "parseDue: an exact moment (Z) is the same instant");
    assert.equal(parseDue("2026-12-15T18:00Z").due_tz, "Europe/Moscow", "parseDue: an exact moment is shown in the plan zone");
    assert.equal(parseDue("2026-12-15T18:00+03:00").due, "2026-12-15T18:00:00+03:00", "parseDue: an exact moment with an offset");
    assert.throws(() => parseDue("1999-12-15T18:00Z"), (e) => e.code === "invalid", "parseDue: an exact moment before 2000 is refused like the other forms");
    assert.deepEqual(parseDue("2026-12-15"), { due: "2026-12-15T23:59:00+03:00", due_tz: "Europe/Moscow" }, "parseDue: a bare day is its end (23:59)");
    assert.equal(parseDue("none"), null, "parseDue: none withdraws"); assert.equal(parseDue(" NONE "), null, "parseDue: none is case- and space-insensitive");
    // DST: the offset is taken at the moment (America/New_York: EST −05:00 in January, EDT −04:00 in July, the fall-back day)
    assert.equal(parseDue("2026-01-15 12:00 America/New_York").due, "2026-01-15T12:00:00-05:00", "parseDue: EST in January");
    assert.equal(parseDue("2026-07-15 12:00 America/New_York").due, "2026-07-15T12:00:00-04:00", "parseDue: EDT in July");
    // the fall-back day: 01:30 happens twice — the two-step correction settles on the first pass (EDT) deterministically;
    // 03:30 happens once, after the clocks went back (EST)
    assert.equal(parseDue("2026-11-01 01:30 America/New_York").due, "2026-11-01T01:30:00-04:00", "parseDue: the ambiguous fall-back hour takes the first pass (EDT)");
    assert.equal(parseDue("2026-11-01 03:30 America/New_York").due, "2026-11-01T03:30:00-05:00", "parseDue: after the fall-back the offset is EST");
    // refusals: garbage, an unknown zone, a day that does not exist, a moment before 2000 — an Error of code "invalid"
    for (const bad of ["tomorrow", "", "  ", "2026-13-45 10:00", "2026-02-30 10:00", "1999-12-15 18:00", "2026-12-15 18:00 Mars/Olympus", "2026-12-15T18:00", "2026-12-15 99:99"]) {
        assert.throws(() => parseDue(bad), (e) => e.code === "invalid", `parseDue refuses «${bad}»`);
    }
    // dueLabel: "dd.mm HH:MM <zone name>" — the short name from Intl, "UTC+3" style when there is none
    assert.match(dueLabel("2026-12-15T18:00:00+03:00", "Europe/Moscow"), /^15\.12 18:00 (GMT\+3|MSK)$/, "dueLabel: the day, the time and the zone name");
    assert.equal(dueLabel("2026-07-15T12:00:00-04:00", "America/New_York"), "15.07 12:00 EDT", "dueLabel: EDT in July");
    assert.match(dueLabel("2026-12-15T18:00:00+03:00"), /^15\.12 18:00 /, "dueLabel: the plan zone by default");
    // ── promiseSet / promiseOf / promiseHistory: the plan, the stage, the question ──
    C.initPlan(k, own, { name: "pm", title: "Promises" });
    C.upsertTrack(k, own, "pm", { key: "T", title: "T" });
    C.addItem(k, own, "pm", { key: "a", track: "T", title: "A", dur: 1 });
    const r1 = C.promiseSet(k, own, "pm", { hours: 6, due: "2030-01-10 18:00", why: "committed" });
    assert.deepEqual([r1.hours, r1.due, r1.due_tz], [6, "2030-01-10T18:00:00+03:00", "Europe/Moscow"], "promiseSet: the answer carries the stored values");
    const po = C.promiseOf(k, own, "pm");
    assert.deepEqual([po.hours, po.due, po.due_tz], [6, "2030-01-10T18:00:00+03:00", "Europe/Moscow"], "promiseOf: the plan's current promise");
    assert.match(String(po.by), /^10\.01 18:00 /, "promiseOf: the label of the moment");
    C.promiseSet(k, own, "pm", { hours: 8, why: "more work" });
    const po2 = C.promiseOf(k, own, "pm");
    assert.deepEqual([po2.hours, po2.due], [8, "2030-01-10T18:00:00+03:00"], "promiseSet: a field not given keeps its value (the due carries over)");
    C.promiseSet(k, own, "pm", { due: "none", why: "no deadline" });
    const po3 = C.promiseOf(k, own, "pm");
    assert.deepEqual([po3.hours, po3.due], [8, null], "promiseSet: due none withdraws the due, the hours stay");
    const w = C.promiseSet(k, own, "pm", { hours: null, why: "nothing promised" });
    assert.equal(w.withdrawn, true, "promiseSet: both fields empty withdraw the promise");
    assert.equal(C.promiseOf(k, own, "pm"), null, "promiseOf: a withdrawn promise is null");
    // why is required; the hours bounds; the hours are not for a question; one target at a time
    assert.throws(() => C.promiseSet(k, own, "pm", { hours: 1 }), code("invalid"), "promiseSet: why is required");
    assert.throws(() => C.promiseSet(k, own, "pm", { hours: 1, why: "" }), code("invalid"), "promiseSet: an empty why is refused");
    for (const h of [0, -1, 10001, "6", NaN]) assert.throws(() => C.promiseSet(k, own, "pm", { hours: h, why: "x" }), code("invalid"), `promiseSet: hours ${h} is refused`);
    assert.equal(C.promiseSet(k, own, "pm", { hours: 10000, why: "the bound" }).hours, 10000, "promiseSet: 10000 is the bound, kept");
    C.promiseSet(k, own, "pm", { hours: null, due: "none", why: "again withdrawn" });
    C.promiseSet(k, own, "pm", { key: "a", hours: 3, due: "2030-02-01 12:00", why: "stage promise" });
    assert.deepEqual([C.promiseOf(k, own, "pm", { key: "a" }).hours, C.promiseOf(k, own, "pm", { key: "a" }).due], [3, "2030-02-01T12:00:00+03:00"], "promiseSet/promiseOf: a stage by key");
    assert.deepEqual(C.planView(k, own, "pm").hours, { open: 3, all: 3 }, "plan view: hours are the sum over the stages that have them (a number, not a string)");
    const qA = C.askQuestion(k, carl, "pm", { text: "who decides?", items: ["a"] });
    C.promiseSet(k, own, "pm", { question: `Q-${qA.n}`, due: "2030-03-01 18:00", why: "decide by then" });
    assert.equal(C.promiseOf(k, own, "pm", { question: qA.uid }).due, "2030-03-01T18:00:00+03:00", "promiseSet/promiseOf: a question by its uid");
    assert.equal(C.promiseOf(k, own, "pm", { question: `Q-${qA.n}` }).due, "2030-03-01T18:00:00+03:00", "promiseOf: a question by its id Q-<n>");
    assert.throws(() => C.promiseSet(k, own, "pm", { question: qA.uid, hours: 2, why: "x" }), code("invalid"), "a question has no hours");
    assert.throws(() => C.promiseSet(k, own, "pm", { key: "a", question: qA.uid, why: "x" }), code("invalid"), "two targets at once are refused");
    assert.throws(() => C.promiseSet(k, own, "pm", { question: "Q-99", why: "x" }), code("not_found"), "an unknown question");
    // the history: every record, oldest first, with the author of each
    C.promiseSet(k, own, "pm", { key: "a", due: "2030-02-05 12:00", why: "moved" });
    const h = C.promiseHistory(k, own, "pm", { key: "a" });
    assert.deepEqual(h.map((r) => r.why), ["stage promise", "moved"], "promiseHistory: every record of the target, oldest first");
    assert.deepEqual([h[0].hours, h[0].due, h[1].hours, h[1].due], [3, "2030-02-01T12:00:00+03:00", 3, "2030-02-05T12:00:00+03:00"], "promiseHistory: the fields of each record (the hours carry over)");
    assert.deepEqual([h[0].author.actor.key, h[0].author.via], ["pown", "cli"], "promiseHistory: the author of each record");
    // the right: the structure right for a plan or a stage; for a question its author, its addressee or the plan owner
    assert.throws(() => C.promiseSet(k, bob, "pm", { hours: 1, why: "x" }), code("forbidden"), "a stranger does not promise the plan");
    assert.throws(() => C.promiseSet(k, bob, "pm", { key: "a", why: "x" }), code("forbidden"), "a stranger does not promise a stage");
    assert.throws(() => C.promiseSet(k, bob, "pm", { question: qA.uid, why: "x" }), code("forbidden"), "a stranger of the question does not promise it");
    assert.equal(C.promiseSet(k, carl, "pm", { question: qA.uid, due: "2030-03-02 18:00", why: "the asker moves it" }).due, "2030-03-02T18:00:00+03:00", "the question's author promises it");
    assert.equal(C.promiseOf(k, own, "pm", { question: qA.uid }).due, "2030-03-02T18:00:00+03:00", "the plan owner (the addressee) sees the asker's record");
    // ── --hours / --due at creation (init, add, ask): the promise with why "set at creation" ──
    C.initPlan(k, own, { name: "pc", title: "Created", hours: 40, due: "2030-06-01 18:00" });
    const hc = C.promiseHistory(k, own, "pc");
    assert.deepEqual([hc.length, hc[0].hours, hc[0].due, hc[0].why, hc[0].author.actor.key], [1, 40, "2030-06-01T18:00:00+03:00", "set at creation", "pown"], "init: --hours/--due write the promise");
    C.upsertTrack(k, own, "pc", { key: "T", title: "T" });
    C.addItem(k, own, "pc", { key: "x", track: "T", title: "X", dur: 1, hours: 5, due: "2030-05-01 12:00" });
    assert.deepEqual([C.promiseOf(k, own, "pc", { key: "x" }).hours, C.promiseHistory(k, own, "pc", { key: "x" })[0].why], [5, "set at creation"], "add: --hours/--due write the stage's promise");
    const qC = C.askQuestion(k, own, "pc", { text: "when?", due: "2030-07-01 12:00" });
    assert.equal(C.promiseOf(k, own, "pc", { question: qC.uid }).due, "2030-07-01T12:00:00+03:00", "ask: --due writes the question's promise");
    assert.equal(C.promiseOf(k, own, "pc", { question: qC.uid }).hours, null, "ask: a question has no hours");
    // a bad --due or --hours at creation: refused, nothing is written
    assert.throws(() => C.addItem(k, own, "pc", { key: "y", track: "T", title: "Y", dur: 1, due: "sometime" }), code("invalid"), "add: a bad --due is refused");
    assert.throws(() => C.addItem(k, own, "pc", { key: "z", track: "T", title: "Z", dur: 1, hours: 0 }), code("invalid"), "add: hours 0 is refused");
    assert.throws(() => C.initPlan(k, own, { name: "pc2", title: "C2", hours: -1 }), code("invalid"), "init: hours -1 is refused");
    assert.equal(k.db.prepare("select count(*) n from promises where plan_uid in (select uid from plans where name = 'pc2')").get().n, 0, "a refused creation writes no promise");
    assert.equal(k.db.prepare("select count(*) n from items where plan = 'pc' and key in ('y','z')").get().n, 0, "a refused add writes no stage");
    // ── the view: a stage carries promise and promiseLate; the plan carries promise and the hours sums ──
    C.initPlan(k, own, { name: "pv", title: "View" });
    C.upsertTrack(k, own, "pv", { key: "T", title: "T" });
    C.addItem(k, own, "pv", { key: "f", track: "T", title: "F", dur: 3 });
    C.addItem(k, own, "pv", { key: "d", track: "T", title: "D", dur: 1 });
    C.addEvent(k, own, "pv", "f", { ev: "start", at: "2030-01-07" }); // a fixed future start: the forecast end is a working day of 2030-01
    C.addEvent(k, own, "pv", "d", { ev: "start" });
    C.addEvent(k, own, "pv", "d", { ev: "done", effect: "ok" });
    C.promiseSet(k, own, "pv", { key: "f", hours: 9, due: "2030-01-07 18:00", why: "promised" });
    C.promiseSet(k, own, "pv", { key: "d", hours: 4, due: "2020-01-02 18:00", why: "long passed" });
    C.promiseSet(k, own, "pv", { hours: 20, due: "2030-01-07 18:00", why: "plan promise" });
    const pv = C.planView(k, own, "pv");
    const itF = pv.items.find((i) => i.key === "f"), itD = pv.items.find((i) => i.key === "d");
    assert.deepEqual([itF.promise.hours, itF.promise.due], [9, "2030-01-07T18:00:00+03:00"], "view: the stage carries its promise");
    assert.equal(itF.promiseLate, "forecast", "view: the forecast end is later than the promised day → forecast");
    assert.equal(itD.promiseLate, undefined, "view: a done stage keeps its promise, its lateness is history");
    assert.deepEqual([pv.promise.hours, pv.promise.due], [20, "2030-01-07T18:00:00+03:00"], "plan view: the plan carries its promise");
    assert.deepEqual(pv.hours, { open: 9, all: 13 }, "plan view: the hours sums — open (not-done) and all stages that have hours");
    // hours never move the forecast: the same stage with and without a promise ends on the same day
    C.initPlan(k, own, { name: "pf1", title: "F1" }); C.upsertTrack(k, own, "pf1", { key: "T", title: "T" });
    C.addItem(k, own, "pf1", { key: "a", track: "T", title: "A", dur: 2 });
    C.addEvent(k, own, "pf1", "a", { ev: "start", at: "2030-01-07" });
    C.initPlan(k, own, { name: "pf2", title: "F2" }); C.upsertTrack(k, own, "pf2", { key: "T", title: "T" });
    C.addItem(k, own, "pf2", { key: "a", track: "T", title: "A", dur: 2, hours: 500, due: "2030-01-01 12:00" });
    C.addEvent(k, own, "pf2", "a", { ev: "start", at: "2030-01-07" });
    assert.equal(C.rows(k, own, "pf1").rows[0].end, C.rows(k, own, "pf2").rows[0].end, "hours never move the forecast");
    // ── hanging rules 1–4 (design "Hanging rows") ──
    C.initPlan(k, own, { name: "ph", title: "Hang" });
    C.upsertTrack(k, own, "ph", { key: "T", title: "T" });
    C.addItem(k, own, "ph", { key: "a", track: "T", title: "A", dur: 1 });
    C.addItem(k, own, "ph", { key: "f", track: "T", title: "F", dur: 3 });
    C.addItem(k, own, "ph", { key: "g", track: "T", title: "G", dur: 1 });
    C.addItem(k, own, "ph", { key: "h", track: "T", title: "H", dur: 1 });
    C.addEvent(k, own, "ph", "f", { ev: "start", at: "2030-01-07" });
    // rule 1: a promise passed, the stage not done → late since the promised day
    C.promiseSet(k, own, "ph", { key: "a", due: "2020-06-01 12:00", why: "late promise" });
    let hr = C.hangingView(k, own).rows.find((r) => r.plan === "ph" && r.key === "a");
    assert.equal(hr.kind, "late", "rule 1: a passed promise hangs");
    assert.equal(hr.since, "2020-06-01", "rule 1: since the promised day");
    assert.ok(hr.why.startsWith("promised 01.06 12:00 ") && hr.why.endsWith(", not done"), `rule 1: the why — ${hr.why}`);
    assert.deepEqual([hr.promise.due, hr.promise.hours, hr.promise.due_tz], ["2020-06-01T12:00:00+03:00", null, "Europe/Moscow"], "rule 1: the promise is on the row");
    // a withdrawal: the promise is gone, the row with it
    C.promiseSet(k, own, "ph", { key: "a", due: "none", why: "withdrawn" });
    assert.equal(C.hangingView(k, own).rows.some((r) => r.plan === "ph" && r.key === "a" && r.promise), false, "a withdrawn promise gives no late row");
    // rule 2: the forecast end is later than the promised day (a fixed future start: 2030-01-07, dur 3)
    C.promiseSet(k, own, "ph", { key: "f", due: "2030-01-07 18:00", why: "promised early" });
    hr = C.hangingView(k, own).rows.find((r) => r.plan === "ph" && r.key === "f");
    assert.equal(hr.kind, "late", "rule 2: the forecast is later than the promise → late");
    assert.equal(hr.since, C.todayTz(), "rule 2: since today");
    assert.ok(hr.why.startsWith("forecast ") && hr.why.includes(", promised 07.01 18:00 "), `rule 2: the why — ${hr.why}`);
    // rule 3: the plan's promise against the latest forecast end of its not-done stages — one plan-level row
    C.promiseSet(k, own, "ph", { due: "2030-01-07 18:00", why: "plan promise" });
    let p3 = C.hangingView(k, own).rows.filter((r) => r.plan === "ph" && r.key == null && r.planLevel);
    assert.equal(p3.length, 1, "rule 3: one plan-level row");
    assert.equal(p3[0].kind, "late", "rule 3: kind late");
    assert.ok(p3[0].why.startsWith("plan forecast ") && p3[0].why.includes(", promised 07.01 18:00 "), `rule 3: the why — ${p3[0].why}`);
    C.promiseSet(k, own, "ph", { due: "2020-01-05 12:00", why: "plan promise passed" });
    p3 = C.hangingView(k, own).rows.filter((r) => r.plan === "ph" && r.key == null && r.planLevel);
    assert.equal(p3.length, 1, "rule 3 passed: one plan-level row");
    assert.ok(p3[0].why.startsWith("plan promised 05.01 12:00 ") && p3[0].why.endsWith(", not done"), `rule 3 passed: the why — ${p3[0].why}`);
    assert.equal(p3[0].since, "2020-01-05", "rule 3 passed: since the promised day");
    // rule 4: an open question with due < now — its owner row is overdue, the why is prefixed with the decide-by moment
    const q4 = C.askQuestion(k, own, "ph", { text: "decide now", items: ["a"], due: "2020-06-02 12:00" });
    hr = C.hangingView(k, own).rows.find((r) => r.plan === "ph" && r.kind === "owner" && (r.questions ?? []).includes(q4.id));
    assert.equal(hr.overdue, true, "rule 4: the owner row is overdue");
    assert.ok(hr.why.startsWith("decide by 02.06 12:00 — overdue"), `rule 4: the why — ${hr.why}`);
    // a plan question without a stage: the same on its own row; a future due is not overdue
    const q5 = C.askQuestion(k, own, "ph", { text: "plan level", due: "2020-06-03 12:00" });
    hr = C.hangingView(k, own).rows.find((r) => r.plan === "ph" && r.question === q5.id);
    assert.equal(hr.overdue, true, "rule 4: a plan question's row is overdue");
    assert.ok(hr.why.startsWith("decide by 03.06 12:00 — overdue"), `rule 4 plan: the why — ${hr.why}`);
    const q6 = C.askQuestion(k, own, "ph", { text: "later", due: "2030-06-03 12:00" });
    hr = C.hangingView(k, own).rows.find((r) => r.plan === "ph" && r.question === q6.id);
    assert.equal(hr?.overdue ?? false, false, "rule 4: a future due is not overdue");
    // a parked stage: only rule 1 (a promise passed) applies
    C.promiseSet(k, own, "ph", { key: "g", due: "2020-01-02 18:00", why: "parked, promise passed" });
    C.promiseSet(k, own, "ph", { key: "h", due: "2030-01-07 18:00", why: "parked, promise future" });
    C.park(k, own, "ph", { key: "g", why: "waiting for hardware" });
    C.park(k, own, "ph", { key: "h", why: "waiting for hardware" });
    const parked = C.hangingView(k, own).rows.filter((r) => r.plan === "ph" && (r.key === "g" || r.key === "h"));
    assert.deepEqual(parked.map((r) => r.key), ["g"], "a parked stage: only rule 1 — the passed promise hangs, the future one does not");
    assert.ok(parked[0].parked, "the row says the stage is parked");
    assert.ok(parked[0].why.startsWith("promised 02.01 18:00 "), `parked rule 1: the why — ${parked[0].why}`);
    // "For me": the plan-level row is shown to the plan owner and co-owners only
    const mvOwn = C.meView(k, own), mvBob = C.meView(k, bob);
    assert.ok(mvOwn.stages.some((r) => r.plan === "ph" && r.planLevel), "For me: the owner sees the plan-level promise row");
    assert.ok(!mvBob.stages.some((r) => r.plan === "ph" && r.planLevel), "For me: a stranger does not see it");
    // the journal is append-only: an update and a delete of a promise are refused
    const pu = k.db.prepare("select uid from promises limit 1").get().uid;
    assert.throws(() => k.db.prepare("update promises set why = 'x' where uid = ?").run(pu), /journal is append-only/, "promises: update is refused");
    assert.throws(() => k.db.prepare("delete from promises where uid = ?").run(pu), /journal is append-only/, "promises: delete is refused");
    k.db.close();
}
// promises in a transfer (009): export carries the whole journal, import replays it by uid (a repeat is ignored, the authorship as
// recorded), sync carries the new rows by the cursor w and the mirror loads them. The round trip: export → import into a new base
// → the same current promises and history. A promise of a target not in the incoming structure is dropped, not an error
{
    const C = await import("../src/core.mjs");
    const k = newStore("pmrt.db");
    const own = { actor: withActor(k, { id: "70", email: "prt@x.ru", name: "prter", roles: [] }), via: "cli" };
    C.initPlan(k, own, { name: "rt", title: "Round trip" });
    C.upsertTrack(k, own, "rt", { key: "T", title: "T" });
    C.addItem(k, own, "rt", { key: "a", track: "T", title: "A", dur: 1 });
    C.promiseSet(k, own, "rt", { hours: 6, due: "2030-01-10 18:00", why: "plan promise" });
    C.promiseSet(k, own, "rt", { hours: 8, why: "more work" }); // the due carries over: two records of the plan
    C.promiseSet(k, own, "rt", { key: "a", hours: 3, due: "2030-02-01 12:00", why: "stage promise" });
    const q = C.askQuestion(k, own, "rt", { text: "when?", items: ["a"] });
    C.promiseSet(k, own, "rt", { question: q.uid, due: "2030-03-01 18:00", why: "decide by then" });
    // export carries the whole journal: every row as it was recorded, with its uid and authorship
    const x = C.exportPlan(k, own, "rt", { logs: true });
    assert.equal(x.promises.length, 4, "export: the promises journal of the plan");
    assert.deepEqual(Object.keys(x.promises[0]).sort(), ["actor_agent", "actor_user_id", "due", "due_tz", "hours", "recorded_at", "target_type", "target_uid", "uid", "via", "why"].sort(), "export: every row field");
    assert.deepEqual(x.promises.map((r) => r.target_type), ["plan", "plan", "stage", "question"], "export: the journal in the order it was written");
    // import replays into a new base: the same current promises and history, the targets remapped (the question keeps its uid)
    const k2 = newStore("pmrt-import.db");
    const body = { name: "rt2", plan: x, questions: x.questions ?? [], question_events: x.question_events ?? [], promises: x.promises };
    const r = C.importPlan(k2, local, body);
    assert.equal(r.promises, 4, "import: the promises count in the answer");
    assert.deepEqual(C.promiseOf(k2, local, "rt2"), C.promiseOf(k, own, "rt"), "import: the plan's current promise is the same");
    assert.deepEqual(C.promiseOf(k2, local, "rt2", { key: "a" }), C.promiseOf(k, own, "rt", { key: "a" }), "import: the stage's current promise is the same");
    assert.deepEqual(C.promiseOf(k2, local, "rt2", { question: q.uid }), C.promiseOf(k, own, "rt", { question: q.uid }), "import: the question's current promise is the same");
    const hist = (st, nm, t) => C.promiseHistory(st, local, nm, t).map((h) => [h.why, h.hours, h.due, h.due_tz, h.recorded_at]);
    assert.deepEqual(hist(k2, "rt2", { key: "a" }), hist(k, "rt", { key: "a" }), "import: the stage's history is the same");
    assert.deepEqual(hist(k2, "rt2", {}), hist(k, "rt", {}), "import: the plan's history is the same");
    // a second import of the same journal (another name): the uids are taken, the rows get fresh ones — no duplicates inside a plan
    C.importPlan(k2, local, { ...body, name: "rt3" });
    assert.equal(k2.db.prepare("select count(*) n from promises").get().n, 8, "import: a repeated import does not duplicate the journal");
    // a promise of a target not in the journal is simply not there: the others are written
    C.importPlan(k2, local, { ...body, name: "rt4", promises: x.promises.filter((p, i) => i !== 2) });
    assert.equal(k2.db.prepare("select count(*) n from promises where plan_uid = (select uid from plans where name = 'rt4')").get().n, 3, "import: the missing target's promise is not written, the others are");
    // ── sync and the mirror: the cursor w carries the new rows, the mirror loads them ──
    const mir = newStore("pmrt-mir.db");
    const fs = async (c) => C.syncPlan(k, own, "rt", c);
    await C.createMirror(mir, "rt", "http://srv", fs);
    assert.equal(mir.db.prepare("select count(*) n from promises").get().n, 4, "mirror: the journal is loaded on create");
    assert.deepEqual(C.promiseOf(mir, local, "rt", { key: "a" }), C.promiseOf(k, own, "rt", { key: "a" }), "mirror: the copy's stage promise is the server's");
    C.promiseSet(k, own, "rt", { key: "a", hours: 5, why: "moved" }); // a new row on the server
    await C.refreshMirror(mir, "rt", fs);
    assert.equal(mir.db.prepare("select count(*) n from promises").get().n, 5, "mirror: the new row comes by sync");
    assert.equal(C.promiseOf(mir, local, "rt", { key: "a" }).hours, 5, "mirror: the copy's current promise is the new one");
    // the cursor w: only the rows after it
    const sy = C.syncPlan(k, own, "rt", { w: 0 });
    assert.equal(sy.promises.length, 5, "sync: after w=0 the whole journal");
    assert.ok(sy.max.w >= 1 && sy.cursor.w === sy.max.w, "sync: max and cursor carry w");
    assert.equal(C.syncPlan(k, own, "rt", { w: sy.max.w }).promises.length, 0, "sync: nothing new after the cursor");
    k.db.close(); k2.db.close(); mir.db.close();
}
// acceptance (010): a stage that names a check reports instead of closing; its checker accepts (a done with the evidence) or rejects (back to work).
// The dates: today for the reports (the fold compares the day of the done with the day the check was set, check_set_at) and 2020-01-02 for a close
// recorded before the check was named. The columns of migration 010 are items.check_kind, items.checker, items.checker_uid, items.check_set_at.
{
    const C = await import("../src/core.mjs");
    const k = newStore("accept.db");
    const mk = (id, key, roles = []) => ({ actor: withActor(k, { id, email: `${key}@x.ru`, name: key, roles }), via: "cli" });
    const own = mk("90", "aown"), chk = mk("91", "achk"), wrk = mk("92", "awrk"), bob = mk("93", "abob"), adm = mk("94", "aadm", ["admin"]);
    const T = C.todayTz();
    C.initPlan(k, own, { name: "ac", title: "Acceptance" });
    C.upsertTrack(k, own, "ac", { key: "T", title: "T" });
    // ── the structure: --check / --checker at creation, by set, cleared by none; exported in --structure and read back by import ──
    C.addItem(k, own, "ac", { key: "a", track: "T", title: "A", dur: 1, check: "mr", checker: "achk", who: "awrk" });
    C.addItem(k, own, "ac", { key: "b", track: "T", title: "B", dur: 1, waits: ["a"] });
    let ia = C.planView(k, own, "ac").items.find((i) => i.key === "a");
    assert.deepEqual([ia.check, ia.checker], ["mr", "achk"], "add: --check and --checker are on the stage");
    assert.equal(C.planView(k, own, "ac").items.find((i) => i.key === "b").check ?? null, null, "a stage without --check names no check");
    C.patchItem(k, own, "ac", "b", { check: "protocol", checker: "achk" });
    let ib = C.planView(k, own, "ac").items.find((i) => i.key === "b");
    assert.deepEqual([ib.check, ib.checker], ["protocol", "achk"], "set: --check and --checker change the stage");
    assert.throws(() => C.patchItem(k, own, "ac", "b", { check: "mail" }), code("invalid"), "set: a kind the design does not name is refused");
    C.patchItem(k, own, "ac", "b", { check: null });
    ib = C.planView(k, own, "ac").items.find((i) => i.key === "b");
    assert.equal(ib.check ?? null, null, "set: --check none clears the kind");
    assert.equal(ib.checker ?? null, null, "set: a cleared check clears the checker with it");
    C.patchItem(k, own, "ac", "b", { check: "schema", checker: "achk" });
    C.patchItem(k, own, "ac", "b", { checker: null });
    ib = C.planView(k, own, "ac").items.find((i) => i.key === "b");
    assert.deepEqual([ib.check, ib.checker ?? null], ["schema", null], "set: --checker none leaves the kind");
    C.patchItem(k, own, "ac", "b", { check: null, checker: null });
    const ex = C.exportPlan(k, own, "ac", { structure: true });
    const ea = ex.items.find((i) => i.key === "a");
    assert.deepEqual([ea.check, ea.checker], ["mr", "achk"], "export: --structure carries the check and the checker");
    assert.match(ea.checker_uid, C.UUID_RE, "export: the checker's uid goes with it, like the assignee's");
    // read back by import: a structure of another base keeps them (the uids of this base are dropped, the keys are kept)
    const k2 = newStore("accept2.db");
    C.initPlan(k2, local, { name: "ac2", title: "A2" });
    C.upsertTrack(k2, local, "ac2", { key: "T", title: "T" });
    withActor(k2, { id: "91", email: "achk@x.ru", name: "achk", roles: [] }); withActor(k2, { id: "92", email: "awrk@x.ru", name: "awrk", roles: [] });
    const drop = ({ uid, track_uid, who_uid, checker_uid, agent_uid, waits_uid, waits_unavailable, ...rest }) => rest;
    C.applyStructure(k2, local, "ac2", { structure: { title: "A2", tracks: ex.tracks.map(drop), items: ex.items.filter((i) => i.key === "a").map(drop) }, dry: false });
    const ia2 = C.planView(k2, local, "ac2").items.find((i) => i.key === "a");
    assert.deepEqual([ia2.check, ia2.checker], ["mr", "achk"], "import: the check and the checker come back");
    k2.db.close();
    // ── the fold: done reports, accept closes with the evidence, reject sends it back to work ──
    C.addEvent(k, wrk, "ac", "a", { ev: "done", effect: "the MR is open", at: T });
    ia = C.planView(k, own, "ac").items.find((i) => i.key === "a");
    assert.equal(ia.status, "reported", "done on a stage that names a check reports: it waits for a check, it does not close");
    assert.equal(ia.reportedAt, T, "the day of the report is on the stage");
    assert.equal(C.rows(k, own, "ac").rows.find((r) => r.key === "a").end, T, "a reported stage ends on the day of its report — the same end as a closed stage");
    assert.ok(C.rows(k, own, "ac").rows.find((r) => r.key === "b").start, "the stage waiting for a reported one is not held: it has dates");
    C.addEvent(k, chk, "ac", "a", { ev: "accept", effect: "merged: repo!12", at: T });
    ia = C.planView(k, own, "ac").items.find((i) => i.key === "a");
    assert.equal(ia.status, "done", "accept closes the report");
    assert.deepEqual([ia.verified.evidence, ia.verified.by], ["merged: repo!12", "91"], "the evidence and the one who accepted are on the stage");
    C.addItem(k, own, "ac", { key: "c", track: "T", title: "C", dur: 1, check: "protocol", checker: "achk", who: "awrk" });
    C.addEvent(k, wrk, "ac", "c", { ev: "done", effect: "the draft protocol", at: T });
    C.addEvent(k, chk, "ac", "c", { ev: "reject", why: "the protocol is not the one we agreed", at: T });
    let ic = C.planView(k, own, "ac").items.find((i) => i.key === "c");
    assert.equal(ic.status, "progress", "reject sends the report back to work");
    assert.equal(ic.rejected.why, "the protocol is not the one we agreed", "the reason of the rejection is on the stage");
    C.addEvent(k, wrk, "ac", "c", { ev: "done", effect: "the protocol, fixed", at: T });
    assert.equal(C.planView(k, own, "ac").items.find((i) => i.key === "c").status, "reported", "a new done reports again");
    // ── refusals: a stage that does not name a check, a report that does not wait, the shape of the two events ──
    C.addItem(k, own, "ac", { key: "d", track: "T", title: "D", dur: 1 });
    assert.throws(() => C.addEvent(k, chk, "ac", "d", { ev: "accept", effect: "x", at: T }), code("conflict"), "accept on a stage without a check is a conflict: the stage does not name a check");
    assert.throws(() => C.addEvent(k, chk, "ac", "d", { ev: "reject", why: "x", at: T }), code("conflict"), "reject on a stage without a check is a conflict");
    C.addItem(k, own, "ac", { key: "e", track: "T", title: "E", dur: 1, check: "decision", checker: "achk" });
    assert.throws(() => C.addEvent(k, chk, "ac", "e", { ev: "accept", effect: "x", at: T }), code("conflict"), "accept without a done is a conflict");
    assert.throws(() => C.addEvent(k, chk, "ac", "e", { ev: "reject", why: "x", at: T }), code("conflict"), "reject without a done is a conflict");
    assert.throws(() => C.addEvent(k, chk, "ac", "e", { ev: "accept", at: T }), code("invalid"), "accept: the evidence is required");
    assert.throws(() => C.addEvent(k, chk, "ac", "e", { ev: "accept", effect: "x".repeat(2001), at: T }), code("invalid"), "accept: the evidence is no longer than 2000 characters");
    assert.throws(() => C.addEvent(k, chk, "ac", "e", { ev: "reject", at: T }), code("invalid"), "reject: why is required");
    assert.equal(eventShape(null, { key: "e", ev: "accept", effect: "x".repeat(2000) }).effect.length, 2000, "accept: 2000 characters is the bound, kept");
    // ── the right: the checker, else the plan owner; never the assignee or its agent; an admin always ──
    C.addEvent(k, wrk, "ac", "e", { ev: "done", effect: "the decision", at: T });
    assert.throws(() => C.addEvent(k, wrk, "ac", "e", { ev: "accept", effect: "x", at: T }), code("forbidden"), "the assignee does not accept its own report");
    assert.throws(() => C.addEvent(k, withAgent(k, { ...wrk }, "bot"), "ac", "e", { ev: "accept", effect: "x", at: T }), code("forbidden"), "an agent of the assignee does not accept it");
    assert.throws(() => C.addEvent(k, bob, "ac", "e", { ev: "accept", effect: "x", at: T }), code("forbidden"), "a stranger does not accept a report of a stage with a checker");
    assert.equal(C.addEvent(k, chk, "ac", "e", { ev: "accept", effect: "the decision is taken", at: T }).ev, "accept", "the checker accepts");
    C.addItem(k, own, "ac", { key: "f", track: "T", title: "F", dur: 1, check: "research", who: "awrk" });
    C.addEvent(k, wrk, "ac", "f", { ev: "done", effect: "the research", at: T });
    assert.throws(() => C.addEvent(k, bob, "ac", "f", { ev: "accept", effect: "x", at: T }), code("forbidden"), "a stranger does not accept a report of a stage without a checker");
    assert.equal(C.addEvent(k, own, "ac", "f", { ev: "accept", effect: "the research is accepted", at: T }).ev, "accept", "without a checker the plan owner accepts");
    C.addItem(k, own, "ac", { key: "g", track: "T", title: "G", dur: 1, check: "schema", checker: "achk", who: "awrk" });
    C.addEvent(k, wrk, "ac", "g", { ev: "done", effect: "the schema", at: T });
    assert.equal(C.addEvent(k, adm, "ac", "g", { ev: "accept", effect: "the schema is accepted", at: T }).ev, "accept", "an admin accepts whatever the checker is");
    // ── what does not change: a stage without a check closes as before; a close recorded before the check was set stays a close ──
    C.addEvent(k, wrk, "ac", "d", { ev: "done", effect: "the work", at: T });
    assert.equal(C.planView(k, own, "ac").items.find((i) => i.key === "d").status, "done", "a stage without a check closes as before");
    C.addItem(k, own, "ac", { key: "h", track: "T", title: "H", dur: 1 });
    C.addEvent(k, wrk, "ac", "h", { ev: "done", effect: "the work", at: "2020-01-02" });
    C.patchItem(k, own, "ac", "h", { check: "mr", checker: "achk" });
    assert.equal(C.planView(k, own, "ac").items.find((i) => i.key === "h").status, "done", "a stage closed before the check was set stays closed");
    // ── hanging and reports: a reported stage waits for a check, its report is listed apart from the done ones ──
    C.initPlan(k, own, { name: "ah", title: "Reports" });
    C.upsertTrack(k, own, "ah", { key: "T", title: "T" });
    C.addItem(k, own, "ah", { key: "r", track: "T", title: "R", dur: 1, check: "mr", checker: "achk", who: "awrk" });
    C.addEvent(k, wrk, "ah", "r", { ev: "done", effect: "the MR", at: T });
    const hr = C.hangingView(k, chk).rows.find((r) => r.plan === "ah" && r.key === "r");
    assert.equal(hr.kind, "check", "hanging: a reported stage has a row of kind check");
    assert.equal(hr.since, T, "hanging: since the report");
    assert.ok(hr.why.startsWith(`reported ${T.slice(8, 10)}.${T.slice(5, 7)}, waits for a check by achk`), `hanging: the why — ${hr.why}`);
    assert.deepEqual(hr.to.map((t) => t.name), ["achk"], "hanging: the row is addressed to the checker");
    assert.ok(C.meView(k, chk).stages.some((r) => r.plan === "ah" && r.key === "r"), "For me: the checker sees the row");
    assert.ok(!C.meView(k, wrk).stages.some((r) => r.plan === "ah" && r.key === "r"), "For me: the assignee does not");
    assert.ok(!C.meView(k, bob).stages.some((r) => r.plan === "ah" && r.key === "r"), "For me: a stranger does not");
    C.addItem(k, own, "ah", { key: "s", track: "T", title: "S", dur: 1, check: "decision", who: "awrk" });
    C.addEvent(k, wrk, "ah", "s", { ev: "done", effect: "the decision", at: T });
    const sr = C.hangingView(k, own).rows.find((r) => r.plan === "ah" && r.key === "s");
    assert.equal(sr.kind, "check", "hanging: a report without a checker also waits");
    assert.ok(sr.why.endsWith("waits for a check by plan owner"), `hanging: the why — ${sr.why}`);
    assert.deepEqual(sr.to.map((t) => t.name), ["plan owner"], "hanging: the row is addressed to the plan owner");
    const rep = C.reportView(k, own, { from: T, to: T, plan: "ah" });
    assert.deepEqual(rep.reported.map((r) => r.key).sort(), ["r", "s"], "report: the reported stages are listed apart from the done ones");
    assert.deepEqual(rep.done, [], "report: a reported stage is not a done");
    assert.equal(rep.totals.reported, 2, "report: the reported count is apart");
    C.addEvent(k, chk, "ah", "r", { ev: "accept", effect: "merged: repo!21", at: T });
    const rep2 = C.reportView(k, own, { from: T, to: T, plan: "ah" });
    assert.deepEqual(rep2.done.map((r) => r.key), ["r"], "report: an accepted stage is a done");
    assert.equal(rep2.done[0].verified.evidence, "merged: repo!21", "report: the done carries the evidence");
    assert.deepEqual(rep2.reported.map((r) => r.key), ["s"], "report: the rest still reports");
    const dv = C.doneView(k, own, { since: "2000-01-01", plan: "ah" });
    assert.ok(dv.rows.some((r) => r.key === "s" && r.kind === "reported"), "Done: a reported stage is a row of kind reported, not a milestone");
    assert.ok(dv.rows.some((r) => r.key === "r" && r.kind === "milestone" && r.verified), "Done: an accepted one is a milestone with the evidence");
    k.db.close();
}
// basis (011): an optional reference to the confirmation an event stands on; stored, shown with the event, exported and imported, never read by the fold
{
    const C = await import("../src/core.mjs");
    const k = newStore("basis.db");
    const own = { actor: withActor(k, { id: "95", email: "bown@x.ru", name: "bown", roles: [] }), via: "cli" };
    const T = C.todayTz();
    C.initPlan(k, own, { name: "bs", title: "Basis" });
    C.upsertTrack(k, own, "bs", { key: "T", title: "T" });
    C.addItem(k, own, "bs", { key: "a", track: "T", title: "A", dur: 1 });
    C.addItem(k, own, "bs", { key: "b", track: "T", title: "B", dur: 1 });
    const evs = (key) => C.planView(k, own, "bs").items.find((i) => i.key === key).events;
    // an event with a basis keeps it (trimmed); without one nothing changes
    const r = C.addEvent(k, own, "bs", "a", { ev: "start", at: T, basis: "  https://chat.example/pl/abc123  " });
    assert.equal(r.basis, "https://chat.example/pl/abc123", "basis: the answer carries it, trimmed");
    assert.equal(evs("a")[0].basis, "https://chat.example/pl/abc123", "basis: the stage journal shows it");
    C.addEvent(k, own, "bs", "b", { ev: "start", at: T });
    assert.equal(evs("b")[0].basis ?? null, null, "basis: an event without one has none");
    assert.equal(Object.hasOwn(evs("b")[0], "basis"), false, "basis: the field is absent, the view of old events does not change");
    // refused: empty, blank, too long, not a string
    for (const bad of ["", "   ", "x".repeat(501), 5]) assert.throws(() => C.addEvent(k, own, "bs", "a", { ev: "wait", why: "waiting for the answer", at: T, basis: bad }), code("invalid"), `basis: ${JSON.stringify(String(bad).slice(0, 12))} is refused`);
    assert.doesNotThrow(() => C.addEvent(k, own, "bs", "a", { ev: "wait", why: "waiting for the answer", at: T, basis: "x".repeat(500) }), "basis: 500 characters is the limit");
    // the status fold does not read it: the same events with and without a basis give the same state
    C.addEvent(k, own, "bs", "a", { ev: "done", effect: "the effect", at: T, basis: "answer:42" });
    C.addEvent(k, own, "bs", "b", { ev: "done", effect: "the effect", at: T });
    const st = (key) => C.planView(k, own, "bs").items.find((i) => i.key === key).status;
    assert.equal(st("a"), st("b"), "basis: the status fold is the same with and without a basis");
    // export → import keeps it; an export without it imports as before
    const ex = C.exportPlan(k, own, "bs");
    assert.ok(ex.events.some((e) => e.ev === "start" && e.basis === "https://chat.example/pl/abc123"), "export: the event carries its basis");
    assert.ok(ex.events.every((e) => e.basis === undefined || typeof e.basis === "string"), "export: no null basis");
    const k2 = newStore("basis2.db");
    C.importPlan(k2, local, { name: "bs2", plan: C.exportPlan(k, own, "bs", { structure: true }), events: ex.events, logs: ex.logs ?? [] });
    const back = C.planView(k2, local, "bs2").items.find((i) => i.key === "a").events;
    assert.equal(back.find((e) => e.ev === "start").basis, "https://chat.example/pl/abc123", "import: the basis comes back");
    const k3 = newStore("basis3.db");
    C.importPlan(k3, local, { name: "bs3", plan: C.exportPlan(k, own, "bs", { structure: true }), events: ex.events.map(({ basis, ...e }) => e), logs: ex.logs ?? [] });
    assert.equal(C.planView(k3, local, "bs3").items.find((i) => i.key === "a").events.find((e) => e.ev === "start").basis ?? null, null, "import: an export without a basis imports as before");
    k.db.close(); k2.db.close(); k3.db.close();
}
// draft fingerprint (plan-draft-expect): the same content gives the same fingerprint, any edit changes it, apply --expect refuses a draft changed after the question
{
    const C = await import("../src/core.mjs");
    const k = newStore("fp.db");
    const own = { actor: withActor(k, { id: "96", email: "fown@x.ru", name: "fown", roles: [] }), via: "cli" };
    C.initPlan(k, own, { name: "fp", title: "Fingerprint" }); C.upsertTrack(k, own, "fp", { key: "T", title: "Track" });
    C.addItem(k, own, "fp", { key: "a", track: "T", title: "stage a", dur: 1 });
    const d = C.createDraft(k, own, "fp").name;
    const f1 = C.draftDiff(k, own, d).fingerprint;
    assert.match(f1, /^[0-9a-f]{16}$/, "fingerprint: 16 hex characters");
    assert.equal(C.draftDiff(k, own, d).fingerprint, f1, "fingerprint: the same content, the same fingerprint");
    C.addItem(k, own, d, { key: "b", track: "T", title: "added in the draft", dur: 1 });
    const f2 = C.draftDiff(k, own, d).fingerprint;
    assert.notEqual(f2, f1, "fingerprint: an edit of the draft changes it");
    assert.throws(() => C.applyDraft(k, own, d, { expect: f1 }), code("conflict"), "apply --expect: a draft changed after the question is refused");
    assert.equal(C.planView(k, own, "fp").items.some((i) => i.key === "b"), false, "apply --expect: nothing was applied");
    assert.throws(() => C.applyDraft(k, own, d, { expect: "  " }), code("conflict"), "apply --expect: a blank fingerprint is not a match");
    const r = C.applyDraft(k, own, d, { expect: f2 });
    assert.deepEqual(r.added ?? [], ["b"], "apply --expect: the reviewed version is applied");
    assert.equal(C.planView(k, own, "fp").items.some((i) => i.key === "b"), true, "apply --expect: the stage is in the source");
    const d2 = C.createDraft(k, own, "fp", { as: "fp~fown~second" }).name;
    C.addItem(k, own, d2, { key: "c", track: "T", title: "no expect", dur: 1 });
    assert.deepEqual(C.applyDraft(k, own, d2).added ?? [], ["c"], "apply without --expect works as before");
    k.db.close();
}
// area screen (plan-area-view): allView with area — only the open visible plans of that area; the load over them; plans= with area= is the set limited to the area
{
    const C = await import("../src/core.mjs");
    const k = newStore("area.db");
    const own = { actor: withActor(k, { id: "97", email: "aown@x.ru", name: "aown", roles: [] }), via: "cli" };
    const other = { actor: withActor(k, { id: "98", email: "bothe@x.ru", name: "bothe", roles: [] }), via: "cli" };
    const T = C.todayTz();
    upsertPerson(k, local, { key: "bob", name: "Bob" });
    const mk = (name, area, ctx = own) => {
        C.initPlan(k, ctx, { name, title: `Plan ${name}` });
        C.upsertTrack(k, ctx, name, { key: "T", title: "T" });
        if (area) C.patchPlan(k, ctx, name, { area });
        C.addItem(k, ctx, name, { key: "a", track: "T", title: "A", dur: 2, who: "bob" });
        C.addEvent(k, ctx, name, "a", { ev: "start", at: T });
    };
    mk("aa1", "Alpha"); mk("aa2", "Alpha"); mk("bb1", "Beta"); mk("nn", null);
    mk("pv", "Alpha", other); k.db.prepare("update plans set visibility = 'private' where name = 'pv'").run();
    const all = C.allView(k, own, { area: "Alpha" });
    assert.deepEqual(all.groups.map((g) => g.key).sort(), ["aa1", "aa2"], "area: only the visible open plans of the area on the canvas (a private plan of another account is not there)");
    assert.equal(all.area, "Alpha", "area: the view carries the name");
    assert.equal(all.title, "Area: Alpha", "area: the title is the area");
    assert.equal(Object.hasOwn(all, "subset"), false, "area: no subset — it is not a hand-picked set");
    assert.equal(all.tracks.every((t) => t.group === "aa1" || t.group === "aa2"), true, "area: tracks only of the area's plans");
    assert.equal(all.items.every((i) => i.plan === "aa1" || i.plan === "aa2"), true, "area: stages only of the area's plans");
    // trimmed name; an unknown area — an empty Gantt, as a set with no visible names (the answer does not tell "no" from "not visible")
    assert.deepEqual(C.allView(k, own, { area: "  Alpha  " }).groups.map((g) => g.key).sort(), ["aa1", "aa2"], "area: the name is trimmed");
    assert.deepEqual(C.allView(k, own, { area: "Gamma" }).groups, [], "area: an unknown area is an empty Gantt");
    assert.equal(C.allView(k, own, { area: "Gamma" }).title, "Area: Gamma", "area: an unknown area still names the screen");
    // plans= with area= — the set limited to the area, in set order; subset stays
    const both = C.allView(k, own, { plans: ["bb1", "aa2", "aa1"], area: "Alpha" });
    assert.deepEqual(both.groups.map((g) => g.key), ["aa2", "aa1"], "area: the set is limited to the area, in set order");
    assert.deepEqual(both.subset, ["aa2", "aa1"], "area: the set stays the subset");
    // a closed plan and a draft are not on the area screen (as on /all)
    C.addEvent(k, own, "aa2", "a", { ev: "done", effect: "done" });
    C.closePlan(k, own, "aa2", { why: "done" });
    const dr = C.createDraft(k, own, "aa1").name;
    C.patchPlan(k, own, dr, { area: "Alpha" });
    assert.deepEqual(C.allView(k, own, { area: "Alpha" }).groups.map((g) => g.key), ["aa1"], "area: a closed plan and a draft are not on the canvas");
    // the load over the area's plans only
    const la = C.loadAllView(k, own, { area: "Alpha" });
    assert.ok(Object.keys(la).includes("bob") && JSON.stringify(la).includes("aa1/"), "area: the load covers the area's plans");
    assert.ok(!JSON.stringify(la).includes("bb1/") && !JSON.stringify(la).includes("nn/"), "area: the load of other plans is not there");
    const las = C.loadAllView(k, own, { plans: ["aa1", "bb1"] });
    assert.ok(JSON.stringify(las).includes("aa1/") && JSON.stringify(las).includes("bb1/") && !JSON.stringify(las).includes("nn/"), "load-all with plans still limits as before");
    // default and set views are as before: no area field, the same titles
    const d = C.allView(k, own);
    assert.equal(Object.hasOwn(d, "area"), false, "default allView: no area field");
    assert.equal(d.title, "All plans", "default allView: the title is as before");
    assert.equal(Object.hasOwn(d, "subset"), false, "default allView: no subset");
    const sel = C.allView(k, own, { plans: ["aa1"] });
    assert.equal(sel.title, "Selected plans", "plans= allView: the title is as before");
    assert.equal(Object.hasOwn(sel, "area"), false, "plans= allView: no area field");
    // a bad area is refused in the core too
    for (const bad of ["a\nb", "x".repeat(65), "   "]) assert.throws(() => C.allView(k, own, { area: bad }), code("invalid"), `area: ${JSON.stringify(bad.slice(0, 8))} is invalid`);
    assert.ok(!C.loadAllView(k, own, { area: "Gamma" }).bob, "area: the load of an unknown area is empty");
    k.db.close();
}
// ── task report (task-report-dashboard): calculation, filters, dynamics, validation, shell route ──
{
    const M = await import("../src/core.mjs");
    const { taskReportQueryOf, shellRoute } = await import("../src/ui/route.mjs");
    const tr = newStore("task-report.db");
    const L = { actor: null, via: "cli" };
    const addD = (x, n) => new Date(+new Date(x + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
    const isWk = (x) => { const g = new Date(x + "T00:00:00Z").getUTCDay(); return g !== 0 && g !== 6; };
    const nextW = (x) => { let y = addD(x, 1); while (!isWk(y)) y = addD(y, 1); return y; };
    const firstW = (x) => (isWk(x) ? x : nextW(x));
    const nthW = (x, n) => { let y = firstW(x); for (let k = 1; k < n; k++) y = nextW(y); return y; };
    const wBetween = (a, b) => { let n = 0; for (let x = a; x <= b; x = addD(x, 1)) if (isWk(x)) n++; return n; };
    const prevW = (x) => { let y = addD(x, -1); while (!isWk(y)) y = addD(y, -1); return y; };
    const T = M.todayTz();
    const dow = (new Date(T + "T00:00:00Z").getUTCDay() + 6) % 7;
    const S = addD(T, -dow - 7), E = addD(S, 6); // Mon–Sun of the previous week: E < today
    M.upsertPerson(tr, L, { key: "dana", name: "Dana Smith" });
    // an example-shaped plan: 7 stages, durations 1,2,2,5,1,1,3; three closed in the period; the chain ends after today
    const anchor = nextW(addD(T, 7));
    const d4 = anchor, e4 = nthW(d4, 5), d5 = nextW(e4), d7 = nextW(d5), e7 = nthW(d7, 3);
    const baseA = { s1: { start: S, end: S }, s2: { start: S, end: S }, s3: { start: S, end: S }, s4: { start: d4, end: e4 }, s5: { start: d5, end: d5 }, s6: { start: d5, end: d5 }, s7: { start: d7, end: e7 } };
    const itemA = (key, dur, extra = {}) => ({ key, track: "A", title: "Stage " + key, dur, who: "dana", ...extra });
    M.importPlan(tr, L, { name: "tr-a", plan: { title: "Alpha program", area: "Alpha | AlphaSub", baseline: S, tracks: [{ key: "A", title: "Track" }],
        items: [itemA("s1", 1), itemA("s2", 2, { waits: ["s1"] }), itemA("s3", 2, { waits: ["s2"] }), itemA("s4", 5, { after: d4 }),
            itemA("s5", 1, { waits: ["s4"], after: d5 }), itemA("s6", 1, { after: e4 }), itemA("s7", 3, { waits: ["s5"], after: d7 })] },
        baselines: [{ at: S, why: "baseline snapshot for the task report test", data: JSON.stringify(baseA) }],
        events: [{ at: S, key: "s1", ev: "done", effect: "first done" }, { at: S, key: "s2", ev: "done", effect: "second done" }, { at: addD(S, 1), key: "s3", ev: "done", effect: "third done" }] });
    M.importPlan(tr, L, { name: "tr-empty", plan: { title: "Empty plan", area: "Alpha", tracks: [{ key: "A", title: "Track" }], items: [] } });
    // a closed plan on time (green) and a closed plan late (red)
    const closeDay = firstW(S), latePlan = S, onTimePlan = nthW(nextW(closeDay), 5);
    M.importPlan(tr, L, { name: "tr-done", plan: { title: "Done on time", area: "Beta", tracks: [{ key: "A", title: "Track" }], items: [itemA("d1", 1), itemA("d2", 1, { waits: ["d1"] })] },
        baselines: [{ at: S, why: "baseline snapshot for the task report test", data: JSON.stringify({ d1: { start: S, end: S }, d2: { start: S, end: onTimePlan } }) }],
        events: [{ at: closeDay, key: "d1", ev: "done", effect: "d1 done" }, { at: closeDay, key: "d2", ev: "done", effect: "d2 done" }] });
    M.importPlan(tr, L, { name: "tr-late", plan: { title: "Closed late", area: "Beta", tracks: [{ key: "A", title: "Track" }], items: [itemA("l1", 1)] },
        baselines: [{ at: S, why: "baseline snapshot for the task report test", data: JSON.stringify({ l1: { start: S, end: latePlan } }) }],
        events: [{ at: addD(S, 2), key: "l1", ev: "done", effect: "l1 done late" }] });
    // closed one working day late (yellow): planned on Monday, closed on Tuesday; a Friday → Monday close is also exactly one working day
    M.importPlan(tr, L, { name: "tr-late1", plan: { title: "Closed one day late", area: "Beta", tracks: [{ key: "A", title: "Track" }], items: [itemA("l2", 1)] },
        baselines: [{ at: S, why: "baseline snapshot for the task report test", data: JSON.stringify({ l2: { start: S, end: S } }) }],
        events: [{ at: addD(S, 1), key: "l2", ev: "done", effect: "l2 done one working day late" }] });
    M.importPlan(tr, L, { name: "tr-wk", plan: { title: "Closed over a weekend", area: "Delta", tracks: [{ key: "A", title: "Track" }], items: [itemA("w1", 1)] },
        baselines: [{ at: S, why: "baseline snapshot for the task report test", data: JSON.stringify({ w1: { start: addD(S, -3), end: addD(S, -3) } }) }],
        events: [{ at: S, key: "w1", ev: "done", effect: "w1 done on the Monday after the Friday plan" }] });
    // forecast behind the plan: one working day (yellow) and two working days (red); a done stage gives T and R = 15 working days
    const FL = nthW(addD(E, 1), 15), P1 = prevW(FL), P2 = prevW(P1);
    for (const [name, title, end] of [["tr-f1", "Forecast one day behind", P1], ["tr-f2", "Forecast two days behind", P2]])
        M.importPlan(tr, L, { name, plan: { title, area: "Forecast", tracks: [{ key: "A", title: "Track" }], items: [itemA("f1", 1), itemA("f2", 3)] },
            baselines: [{ at: S, why: "baseline snapshot for the task report test", data: JSON.stringify({ f1: { start: S, end: S }, f2: { start: S, end } }) }],
            events: [{ at: S, key: "f1", ev: "done", effect: "f1 done" }] });
    // an overdue stage does not change the colour: the forecast is on the plan with a buffer ≥ 2 working days, stage a is past its base end
    const planFar = nthW(addD(E, 1), 30);
    M.importPlan(tr, L, { name: "tr-ov", plan: { title: "Overdue stage", area: "Eta", tracks: [{ key: "A", title: "Track" }], items: [itemA("a", 1), itemA("b", 2), itemA("c", 1)] },
        baselines: [{ at: S, why: "baseline snapshot for the task report test", data: JSON.stringify({ a: { start: S, end: addD(S, 1) }, b: { start: S, end: planFar }, c: { start: S, end: S } }) }],
        events: [{ at: S, key: "c", ev: "done", effect: "c done" }] });
    // blockers: a done stage gives a forecast; a question answered in the period and a stage waiting for something external
    const after = nextW(addD(T, 3)), planB = nthW(nextW(after), 8);
    M.importPlan(tr, L, { name: "tr-blk", plan: { title: "With blockers", area: "Gamma", tracks: [{ key: "A", title: "Track" }], items: [itemA("p0", 20), itemA("p1", 1, { after }), itemA("p2", 1, { after })] },
        baselines: [{ at: S, why: "baseline snapshot for the task report test", data: JSON.stringify({ p0: { start: S, end: S }, p1: { start: after, end: after }, p2: { start: after, end: planB } }) }],
        events: [{ at: S, key: "p0", ev: "done", effect: "p0 done" }, { at: addD(S, 2), key: "p2", ev: "wait", why: "waiting for an external dependency to deliver the data we need" }] });
    M.askQuestion(tr, L, "tr-blk", { text: "Should we proceed with the proposed approach for this part of the work?", items: ["p1"], at: addD(S, 1) });
    M.answerQuestion(tr, L, "tr-blk", "Q-1", { text: "Yes, proceed as proposed", at: addD(S, 3) });
    // a private plan of another account is not in the local reader's report, the account sees it
    const bob = { actor: M.withActor(tr, { id: "77", email: "bob@x.ru", name: "Bob", roles: [] }), via: "ui" };
    M.initPlan(tr, bob, { name: "tr-bob", title: "Bob personal" });
    M.patchPlan(tr, bob, "tr-bob", { area: "Alpha" });
    tr.db.prepare("update plans set visibility = 'private' where name = 'tr-bob'").run();
    M.reloadStore(tr);
    const R = { actor: M.withActor(tr, { id: "78", email: "dana@x.ru", name: "Dana", roles: [] }), via: "cli" };
    const v = M.taskReportView(tr, R, { from: S, to: E, area: "Alpha" });
    assert.equal(v.kind, "task-report");
    assert.equal(v.asOf, E, "asOf is the period end when it is in the past");
    assert.equal(v.today, T);
    assert.deepEqual(v.areas.sort(), ["AlphaSub", "Beta", "Delta", "Eta", "Forecast", "Gamma"], "area tokens: a token that is a prefix of a longer one is folded into it");
    const a = v.rows.find((r) => r.plan === "tr-a"), empty = v.rows.find((r) => r.plan === "tr-empty");
    assert.ok(a && empty, "the area report has the plan and the empty plan");
    assert.ok(!v.rows.some((r) => r.plan === "tr-bob"), "another account's private plan is invisible");
    assert.ok(M.taskReportView(tr, bob, { from: S, to: E, area: "Alpha" }).rows.some((r) => r.plan === "tr-bob"), "the account sees its private plan");
    assert.deepEqual({ p: a.readiness.percent, d: a.readiness.done, t: a.readiness.total, dp: a.readiness.byDur.percent, dd: a.readiness.byDur.done, dt: a.readiness.byDur.total, m: a.readiness.byDur.missing },
        { p: 43, d: 3, t: 7, dp: 33, dd: 5, dt: 15, m: 0 }, "readiness: 43 % (3/7 stages) · 33 % (5/15 d.)");
    assert.equal(a.planDate, e7, "plan date: the latest baseEnd (the baseline snapshot)");
    assert.equal(a.forecast, e7, "forecast: the plan date when F ≤ plan");
    assert.equal(a.status, null, "open task: the status cell is empty");
    assert.equal(a.statusLag, null, "open task: no status lag");
    assert.deepEqual(a.assigneeNames, ["Dana Smith"], "the assignee names come from the people directory");
    assert.equal(a.forecastIndicator, "green", "forecast indicator: F ≤ plan — green even with buffer 0");
    assert.equal(a.forecastLag, 0, "forecast lag: none");
    assert.equal(a.blocker, false); assert.deepEqual(a.reasons, [], "green with no blocker: no attention reasons");
    assert.equal(a.indicator, "green", "the worst of the two indicators is green");
    assert.equal(a.buffer, 0, "buffer: no working days between the forecast and the plan");
    assert.deepEqual(a.assignees, ["dana"]);
    assert.deepEqual(a.stages, { done: 3, active: 0, waiting: 4 }, "stage counts: 3 done · 0 in progress · 4 waiting");
    assert.equal(a.dynamics.wasPercent, 0); assert.equal(a.dynamics.nowPercent, 43);
    assert.equal(a.dynamics.wasDurPercent, 0); assert.equal(a.dynamics.nowDurPercent, 33);
    assert.deepEqual(a.dynamics.closedKeys, ["s1", "s2", "s3"], "dynamics: the stages closed in the period");
    assert.equal(a.dynamics.forecastChanged, true); assert.equal(a.dynamics.forecastWas, null); assert.equal(a.dynamics.forecastNow, e7);
    assert.deepEqual(a.dynamics.blockers, { arose: [], lifted: [] });
    assert.equal(a.dynamics.changed, true);
    assert.deepEqual(v.summary.attention, [], "attention: green and grey rows without blockers have no reasons");
    assert.deepEqual(v.summary.done, { total: 0, onTime: 0, plus1: 0, later: 0, grey: 0 }, "summary: no done tasks in Alpha");
    assert.deepEqual(v.summary.open, { total: 2, toPlan: 1, upTo1: 0, over1: 0, grey: 1 }, "summary: one open to plan, one without forecast");
    assert.equal(v.summary.noForecast, 1, "summary: one row without forecast data");
    assert.equal(v.summary.green, 1, "green: tr-a"); assert.equal(v.summary.grey, 1, "the empty plan is grey");
    assert.equal(empty.indicator, "grey"); assert.equal(empty.status, null); assert.equal(empty.forecastIndicator, "grey");
    assert.equal(empty.planDate, null); assert.equal(empty.forecastKind, "none"); assert.equal(empty.empty, true);
    assert.deepEqual(empty.readiness.byDur, { percent: 0, done: 0, total: 0, missing: 0 });
    assert.deepEqual(empty.stages, { done: 0, active: 0, waiting: 0 });
    // area token filters (prefix matching) and an unknown area
    assert.ok(M.taskReportView(tr, R, { from: S, to: E, area: "AlphaSub" }).rows.some((r) => r.plan === "tr-a"), "area by the full token");
    assert.equal(M.taskReportView(tr, R, { from: S, to: E, area: "Al" }).rows.filter((r) => r.plan === "tr-a").length, 1, "the query is a prefix of the token (2+ characters): matches");
    assert.equal(M.taskReportView(tr, R, { from: S, to: E, area: "Zeta" }).rows.length, 0, "an unknown area gives an empty report");
    const vb = M.taskReportView(tr, R, { from: S, to: E, area: "Beta" });
    const doneR = vb.rows.find((r) => r.plan === "tr-done"), lateR = vb.rows.find((r) => r.plan === "tr-late"), late1R = vb.rows.find((r) => r.plan === "tr-late1");
    assert.equal(doneR.status, "green", "closed on time: status green"); assert.equal(doneR.statusLag, 0);
    assert.equal(doneR.forecastIndicator, null, "closed task: the forecast cell is empty"); assert.equal(doneR.forecastLag, null);
    assert.equal(doneR.indicator, "green", "closed on time with a buffer of 5 working days — green");
    assert.equal(doneR.closed, true); assert.equal(doneR.forecast, closeDay); assert.equal(doneR.buffer, wBetween(addD(closeDay, 1), onTimePlan));
    assert.deepEqual(doneR.reasons, [], "closed on time: no reasons");
    assert.equal(lateR.status, "red", "closed two working days late — red"); assert.equal(lateR.statusLag, 2);
    assert.equal(lateR.forecastIndicator, null); assert.equal(lateR.indicator, "red");
    assert.deepEqual(lateR.reasons, [{ code: "late", lag: 2, fact: addD(S, 2), plan: S }], "red reason: late by 2 working days");
    assert.equal(lateR.forecast, addD(S, 2)); assert.equal(lateR.buffer, null);
    assert.equal(late1R.status, "yellow", "closed one working day late — yellow"); assert.equal(late1R.statusLag, 1);
    assert.deepEqual(late1R.reasons, [{ code: "late", lag: 1, fact: addD(S, 1), plan: S }], "yellow reason: late by 1 working day");
    assert.deepEqual(vb.rows.map((r) => r.plan), ["tr-late", "tr-late1", "tr-done"], "closed tasks: by status (red, yellow, green)");
    assert.deepEqual(vb.summary.done, { total: 3, onTime: 1, plus1: 1, later: 1, grey: 0 }, "summary: done by status");
    assert.deepEqual(vb.summary.attention.map((x) => x.plan), ["tr-late", "tr-late1"], "attention: the late closed tasks");
    // working days, not calendar days: Friday plan closed on Monday is one working day late (yellow)
    const vd = M.taskReportView(tr, R, { from: S, to: E, area: "Delta" });
    const wkR = vd.rows[0];
    assert.equal(wkR.plan, "tr-wk"); assert.equal(wkR.status, "yellow", "Friday plan closed on Monday: one working day late — yellow");
    assert.equal(wkR.statusLag, 1);
    // forecast lags in working days: one day — yellow, two days — red
    const vf = M.taskReportView(tr, R, { from: S, to: E, area: "Forecast" });
    const f1 = vf.rows.find((r) => r.plan === "tr-f1"), f2 = vf.rows.find((r) => r.plan === "tr-f2");
    assert.equal(f1.status, null); assert.equal(f1.forecastIndicator, "yellow", "forecast one working day behind the plan — yellow");
    assert.equal(f1.forecastLag, 1); assert.equal(f1.forecastRaw, FL); assert.equal(f1.planDate, P1); assert.equal(f1.forecast, FL);
    assert.deepEqual(f1.reasons, [{ code: "forecast-lag", lag: 1, forecast: FL, plan: P1 }], "yellow forecast reason");
    assert.equal(f2.forecastIndicator, "red", "forecast two working days behind the plan — red"); assert.equal(f2.forecastLag, 2);
    assert.equal(f2.indicator, "red"); assert.deepEqual(f2.reasons, [{ code: "forecast-lag", lag: 2, forecast: FL, plan: P2 }]);
    assert.deepEqual(vf.rows.map((r) => r.plan), ["tr-f2", "tr-f1"], "open tasks: by forecast indicator (red before yellow)");
    assert.deepEqual(vf.summary.open, { total: 2, toPlan: 0, upTo1: 1, over1: 1, grey: 0 }, "summary: open by forecast indicator");
    // an overdue stage and a buffer ≥ 2 do not change the colour; the overdue stage stays in the data
    const ve = M.taskReportView(tr, R, { from: S, to: E, area: "Eta" });
    const ovR = ve.rows[0];
    assert.equal(ovR.plan, "tr-ov"); assert.equal(ovR.forecastIndicator, "green", "forecast on the plan with a buffer ≥ 2 — green despite an overdue stage");
    assert.equal(ovR.indicator, "green"); assert.ok(ovR.buffer != null && ovR.buffer >= 2, "the buffer is still counted");
    assert.deepEqual(ovR.overdueStages, ["a"], "the overdue stage stays in the row data");
    assert.deepEqual(ovR.reasons, [], "an overdue stage is not an attention reason");
    // blockers: an open question answered in the period (lifted) and a stage waiting for something external at asOf (open blocker)
    const vg = M.taskReportView(tr, R, { from: S, to: E, area: "Gamma" });
    const g = vg.rows[0];
    assert.equal(g.plan, "tr-blk");
    assert.equal(g.status, null);
    assert.equal(g.forecastIndicator, "green", "forecast in the plan — green; an open blocker does not change the colour");
    assert.equal(g.indicator, "green");
    assert.equal(g.blocker, true, "the blocker flag marks the stages column");
    assert.deepEqual(g.blockers, ["p2"], "the waiting stage is the open blocker at asOf");
    assert.deepEqual(g.reasons, [{ code: "blocker", keys: ["p2"] }], "the only reason is the blocker");
    assert.deepEqual(vg.summary.attention.map((x) => x.plan), ["tr-blk"], "attention: the blocked task");
    assert.equal(vg.summary.open.toPlan, 1, "summary: open to plan");
    assert.equal(g.forecast, planB, "open and F ≤ plan: the forecast column is the plan date");
    assert.deepEqual(g.dynamics.closedKeys, ["p0"]);
    assert.ok(g.dynamics.blockers.arose.includes("p2") && g.dynamics.blockers.arose.includes("tr-blk/Q-1"), "blockers arose: the wait and the new question");
    assert.deepEqual(g.dynamics.blockers.lifted, ["tr-blk/Q-1"], "blockers lifted: the answered question");
    assert.deepEqual(g.stages, { done: 1, active: 1, waiting: 1 }, "a stage with a wait event is in progress by the rule");
    // the whole report: sorting (open by forecast indicator, closed at the end by status), summary and attention
    const va = M.taskReportView(tr, R, { from: S, to: E });
    assert.equal(va.summary.total, 10);
    assert.deepEqual([va.summary.red, va.summary.yellow, va.summary.green, va.summary.grey], [2, 3, 4, 1], "counts by the worst of the two indicators");
    assert.deepEqual(va.summary.done, { total: 4, onTime: 1, plus1: 2, later: 1, grey: 0 }, "summary: done by status");
    assert.deepEqual(va.summary.open, { total: 6, toPlan: 3, upTo1: 1, over1: 1, grey: 1 }, "summary: open by forecast indicator");
    assert.equal(va.summary.noForecast, 1, "summary: rows without forecast data");
    assert.deepEqual(va.summary.attention.map((x) => x.plan), ["tr-f2", "tr-f1", "tr-blk", "tr-late", "tr-wk", "tr-late1"], "attention: forecast lags, blocker, late closed tasks");
    assert.deepEqual(va.summary.attention.map((x) => x.reasons.map((y) => y.code).join("+")), ["forecast-lag", "forecast-lag", "blocker", "late", "late", "late"]);
    assert.deepEqual(va.rows.slice(-4).map((r) => r.plan).sort(), ["tr-done", "tr-late", "tr-late1", "tr-wk"], "closed tasks are at the end");
    assert.equal(va.rows[0].plan, "tr-f2", "the worst open forecast (red) sorts first");
    assert.equal(va.rows[1].plan, "tr-f1", "the yellow open forecast follows");
    // validation: dates, period length, area; the default period is the current week
    assert.throws(() => M.taskReportView(tr, R, { from: E, to: S }), code("invalid"), "from > to");
    assert.throws(() => M.taskReportView(tr, R, { from: "2026-02-30", to: E }), code("invalid"), "not a calendar date");
    assert.throws(() => M.taskReportView(tr, R, { from: "2020-01-01", to: "2026-01-01" }), code("invalid"), "the period is longer than a year");
    assert.throws(() => M.taskReportView(tr, R, { from: S, to: E, area: "a\nb" }), code("invalid"), "a bad area");
    assert.throws(() => M.taskReportView(tr, R, { from: S }), code("invalid"), "from without to");
    const dv = M.taskReportView(tr, R, {});
    assert.equal(dv.from, addD(T, -dow)); assert.equal(dv.to, addD(T, 6 - dow)); assert.equal(dv.asOf, T);
    tr.db.close();
    // shell route and query normalization
    const r = (p, q = "") => shellRoute(p, new URLSearchParams(q), { vias: [], events: [], kinds: [] });
    assert.deepEqual(r("/task-report"), { title: "Task report", live: "/api/task-report" }, "task report route");
    assert.deepEqual(r("/task-report/"), { title: "Task report", live: "/api/task-report" }, "task report route: trailing slash");
    assert.equal(r("/task-report", "from=2026-12-14&to=2026-12-20&area=WB").live, "/api/task-report?from=2026-12-14&to=2026-12-20&area=WB");
    assert.equal(r("/task-report", "from=bad&to=2026-12-20").live, "/api/task-report", "a bad date is dropped");
    assert.equal(r("/task-report", "from=2026-12-21&to=2026-12-20").live, "/api/task-report", "from > to is dropped");
    assert.equal(r("/task-report", "from=2026-12-14").live, "/api/task-report", "from without to is dropped");
    assert.equal(r("/task-report", "from=2026-12-14&to=2026-12-20&area=" + "x".repeat(65)).live, "/api/task-report?from=2026-12-14&to=2026-12-20", "a bad area is dropped");
    assert.equal(taskReportQueryOf(new URLSearchParams("from=2026-12-14&to=2026-12-20&area=WB&junk=1")), "?from=2026-12-14&to=2026-12-20&area=WB");
    assert.equal(taskReportQueryOf(new URLSearchParams("")), "");
    // a period longer than 366 days is dropped by the page (the default week), the API itself still refuses it
    assert.equal(r("/task-report", "from=2000-01-01&to=2026-01-01").live, "/api/task-report", "a period over 366 days falls back to the default week");
    assert.equal(taskReportQueryOf(new URLSearchParams("from=2000-01-01&to=2026-01-01&area=WB")), "?area=WB", "a long period is dropped, the area stays");
    assert.equal(taskReportQueryOf(new URLSearchParams("from=2025-01-01&to=2026-01-01")), "?from=2025-01-01&to=2026-01-01", "a period of 365 days stays");
    assert.equal(taskReportQueryOf(new URLSearchParams("from=2025-01-01&to=2026-01-02")), "?from=2025-01-01&to=2026-01-02", "a period of exactly 366 days stays");
    assert.equal(taskReportQueryOf(new URLSearchParams("from=2025-01-01&to=2026-01-03")), "", "a period of 367 days is dropped");
    assert.equal(shellRoute("/task-report/x", new URLSearchParams(""), {}), null, "no such page");
}

// rm (EBUSY/EPERM on a mounted tmp, the directory busy with a neighbouring process) would turn a green run
// red without a line about the test; the directory is in a mkdtemp folder of os.tmpdir(), removing it is hygiene, not a check
try { rmSync(dir, { recursive: true, force: true }); } catch { /* the directory outlived the run: not a test failure */ }
cleanupPg(); // drop the run's bases (with open connections: drop … with force) before the green signal
console.log("core ok");
