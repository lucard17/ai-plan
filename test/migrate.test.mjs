// migrate.test.mjs — the Postgres schema version: src/migrate.mjs (migrationsIn, migrate, checkSchema) and the `migrate` command.
//
// Needs a Postgres server: PLAN_TEST_PG_URL=postgres://postgres@127.0.0.1:55432/postgres
// Each run creates disposable databases plan_m_<pid>_<rand> (sequential checks) and plan_mr_<pid>_<rand> (a race of two connections)
// and drops them at the end; a failed drop fails the run. No PLAN_TEST_PG_URL: SKIP, exit 0.
//
// Run: node test/migrate.test.mjs → ends with "migrate ok" (a failed check prints "FAIL — migrate: …").
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openPgSync } from "../src/pgsync.mjs";
import { checkSchema, codeSchemaVersion, migrate, migrationsIn, schemaVersion } from "../src/migrate.mjs";

const baseUrl = process.env.PLAN_TEST_PG_URL;
if (!baseUrl) { console.log("migrate SKIP (no PLAN_TEST_PG_URL)"); process.exit(0); }

const HERE = dirname(fileURLToPath(import.meta.url));
const MIG1 = join(HERE, "../src/migrations/001_base.sql");
// the port's working directory has eleven migrations (001 base, 002 co-owners, 003 spaces, 004 boards, 005 draft shares, 006 ext refs, 007 plan snaps, 008 bot leads, 009 promises, 010 acceptance, 011 basis): the code schema version is 11
const CODE_VERSION = 11;
const urlOf = (name) => { const u = new URL(baseUrl); u.pathname = "/" + name; return u.href; };
const rand = () => Math.floor(Math.random() * 1e8).toString(36);
const dbName = "plan_m_" + process.pid + "_" + rand();
const raceName = "plan_mr_" + process.pid + "_" + rand();

const admin = openPgSync(baseUrl);
admin.exec('create database "' + dbName + '"');
admin.exec('create database "' + raceName + '"');
const realName = "plan_mw_" + process.pid + "_" + rand();
admin.exec('create database "' + realName + '"');
const addName = "plan_ma_" + process.pid + "_" + rand(); // additive migrations
const coName = "plan_mc_" + process.pid + "_" + rand(); // 001 → 002 on a database with data
admin.exec('create database "' + coName + '"');
const legacyName = "plan_mg_" + process.pid + "_" + rand(); // plan_schema of the old shape (code before the rule) + a mix of additive/not
admin.exec('create database "' + addName + '"');
admin.exec('create database "' + legacyName + '"');
const db = openPgSync(urlOf(dbName));

