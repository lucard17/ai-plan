// Client of the shared plan service (PLAN_URL): config, login, request, the route "local or server".
// Access is one of two:
//   · direct key (development, tests): PLAN_SERVICE_KEY + PLAN_REMOTE_ACTOR (JSON { id, email?, name?, roles? }) → x-service-key + x-acting-*;
//     not PLAN_ACTOR: that one makes the local process itself the actor;
//   · Bearer through the gateway (D5): PLAN_TOKEN — a token the gateway accepts (with Mattermost as the gateway: a personal access
//     token); the gateway resolves the person from it and sets x-acting-*. A 401 is a refusal, there is no login here.
// PLAN_URL and PLAN_TOKEN come from the environment, otherwise from the config file ${XDG_CONFIG_HOME:-~/.config}/aiplan/env or PLAN_ENV_FILE
// (KEY=VALUE lines, not executed as shell; keep it 0600). The environment wins, an empty PLAN_URL means no server.
// Secrets (key, token) go only in request headers and body: never in argv, in output or in an error text.
// A server error is a PlanError with its code and text; a network one is "server unreachable (<address>): <code>"; there is no silent fallback to the local base.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PlanError } from "./core.mjs";
import { sessionAgent } from "./session.mjs";

const env = process.env;
// service address without credentials and a trailing "/"; a malformed one is null and a refusal on first use (without echoing the value)
// PLAN_ENV_FILE picks another connection file (a second server, personal vs team) without putting a token into each project's
// settings: the environment still wins over the file, key by key; "~/" is the home directory
const HOME = env.HOME || homedir();
const envFile = String(env.PLAN_ENV_FILE ?? "").trim();
export const CONFIG_FILE = envFile ? (envFile.startsWith("~/") ? join(HOME, envFile.slice(2)) : envFile) : join(env.XDG_CONFIG_HOME || join(HOME, ".config"), "aiplan", "env");
let fileConf = null;
// with PLAN_ENV_FILE named, an empty variable in the environment counts as unset (old shells keep an empty PLAN_URL around);
// without it an empty PLAN_URL still means "no server"
const conf = (k) => (env[k] !== undefined && !(envFile && env[k] === "") ? env[k] : (fileConf ??= readEnvFile(CONFIG_FILE))[k]);
const PLAN_URL = conf("PLAN_URL");
const parsed = (() => { if (!PLAN_URL) return null; try { const u = new URL(PLAN_URL); return /^https?:$/.test(u.protocol) ? u : false; } catch { return false; } })();
export const URL_ = parsed ? `${parsed.origin}${parsed.pathname.replace(/\/$/, "")}` : null;
// the page address for links the CLI prints (the Questions window, cards): PLAN_PUBLIC_URL (env or the config file, like PLAN_URL),
// otherwise the service's own page (<PLAN_URL>/ui); no server — "" (the caller falls back to the process's PLAN_URL)
export const publicBase = () => String(conf("PLAN_PUBLIC_URL") ?? "").trim().replace(/\/+$/, "") || (URL_ ? `${URL_}/ui` : "");
const CONFIG_ERR = parsed === false ? "PLAN_URL is not an http(s) address" : null;
const SESSION = sessionAgent(env); // session agent: PLAN_AGENT or the Claude Code session name (session.mjs)
const VIA = SESSION.via === "agent" ? "agent" : "cli";
const AGENT = SESSION.agent;
let warnedAgent = false;

// KEY=VALUE without exporting to the environment; values do not go outside
function readEnvFile(path) {
    const out = {};
    try {
        for (const raw of readFileSync(path, "utf8").split("\n")) {
            const line = raw.trim(), eq = line.indexOf("=");
            if (!line || line.startsWith("#") || eq < 0) continue;
            let v = line.slice(eq + 1).trim();
            if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
            out[line.slice(0, eq).trim()] = v;
        }
    } catch { /* no file: no credentials */ }
    return out;
}

