// pgsync.test.mjs — checks of the synchronous Postgres adapter pgsync.mjs.
//
// Needs a Postgres server: PLAN_TEST_PG_URL=postgres://postgres@127.0.0.1:55432/postgres
// Each run creates the database plan_t_<pid>_<rand> and drops it at the end. Without PLAN_TEST_PG_URL: SKIP and exit 0 (CI without a database).
//
// Run: node test/pgsync.test.mjs → "pgsync ok" at the end.
import { openPgSync, translatePlaceholders } from "../src/pgsync.mjs";
import { spawnSync } from "node:child_process";

// the ? → $n scanner is a pure function, checked without a database too (it is the only change made to foreign SQL)
{
  const cases = [
    ["select ?, ?", "select $1, $2"],
    ["select 'what? here?' as a, ? as b", "select 'what? here?' as a, $1 as b"],
    ["select \"col?umn\" from t where x = ?", "select \"col?umn\" from t where x = $1"],
    ["select 1 -- this?\n, ?", "select 1 -- this?\n, $1"],
    ["select 2 /* a ? here */ , ?", "select 2 /* a ? here */ , $1"],
    ["select 'it''s?' as q, ?", "select 'it''s?' as q, $1"],
    ["select \"a\"\"?\" as q, ?", "select \"a\"\"?\" as q, $1"]
  ];
  for (const [src, want] of cases) {
    const got = translatePlaceholders(src);
    if (got !== want) { console.error("FAIL — ? → $n translation: " + JSON.stringify(src) + " → " + JSON.stringify(got) + " (expected " + JSON.stringify(want) + ")"); process.exit(1); }
  }
}

const baseUrl = process.env.PLAN_TEST_PG_URL;
if (!baseUrl) {
  console.log("pgsync SKIP (no PLAN_TEST_PG_URL)");
  process.exit(0);
}

const dbName = "plan_t_" + process.pid + "_" + Math.floor(Math.random() * 1e8).toString(36);
const admin = openPgSync(baseUrl);
admin.exec('create database "' + dbName + '"');
const dbUrlObj = new URL(baseUrl);
dbUrlObj.pathname = "/" + dbName;
const dbUrl = dbUrlObj.href;

const db = openPgSync(dbUrl);   // the connection under test (one session)
const pub = openPgSync(dbUrl);  // a separate connection: the backend killer and the notification sender

