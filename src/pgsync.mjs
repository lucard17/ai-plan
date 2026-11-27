// pgsync.mjs — a synchronous Postgres adapter over a worker thread.
//
// openPgSync(url, { timeoutMs = 30000 }) → a synchronous database object (prepare/exec, the shape the core is written against):
//   prepare(sql) → { get(...p) → row|undefined, all(...p) → array of rows, run(...p) → { changes, lastInsertRowid },
//                    iterate(...p) }   // iterate is over all (the full result, then a walk; there is no row stream)
//   exec(sql)               — several statements over the simple protocol, without parameters
//   inTransaction           — getter: whether a transaction is open (a heuristic by the first word of statements; reset on a dropped connection)
//   listen(channel, fn)     — notifications are delivered to the main thread's event loop (a separate MessagePort), fn(payload)
//   unlisten(channel)
//   close()                 — ends the worker thread
//
// Why a worker thread: Node has no synchronous Postgres client, and the plan core is synchronous. A request goes to the worker,
// the main thread waits for the answer on Atomics.wait(SharedArrayBuffer), so the interface stays synchronous. Measured when choosing this:
// ~110 µs an empty query, ~180 µs an insert, ~360 µs a select over TCP: acceptable.
//
// One connection (max: 1): begin/commit/rollback through exec work as a session.
// Values: the driver returns int8/numeric as strings; we convert them to numbers by column types (int8 outside safe integer is an error);
// bool stays true/false; null ↔ null; undefined in parameters is a TypeError. Server errors are passed on
// with .code (SQLSTATE) and the server's message; a dropped connection is .code = "PG_CONN", the next call recreates the connection.
// Timeout (timeoutMs for the whole call): Error("pg: timeout N ms"); after a timeout we drop the connection by force and wait for a confirmation
// from the worker (ack), so that the next request surely goes to a new connection. The driver is postgres 3.4.9, a copy of the npm package
// in vendor/postgres/ (VERSION holds the version and the tarball's sha256); the worker thread imports it from there.
//
// Not yet wired into the core (later steps wire it in): core.mjs behaviour does not change.
import { Worker, MessageChannel, receiveMessageOnPort } from "node:worker_threads";