// ── private directory: $XDG_RUNTIME_DIR, otherwise /tmp/plan-<uid>; own only, 0700, not a symlink; not suitable means no cache ─────────
const UID = process.getuid?.() ?? -1;
const ownDir = (dir) => { try { const st = lstatSync(dir); return st.isDirectory() && !st.isSymbolicLink() && st.uid === UID && !(st.mode & 0o077); } catch { return false; } };
let warnedXdg = false;
function runtimeDir() {
    if (env.XDG_RUNTIME_DIR) {
        try { mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 }); } catch { /* checked below */ }
        if (ownDir(env.XDG_RUNTIME_DIR)) return env.XDG_RUNTIME_DIR;
        if (!warnedXdg) { warnedXdg = true; console.error("aiplan: ⚠️ XDG_RUNTIME_DIR is not yours or is wider than 0700; the route cache goes to the fallback directory (/tmp/plan-<uid>)"); }
    }
    const dir = env.PLAN_FALLBACK_DIR || `/tmp/plan-${UID}`; // PLAN_FALLBACK_DIR is for tests (a directory under $T)
    try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== "EEXIST") return null; }
    return ownDir(dir) ? dir : null;
}
const privatePath = (name) => { const dir = runtimeDir(); return dir ? join(dir, name) : null; };
// own file: not a symlink, owned by me; written anew (unlink + wx, 0600): a file planted in advance by someone else is not reused
function readPrivate(file, ttl) {
    try { const st = lstatSync(file); if (!st.isFile() || st.uid !== UID || Date.now() - st.mtimeMs > ttl) return null; return readFileSync(file, "utf8"); } catch { return null; }
}
function writePrivate(file, text) {
    if (!file) return;
    try { try { unlinkSync(file); } catch { /* did not exist */ } writeFileSync(file, text, { mode: 0o600, flag: "wx" }); } catch { /* the cache is best effort */ }
}

// ── request identity ──────────────────────────────────────────────────────────────────────────────────────
const direct = () => !!(env.PLAN_SERVICE_KEY && env.PLAN_REMOTE_ACTOR);
const bearer = () => String(conf("PLAN_TOKEN") ?? "").trim();
// is there anything to authenticate with
export const configured = () => direct() || !!bearer();
function directHeaders() {
    let a;
    try { a = JSON.parse(env.PLAN_REMOTE_ACTOR); } catch { throw new PlanError("bad_request", "PLAN_REMOTE_ACTOR is not JSON"); }
    if (!a || typeof a !== "object" || a.id == null) throw new PlanError("bad_request", "PLAN_REMOTE_ACTOR is an object { id, email?, name?, roles? }");
    return { "x-service-key": env.PLAN_SERVICE_KEY, "x-acting-user-id": String(a.id), ...(a.email ? { "x-acting-user-email": String(a.email) } : {}),
        ...(a.name ? { "x-acting-user-name": encodeURIComponent(String(a.name)) } : {}), ...(Array.isArray(a.roles) ? { "x-acting-roles": a.roles.join(",") } : {}) };
}
// network: the system code, a timeout as seconds; the exception text and headers do not go into the message. offline marks it for the "unreachable" cache
function unreachable(e, ms) {
    const why = e?.name === "TimeoutError" || e?.name === "AbortError" ? `timeout ${Math.round(ms / 100) / 10} s` : e?.cause?.code ?? e?.cause?.message ?? "network error";
    // the request did not leave (no connection, no name): connect, the server surely did not run it
    const code = e?.cause?.code;
    return Object.assign(new PlanError("bad_request", `server unreachable (${URL_}): ${why}`), { offline: true, network: true, connect: code === "ECONNREFUSED" || code === "ENOTFOUND" });
}
const notConfigured = () => Object.assign(new PlanError("forbidden", `server not configured: needs PLAN_TOKEN (env or ${CONFIG_FILE}) or PLAN_SERVICE_KEY + PLAN_REMOTE_ACTOR`), { offline: true, connect: true });

// ── request ────────────────────────────────────────────────────────────────────────────────────────────────
// request(method, path, body?, { timeout }) → the answer's JSON (or text, if the service returned non-JSON); path is from the service root (/api/…).
// timeout covers the whole call
export async function request(method, path, body, { timeout = 15000 } = {}) {
    if (CONFIG_ERR) throw new PlanError("bad_request", CONFIG_ERR);
    if (!URL_) throw new PlanError("bad_request", `server not set: PLAN_URL (env or ${CONFIG_FILE})`);
    if (!configured()) throw notConfigured();
    const until = Date.now() + timeout, left = () => Math.max(1, until - Date.now());
    if (SESSION.warn && method !== "GET" && !warnedAgent) { warnedAgent = true; console.error(`aiplan: ⚠️ ${SESSION.warn}`); }
    const base = { "x-plan-via": VIA, ...(AGENT ? { "x-plan-agent": AGENT } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) };
    {
        const auth = direct() ? directHeaders() : { authorization: `Bearer ${bearer()}` };
        let res;
        const ms = left();
        try { res = await fetch(`${URL_}${path}`, { method, headers: { ...base, ...auth }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(ms) }); }
        catch (e) { throw unreachable(e, timeout); }
        if (res.status === 401) {
            throw new PlanError("forbidden", `server: no access (401); ${direct() ? "check PLAN_SERVICE_KEY and PLAN_REMOTE_ACTOR" : "the gateway did not accept PLAN_TOKEN"}`);
        }
        const text = await res.text();
        let v = text;
        try { v = text ? JSON.parse(text) : null; } catch { /* not JSON: a page */ }
        // an answer not from the plan service (a gateway page, not JSON) counts as an unreachable server: the route goes to the local base
        const notService = () => Object.assign(new PlanError("bad_request", `server unreachable (${URL_}): the answer is not from the plan service (HTTP ${res.status})`), { offline: true });
        if (res.ok) { if (typeof v === "string") throw notService(); return v; }
        const err = v && typeof v === "object" ? v.error : null;
        // status is the HTTP code of the service's refusal (403/404: the mirror loses access; the gateway's 401 does not get here)
        // a server without question parts: a body with parts is an extra field (400) for it. A clear refusal instead of "extra fields parts"
        if (err?.code && err.message) {
            const msg = res.status === 400 && Array.isArray(body?.parts) && body.parts.length ? "the server does not know question parts; update the server first" : err.message;
            throw Object.assign(new PlanError(err.code, msg, err.detail ? { detail: err.detail } : {}), { status: res.status });
        }
        // the gateway did not wait for the service: whether the request ran is unknown, as with a dropped connection
        if ([502, 503, 504].includes(res.status)) throw Object.assign(new PlanError("bad_request", `server unreachable (${URL_}): HTTP ${res.status}`), { offline: true, network: true });
        if (res.status === 413) throw new PlanError("bad_request", "the server answered 413: the body is over 1 MB");
        throw notService();
    }
}

