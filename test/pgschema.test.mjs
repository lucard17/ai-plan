// pgschema: what `migrate` gives on an empty database (the schema is only the migrations; there is no SQLite schema to compare with).
// The plan schema is only src/migrations/*.sql. Checked on a disposable database plan_s_<pid>_<rand> (PLAN_TEST_PG_URL), dropped at the end:
//  • the set of tables and views is exactly the expected one (a new table: change this list in the same change as the migration);
//  • plan_schema: all versions of the code in order, applied_at is ISO UTC;
//  • journals are append-only: each journal table has exactly the expected before update / before delete triggers
//    for each row, and an update/delete of a row fails with the text the core and the regression look at;
//  • generation counter: each plan table has a statement trigger *_gen, a write raises plan_gen.n (the view cache);
//  • events_live: an at fix overrides the time, annul hides the event (fixture).
// The mechanics of migrate (order, gaps, additive, newer/older versions) are checked by test/migrate.test.mjs.
// No PLAN_TEST_PG_URL: SKIP, exit 0. Result: `pgschema ok` or an exception naming the check ("pgschema: …").
import assert from "node:assert/strict";
import { migrate, codeSchemaVersion } from "../src/migrate.mjs";
import { openPgSync } from "../src/pgsync.mjs";

const url = process.env.PLAN_TEST_PG_URL;
if (!url) { console.log("pgschema SKIP: PLAN_TEST_PG_URL is not set"); process.exit(0); }

const TABLES = ["access_grants", "access_marks", "baselines", "board_marks", "boards", "bot_leads", "card_links", "card_snaps", "cards", "days_off", "draft_shares", "event_fixes", "events", "ext_refs", "item_cards",
    "item_mr", "item_now", "items", "kcard_comments", "kcard_marks", "kcards", "logs", "names", "outcome_marks", "outcome_points", "outcome_state_marks", "outcome_unit_marks", "outcome_units",
    "outcomes", "people", "people_off", "pilot_events", "pilot_marks", "pilots", "plan_closes", "plan_gen", "plan_owner_marks", "plan_parks", "plan_schema", "plan_snaps", "plans",
    "promises", "question_events", "questions", "space_grants", "space_marks", "spaces", "tracks", "waits"];
const VIEWS = ["events_live"];
// journal → [update trigger, delete trigger] (null: the event is allowed, baselines are erased together with the plan)
const NO = (t) => [`${t}_no_update`, `${t}_no_delete`], APPEND = (t) => [`${t}_append_update`, `${t}_append_delete`];
const JOURNALS = {
    plan_closes: NO("plan_closes"), logs: NO("logs"), baselines: ["baselines_no_update", null], events: NO("events"), plan_parks: NO("plan_parks"),
    questions: NO("questions"), question_events: NO("question_events"), item_now: NO("item_now"), pilots: NO("pilots"), pilot_events: NO("pilot_events"),
    ...Object.fromEntries(["pilot_marks", "outcomes", "outcome_marks", "outcome_points", "outcome_units", "outcome_unit_marks", "outcome_state_marks",
        "event_fixes", "access_grants", "access_marks", "plan_owner_marks", "plan_snaps", "space_grants", "space_marks", "cards", "card_snaps", "item_cards", "card_links", "boards", "board_marks", "kcards", "kcard_marks", "kcard_comments", "ext_refs", "bot_leads", "promises"].map((t) => [t, APPEND(t)])),
};
const MSG = (t) => (t === "baselines" ? "baselines: append-only" : `${t}: journal is append-only`);