// the worker thread's body (eval). An eval worker inherits its type from its parent: we are ESM, so the worker code is ESM too
// (require is not defined in it). The driver is ESM from vendor/postgres, by dynamic import.
const WORKER_CODE = `
import { workerData } from "node:worker_threads";
const flag = workerData.flag;
const port = workerData.port2;      // request/answer protocol
const ntf = workerData.ntfPort2;     // LISTEN notifications → main thread
// "connection lost" codes: SQLSTATE class 08 (connection exception), backend termination, the driver's own errors, network
const CONN_CODES = new Set(["57P01", "57P02", "57P03", "CONNECTION_CLOSED", "CONNECTION_DESTROYED",
  "CONNECT_TIMEOUT", "CONNECTION_ENDED", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "ENETUNREACH"]);
function isConn(code) { return typeof code === "string" && (code.slice(0, 2) === "08" || CONN_CODES.has(code)); }

let Postgres = null;
let pool = null;
const desired = new Set();      // channels the main thread asked to listen to (they survive a pool recreation)
const unlistenFns = new Map();  // channel → unsubscribe function of the current pool

function dropPool() {
  const p = pool;
  pool = null;
  unlistenFns.clear();
  if (p) p.end({ timeout: 0 }).catch(function () { /* dropping it anyway, no noise needed */ });
}

async function ensurePool() {
  if (pool) return pool;
  if (!Postgres) Postgres = (await import(workerData.driverUrl)).default;
  // max: 1 is one session per adapter (transactions through exec); onnotice is muted: a WARNING is not for the core
  pool = Postgres(workerData.url, { max: 1, onnotice: function () {}, connection: { application_name: "plan-pgsync" } });
  for (const name of desired) await regListen(name); // LISTEN lives on the connection: set it up again after a recreation
  return pool;
}

async function regListen(name) {
  const r = await pool.listen(name, function (payload) {
    ntf.postMessage({ channel: name, payload: payload === undefined || payload === null ? "" : String(payload) });
  });
  unlistenFns.set(name, r.unlisten);
}

// the driver returns int8 (oid 20) and numeric (oid 1700) as strings; convert them to numbers by the result's column types
function convResult(r) {
  const cols = r.columns;
  if (!cols || !cols.length) return;
  // by the result's columns, not by the order of the row's keys (for numeric column names the for-in order differs)
  for (const row of r) {
    for (const col of cols) {
      const k = col.name, v = row[k];
      if (v === null || v === undefined) continue;
      if (col.type === 20) {
        const n = Number(v);
        if (!Number.isSafeInteger(n)) throw new Error("pg: int8 " + v + " does not fit a safe number");
        row[k] = n;
      } else if (col.type === 1700) {
        row[k] = Number(v);
      }
    }
  }
}
function convDeep(res) {
  if (!res || typeof res !== "object") return;
  if (res.columns) { convResult(res); return; }
  if (Array.isArray(res)) for (const x of res) if (x && x.columns) convResult(x); // simple protocol: an array of results
}

function post(m) { port.postMessage(m); Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); }

async function handle(m) {
  if (m.t === "reset") { dropPool(); post({ t: "reply", seq: m.seq }); return; } // the main thread left on a timeout: drop the connection, wait for confirmation
  let used = null; // the pool this call runs on: a late error must not bring down a fresh pool
  try {
    if (m.t === "query") {
      const p = await ensurePool();
      used = p;
      const res = await p.unsafe(m.sql, m.params || [], m.simple ? { simple: true } : undefined);
      convDeep(res);
      post({
        t: "reply", seq: m.seq,
        count: typeof res.count === "number" ? res.count : 0,
        // plain objects instead of the driver's derived rows: they pass structuredClone as they are
        rows: m.simple ? [] : Array.from(res, function (r) { return Object.assign({}, r); })
      });
    } else if (m.t === "listen") {
      desired.add(m.channel);
      await ensurePool();
      used = pool;
      if (!unlistenFns.has(m.channel)) await regListen(m.channel);
      post({ t: "reply", seq: m.seq });
    } else if (m.t === "unlisten") {
      desired.delete(m.channel);
      const fn = unlistenFns.get(m.channel);
      unlistenFns.delete(m.channel);
      if (fn) await fn().catch(function () {});
      post({ t: "reply", seq: m.seq });
    }
  } catch (e) {
    const code = e && e.code;
    const conn = isConn(code);
    if (conn && used === pool) dropPool(); // the next call brings up a new connection; another (new) pool is left alone
    post({ t: "reply", seq: m.seq, err: { msg: (e && e.message) || String(e), code: conn ? "PG_CONN" : (typeof code === "string" ? code : "PG_WORKER") } });
  }
}

port.on("message", function (m) { handle(m); });
`;

// translate ? → $n outside string literals, quoted identifiers and comments (--…, /*…*/)
// exported so that the scanner can be tested without a live database
export function translatePlaceholders(sql) {
  let out = "";
  let n = 0;
  let st = 0; // 0 is outside literals; 1 is '…'; 2 is "…"; 5 is /*…*/; 6 is --…
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (st === 0) {
      if (c === "'") st = 1;
      else if (c === '"') st = 2;
      else if (c === "-" && sql[i + 1] === "-") { st = 6; out += "--"; i++; continue; }
      else if (c === "/" && sql[i + 1] === "*") { st = 5; out += "/*"; i++; continue; }
      else if (c === "?") { out += "$" + (++n); continue; }
      out += c;
      continue;
    }
    out += c;
    if (st === 1 || st === 2) {
      if (c === sql[i + 1]) { out += c; i++; } // a doubled quote is escaped
      else if (c === (st === 1 ? "'" : '"')) st = 0;
    } else if (st === 5) { if (c === "*" && sql[i + 1] === "/") { out += "/"; i++; st = 0; } }
    else if (st === 6) { if (c === "\n") st = 0; }
  }
  return out;
}

