// migrate.mjs — the Postgres schema version: files migrations/NNN_<name>.sql + the plan_schema journal.
//
//   migrationsIn(dir)        → [{ version, name, file }] by ascending version; a gap or a duplicate number is an error with the file names
//   codeSchemaVersion(dir)   → the highest version in migrations/, the schema version of this code
//   schemaVersion(db)        → the database version; 0 if there is no plan_schema yet
//   isAdditiveMigration(sql) → whether a migration is additive: the line `-- additive` in the header (in the comments before the first SQL line)
//   migrate(db, { dir })     → applies the missing migrations: each one is a separate transaction under pg_advisory_xact_lock (one
//                              migration per database at a time, a second process waits and re-reads the version); the version is written
//                              to plan_schema (version, applied_at, additive). A migration error rolls back that migration as a whole
//                              (no objects, no version row) and is an error with the file name. Returns { from, to, applied: [names] }
//   checkSchema(db, { dir }) → { db, code }; a database older than the code is refused with the hint aiplan migrate, PLAN_MIGRATE=auto applies
//                              it itself; a database newer than the code is accepted only if all migration records above the code version are marked
//                              additive, otherwise refused, naming both versions and the migrations that cannot be reversed
//
// db is the pgsync interface (openPgSync): prepare/exec with "?". Append-only migrations (design "Schema and migrations"): an applied
// file is not edited, the database is not rolled back; old code stays compatible with a new schema thanks to add column. The mark `-- additive`
// in the file header promises the same property for the whole migration (new objects only): code that knows the rule
// opens a database newer than itself too, when everything above it is additive, so "rollback = the previous image" survives such a migration. Code
// written before the rule (the first Postgres image) always refuses a newer database; rolling it out over a migration means restoring a dump
// (deploy/README.md). The rule is in the model ("Migrations"); the regression is old_pg_scenario in the CLI suite.
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(HERE, "migrations");
// the advisory lock key of migrations is a constant: everyone migrating this database waits for each other on it (pg_advisory_xact_lock)
export const MIGRATE_LOCK_KEY = 7482931;

// files NNN_<name>.sql by ascending number; a gap or a duplicate is refused with the names (a silently skipped migration is a schema missing part of an object)
export function migrationsIn(dir = MIGRATIONS_DIR) {
    const found = [];
    for (const f of readdirSync(dir).sort()) {
        const m = /^(\d{3})_([A-Za-z0-9][A-Za-z0-9_]*)\.sql$/.exec(f);
        // looks like a migration but does not match the mask (002_x.SQL, 02_x.sql, 002-x.sql): refused, otherwise a mistyped newest migration is invisible
        if (!m) { if (/^\d|\.sql$/i.test(f)) throw new Error(`migrations in ${dir}: «${f}» does not match the mask NNN_<name>.sql`); continue; }
        found.push({ version: Number(m[1]), name: m[2], file: join(dir, f) });
    }
    found.sort((a, b) => a.version - b.version);
    const dups = new Map();
    for (const f of found) (dups.get(f.version) ?? dups.set(f.version, []).get(f.version)).push(basename(f.file));
    const dupList = [...dups].filter(([, files]) => files.length > 1).map(([v, files]) => `number ${String(v).padStart(3, "0")} (${files.join(", ")})`);
    if (dupList.length) throw new Error("migrations: " + dupList.join("; "));
    const have = new Set(found.map((f) => f.version));
    const gaps = [];
    for (let v = 1; v <= (found.length ? found[found.length - 1].version : 0); v++) if (!have.has(v)) gaps.push(String(v).padStart(3, "0"));
    if (gaps.length) throw new Error(`migrations in ${dir}: missing number ${gaps.join(", ")} (present: ${found.map((f) => basename(f.file)).join(", ")})`);
    return found;
}

export function codeSchemaVersion(dir = MIGRATIONS_DIR) {
    const files = migrationsIn(dir);
    return files.length ? files[files.length - 1].version : 0;
}