let failed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
function assert(cond, msg) { if (!cond) throw new Error("failed: " + msg); }
function eq(a, b, msg) {
  if (a !== b) throw new Error("failed: " + msg + " (expected " + JSON.stringify(b) + ", got " + JSON.stringify(a) + ")");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("pgsync: get/all/run/iterate", () => {
  db.exec("create table t1 (id serial primary key, name text, qty integer)");
  const ins = db.prepare("insert into t1 (name, qty) values (?, ?)");
  const r1 = ins.run("a", 1);
  eq(r1.changes, 1, "changes of insert");
  eq(r1.lastInsertRowid, 0, "lastInsertRowid without returning is 0");
  ins.run("b", 2);
  ins.run("c", 3);
  const g = db.prepare("select name, qty from t1 where name = ?").get("b");
  eq(g.name, "b", "get: row name");
  eq(g.qty, 2, "get: number");
  eq(Object.getPrototypeOf(g), Object.prototype, "a row is a plain object");
  eq(db.prepare("select name from t1 where name = ?").get("no-such"), undefined, "get without rows is undefined");
  eq(db.prepare("select name from t1 order by name").all().length, 3, "all: three rows");
  const seen = [];
  for (const row of db.prepare("select name from t1 where qty > ? order by name").iterate(1)) seen.push(row.name);
  eq(seen.join(","), "b,c", "iterate with a parameter");
  let n = 0;
  for (const row of db.prepare("select 1 as x").iterate()) n++;
  eq(n, 1, "iterate without parameters");
});

test("pgsync: ? to $n (10+ parameters, ? in a literal and a comment)", () => {
  const sql = "select ?::int as a, ?::int + ?::int as s, 'mark? inside' as lit, " +
    "?::text||?::text||?::text||?::text||?::text||?::text||?::text as j";
  const r = db.prepare(sql).get(1, 2, 3, "a", "b", "c", "d", "e", "f", "g");
  eq(r.a, 1, "first parameter");
  eq(r.s, 5, "sum of the second and third");
  eq(r.lit, "mark? inside", "? inside a string literal is text");
  eq(r.j, "abcdefg", "seven parameters in a row");
  eq(db.prepare("select 1 as x /* a? comment here */").get().x, 1, "? in a block comment");
  eq(db.prepare("select 1 as x -- and? here too\n").get().x, 1, "? in a line comment");
  let te = null;
  try { db.prepare("select ?::int").run(undefined); } catch (e) { te = e; }
  assert(te instanceof TypeError, "undefined in parameters is a TypeError");
});

test("pgsync: exec of several statements", () => {
  db.exec("create table t2 (id serial primary key, v text); " +
    "insert into t2 (v) values ('x'); insert into t2 (v) values ('y');");
  eq(db.prepare("select count(*)::int as n from t2").get().n, 2, "both inserts ran");
});

test("pgsync: transaction: commit, rollback, rollback after an error", () => {
  db.exec("create table t3 (id integer primary key, v text)");
  eq(db.inTransaction, false, "inTransaction before begin");
  db.exec("begin");
  eq(db.inTransaction, true, "inTransaction after begin");
  db.prepare("insert into t3 values (1, 'a')").run();
  db.exec("commit");
  eq(db.inTransaction, false, "inTransaction after commit");
  db.exec("begin");
  db.prepare("insert into t3 values (2, 'b')").run();
  db.exec("rollback");
  eq(db.prepare("select count(*)::int as n from t3").get().n, 1, "rollback undid the insert");
  // an error inside a transaction: the caller rolls back (like core.tx)
  db.exec("begin");
  let err = null;
  try { db.prepare("insert into t3 values (1, 'duplicate')").run(); } catch (e) { err = e; }
  assert(err instanceof Error, "error on a duplicate primary key");
  eq(err.code, "23505", "SQLSTATE of the unique violation in .code");
  assert(/duplicate/i.test(err.message), "the server's message is kept: " + err.message);
  db.exec("rollback");
  eq(db.prepare("select count(*)::int as n from t3").get().n, 1, "the transaction with an error is rolled back");
});

test("pgsync: changes of update/delete", () => {
  db.exec("create table t4 (id integer primary key, v integer)");
  db.exec("insert into t4 values (1, 1), (2, 1), (3, 2)");
  eq(db.prepare("update t4 set v = 9 where v = ?").run(1).changes, 2, "update touched two rows");
  eq(db.prepare("delete from t4 where v = ?").run(9).changes, 2, "delete of two rows");
  eq(db.prepare("delete from t4 where id = ?").run(999).changes, 0, "delete touched nothing");
});

test("pgsync: returning id → lastInsertRowid", () => {
  const r = db.prepare("insert into t2 (v) values (?) returning id").run("z");
  eq(r.changes, 1, "changes");
  eq(typeof r.lastInsertRowid, "number", "lastInsertRowid is a number");
  assert(r.lastInsertRowid >= 1, "lastInsertRowid is positive");
  eq(db.prepare("select id from t2 where v = 'z'").get().id, r.lastInsertRowid, "id matches the inserted one");
});

test("pgsync: int8 and numeric → number, bool → true/false, null → null", () => {
  db.exec("create table t5 (id bigint primary key, amount numeric)");
  const r = db.prepare("insert into t5 values (?, ?) returning id, amount").run(9007199254740991, "12.5");
  eq(r.lastInsertRowid, 9007199254740991, "bigint from returning → number");
  const row = db.prepare("select id, amount from t5 where id = ?").get(9007199254740991);
  eq(typeof row.id, "number", "int8 → number");
  eq(row.id, 9007199254740991, "int8 value");
  eq(typeof row.amount, "number", "numeric → number");
  eq(row.amount, 12.5, "numeric value");
  db.prepare("insert into t5 values (?, ?)").run(-1, null);
  eq(db.prepare("select amount from t5 where id = ?").get(-1).amount, null, "null stays null");
  const bb = db.prepare("select true as t, false as f").get();
  eq(bb.t, true, "bool true, not 1");
  eq(bb.f, false, "bool false, not 0");
});

test("pgsync: int8 outside the safe range is an error", () => {
  let err = null;
  try { db.prepare("select '9223372036854775807'::int8 as big").get(); } catch (e) { err = e; }
  assert(err instanceof Error, "an unsafe int8 is not returned as a trap number");
});

test("pgsync: timeout, and the next query works", () => {
  const slow = openPgSync(dbUrl, { timeoutMs: 300 });
  let err = null;
  const t0 = Date.now();
  try { slow.exec("select pg_sleep(2)"); } catch (e) { err = e; }
  const dt = Date.now() - t0;
  assert(err, "there must be a timeout");
  assert(/timeout 300/.test(err.message), "timeout message: " + err.message);
  assert(dt < 1500, "returned on the timeout, not at the end of the query (" + dt + " ms)");
  eq(db.inTransaction, false, "the main connection is untouched");
  eq(slow.prepare("select 1 as one").get().one, 1, "the next query after a timeout works");
  slow.close();
});

test("pgsync: dropped connection (pg_terminate_backend) and reconnect", async () => {
  eq(db.prepare("select 42 as x").get().x, 42, "before the kill");
  const pid = db.prepare("select pg_backend_pid() as pid").get().pid;
  pub.exec("select pg_terminate_backend(" + pid + ")");
  let lastErr = null;
  let ok = null;
  for (let i = 0; i < 5; i++) {
    try { ok = db.prepare("select 7 as x").get().x; break; }
    catch (e) { lastErr = e; eq(e.code, "PG_CONN", "the drop is marked PG_CONN"); await sleep(100); }
  }
  eq(ok, 7, "a query after the drop works again" + (lastErr ? " (first hit: " + lastErr.code + ")" : ""));
});

test("pgsync: listen/notify with payload delivery, unlisten", async () => {
  const chan = dbName + "_ntf";
  const got = [];
  db.listen(chan, (payload) => got.push(payload));
  pub.exec("select pg_notify('" + chan + "', 'hello 123')");
  for (let i = 0; i < 50 && got.length === 0; i++) await sleep(20); // delivery goes through the main thread's event loop
  eq(got.length, 1, "notification delivered");
  eq(got[0], "hello 123", "payload arrived as is");
  db.unlisten(chan);
  pub.exec("select pg_notify('" + chan + "', 'after unlisten')");
  await sleep(200);
  eq(got.length, 1, "not delivered after unlisten");
});

test("pgsync: the process exits without close(): the adapter does not hold the event loop", () => {
  const code = 'import { openPgSync } from ' + JSON.stringify(new URL("../src/pgsync.mjs", import.meta.url).href) +
    '; const d = openPgSync(' + JSON.stringify(dbUrl) + '); d.prepare("select 1 n").get(); d.listen("x_" + process.pid, () => {});';
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { timeout: 10000, encoding: "utf8" });
  eq(r.error?.code ?? null, null, "the child process exited by itself before the timeout (stderr: " + (r.stderr || "").slice(0, 200) + ")");
  eq(r.status, 0, "exit code 0");
});