// literals and comments are blanked to spaces, for the inTransaction heuristic by the first word of statements
function stripLiterals(sql) {
  let out = "";
  let st = 0;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (st === 0) {
      if (c === "'") st = 1;
      else if (c === '"') st = 2;
      else if (c === "-" && sql[i + 1] === "-") { st = 6; out += "  "; i++; continue; }
      else if (c === "/" && sql[i + 1] === "*") { st = 5; out += "  "; i++; continue; }
      out += c;
      continue;
    }
    out += " ";
    if (st === 1 || st === 2) {
      if (c === sql[i + 1]) { out += " "; i++; }
      else if (c === (st === 1 ? "'" : '"')) st = 0;
    } else if (st === 5) { if (c === "*" && sql[i + 1] === "/") { out += " "; i++; st = 0; } }
    else if (st === 6) { if (c === "\n") st = 0; }
  }
  return out;
}

export function openPgSync(url, { timeoutMs = 30000 } = {}) {
  if (typeof url !== "string" || !url) throw new Error("pg: a connection url string is needed");
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const chan = new MessageChannel();
  const ntf = new MessageChannel();
  const worker = new Worker(WORKER_CODE, {
    eval: true,
    workerData: {
      url,
      driverUrl: new URL("./vendor/postgres/src/index.js", import.meta.url).href,
      flag, port2: chan.port2, ntfPort2: ntf.port2
    },
    transferList: [chan.port2, ntf.port2] // the ports move into the worker through the transfer list, otherwise DataCloneError
  });
  worker.unref();      // the process must not live for the adapter: neither for the worker nor for the ports

  const listeners = new Map(); // channel → fn (delivered on the main thread, not lost when the connection is recreated)
  ntf.port1.onmessage = function (e) {
    const m = e.data;
    const fn = listeners.get(m.channel);
    if (!fn) return;
    try { fn(m.payload); } catch (err) { console.error("pg: error in the listener of channel " + m.channel + ": " + (err && err.message)); }
  };
  // unref after onmessage: assigning the handler again refs the port to the event loop
  chan.port1.unref();
  ntf.port1.unref();


  let seq = 0;
  let closed = false;
  let dead = false;   // the worker thread died: there are no live connections any more
  let txOpen = false;
  worker.on("error", function () { dead = true; });
  worker.on("exit", function () { if (!closed) dead = true; });

  const sqlCache = new Map(); // the ? → $n translation is cached by query text (prepare is costly, texts repeat)
  const translated = (sql) => {
    let t = sqlCache.get(sql);
    if (t === undefined) { t = translatePlaceholders(sql); sqlCache.set(sql, t); }
    return t;
  };

  // wait for the answer to id until deadline; stale answers (from calls that left on a timeout) are thrown away.
  // timeoutMsg === null means do not throw on timeout, return undefined (for the internal wait for ack).
  function waitFor(id, deadline, timeoutMsg) {
    for (;;) {
      let got = receiveMessageOnPort(chan.port1);
      while (got) {
        const msg = got.message;
        if (msg && msg.seq === id) return msg;
        got = receiveMessageOnPort(chan.port1); // the answer of a hung request (one that left on a timeout) goes to the trash
      }
      const remain = deadline - Date.now();
      if (remain <= 0) {
        if (timeoutMsg === null) return undefined;
        throw new Error(timeoutMsg);
      }
      Atomics.store(flag, 0, 0);
      // the answer came while we prepared to wait: it is already taken from the port; return our own, throw away someone else's (stale) one
      // (2026-11-22: "continue" without the check lost our own answer, and the request hung until the timeout, 1 in ~3 runs of 2000 inserts)
      const late = receiveMessageOnPort(chan.port1);
      if (late) { if (late.message && late.message.seq === id) return late.message; continue; }
      Atomics.wait(flag, 0, 0, remain);               // both ok and timed-out go back to the loop start: the deadline check is there
    }
  }

  // synchronous exchange with the worker: send → wait for the answer; on a timeout, reset the connection with ack, so that
  // the next call surely gets a fresh connection, not a queue behind a hung request
  function request(fields) {
    if (closed) throw new Error("pg: adapter closed");
    if (dead) { const e = new Error("pg: worker thread ended, connection lost"); e.code = "PG_CONN"; throw e; }
    const id = ++seq;
    chan.port1.postMessage(Object.assign({ seq: id }, fields));
    let rep;
    try {
      rep = waitFor(id, Date.now() + timeoutMs, "pg: timeout " + timeoutMs + " ms");
    } catch (e) {
      // the worker drops the hung connection by force and confirms; we wait for the ack for a limited time,
      // without it the next request would queue behind the hung one
      const resetId = ++seq;
      chan.port1.postMessage({ t: "reset", seq: resetId });
      waitFor(resetId, Date.now() + 1000, null);
      txOpen = false; // a transaction on a dropped connection does not exist
      throw e;
    }
    if (rep.err) {
      const e = new Error(rep.err.msg);
      if (rep.err.code) e.code = rep.err.code;
      if (e.code === "PG_CONN") txOpen = false;
      throw e;
    }
    return rep;
  }

  function noteTx(text) {
    for (const stmt of stripLiterals(text).split(";")) {
      const m = /^\s*([a-zA-Z]+)/.exec(stmt);
      if (!m) continue;
      const w = m[1].toLowerCase();
      if (w === "begin" || w === "start") txOpen = true;
      else if (w === "commit" || w === "rollback" || w === "end") txOpen = false;
    }
  }

  function bindArgs(params, text) {
    for (let k = 0; k < params.length; k++) {
      if (params[k] === undefined) throw new TypeError("pg: parameter $" + (k + 1) + " = undefined (" + text + ")");
    }
    return params;
  }

  function prepare(sql) {
    const text = translated(sql);
    // lastInsertRowid makes sense only when the query has `returning id` (Postgres has no rowid)
    const returningId = /\breturning\b[\s\S]*?\bid\b/i.test(text);
    const st = {
      all: (...p) => request({ t: "query", sql: text, params: bindArgs(p, text) }).rows,
      run: (...p) => {
        const rep = request({ t: "query", sql: text, params: bindArgs(p, text) });
        noteTx(text);
        const first = returningId && rep.rows.length && rep.rows[0].id;
        return { changes: rep.count, lastInsertRowid: first === undefined || first === null ? 0 : Number(first) };
      },
      get: (...p) => st.all(...p)[0],
      iterate: (...p) => st.all(...p)[Symbol.iterator]()
    };
    return st;
  }

  function exec(sql) {
    const text = translated(sql);
    request({ t: "query", sql: text, params: [], simple: true });
    noteTx(text);
  }

  function listen(channel, fn) {
    if (listeners.has(channel)) throw new Error("pg: channel already listened to: " + channel);
    listeners.set(channel, fn);
    try { request({ t: "listen", channel }); }
    catch (e) { listeners.delete(channel); throw e; }
  }

  function unlisten(channel) {
    listeners.delete(channel);
    request({ t: "unlisten", channel });
  }

  function close() {
    if (closed) return;
    closed = true;
    ntf.port1.onmessage = null;
    ntf.port1.close();
    chan.port1.close();
    worker.terminate().catch(() => {});
  }

  return {
    prepare, exec, listen, unlisten, close,
    get inTransaction() { return txOpen; }
  };
}