const DB_NAME = `plan_s_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;
const admin = openPgSync(url);
admin.exec(`create database ${DB_NAME}`);
const u = new URL(url);
u.pathname = `/${DB_NAME}`;
const db = openPgSync(u.toString());
const errOf = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
try {
    const r = migrate(db);
    assert.equal(r.from, 0, "pgschema: migrate starts from an empty database");
    assert.equal(r.to, codeSchemaVersion(), "pgschema: migrate brings it to the code version");

    // ── tables and views ──
    const tables = db.prepare("select table_name n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1").all().map((x) => x.n);
    assert.deepEqual(tables, [...TABLES].sort(), "pgschema: tables are the expected set");
    const views = db.prepare("select table_name n from information_schema.views where table_schema = 'public' order by 1").all().map((x) => x.n);
    assert.deepEqual(views, VIEWS, "pgschema: views are the expected set");

    // ── plan_schema ──
    const vrow = db.prepare("select version, applied_at from plan_schema order by version").all();
    assert.deepEqual(vrow.map((x) => x.version), Array.from({ length: codeSchemaVersion() }, (_, i) => i + 1), "pgschema: plan_schema has all code versions in order");
    assert.match(String(vrow[0].applied_at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, "pgschema: plan_schema.applied_at is ISO UTC");

    // ── journal triggers: names, table, before … for each row ──
    const trg = db.prepare(`select t.tgname n, c.relname t, (t.tgtype & 16) > 0 upd, (t.tgtype & 8) > 0 del, (t.tgtype & 2) > 0 bef, (t.tgtype & 1) > 0 forrow
        from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace ns on ns.oid = c.relnamespace
        where ns.nspname = 'public' and not t.tgisinternal and t.tgname not like '%\\_gen' escape '\\' order by 1`).all();
    const want = Object.entries(JOURNALS).flatMap(([t, [up, de]]) => [up && { n: up, t, ev: "u" }, de && { n: de, t, ev: "d" }].filter(Boolean));
    assert.deepEqual(trg.map((x) => x.n), want.map((x) => x.n).sort(), "pgschema: journal triggers are the expected set of names");
    for (const w of want) {
        const o = trg.find((x) => x.n === w.n);
        assert.equal(o.t, w.t, `pgschema: trigger ${w.n}: table`);
        assert.equal(o.bef && o.forrow, true, `pgschema: trigger ${w.n}: before … for each row`);
        assert.deepEqual([o.upd, o.del], [w.ev === "u", w.ev === "d"], `pgschema: trigger ${w.n}: event`);
    }

    // ── by a run: a minimal journal row (NOT NULL without a default: text is 'x', numbers are 1, a column with a check takes its first value) ──
    const checkVal = (t) => {
        const m = {};
        for (const { d } of db.prepare(`select pg_get_constraintdef(oid) d from pg_constraint where contype = 'c' and conrelid = ?::regclass`).all(t)) {
            const x = /\((\w+) = ANY \(ARRAY\['([^']*)'/.exec(d);
            if (x) m[x[1]] = x[2];
        }
        return m;
    };
    let probe = 0;
    for (const t of Object.keys(JOURNALS)) {
        const cv = checkVal(t);
        const cols = db.prepare(`select column_name n, data_type ty from information_schema.columns where table_schema = 'public' and table_name = ?
            and is_nullable = 'NO' and column_default is null and is_identity = 'NO' order by ordinal_position`).all(t);
        const vals = cols.map((c) => cv[c.n] ?? (/int|double|numeric|real/.test(c.ty) ? 1 : `x${++probe}`));
        const id = db.prepare(`insert into ${t} (${cols.map((c) => `"${c.n}"`).join(", ")}) values (${cols.map(() => "?").join(", ")}) returning id`).get(...vals).id;
        // the column the update tries: the first text one, a nullable one first (a journal may have none nullable — bot_leads; the append-only
        // trigger is a BEFORE trigger, so it refuses the update before the NOT NULL check of the same row)
        const upd = db.prepare(`select column_name n from information_schema.columns where table_schema = 'public' and table_name = ? and data_type = 'text'
            order by (is_nullable = 'YES') desc, ordinal_position limit 1`).get(t)?.n;
        const [up, de] = JOURNALS[t];
        const eu = errOf(() => db.prepare(`update ${t} set "${upd}" = null where id = ?`).run(id));
        assert.equal(up ? eu : null, up ? MSG(t) : null, `pgschema: journal ${t}: update ${up ? "refused with the same text" : "allowed"}`);
        const ed = errOf(() => db.prepare(`delete from ${t} where id = ?`).run(id));
        assert.equal(ed, de ? MSG(t) : null, `pgschema: journal ${t}: delete ${de ? "refused with the same text" : "allowed"}`);
    }

    // ── generation counter: *_gen on each plan table (except the service ones), a write raises plan_gen.n ──
    const gens = new Set(db.prepare(`select c.relname t from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and t.tgname like '%\\_gen' escape '\\'`).all().map((x) => x.t));
    assert.deepEqual(TABLES.filter((t) => t !== "plan_gen" && t !== "plan_schema" && !gens.has(t)), [], "pgschema: each plan table has a *_gen trigger");
    const g0 = db.prepare("select n from plan_gen").get().n;
    db.prepare("insert into days_off (day, why) values ('2099-01-01', 'gen')").run();
    assert.ok(db.prepare("select n from plan_gen").get().n > g0, "pgschema: a write raises plan_gen.n");

    // ── events_live on a fixture: an at fix overrides the time, annul hides the event ──
    const evCols = ["plan", "at", "key", "ev", "recorded_at", "uid", "plan_uid", "item_uid"];
    for (const r of [["p", "2026-11-01", "k1", "start", "2026-11-01T01:00:00.000Z", "u1", "pu", "i1"], ["p", "2026-11-02", "k2", "done", "2026-11-02T01:00:00.000Z", "u2", "pu", "i2"],
        ["p", "2026-11-03", "k3", "start", "2026-11-03T01:00:00.000Z", "u3", "pu", "i3"]])
        db.prepare(`insert into events (${evCols.join(", ")}) values (${evCols.map(() => "?").join(", ")})`).run(...r);
    const fxCols = ["uid", "event_uid", "plan", "plan_uid", "item_uid", "ev", "at_new", "why", "at", "recorded_at"];
    for (const r of [["f1", "u2", "p", "pu", "i2", "at", "2026-11-05", "time fix", "2026-11-06", "2026-11-06T01:00:00.000Z"],
        ["f2", "u3", "p", "pu", "i3", "annul", null, "wrong event", "2026-11-06", "2026-11-06T01:00:00.000Z"]])
        db.prepare(`insert into event_fixes (${fxCols.join(", ")}) values (${fxCols.map(() => "?").join(", ")})`).run(...r);
    const live = db.prepare("select uid, at from events_live where plan = 'p' order by id").all();
    assert.deepEqual(live.map((x) => [x.uid, x.at]), [["u1", "2026-11-01"], ["u2", "2026-11-05"]], "pgschema: events_live: annul hid, the at fix overrode the time");
} finally {
    db.close();
    try { admin.exec(`drop database if exists ${DB_NAME} (force)`); } catch (e) { console.error(`pgschema: could not drop the database ${DB_NAME}: ${e.message}`); process.exitCode = 1; }
    admin.close();
}
console.log("pgschema ok");