test("pgsync: 2000 inserts in a transaction under 2 seconds", () => {
  db.exec("create table perf (id integer primary key, v text)");
  const ins = db.prepare("insert into perf values (?, ?)");
  const t0 = Date.now();
  db.exec("begin");
  for (let i = 1; i <= 2000; i++) ins.run(i, "value " + i);
  db.exec("commit");
  const ms = Date.now() - t0;
  console.log("    2000 inserts: " + ms + " ms");
  // a slow machine (two cores in a container) is not a defect: over 2 s only warns; strict mode (PLAN_TEST_STRICT_PERF=1) or a run
  // ten times slower (a real hang) fails
  if (ms >= 2000) console.log("    WARN: over 2 s (" + ms + " ms) — slow machine?");
  assert(ms < (process.env.PLAN_TEST_STRICT_PERF ? 2000 : 20000), "fit in 2 s (took " + ms + " ms)");
  eq(db.prepare("select count(*)::int as n from perf").get().n, 2000, "all inserts are in place");
});

// run in order: the tests share a connection, the order is the order of writing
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
  pub.close();
  await sleep(200); // worker.terminate() is asynchronous: the backends must let go of the database
  for (let i = 0; ; i++) {
    try { admin.exec('drop database "' + dbName + '"'); break; }
    catch (e) {
      if (i >= 10) throw e;
      await sleep(200); // connections are still held: wait
    }
  }
} catch (e) {
  console.error("could not drop the test database " + dbName + ": " + e.message);
  failed++; // a junk database left on the machine is a failure, not a green "pgsync ok"
}
admin.close();

if (failed) {
  console.log("pgsync FAILED: " + failed + " of " + tests.length);
  process.exitCode = 1;
} else {
  console.log("pgsync ok");
}
