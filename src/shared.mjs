// The shared plan service behind the gateway. Trust boundary: x-service-key. Identity from x-acting-* is accepted
// only together with it; from outside the service is unreachable by topology (the service network, no published ports).
// REST over the core (core.mjs): a route is a table row [method, path, body schema, query parameters, core call]. Here only
// authentication (key, identity) and input shape (field whitelist, types, formats); rights and visibility are checked by the core.
// Plan names are one shared namespace: POST /api/plans with a taken name answers 409, also for someone else's private plan (accepted).
// Client headers (remote.mjs): x-plan-via (cli|agent, or chat from a gateway's chat action; otherwise ui) and x-plan-agent (short name of the account's agent, for writes; in the directory it is
// <account key>.<name>). Gateway contract: x-acting-* and x-service-key are the gateway's (incoming ones are stripped), x-plan-via and x-plan-agent are
// passed through as is: without them an agent's write looks like a write through the UI on behalf of the person.
// Chat bridge (plan-chat-answer): a separate key PLAN_BRIDGE_KEY in x-bridge-key, NOT the gateway: identity only from the directory by
// x-bridge-user-email (core.bridgeActor), routes only from the whitelist BRIDGE_ROUTES (questions only), writes with via = chat;
// x-acting-*, x-plan-via and x-plan-agent are ignored in the bridge branch.
// Access (plan-access): the mode is a record in the database (access_marks, aiplan access on|off), not env. When on, the service itself decides whom to let in:
// an account from the access_grants journal (core.hasAccess) or admin; everyone else gets 403 before any route and before a people row
// is created. When off (no records counts as off too), as before: the gateway decides.
// Errors are { error: { code, message } }: bad_request 400 · forbidden 403 · not_found 404 · conflict 409 · invalid 422; body > 1 MB is 413;
// an unexpected exception is 500 with no text outside (details go to the service's stderr).
// Kaiten (since 2026-11-24): the service has NO Kaiten key and does not call Kaiten; importing kaiten.mjs here is forbidden.
// Snapshots come in the body (link, re-read by an agent) and by webhook; the back link is set by the assignee with their own key
// and reported as an outcome. Input shapes are the strict schemas below; the webhook body is parsed by core.kaitenCardSnap.
import { timingSafeEqual, createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import * as core from "./core.mjs";
import { shellRoute, planSegment, plansParam, areaParam } from "./ui/route.mjs";

const { PlanError, PLAN_NAME_RE, EVENTS, isDate } = core;
export const keyOk = (a, b) => { const x = Buffer.from(typeof a === "string" ? a : ""), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const ID_RE = /^[\w-]{1,64}$/;
// identity from the gateway; a malformed id means no identity (401), not a write under someone else's key.
// A BOT (role bot) acts through its lead (plan-bot-reader): the gateway sends x-acting-lead-id/-name/-email. Without a valid lead id there is
// no identity (null, as for a missing identity): a bot never acts on its own. Its roles never carry admin — it is dropped here, so a bot is
// never an admin of ai-plan whatever the gateway sent (authz.isAdmin keeps it so too).
export function actorOf(req) {
    const id = req.headers["x-acting-user-id"];
    if (typeof id !== "string" || !ID_RE.test(id)) return null;
    let name = "";
    try { name = decodeURIComponent(req.headers["x-acting-user-name"] ?? ""); } catch { /* broken name: no name */ }
    const email = typeof req.headers["x-acting-user-email"] === "string" ? req.headers["x-acting-user-email"].slice(0, 254) : null;
    const roles = String(req.headers["x-acting-roles"] ?? "").split(",").map((r) => r.trim()).filter(Boolean).slice(0, 50);
    if (roles.includes("bot")) {
        const leadId = typeof req.headers["x-acting-lead-id"] === "string" ? req.headers["x-acting-lead-id"] : "";
        if (!ID_RE.test(leadId)) return null; // a bot without a lead: no identity (401/403 as for a missing one)
        let leadName = "";
        try { leadName = decodeURIComponent(req.headers["x-acting-lead-name"] ?? ""); } catch { /* broken name: no name */ }
        const leadEmail = typeof req.headers["x-acting-lead-email"] === "string" ? req.headers["x-acting-lead-email"].slice(0, 254) : null;
        return { id, email, name: name.slice(0, 200), roles: roles.filter((r) => r !== "admin"), bot: true, lead: { id: leadId, name: leadName.slice(0, 200), email: leadEmail } };
    }
    return { id, email, name: name.slice(0, 200), roles };
}
// /healthz: the database backup is external (pg_dump by a host timer, deploy/plan-pg-backup.*):
// the service cannot see it and does not judge freshness; the answer says so (backup: external, backup_at: null)
const HEALTH = { backup_at: null, backup: "external" };
// stop on SIGTERM / SIGINT (docker stop, Ctrl-C): no new connections, idle ones close at once, running requests are awaited
// (handlers are synchronous over the database connection, so a request is not cut mid-transaction); after graceMs the remaining connections are dropped;
// then the database closes and the exit code is 0. Without this, node as PID 1 ignores the signal, and docker sends SIGKILL after 10 s
export function stopOnSignal(server, s, { graceMs = 1000, what = "aiplan serve" } = {}) {
    let stopping = false;
    const stop = (sig) => {
        if (stopping) return;
        stopping = true;
        const done = () => { try { s.db.close(); } catch { /* already closed */ } process.exit(0); };
        server.close(done);
        server.closeIdleConnections?.();
        setTimeout(() => { server.closeAllConnections?.(); setTimeout(done, 200).unref(); }, graceMs).unref();
        console.error(`${what}: ${sig} — stopping`);
    };
    process.on("SIGTERM", () => stop("SIGTERM"));
    process.on("SIGINT", () => stop("SIGINT"));
}

// ── input shape ─────────────────────────────────────────────────────────────────────────────────────────────
const bad = (m) => { throw new PlanError("bad_request", m); };
const TEXT_MAX = 4000;
const KEY_RE = /^[\w.~-]{1,64}$/;
const MR_RE = /^[\w-]{1,100}![0-9]{1,9}$/;
const WAIT_RE = /^[A-Za-z0-9_][\w.~-]{0,63}\/[\w.~-]{1,64}$/;
const V = {
    text: (v, f) => (typeof v === "string" && v.length >= 1 && v.length <= TEXT_MAX && !v.includes("\u0000") ? v : bad(`${f}: string of 1…${TEXT_MAX} characters, without NUL`)),
    key: (v, f) => (typeof v === "string" && KEY_RE.test(v) ? v : bad(`${f}: key of [A-Za-z0-9_.~-], up to 64 characters`)),
    // target of "waits": a stage key of this plan or <plan>/<key>, a stage of another plan in this database
    wait: (v, f) => (typeof v === "string" && (KEY_RE.test(v) || WAIT_RE.test(v)) ? v : bad(`${f}: stage key or <plan>/<key>`)),
    // plan name: the core checks the format (invalid, as in the CLI); here only the type
    name: (v, f) => (typeof v === "string" && v.length <= 200 ? v : bad(`${f}: string`)),
    date: (v, f) => (isDate(v) ? v : bad(`${f}: date YYYY-MM-DD`)),
    dur: (v, f) => (Number.isInteger(v) && v >= 1 && v <= 10000 ? v : bad(`${f}: integer ≥ 1`)),
    days: (v, f) => (Number.isInteger(v) && v !== 0 && Math.abs(v) <= 10000 ? v : bad(`${f}: integer ≠ 0`)),
    // cost of a hitch: working days, fractional
    cost: (v, f) => (core.costOk(v) ? v : bad(`${f}: working days, a number > 0 and ≤ ${core.HITCH_COST_MAX}`)),
    // the "unplanned" mark of a stage: where it came from (string) or false, explicitly planned
    unplanned: (v, f) => (v === false ? v : typeof v === "string" && v.length >= 1 && v.length <= TEXT_MAX ? v : bad(`${f}: where it came from (string) or false`)),
    bool: (v, f) => (typeof v === "boolean" ? v : bad(`${f}: true | false`)),
    mr: (v, f) => (typeof v === "string" && MR_RE.test(v) ? v : bad(`${f}: repo!N`)),
    mrList: (v, f) => (typeof v === "string" && v.length <= TEXT_MAX && v.split(",").every((m) => MR_RE.test(m)) ? v : bad(`${f}: repo!N[,repo!M]`)),
    color: (v, f) => (typeof v === "string" && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : bad(`${f}: color #hex`)),
    ev: (v, f) => (EVENTS.has(v) ? v : bad(`${f}: ${[...EVENTS].join("|")}`)),
    uid: (v, f) => (typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : bad(`${f}: uid`)),
    // uid of an entity (plan, track, stage) is a uuid
    uuid: (v, f) => (typeof v === "string" && core.UUID_RE.test(v) ? v : bad(`${f}: uuid`)),
    via: (v, f) => (core.VIAS.has(v) ? v : bad(`${f}: ${[...core.VIAS].join("|")}`)),
    null: (inner) => (v, f) => (v === null ? null : inner(v, f)),
    arr: (inner, max = 1000) => (v, f) => (Array.isArray(v) && v.length <= max ? v.map((x, n) => inner(x, `${f}[${n}]`)) : bad(`${f}: array of up to ${max}`)),
    // object with a strict set of fields: "field?" is optional; an extra field is refused
    obj: (schema) => (v, f = "body") => {
        if (!v || typeof v !== "object" || Array.isArray(v)) bad(`${f}: object expected`);
        const spec = Object.fromEntries(Object.entries(schema).map(([k, fn]) => [k.replace(/\?$/, ""), { fn, opt: k.endsWith("?") }]));
        const extra = Object.keys(v).filter((k) => !Object.hasOwn(spec, k));
        if (extra.length) bad(`${f}: extra fields ${extra.slice(0, 5).map((x) => x.slice(0, 40)).join(", ")} (allowed: ${Object.keys(spec).join(", ")})`);
        const out = {};
        for (const [k, { fn, opt }] of Object.entries(spec)) {
            if (v[k] === undefined) { if (!opt) bad(`${f}: no field ${k}`); continue; }
            out[k] = fn(v[k], f === "body" ? k : `${f}.${k}`);
        }
        return out;
    },
};
// agent: an agent key (of a track, stage, plan): a short name is the writer's account's agent, <owner>.<name> is an existing agent (core)
const TRACK = V.obj({ key: V.key, title: V.text, "color?": V.null(V.color), "uid?": V.uuid, "agent?": V.key });
// pilot target and stage rollout target: a number 1…PILOT_TARGET_MAX and a unit 1…PILOT_UNIT_MAX (the meaning of the pair is the core's)
const PTARGET = (v, f) => (Number.isInteger(v) && v >= 1 && v <= core.PILOT_TARGET_MAX ? v : bad(`${f}: integer 1…${core.PILOT_TARGET_MAX}`));
const PUNIT = (v, f) => (typeof v === "string" && v.length >= 1 && v.length <= core.PILOT_UNIT_MAX ? v : bad(`${f}: string of 1…${core.PILOT_UNIT_MAX} characters`));
// uids of a stage's "waits" targets: { target: uuid } (the key is the target's address, as in waits)
const WAITS_UID = (v, f) => (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length <= 1000
    ? Object.fromEntries(Object.entries(v).map(([k, u]) => [V.wait(k, `${f} (key)`), V.uuid(u, `${f}.${k.slice(0, 40)}`)])) : bad(`${f}: { target: uuid }`));
// uids of links (track_uid, who_uid, waits_uid) are additive to keys: the structure carries them from export, input without them goes by keys
// waits_unavailable: uids of unavailable cross-plan targets (the address does not carry over): the link stays on apply and on transfer
// dur: null means no estimate (only for an unplanned stage; the core checks); the field is required: no field ≠ null
// rollout_target/rollout_unit: the stage's rollout target (set --rollout/--unit): the pair is "only together", checked in the core
// acceptance (010): check — how the result is confirmed (the kind is the core's list), checker — who accepts it (a person key, like who);
// null clears (a cleared check clears the checker with it, in the core)
const CHECK = (v, f) => (typeof v === "string" && core.CHECK_KINDS.includes(v) ? v : bad(`${f}: ${core.CHECK_KINDS.join(" | ")}`));
const ITEM_SPEC = { key: V.key, "uid?": V.uuid, track: V.key, title: V.text, dur: V.null(V.dur), "note?": V.text, "waits?": V.arr(V.wait), "after?": V.date, "mr?": V.arr(V.mr), "who?": V.key,
    "track_uid?": V.uuid, "who_uid?": V.uuid, "waits_uid?": WAITS_UID, "waits_unavailable?": V.arr(V.uuid), "unplanned?": V.null(V.unplanned), "unplanned_from?": V.null(V.text), "agent?": V.key, "agent_uid?": V.uuid,
    "rollout_target?": V.null(PTARGET), "rollout_unit?": V.null(PUNIT), "check?": V.null(CHECK), "checker?": V.null(V.key), "checker_uid?": V.uuid };
const ITEM = V.obj(ITEM_SPEC);
// manual order (add / set): go before / after a stage of the same track, a key of this plan or its address "plan/key"; in a structure
// (apply, transfer) the order is the order of items, these fields are not there
const ORDER = { "before?": V.wait, "after_item?": V.wait };
// a removed stage in a plan transfer: the journal refers to it
const REMOVED = V.obj({ key: V.key, "uid?": V.uuid, "title?": V.text, "track?": (v, f) => (typeof v === "string" && v.length <= 64 ? v : bad(`${f}: string`)), "track_uid?": V.uuid });
const PLAN = V.obj({ "name?": V.name, "inbox?": V.bool, "uid?": V.uuid, "source_uid?": V.uid, "removed?": V.arr(REMOVED, 10_000), title: V.text, "area?": V.null(V.text), "note?": V.text, "goal?": V.key, "milestone?": V.key, "baseline?": V.date, "agent?": V.key, tracks: V.arr(TRACK, 200), items: V.arr(ITEM, 2000) });   // milestone and goal are one milestone (goal is the old name)
const STRUCTURE = V.obj({ "title?": V.text, "note?": V.text, "goal?": V.key, "milestone?": V.key, "agent?": V.key, "tracks?": V.arr(TRACK, 200), items: V.arr(ITEM, 2000) });
const EVENT_SPEC = { at: V.date, key: V.key, ev: V.ev, "mr?": V.mr, "why?": V.text, "effect?": V.text, "days?": V.days, "cost?": V.cost, "basis?": V.text, "uid?": V.uid, "item_uid?": V.uuid, "via?": V.via };
const LOG_SPEC = { at: V.date, text: V.text, "unplanned_why?": V.null(V.text), "unplanned_from?": V.null(V.text), "item?": V.null(V.key), "mr?": V.null(V.mrList), "who?": V.null(V.key), "uid?": V.uid, "item_uid?": V.null(V.uuid), "via?": V.via };
const EVENT = V.obj(EVENT_SPEC);
const BASELINE = V.obj({ at: V.date, why: V.text, data: (v, f) => (typeof v === "string" && v.length <= BODY_MAX ? v : bad(`${f}: JSON string`)), "keymap?": V.null((v, f) => (typeof v === "string" && v.length <= BODY_MAX ? v : bad(`${f}: string`))) });
const LOG = V.obj(LOG_SPEC);
// parked: a plan_parks journal record in a transfer (key is a stage, null is the plan)
const PARK = V.obj({ at: V.date, ev: (v, f) => (core.PARK_EVENTS.has(v) ? v : bad(`${f}: park | unpark`)), "key?": V.null(V.key), "item_uid?": V.null(V.uuid), "why?": V.null(V.text), "uid?": V.uid, "event_uid?": V.null(V.uid), "via?": V.via });
// questions in a transfer (publish, import): a question and its continuation (answer, drop, redirect); the addressee is a person key or ~owner
const QN = (v, f) => (Number.isInteger(v) && v >= 1 && v <= 999_999_999 ? v : bad(`${f}: question number, an integer ≥ 1`));
const QOPT = (v, f) => (Number.isInteger(v) && v >= 1 && v <= core.Q_OPTIONS_MAX ? v : bad(`${f}: option number 1…${core.Q_OPTIONS_MAX}`));
const QEV = (v, f) => (["answer", "drop", "redirect"].includes(v) ? v : bad(`${f}: answer | drop | redirect`));
// question parts: a part has text, a short title, options (label and description), "multiple allowed" and a recommendation (numbers
// and/or text); an answer has the part number, option numbers and/or its own text. An extra field is 400; the meaning (lengths, numbers, "nothing to change",
// "a multi-part question without parts is refused") is checked by the core
const QPART_OPT = V.obj({ label: V.text, "description?": V.text });
const QPART_REC = V.obj({ "options?": V.arr(QOPT, core.Q_OPTIONS_MAX), "text?": V.text });
const QPART = V.obj({ text: V.text, "title?": V.text, "options?": V.arr(QPART_OPT, core.Q_OPTIONS_MAX), "multi?": V.bool, "rec?": QPART_REC });
const QAPART = V.obj({ n: QN, "options?": V.arr(QOPT, core.Q_OPTIONS_MAX), "text?": V.text });
const QUESTION = V.obj({ n: QN, at: V.date, text: V.text, "uid?": V.uid, "options?": V.arr(V.text, core.Q_OPTIONS_MAX), "rec?": V.text, "cost?": V.text, "items?": V.arr(V.key, 50),
    "item_uids?": V.arr(V.uuid, 50), "to?": V.key, "event_uid?": V.uid, "via?": V.via, "parts?": V.arr(QPART, core.Q_PARTS_MAX) });
// reopen: reopening (a record of kind redirect to the current addressee, core.mjs QUESTIONS_SCHEMA)
const QEVENT = V.obj({ question_uid: V.uid, ev: QEV, at: V.date, "uid?": V.uid, "text?": V.text, "option?": QOPT, "to?": V.key, "reopen?": V.bool, "via?": V.via, "parts?": V.arr(QAPART, core.Q_PARTS_MAX) });
// a stage's "remaining" in a transfer: no text means cleared
const NOWTXT = (v, f) => (typeof v === "string" && v.length >= 1 && v.length <= core.NOW_TEXT_MAX ? v : bad(`${f}: string of 1…${core.NOW_TEXT_MAX} characters`));
const NOWREC = V.obj({ at: V.date, key: V.key, "item_uid?": V.null(V.uuid), "text?": V.null(NOWTXT), "by?": V.null(V.date), "held?": V.null(NOWTXT), "uid?": V.uid, "via?": V.via });
// pilots: the next check is "YYYY-MM-DD HH:MM" or "YYYY-MM-DD" (the plan time zone); the title is up to PILOT_TITLE_MAX
const PNEXT = (v, f) => (core.pilotNextOk(v) ? v : bad(`${f}: next check is YYYY-MM-DD HH:MM or YYYY-MM-DD`));
const PTITLE = (v, f) => (typeof v === "string" && v.length >= 1 && v.length <= core.PILOT_TITLE_MAX ? v : bad(`${f}: string of 1…${core.PILOT_TITLE_MAX} characters`));
const PCOVERED = (v, f) => (Number.isInteger(v) && v >= 0 ? v : bad(`${f}: integer ≥ 0`));
// metrics and thresholds: a metric name is 1…40 characters (core pilotMetricNameOk), a value is a finite number; a threshold is { metric, op, value }
const PNAME = (v, f) => (core.pilotMetricNameOk(v) ? v : bad(`${f}: metric name is 1…40 characters: letters, digits, «_», «.», «-»`));
const PVAL = (v, f) => (typeof v === "number" && Number.isFinite(v) ? v : bad(`${f}: finite number (12.5, -90, 0)`));
// goal units: an item of a measured list has key 1…200 without control characters, title up to 300, status done|todo,
// stage "<plan>/<key>"; the meaning (unique keys, stages exist) is the core's
const UKEY = (v, f) => (typeof v === "string" && v.trim().length >= 1 && v.length <= 200 && !/[\p{Cc}]/u.test(v) ? v : bad(`${f}: unit key is a string of 1…200 characters`));
const UNIT_TITLE = (v, f) => (typeof v === "string" && v.length <= 300 && !/[\p{Cc}]/u.test(v) ? v : bad(`${f}: string of up to 300 characters`));
const ITEMSTR = (v, f) => (typeof v === "string" && v.length >= 3 && v.length <= 200 && v.includes("/") ? v : bad(`${f}: stage is «<plan>/<key>»`));
const UNIT_ITEM = V.obj({ key: UKEY, "title?": V.null(UNIT_TITLE), status: (v, f) => (v === "done" || v === "todo" ? v : bad(`${f}: done | todo`)), "item?": V.null(ITEMSTR) });
const PMETRIC = V.obj({ name: PNAME, value: PVAL });
const PTHRESH = V.obj({ metric: PNAME, op: (v, f) => (core.PILOT_OPS.includes(v) ? v : bad(`${f}: operator is ${core.PILOT_OPS.join(" ")}`)), value: PVAL });
const PILOTREC = V.obj({ n: QN, at: V.date, since: (v, f) => (typeof v === "string" && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(v) ? v : bad(`${f}: YYYY-MM-DD HH:MM`)), title: PTITLE, key: V.key,
    "item_uid?": V.null(V.uuid), "where?": V.null(NOWTXT), "next?": V.null(PNEXT), "criterion?": V.null(NOWTXT), "from_uid?": V.null(V.uid), "target?": PTARGET, "unit?": PUNIT, "thresholds?": V.arr(PTHRESH, core.PILOT_THRESHOLDS_MAX), "uid?": V.uid, "via?": V.via });
const PEVENT = V.obj({ pilot_uid: V.uid, ev: (v, f) => (["check", "accept", "rollback", "extend"].includes(v) ? v : bad(`${f}: check | accept | rollback | extend`)), at: V.date,
    "text?": V.null(NOWTXT), "next?": V.null(PNEXT), "to_uid?": V.null(V.uid), "covered?": PCOVERED, "total?": PTARGET, "metrics?": V.arr(PMETRIC, core.PILOT_METRICS_MAX), "uid?": V.uid, "via?": V.via });
// mark of a pilot status operation: pause, resume, move, amend (fields are the amended fields), reopen (to_uid is the continuation)
const PMFIELDS = V.obj({ "where?": NOWTXT, "criterion?": NOWTXT, "target?": PTARGET, "unit?": PUNIT, "thresholds?": V.arr(PTHRESH, core.PILOT_THRESHOLDS_MAX) });
const PMARK = V.obj({ pilot_uid: V.uid, ev: (v, f) => (["pause", "resume", "next", "amend", "reopen"].includes(v) ? v : bad(`${f}: pause | resume | next | amend | reopen`)), at: V.date,
    "why?": V.null(NOWTXT), "next?": V.null(PNEXT), "to_uid?": V.null(V.uid), "fields?": PMFIELDS, "uid?": V.uid, "via?": V.via });
const CLOSE = V.obj({ at: V.date, ev: (v, f) => (v === "close" || v === "reopen" ? v : bad(`${f}: close | reopen`)), why: V.text, "forced?": V.null(V.text), "uid?": V.uid, "via?": V.via });
// fix of a stage event in a transfer (publish, import): the event is by uid; author fields are accepted and have no effect (the author of a transfer is
// the account, legacy), as with events; time format and meaning (order, future) are the core's
const FIXROW = V.obj({ event_uid: V.uid, ev: (v, f) => (core.EVENT_FIXES.has(v) ? v : bad(`${f}: ${[...core.EVENT_FIXES].join(" | ")}`)), "at_new?": V.null(V.text), why: V.text, at: V.date,
    "uid?": V.uid, "recorded_at?": V.text, "actor_user_id?": V.text, "actor_agent?": V.text, "via?": V.via });
// Kaiten card snapshot: exactly the fields that kaiten.mjs fetchCard returns; an extra field is refused; empty
// fields Kaiten sends as null (fetchCard normalizes them). Texts are up to 1 KB (the core cuts the same), url up to 2 KB,
// members up to 200 (REST input budget; the core allows more for transferable snapshots)
const CARD_TEXT = (v, f) => (v === null ? null : typeof v === "string" && v.length <= 1000 ? v : bad(`${f}: string of up to 1000 characters or null`));
const CARD_URLV = (v, f) => (v === null ? null : typeof v === "string" && v.length <= 2048 ? v : bad(`${f}: string of up to 2048 characters or null`));
const CARD_EXT = (v, f) => (/^[1-9]\d{0,14}$/.test(typeof v === "string" ? v : typeof v === "number" && Number.isSafeInteger(v) ? String(v) : "") ? String(v) : bad(`${f}: Kaiten card id, digits, 1…15 characters`));
const CARD_MEMBER = V.obj({ id: (v, f) => ((typeof v === "string" && v.trim() && v.length <= 64) || (typeof v === "number" && Number.isSafeInteger(v)) ? String(v) : bad(`${f}: assignee id, a string or a number`)), "name?": CARD_TEXT });
const CARD_SNAP = V.obj({ ext_id: CARD_EXT, "url?": CARD_URLV, "title?": CARD_TEXT, "type?": CARD_TEXT, "board?": CARD_TEXT, "column?": CARD_TEXT,
    "state?": (v, f) => (v === null || ["queued", "in_progress", "done"].includes(v) ? v : bad(`${f}: queued | in_progress | done | null`)),
    "members?": V.arr(CARD_MEMBER, 200), "due?": CARD_TEXT, "src_updated_at?": CARD_TEXT });
// cards in a transfer: export/import/publish carry `cards` and `item_cards` (exportPlan returns them
// when the journal has them); without these fields in the whitelist, importing a server plan with cards failed with "extra fields". The shape is
// exactly what the core accepts (cardsShape/itemCardsShape): a card by (source, ext_id), a link by the record's uid;
// the snapshot comes with the card. Record fields id/recorded_at/actor_* /via come from sync; they are accepted and have no effect
// (the author of a transfer is the account, as with events). members of a snapshot are null (that is how they lie in the journal), members of transferable
// snapshots are up to 500 (the core allows more than the REST input budget for snapshots)
const CARD_VIAV = (v, f) => (["link", "poll", "hook"].includes(v) ? v : bad(`${f}: link | poll | hook`));
const CARD_SNAPX = V.obj({ at: V.text, via: CARD_VIAV, "title?": CARD_TEXT, "type?": CARD_TEXT, "board?": CARD_TEXT, "column?": CARD_TEXT,
    "state?": (v, f) => (v === null || ["queued", "in_progress", "done"].includes(v) ? v : bad(`${f}: queued | in_progress | done | null`)),
    "members?": V.null(V.arr(CARD_MEMBER, 500)), "due?": CARD_TEXT, "src_updated_at?": CARD_TEXT });
const CARD_REC = V.obj({ source: V.text, ext_id: CARD_EXT, "url?": CARD_URLV, "n?": (v, f) => (Number.isSafeInteger(v) ? v : bad(`${f}: integer`)),
    "created_at?": V.text, "uid?": V.uid, "snap?": CARD_SNAPX });
const CLINK_REC = V.obj({ at: V.text, "key?": V.key, "item_uid?": V.text, "why?": V.null(V.text),
    "card?": V.obj({ source: V.text, ext_id: CARD_EXT, "url?": CARD_URLV }),
    "uid?": V.uid, "id?": (v, f) => (Number.isSafeInteger(v) && v >= 1 ? v : bad(`${f}: integer ≥ 1`)), "recorded_at?": V.text,
    "actor_user_id?": V.text, "actor_agent?": V.null(V.text), "via?": V.via });
// promises (009): the effort in hours (> 0, ≤ 10000) and a promised deadline (free text, the core's parseDue reads it: a date, a date with
// time and zone, ISO with offset, "none" withdraws); a field absent from the body stays undefined — promiseSet keeps the previous value,
// null withdraws it. PROM_REC is a journal row as export carries it (import replays the rows by uid, authorship as recorded)
const HOURS = (v, f) => (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 10000 ? v : bad(`${f}: number > 0 and ≤ 10000`));
const PROM_REC = V.obj({ uid: V.uid, target_type: (v, f) => (["plan", "stage", "question"].includes(v) ? v : bad(`${f}: plan | stage | question`)),
    target_uid: V.uid, "hours?": V.null(HOURS), "due?": V.null(V.text), "due_tz?": V.null(V.text), why: V.text, recorded_at: V.text,
    "actor_user_id?": V.null(V.text), "actor_agent?": V.null(V.text), "via?": V.null(V.via) });
const B = {
    // publish: the same whitelist as import; the name comes from the path
    upsert: V.obj({ plan: PLAN, "events?": V.arr(EVENT, 100_000), "logs?": V.arr(LOG, 100_000), "baselines?": V.arr(BASELINE, 10_000), "closes?": V.arr(CLOSE, 10_000), "parks?": V.arr(PARK, 10_000),
        "questions?": V.arr(QUESTION, 10_000), "question_events?": V.arr(QEVENT, 10_000), "nows?": V.arr(NOWREC, 100_000),
        "pilots?": V.arr(PILOTREC, 10_000), "pilot_events?": V.arr(PEVENT, 100_000), "pilot_marks?": V.arr(PMARK, 100_000), "event_fixes?": V.arr(FIXROW, 100_000),
        "cards?": V.arr(CARD_REC, 100_000), "item_cards?": V.arr(CLINK_REC, 100_000) }),
    // ref: an external reference <kind>:<ext_id> for the created object (a retry of the same reference returns the existing one, core)
    init: V.obj({ name: V.name, title: V.text, "goal?": V.key, "milestone?": V.key, "baseline?": V.date, "inbox?": V.bool, "agent?": V.key, "space?": V.text, "ref?": V.text, "hours?": V.null(HOURS), "due?": V.null(V.text) }),
    import: V.obj({ name: V.name, plan: PLAN, "events?": V.arr(EVENT, 100_000), "logs?": V.arr(LOG, 100_000), "baselines?": V.arr(BASELINE, 10_000), "closes?": V.arr(CLOSE, 10_000), "parks?": V.arr(PARK, 10_000),
        "questions?": V.arr(QUESTION, 10_000), "question_events?": V.arr(QEVENT, 10_000), "nows?": V.arr(NOWREC, 100_000),
        "pilots?": V.arr(PILOTREC, 10_000), "pilot_events?": V.arr(PEVENT, 100_000), "pilot_marks?": V.arr(PMARK, 100_000), "event_fixes?": V.arr(FIXROW, 100_000),
        "cards?": V.arr(CARD_REC, 100_000), "item_cards?": V.arr(CLINK_REC, 100_000), "promises?": V.arr(PROM_REC, 100_000) }),
    // area: the area name (the core checks the length and a single line); null clears it
    // agent: the plan's agent (null clears it)
    patchPlan: V.obj({ "title?": V.text, "about?": V.text, "goal?": V.key, "milestone?": V.key, "area?": V.null(V.text), "agent?": V.null(V.key) }),
    close: V.obj({ why: V.text, "force?": V.bool }),
    why: V.obj({ why: V.text }),
    // parked: park needs a reason, unpark takes one optionally
    unpark: V.obj({ "why?": V.text }),
    structure: V.obj({ structure: STRUCTURE, "why?": V.text }),
    addTrack: V.obj({ key: V.key, "title?": V.text, "color?": V.color, "agent?": V.key }),
    patchTrack: V.obj({ "title?": V.text, "color?": V.color, "agent?": V.null(V.key) }),
    addItem: V.obj({ ...ITEM_SPEC, ...ORDER, "ref?": V.text, "hours?": V.null(HOURS), "due?": V.null(V.text) }),
    // rollout_target/rollout_unit: the rollout target; null clears it (CLI --rollout -)
    patchItem: V.obj({ ...ORDER, "title?": V.text, "dur?": V.null(V.dur), "track?": V.key, "after?": V.null(V.date), "waits?": V.null(V.arr(V.wait)), "mr?": V.arr(V.mr), "who?": V.null(V.key), "note?": V.null(V.text), "unplanned?": V.null(V.unplanned), "unplanned_from?": V.null(V.text), "agent?": V.null(V.key), "rollout_target?": V.null(PTARGET), "rollout_unit?": V.null(PUNIT), "check?": V.null(CHECK), "checker?": V.null(V.key) }),
    // take: the reason to "take" someone else's stage (a session agent; core: only start / mr / deployed / done / wait)
    event: V.obj({ ev: V.ev, "why?": V.text, "effect?": V.text, "mr?": V.mr, "days?": V.days, "cost?": V.cost, "basis?": V.text, "at?": V.date, "take?": V.text, "due?": V.null(V.text) }),
    // fix of a stage event: annul | restore | at; time format and meaning (order, future) are the core's
    fixEvent: V.obj({ ev: (v, f) => (core.EVENT_FIXES.has(v) ? v : bad(`${f}: ${[...core.EVENT_FIXES].join(" | ")}`)), "at?": V.text, why: V.text }),
    log: V.obj({ text: V.text, "item?": V.key, "mr?": V.mrList, "who?": V.key, "at?": V.date, "unplanned?": V.text, "from?": V.text }),
    person: V.obj({ name: V.text, "color?": V.color }),
    off: V.obj({ "to?": V.date, "why?": V.text }),
    // draft: only the name (the source comes from the path; a copy from the server is CLI-only, in its own database); apply takes a reason for removed stages
    draft: V.obj({ "as?": V.name }),
    draftApply: V.obj({ "why?": V.text, "expect?": V.text }),
    // a read-only link to a draft: its lifetime in days (1…SHARE_DAYS_MAX, default SHARE_DAYS: the core)
    draftShare: V.obj({ "days?": (v, f) => (Number.isInteger(v) && v >= 1 && v <= core.SHARE_DAYS_MAX ? v : bad(`${f}: integer 1…${core.SHARE_DAYS_MAX}`)) }),
    // rename: a plan gets a new name (format: core), a stage / track / person gets a new key
    rename: V.obj({ name: V.name }),
    rekey: V.obj({ key: V.key }),
    // questions: ask (stages are keys of this plan; to is a person key or owner), answer (text and/or option number),
    // drop (why), redirect (to whom, why), reopen (why). An answer to an answered question changes the answer; prev is the answer the
    // writer changes (uid of the current answer or "none" for an open one): if it changed since, 409 (the page always sends it, the CLI does not)
    ask: V.obj({ text: V.text, "items?": V.arr(V.key, 50), "options?": V.arr(V.text, core.Q_OPTIONS_MAX), "rec?": V.text, "cost?": V.text, "to?": V.key, "at?": V.date, "parts?": V.arr(QPART, core.Q_PARTS_MAX), "due?": V.null(V.text) }),
    answer: V.obj({ "text?": V.text, "option?": QOPT, "at?": V.date, "prev?": V.uid, "parts?": V.arr(QAPART, core.Q_PARTS_MAX) }),
    reopen: V.obj({ why: V.text, "at?": V.date }),
    unask: V.obj({ why: V.text, "at?": V.date }),
    redirect: V.obj({ to: V.key, "why?": V.text, "at?": V.date }),
    // a stage's "remaining": text is a string or null (clear); by is a day in the plan time zone, held is what holds it (not on clearing)
    now: V.obj({ text: V.null(NOWTXT), "by?": V.null(V.date), "held?": V.null(NOWTXT), "at?": V.date, "take?": V.text }),
    // pilots: open (title, where, next check, criterion), check (result; next is the next check, none means "waits for a decision"), close
    // (outcome; accept / rollback need why; extend takes the title of the next pilot, where and next optional, otherwise the previous ones)
    pilot: V.obj({ title: PTITLE, where: NOWTXT, next: PNEXT, criterion: NOWTXT, "target?": PTARGET, "unit?": PUNIT, "thresholds?": V.arr(PTHRESH, core.PILOT_THRESHOLDS_MAX), "at?": V.date, "take?": V.text }),
    pilotCheck: V.obj({ text: NOWTXT, "next?": V.null(PNEXT), "covered?": PCOVERED, "total?": PTARGET, "metrics?": V.arr(PMETRIC, core.PILOT_METRICS_MAX), "at?": V.date, "take?": V.text }),
    pilotClose: V.obj({ outcome: (v, f) => (["accept", "rollback", "extend"].includes(v) ? v : bad(`${f}: accept | rollback | extend`)), "why?": NOWTXT, "title?": PTITLE, "where?": NOWTXT, "next?": PNEXT, "target?": PTARGET, "unit?": PUNIT, "thresholds?": V.arr(PTHRESH, core.PILOT_THRESHOLDS_MAX), "at?": V.date, "take?": V.text }),
    // pilot status operations: pause (why), resume (next check required, reason optional),
    // move (next check and reason required), amend (at least one field, core; reason required), reopen (reason required,
    // next check optional, otherwise the previous one)
    pilotPause: V.obj({ why: NOWTXT, "at?": V.date, "take?": V.text }),
    pilotResume: V.obj({ next: PNEXT, "why?": NOWTXT, "at?": V.date, "take?": V.text }),
    pilotNext: V.obj({ next: PNEXT, why: NOWTXT, "at?": V.date, "take?": V.text }),
    pilotAmend: V.obj({ "where?": NOWTXT, "criterion?": NOWTXT, "target?": PTARGET, "unit?": PUNIT, "thresholds?": V.arr(PTHRESH, core.PILOT_THRESHOLDS_MAX), why: NOWTXT, "at?": V.date, "take?": V.text }),
    pilotReopen: V.obj({ why: NOWTXT, "next?": PNEXT, "at?": V.date, "take?": V.text }),
    // goals above plans: add (share denominators only together, base ≠ target, core), amend the measure (reason
    // required, null for unit/base-at/due/why clears), link a stage "<plan>/<key>" (meaning: core), measurement (k/N where the goal is in shares).
    // goal units: base/target/better are optional (a list goal has none; the core checks the meaning), units marks a list goal on creation
    outcomeAdd: V.obj({ title: PTITLE, "why?": V.text, metric: PNAME, "unit?": PUNIT, "base?": PVAL, "base_total?": PTARGET, "base_at?": V.date,
        "target?": PVAL, "target_total?": PTARGET, "better?": (v, f) => (v === "less" || v === "more" ? v : bad(`${f}: less | more`)), "due?": V.date,
        "every?": (v, f) => (Number.isInteger(v) && v >= 1 && v <= 366 ? v : bad(`${f}: integer 1…366`)), "units?": V.bool }),
    outcomeAmend: V.obj({ "title?": PTITLE, "why?": V.null(V.text), "unit?": V.null(PUNIT), "base?": PVAL, "base_total?": PTARGET,
        "base_at?": V.null(V.date), "target?": PVAL, "target_total?": PTARGET, "due?": V.null(V.date),
        "every?": (v, f) => (Number.isInteger(v) && v >= 1 && v <= 366 ? v : bad(`${f}: integer 1…366`)), "units?": V.bool, reason: V.text }),
    outcomeLink: V.obj({ item: ITEMSTR }),
    outcomeUnlink: V.obj({ item: ITEMSTR, "why?": V.text }),
    // goal units: a list measurement (items instead of a number; the meaning, unique keys and stages are checked by the core),
    // skipping a unit (reason required) and unskipping (reason optional): the goal owner (authz)
    outcomeSkip: V.obj({ key: UKEY, why: V.text }),
    outcomeUnskip: V.obj({ key: UKEY, "why?": V.text }),
    // goal states: state transitions; a reason is required for cancel/pause/reopen (B.why), optional for reach/resume;
    // resume takes a new due date --due (meaning: core)
    // goal states: close stays in the routes for older clients; the core refuses with a hint, the reason is optional
    outcomeClose: V.obj({ "why?": V.text }),
    outcomeReach: V.obj({ "why?": V.text }),
    outcomeCancel: V.obj({ why: V.text }),
    outcomePause: V.obj({ why: V.text }),
    outcomeResume: V.obj({ "due?": V.date, "why?": V.text }),
    // access to the service (plan-access): gateway account ids and a reason
    // co-owners of a plan: a person of the directory (key, email or account id) and a reason
    owner: V.obj({ person: V.text, why: V.text }),
    // boards and cards (plan-kanban): the board is "<space>/<key>", a card is K-<n>; the meaning and the rights are the core's
    boardAdd: V.obj({ "space?": V.text, key: V.text, "title?": V.text, "columns?": V.arr(V.text, 30) }),
    boardSet: V.obj({ board: V.text, "title?": V.text, "archive?": V.bool, "why?": V.text }),
    boardCol: V.obj({ board: V.text, op: V.text, "col?": V.text, "title?": V.text, "after?": V.null(V.text), "wip?": V.null((v, f) => (Number.isInteger(v) && v >= 1 && v <= 999 ? v : bad(`${f}: integer 1…999`))) }),
    kcardAdd: V.obj({ board: V.text, title: V.text, "body?": V.text, "col?": V.text, "assignee?": V.text, "due?": V.text, "labels?": V.arr(V.text, 20), "after?": V.text, "before?": V.text, "stage?": V.text, "ref?": V.text }),
    kcardSet: V.obj({ "title?": V.text, "body?": V.null(V.text), "assignee?": V.null(V.text), "due?": V.null(V.text), "labels?": V.arr(V.text, 20), "addLabels?": V.arr(V.text, 20), "rmLabels?": V.arr(V.text, 20), "stage?": V.null(V.text), "why?": V.text }),
    kcardMove: V.obj({ "col?": V.text, "after?": V.text, "before?": V.text, "why?": V.text }),
    kcardComment: V.obj({ text: V.text }),
    kcardArchive: V.obj({ "restore?": V.bool, "why?": V.text }),
    // external references (ext_refs): attach a reference <kind>:<ext_id> to an existing target (<plan>, <plan>/<key> or K-<n>);
    // the meaning and the rights are the core's (the right to change the target; one external id points to one target, forever)
    refAdd: V.obj({ target: V.text, ref: V.text }),
    // promise (009): one record of the promise journal — the target is a stage (key) or a question (Q-<n>, <n> or uid), neither means
    // the plan; why is required; hours/due absent from the body keep the previous values, null withdraws (the meaning is the core's)
    promise: V.obj({ "key?": V.key, "question?": V.text, "hours?": V.null(HOURS), "due?": V.null(V.text), why: V.text }),
    // snap: a named snapshot of one or more plans at this moment (one snapshot per plan, one transaction); the name is 1…80
    // characters without control characters and unique per plan forever, "now" is reserved — the meaning is the core's (snapTake)
    snapTake: V.obj({ plans: V.arr(V.name, 50), name: (v, f) => (typeof v === "string" && v.length >= 1 && [...v].length <= 80 && !/[\p{Cc}]/u.test(v) ? v : bad(`${f}: string of 1…80 characters, without control characters`)), "why?": V.text }),
    // spaces: an address is root/team/…; a role is checked by the core
    spaceAdd: V.obj({ "parent?": V.text, key: V.text, "title?": V.text, "visibility?": V.text, "note?": V.text }),
    spaceGrant: V.obj({ space: V.text, person: V.text, "role?": V.text, why: V.text }),
    spaceVis: V.obj({ space: V.text, visibility: V.text, why: V.text }),
    spaceRename: V.obj({ space: V.text, "key?": V.text, "title?": V.text, why: V.text }),
    spaceMove: V.obj({ space: V.text, to: V.text, why: V.text }),
    spaceRm: V.obj({ space: V.text, why: V.text }),
    planMove: V.obj({ space: V.text, why: V.text }),
    access: V.obj({ ids: V.arr((v, f) => (typeof v === "string" && core.ACCOUNT_ID_RE.test(v) ? v : bad(`${f}: account id, [A-Za-z0-9_-]{1,64}`)), core.ACCESS_IDS_MAX), why: V.text }),
    measure: V.obj({ "value?": PVAL, "total?": PTARGET, "at?": PNEXT, source: (v, f) => (typeof v === "string" && v.length >= 1 && v.length <= 120 ? v : bad(`${f}: string of 1…120 characters`)), "pilot_event_uid?": V.null(V.uuid), "items?": V.arr(UNIT_ITEM, core.OUTCOME_ITEMS_MAX) }),
    // card: the caller brings the card snapshot; the CLI reads Kaiten with ITS OWN key and sends
    // a ready snapshot (ref is no longer accepted: the service does not call Kaiten). The shape is strictly the fetchCard fields: ext_id is digits,
    // url up to 2 KB, texts up to 1 KB, members up to 200; the meaning and the write are the core's (a card is created by (source, ext_id))
    cardLink: V.obj({ snap: CARD_SNAP, why: V.text, "move?": V.bool }),
    // snapshot from an agent (cards refresh): the same schema, fields re-read with the person's key
    cardSnap: V.obj({ snap: CARD_SNAP }),
    // outcome of the back link from the assignee: set with the id of the link it set, failed with the error text (without the key: the CLI
    // reads Kaiten with its own key, the key does not get into the text), removed means removed (link_id is the id of the removed link)
    cardBacklink: V.obj({ state: (v, f) => (["set", "failed", "removed"].includes(v) ? v : bad(`${f}: set | failed | removed`)),
        "link_id?": (v, f) => ((typeof v === "string" || typeof v === "number") && /^[\w.-]{1,64}$/.test(String(v)) ? String(v) : bad(`${f}: link id, up to 64 characters`)),
        "error?": (v, f) => (typeof v === "string" && v.length >= 1 && v.length <= 1000 ? v : bad(`${f}: string of 1…1000 characters`)) }),
    // the list for an agent's cards refresh on a server plan
    cardRefresh: V.obj({ "limit?": (v, f) => (Number.isInteger(v) && v >= 1 && v <= core.FEED_MAX ? v : bad(`${f}: integer 1…${core.FEED_MAX}`)) }),
};
// query parameters: a whitelist, each one with a check
const Q = {
    all: (v) => (v === "1" || v === "0" ? v === "1" : bad("all: 1 | 0")),
    mine: (v) => (v === "1" || v === "0" ? v === "1" : bad("mine: 1 | 0")),
    open: (v) => (v === "1" || v === "0" ? v === "1" : bad("open: 1 | 0")),
    all_agents: (v) => (v === "1" || v === "0" ? v === "1" : bad("all_agents: 1 | 0")),
    agent: (v) => V.key(v, "agent"),
    board: (v) => V.text(v, "board"),
    assignee: (v) => V.text(v, "assignee"),
    label: (v) => V.text(v, "label"),
    due_before: (v) => V.date(v, "due_before"),
    overdue: (v) => (v === "1" || v === "0" ? v === "1" : bad("overdue: 1 | 0")),
    archived: (v) => (v === "1" || v === "0" ? v === "1" : bad("archived: 1 | 0")),
    space: (v) => V.text(v, "space"),
    for: (v) => V.key(v, "for"),
    dry: (v) => (v === "1" || v === "0" ? v === "1" : bad("dry: 1 | 0")),
    structure: (v) => (v === "1" || v === "0" ? v === "1" : bad("structure: 1 | 0")),
    since: (v) => V.date(v, "since"),
    from: (v) => V.date(v, "from"),
    to: (v) => V.date(v, "to"),
    plan: (v) => (PLAN_NAME_RE.test(v) ? v : bad("plan: plan name is Latin letters, digits, _ . ~ -, up to 64 characters")),
    who: (v) => V.key(v, "who"),
    // the "All plans" set (?plans=a,b,c): format and limit are in ui/route.mjs plansParam
    plans: (v) => { const r = plansParam(v); return r?.error ? bad(r.error[1]) : r; },
    // the area screen (?area=<name>): an area name as ui/route.mjs areaParam; a bad one is 400, an unknown area — an empty Gantt
    area: (v) => { const r = areaParam(v); return r?.error ? bad(r.error[1]) : r; },
    // search: text of 1…FIND_Q_MAX characters without control characters; a key prefix is key characters
    q: (v) => (v.trim() && v.length <= core.FIND_Q_MAX && !/[\p{Cc}]/u.test(v) ? v : bad(`q: text of 1…${core.FIND_Q_MAX} characters without control characters`)),
    prefix: (v) => (/^[\w.~-]{1,64}$/.test(v) ? v : bad("prefix: key prefix of [A-Za-z0-9_.~-], up to 64 characters")),
    // feed: strict values; an unknown one is 400, not an empty answer
    actor: (v) => V.key(v, "actor"),
    via: (v) => (core.FEED_VIAS.has(v) ? v : bad(`via: ${[...core.FEED_VIAS].join("|")}`)),
    ev: (v) => (core.FEED_EVENTS.has(v) ? v : bad(`ev: ${[...core.FEED_EVENTS].join("|")}`)),
    kind: (v) => (core.FEED_KINDS.has(v) ? v : bad(`kind: ${[...core.FEED_KINDS.keys()].join("|")}`)),
    before: (v) => (core.FEED_CURSOR_RE.test(v) ? v : bad("before: feed page cursor (next of the previous page)")),
    limit: (v) => (/^\d{1,3}$/.test(v) && +v >= 1 && +v <= core.FEED_MAX ? +v : bad(`limit: integer 1…${core.FEED_MAX}`)),
    after: (v) => {
        let a; try { a = JSON.parse(v); } catch { bad("after: JSON { e, l, c, b, p, q, a, n, i, j, k, f, r, s, x, y, w }"); }
        return V.obj({ "e?": cursor, "l?": cursor, "c?": cursor, "b?": cursor, "p?": cursor, "q?": cursor, "a?": cursor, "n?": cursor, "i?": cursor, "j?": cursor, "k?": cursor, "f?": cursor, "r?": cursor, "s?": cursor, "x?": cursor, "y?": cursor, "w?": cursor })(a, "after");
    },
    // questions: state, addressee (person key or owner), mine only; pilots: open | closed | all (the meaning per kind is checked by the core: 422);
    // goals states: goals are active | set | paused | reached | cancelled | all (one shared whitelist, meaning: core)
    state: (v) => (["open", "answered", "dropped", "closed", "active", "set", "paused", "reached", "cancelled", "all"].includes(v) ? v : bad("state: open | answered | dropped | closed | active | set | paused | reached | cancelled | all")),
    to: (v) => V.key(v, "to"),
    // external references: <kind>:<ext_id> and a target (<plan>, <plan>/<key> or K-<n>); the format is the core's (parseRef, refTargetAt)
    ref: (v) => V.text(v, "ref"),
    target: (v) => V.text(v, "target"),
    // promise: a stage key or a question (Q-<n>, <n> or uid); the format is the core's (promiseTargetAt, needQuestion)
    key: (v) => V.key(v, "key"),
    question: (v) => V.text(v, "question"),
    // snap diff: the two moments — a snapshot name, b may be "now"; the existence and the format are the core's (snapDiff)
    a: (v) => V.text(v, "a"),
    b: (v) => V.text(v, "b"),
};
// pilot list parameters, the same for REST and the local serve (plan.mjs): an unknown one is bad_request
export const PILOTS_Q = ["plan", "state"];
export function pilotsParams(query) {
    const q = {};
    for (const [k, v] of query) { if (!PILOTS_Q.includes(k)) bad(`parameter ${k.slice(0, 40)} is not supported (allowed: ${PILOTS_Q.join(", ")})`); q[k] = Q[k](v); }
    return q;
}
// feed parameters, the same for REST and the local serve (plan.mjs): an unknown name or value is bad_request
const FEED_Q = ["plan", "actor", "via", "ev", "kind", "before", "since", "limit"];
export function feedParams(query) {
    const q = {};
    for (const [k, v] of query) { if (!FEED_Q.includes(k)) bad(`parameter ${k.slice(0, 40)} is not supported (allowed: ${FEED_Q.join(", ")})`); q[k] = Q[k](v); }
    return q;
}
// body of a question write from the local serve page (plan.mjs), the same whitelist as REST: answer · drop · redirect · reopen
export const questionBody = (op, b) => ({ answer: B.answer, drop: B.unask, redirect: B.redirect, reopen: B.reopen })[op](b && typeof b === "object" && !Array.isArray(b) ? b : bad("body is a JSON object"));
// board card writes of the loopback page (aiplan serve): the same body schemas as the REST routes below
export const kcardBody = (op, b) => ({ add: B.kcardAdd, set: B.kcardSet, move: B.kcardMove, comment: B.kcardComment })[op](b && typeof b === "object" && !Array.isArray(b) ? b : bad("body is a JSON object"));
// a column write of a board (add, rename, move, wip, rm): the body of POST /api/boards/col, the same for REST and the loopback page; colWrite is
// the one dispatch to the core for both (rights — the space role "board" — and the meaning are the core's)
export const COL_OPS = ["add", "rename", "move", "wip", "rm"];
export function colBody(b) {
    const v = B.boardCol(b && typeof b === "object" && !Array.isArray(b) ? b : bad("body is a JSON object"));
    if (!COL_OPS.includes(v.op)) bad(`op: ${COL_OPS.join(" | ")}`);
    if (v.op !== "add" && v.col == null) bad(`col: required for ${v.op}`);
    return v;
}
export const colWrite = (s, ctx, b) => ({ add: () => core.colAdd(s, ctx, b.board, b), rename: () => core.colRename(s, ctx, b.board, b.col, b), move: () => core.colMove(s, ctx, b.board, b.col, b),
    wip: () => core.colWip(s, ctx, b.board, b.col, b), rm: () => core.colRemove(s, ctx, b.board, b.col) })[b.op]();
// a stage event of the loopback page (aiplan serve, the stage panel's buttons): narrower than B.event — only the events the panel offers and
// their fields (no at, days, cost, take); the meaning (effect required for done, why for wait) is the core's
export const PAGE_EVENTS = ["start", "deployed", "done", "wait"];
const PAGE_EVENT = V.obj({ ev: (v, f) => (PAGE_EVENTS.includes(v) ? v : bad(`${f}: ${PAGE_EVENTS.join(" | ")}`)), "why?": V.text, "effect?": V.text, "mr?": V.mr });
export const pageEventBody = (b) => PAGE_EVENT(b && typeof b === "object" && !Array.isArray(b) ? b : bad("body is a JSON object"));
// a fix of a stage event from the loopback page (the panel's "fix" form): the same body schema as the REST route (ev annul | at | restore, at?, why)
export const fixEventBody = (b) => B.fixEvent(b && typeof b === "object" && !Array.isArray(b) ? b : bad("body is a JSON object"));
// question list parameters, the same for REST and the local serve (plan.mjs): an unknown one is bad_request
export const QUESTIONS_Q = ["plan", "state", "who", "to", "mine"];
// task report parameters, the same for REST and the local serve (plan.mjs): from/to dates, area — an area name
export const TASK_REPORT_Q = ["from", "to", "area"];
export function taskReportParams(query) {
    const q = {};
    for (const [k, v] of query) { if (!TASK_REPORT_Q.includes(k)) bad(`parameter ${k.slice(0, 40)} is not supported (allowed: ${TASK_REPORT_Q.join(", ")})`); q[k] = Q[k](v); }
    return q;
}
export function questionsParams(query) {
    const q = {};
    for (const [k, v] of query) { if (!QUESTIONS_Q.includes(k)) bad(`parameter ${k.slice(0, 40)} is not supported (allowed: ${QUESTIONS_Q.join(", ")})`); q[k] = Q[k](v); }
    return q;
}
function cursor(v, f) { return Number.isSafeInteger(v) && v >= 0 ? v : bad(`${f}: integer ≥ 0`); }
// path segment: broken percent-encoding is 400; a plan name has the core's format (invalid)
const seg = (x) => { try { return decodeURIComponent(x); } catch { bad("path: broken percent-encoding"); } };
const planParam = (x) => { const r = planSegment(x); if (r.error) throw new PlanError(...r.error); return r.name; };
const keyParam = (x) => V.key(seg(x), "key in path");
// a snapshot name in the path (/api/plans/<plan>/snaps/<name>): URL-encoded; 1…80 characters without control characters, as the core
// takes them (the meaning — the name unique per plan, "now" reserved — is the core's, snapTake)
const snapNameParam = (x) => { const a = seg(x); return a.length >= 1 && [...a].length <= 80 && !/[\p{Cc}]/u.test(a) ? a : bad("snap name: string of 1…80 characters, without control characters"); };

// ── routes ──────────────────────────────────────────────────────────────────────────────────────────────
// [method, path, { body?, query?: [names], html?, read? }, (s, ctx, { p, q, b }) → result]. p is the path segments: the plan is p[0]
const P = "/api/plans/([^/]+)";
const ROUTES = [
    ["GET", /^\/api\/me$/, {}, (s, ctx) => core.me(s, ctx)],
    ["GET", /^\/api\/plans$/, { query: ["all"] }, (s, ctx, { q }) => core.listPlans(s, ctx, { all: !!q.all })],
    ["POST", /^\/api\/plans$/, { raw: true }, (s, ctx, { b }) => {
        if (b && typeof b === "object" && !Array.isArray(b) && Object.hasOwn(b, "plan")) return core.importPlan(s, ctx, B.import(b));
        return core.initPlan(s, ctx, B.init(b));
    }],
    ["GET", new RegExp(`^${P}$`), {}, (s, ctx, { p }) => core.planView(s, ctx, p[0])],
    ["PUT", new RegExp(`^${P}$`), { body: B.upsert }, (s, ctx, { p, b }) => core.upsertPlan(s, ctx, { name: p[0], ...b })],
    ["PATCH", new RegExp(`^${P}$`), { body: B.patchPlan }, (s, ctx, { p, b }) => core.patchPlan(s, ctx, p[0], b)],
    ["POST", new RegExp(`^${P}/rename$`), { body: B.rename }, (s, ctx, { p, b }) => core.renamePlan(s, ctx, p[0], b.name)],
    ["POST", new RegExp(`^${P}/close$`), { body: B.close }, (s, ctx, { p, b }) => core.closePlan(s, ctx, p[0], b)],
    ["POST", new RegExp(`^${P}/reopen$`), { body: B.why }, (s, ctx, { p, b }) => core.reopenPlan(s, ctx, p[0], b)],
    ["POST", new RegExp(`^${P}/rebaseline$`), { body: B.why }, (s, ctx, { p, b }) => core.rebaseline(s, ctx, p[0], b)],
    // parked: a plan (plan owner) and a stage (like stage events)
    // co-owners of a plan: view, grant, revoke (the plan owner, a co-owner or admin; core, authz "owner")
    ["GET", new RegExp(`^${P}/owners$`), {}, (s, ctx, { p }) => core.ownerList(s, ctx, p[0])],
    ["POST", new RegExp(`^${P}/owners$`), { body: B.owner }, (s, ctx, { p, b }) => core.ownerAdd(s, ctx, p[0], b)],
    // boards and cards (plan-kanban); the address of a board has slashes: in the query or the body. /api/kcards, since /api/cards are the Kaiten mirrors
    ["GET", /^\/api\/boards$/, { query: ["archived"] }, (s, ctx, { q }) => core.boardList(s, ctx, { archived: !!q.archived })],
    ["GET", /^\/api\/boards\/view$/, { query: ["board", "assignee", "label", "due_before", "overdue", "q", "archived"] }, (s, ctx, { q }) =>
        core.boardView(s, ctx, q.board, { assignee: q.assignee, label: q.label, dueBefore: q.due_before, overdue: !!q.overdue, q: q.q, archived: !!q.archived })],
    ["POST", /^\/api\/boards$/, { body: B.boardAdd }, (s, ctx, { b }) => core.boardAdd(s, ctx, b)],
    ["POST", /^\/api\/boards\/set$/, { body: B.boardSet }, (s, ctx, { b }) => core.boardSet(s, ctx, b.board, b)],
    ["POST", /^\/api\/boards\/col$/, { body: colBody }, (s, ctx, { b }) => colWrite(s, ctx, b)],
    ["POST", /^\/api\/kcards$/, { body: B.kcardAdd }, (s, ctx, { b }) => core.cardAdd(s, ctx, b.board, b)],
    ["GET", /^\/api\/kcards\/(K-\d+)$/i, {}, (s, ctx, { p }) => core.cardShow(s, ctx, p[0])],
    ["POST", /^\/api\/kcards\/(K-\d+)\/set$/i, { body: B.kcardSet }, (s, ctx, { p, b }) => core.cardSet(s, ctx, p[0], b)],
    ["POST", /^\/api\/kcards\/(K-\d+)\/move$/i, { body: B.kcardMove }, (s, ctx, { p, b }) => core.cardMove(s, ctx, p[0], b)],
    ["POST", /^\/api\/kcards\/(K-\d+)\/comment$/i, { body: B.kcardComment }, (s, ctx, { p, b }) => core.cardComment(s, ctx, p[0], b.text)],
    ["POST", /^\/api\/kcards\/(K-\d+)\/archive$/i, { body: B.kcardArchive }, (s, ctx, { p, b }) => core.cardArchive(s, ctx, p[0], b)],
    // external references (ext_refs): (kind, ext_id) → a plan, a stage or a card by uid; a lookup (GET /api/refs?ref=), the references
    // of a target (GET /api/refs/ls?target=) and attaching a reference to an existing one (POST /api/refs {target, ref}); the meaning,
    // the visibility and the rights are the core's (refFind, refList, refAdd)
    ["GET", /^\/api\/refs$/, { query: ["ref"] }, (s, ctx, { q }) => core.refFind(s, ctx, q.ref)],
    ["GET", /^\/api\/refs\/ls$/, { query: ["target"] }, (s, ctx, { q }) => core.refList(s, ctx, q.target)],
    ["POST", /^\/api\/refs$/, { body: B.refAdd }, (s, ctx, { b }) => core.refAdd(s, ctx, b.target, b.ref)],
    // named snapshots (plan_snaps): the snapshots of a plan (GET …/snaps), one of them (GET …/snaps/<name>, the name URL-encoded),
    // the difference of two moments (GET …/snaps-diff?a=&b=, b defaults to now) and a take (POST /api/snaps { plans, name, why? });
    // the meaning, the visibility and the rights are the core's (snapList, snapShow, snapDiff, snapTake)
    ["GET", new RegExp(`^${P}/snaps$`), {}, (s, ctx, { p }) => core.snapList(s, ctx, p[0])],
    ["GET", new RegExp(`^${P}/snaps/([^/]+)$`), {}, (s, ctx, { p }) => core.snapShow(s, ctx, p[0], p[1])],
    ["GET", new RegExp(`^${P}/snaps-diff$`), { query: ["a", "b"] }, (s, ctx, { p, q }) => core.snapDiff(s, ctx, p[0], q.a, q.b)],
    ["POST", /^\/api\/snaps$/, { body: B.snapTake }, (s, ctx, { b }) => core.snapTake(s, ctx, b.plans, b.name, { why: b.why })],
    // promises (009): one record of the promise journal (POST …/promise { key?, question?, hours?, due?, why }) and the current
    // promise with its history (GET …/promise?key=|question=); the meaning, the target resolution and the rights are the core's
    ["POST", new RegExp(`^${P}/promise$`), { body: B.promise }, (s, ctx, { p, b }) => core.promiseSet(s, ctx, p[0], b)],
    ["GET", new RegExp(`^${P}/promise$`), { query: ["key", "question"] }, (s, ctx, { p, q }) => ({ current: core.promiseOf(s, ctx, p[0], q), history: core.promiseHistory(s, ctx, p[0], q) })],
    // spaces: a tree above plans (the address is in the query or the body: it contains slashes)
    ["GET", /^\/api\/spaces$/, {}, (s, ctx) => core.spaceList(s, ctx)],
    ["GET", /^\/api\/spaces\/show$/, { query: ["space"] }, (s, ctx, { q }) => core.spaceShow(s, ctx, q.space ?? "root")],
    ["POST", /^\/api\/spaces$/, { body: B.spaceAdd }, (s, ctx, { b }) => core.spaceAdd(s, ctx, b)],
    ["POST", /^\/api\/spaces\/grant$/, { body: B.spaceGrant }, (s, ctx, { b }) => core.spaceGrant(s, ctx, b.space, b)],
    ["POST", /^\/api\/spaces\/revoke$/, { body: B.spaceGrant }, (s, ctx, { b }) => core.spaceRevoke(s, ctx, b.space, b)],
    ["POST", /^\/api\/spaces\/visibility$/, { body: B.spaceVis }, (s, ctx, { b }) => core.spaceSetVisibility(s, ctx, b.space, b.visibility, b)],
    ["POST", /^\/api\/spaces\/rename$/, { body: B.spaceRename }, (s, ctx, { b }) => core.spaceRename(s, ctx, b.space, b)],
    ["POST", /^\/api\/spaces\/move$/, { body: B.spaceMove }, (s, ctx, { b }) => core.spaceMove(s, ctx, b.space, b.to, b)],
    ["POST", /^\/api\/spaces\/rm$/, { body: B.spaceRm }, (s, ctx, { b }) => core.spaceRemove(s, ctx, b.space, b)],
    ["POST", new RegExp(`^${P}/move$`), { body: B.planMove }, (s, ctx, { p, b }) => core.planMoveSpace(s, ctx, p[0], b.space, b)],
    ["POST", new RegExp(`^${P}/owners/rm$`), { body: B.owner }, (s, ctx, { p, b }) => core.ownerRemove(s, ctx, p[0], b)],
    ["POST", new RegExp(`^${P}/park$`), { body: B.why }, (s, ctx, { p, b }) => core.park(s, ctx, p[0], b)],
    ["POST", new RegExp(`^${P}/unpark$`), { body: B.unpark }, (s, ctx, { p, b }) => core.unpark(s, ctx, p[0], b)],
    ["POST", new RegExp(`^${P}/items/([^/]+)/park$`), { body: B.why }, (s, ctx, { p, b }) => core.park(s, ctx, p[0], { ...b, key: p[1] })],
    ["POST", new RegExp(`^${P}/items/([^/]+)/unpark$`), { body: B.unpark }, (s, ctx, { p, b }) => core.unpark(s, ctx, p[0], { ...b, key: p[1] })],
    ["PUT", new RegExp(`^${P}/structure$`), { body: B.structure, query: ["dry"] }, (s, ctx, { p, q, b }) => core.applyStructure(s, ctx, p[0], { ...b, dry: !!q.dry })],
    ["GET", new RegExp(`^${P}/export$`), { query: ["structure"] }, (s, ctx, { p, q }) => core.exportPlan(s, ctx, p[0], q.structure ? { structure: true } : { logs: true })],
    ["GET", new RegExp(`^${P}/sync$`), { query: ["after"] }, (s, ctx, { p, q }) => core.syncPlan(s, ctx, p[0], q.after ?? {})],
    // html: the view goes to the cache; the page with a nonce is built for every answer (core.htmlResponse)
    ["GET", new RegExp(`^${P}/build$`), { html: true }, (s, ctx, { p }) => core.planView(s, ctx, p[0], { standalone: true })],
    ["GET", new RegExp(`^${P}/rows$`), {}, (s, ctx, { p }) => core.rows(s, ctx, p[0])],
    // drafts: /api/plans/<source>/drafts[/<draft>…]; a draft of another source is 404, like a missing one
    ["POST", new RegExp(`^${P}/drafts$`), { body: B.draft }, (s, ctx, { p, b }) => core.createDraft(s, ctx, p[0], { as: b.as })],
    ["GET", new RegExp(`^${P}/drafts/([^/]+)/diff$`), {}, (s, ctx, { p }) => core.draftDiff(s, ctx, draftParam(s, ctx, p))],
    ["POST", new RegExp(`^${P}/drafts/([^/]+)/apply$`), { body: B.draftApply }, (s, ctx, { p, b }) => core.applyDraft(s, ctx, draftParam(s, ctx, p), b)],
    ["DELETE", new RegExp(`^${P}/drafts/([^/]+)$`), {}, (s, ctx, { p }) => core.dropDraft(s, ctx, draftParam(s, ctx, p))],
    // a read-only link to a draft (the draft's owner): issue (revokes the previous one) and revoke; the token is in the answer only once
    ["POST", new RegExp(`^${P}/drafts/([^/]+)/share$`), { body: B.draftShare }, (s, ctx, { p, b }) => core.shareDraft(s, ctx, draftParam(s, ctx, p), b)],
    ["DELETE", new RegExp(`^${P}/drafts/([^/]+)/share$`), {}, (s, ctx, { p }) => core.unshareDraft(s, ctx, draftParam(s, ctx, p))],
    // the shared draft's view for anyone logged in with the link (the page /ui/s/<token>): read-only, the draft is visible only here;
    // not cached: the link expires by the clock, not by a write
    ["GET", /^\/api\/share\/([^/]+)$/, { nocache: true }, (s, ctx, { p }) => core.sharedView(s, ctx, p[0])],
    ["GET", new RegExp(`^${P}/check$`), {}, (s, ctx, { p }) => core.checkPlan(s, ctx, p[0])],
    ["POST", new RegExp(`^${P}/tracks$`), { body: B.addTrack }, (s, ctx, { p, b }) => core.upsertTrack(s, ctx, p[0], b, "create")],
    ["PATCH", new RegExp(`^${P}/tracks/([^/]+)$`), { body: B.patchTrack }, (s, ctx, { p, b }) => core.upsertTrack(s, ctx, p[0], { ...b, key: p[1] }, "update")],
    ["POST", new RegExp(`^${P}/tracks/([^/]+)/rekey$`), { body: B.rekey }, (s, ctx, { p, b }) => core.rekeyTrack(s, ctx, p[0], p[1], b.key)],
    ["DELETE", new RegExp(`^${P}/tracks/([^/]+)$`), {}, (s, ctx, { p }) => {
        const r = core.removeTrack(s, ctx, p[0], p[1]);
        if (!r.removed) throw new PlanError("not_found", `no track ${p[1]}`);
        return r;
    }],
    ["POST", new RegExp(`^${P}/items$`), { body: B.addItem }, (s, ctx, { p, b }) => core.addItem(s, ctx, p[0], b)],
    ["GET", new RegExp(`^${P}/items/([^/]+)$`), {}, (s, ctx, { p }) => core.itemView(s, ctx, p[0], p[1])],
    ["PATCH", new RegExp(`^${P}/items/([^/]+)$`), { body: B.patchItem }, (s, ctx, { p, b }) => core.patchItem(s, ctx, p[0], p[1], b)],
    ["DELETE", new RegExp(`^${P}/items/([^/]+)$`), {}, (s, ctx, { p }) => core.removeItem(s, ctx, p[0], p[1])],
    ["POST", new RegExp(`^${P}/items/([^/]+)/events$`), { body: B.event }, (s, ctx, { p, b }) => core.addEvent(s, ctx, p[0], p[1], b)],
    // fix of a stage event: the event uid is a path segment; the meaning, order and 409/404 are the core's
    ["POST", new RegExp(`^${P}/items/([^/]+)/events/([^/]+)/fix$`), { body: B.fixEvent }, (s, ctx, { p, b }) => core.fixEvent(s, ctx, p[0], p[1], p[2], b)],
    ["POST", new RegExp(`^${P}/items/([^/]+)/rekey$`), { body: B.rekey }, (s, ctx, { p, b }) => core.rekeyItem(s, ctx, p[0], p[1], b.key)],
    // a stage's "remaining": set or clear (text null); the right is as for a stage event
    ["POST", new RegExp(`^${P}/items/([^/]+)/now$`), { body: B.now }, (s, ctx, { p, b }) => core.setNow(s, ctx, p[0], p[1], b)],
    // Kaiten card of a stage: linking takes a READY snapshot in the body (the CLI reads Kaiten with its own
    // key; the service has no key and does not call Kaiten), and unlinking; the right is the stage holder or the plan owner (core,
    // authz "card-link"/"card-unlink"), checked before any write; not for the bridge. The answer carries the decision on the back link
    // (backlink/backlinkFrom): the CLI carries it out with its own key and reports the outcome with POST /api/cards/<C-n>/backlink;
    // the link in the plan stays if Kaiten refuses
    ["POST", new RegExp(`^${P}/items/([^/]+)/card$`), { body: B.cardLink }, (s, ctx, { p, b }) => core.cardLinkApi(s, ctx, p[0], p[1], { snap: b.snap, why: b.why, move: !!b.move })],
    ["DELETE", new RegExp(`^${P}/items/([^/]+)/card$`), { body: B.why }, (s, ctx, { p, b }) => core.cardUnlinkApi(s, ctx, p[0], p[1], b)],
    ["POST", new RegExp(`^${P}/logs$`), { body: B.log }, (s, ctx, { p, b }) => core.addLog(s, ctx, p[0], b)],
    // "For me" (the first page): questions waiting for the account's answer, its stages, its open questions to others (core meView)
    ["GET", /^\/api\/for-me$/, {}, (s, ctx) => core.meView(s, ctx)],
    // agent: the session's agent (short name or key): its own and nobody's, others' as a counter; all_agents: everything; for: only this agent
    ["GET", /^\/api\/hanging$/, { query: ["mine", "agent", "all_agents", "for"] }, (s, ctx, { q }) => core.hangingView(s, ctx, { mine: !!q.mine, agent: q.agent ?? null, allAgents: !!q.all_agents, only: q.for ?? null })],
    // questions: list (by default the open ones of non-closed plans), ask, one, answer, drop, redirect; the question in the path is
    // Q-<n>, a number or a uuid of a question of this plan; rights are the core's (authz: answer and redirect by the addressee or the plan owner, drop also by the asker)
    ["GET", /^\/api\/questions$/, { query: QUESTIONS_Q }, (s, ctx, { q }) => core.questionsView(s, ctx, q)],
    ["POST", new RegExp(`^${P}/questions$`), { body: B.ask }, (s, ctx, { p, b }) => core.askQuestion(s, ctx, p[0], b)],
    ["GET", new RegExp(`^${P}/questions/([^/]+)$`), {}, (s, ctx, { p }) => core.questionView(s, ctx, p[0], p[1])],
    ["POST", new RegExp(`^${P}/questions/([^/]+)/answer$`), { body: B.answer }, (s, ctx, { p, b }) => core.answerQuestion(s, ctx, p[0], p[1], b)],
    ["POST", new RegExp(`^${P}/questions/([^/]+)/drop$`), { body: B.unask }, (s, ctx, { p, b }) => core.dropQuestion(s, ctx, p[0], p[1], b)],
    ["POST", new RegExp(`^${P}/questions/([^/]+)/redirect$`), { body: B.redirect }, (s, ctx, { p, b }) => core.redirectQuestion(s, ctx, p[0], p[1], b)],
    ["POST", new RegExp(`^${P}/questions/([^/]+)/reopen$`), { body: B.reopen }, (s, ctx, { p, b }) => core.reopenQuestion(s, ctx, p[0], p[1], b)],
    // pilots inside a stage: list (by default the open ones of non-closed plans), open on a stage, one, check, close; the pilot in the path is P-<n>,
    // a number or a uuid of a pilot of this plan; rights are the core's (open and check like a stage event, close by the assignee, the opener, the plan owner)
    ["GET", /^\/api\/pilots$/, { query: PILOTS_Q }, (s, ctx, { q }) => core.pilotsView(s, ctx, q)],
    ["POST", new RegExp(`^${P}/items/([^/]+)/pilots$`), { body: B.pilot }, (s, ctx, { p, b }) => core.openPilotOn(s, ctx, p[0], p[1], b)],
    ["GET", new RegExp(`^${P}/pilots/([^/]+)$`), {}, (s, ctx, { p }) => core.pilotOne(s, ctx, p[0], p[1])],
    ["POST", new RegExp(`^${P}/pilots/([^/]+)/check$`), { body: B.pilotCheck }, (s, ctx, { p, b }) => core.checkPilot(s, ctx, p[0], p[1], b)],
    ["POST", new RegExp(`^${P}/pilots/([^/]+)/close$`), { body: B.pilotClose }, (s, ctx, { p, b }) => core.closePilot(s, ctx, p[0], p[1], b)],
    // pilot status operations: pause / resume / move have the right of a check; amend and reopen have the right of an outcome (core)
    ["POST", new RegExp(`^${P}/pilots/([^/]+)/pause$`), { body: B.pilotPause }, (s, ctx, { p, b }) => core.pausePilot(s, ctx, p[0], p[1], b)],
    ["POST", new RegExp(`^${P}/pilots/([^/]+)/resume$`), { body: B.pilotResume }, (s, ctx, { p, b }) => core.resumePilot(s, ctx, p[0], p[1], b)],
    ["POST", new RegExp(`^${P}/pilots/([^/]+)/next$`), { body: B.pilotNext }, (s, ctx, { p, b }) => core.nextPilot(s, ctx, p[0], p[1], b)],
    ["POST", new RegExp(`^${P}/pilots/([^/]+)/amend$`), { body: B.pilotAmend }, (s, ctx, { p, b }) => core.amendPilot(s, ctx, p[0], p[1], b)],
    ["POST", new RegExp(`^${P}/pilots/([^/]+)/reopen$`), { body: B.pilotReopen }, (s, ctx, { p, b }) => core.reopenPilot(s, ctx, p[0], p[1], b)],
    // goals above plans: list (by default the open ones), add, one, amend the measure, close/reopen,
    // link/unlink a stage, measurement; the goal in the path is G-<n>; rights are the core's (the goal's owner, see authz.mjs)
    ["GET", /^\/api\/outcomes$/, { query: ["state"] }, (s, ctx, { q }) => core.outcomesView(s, ctx, q)],
    ["POST", /^\/api\/outcomes$/, { body: B.outcomeAdd }, (s, ctx, { b }) => core.outcomeAdd(s, ctx, b)],
    ["GET", /^\/api\/outcomes\/([^/]+)$/, {}, (s, ctx, { p }) => core.outcomeView(s, ctx, p[0])],
    ["POST", /^\/api\/outcomes\/([^/]+)\/amend$/, { body: B.outcomeAmend }, (s, ctx, { p, b }) => core.outcomeAmend(s, ctx, p[0], b)],
    // goal states: close no longer changes the state (refused with a hint); the transitions are reach/cancel/pause/resume/reopen
    ["POST", /^\/api\/outcomes\/([^/]+)\/close$/, { body: B.outcomeClose }, (s, ctx, { p }) => core.outcomeClose(s, ctx, p[0])],
    ["POST", /^\/api\/outcomes\/([^/]+)\/reach$/, { body: B.outcomeReach }, (s, ctx, { p, b }) => core.outcomeReach(s, ctx, p[0], b)],
    ["POST", /^\/api\/outcomes\/([^/]+)\/cancel$/, { body: B.outcomeCancel }, (s, ctx, { p, b }) => core.outcomeCancel(s, ctx, p[0], b)],
    ["POST", /^\/api\/outcomes\/([^/]+)\/pause$/, { body: B.outcomePause }, (s, ctx, { p, b }) => core.outcomePause(s, ctx, p[0], b)],
    ["POST", /^\/api\/outcomes\/([^/]+)\/resume$/, { body: B.outcomeResume }, (s, ctx, { p, b }) => core.outcomeResume(s, ctx, p[0], b)],
    ["POST", /^\/api\/outcomes\/([^/]+)\/reopen$/, { body: B.why }, (s, ctx, { p, b }) => core.outcomeReopen(s, ctx, p[0], b)],
    ["POST", /^\/api\/outcomes\/([^/]+)\/link$/, { body: B.outcomeLink }, (s, ctx, { p, b }) => core.outcomeLink(s, ctx, p[0], b)],
    ["POST", /^\/api\/outcomes\/([^/]+)\/unlink$/, { body: B.outcomeUnlink }, (s, ctx, { p, b }) => core.outcomeUnlink(s, ctx, p[0], b)],
    ["POST", /^\/api\/outcomes\/([^/]+)\/points$/, { body: B.measure }, (s, ctx, { p, b }) => core.measure(s, ctx, p[0], b)],
    // goal units: skipping a unit and unskipping it, by the goal owner (authz outcome-skip/outcome-unskip)
    ["POST", /^\/api\/outcomes\/([^/]+)\/skip$/, { body: B.outcomeSkip }, (s, ctx, { p, b }) => core.outcomeSkip(s, ctx, p[0], b)],
    ["POST", /^\/api\/outcomes\/([^/]+)\/unskip$/, { body: B.outcomeUnskip }, (s, ctx, { p, b }) => core.outcomeUnskip(s, ctx, p[0], b)],
    // cards: linked cards (open: not closed, plan: one plan) and one card; in the path C-<n>,
    // a Kaiten id or a uid (the CLI folds a Kaiten link into an id: a path segment must not contain "/")
    ["GET", /^\/api\/cards$/, { query: ["open", "plan"] }, (s, ctx, { q }) => core.cardsView(s, ctx, { open: !!q.open, plan: q.plan ?? null })],
    ["GET", /^\/api\/cards\/([^/]+)$/, {}, (s, ctx, { p }) => core.cardView(s, ctx, p[0])],
    // agents with their own Kaiten key: refresh asks what to re-read (candidates + retry actions for
    // failed); snap and backlink are reports (the right: seeing the plan with the card's stage; for remove that is also the removed link)
    ["POST", /^\/api\/cards\/refresh$/, { body: B.cardRefresh }, (s, ctx, { b }) => core.cardRefreshView(s, ctx, { limit: b.limit ?? 50 })],
    ["POST", /^\/api\/cards\/([^/]+)\/snap$/, { body: B.cardSnap }, (s, ctx, { p, b }) => core.cardSnapUpdate(s, ctx, p[0], b.snap)],
    ["POST", /^\/api\/cards\/([^/]+)\/backlink$/, { body: B.cardBacklink }, (s, ctx, { p, b }) => core.cardBacklinkRecord(s, ctx, p[0], b)],
    // "All plans"; plans=a,b,c means only these, area=<name> — only the plans of that area (the core drops invisible and missing ones silently)
    ["GET", /^\/api\/all$/, { query: ["plans", "area"] }, (s, ctx, { q }) => core.allView(s, ctx, { plans: q.plans ?? null, area: q.area ?? null })],
    // the cross-plan parts of the screens, out of the views (plan-view-light): the side panel's plans with their counters, the load of
    // every person across open plans (?plans=a,b,c — only these, as on "All plans"; ?area=<name> — the area screen's plans), the people
    // directory (GET /api/people)
    ["GET", /^\/api\/plans-index$/, {}, (s, ctx) => core.plansIndexView(s, ctx)],
    ["GET", /^\/api\/load-all$/, { query: ["plans", "area"] }, (s, ctx, { q }) => core.loadAllView(s, ctx, { plans: q.plans ?? null, area: q.area ?? null })],
    // stage search: q is a substring (key, title, description, track), prefix is a key prefix; visibility is the core's (plan= of someone else's private plan is 404)
    ["GET", /^\/api\/find$/, { query: ["q", "prefix", "plan", "all"] }, (s, ctx, { q }) => core.findView(s, ctx, { q: q.q, prefix: q.prefix, plan: q.plan, all: !!q.all })],
    ["GET", /^\/api\/done$/, { query: ["since", "plan"] }, (s, ctx, { q }) => core.doneView(s, ctx, q)],
    // day and week report: period from…to (the plan time zone, inclusive), plan optional
    ["GET", /^\/api\/report$/, { query: ["from", "to", "plan"] }, (s, ctx, { q }) => core.reportView(s, ctx, q)],
    // task report: per plan over a period (from…to, area optional) — the dashboard's view
    ["GET", /^\/api\/task-report$/, { query: ["from", "to", "area"] }, (s, ctx, { q }) => core.taskReportView(s, ctx, { from: q.from, to: q.to, area: q.area })],
    ["GET", /^\/api\/feed$/, { query: FEED_Q }, (s, ctx, { q }) => core.feedView(s, ctx, q)],
    ["GET", /^\/api\/logs$/, { query: ["since", "plan"] }, (s, ctx, { q }) => core.logList(s, ctx, q)],
    ["GET", /^\/api\/people$/, {}, (s, ctx) => core.people(s, ctx)],
    ["PUT", /^\/api\/people\/([^/]+)$/, { body: B.person }, (s, ctx, { p, b }) => core.upsertPerson(s, ctx, { key: p[0], ...b })],
    ["POST", /^\/api\/people\/([^/]+)\/rekey$/, { body: B.rekey }, (s, ctx, { p, b }) => core.rekeyPerson(s, ctx, p[0], b.key)],
    // address → entity with its current addresses: "plan/key", "plan:track", uuid (plan, stage, track, journal record, person), an old name
    ["GET", /^\/api\/link\/([^/]+)$/, {}, (s, ctx, { p }) => core.permalink(s, ctx, p[0]) ?? (() => { throw new PlanError("not_found", "no such link"); })()],
    ["GET", /^\/api\/resolve\/([^/]+)$/, {}, (s, ctx, { p }) => core.resolveAny(s, ctx, p[0]) ?? (() => { throw new PlanError("not_found", `no ${p[0].slice(0, 80)}`); })()],
    // access to the service (plan-access): view (mode and list), grant, revoke, mode on/off; admin only (core, authz "access")
    ["GET", /^\/api\/access$/, {}, (s, ctx) => core.accessList(s, ctx)],
    ["POST", /^\/api\/access\/grant$/, { body: B.access }, (s, ctx, { b }) => core.accessGrant(s, ctx, b)],
    ["POST", /^\/api\/access\/revoke$/, { body: B.access }, (s, ctx, { b }) => core.accessRevoke(s, ctx, b)],
    // "by list" mode: turn on / off (access_marks journal; a reason is required)
    ["POST", /^\/api\/access\/on$/, { body: B.why }, (s, ctx, { b }) => core.accessEnable(s, ctx, b)],
    ["POST", /^\/api\/access\/off$/, { body: B.why }, (s, ctx, { b }) => core.accessDisable(s, ctx, b)],
    ["GET", /^\/api\/off$/, { query: ["who"] }, (s, ctx, { q }) => core.offList(s, ctx, q)],
    ["PUT", /^\/api\/off\/([^/]+)$/, { body: B.off, query: ["who"] }, (s, ctx, { p, q, b }) => core.setOff(s, ctx, { from: p[0], to: b.to ?? p[0], who: q.who, why: b.why ?? null })],
    ["DELETE", /^\/api\/off\/([^/]+)$/, { query: ["who"] }, (s, ctx, { p, q }) => core.removeOff(s, ctx, { day: p[0], who: q.who })],
];
// whitelist of chat bridge routes (x-bridge-key, plan-chat-answer): question views and the answer (also by parts, the same answer).
// A table, not a flag on a route: everything open to the bridge is visible here. The rest is 403 "not available to the bridge": the bridge key gives
// neither structure writes, nor plan reads, nor the feed; the core checks this person's right to answer
const BRIDGE_ROUTES = [
    ["GET", /^\/api\/questions$/],
    ["GET", new RegExp(`^${P}/questions/([^/]+)$`)],
    ["POST", new RegExp(`^${P}/questions/([^/]+)/answer$`)],
];
// draft from the path: visible, and its source is p[0], otherwise 404 (we do not reveal others' drafts or drafts of other plans)
function draftParam(s, ctx, [src, d]) {
    const r = core.planRow(s, d);
    if (!r || r.draft_of !== src || !core.planNames(s, ctx).includes(d)) throw new PlanError("not_found", `no draft ${d} of plan ${src}`);
    return d;
}
// path parameters by route: /api/plans/<p>/… is a plan name, then keys (a draft in …/drafts/<d> is a plan name); /api/off/<day> is a date;
// /api/people/<key> is a key
function params(path, raw) {
    if (path.startsWith("/api/resolve/")) return raw.map((x) => { const a = seg(x); return /^[\w.~:/-]{1,200}$/.test(a) ? a : bad("address: plan, plan/key, plan:track or uuid"); });
    if (path.startsWith("/api/plans/")) return raw.map((x, n) => (n === 0 || (n === 1 && /^\/api\/plans\/[^/]+\/drafts\//.test(path)) ? planParam(x) : n === 1 && /^\/api\/plans\/[^/]+\/snaps\//.test(path) ? snapNameParam(x) : keyParam(x)));
    if (path.startsWith("/api/off/")) return raw.map((x) => V.date(seg(x), "day in path"));
    // a share token: an unknown form is 404, like an unknown token (the answer does not tell a malformed link from a dead one)
    if (path.startsWith("/api/share/")) return raw.map((x) => { const a = seg(x); if (!core.SHARE_TOKEN_RE.test(a)) throw new PlanError("not_found", "no such link"); return a; });
    // a goal in the path is G-<n> (a number and a uid are not a REST route address but a CLI/view link)
    if (path.startsWith("/api/outcomes/")) return raw.map((x) => { const a = seg(x); return core.OUTCOME_RE.test(a) ? a : bad("goal in path: G-<n>"); });
    // a card in the path is C-<n>, a numeric Kaiten id or a card uid (a Kaiten link is not a segment: it contains "/")
    if (path.startsWith("/api/cards/")) return raw.map((x) => { const a = seg(x); return core.CARD_RE.test(a) || /^[1-9]\d{0,14}$/.test(a) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(a) ? a : bad("card in path: C-<n>, Kaiten id or uid"); });
    return raw.map(keyParam);
}

// ── HTTP ──────────────────────────────────────────────────────────────────────────────────────────────────
const STATUS = { bad_request: 400, forbidden: 403, not_found: 404, conflict: 409, invalid: 422 };
const BODY_MAX = 1_048_576;
// A successful GET is revalidated, not refetched: an ETag of the body, and "private, no-cache" instead of no-store, so the browser
// asks with If-None-Match and an unchanged view costs a 304 without a body (the page polls every view every 10 s). The view is
// still computed (from the view cache when the database did not change): this saves the transfer, not the work.
// A body over GZIP_MIN is gzipped when the client accepts it (views are JSON, about 7 times smaller); the gateway passes both through.
const GZIP_MIN = 1024;
const send = (res, code, body, type = "application/json; charset=utf-8", extra = {}) => {
    if (res.headersSent) return;
    const req = res.req, h = { ...core.API_HEADERS, "content-type": type, "cache-control": "no-store", ...extra };
    if (req?.method === "GET" && code === 200 && body != null && !extra["cache-control"]) {
        const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
        const etag = `W/"${createHash("sha1").update(buf).update(type).digest("base64url")}"`;
        h["cache-control"] = "private, no-cache"; h.etag = etag;
        if (String(req.headers["if-none-match"] ?? "").split(",").some((x) => x.trim() === etag)) {
            delete h["content-type"]; res.writeHead(304, h); res.end(); return;
        }
        if (buf.length > GZIP_MIN && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
            h["content-encoding"] = "gzip"; h.vary = "accept-encoding";
            res.writeHead(code, h); res.end(gzipSync(buf)); return;
        }
        h.vary = "accept-encoding"; res.writeHead(code, h); res.end(buf); return;
    }
    res.writeHead(code, h);
    res.end(body);
};
const json = (res, code, v) => send(res, code, JSON.stringify(v));
const errorBody = (e) => JSON.stringify({ error: { code: e.code, message: e.message, ...(e.detail ? { detail: e.detail } : {}) } });
// request body: limit 1 MB (413), empty is {}; not JSON is 400
function readBody(req) {
    return new Promise((done, reject) => {
        if (Number(req.headers["content-length"] ?? 0) > BODY_MAX) return reject(Object.assign(new Error("too large"), { status: 413 }));
        const chunks = []; let size = 0, over = false;
        req.on("data", (c) => { if (over) return; size += c.length; if (size > BODY_MAX) { over = true; reject(Object.assign(new Error("too large"), { status: 413 })); return; } chunks.push(c); });
        req.on("end", () => {
            if (over) return;
            const t = Buffer.concat(chunks).toString("utf8");
            if (!t.trim()) return done({});
            try { done(JSON.parse(t)); } catch { reject(new PlanError("bad_request", "body is not JSON")); }
        });
        req.on("error", (e) => reject(e));
    });
}
const isObject = (b) => !!b && typeof b === "object" && !Array.isArray(b);

// request handler of the shared service. GET view cache: the key is (account, day in the plan time zone, URL); it is reset as soon as the database
// generation changes: core.genOf, the plan_gen counter (raised by triggers on any write from any connection, including the CLI)
export const ACCESS_DENIED = (id) => `no access to plan: ask an admin to grant it (aiplan access add ${id})`;
export function createHandler({ s, key, bridgeKey = null, hookSecret = null }) {
    // Kaiten webhook: a secret is valid from 32 characters; not set or shorter, the route answers 404, like a missing one
    const hk = typeof hookSecret === "string" && hookSecret.length >= 32 ? hookSecret : null;
    const hookOk = (secret) => hk != null && secret != null && keyOk(secret, hk);
    let writes = 0, gen = null, bytes = 0;
    // cache limit by count and by size: different ?since= do not bloat the service's memory
    const cache = new Map(), CACHE_MAX = 500, CACHE_BYTES = 64 * 1024 * 1024;
    const forget = () => { cache.clear(); bytes = 0; };
    const generation = () => `${writes}:${core.genOf(s)}`;
    const sync = () => { const g = generation(); if (g !== gen) { core.reloadStore(s); forget(); gen = g; } };
    // access mode (access_marks): on every request, but from the cache until the database generation changes (like the view cache)
    let accessGen = null, accessOn = false;
    const accessMode = () => { const g = generation(); if (g !== accessGen) { accessOn = core.accessOn(s); accessGen = g; } return accessOn; };

    async function handle(req, res) {
        // x-service-key on /ui too: the gateway sets it on EVERY proxied request, including /ui (gateway contract);
        // do not weaken it even for "data-free" paths: it is the only boundary of topological trust in a request
        // liveness check (image HEALTHCHECK, gateway): no key and no database, "alive", the tool version and the backup kind (HEALTH)
        if (req.method === "GET" && (req.url === "/healthz" || req.url?.startsWith("/healthz?"))) {
            return send(res, 200, JSON.stringify({ ok: true, version: core.PLAN_VERSION, ...HEALTH }), "application/json; charset=utf-8");
        }
        const raw = req.url ?? "/";
        const qi = raw.indexOf("?");
        const path = qi < 0 ? raw : raw.slice(0, qi);
        const query = new URLSearchParams(qi < 0 ? "" : raw.slice(qi + 1));
        // Kaiten webhook: Kaiten has no gateway session, so the only way in is a secret in the URL (PLAN_KAITEN_HOOK_SECRET).
        // The service has nothing to re-read the card with (no Kaiten key), so the snapshot comes in the body; only cards
        // already linked to a plan are updated (via=hook). Secret not set or wrong: 404, like no route; correct: always 200,
        // even on a junk body, otherwise Kaiten sends it again. The body is a trigger: parsing need not succeed; the secret gets into neither the log nor
        // the answer. Exposing the route outside (to the Kaiten cloud, past the gateway) is a deployment step; until then it exists only here
        if (req.method === "POST" && path.startsWith("/api/hooks/kaiten")) {
            let secret = null;
            const hm = /^\/api\/hooks\/kaiten\/([^/?]+)$/.exec(path);
            if (hm) { try { secret = decodeURIComponent(hm[1]); } catch { secret = null; } }
            if (!hookOk(secret)) return send(res, 404, "");
            try {
                const body = await readBody(req);
                const d = isObject(body) ? (isObject(body.card) ? body.card : isObject(body.data) ? body.data : body) : null;
                core.cardHookSnap(s, core.kaitenCardSnap(d));
            } catch { /* too large or not JSON: nothing to write, but we give Kaiten no reason to retry */ }
            req.resume?.();
            return json(res, 200, { ok: true });
        }
        // bridge branch (plan-chat-answer): a separate key, if it is set and the service key did not match; then the whitelist
        // of routes and identity from the directory by email; x-acting-*/x-plan-via/x-plan-agent are not read here
        const bridge = !keyOk(req.headers["x-service-key"], key) && bridgeKey != null && keyOk(req.headers["x-bridge-key"], bridgeKey);
        if (!bridge && !keyOk(req.headers["x-service-key"], key)) return send(res, 401, "");
        // the service's public prefix (the gateway mounts the service under its own prefix, a proxy in front may strip part of it, and a gateway header cannot be trusted) is
        // not needed: the page's links are relative to its own address. rel is the path from the request's directory to the service root (/ui/p/x → ../..)
        const rel = ((d) => d.length ? d.map(() => "..").join("/") : ".")(path.slice(0, path.lastIndexOf("/") + 1).split("/").filter(Boolean));

        // bridge: only BRIDGE_ROUTES; everything else (page, links, feed, structure) is 403, without checking that the target exists
        if (bridge && !BRIDGE_ROUTES.some(([m, re]) => m === req.method && re.test(path))) throw new PlanError("forbidden", "not available to the bridge");

        // /ui/* is the shell WITHOUT touching the database: no planNames, no planView, no 404 by plan name; otherwise the plan title goes into <title>
        // (stored XSS), and 200/404 reveal the existence and visibility of someone else's plan without an actor check. Data goes through /api/* with a token
        if (req.method === "GET" && (path === "/ui" || path.startsWith("/ui/"))) {
            // the page's libraries: by exact name from the whitelist (core.vendorAsset); the request path does not reach fs
            if (path.startsWith("/ui/vendor/")) {
                const a = core.vendorAsset(path.slice("/ui/vendor/".length));
                if (!a) throw new PlanError("not_found", "no such file");
                res.writeHead(200, { ...core.API_HEADERS, ...a.headers }); return res.end(a.body);
            }
            // CSP with this answer's nonce (core.htmlResponse): embedding only by the same origin (the host app)
            const shell = (title, live) => { const r = core.htmlResponse({ title }, { shell: true, base: rel, live, lang: req.headers["x-acting-user-locale"] }); send(res, 200, r.body, r.headers["content-type"], r.headers); };
            // route → view address and title: the ui/route.mjs table, the same one the page uses for soft navigation
            const r = shellRoute(path.slice("/ui".length), query, core.FEED_VOCAB);
            if (r?.error) throw new PlanError(...r.error);
            if (r) return shell(r.title, r.live);
            throw new PlanError("not_found", "no such page");
        }

        // /api/* without identity is 401 before the route lookup: the route table is not visible without identity
        // identity: for the gateway, from x-acting-*; for the bridge, a directory person by email (unknown, agent, no account: 403; we do not print the email)
        const actor = bridge ? core.bridgeActor(s, req.headers["x-bridge-user-email"]) : actorOf(req);
        if (bridge && !actor) throw new PlanError("forbidden", "bridge: no account with this email");
        // access (mode on in access_marks): before links, routes and withActor; whoever fails gets neither data nor a people row;
        // for the bridge, by the directory person's account_id (the bridge has no roles). No identity: go on, as before (401)
        if (actor && accessMode() && !core.hasAccess(s, actor)) throw new PlanError("forbidden", ACCESS_DENIED(actor.id));
        // permalink /s/<uuid> (identity from the gateway) → 302 to the shell page; no identity, missing or not visible: 404
        if (req.method === "GET" && /^\/s\/[^/]+$/.test(path)) {
            sync();
            // a draft share token (aiplan draft share) → the read-only page /ui/s/<token>; a dead link: 404 here too
            const tk = seg(path.slice(3));
            if (core.SHARE_TOKEN_RE.test(tk)) {
                if (actor) core.sharedDraft(s, { actor: core.withActor(s, actor), via: "ui" }, tk); else throw new PlanError("not_found", "no such link");
                return send(res, 302, "", "text/plain; charset=utf-8", { location: `${rel}/ui/s/${tk}` });
            }
            const l = actor ? core.permalink(s, { actor: core.withActor(s, actor), via: "ui" }, seg(path.slice(3))) : null;
            if (!l) throw new PlanError("not_found", "no such link");
            return send(res, 302, "", "text/plain; charset=utf-8", { location: `${rel}/ui${l.href}` });
        }
        if (path.startsWith("/api/") && !actor) return send(res, 401, "");
        let route = null, rawParams = null;
        for (const r of ROUTES) { const m = path.match(r[1]); if (m && r[0] === req.method) { route = r; rawParams = m.slice(1); break; } }
        if (!route) throw new PlanError("not_found", "no such route");
        const [method, , opt, fn] = route;

        if (!actor) return send(res, 401, "");
        const p = params(path, rawParams);
        const q = {};
        for (const [k, v] of query) {
            if (!(opt.query ?? []).includes(k)) bad(`parameter ${k.slice(0, 40)} is not supported${opt.query?.length ? ` (allowed: ${opt.query.join(", ")})` : ""}`);
            q[k] = Q[k](v);
        }
        let b = {};
        if (method !== "GET" && (method !== "DELETE" || opt.body)) { // DELETE with a body (card unlink: why in the body)
            b = await readBody(req);
            if (!isObject(b)) bad("body is a JSON object");
            if (opt.body) b = opt.body(b);
        }

        // in the bridge branch via = chat always, x-plan-via/x-plan-agent are not read: the write is the person's, the bridge has no agent
        const ctx = { actor: core.withActor(s, actor), via: bridge ? "chat" : ["cli", "agent", "chat"].includes(req.headers["x-plan-via"]) ? req.headers["x-plan-via"] : "ui" };
        // a bot acts through its lead: the lead journal (bot_leads) is written before the route runs — a change of the lead only, one
        // statement, nothing when the lead is the one of the last row (core.noteBotLead). Before sync(), so this request sees its own write
        core.noteBotLead(s, ctx.actor);
        // x-plan-agent: the name of the account's agent (writes only): an unknown one is created as its agent at write time, someone else's is 403 (core.withAgent)
        const agent = bridge ? undefined : req.headers["x-plan-agent"];
        if (method !== "GET" && agent !== undefined) core.withAgent(s, ctx, agent);
        sync();
        // the plan in the path is a name, uuid or old name: the core gets the current name (not visible or missing: as is, the core says "no plan")
        if (path.startsWith("/api/plans/")) for (const n of /^\/api\/plans\/[^/]+\/drafts\/[^/]+/.test(path) ? [0, 1] : [0]) p[n] = core.resolvePlan(s, ctx, p[n])?.name ?? p[n];
        if (method === "GET" && opt.nocache) return send(res, 200, JSON.stringify(await fn(s, ctx, { p, q, b })));
        if (method === "GET") {
            const ck = `${actor.id}\n${core.todayTz()}\n${raw}`;
            let hit = cache.get(ck);
            if (!hit) {
                const v = await fn(s, ctx, { p, q, b });
                // page: the cache holds the view, not HTML: the CSP nonce must be new for every answer
                hit = opt.html ? { view: v, size: Buffer.byteLength(JSON.stringify(v)) } : { body: JSON.stringify(v) };
                hit.size ??= Buffer.byteLength(hit.body);
                if (cache.size >= CACHE_MAX || bytes + hit.size > CACHE_BYTES) forget();
                cache.set(ck, hit); bytes += hit.size;
            }
            if (hit.view) { const r = core.htmlResponse(hit.view, { lang: req.headers["x-acting-user-locale"] }); return send(res, 200, r.body, r.headers["content-type"], r.headers); }
            return send(res, 200, hit.body);
        }
        const v = await fn(s, ctx, { p, q, b });
        writes++;
        return json(res, 200, v);
    }

    return (req, res) => handle(req, res).catch((e) => {
        if (e?.status === 413) { send(res, 413, ""); req.destroy(); return; }
        if (e instanceof PlanError && STATUS[e.code]) return send(res, STATUS[e.code], errorBody(e));
        console.error(`aiplan serve: ${req.method} ${String(req.url).split("?")[0].replace(/\/s\/[A-Za-z0-9_-]{43}/g, "/s/<token>").replace(/\/share\/[^/]+/g, "/share/<token>").slice(0, 200)}: ${e?.stack ?? e}`);
        json(res, 500, { error: { code: "internal", message: "internal service error" } });
    });
}

// The service has no Kaiten key and no re-read timer: agents bring cards with their own key
// (REST), and so does the Kaiten webhook (PLAN_KAITEN_HOOK_SECRET is a secret in the URL, ≥ 32 characters; not set, the route answers 404).
// The service start says nothing about Kaiten
export async function serveShared({ s, dbPath, key, bridgeKey = null, host, port, hookSecret = process.env.PLAN_KAITEN_HOOK_SECRET ?? null }) {
    const { createServer } = await import("node:http");
    const server = createServer(createHandler({ s, key, bridgeKey, hookSecret }));
    stopOnSignal(server, s, { what: "aiplan serve --shared" });
    server.listen(port, host, () => console.log(`plans (shared): http://${host}:${port}/ (database ${core.dbLabel(dbPath)}; Ctrl-C to stop)`));
    return server;
}