let failed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
function assert(cond, msg) { if (!cond) throw new Error("not met: " + msg); }
function eq(a, b, msg) {
    if (a !== b) throw new Error("not met: " + msg + " (expected " + JSON.stringify(b) + ", got " + JSON.stringify(a) + ")");
}
function eqJson(a, b, msg) {
    const x = JSON.stringify(a), y = JSON.stringify(b);
    if (x !== y) throw new Error("not met: " + msg + " (expected " + y + ", got " + x + ")");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errOf = (fn) => { try { fn(); return null; } catch (e) { return String(e && e.message || e); } };

const tmpDirs = [];
const tmpDir = () => { const d = mkdtempSync(join(tmpdir(), "aiplan-migrate-")); tmpDirs.push(d); return d; };
const sqlFile = (dir, name, text) => writeFileSync(join(dir, name), text);
// a copy of the real 001 into a test directory: migrate takes the files from dir
const withBase = (dir) => { sqlFile(dir, "001_base.sql", readFileSync(MIG1, "utf8")); return dir; };

const rows = (conn, sql, ...p) => conn.prepare(sql).all(...p);
const one = (conn, sql, ...p) => conn.prepare(sql).get(...p);
const schemaRows = (conn) => rows(conn, "select version from plan_schema order by version").map((r) => r.version);

// ── pure functions: no live database, but under the same SKIP (one file) ──
test("migrate: migrationsIn and codeSchemaVersion — working directory", () => {
    const files = migrationsIn();
    eq(files.length, CODE_VERSION, "the port has exactly eleven migrations: 001_base.sql, 002_co_owners.sql, 003_spaces.sql, 004_boards.sql, 005_draft_shares.sql, 006_ext_refs.sql, 007_plan_snaps.sql, 008_bot_leads.sql, 009_promises.sql, 010_acceptance.sql, 011_basis.sql");
    eq(files[1].name, "co_owners", "the name of 002 is co_owners");
    eq(files[2].name, "spaces", "the name of 003 is spaces");
    eq(files[3].name, "boards", "the name of 004 is boards");
    eq(files[4].name, "draft_shares", "the name of 005 is draft_shares");
    eq(files[5].name, "ext_refs", "the name of 006 is ext_refs");
    eq(files[6].name, "plan_snaps", "the name of 007 is plan_snaps");
    eq(files[7].name, "bot_leads", "the name of 008 is bot_leads");
    eq(files[8].name, "promises", "the name of 009 is promises");
    eq(files[9].name, "acceptance", "the name of 010 is acceptance");
    eq(files[10].name, "basis", "the name of 011 is basis");
    eq(files[0].version, 1, "the first is version 1");
    eq(files[0].name, "base", "the name of 001 is base");
    eq(files[files.length - 1].version, codeSchemaVersion(), "codeSchemaVersion is the highest version");
    eq(codeSchemaVersion(), CODE_VERSION, "code schema version is 11");
});

test("migrate: a gap or a duplicate file number — refused with the names", () => {
    const g = withBase(tmpDir());
    sqlFile(g, "003_gap.sql", "select 1;");
    let e = errOf(() => migrationsIn(g));
    assert(e && /002/.test(e) && /001_base\.sql/.test(e) && /003_gap\.sql/.test(e), "the gap is named by files: " + e);

    const d = withBase(tmpDir());
    sqlFile(d, "001_dub.sql", "select 1;");
    e = errOf(() => migrationsIn(d));
    assert(e && /001_base\.sql/.test(e) && /001_dub\.sql/.test(e), "the duplicate is named by files: " + e);

    // a file that looks like a migration but does not match the mask: refused with its name (otherwise "schema is current" and it never applies)
    for (const bad of ["002_seq.SQL", "02_seq.sql", "002-seq.sql"]) {
        const b = withBase(tmpDir());
        sqlFile(b, bad, "select 1;");
        e = errOf(() => migrationsIn(b));
        assert(e && e.includes(bad), "not matching the mask — refused with the name " + bad + ": " + e);
    }

    // a directory with only 001: one file, no error
    eq(migrationsIn(withBase(tmpDir())).length, 1, "a directory with only 001 — one file");
});

// ── migrations on a live database (one database, checks in order — the order of the records matters) ──
const d1 = withBase(tmpDir());
test("migrate: fresh database → v1 and all base tables", () => {
    eq(schemaVersion(db), 0, "before migrate — v0");
    const r = migrate(db, { dir: d1 });
    eq(r.from, 0, "from");
    eq(r.to, 1, "to");
    eqJson(r.applied, ["base"], "applied");
    eq(schemaVersion(db), 1, "after migrate — v1");
    eqJson(schemaRows(db), [1], "plan_schema — row v1");
    const at = one(db, "select applied_at from plan_schema where version = 1").applied_at;
    assert(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(String(at)), "applied_at is ISO UTC: " + at);
    // the set of tables and views is the one declared in 001_base.sql (the single source of the list)
    const sql1 = readFileSync(MIG1, "utf8");
    const wantT = [...sql1.matchAll(/^create table (?:if not exists )?(\w+)/gm)].map((m) => m[1]).sort();
    const gotT = rows(db, "select table_name as n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'").map((r) => r.n).sort();
    eqJson(gotT, wantT, "base tables — all from 001");
    const wantV = [...sql1.matchAll(/^create view (\w+)/gm)].map((m) => m[1]).sort();
    const gotV = rows(db, "select table_name as n from information_schema.views where table_schema = 'public'").map((r) => r.n).sort();
    eqJson(gotV, wantV, "views — as in 001");
    // seq is the insertion order instead of rowid: a column + a unique index on items and names
    for (const t of ["items", "names"]) {
        eq(rows(db, "select column_name as c from information_schema.columns where table_schema = 'public' and table_name = ? and column_name = 'seq'", t).length, 1, t + ".seq exists");
        eq(one(db, "select count(*)::int as n from pg_indexes where schemaname = 'public' and tablename = ? and indexname = ? || '_seq'", t, t).n, 1, "index " + t + "_seq");
    }
});

test("migrate: second run — no-op", () => {
    const r = migrate(db, { dir: d1 });
    eqJson({ from: r.from, to: r.to, applied: r.applied }, { from: 1, to: 1, applied: [] }, "no-op on a current database");
    eqJson(schemaRows(db), [1], "plan_schema — still one row");
});

// migration directories for the other checks: d2 = 001+002 (good), d3 = +broken 003, d4 = +good 003
const d2 = withBase(tmpDir());
sqlFile(d2, "002_x.sql", "create table t_mig_x (id integer primary key, v text); insert into t_mig_x values (1, 'x');");
test("migrate: 002 applies once, plan_schema — 2 rows", () => {
    const r = migrate(db, { dir: d2 });
    eq(r.to, 2, "reached v2");
    eqJson(r.applied, ["x"], "applied — x");
    eqJson(schemaRows(db), [1, 2], "plan_schema — v1 and v2");
    eq(one(db, "select count(*)::int as n from t_mig_x").n, 1, "002 applied");
    const r2 = migrate(db, { dir: d2 });
    eqJson(r2.applied, [], "repeat — applies nothing");
    eqJson(schemaRows(db), [1, 2], "no rows added to plan_schema");
});

const d3 = withBase(tmpDir());
sqlFile(d3, "002_x.sql", readFileSync(join(d2, "002_x.sql"), "utf8"));
sqlFile(d3, "003_bad.sql", "create table t_mig_bad (id integer primary key);\ninsert into t_mig_nosuch (a) values (1);\n");
test("migrate: broken 003 — error with the file name, full rollback", () => {
    const e = errOf(() => migrate(db, { dir: d3 }));
    assert(e && /003_bad\.sql/.test(e) && /not applied/.test(e), "the error names the file: " + e);
    eq(one(db, "select to_regclass('public.t_mig_bad') is not null as t").t, false, "the table from the broken migration is not created");
    eqJson(schemaRows(db), [1, 2], "no v3 row in plan_schema");
    eq(schemaVersion(db), 2, "the database version did not change");
    // a repeat after fixing the file passes (the rollback left no traces)
    sqlFile(d3, "003_bad.sql", "select 1;");
    eq(migrate(db, { dir: d3 }).to, 3, "the same number applied after the fix");
});

const d4 = withBase(tmpDir());
sqlFile(d4, "002_x.sql", "create table t_mig_x (id integer primary key, v text);");
sqlFile(d4, "003_c.sql", "create table t_mig_c (id integer primary key);");
test("migrate: checkSchema — database older and newer than the code", () => {
    // database v3 (after the previous check), code from d2 is v2: "newer than code"
    const e = errOf(() => checkSchema(db, { dir: d2 }));
    assert(e && /is newer than code/.test(e) && /v3/.test(e) && /v2/.test(e), "database newer than the code — refused: " + e);
    eqJson(checkSchema(db, { dir: d3 }), { db: 3, code: 3 }, "a current database — { db, code }");
    // "older than code" and PLAN_MIGRATE=auto — on the clean race database (v0 against code v2 from d2)
    const g = openPgSync(urlOf(raceName));
    try {
        eq(schemaVersion(g), 0, "the race database is clean — v0");
        const e2 = errOf(() => checkSchema(g, { dir: d2 }));
        assert(e2 && /is older than code/.test(e2) && /aiplan migrate/.test(e2), "database older than the code — hint aiplan migrate: " + e2);
        process.env.PLAN_MIGRATE = "auto";
        const r = checkSchema(g, { dir: d2 });
        eqJson(r.applied, ["base", "x"], "PLAN_MIGRATE=auto — applied itself");
        eq(schemaVersion(g), 2, "auto migration reached v2");
    } finally { delete process.env.PLAN_MIGRATE; g.close(); }
});

// ── the mark `-- additive` (model "Migrations"): a database newer than the code is accepted when every recorded
// migration above the code version is additive; a non-additive one or a version without a journal record is refused, naming the versions ──
const ADD2 = "-- additive\n-- additive: only adds a table\ncreate table t_mig_add (id integer primary key, v text);";
const dAdd = withBase(tmpDir());
sqlFile(dAdd, "002_add.sql", ADD2);
const dMix = withBase(tmpDir());
sqlFile(dMix, "002_add.sql", ADD2);
sqlFile(dMix, "003_plain.sql", "create table t_mig_plain (id integer primary key);");
const dCode1 = withBase(tmpDir()); // code v1 — older than the databases of the checks below

const dbAdd = openPgSync(urlOf(addName));
test("migrate: the additive mark — the flag is written to plan_schema, 001 is not additive", () => {
    const r = migrate(dbAdd, { dir: dAdd });
    eq(r.to, 2, "the database reached v2");
    eqJson(rows(dbAdd, "select version, additive from plan_schema order by version"),
        [{ version: 1, additive: false }, { version: 2, additive: true }], "plan_schema — additive per row (001 wrote its own row without the flag)");
    eqJson(migrate(dbAdd, { dir: dAdd }).applied, [], "repeat — no-op and no new flag");
});

test("migrate: database newer than the code — accepted when only additive migrations are above the code version", () => {
    eqJson(checkSchema(dbAdd, { dir: dCode1 }), { db: 2, code: 1 }, "database v2 against code v1 — { db, code }");
    dbAdd.close(); // the last use — otherwise the pgsync worker holds the database and the final drop fails
});

const dbLegacy = openPgSync(urlOf(legacyName));
test("migrate: plan_schema of the old shape (code before the rule) — migrate adds the column, rows intact", () => {
    // an old journal: the first Postgres code and 001 itself created (version, applied_at) without additive
    dbLegacy.exec("create table plan_schema (version integer primary key, applied_at text not null)");
    dbLegacy.exec("insert into plan_schema values (1, '2026-11-24T00:00:00.000Z')");
    eq(schemaVersion(dbLegacy), 1, "a journal of the old shape — the version is visible");
    const r = migrate(dbLegacy, { dir: dMix });
    eq(r.to, 3, "reached v3 (003 has no mark)");
    eqJson(rows(dbLegacy, "select version, additive from plan_schema order by version"),
        [{ version: 1, additive: false }, { version: 2, additive: true }, { version: 3, additive: false }],
        "the column is added, the old row kept (default false), new ones with flags");
});

test("migrate: a non-additive migration above the code version — refused with both versions and the culprit", () => {
    const e = errOf(() => checkSchema(dbLegacy, { dir: dCode1 }));
    assert(e && /is newer than code/.test(e) && /v3/.test(e) && /v1/.test(e), "the refusal names the database and code versions: " + e);
    assert(e && /without the additive mark/.test(e) && /v3/.test(e), "the refusal names the non-additive migration: " + e);
    assert(!e.includes("v2"), "no v2 in the refusal — it is additive: " + e);
    dbLegacy.close(); // the last use — otherwise the pgsync worker holds the database and the final drop fails
});

test("migrate: working directory — a clean database reaches the code version (v2), repeat is a no-op", () => {
    const w = openPgSync(urlOf(realName));
    try {
        const code = codeSchemaVersion();
        eq(code, CODE_VERSION, "code version is 11");
        const r = migrate(w);
        eq(r.from, 0, "from"); eq(r.to, code, "to — the code version");
        eqJson(r.applied, ["base", "co_owners", "spaces", "boards", "draft_shares", "ext_refs", "plan_snaps", "bot_leads", "promises", "acceptance", "basis"], "applied — base, co_owners, spaces, boards, draft_shares, ext_refs, plan_snaps, bot_leads, promises, acceptance and basis");
        eqJson(migrate(w).applied, [], "repeat — nothing");
        eqJson(checkSchema(w), { db: code, code }, "checkSchema — current");
    } finally { w.close(); }
});

test("migrate: 001 → 002 (co-owners) on a database with data — additive, the old data and its rights are untouched, the journal is empty and append-only", () => {
    const w = openPgSync(urlOf(coName));
    try {
        const only1 = withBase(tmpDir());
        eq(migrate(w, { dir: only1 }).to, 1, "the database is at 001");
        w.prepare("insert into plans (name, title, created_at, owner_user_id, uid) values ('epic', 'Epic', '2026-01-01', '7', 'aaaaaaaa-0000-4000-8000-000000000001')").run();
        const r = migrate(w);
        eqJson({ from: r.from, to: r.to, applied: r.applied }, { from: 1, to: 11, applied: ["co_owners", "spaces", "boards", "draft_shares", "ext_refs", "plan_snaps", "bot_leads", "promises", "acceptance", "basis"] }, "002…011 applied on top of 001");
        eq(one(w, "select additive from plan_schema where version = 2").additive, true, "002 is recorded as additive");
        eq(one(w, "select count(*)::int as n from plan_owner_marks").n, 0, "the journal is empty: nothing changes for existing plans");
        eq(one(w, "select owner_user_id from plans where name = 'epic'").owner_user_id, "7", "the plan keeps its single owner");
        eq(one(w, "select additive from plan_schema where version = 3").additive, true, "003 is recorded as additive");
        eq(one(w, "select additive from plan_schema where version = 5").additive, true, "005 (draft shares) is recorded as additive");
        // 005 → 006 on a populated base: the journal of external references is added, empty and append-only
        eq(one(w, "select additive from plan_schema where version = 6").additive, true, "006 (ext refs) is recorded as additive");
        eq(one(w, "select count(*)::int as n from ext_refs").n, 0, "the ext_refs journal is empty: nothing changes for existing rows");
        w.prepare("insert into ext_refs (uid, kind, ext_id, target_type, target_uid, recorded_at) values ('r1', 'mm-post', '1', 'plan', 'aaaaaaaa-0000-4000-8000-000000000001', '2026-01-02')").run();
        assert(/unique|duplicate/i.test(errOf(() => w.prepare("insert into ext_refs (uid, kind, ext_id, target_type, target_uid, recorded_at) values ('r2', 'mm-post', '1', 'plan', 'aaaaaaaa-0000-4000-8000-000000000002', '2026-01-02')").run())), "one external id points to at most one target");
        assert(/append-only/.test(errOf(() => w.prepare("update ext_refs set ext_id = '2'").run())), "ext_refs update is refused");
        assert(/append-only/.test(errOf(() => w.prepare("delete from ext_refs").run())), "ext_refs delete is refused");
        // 006 → 007 on a populated base: the journal of plan snapshots is added, empty and append-only; a name is unique per plan
        eq(one(w, "select additive from plan_schema where version = 7").additive, true, "007 (plan snaps) is recorded as additive");
        eq(one(w, "select count(*)::int as n from plan_snaps").n, 0, "the plan_snaps journal is empty: nothing changes for existing rows");
        w.prepare("insert into plan_snaps (uid, plan_uid, name, at, structure, rows, recorded_at) values ('s1', 'aaaaaaaa-0000-4000-8000-000000000001', 'v1', '2026-01-02T00:00:00.000Z', '{}', '{}', '2026-01-02')").run();
        assert(/unique|duplicate/i.test(errOf(() => w.prepare("insert into plan_snaps (uid, plan_uid, name, at, structure, rows, recorded_at) values ('s2', 'aaaaaaaa-0000-4000-8000-000000000001', 'v1', '2026-01-03T00:00:00.000Z', '{}', '{}', '2026-01-03')").run())), "a snapshot name is unique per plan");
        assert(/append-only/.test(errOf(() => w.prepare("update plan_snaps set why = 'x'").run())), "plan_snaps update is refused");
        assert(/append-only/.test(errOf(() => w.prepare("delete from plan_snaps").run())), "plan_snaps delete is refused");
        // 007 → 008 on a populated base: the lead journal of bots is added, empty and append-only (a change of the lead is a new row)
        eq(one(w, "select additive from plan_schema where version = 8").additive, true, "008 (bot leads) is recorded as additive");
        eq(one(w, "select count(*)::int as n from bot_leads").n, 0, "the bot_leads journal is empty: nothing changes for existing rows");
        w.prepare("insert into bot_leads (bot_user_id, lead_user_id, since, recorded_at) values ('41', '31', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')").run();
        assert(/append-only/.test(errOf(() => w.prepare("update bot_leads set lead_user_id = '32'").run())), "bot_leads update is refused");
        assert(/append-only/.test(errOf(() => w.prepare("delete from bot_leads").run())), "bot_leads delete is refused");
        // 008 → 009 on a populated base: the promises journal is added, empty and append-only (the last record of a target wins)
        eq(one(w, "select additive from plan_schema where version = 9").additive, true, "009 (promises) is recorded as additive");
        eq(one(w, "select count(*)::int as n from promises").n, 0, "the promises journal is empty: nothing changes for existing rows");
        w.prepare("insert into promises (uid, target_type, target_uid, plan_uid, hours, due, due_tz, why, recorded_at) values ('p1', 'plan', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 6, '2026-12-15T18:00:00+03:00', 'Europe/Moscow', 'w', '2026-01-02T00:00:00.000Z')").run();
        assert(/unique|duplicate/i.test(errOf(() => w.prepare("insert into promises (uid, target_type, target_uid, plan_uid, why, recorded_at) values ('p1', 'plan', 'x', 'y', 'w', '2026-01-02')").run())), "a promise uid is unique");
        assert(/append-only/.test(errOf(() => w.prepare("update promises set why = 'x'").run())), "promises update is refused");
        assert(/append-only/.test(errOf(() => w.prepare("delete from promises").run())), "promises delete is refused");
        // 009 → 010 on a populated base: the acceptance columns of items are added, null for the stages already there (done closes them as before)
        eq(one(w, "select additive from plan_schema where version = 10").additive, true, "010 (acceptance) is recorded as additive");
        // 010 → 011: events.basis is added, null for the events already there; 1…500 characters or null
        eq(one(w, "select additive from plan_schema where version = 11").additive, true, "011 (basis) is recorded as additive");
        eq(one(w, "select is_nullable y from information_schema.columns where table_name = 'events' and column_name = 'basis'").y, "YES", "events.basis is nullable: an old writer leaves it null");
        eqJson(rows(w, "select column_name n, is_nullable y from information_schema.columns where table_name = 'items' and column_name in ('check_kind', 'checker', 'checker_uid', 'check_set_at') order by column_name").map((r) => `${r.n}:${r.y}`),
            ["check_kind:YES", "check_set_at:YES", "checker:YES", "checker_uid:YES"], "the four acceptance columns of items are nullable");
        w.prepare("insert into items (plan, key, track, title, dur, sort, uid) values ('epic', 'a', 'T', 'A', 1, 1, 'aaaaaaaa-0000-4000-8000-000000000002')").run();
        eqJson(one(w, "select check_kind, checker, checker_uid, check_set_at from items where key = 'a'"), { check_kind: null, checker: null, checker_uid: null, check_set_at: null }, "a stage of the old base keeps nulls: an old plan does not change");
        assert(/check_kind/.test(errOf(() => w.prepare("update items set check_kind = 'mail' where key = 'a'").run())), "the kind is one of mr | protocol | schema | research | decision");
        w.prepare("update items set check_kind = 'mr', checker = 'lead', checker_uid = 'aaaaaaaa-0000-4000-8000-000000000003', check_set_at = '2026-12-01T00:00:00.000Z' where key = 'a'").run();
        eqJson(one(w, "select check_kind, checker, check_set_at from items where key = 'a'"), { check_kind: "mr", checker: "lead", check_set_at: "2026-12-01T00:00:00.000Z" }, "the columns take what the new code writes");
        eq(one(w, "select key, parent_uid from spaces").key, "root", "003 creates the root space");
        eq(one(w, "select space_uid from plans where name = 'epic'").space_uid, null, "an existing plan stays with space_uid null: it belongs to the root");
        assert(/append-only/.test(errOf(() => { w.prepare("insert into space_marks (uid, space_uid, ev, why, at, recorded_at) values ('m1', '00000000-0000-4000-8000-000000000001', 'close', 'w', 'a', 'b')").run(); w.prepare("update space_marks set why = 'x'").run(); })), "space journals are append-only");
        assert(/unique|duplicate/i.test(errOf(() => w.prepare("insert into spaces (uid, key, title, created_at) values ('r2', 'root2', 'x', 'a')").run())), "a second root is refused");
        w.prepare("insert into plan_owner_marks (uid, plan_uid, account_id, ev, why, at, recorded_at) values ('u1', 'aaaaaaaa-0000-4000-8000-000000000001', '8', 'grant', 'w', '2026-01-02', '2026-01-02T00:00:00Z')").run();
        assert(/append-only/.test(errOf(() => w.prepare("update plan_owner_marks set why = 'x'").run())), "update is refused");
        assert(/append-only/.test(errOf(() => w.prepare("delete from plan_owner_marks").run())), "delete is refused");
    } finally { w.close(); }
});

test("migrate: two migrate calls from two connections at once — applied exactly once (advisory lock)", async () => {
    // the race database is at v2 after the previous checks; two processes compete for v3 (d4)
    const dir = tmpDir();
    const script = join(dir, "race.mjs");
    sqlFile(dir, "race.mjs", [
        `import { openPgSync } from ${JSON.stringify(new URL("../src/pgsync.mjs", import.meta.url).href)};`,
        `import { migrate } from ${JSON.stringify(new URL("../src/migrate.mjs", import.meta.url).href)};`,
        `const db = openPgSync(process.argv[2]);`,
        `try { console.log(JSON.stringify(migrate(db, { dir: process.argv[3] }))); }`,
        `catch (e) { console.error(String(e && e.message)); process.exitCode = 1; }`,
        `finally { db.close(); }`,
    ].join("\n"));
    const child = () => new Promise((res) => {
        const p = spawn(process.execPath, [script, urlOf(raceName), d4], { timeout: 60000 });
        let out = "", err = "";
        p.stdout.on("data", (d) => { out += d; });
        p.stderr.on("data", (d) => { err += d; });
        p.on("exit", (code) => res({ code, out, err }));
    });
    const out = await Promise.all([child(), child()]);
    for (const r of out) {
        eq(r.code, 0, "both racers passed without errors (stderr: " + r.err.slice(0, 200) + ")");
        const j = JSON.parse(r.out);
        eq(j.to, 3, "both reached v3");
        assert(Array.isArray(j.applied), "the result is { from, to, applied }");
    }
    eq(out.filter((r) => JSON.parse(r.out).applied.includes("c")).length, 1, "exactly one of the two applied 003");
    const race = openPgSync(urlOf(raceName));
    try {
        eqJson(schemaRows(race), [1, 2, 3], "plan_schema — one row per version, no duplicates");
        eq(one(race, "select to_regclass('public.t_mig_c') is not null as t").t, true, "t_mig_c exists");
    } finally { race.close(); }
});

// ── run in order: the checks share a database, the order is the order of the records ──
for (const [name, fn] of tests) {
    try {
        await fn();
        console.log("  ok —", name);
    } catch (e) {
        failed++;
        console.error("FAIL —", name, "\n", (e && e.stack) || e);
    }
}

try {
    db.close();
    await sleep(200); // worker.terminate() is asynchronous — the backends must release the databases
    for (const name of [dbName, raceName, realName, addName, legacyName, coName]) {
        for (let i = 0; ; i++) {
            try { admin.exec('drop database if exists "' + name + '"'); break; }
            catch (e) {
                if (i >= 10) throw e;
                await sleep(200); // still holding connections — wait
            }
        }
    }
} catch (e) {
    console.error("could not drop the test databases: " + e.message);
    failed++; // leftover databases on the machine are a failure, not a green "migrate ok"
}
admin.close();
for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });

if (failed) {
    console.log("migrate FAILED: " + failed + " of " + tests.length);
    process.exitCode = 1;
} else {
    console.log("migrate ok");
}
