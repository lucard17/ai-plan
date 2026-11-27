// pgdb.mjs — helper of the plan.test.sh regression on Postgres.
// The database is postgres(ql)://… through pgsync (src/pgsync.mjs); any other address is refused (there is no SQLite engine).
// Modes:
//   createdb <admin-url> <name> <template> — create database <name> template <template> (admin is PLAN_TEST_PG_URL);
//                                            idempotent: if a database with that name exists, does nothing (newdb is called
//                                            from $(…), where the bash cache is lost, and a repeat must find the ready database)
//   dropdb <admin-url> <name>…             — drop database if exists … (force); any failure: stderr + code 1
//   droplike <admin-url> <prefix>          — drop all databases whose name starts with <prefix> (regex ^prefix, not LIKE:
//                                            "_" in LIKE is a one-character wildcard and would catch another run)
//   url <admin-url> <name>                 — connection string to the database <name> on the same server
//   exec <db> <sql>                        — SQL past the CLI (several statements, no parameters), for dbx in the regression
//   get <db> <sql>                         — the first value of the first row (empty output: "no row", code 1)
//   rows <db> <sql>                        — all rows of a select as a JSON array ([{"column":"value"}]), for checks of
//                                            "several whole rows" in the regression (both engines print the same)
//   loop <db> <n> <insert-sql>             — n runs of one insert in one transaction; tokens in the text:
//                                            __I__ (number), __ISO__ (now ISO), __UUID__ (crypto.randomUUID), substituted as text
import { randomUUID } from "node:crypto";
import { openPgSync } from "../../src/pgsync.mjs";
const isPg = (x) => /^postgres(ql)?:\/\//.test(String(x ?? ""));
const NAME_RE = /^[a-z_][a-z0-9_]{0,60}$/;
const die = (m) => { console.error(`pgdb: ${m}`); process.exit(1); };
const [mode, ...args] = process.argv.slice(2);
const adminUrl = () => { if (!isPg(args[0])) die(`${mode}: admin must be a postgres:// url`); return args[0]; };
const open = (db) => (isPg(db) ? openPgSync(db) : die(`${mode}: the database is a postgres:// url, not «${db}»`));
try {
    if (mode === "createdb" || mode === "dropdb" || mode === "droplike") {
        const admin = openPgSync(adminUrl());
        if (mode === "createdb") {
            if (!NAME_RE.test(args[1] ?? "") || !NAME_RE.test(args[2] ?? "")) die(`createdb: database/template name in lowercase, [a-z0-9_]: ${args[1]} / ${args[2]}`);
            // a repeat is not an error: $(newdb …) lives in a subshell, the newdb cache is lost there, and the deterministic
            // name of the run comes here in a second call: it must find the database, not hit "already exists"
            if (!admin.prepare("select 1 from pg_database where datname = ?").get(args[1]))
                admin.exec(`create database ${args[1]} template ${args[2]}`);
        } else if (mode === "droplike") {
            const prefix = args[1] ?? "";
            if (!NAME_RE.test(prefix)) die(`droplike: the prefix is lowercase [a-z0-9_]: ${prefix}`);
            let bad = null;
            // ^prefix as a regex, not LIKE: "_" in LIKE is a wildcard, "plan_sh_12_" would catch the database of the run with pid 1234
            for (const r of admin.prepare("select datname from pg_database where datname ~ ? order by datname").all("^" + prefix)) {
                try { admin.exec(`drop database if exists ${r.datname} (force)`); } catch (e) { bad ??= `${r.datname}: ${e.message}`; }
            }
            if (bad) die(`databases not dropped: ${bad}`);
        } else {
            let bad = null;
            for (const n of args.slice(1)) {
                if (!NAME_RE.test(n)) { bad ??= `${n}: not a database name`; continue; }
                try { admin.exec(`drop database if exists ${n} (force)`); } catch (e) { bad ??= `${n}: ${e.message}`; }
            }
            if (bad) die(`databases not dropped: ${bad}`);
        }
    } else if (mode === "url") {
        if (!NAME_RE.test(args[1] ?? "")) die(`url: not a database name: ${args[1]}`);
        const u = new URL(adminUrl()); u.pathname = `/${args[1]}`; process.stdout.write(u.href);
    } else if (mode === "exec") {
        open(args[0]).exec(args[1]);
    } else if (mode === "get") {
        const row = open(args[0]).prepare(args[1]).get();
        if (!row) die(`get: no row: ${args[1]}`);
        process.stdout.write(String(Object.values(row)[0]));
    } else if (mode === "rows") {
        process.stdout.write(JSON.stringify(open(args[0]).prepare(args[1]).all()));
    } else if (mode === "loop") {
        const db = open(args[0]), n = Number(args[1]);
        if (!Number.isInteger(n) || n < 1) die(`loop: N is an integer > 0, not ${args[1]}`);
        const fill = (i) => args[2].replaceAll("__I__", String(i)).replaceAll("__ISO__", new Date().toISOString()).replaceAll("__UUID__", randomUUID());
        db.exec("begin");
        try { for (let i = 1; i <= n; i++) db.exec(fill(i)); db.exec("commit"); }
        catch (e) { try { db.exec("rollback"); } catch { /* the connection is already lost */ } throw e; }
    } else {
        die(`unknown mode ${mode} (createdb|dropdb|droplike|url|exec|get|rows|loop)`);
    }
    process.exit(0);
} catch (e) { die(`${mode}: ${e?.message ?? e}`); }