// ── cache of server plan names: the route of a local command does not pay for the network every time ───────────────────────────
// A file per (address, account): { at, names } for 60 s; { at, down } is "server unreachable/not configured", also 60 s: one command per minute pays
// for the timeout, one warning per window. A plan that does not exist locally is never decided by the cache, only by a live request
const NAMES_TTL_MS = 60_000;
const identity = () => (direct() ? `actor:${(() => { try { return JSON.parse(env.PLAN_REMOTE_ACTOR).id; } catch { return "?"; } })()}` : `token:${createHash("sha1").update(bearer()).digest("hex").slice(0, 16)}`);
const namesFile = () => (URL_ ? privatePath(`plan.names.${createHash("sha1").update(`${URL_}\n${identity()}`).digest("hex")}`) : null);
export function cachedNames() {
    const f = namesFile(), t = f && readPrivate(f, NAMES_TTL_MS);
    if (!t) return null;
    try { const v = JSON.parse(t); return Array.isArray(v.names) ? { names: v.names } : typeof v.down === "string" ? { down: v.down, until: v.at + NAMES_TTL_MS } : null; } catch { return null; }
}
// the names cache is dropped: the next route asks the server live (publish with a lost answer: the name may have appeared there)
export const forgetNames = () => { const f = namesFile(); if (f) try { unlinkSync(f); } catch { /* did not exist */ } };
// one line per "unreachable" window, no matter which command opened the window: tag is what the line is about; true means print
export function oncePerWindow(tag) {
    const c = cachedNames();
    if (!c?.down || !URL_) return false;
    const f = privatePath(`plan.note.${createHash("sha1").update(`${URL_}\n${identity()}\n${tag}`).digest("hex")}`);
    if (!f) return true;
    const stamp = String(c.until);
    if (readPrivate(f, NAMES_TTL_MS)?.trim() === stamp) return false;
    writePrivate(f, stamp);
    return true;
}
export const markDown = (msg) => writePrivate(namesFile(), JSON.stringify({ at: Date.now(), down: msg }));
// a name just created on the server goes into a fresh cache (otherwise for a minute the route would not see the ambiguity with its own write)
export function rememberName(name) { const c = cachedNames(); if (c?.names && !c.names.includes(name)) writePrivate(namesFile(), JSON.stringify({ at: Date.now(), names: [...c.names, name] })); }
// names of server plans (visible to the account, closed ones included): a live request; success updates the cache
export async function remoteNames(opts) {
    const names = (await request("GET", "/api/plans?all=1", undefined, opts)).map((p) => p.name);
    writePrivate(namesFile(), JSON.stringify({ at: Date.now(), names }));
    return names;
}

// where a plan command goes: "local" if it is in the local base (and not published, and not a mirror), "remote" if on the server, null if nowhere.
// A name in both places is a refusal: ambiguity is not resolved silently. For the route a mirror (mirror_of) counts as "not local": writes go to
// the server; reading a mirror is decided by the CLI before routeOf (catch up, then the local copy)
export function routeOf(localRow, remoteNames, name) {
    const inLocal = !!localRow && !localRow.published_to && !localRow.mirror_of, inRemote = !!remoteNames?.includes(name);
    if (inLocal && inRemote) throw new PlanError("conflict", `plan ${name} exists both locally and on the server; if this is an unfinished publish: aiplan publish ${name}; otherwise rename one (the local one: aiplan export → import --plan <new>)`);
    if (inLocal) return "local";
    if (inRemote) return "remote";
    return null;
}