// the mark "-- additive" in the file header (exactly this line, before the first SQL line) is a promise: the migration only adds
// objects (table/column/index) and does not touch what the previous code sees. Empty lines do not end the header; the header
// ends at the first SQL; a line "-- additive" outside the header means nothing (a note in the middle of a file is not a promise)
export function isAdditiveMigration(text) {
    for (const line of String(text).split(/\r?\n/)) {
        const t = line.trim();
        if (t === "") continue;
        if (!t.startsWith("--")) return false;
        if (t === "-- additive") return true;
    }
    return false;
}

export function schemaVersion(db) {
    if (!db.prepare("select to_regclass('public.plan_schema') is not null as t").get().t) return 0;
    return db.prepare("select coalesce(max(version), 0)::int as v from plan_schema").get().v;
}

const isoNow = () => new Date().toISOString(); // the same ISO UTC (ms) as at/recorded_at in the code

export function migrate(db, { dir = MIGRATIONS_DIR } = {}) {
    const files = migrationsIn(dir);
    const from = schemaVersion(db);
    let to = from;
    const applied = [];
    for (const f of files) {
        if (f.version <= to) continue;
        db.exec("begin");
        try {
            // a lock for the whole migration transaction: a parallel migrate waits and after waiting re-reads the version, so it does not apply twice
            db.prepare("select pg_advisory_xact_lock(?::bigint)").run(MIGRATE_LOCK_KEY);
            const cur = schemaVersion(db);
            if (cur >= f.version) { db.exec("rollback"); if (cur > to) to = cur; continue; }
            db.exec("create table if not exists plan_schema (version integer primary key, applied_at text not null)");
            const sql = readFileSync(f.file, "utf8");
            const additive = isAdditiveMigration(sql);
            db.exec(sql);
            // the additive column comes after the file: 001 writes its own row (version, applied_at) with a bare VALUES of two columns,
            // and databases of code before the rule are two-column too; ALTER is idempotent, the previous code does not read the column
            // and writes the previous list, so default false matches what it would write
            db.exec("alter table plan_schema add column if not exists additive boolean not null default false");
            // 001_base.sql writes the version itself (a database it set up without aiplan migrate): do not argue with it;
            // its row is additive=false, and that is right: base sets up the schema, it does not add to an unknown one
            if (!db.prepare("select 1 as x from plan_schema where version = ?").get(f.version))
                db.prepare("insert into plan_schema (version, applied_at, additive) values (?, ?, ?)").run(f.version, isoNow(), additive);
            db.exec("commit");
            applied.push(f.name);
            to = f.version;
        } catch (e) {
            try { db.exec("rollback"); } catch { /* connection lost: the server has already closed the transaction */ }
            throw new Error(`migration ${basename(f.file)} not applied: ${e.message}`);
        }
    }
    return { from, to, applied };
}

export function checkSchema(db, { dir = MIGRATIONS_DIR } = {}) {
    const code = codeSchemaVersion(dir);
    const n = schemaVersion(db);
    if (n > code) {
        // database newer than the code (the model, "Migrations"): accepted only if every migration recorded above the version
        // of this code is marked additive: it only added objects and did not touch what the code already sees; so
        // the previous code can handle the database, and "rollback = the previous image" survives such a migration. A version without a journal
        // row or without the mark is refused, naming both versions and the culprits: without a record compatibility cannot be promised
        // (code from before the rule also leaves no such record, which is why that code refuses a newer database itself).
        const additive = new Set(db.prepare("select version from plan_schema where version > ? and additive").all(code).map((r) => r.version));
        const bad = [];
        for (let v = code + 1; v <= n; v++) if (!additive.has(v)) bad.push("v" + v);
        if (!bad.length) return { db: n, code };
        throw new Error(`database schema v${n} is newer than code v${code}: update plan; migrations above v${code} without the additive mark: ${bad.join(", ")}`);
    }
    if (n < code) {
        if (process.env.PLAN_MIGRATE === "auto") return migrate(db, { dir });
        throw new Error(`database schema v${n} is older than code v${code}: aiplan migrate`);
    }
    return { db: n, code };
}
