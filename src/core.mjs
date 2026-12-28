// plan core: storage, journal fold, date calculation, checks, write operations and views — functions without argv or printing.
// State lives only in store (base + calendars + assignees); who acts is ctx = { actor, via, agent? }. Every operation and every view
// checks rights itself (authz.mjs). A refusal is PlanError(code, text): bad_request · forbidden · not_found · conflict · invalid;
// a refusal writes nothing. The CLI (plan.mjs) parses argv and prints on top of these functions; so does the shared service.
import { roleIn, loadSpaceModel, loadGrants, spaceChain, ROOT_UID } from "./spaces.mjs";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ROLES, can, authorize, visible, isAdmin, isPlanOwner, ownsPlan, coOwnerIds } from "./authz.mjs";
// the base is Postgres: a synchronous adapter and a schema version check; the schema is kept by migrations/*.sql + aiplan migrate
import { openPgSync } from "./pgsync.mjs";
import { checkSchema } from "./migrate.mjs";
import { PLAN_TZ, todayTz, nowTzMinute, tzDay, tzMinute, tzMs, parseDue, dueLabel } from "./tz.mjs";
export { PLAN_TZ, parseDue, dueLabel };
// address formats and shell page routes are shared with the page (ui/route.mjs, glued into it too): PLAN_NAME_RE is a plan name
// (latin letters, digits, _ . ~ -, a draft is x~me, not starting with a dot or a hyphen, up to 64 characters, no paths); UUID_RE is an entity uid (a slug
// of that form is forbidden, so an address cannot be mistaken for a uid); FEED_CURSOR_RE is a feed page cursor; isDate is a real calendar date
import { PLAN_NAME_RE, UUID_RE, FEED_CURSOR_RE, SHARE_TOKEN_RE, isDate, feedQueryOf, questionsQueryOf, pilotsQueryOf, AREA_MAX, areaOk, TASK_REPORT_MAX_DAYS } from "./ui/route.mjs";
export { PLAN_NAME_RE, UUID_RE, FEED_CURSOR_RE, SHARE_TOKEN_RE, isDate, AREA_MAX, TASK_REPORT_MAX_DAYS };

const here = dirname(fileURLToPath(import.meta.url));
// tool version: the shared service image (Dockerfile) is tagged :<major> and :<version>-<sha> by CI
export const PLAN_VERSION = "1.1.0";

export class PlanError extends Error {
    // authz: a refusal from the rights module (exit code 3 in the CLI, even if it is not_found for the service); detail: data for the refusal (the apply diff)
    constructor(code, message, opts = {}) {
        super(message);
        this.name = "PlanError";
        this.code = code;
        if (opts.authz) this.authz = true;
        if (opts.detail) this.detail = opts.detail;
    }
}
const fail = (code, message, opts) => { throw new PlanError(code, message, opts); };

// ── storage ─────────────────────────────────────────────────────────────────────────────────────────────
// the base schema is migrations/*.sql (aiplan migrate); the core neither creates nor upgrades it, on open it only runs checkSchema
// questions: a question and its continuation (answer, withdrawal, redirect) are journals, append-only
const QUESTION_TABLES = ["questions", "question_events"];
// "remaining" of a stage (item_now) and pilots inside a stage (pilots, pilot_events): journals, append-only
// pilot_marks: status operations of a pilot (pause, resume, move, edit, reopen) in a separate journal,
// because pilot_events has a CHECK on kinds and a unique "one outcome" index; changing them would mean rebuilding the journal
const NOW_TABLES = ["item_now"], PILOT_TABLES = ["pilots", "pilot_events", "pilot_marks"], NP_TABLES = [...NOW_TABLES, ...PILOT_TABLES];
// pilot_marks triggers are named outside the *_no_update/*_no_delete mask (the count by mask is frozen); they keep pilot_marks append-only just as well
const NP_TRIGGERS = [...[...NOW_TABLES, "pilots", "pilot_events"].flatMap((t) => [`${t}_no_update`, `${t}_no_delete`]), "pilot_marks_append_update", "pilot_marks_append_delete"];
// goals: goals above plans with a measure (G-<n>), their edits (outcome_marks) and measurements (outcome_points) —
// journals, append-only. Triggers are outside the *_no_update/*_no_delete mask (see the comment on NP_TRIGGERS).
// goal units: outcome_units are the rows of a measurement point's unit list, outcome_unit_marks is the journal of skips
// (skip/unskip by key); the same append mode and the same trigger names
// goal states: outcome_state_marks is the journal of goal states (reach/cancel/pause/resume/reopen);
// the older close/reopen from outcome_marks are folded by time together with it
const OUT_TABLES = ["outcomes", "outcome_marks", "outcome_points", "outcome_units", "outcome_unit_marks", "outcome_state_marks"];
const OUT_TRIGGERS = OUT_TABLES.flatMap((t) => [`${t}_append_update`, `${t}_append_delete`]);
// fixes of stage events: the event_fixes journal + the events_live view (001): events in force, at is the effective one
// (the last at fix, otherwise the original). Triggers are outside the frozen *_no_update/*_no_delete mask (see NP_TRIGGERS)
const FIX_TABLES = ["event_fixes"], FIX_TRIGGERS = ["event_fixes_append_update", "event_fixes_append_delete"];
// access to the shared service: the journal of grants and revocations by gateway account and the journal of the "by list" mode on/off;
// triggers are outside the frozen mask
const ACCESS_TABLES = ["access_grants", "access_marks"];
const ACCESS_TRIGGERS = ACCESS_TABLES.flatMap((t) => [`${t}_append_update`, `${t}_append_delete`]);
// cards: an entity of its own, "card", for now a Kaiten mirror: cards is a card (created once,
// the number C-n is a base-wide sequence), card_snaps are snapshots of the source's fields (appended only when the fields changed;
// the effective one is the last), item_cards links a stage to a card (the effective one is the stage's last row), card_links is the back link
// in the source (created now, written by a later step). Triggers are outside the frozen *_no_update/*_no_delete mask (see NP_TRIGGERS)
const CARD_TABLES = ["cards", "card_snaps", "item_cards", "card_links"];
const CARD_TRIGGERS = CARD_TABLES.flatMap((t) => [`${t}_append_update`, `${t}_append_delete`]);
const TRIGGERS = ["plan_closes_no_update", "plan_closes_no_delete", "logs_no_update", "logs_no_delete", "baselines_no_update", "events_no_update", "events_no_delete",
    "plan_parks_no_update", "plan_parks_no_delete", ...QUESTION_TABLES.flatMap((t) => [`${t}_no_update`, `${t}_no_delete`]), ...NP_TRIGGERS, ...OUT_TRIGGERS, ...FIX_TRIGGERS, ...ACCESS_TRIGGERS, ...CARD_TRIGGERS];
// a review that, by the fold before questions, still "hangs" (after it the stage has no start / deployed / done / wait / review, the stage is not dropped and is alive), and
// has no question from it: the migration creates an open question for this stage (fillQuestions). Only plans of this base: a mirror's questions come from the server.
// Old code appends the same during the rollout window (review as an event): the next open by new code converts it too; one that came by transfer
// (import, publish from an old client) is converted by the transfer itself (fillQuestions per plan). A draft is a copy: its questions are copied with the source
// neighbours are read from events_live: a start/deployed/done annulled by a fix does not lift the "hanging" of a review
const HANGING_REVIEWS = `select e.id, e.uid, e.plan_uid, e.item_uid, e.at, e.why, e.recorded_at, e.actor_user_id, e.via, e.actor_agent, i.key, p.name plan, p.owner_user_id
    from events_live e join items i on i.uid = e.item_uid and i.removed_at is null join plans p on p.uid = e.plan_uid and p.mirror_of is null and p.published_to is null and p.draft_of is null
    where e.ev = 'review' and not exists (select 1 from questions q where q.event_uid = e.uid)
    and not exists (select 1 from events_live x where x.item_uid = e.item_uid and x.id > e.id and x.ev in ('start', 'deployed', 'done', 'wait', 'review'))
    and not exists (select 1 from events_live x where x.item_uid = e.item_uid and x.ev = 'drop')`;
// plans of this base (not a mirror and not a published copy): their assignees are people of this base, old code writes them too
const OWN_PLANS = "select name from plans where mirror_of is null and published_to is null";
// row counts of tables and of the guarding triggers: the check of the journal migration (it drops triggers); a mismatch means rollback and an error
const COUNTED = ["plans", "tracks", "waits", "item_mr", "events", "days_off", "people", "people_off", "logs", "baselines", "plan_closes", "plan_parks", ...QUESTION_TABLES, ...NP_TABLES, ...OUT_TABLES, ...FIX_TABLES, ...ACCESS_TABLES, ...CARD_TABLES];
const census = (db) => Object.fromEntries(COUNTED.map((t) => [t, db.prepare(`select count(*) n from ${t}`).get().n]));
// check of the guarding triggers via pg_trigger (one row per trigger; internal FK triggers are tgisinternal, not counted)
// only triggers of the plan schema's tables (current_schema: a trigger of the same name in another schema does not count) and only enabled ones
// (DISABLE TRIGGER lifts the journal's protection; the check must see that)
const triggerCount = (db) => db.prepare(`select count(*)::int n from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace ns on ns.oid = c.relnamespace
    where not t.tgisinternal and t.tgenabled <> 'D' and ns.nspname = current_schema() and t.tgname in (${TRIGGERS.map(() => "?").join(", ")})`).get(...TRIGGERS).n;
// base address for output (start log, CLI messages): in postgres://… the password is replaced with ***, because the line is printed to docker logs
// and goes from there to the log collector (2026-11-24: the plan role's password got into the start line of serve --shared)
export const dbLabel = (p) => String(p ?? "").replace(/^(postgres(?:ql)?:\/\/[^:@/]*):[^@]*@/, "$1:***@");
const isPgUrl = (p) => typeof p === "string" && /^postgres(ql)?:\/\//.test(p);
function openPgDb(url) {
    const db = openPgSync(url);
    // ANY write (exec, run) invalidates the readScope cache; methods are taken at call time
    const rawExec = db.exec.bind(db);
    db.exec = (sql) => { rawExec(sql); scopeClear(db); };
    const rawPrepare = db.prepare.bind(db);
    db.prepare = (sql) => {
        const st = rawPrepare(sql);
        // boolean parameters → 0/1: the PG schema has no boolean columns (flags are integer), otherwise the driver would send true/false
        const bind = (p) => (p.some((v) => typeof v === "boolean") ? p.map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v)) : p);
        for (const m of ["get", "all", "iterate"]) { const raw = st[m].bind(st); st[m] = (...p) => raw(...bind(p)); }
        const rawRun = st.run.bind(st);
        st.run = (...p) => { const r = rawRun(...bind(p)); scopeClear(db); return r; };
        return st;
    };
    checkSchema(db); // base schema version against the code: newer means refusal, older means refusal with a hint (or PLAN_MIGRATE=auto)
    // milestone: goal is the former name; where milestone is empty and goal is set (old code wrote the plan), it is copied on every open
    db.exec("update plans set milestone = goal where goal is not null and (milestone is null or milestone <> goal)");
    return db;
}
// the plan base is Postgres only: an address postgres://… or postgresql://…; a file path is refused with a hint (there is no SQLite engine)
export const PG_ONLY = (p) => `the plan base is Postgres only: PLAN_DB=postgres://user@host:5432/plan (not «${p}»; SQLite is not supported)`;
// store: the open base and what is kept from it in memory: calendars (common and per person) and assignee keys
export function openStore(path) {
    if (!isPgUrl(path)) throw new Error(PG_ONLY(path));
    const db = openPgDb(path);
    const s = { db, path, off: new Set(), poff: new Map(), people: new Set() };
    BY_DB.set(s.db, s); // readScope: cache bypass in naiveCalendar mode (the regression compares views without caches)
    reloadStore(s);
    return s;
}
// reread calendars and assignees (the long-lived serve process does it on every request)
export function reloadStore(s) {
    s.off.clear(); s.poff.clear(); s.cal = null;
    for (const r of s.db.prepare("select day from days_off").all()) s.off.add(r.day);
    for (const r of s.db.prepare(`select ${PERSON_OF("o")} person, o.day from people_off o left join people p on p.uid = o.person_uid`).all()) { if (!s.poff.has(r.person)) s.poff.set(r.person, new Set()); s.poff.get(r.person).add(r.day); }
    // assignees (who, off --who, log --who) are people only: an agent is never an assignee
    s.people = new Set(s.db.prepare("select key from people where kind = 'human'").all().map((r) => r.key));
}
// ── structure links by uid: the text address is derived ──
// address of a "waits" target for a waits row of stage a: the key (target in the same plan); a target in another plan is <plan>/<key>
const WAITS_ADDR = (a, b) => `case when ${b}.plan = ${a}.plan then ${b}.key else ${b}.plan || '/' || ${b}.key end`;
// track address by uid: a live one is the key, a removed one is the former key
const TRACK_ADDR = (t) => `case when ${t}.removed_at is null then ${t}.key else ${t}.removed_key end`;
// the person of a people_off row o by uid (p is a join of people by person_uid); without a uid it is text (old code wrote the row, before the migration)
const PERSON_OF = (o) => `coalesce(p.key, ${o}.person)`;
// ── dependencies between plans ──
// A "waits" target is any stage of the base by uid. A cross-plan target in views is the address <plan>/<key> (stage keys and plan names contain no "/").
// It is reachable (sets dates and is shown with a link) only if the target's plan is visible to EVERY reader of the source plan: a shared source means
// a target in a shared plan; a private source means a target in a shared plan or in a private plan of the same owner. The rule goes by plan rows, not by
// the reader: a plan's dates are the same for everyone, so they must not reveal dates of someone else's private plan. Unreachable (the target's plan became private, the mirror
// lost access or was removed, the plan was published from this base, the stage was removed, the target is not in this base, a mirror without the target plan): the link is kept
// by uid but sets no dates; in views it is a key without a link, with a mark (to a reader who cannot see the target's plan, without the key)
export const isCross = (w) => typeof w === "string" && w.includes("/");
// closed spaces: the target must not sit in a closed space that some reader of the source cannot see — every closed node on the target's path is also on
// the source's path (cm: closedMap of the base; without it the check is skipped)
const closedMap = (db) => { const m = loadSpaceModel(db, null), out = new Map(); for (const [uid] of m.spaces) out.set(uid, new Set(spaceChain(m, uid).filter((n) => n.visibility === "closed").map((n) => n.uid))); return out; };
const closedHides = (cmf, a, b) => { const cm = typeof cmf === "function" ? cmf() : cmf; if (!cm) return false; const ca = cm.get(a?.space_uid ?? ROOT_UID) ?? new Set(); for (const u of cm.get(b?.space_uid ?? ROOT_UID) ?? []) if (!ca.has(u)) return true; return false; };
const reachable = (a, b, cm) => !!a && !!b && !b.mirror_lost_at && !b.published_to && !closedHides(cm, a, b)
    && (b.visibility !== "private" || (a.visibility === "private" && (a.owner_user_id ?? null) === (b.owner_user_id ?? null)));
const splitAddr = (w) => { const at = w.indexOf("/"); return [w.slice(0, at), w.slice(at + 1)]; };
// "waits" of a plan: by the uids of stage and target, keys are current; a row without uid (old code, before the migration) goes by text. Order is by key and target
// (as it was read before uid links: the covering index (plan, key, waits)). A cross-plan target: a reachable one is in waits as an address (the uid is in x),
// an unreachable one is in na: { uid, text (the last known address or the uid), plan (the target's plan in this base, otherwise null), why }
// g is the plan: a batch "where plan in (…)" carries several plans in one query, the separator column leading in the order
// keeps the former row order inside a plan
// is distinct from is NULL-safe "does not match"; whether the address has a "/" is position
const WAITS_ROWS = (ph = "?", db) => `select a.plan g, a.key, w.waits_uid wu, w.waits wt, b.plan bp, b.removed_at bg, b.uid bu, b.removed_key brk,
        case when b.uid is null then w.waits when b.plan = a.plan then b.key else b.plan || '/' || b.key end waits,
        pa.visibility av, pa.owner_user_id ao, pa.space_uid asp, pb.space_uid bsp, pb.visibility bv, pb.owner_user_id bo, pb.mirror_lost_at bl, pb.published_to bpub
    from waits w join items a on a.uid = w.item_uid left join items b on b.uid = w.waits_uid left join plans pa on pa.name = a.plan left join plans pb on pb.name = b.plan
    where a.plan in (${ph}) and a.removed_at is null and (b.plan is distinct from a.plan or b.removed_at is null) and (b.uid is not null or position('/' in w.waits) > 0)
    union all select plan, key, null, waits, null, null, null, null, waits, null, null, null, null, null, null, null, null from waits where plan in (${ph}) and (item_uid is null or waits_uid is null) order by 1, 2, 9`;
const mapWait = (r, cm) => {
    if (!r.wu || r.bp === r.g) return { key: r.key, waits: r.waits };
    const ok = r.bu && !r.bg && reachable({ visibility: r.av, owner_user_id: r.ao, space_uid: r.asp }, { visibility: r.bv, owner_user_id: r.bo, space_uid: r.bsp, mirror_lost_at: r.bl, published_to: r.bpub }, cm);
    if (ok) return { key: r.key, waits: r.waits, uid: r.wu };
    // address for a view: a removed target has its last key (the derived <plan>/<uid> is stored), a missing one has the transfer text
    return { key: r.key, na: { uid: r.wu, text: r.bg ? `${r.bp}/${r.brk}` : r.wt, plan: r.bu ? r.bp : null, why: !r.bu ? "absent" : r.bg ? "removed" : r.bl ? "lost" : r.bpub === MIRROR_REMOVED ? "unmirrored" : r.bpub ? "moved" : "private" } };
};
// "waits" of several plans in one query: Map plan → entries in the former order
function waitsGroups(db, names) {
    const out = new Map(); let cmv = null; const cm = () => (cmv ??= closedMap(db));
    if (!names.length) return out;
    const ph = names.map(() => "?").join(", ");
    for (const r of db.prepare(WAITS_ROWS(ph, db)).all(...names, ...names)) {
        let l = out.get(r.g); if (!l) out.set(r.g, l = []);
        l.push(mapWait(r, cm));
    }
    return out;
}
const waitsOf = (db, name) => waitsGroups(db, [name]).get(name) ?? [];
const MRS_ROWS = (ph = "?") => `select a.plan g, a.key, m.mr from item_mr m join items a on a.uid = m.item_uid where a.plan in (${ph}) and a.removed_at is null
    union all select plan, key, mr from item_mr where plan in (${ph}) and item_uid is null order by 1, 2, 3`;
function mrsGroups(db, names) {
    const out = new Map();
    if (!names.length) return out;
    const ph = names.map(() => "?").join(", ");
    for (const r of db.prepare(MRS_ROWS(ph)).all(...names, ...names)) {
        let l = out.get(r.g); if (!l) out.set(r.g, l = []);
        l.push({ key: r.key, mr: r.mr });
    }
    return out;
}
const mrsOf = (db, name) => mrsGroups(db, [name]).get(name) ?? [];
// "waits" of a stage (by uid), anew. A target in its own plan is the key of a live stage; a cross-plan one (<plan>/<key>) is by uid from x (resolution and checks are
// the caller's: crossWrite / crossTransfer); na are uids of unreachable targets that remain. If the target is not in the base, the link is by uid with the address
// from the input (a mirror without the target plan, publish before the target plan): it comes alive when the target appears; with no address (an unreachable one from a transfer, uid only)
// it is "~/<uid>" (a plan name does not start with ~, so it matches no address). The derived target text in the base is from the uid (a removed one is
// <plan>/<uid>: its key is the uid, so a link to the dropped one and to a new one with the same key are distinguishable); na is { uid, text? }
function linkWaits(db, plan, key, waits = [], { x = {}, na = [] } = {}) {
    const a = liveItemUid(db, plan, key);
    if (!a) throw new Error(`«waits»: no stage ${plan}/${key}`);
    db.prepare("delete from waits where item_uid = ? or (item_uid is null and plan = ? and key = ?)").run(a, plan, key);
    const done = new Set();
    const put = (b, text) => {
        if (done.has(b)) return;
        done.add(b);
        if (db.prepare("select 1 from items where uid = ?").get(b))
            db.prepare(`insert into waits (plan, key, waits, item_uid, waits_uid) select a.plan, a.key, ${WAITS_ADDR("a", "b")}, a.uid, b.uid from items a, items b where a.uid = ? and b.uid = ?`).run(a, b);
        // parameters in the select list are cast: PG does not infer a parameter's type outside a column context (42P18)
        else db.prepare("insert into waits (plan, key, waits, item_uid, waits_uid) select plan, key, cast(? as text), uid, cast(? as text) from items where uid = ?").run(isCross(text) && !UUID_RE.test(text) ? text : NA_ADDR(b), b, a);
    };
    for (const w of waits) {
        if (isCross(w)) {
            const b = x[w];
            if (!b) throw new Error(`«waits»: ${plan}/${key} — no uid of target ${w}`);
            put(b, w);
            continue;
        }
        const b = liveItemUid(db, plan, w);
        if (!b) throw new Error(`«waits»: ${plan}/${key} waits for a nonexistent ${w}`);
        put(b, w);
    }
    for (const y of na) put(y.uid, y.text ?? y.uid);
}
// cross-plan address → the live target stage { plan, key, uid } or null: the plan by name, former name, uuid; the stage by key, former key, uuid.
// Visibility is not checked (the caller checks it)
function crossResolve(db, addr) {
    const [pa, ka] = splitAddr(addr);
    let p = db.prepare("select name, uid from plans where name = ?").get(pa);
    if (!p && UUID_RE.test(pa)) p = db.prepare("select name, uid from plans where uid = ?").get(pa.toLowerCase());
    if (!p) { const u = aliasUid(db, "plan", "", pa); if (u) p = db.prepare("select name, uid from plans where uid = ?").get(u); }
    if (!p) return null;
    let it = db.prepare("select uid, key from items where plan = ? and key = ? and removed_at is null").get(p.name, ka);
    if (!it) { const u = UUID_RE.test(ka) ? ka.toLowerCase() : aliasUid(db, "item", p.uid, ka); if (u) it = db.prepare("select uid, key from items where plan = ? and uid = ? and removed_at is null").get(p.name, u); }
    return it ? { plan: p.name, key: it.key, uid: it.uid } : null;
}
const crossItem = (db, u) => db.prepare("select plan, key, removed_at from items where uid = ?").get(u) ?? null;
// co-owners of a plan (the plan_owner_marks journal, 002): accounts whose last entry for the plan is "grant", comma-separated (account ids have no commas);
// a column for every select of a plans row that goes to visible()/authorize() — a row without it has the single owner
const coCol = (a = "plans") => `(select string_agg(g.account_id, ',') from plan_owner_marks g where g.plan_uid = ${a}.uid and g.ev = 'grant' and g.id = (select max(x.id) from plan_owner_marks x where x.plan_uid = g.plan_uid and x.account_id = g.account_id)) as co_owners`;
// the columns every select of a plans row for visibility needs: the co-owners and the space (a closed space hides the plan)
const coCols = (a = "plans") => `${coCol(a)}, ${a}.space_uid as space_uid`;
const PLAN_VIS = `select name, owner_user_id, visibility, mirror_lost_at, published_to, draft_of, ${coCols()} from plans where name = ?`;
// plan visibility (PLAN_VIS) through the readScope cache; in a warm cache it is the full plans row: readers take only the named fields
const planVis = (s, name) => smemo(s.db, `pv|${name}`, () => s.db.prepare(PLAN_VIS).get(name) ?? null);
const isMarked = (o, k) => Object.hasOwn(o, k);
const hide = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: false, writable: true, configurable: true });
// move the internal fields of cross-plan targets (waitsX, waitsNA) to the stage's copy
const carry = (to, from) => { if (from?.waitsX) hide(to, "waitsX", from.waitsX); if (from?.waitsNA) hide(to, "waitsNA", from.waitsNA); return to; };
// hint for a cross-plan target not found: if the server knows the target plan, use a mirror; otherwise the "one base" rule
function crossHint(s, ctx, addr) {
    const [pa] = splitAddr(addr);
    const n = lookupName(s, pa);
    if (n && n.kind === "plan" && n.place !== "local") return ` — plan ${pa} is on ${n.place}: the target is in the same base as the plan; a local plan depends on a server plan through a mirror (aiplan mirror ${pa})`;
    return ctx?.actor ? " — the target is a stage of the same base (a server plan does not depend on a local stage)" : " — the target is a stage of the same base (a stage on the server is reached through a mirror: aiplan mirror <plan>)";
}
// writing "waits" (add, set, apply): cross-plan targets of the stages items of plan name (the plan row row; for a new one { visibility, owner_user_id }).
// prev is the plan's current stages by uid (with waitsX/waitsNA): a link that already exists stays without checks (including an unreachable one: it
// is set only by waits_unavailable or keepNA); a new one must be a live stage, visible to the actor, reachable for the plan's readers (reachable), not dropped.
// The key beats the uid: an address pointing to another live stage means that stage (a manual edit); the uid is used when the address leads nowhere.
// A target in the same plan (<plan>/<key> of its own plan) is a key. The result is stages with waits as addresses and hidden waitsX / waitsNA; errors are errs
function crossWrite(s, ctx, name, row, items, prev = new Map(), { keepNA = false } = {}) {
    const errs = [];
    const self = new Set([name, row?.uid].filter(Boolean));
    const out = items.map((i) => {
        const p = i.uid ? prev.get(i.uid) : null;
        const hadX = new Set(Object.values(p?.waitsX ?? {})), hadNA = new Map((p?.waitsNA ?? []).map((x) => [x.uid, x]));
        const inUid = isObj(i.waits_uid) ? i.waits_uid : {};
        const waits = [], x = {}, na = [];
        for (const w0 of i.waits ?? []) {
            if (!isCross(w0)) { waits.push(w0); continue; }
            const [pa, ka] = splitAddr(w0);
            if (self.has(pa) || self.has(pa.toLowerCase())) { waits.push(ka); continue; }
            const t = crossResolve(s.db, w0);
            if (t && t.plan === name) { waits.push(t.key); continue; }
            const u0 = typeof inUid[w0] === "string" ? inUid[w0].toLowerCase() : p?.waitsX?.[w0] ?? null;
            const u = t?.uid ?? (u0 && (hadX.has(u0) || hadNA.has(u0)) ? u0 : null);
            if (u && hadX.has(u) && t) { const a = `${t.plan}/${t.key}`; waits.push(a); x[a] = u; continue; }
            if (u && (hadX.has(u) || hadNA.has(u))) { na.push({ uid: u }); continue; } // it was there, it stays (the address no longer leads to it)
            const b = t && planVis(s, t.plan);
            if (!t || !b || !vis(s, ctx, b)) { errs.push(`${i.key}: waits for a nonexistent ${w0}${crossHint(s, ctx, w0)}`); continue; }
            if (b.draft_of) { errs.push(`${i.key}: waits for ${w0} — ${t.plan} is a draft: a plan does not depend on a draft (the target is a stage of the source ${b.draft_of})`); continue; }
            if (b.mirror_lost_at || b.published_to) { errs.push(`${i.key}: waits for ${w0} — plan ${t.plan} ${b.mirror_lost_at ? "— a mirror without access" : "was moved from this base"}: the target is unreachable`); continue; }
            if (!reachable(row, b, () => closedMap(s.db))) { errs.push(`${i.key}: waits for ${w0} — plan ${t.plan} ${reachable(row, b) ? "is in a closed space" : "is private"}, readers of plan ${name} cannot see it: the dependency would be unreachable`); continue; }
            const st = fold(loadPlan(s.db, t.plan), loadEvents(s.db, t.plan)).get(t.key);
            if (st?.dropped) { errs.push(`${i.key}: waits for a dropped ${t.plan}/${t.key}`); continue; }
            const a = `${t.plan}/${t.key}`;
            waits.push(a); x[a] = t.uid;
        }
        // unreachable targets: those stay that existed and are named in the input (waits_unavailable: uids; keepNA: all former ones, set --waits does not see them)
        const keep = keepNA ? [...hadNA.keys()] : (Array.isArray(i.waits_unavailable) ? i.waits_unavailable : []).map((u) => String(u).toLowerCase()).filter((u) => hadNA.has(u) || hadX.has(u));
        for (const u of keep) if (!na.some((y) => y.uid === u) && !Object.values(x).includes(u)) na.push({ uid: u });
        const { waits_uid, waits_unavailable, ...rest } = i;
        const o = { ...rest, ...(waits.length || i.waits ? { waits } : {}) };
        if (!waits.length && !i.waits) delete o.waits;
        if (Object.keys(x).length) hide(o, "waitsX", x);
        if (na.length) hide(o, "waitsNA", na.map((y) => ({ ...hadNA.get(y.uid), uid: y.uid })));
        return o;
    });
    return { items: out, errs };
}
// structure transfer (import, publish, draft, mirror): cross-plan targets go by uid as they are (the target may be missing from this base; the link
// comes alive when it appears); an address without a uid must be a live stage visible to the actor (lenient, for a mirror: what is not found is skipped)
function crossTransfer(s, ctx, items, { lenient = false } = {}) {
    const errs = [];
    const out = items.map((i) => {
        const inUid = isObj(i.waits_uid) ? i.waits_uid : {};
        const waits = [], x = {}, na = [];
        for (const w0 of i.waits ?? []) {
            if (!isCross(w0)) { waits.push(w0); continue; }
            const u0 = typeof inUid[w0] === "string" && UUID_RE.test(inUid[w0]) ? inUid[w0].toLowerCase() : null;
            if (u0) { const c = crossItem(s.db, u0), a = c && !c.removed_at ? `${c.plan}/${c.key}` : w0; if (!waits.includes(a)) { waits.push(a); x[a] = u0; } continue; }
            const t = crossResolve(s.db, w0), b = t && planVis(s, t.plan);
            if (!t || !b || !vis(s, ctx, b)) { if (!lenient) errs.push(`${i.key}: waits for a nonexistent ${w0}${crossHint(s, ctx, w0)}`); continue; }
            const a = `${t.plan}/${t.key}`;
            if (!waits.includes(a)) { waits.push(a); x[a] = t.uid; }
        }
        for (const u of Array.isArray(i.waits_unavailable) ? i.waits_unavailable : []) if (typeof u === "string" && UUID_RE.test(u) && !Object.values(x).includes(u.toLowerCase())) na.push({ uid: u.toLowerCase() });
        const { waits_uid, waits_unavailable, ...rest } = i;
        const o = { ...rest, ...(i.waits ? { waits } : {}) };
        if (Object.keys(x).length) hide(o, "waitsX", x);
        if (na.length) hide(o, "waitsNA", na);
        return o;
    });
    return { items: out, errs };
}
// a cycle of stages across plans, over all plans of the base: stages of plan name come from the write (items, with waitsX), the rest from the base's links. A cycle is a refusal
// conflict with the chain; a stage of a plan invisible to the actor appears in the chain without an address
// The base's links also go to stages it does not have yet (a mirror, publish before the target): their target may turn out to be a stage of this write (import /
// publish of the target plan), by the uid the stage will get (items[].uid is only a real one: a stage of the plan or a transfer uid free in the base).
// A removed target is not an edge. Returns the chain or null; crossCycle refuses
function crossCycleFind(s, ctx, name, items) {
    const xs = (i) => [...Object.values(i.waitsX ?? {}), ...(i.waitsNA ?? []).map((y) => y.uid)];
    if (!items.some((i) => xs(i).length)) return null;
    const local = new Map(items.map((i) => [i.key, i])), byUid = new Map(items.filter((i) => i.uid).map((i) => [i.uid, i.key]));
    const ext = new Map();
    for (const r of s.db.prepare(`select w.item_uid a, w.waits_uid b from waits w join items x on x.uid = w.item_uid and x.removed_at is null and x.plan <> ?
        left join items y on y.uid = w.waits_uid where w.waits_uid is not null and (y.uid is null or y.removed_at is null)`).all(name)) (ext.get(r.a) ?? ext.set(r.a, []).get(r.a)).push(r.b);
    const nodeOf = (u) => (byUid.has(u) ? `k:${byUid.get(u)}` : `u:${u}`);
    const next = (n) => {
        if (n.startsWith("k:")) { const i = local.get(n.slice(2)); return [...(i.waits ?? []).filter((w) => !isCross(w) && local.has(w)).map((w) => `k:${w}`), ...xs(i).map(nodeOf)]; }
        return (ext.get(n.slice(2)) ?? []).map(nodeOf);
    };
    const label = (n) => {
        if (n.startsWith("k:")) return `${name}/${n.slice(2)}`;
        const c = crossItem(s.db, n.slice(2)), b = c && planVis(s, c.plan);
        return b && vis(s, ctx, b) ? `${c.plan}/${c.key}` : "‹a stage of an unreachable plan›";
    };
    const color = new Map(), stack = [];
    const dfs = (n) => {
        color.set(n, 1); stack.push(n);
        for (const m of next(n)) {
            if (color.get(m) === 1) { const path = [...stack.slice(stack.indexOf(m)), m]; if (path.some((y) => y.startsWith("u:"))) return path; continue; }
            if (!color.has(m)) { const r = dfs(m); if (r) return r; }
        }
        color.set(n, 2); stack.pop();
        return null;
    };
    for (const i of items) if (!color.has(`k:${i.key}`)) { const c = dfs(`k:${i.key}`); if (c) return c.map(label).join(" → "); }
    return null;
}
function crossCycle(s, ctx, name, items) { const c = crossCycleFind(s, ctx, name, items); if (c) fail("conflict", `dependency cycle across plans: ${c}`); }
// cross-plan targets of a stage for the view of reader ctx: reachable ones are addresses in waits (as they are), unreachable ones are { key, why }: if the target's plan is visible
// to the reader, the key (the last address) and the reason; if not, without key and reason (a private plan's name does not leak); if the target is not in this base
// (a mirror without the target plan, publish before the target plan), the address from the transfer
const NA_WHY = { removed: "the stage was removed", private: "the plan is private — readers of this plan cannot see it", lost: "a mirror without access", unmirrored: "the target plan's mirror was removed", moved: "the plan was moved from this base", absent: "the target plan is not in this base (mirror: aiplan mirror <plan>)" };
function crossOut(s, ctx, i) {
    if (!i.waitsNA?.length) return undefined;
    return i.waitsNA.map((x) => {
        const noAddr = !x.text || UUID_RE.test(x.text) || x.text.startsWith("~/");
        if (!x.plan) return noAddr ? { key: null, why: NA_WHY.absent } : { key: x.text, why: NA_WHY.absent };
        const b = planVis(s, x.plan);
        return b && vis(s, ctx, b) && !noAddr ? { key: x.text, why: NA_WHY[x.why] ?? "unreachable" } : { key: null };
    });
}
// outputs of plan name's stages in other plans (who waits for them): only plans visible to the reader (no drafts and copies); unavailable means the link
// is unreachable (the dependency sets no dates)
function crossOuts(s, ctx, name) {
    const rows = s.db.prepare(`select w.waits_uid u, a.plan, a.key, a.title from waits w join items a on a.uid = w.item_uid and a.removed_at is null
        where a.plan <> ? and w.waits_uid in (select uid from items where plan = ? and removed_at is null) order by a.plan, a.key`).all(name, name);
    if (!rows.length) return new Map();
    const names = new Set(planNames(s, ctx)), me = planVis(s, name), out = new Map(); let cmv = null; const cm = () => (cmv ??= closedMap(s.db));
    for (const r of rows) {
        const a = planVis(s, r.plan);
        if (!names.has(r.plan) || a.draft_of || a.published_to) continue;
        (out.get(r.u) ?? out.set(r.u, []).get(r.u)).push({ key: `${r.plan}/${r.key}`, plan: r.plan, title: r.title, ...(reachable(a, me, cm) ? {} : { unavailable: true }) });
    }
    return out;
}
const NA_ADDR = (u) => `~/${u}`;
// derived address of other plans' rows that wait for stages of plan name (the plan appeared in the base: import, publish, mirror, rebuild):
// targets that waited by uid without a stage row get the current address
function deriveTargetsOf(db, name) {
    db.prepare(`update waits set waits = (select ${WAITS_ADDR("a", "b")} from items a, items b where a.uid = waits.item_uid and b.uid = waits.waits_uid)
        where plan <> ? and item_uid is not null and waits_uid in (select uid from items where plan = ?)
        and waits is distinct from (select ${WAITS_ADDR("a", "b")} from items a, items b where a.uid = waits.item_uid and b.uid = waits.waits_uid)`).run(name, name);
}
// a stage's MR: by the stage's uid, the text from the uid
const insertMr = (db, itemUid, mr, { ignore = false } = {}) =>
    db.prepare(`insert into item_mr (plan, key, mr, item_uid) select plan, key, ?, uid from items where uid = ?${ignore ? " on conflict do nothing" : ""}`).run(mr, itemUid);
// derived addresses of rows that reference stage u (after its key or its plan's name changed)
function deriveItemAddr(db, u) {
    db.prepare("update waits set plan = (select plan from items where uid = waits.item_uid), key = (select key from items where uid = waits.item_uid) where item_uid = ?").run(u);
    db.prepare(`update waits set waits = (select ${WAITS_ADDR("a", "b")} from items a, items b where a.uid = waits.item_uid and b.uid = waits.waits_uid) where waits_uid = ?`).run(u);
    db.prepare("update item_mr set plan = (select plan from items where uid = item_mr.item_uid), key = (select key from items where uid = item_mr.item_uid) where item_uid = ?").run(u);
}
const trackUid = (db, plan, key) => db.prepare("select uid from tracks where plan = ? and key = ? and removed_at is null").get(plan, key)?.uid ?? null;
// derived track address of a plan's removed stages (live ones get it written together with the row)
const deriveRemovedTracks = (db, plan) => db.prepare(`update items set track = (select ${TRACK_ADDR("t")} from tracks t where t.uid = items.track_uid) where plan = ? and removed_at is not null and track_uid is not null`).run(plan);
// agent of row x (plan, track, stage; a is a join of people by agent_uid): a directory agent by uid gives its key, otherwise the derived address from the row
const AGENT_ADDR = (x) => `case when a.kind = 'agent' then a.key else ${x}.agent end`;
// a plan from the base: live (not removed) tracks and stages; plan, track and stage have uids. Track, assignee, "waits", MR go by uid (keys are
// current); an assignee without a uid is text (for a mirror and a published copy it is a server person who is not in this base)
// a plan and its structure in a batch: one set of queries on "in (…)" for a list of plans (readScope · warmReads).
// Inside a plan the row order is the former one (column g leads in order by); the extra g is cleaned out on assembly
function planGroups(db, names) {
    const ph = names.map(() => "?").join(", ");
    const G = { prow: new Map(), tracks: new Map(), waits: waitsGroups(db, names), mrs: mrsGroups(db, names), items: new Map() };
    for (const p of db.prepare(`select p.*, ${coCol("p")} from plans p where p.name in (${ph})`).all(...names)) G.prow.set(p.name, p);
    for (const r of db.prepare(`select t.plan g, t.key, t.title, t.color, t.uid, ${AGENT_ADDR("t")} agent from tracks t left join people a on a.uid = t.agent_uid where t.plan in (${ph}) and t.removed_at is null order by t.plan, t.sort`)
        .all(...names).map(({ g, agent, ...t }) => ({ g, t: agent ? { ...t, agent } : t }))) {
        let l = G.tracks.get(r.g); if (!l) G.tracks.set(r.g, l = []);
        l.push(r.t);
    }
    for (const r of db.prepare(`select i.plan g, i.key, i.uid, coalesce(case when t.removed_at is null then t.key end, i.track) track, i.title, i.dur, i.after, i.note, coalesce(w.key, i.who) who, coalesce(ck.key, i.checker) checker, i.check_kind, i.check_set_at, i.unplanned, i.unplanned_why, i.unplanned_from, i.no_est, i.rollout_target, i.rollout_unit, ${AGENT_ADDR("i")} agent
        from items i left join tracks t on t.uid = i.track_uid left join people w on w.uid = i.who_uid left join people ck on ck.uid = i.checker_uid left join people a on a.uid = i.agent_uid where i.plan in (${ph}) and i.removed_at is null order by i.plan, i.sort, i.seq`).all(...names)) {
        let l = G.items.get(r.g); if (!l) G.items.set(r.g, l = []);
        l.push(r);
    }
    return G;
}
function assemblePlan(db, name, G) {
    const p = G.prow.get(name);
    const tracks = G.tracks.get(name) ?? [];
    const waits = G.waits.get(name) ?? [];
    const mrs = G.mrs.get(name) ?? [];
    const items = (G.items.get(name) ?? []).map((i) => {
        // dur null means no estimate (only for an unplanned stage, see COLUMNS no_est)
        const o = { key: i.key, uid: i.uid, track: i.track, title: i.title, dur: i.no_est && i.unplanned && i.dur === 1 ? null : i.dur };
        const mine = waits.filter((x) => x.key === i.key);
        const w = mine.filter((x) => x.waits != null).map((x) => x.waits);
        const m = mrs.filter((x) => x.key === i.key).map((x) => x.mr);
        if (w.length) o.waits = w;
        // cross-plan targets: uids of reachable ones (waitsX) and unreachable ones (waitsNA) are internal fields: views translate them outward
        // (crossOut, withRefs), they do not go into a response by themselves
        const xs = mine.filter((x) => x.uid), na = mine.filter((x) => x.na).map((x) => x.na);
        if (xs.length) Object.defineProperty(o, "waitsX", { value: Object.fromEntries(xs.map((x) => [x.waits, x.uid])), enumerable: false, writable: true, configurable: true });
        if (na.length) Object.defineProperty(o, "waitsNA", { value: na, enumerable: false, writable: true, configurable: true });
        if (i.after) o.after = i.after;
        if (i.note) o.note = i.note;
        if (i.who) o.who = i.who;
        // acceptance (010): how the result is confirmed and who accepts it; the moment the field was set is internal (checkSetAt): the fold
        // compares a done event with it, and it does not go into a view or an export
        if (i.check_kind) { o.check = i.check_kind; if (i.checker) o.checker = i.checker; }
        if (i.check_set_at) hide(o, "checkSetAt", i.check_set_at);
        if (m.length) o.mr = m;
        if (i.unplanned != null) o.unplanned = i.unplanned ? i.unplanned_why || "—" : false;
        if (i.unplanned && i.unplanned_from) o.unplanned_from = i.unplanned_from;
        if (i.agent) o.agent = i.agent;
        // rollout target: number and unit only together, outward as they are (views fold them into rollout)
        if (i.rollout_target != null) o.rollout_target = i.rollout_target;
        if (i.rollout_unit != null) o.rollout_unit = i.rollout_unit;
        return o;
    });
    // the plan's agent is a directory key by uid (the same answer as a single query kind='agent'); people are read in one set of rows
    const pa = p.agent_uid ? (smemo(db, `pagent|${p.agent_uid}`, () => { const r = pplMap(db).get(p.agent_uid); return r?.kind === "agent" ? r.key ?? null : null; }) ?? p.agent) : p.agent;
    // aiplan milestone: milestone, if empty then goal (the former name); both view fields are one value, plan.goal inside the core is read as the milestone
    const mv = p.milestone ?? p.goal;
    return { name, uid: p.uid, ...(pa ? { agent: pa } : {}), ...(p.inbox ? { inbox: true } : {}), title: p.title, note: p.note ?? undefined, milestone: mv ?? undefined, goal: mv ?? undefined, baseline: p.baseline ?? undefined, tracks: tracks.map((t) => ({ ...t, color: colorOr(t.color, "#64748b") })), items };
}
function loadPlan(db, name) {
    return smemo(db, `pl|${name}`, () => {
        const G = planGroups(db, [name]);
        if (!G.prow.has(name)) fail("not_found", `no plan ${name} (aiplan plans · aiplan init)`);
        return assemblePlan(db, name, G);
    });
}
// batch preload of plans into the readScope cache (outside a scope it does nothing): plans rows also warm pu| (uid), pex| (plan exists),
// pv| (visibility), pr| (plans row for rights), pt| (title), pc| (creation date), from the already read prow, same columns
function warmPlans(db, names) {
    const c = scache(db); if (!c) return;
    const miss = [...new Set(names)].filter((n) => !c.has(`pl|${n}`));
    if (!miss.length) return;
    const G = planGroups(db, miss);
    for (const n of miss) {
        const prow = G.prow.get(n); if (!prow) continue;
        c.set(`pl|${n}`, assemblePlan(db, n, G));
        if (!c.has(`pu|${n}`)) c.set(`pu|${n}`, prow.uid);
        if (!c.has(`pex|${n}`)) c.set(`pex|${n}`, 1);
        if (!c.has(`pv|${n}`)) c.set(`pv|${n}`, prow);
        if (!c.has(`pr|${n}`)) c.set(`pr|${n}`, Object.fromEntries([...PLAN_ROW_COLS, "co_owners"].map((k) => [k, prow[k] ?? null])));
        if (!c.has(`pt|${n}`)) c.set(`pt|${n}`, prow.title);
        if (!c.has(`pc|${n}`)) c.set(`pc|${n}`, prow.created_at);
    }
}
// a plan's removed stages: { uid, key (the last), track, title }; the journal references them (a plan transfer carries them along)
const removedOf = (db, name) => db.prepare(`select i.uid, i.removed_key key, coalesce(${TRACK_ADDR("t")}, i.track) track, t.uid track_uid, nullif(i.title, '') title from items i left join tracks t on t.uid = i.track_uid
    where i.plan = ? and i.removed_at is not null order by i.sort, i.seq`).all(name)
    .map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== "")));
// plan uid by name: journals reference it (the plan text in a journal is a snapshot of the name at write time)
const PU = "(select uid from plans where name = ?)";
const planUid = (db, name) => smemo(db, `pu|${name}`, () => db.prepare("select uid from plans where name = ?").get(name)?.uid ?? null);
const liveItemUid = (db, plan, key) => db.prepare("select uid from items where plan = ? and key = ? and removed_at is null").get(plan, key)?.uid ?? null;
const personUid = (db, key) => (key == null ? null : smemo(db, `puid|${key}`, () => db.prepare("select uid from people where key = ?").get(key)?.uid ?? null));
// a plan's title and creation date and a stage's creation date are units of the readScope cache (pt|/pc|/ic|): a view reads a plan/stage once,
// not once per call site (baseDayOf, crossBaseSkip, planTitle in question and pilot views). warmPlans/warmBaselines warm them in a batch
const planTitle = (db, name) => smemo(db, `pt|${name}`, () => db.prepare("select title from plans where name = ?").get(name)?.title);
const planCreatedAt = (db, name) => smemo(db, `pc|${name}`, () => db.prepare("select created_at from plans where name = ?").get(name)?.created_at);
const itemCreatedAt = (db, uid) => smemo(db, `ic|${uid}`, () => db.prepare("select created_at from items where uid = ?").get(uid)?.created_at);
// current stage address of a journal entry: a live one is the key, a removed one the last key; no stage means the snapshot from the entry
const ITEM_KEY = (i, snap) => `coalesce(case when ${i}.removed_at is null then ${i}.key else ${i}.removed_key end, ${snap})`;
// a plan's journal for the fold: events of live stages with fixes (events_live: no annulled ones, at is the effective one), the key is the current one
// (renaming a stage does not break history; a removed stage and the one that took its key are different entities)
// actor_user_id is here too: the fold of the acceptance (010) names who accepted or rejected a report (verified.by, rejected.by)
const EVENTS_ROWS = (ph) => `select e.plan_uid pu, e.at, i.key, e.ev, e.mr, e.why, e.effect, e.days, e.cost, e.uid, e.actor_user_id from events_live e join items i on i.uid = e.item_uid and i.removed_at is null where e.plan_uid in (${ph}) order by e.plan_uid, e.id`;
// journals of several plans in one query: Map plan_uid → entries (within a plan, ordered by id, as before)
function eventsFor(db, puids) {
    const out = new Map();
    if (!puids.length) return out;
    const ph = puids.map(() => "?").join(", ");
    for (const { pu, ...e } of db.prepare(EVENTS_ROWS(ph)).all(...puids)) {
        let l = out.get(pu); if (!l) out.set(pu, l = []);
        l.push(Object.fromEntries(Object.entries(e).filter(([, v]) => v !== null)));
    }
    return out;
}
const loadEvents = (db, name) => smemo(db, `ev|${name}`, () => { const pu = planUid(db, name); return pu == null ? [] : eventsFor(db, [pu]).get(pu) ?? []; });
function warmPlanEvents(db, pairs) { // [name, uid]
    const c = scache(db); if (!c) return;
    const need = pairs.filter(([n]) => !c.has(`ev|${n}`)); if (!need.length) return;
    const M = eventsFor(db, need.map(([, u]) => u).filter((u) => u != null));
    for (const [n, u] of need) if (u != null && !c.has(`ev|${n}`)) c.set(`ev|${n}`, M.get(u) ?? []);
}
// a plan's whole event journal (removed stages included), for a transfer: the key is the current address, item_uid is the stage; authors adds the entry's author
const allEvents = (db, name, { authors = false } = {}) => db.prepare(`select e.at, ${ITEM_KEY("i", "e.key")} key, e.ev, e.mr, e.why, e.effect, e.days, e.cost, e.basis, e.uid, e.item_uid${authors ? ", e.actor_user_id, e.via, e.actor_agent" : ""}
    from events e left join items i on i.uid = e.item_uid where e.plan_uid = ${PU} order by e.id`).all(name)
    .map((e) => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== null)));
// a plan's log entries for a transfer: item / who are the current addresses of the stage and the person (a snapshot if the entity is gone)
const allLogs = (db, name) => db.prepare(`select l.*, ${ITEM_KEY("i", "l.item")} item, coalesce(w.key, l.who) who from logs l left join items i on i.uid = l.item_uid left join people w on w.uid = l.who_uid where l.plan_uid = ${PU} order by l.id`).all(name);
const freeUid = (db, t, u) => typeof u === "string" && UUID_RE.test(u) && !db.prepare(`select 1 from ${t} where uid = ?`).get(u.toLowerCase());
// a stage into a plan: the uid is its own (transfer between bases, mirror) if it is free in this base, otherwise a fresh one; returns the uid. Track and assignee
// go by uid (the keys i.track / i.who are addresses in this plan and this base); "waits" comes after the plan has all its targets: linkWaits
// (waits: true means right away, the targets are already in the plan)
function insertItem(db, plan, i, { uid = i.uid, draftOf = null, sort = db.prepare("select coalesce(max(sort), 0) + 1 n from items where plan = ?").get(plan).n, waits = false, created = null } = {}) {
    const u = freeUid(db, "items", uid) ? uid.toLowerCase() : randomUUID();
    releaseSlug(db, "item", planUid(db, plan), i.key);
    db.prepare("insert into items (plan, key, track, title, dur, after, note, sort, who, uid, draft_of_uid, track_uid, who_uid, unplanned, unplanned_why, unplanned_from, created_at, no_est, agent, agent_uid, rollout_target, rollout_unit, check_kind, checker, checker_uid, check_set_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(plan, i.key, i.track, i.title, durCol(i), i.after ?? null, i.note ?? null, sort, i.who ?? null, u, draftOf, trackUid(db, plan, i.track), personUid(db, i.who), ...unplannedCols(i), created, noEstCol(i), ...agentCols(db, i.agent, i.agent_uid), ...rolloutCols(i), ...checkCols(db, u, i));
    if (waits) linkWaits(db, plan, i.key, i.waits, crossOf(i));
    for (const m of i.mr ?? []) insertMr(db, u, m);
    return u;
}
// structure agent (key, uid from a transfer) → columns [agent, agent_uid]: an agent of this base by uid, then by key; otherwise only the address (the key
// of an agent of another base: mirror, copy). agentsIn (input with ctx) turns a short name into the account's agent before the write
function agentCols(db, key, uid = null) {
    if (key == null) return [null, null];
    const byUid = typeof uid === "string" ? db.prepare("select key, uid from people where uid = ? and kind = 'agent'").get(uid.toLowerCase()) : null;
    const row = byUid && (byUid.key === key || aliasUid(db, "person", "", key) === byUid.uid) ? byUid : db.prepare("select key, uid from people where key = ? and kind = 'agent'").get(key)
        // a former key (person --rekey of the owner): the agent by alias
        ?? db.prepare("select key, uid from people where uid = ? and kind = 'agent'").get(aliasUid(db, "person", "", key) ?? "");
    return row ? [row.key, row.uid] : [key, null];
}
// the "unplanned" mark of a structure stage → columns: a string means unplanned (where it came from), false means explicitly planned, none means by the baseline
// the source (unplanned_from) only for an unplanned one
const unplannedCols = (i) => (i.unplanned === false ? [0, null, null] : typeof i.unplanned === "string" ? [1, i.unplanned, i.unplanned_from ?? null] : [null, null, null]);
// rollout target of a structure stage → columns: number and unit only together (the input is checked by set / structureShape), no target means nulls
const rolloutCols = (i) => [i.rollout_target ?? null, i.rollout_unit ?? null];
// acceptance (010): a stage's check → columns [check_kind, checker, checker_uid, check_set_at]; no kind means no check (all null).
// keepAbsent: a field absent from the input (undefined) keeps what is in the base — an apply of a structure that does not name the check
// (an export of a client that does not know it) must not wipe the acceptance of a stage. The moment of the setting stays while the kind
// does not change (a rebuild of the structure does not move it: a done recorded before it stays a close) and is now when the kind is set
// or changed; the checker goes by uid like the assignee (checker_uid), a kind the base refuses is checked by check / structureShape
function checkCols(db, uid, i, keepAbsent = false) {
    const cur = uid ? db.prepare("select check_kind, checker, check_set_at from items where uid = ?").get(uid) ?? null : null;
    const kind = keepAbsent && i.check === undefined ? cur?.check_kind ?? null : i.check ?? null;
    if (kind == null) return [null, null, null, null];
    const ck = keepAbsent && i.checker === undefined ? cur?.checker ?? null : i.checker ?? null;
    const at = cur && cur.check_kind === kind && cur.check_set_at ? cur.check_set_at : nowIso();
    return [kind, ck ?? null, ck == null ? null : personUid(db, ck), at];
}
// estimate of a structure stage → columns: dur null means no estimate (in the row dur = 1 and no_est = 1)
const durCol = (i) => i.dur ?? 1, noEstCol = (i) => (i.dur === null ? 1 : null);
// stage duration in the date calculation (working days): the estimate with shift fixes; without an estimate, 1 day from the start (one in progress stretches to today
// by the calculation rule, a closed one goes by the facts), shift does not apply to it
const durOf = (i, s) => (i.dur == null ? 1 : Math.max(1, i.dur + (s?.shift ?? 0)));
// "waits" of stages inserted in one pass (import, rebuild): the targets are already in the plan
// cross-plan targets of a stage for linkWaits: uids of reachable ones (waitsX) and unreachable ones (waitsNA)
const crossOf = (i) => ({ x: i.waitsX ?? {}, na: i.waitsNA ?? [] });
const linkAllWaits = (db, plan, items) => { for (const i of items) if (i.waits?.length || i.waitsNA?.length) linkWaits(db, plan, i.key, i.waits, crossOf(i)); };
function insertTrack(db, plan, t, sort, { uid = t.uid, draftOf = null } = {}) {
    const u = freeUid(db, "tracks", uid) ? uid.toLowerCase() : randomUUID();
    releaseSlug(db, "track", planUid(db, plan), t.key);
    db.prepare("insert into tracks (plan, key, title, color, sort, uid, draft_of_uid, agent, agent_uid) values (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(plan, t.key, t.title, colorOr(t.color, null), sort, u, draftOf, ...agentCols(db, t.agent, t.agent_uid));
    return u;
}
// a removed stage from a transfer (publish, mirror, import): a marker row with key = uid, the last key is removed_key
function insertRemovedItem(db, plan, r) {
    const u = freeUid(db, "items", r.uid) ? r.uid.toLowerCase() : randomUUID();
    // the removed stage's track is a live track of this plan with its key (a transfer carries removed tracks only as an address), otherwise without a uid
    const tu = r.track ? trackUid(db, plan, r.track) : null;
    db.prepare("insert into items (plan, key, track, title, dur, sort, uid, removed_at, removed_key, track_uid) values (?, ?, ?, ?, 1, 0, ?, ?, ?, ?)").run(plan, u, r.track ?? "", r.title ?? "", u, new Date().toISOString(), r.key, tu);
    return u;
}
// a journal entry's link to a plan's stage: the uid from the entry if it is a stage of this plan (live or removed), otherwise the live stage with this key
function itemRef(db, plan, uid, key) {
    if (typeof uid === "string" && db.prepare("select 1 from items where uid = ? and plan = ?").get(uid, plan)) return uid;
    return key == null ? null : liveItemUid(db, plan, key);
}
// who is the entry's author: by default the one who acts (ctx: account, via, agent); import carries the author of the original entry
const authorOf = (ctx) => ({ actor: ctx.actor?.id ?? null, via: ctx.via, agent: ctx.agent ?? null });
// a journal entry is not written without the plan's uid: plan_uid NULL is an entry no view would find (a loud refusal instead of a silent loss)
const needPlanUid = (db, plan) => planUid(db, plan) ?? (() => { throw new Error(`journal: no plan ${plan} (plan uid not found) — the entry is not written`); })();
function insertEvent(db, ctx, plan, e, who = authorOf(ctx), { recordedAt = new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    const iu = itemRef(db, plan, e.item_uid, e.key);
    if (!iu) fail("invalid", `event ${e.at} ${e.ev}: no stage ${e.key}`);
    return db.prepare(`insert into events (plan, at, key, ev, mr, why, effect, days, recorded_at, actor_user_id, via, uid, actor_agent, plan_uid, item_uid, cost, basis) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`)
        .run(plan, e.at, e.key, e.ev, e.mr ?? null, e.why ?? null, e.effect ?? null, e.days ?? null, recordedAt, who.actor, who.via, e.uid ?? randomUUID(), who.agent, pu, iu, e.cost ?? null, e.basis ?? null);
}
function insertLog(db, plan, l, who, { uid = l.uid ?? randomUUID(), recordedAt = new Date().toISOString(), remoteId = null, ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    const iu = l.item == null && l.item_uid == null ? null : itemRef(db, plan, l.item_uid, l.item);
    if ((l.item != null || l.item_uid != null) && !iu) fail("invalid", `log entry ${l.at}: no stage ${l.item}`);
    // the only reader of lastInsertRowid (addLog) needs the id: returning id, from which the adapter builds it
    return db.prepare(`insert into logs (plan, at, item, text, mr, who, recorded_at, actor_user_id, via, uid, actor_agent, remote_id, plan_uid, item_uid, who_uid, unplanned_why, unplanned_from) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""} returning id`)
        .run(plan, l.at, l.item ?? null, l.text, l.mr ?? null, l.who ?? null, recordedAt, who.actor, who.via, uid, who.agent, remoteId, pu, iu, personUid(db, l.who), l.unplanned_why ?? null, l.unplanned_why ? l.unplanned_from ?? null : null);
}
function insertClose(db, plan, c, who, { uid = c.uid ?? randomUUID(), recordedAt = new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    return db.prepare(`insert into plan_closes (plan, at, ev, why, forced, recorded_at, actor_user_id, via, uid, actor_agent, plan_uid) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`)
        .run(plan, c.at, c.ev, c.why, c.forced ?? null, recordedAt, who.actor, who.via, uid, who.agent, pu);
}
// baseline snapshot: keymap 'uid' means data by stage uids (rebaseline writes it so), JSON { key: uid } means data by keys
function insertBaseline(db, plan, b) {
    db.prepare("insert into baselines (plan, at, why, data, recorded_at, plan_uid, keymap) values (?, ?, ?, ?, ?, ?, ?)").run(plan, b.at, b.why, b.data, new Date().toISOString(), needPlanUid(db, plan), b.keymap ?? "uid");
}
// a transaction; inside an already open one (upsertPlan → importPlan / applyStructure) it is part of the outer one: rollback is whole.
// We track openness ourselves: `db.isTransaction` exists only since Node 24, and on 22 (CI, the service image) it is undefined; a nested
// `begin` failed with «SQL logic error»
const OPEN_TX = new WeakSet();
// writer serialization: the core needs "read → write" with no other writes in between, while MVCC would let in two writers
// at once: the second would write from a stale snapshot (patchItem would catch it with a same() refusal, but journal links would drift apart).
// An advisory xact lock on begin gives a single writer: a neighbour waits up to lock_timeout and gets
// "lock timeout"; it is released on commit/rollback; a repeated take by the same connection stacks, without self-locking.
// The key is separate from MIGRATE_LOCK_KEY (migrate.mjs, 7482931) and scoped to the base: bases of different stores do not wait for each other.
const PG_WRITE_LOCK = 7482932;
// a transaction: begin + the writer's advisory lock (PG_WRITE_LOCK); a nested call runs in the open one
function tx(db, fn) {
    if (OPEN_TX.has(db)) return fn();
    db.exec("begin"); OPEN_TX.add(db);
    try { db.exec(`select pg_advisory_xact_lock(${PG_WRITE_LOCK})`); const r = fn(); db.exec("commit"); return r; } catch (e) { db.exec("rollback"); throw e; } finally { OPEN_TX.delete(db); scopeClear(db); }
}

// ── readScope: memoization of pure reads while a view is built ──
// On Postgres every query is a network round trip (measured: ~110 µs), so the NUMBER of queries decides the time.
// While fn runs, pure readers (loadPlan, loadEvents, planRow, closedOf, questions/pilots, "remaining", base snapshots) are memo-
// ized by arguments: a view reads each plan once, not once per call site. Outside a scope readers work as before:
// each read goes to the base. Any write (tx) clears the cache: a read inside a transaction is visible only to it, and its rollback
// would not shrink the cache; a nested readScope reuses the outer one. Readers must not change memoized values; whoever changes them
// (rowsOf for "overdue") copies first: nowsOf builds a new Map and its own rows on every call from the cache of raw entries.
// warmReads preloads misses in a batch (where … in (…)), otherwise a plan would still cost a dozen single queries.
const SCOPES = new WeakMap(); // db → { cache: Map, depth, gen }
const BY_DB = new WeakMap();  // db → store (openStore)
export function readScope(s, fn) {
    const up = SCOPES.get(s.db);
    if (up) { up.depth++; try { return fn(); } finally { up.depth--; } }
    SCOPES.set(s.db, { cache: new Map(), depth: 1, gen: null });
    try { return fn(); } finally { const sc = SCOPES.get(s.db); if (sc && --sc.depth === 0) SCOPES.delete(s.db); }
}
function scache(db) { const sc = SCOPES.get(db); return sc && !OPEN_TX.has(db) && !BY_DB.get(db)?.naiveCalendar ? sc.cache : null; }
function smemo(db, key, fn) { const c = scache(db); if (!c) return fn(); if (c.has(key)) return c.get(key); const v = fn(); c.set(key, v); return v; }
function scopeClear(db) { const sc = SCOPES.get(db); if (sc) { sc.cache.clear(); sc.gen = null; } }
// base generation is plan_gen.n: a counter whose statement triggers after insert/update/delete on any table raise it
// on any write by any connection (a rollback of one's own also rolls the counter back, so the cache will not match after a rollback)
export const genOf = (s) => `pg${s.db.prepare("select n from plan_gen").get().n}`;
// base generation once per scope (a view is built at one moment of the day), not two queries per memo/crossNet
function storeGen(s) {
    const sc = SCOPES.get(s.db);
    if (!sc || OPEN_TX.has(s.db) || s.naiveCalendar) return `${todayTz()}|${genOf(s)}`;
    return sc.gen ??= `${todayTz()}|${genOf(s)}`;
}

// ── dates: working days, the plan time zone ────────────────────────────────────────────────────────────────────────────────
export const DAY = 86_400_000;
export { todayTz };
const d = (s) => new Date(`${s}T00:00:00Z`);
export const iso = (t) => t.toISOString().slice(0, 10);
// default start of the "Done" period: two weeks
export const defaultSince = () => iso(new Date(+d(todayTz()) - 13 * DAY));
// calendar: Sat/Sun, common days off (days_off) and, if the stage has an assignee, their own (people_off)
// One calendar per store (s.cal): reset when days off change (reloadStore, setOff, removeOff). workBetween uses prefix
// sums of working days from CAL0 (one per assignee, grows lazily): O(1) instead of walking the days; the slack calculation counts from 2020-01-01.
// Dates not at UTC midnight and before CAL0 use a direct walk, as before. s.naiveCalendar means no sums and no view cache (the regression compares views with it)
const CAL0 = Date.UTC(2000, 0, 1);
function calendar(s) {
    if (s.cal && !s.naiveCalendar) return s.cal;
    const isWork = (t, who) => { const day = t.toISOString().slice(0, 10); return t.getUTCDay() !== 0 && t.getUTCDay() !== 6 && !s.off.has(day) && !(who && s.poff.get(who)?.has(day)); };
    const nextWork = (t, who) => { let x = new Date(+t); while (!isWork(x, who)) x = new Date(+x + DAY); return x; };
    const addWork = (t, n, who) => { let x = nextWork(t, who); for (let i = 1; i < n; i++) x = nextWork(new Date(+x + DAY), who); return x; }; // the n-th working day, counting t
    const after = (t, who) => nextWork(new Date(+t + DAY), who);
    const walk = (a, b, who) => { let n = 0; for (let x = new Date(+a); x <= b; x = new Date(+x + DAY)) if (isWork(x, who)) n++; return n; };
    const sums = new Map(); // assignee ("" is the common calendar) → [working days in CAL0 … CAL0 + i]
    const upTo = (who, i) => {
        const k = who ?? "";
        const a = sums.get(k) ?? sums.set(k, []).get(k);
        for (let n = a.length; n <= i; n++) a.push((n ? a[n - 1] : 0) + (isWork(new Date(CAL0 + n * DAY), who) ? 1 : 0));
        return a[i];
    };
    const workBetween = (a, b, who) => {
        if (s.naiveCalendar || (+a - CAL0) % DAY || (+b - CAL0) % DAY || +a < CAL0) return walk(a, b, who);
        if (+b < +a) return 0;
        const ia = (+a - CAL0) / DAY, ib = (+b - CAL0) / DAY;
        return upTo(who, ib) - (ia ? upTo(who, ia - 1) : 0);
    };
    const C = { isWork, nextWork, addWork, after, workBetween };
    if (!s.naiveCalendar) s.cal = C;
    return C;
}
// cache of the expensive common part of pages (hanging, loadAll, plansIndex): a slot per account (the view depends on visibility: the account's private plans and drafts),
// inside a slot, views by name. The generation is the day in the plan time zone and the base (genOf: a write by any connection),
// common to all slots: when it changes, the whole cache is empty. There are at most PLAN_MEMO_ACTORS (16) slots; the account asked least recently is evicted
// (LRU): on the shared service requests of different people interleave, so a single slot would be evicted on each. The limit is by number of accounts, not by
// bytes: a slot is three views of one base (≈ the size of "Hanging" + load + the plan list, tens of KB on a live base), its size grows with the base,
// not with the number of requests, and it can be measured only by serialization, which would cost as much as the view itself. s.memoStats is hits and misses (measurement, tests)
// Inside an open transaction, no cache: its rollback would not lower the change counter, and a view computed from a rolled-back write would stay
// in the cache with the same generation as the base after the rollback
const MEMO_ACTORS = (() => { const n = Number(process.env.PLAN_MEMO_ACTORS ?? 16); return Number.isInteger(n) && n > 0 ? n : 16; })();
function memo(s, ctx, name, fn) {
    if (s.naiveCalendar || OPEN_TX.has(s.db)) return fn();
    const gen = storeGen(s); // in readScope, one generation measurement for the whole view build
    if (s.memoGen !== gen) { s.memo = new Map(); s.memoGen = gen; }
    // locally (no actor) it is a slot of its own: an account without an id does not share it with the base owner, who sees everything
    const who = ctx.actor ? `u:${ctx.actor.id}` : "local";
    let slot = s.memo.get(who);
    if (slot) s.memo.delete(who);
    else { slot = new Map(); if (s.memo.size >= MEMO_ACTORS) s.memo.delete(s.memo.keys().next().value); }
    s.memo.set(who, slot); // Map keeps insertion order: the last one is the freshest
    const st = (s.memoStats ??= { hit: 0, miss: 0 });
    if (slot.has(name)) { st.hit++; return slot.get(name); }
    st.miss++;
    const v = fn();
    slot.set(name, v);
    return v;
}

// ── journal fold ───────────────────────────────────────────────────────────────────────────────────────
// "waits" (review/wait) is not the start of work: it does not touch the status or the start date, an unstarted stage with a question moves along with today
const STATUS_BY_EVENT = { start: "progress", mr: "progress", deployed: "observe", done: "done" };
export const LABEL = { plan: "planned", progress: "in progress", observe: "deployed", reported: "reported", done: "done" };
// acceptance (010): a stage that names a check does not close on done — it reports and waits for a check; "reported" is finished for the
// schedule (the stages that wait for it may start, its end is the report's day) but it is not closed. isFinished is the one answer to
// "the work is over" for the calculation, the load, the gaps and the reports
const FINISHED = new Set(["done", "reported"]);
export const isFinished = (x) => !!x && FINISHED.has(x.status);
const DROPPED = (st) => new Set([...st].filter(([, s]) => s.dropped).map(([k]) => k));
// the plan without dropped stages: what is counted and drawn
const live = (plan, st) => { const gone = DROPPED(st); return gone.size ? { ...plan, items: plan.items.filter((i) => !gone.has(i.key)) } : plan; };
// "Waits for a decision" is derived from open questions (open: stage key → open questions, openByKey): it hangs while the stage has at least one
// open question and is lifted by answering or withdrawing the question, not by an event; why is the text of the last open one, questions are the questions themselves. The review event in
// the journal stays a fact (a question before questions existed; the migration created a question from a hanging one): it sets no wait, the reason and "waits for something external" are as before.
// Without open (write checks, rebuild) there is no waiting for the owner: they do not need it
// Pilots (pilots: key → { open, accepted }, pilotsByKey): an open pilot puts the stage in observation (observe), as after deployed, even without
// a deployed event; the last closed one accepted and no open ones also means observation until done (close with an effect: accepting is not closing the stage);
// a rollback and an extension do not hold the status (an extended one has the next one open). A pilot does not touch a done or dropped stage. observeSince is the day
// observation by pilot began (creation of the first open one or the day of acceptance); pilots are the stage's open pilots
function fold(plan, events, open = null, pilots = null) {
    // acceptance (010): a stage that names a check carries its kind and the moment the field was set (checkSetAt, an internal field of the
    // stage): a done event is compared with it, so a done recorded before the check was named stays a close
    const st = new Map(plan.items.map((i) => [i.key, { status: "plan", mr: [...(i.mr ?? [])], shift: 0, waitingOwner: false, waitingExternal: false, events: [],
        ...(i.check ? { check: i.check, checkSetAt: i.checkSetAt ?? null } : {}) }]));
    for (const e of events) {
        const s = st.get(e.key);
        if (!s) continue;
        s.events.push(e);
        // a hitch is not progress of work: it does not touch status, start, waiting or closing
        if (e.ev === "hitch") continue;
        if (!s.first || e.at < s.first) s.first = e.at.slice(0, 10);
        if (e.ev === "shift") { s.shift += e.days; continue; }
        if (e.ev === "drop") { s.dropped = e.at.slice(0, 10); s.why = e.why; s.waitingOwner = false; s.waitingExternal = false; continue; }
        // acceptance (010), a stage that names a check: done reports (the work is over for the schedule, the stage waits for a check),
        // accept closes it (verified: when, by whom, on what evidence), reject sends it back to work and a new done reports again.
        // A done recorded before the check was set stays a close: the day of the event is compared with the day of the setting
        if (s.check && (e.ev === "done" || e.ev === "accept" || e.ev === "reject")) {
            const day = e.at.slice(0, 10);
            if (e.ev === "done") {
                s.done = day; s.effect = e.effect; s.waitingExternal = false;
                if (e.mr && !s.mr.includes(e.mr)) s.mr.push(e.mr);
                if (s.checkSetAt && day < s.checkSetAt.slice(0, 10)) s.status = "done";
                else { s.reported = day; s.status = "reported"; s.verified = null; }
                continue;
            }
            // an accept or a reject of what does not wait for a check: the write refuses it (conflict); a journal of another base folds as it is
            if (s.status !== "reported") continue;
            if (e.ev === "accept") { s.status = "done"; s.verified = { at: e.at, by: e.actor_user_id ?? null, evidence: e.effect ?? null }; }
            else { s.status = "progress"; s.rejected = { at: e.at, by: e.actor_user_id ?? null, why: e.why ?? null }; s.done = null; s.reported = null; }
            continue;
        }
        if (STATUS_BY_EVENT[e.ev] && s.status !== "done") s.status = STATUS_BY_EVENT[e.ev];
        if (e.ev === "start") s.started ??= e.at.slice(0, 10);
        if (e.ev === "review") { s.waitingExternal = false; s.why = e.why; }
        if (e.ev === "wait") { s.waitingExternal = true; s.why = e.why; }
        if (["start", "deployed", "done"].includes(e.ev)) s.waitingExternal = false;
        if (e.ev === "mr" && !s.mr.includes(e.mr)) s.mr.push(e.mr);
        if (e.ev === "deployed") s.deployed = e.at.slice(0, 10);
        if (e.ev === "done") { s.done = e.at.slice(0, 10); s.effect = e.effect; if (e.mr && !s.mr.includes(e.mr)) s.mr.push(e.mr); }
    }
    if (open) for (const [k, qs] of open) {
        const s = st.get(k);
        if (!s || s.dropped || !qs.length) continue;
        s.waitingOwner = true; s.why = qOpenWhy(qs.at(-1)); s.questions = qs;
    }
    if (pilots) for (const [k, x] of pilots) {
        const s = st.get(k);
        if (!s || s.dropped || isFinished(s)) continue;
        if (x.open.length) { s.status = "observe"; s.pilots = x.open; s.observeSince = x.open.map((p) => p.at).sort()[0]; }
        else if (x.accepted) { s.status = "observe"; s.pilotAccepted = x.accepted; s.observeSince = x.accepted.end.at; }
        else continue;
        // start of work is no later than the day of the stage's first pilot (date calculation: a stage under a pilot without events does not move with today)
        if (x.first && (!s.first || x.first < s.first)) s.first = x.first;
    }
    return st;
}

// the fold for views: with waiting for a decision (open questions) and observation by pilots; asOf is the state as of a day
const foldFull = (db, plan, events, { asOf = null } = {}) => fold(plan, events, openByKey(db, plan.name, { asOf }), pilotsByKey(db, plan.name, { asOf }));

// ── parked: park / unpark of a plan and a stage ──────────────────────────────────────────────────────────
// The plan_parks journal is append-only (triggers): stage (item_uid) null is a plan entry, otherwise a stage entry; the state is the last entry per
// stage. Links go by uid (plan_uid, item_uid): rename / rekey do not lose "parked"; key / plan are a snapshot of the address at write time.
// the entry's uid is shared between bases (publish, mirror, import: no duplicates)
export const PARK_EVENTS = new Set(["park", "unpark"]);
// a plan's journal entries newer than id after (in write order); key is the stage's current address (a removed one's last), item_uid is the stage
const parkRows = (db, plan, after = 0) => db.prepare(`select r.*, case when r.item_uid is null then null else ${ITEM_KEY("i", "r.key")} end key, i.removed_at gone
    from plan_parks r left join items i on i.uid = r.item_uid where r.plan_uid = ${PU} and r.id > ? order by r.id`).all(plan, after);
const hasParks = (db, plan) => !!db.prepare(`select 1 from plan_parks where plan_uid = ${PU} limit 1`).get(plan);
// keys of live stages referenced by the journal (such a stage cannot be erased, only dropped)
const parkKeys = (db, plan) => db.prepare(`select distinct i.key from plan_parks r join items i on i.uid = r.item_uid and i.removed_at is null where r.plan_uid = ${PU}`).all(plan).map((r) => r.key);
// transfer (import, publish, mirror): the body has the same fields as the export; key is the stage's current address, item_uid its uid
const exportParks = (db, plan, { authors = false } = {}) => parkRows(db, plan).map((r) => Object.fromEntries(Object.entries({ at: r.at, key: r.key, item_uid: r.item_uid, ev: r.ev, why: r.why, uid: r.uid, event_uid: r.event_uid,
    ...(authors ? { actor_user_id: r.actor_user_id, via: r.via, actor_agent: r.actor_agent } : {}) }).filter(([, v]) => v !== null && v !== undefined)));
// write: r = { key?, item_uid?, at, ev, why?, uid?, event_uid? }, who is the author; ignore means a repeat by uid is not an error (mirror); 1 means written, 0 skipped
function insertPark(db, plan, r, who, { recorded = new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    const iu = r.key == null && r.item_uid == null ? null : itemRef(db, plan, r.item_uid, r.key);
    if ((r.key != null || r.item_uid != null) && !iu) fail("invalid", `parked ${r.at}: no stage ${r.key}`);
    return db.prepare(`insert into plan_parks (plan, key, at, ev, why, recorded_at, actor_user_id, via, uid, actor_agent, plan_uid, item_uid, event_uid) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`)
        .run(plan, r.key ?? null, r.at, r.ev, r.why ?? null, recorded, who.actor, who.via, r.uid ?? randomUUID(), who.agent, pu, iu, r.event_uid ?? null).changes;
}
const parkOwner = (db, uid) => db.prepare("select plan_uid from plan_parks where uid = ?").get(uid)?.plan_uid;
// keys of live stages referenced by a question (such a stage cannot be erased, only dropped)
// the uids inside item_uids are a JSON array (a text column): the JSON is read on the core side (there are few uids)
const questionKeys = (db, plan) => {
    const pu = planUid(db, plan);
    if (!pu) return [];
    const uids = [...new Set(db.prepare("select item_uids from questions where plan_uid = ?").all(pu).flatMap((r) => JSON.parse(r.item_uids || "[]")))];
    return uids.length ? db.prepare(`select distinct i.key from items i where i.removed_at is null and i.uid in (${uids.map(() => "?").join(", ")})`).all(...uids).map((r) => r.key) : [];
};
// fold: { plan: the plan's park entry | null, items: Map key (current) → park entry of a live stage, rows: the whole journal }
function buildParks(rows) {
    const out = { plan: null, items: new Map(), rows: [] };
    for (const r of rows) {
        out.rows.push(r);
        if (r.item_uid == null) out.plan = r.ev === "park" ? r : null;
        else if (r.gone) continue;
        else if (r.ev === "park") out.items.set(r.key, r);
        else out.items.delete(r.key);
    }
    return out;
}
function parksOf(s, plan) {
    return smemo(s.db, `pk|${plan}`, () => buildParks(parkRows(s.db, plan)));
}
// parked of several plans in a batch; g is the plan (removed before assembly, row fields as in parkRows)
function warmParks(db, names) {
    const c = scache(db); if (!c) return;
    const miss = [...new Set(names)].filter((n) => !c.has(`pk|${n}`)); if (!miss.length) return;
    const ph = miss.map(() => "?").join(", ");
    const m = new Map();
    for (const { g, ...r } of db.prepare(`select r.*, case when r.item_uid is null then null else ${ITEM_KEY("i", "r.key")} end key, i.removed_at gone, p.name g
        from plan_parks r left join items i on i.uid = r.item_uid join plans p on p.uid = r.plan_uid where p.name in (${ph}) and r.id > 0 order by p.name, r.id`).all(...miss)) (m.get(g) ?? m.set(g, []).get(g)).push(r);
    for (const n of miss) c.set(`pk|${n}`, buildParks(m.get(n) ?? []));
}
// parked stages: an unstarted (status plan) stage of a parked plan ("plan"), one parked itself ("self") or one waiting for a parked stage ("chain").
// A started, deployed or done stage does not lose its dates: its dates are facts
// X is the plan network (crossNet): a parked cross-plan target also makes an unstarted stage "parked by chain"
function unscheduledOf(lp, st, pk, X = null) {
    const out = new Map();
    if (!pk.plan && !pk.items.size && !X) return out;
    const items = new Map(lp.items.map((i) => [i.key, i])), seen = new Set();
    const un = (k) => {
        if (seen.has(k)) return out.has(k);
        seen.add(k);
        const i = items.get(k);
        // a stage not yet started, or a started one parked itself (park-started): its start stays a fact, it has no dates while parked
        const sk = st.get(k)?.status;
        if (!i || !(sk === "plan" || (sk === "progress" && pk.items.has(k)))) return false;
        const kind = pk.plan ? "plan" : pk.items.has(k) ? "self" : (i.waits ?? []).map((w) => (isCross(w) ? !!X?.un(w) : un(w))).some(Boolean) ? "chain" : null;
        if (kind) out.set(k, kind);
        return !!kind;
    };
    for (const k of items.keys()) un(k);
    return out;
}
// "≈ N working days, if started": a stage's place in the chain without a calendar: from (how much comes before it by parked dependencies) and len (the estimate
// with shift fixes); the total is max(from + len). A parked cross-plan target has its place in its own chain (X.pos)
function chainOf(lp, st, un, X = null) {
    const items = new Map(lp.items.map((i) => [i.key, i])), pos = new Map();
    const at = (k) => {
        if (pos.has(k)) return pos.get(k);
        const i = items.get(k);
        let from = 0;
        for (const w of i.waits ?? []) {
            if (isCross(w)) { const p = X?.un(w) ? X.pos(w) : null; if (p) from = Math.max(from, p.from + p.len); continue; }
            if (un.has(w)) { const p = at(w); from = Math.max(from, p.from + p.len); }
        }
        const r = { from, len: durOf(i, st.get(k)) };
        pos.set(k, r);
        return r;
    };
    for (const k of un.keys()) at(k);
    return pos;
}
const estimateOf = (rs) => rs.reduce((n, r) => (r.pos ? Math.max(n, r.pos.from + r.pos.len) : n), 0) || null;
// a journal entry in a view: date, reason, author
const parkInfo = (A, r) => ({ at: r.at, why: r.why ?? undefined, ...A.of(r) });
// park / unpark events of a stage for the journal in the panel (as events: at, ev, why, uid, author)
const parkEventsOf = (A, pk, key) => pk.rows.filter((r) => r.key === key && r.item_uid != null && !r.gone).map((r) => ({ at: r.at, ev: r.ev, ...(r.why ? { why: r.why } : {}), uid: r.uid, ...A.of(r) }));

// ── questions: a question is a journal entity, an answer is an entry, "waits for a decision" is derived from open questions ─────────────────
// A question (questions): uid; the number in the plan n gives the address <plan>/Q-<n>, it runs through the plan and is not reused (the journal is not erased); the plan (required);
// stages 0..n are item_uids (JSON of stage uids), item_keys a snapshot of the keys at write time; text, options (JSON of strings), recommendation, cost
// of waiting; the addressee is to_uid (a person by uid) and the snapshot to_key; to_key = OWNER_TO means "the plan owner" (a local base without people, a plan without
// a human owner): stored explicitly; the author is actor_user_id / via / actor_agent; at is the day (plan time zone), recorded_at the write time; event_uid is
// the review event from which the migration created the question (the event journal is not rewritten). The continuation is question_events: answer (text,
// option is the option number from 1), drop (text: why withdrawn), redirect (new addressee to_uid / to_key, text: why; reopen = 1 means not a
// redirect but a reopen: the addressee is the current one, text: why). The state is a fold by id (qFold): open → answered | dropped; an answer to
// an answered one is a new answer (the current one is the last, the former ones are visible); reopening an answered or dropped one makes it open again. Order is one
// write transaction (locked). The addressee is the last real redirect, otherwise the question's addressee. Both tables are append-only
// (triggers), like the other journals
export const OWNER_TO = "~owner";
// the question number in an address: Q-<n> (address <plan>/Q-<n>); a stage key of this form is not created anew (newKey), so an address cannot be mistaken for a stage
export const QUESTION_RE = /^Q-([1-9]\d{0,8})$/;
export const Q_TEXT_MAX = 4000, Q_OPTIONS_MAX = 20;
// question parts: 1…Q_PARTS_MAX parts; a part has a title ≤ Q_TITLE_MAX, options (label ≤ Q_LABEL_MAX, description ≤
// Q_OPT_DESC_MAX) and a recommendation (option numbers and/or text)
export const Q_PARTS_MAX = 10, Q_TITLE_MAX = 60, Q_LABEL_MAX = 200, Q_OPT_DESC_MAX = 1000;
export const QUESTION_STATES = new Set(["open", "answered", "dropped"]);
const QUESTION_EVENTS = new Set(["answer", "drop", "redirect"]);
// questions the migration creates from hanging reviews (HANGING_REVIEWS): the addressee is the plan owner (a person of this base with their account, otherwise
// "the plan owner"), the text is the event's why, the day, write time and author are the event's, event_uid is its uid. Journals are not touched: the check is the row count
// of each table (questions: exactly the created ones) and of the guarding triggers; a mismatch means rollback of the whole migration
function fillQuestions(db, planUid = null) {
    const rows = db.prepare(`${HANGING_REVIEWS}${planUid ? " and e.plan_uid = ?" : ""} order by e.id`).all(...(planUid ? [planUid] : []));
    if (!rows.length) return;
    const before = census(db);
    if (triggerCount(db) !== TRIGGERS.length) throw new Error(`question migration: before start there are ${triggerCount(db)} guarding triggers, expected ${TRIGGERS.length} — the base is untouched`);
    for (const r of rows) {
        const n = db.prepare("select coalesce(max(n), 0) + 1 n from questions where plan_uid = ?").get(r.plan_uid).n;
        const to = r.owner_user_id != null ? db.prepare("select uid, key from people where account_id = ? and kind = 'human'").get(String(r.owner_user_id)) : null;
        db.prepare(`insert into questions (uid, plan, plan_uid, n, item_uids, item_keys, text, to_uid, to_key, at, recorded_at, actor_user_id, via, actor_agent, event_uid)
            values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), r.plan, r.plan_uid, n, JSON.stringify([r.item_uid]), JSON.stringify([r.key]), qCap(r.why ?? ""),
            to?.uid ?? null, to?.key ?? OWNER_TO, r.at, r.recorded_at, r.actor_user_id, r.via, r.actor_agent, r.uid);
    }
    const after = census(db), diff = COUNTED.filter((t) => after[t] !== before[t] + (t === "questions" ? rows.length : 0));
    if (diff.length || triggerCount(db) !== TRIGGERS.length) throw new Error(`question migration: the check did not match (tables: ${diff.join(", ") || "—"}; triggers ${triggerCount(db)} of ${TRIGGERS.length}) — rolled back, the base is untouched`);
}
// a question's text from a review is no longer than a transfer accepts (Q_TEXT_MAX); the full one is in the event the question references (event_uid)
const qCap = (x) => (x.length > Q_TEXT_MAX ? `${x.slice(0, Q_TEXT_MAX - 1)}…` : x);
// fold of a question's continuation (entries by id): state, end is the last answer or drop entry after the boundary (open without answers: null),
// routes are real redirects, past are former closings and reopens ({ kind: answer | drop | reopen, e }) in write order,
// answers is the current answer per part (n → { n, options, text?, e }): the last answer entry after the boundary (asking the question or the last
// reopen) where the part is named; a legacy entry without parts is an answer to part 1. An answer comes from open or answered (then it is a change),
// a drop from open, a reopen from answered or dropped (qStep); an entry out of order (an old transfer could bring it) does not change
// the state. State: dropped as before; answered when every part has a current answer; otherwise open (a partial answer does not close the question)
const isReopen = (e) => e.ev === "redirect" && !!e.reopen;
const qStep = (state, e) => (isReopen(e) ? (state !== "open" ? "open" : null) : e.ev === "answer" ? (state !== "dropped" ? "answered" : null) : e.ev === "drop" ? (state === "open" ? "dropped" : null) : state);
function qFold(evs, parts = null) {
    const total = parts?.length ?? 1;
    let state = "open", end = null;
    const routes = [], past = [], answers = new Map();
    const complete = () => { for (let n = 1; n <= total; n++) if (!answers.has(n)) return false; return true; };
    for (const e of evs) {
        const next = qStep(state, e);
        if (next == null) continue;
        if (e.ev === "redirect" && !isReopen(e)) { routes.push(e); continue; }
        if (end) past.push({ kind: end.ev, e: end });
        if (isReopen(e)) { past.push({ kind: "reopen", e }); end = null; answers.clear(); state = "open"; continue; }
        if (e.ev === "answer") for (const a of qAnswerParts(e)) if (Number.isInteger(a.n) && a.n >= 1 && a.n <= total) answers.set(a.n, { n: a.n, options: a.options ?? [], ...(a.text != null ? { text: a.text } : {}), e });
        end = e;
        state = e.ev === "drop" ? "dropped" : e.ev === "answer" && complete() ? "answered" : "open";
    }
    return { state, end, routes, past, answers };
}
const parseList = (x) => { try { const v = JSON.parse(x ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
// a question's parts from the row: the JSON column parts (new ones) or a question of the old form: one part with the question text, string options and
// a text recommendation. A part is { title?, text, options?: [{ label, description? }], multi?, rec?: { options?: [number], text? } }
function qPartsOf(row) {
    const ps = parseList(row.parts);
    if (ps.length) return ps.map((p) => ({ ...p, options: Array.isArray(p.options) ? p.options : [] }));
    return [{ text: row.text, options: parseList(row.options).map((label) => ({ label })), multi: false, ...(row.rec ? { rec: { text: row.rec } } : {}) }];
}
// an entry's answers by part: parts ({ n, options?: [number], text? }) or an old answer entry: an answer to part 1 (option is the option, text the text)
const qAnswerParts = (e) => {
    const list = parseList(e.parts);
    if (list.length) return list;
    return e.ev === "answer" ? [{ n: 1, ...(e.option != null ? { options: [e.option] } : {}), ...(e.text != null ? { text: e.text } : {}) }] : [];
};
// the reason of an open question for "Hanging" and the report: for a question with parts, the title (or the start of the text) of the first unanswered part
// and "answered k of n"; for a one-part question, the question text, as before
const qOpenWhy = (q) => {
    if (!(q.total > 1) || !q.parts?.length) return q.text;
    const i = q.parts.findIndex((_, k) => !q.answers?.has(k + 1));
    const p = q.parts[i < 0 ? 0 : i];
    return `${p.title ?? p.text.slice(0, 80)} · answered ${q.answered} of ${q.total}`;
};
// check of a question's parts (ask and transfer): 1…Q_PARTS_MAX; a refusal names the part number. Returns normalized parts for the write
function qCheckParts(parts, what) {
    const bad = (m) => fail("invalid", `${what}: ${m}`);
    if (!Array.isArray(parts) || !parts.length || parts.length > Q_PARTS_MAX) bad(`parts: 1…${Q_PARTS_MAX}`);
    return parts.map((p, i) => {
        const at = `part ${i + 1}`;
        if (!isObj(p)) bad(`${at}: { text, title?, options?, multi?, rec? }`);
        if (!isStr(p.text) || !p.text.trim() || p.text.length > Q_TEXT_MAX) bad(`${at}: text 1…${Q_TEXT_MAX} characters`);
        if (p.title != null && (!isStr(p.title) || !p.title.trim() || p.title.length > Q_TITLE_MAX)) bad(`${at}: title 1…${Q_TITLE_MAX} characters`);
        if (p.multi != null && typeof p.multi !== "boolean") bad(`${at}: multi is true/false`);
        let options = [];
        if (p.options != null) {
            if (!Array.isArray(p.options) || p.options.length > Q_OPTIONS_MAX) bad(`${at}: options: up to ${Q_OPTIONS_MAX}`);
            options = p.options.map((o, j) => {
                if (!isObj(o) || !isStr(o.label) || !o.label.trim() || o.label.length > Q_LABEL_MAX) bad(`${at}: option ${j + 1} — { label 1…${Q_LABEL_MAX}, description? }`);
                if (o.description != null && (!isStr(o.description) || !o.description.trim() || o.description.length > Q_OPT_DESC_MAX)) bad(`${at}: option ${j + 1}: description 1…${Q_OPT_DESC_MAX} characters`);
                return { label: o.label, ...(o.description != null ? { description: o.description } : {}) };
            });
            if (new Set(options.map((o) => o.label)).size !== options.length) bad(`${at}: option labels repeat`);
        }
        let rec = null;
        if (p.rec != null) {
            if (!isObj(p.rec)) bad(`${at}: recommendation is { options?: [number], text? }`);
            const ro = p.rec.options;
            if (ro != null) {
                if (!Array.isArray(ro) || !ro.length || !ro.every((x) => Number.isInteger(x) && x >= 1 && x <= options.length)) bad(`${at}: recommendation: option numbers 1…${options.length}`);
                if (ro.length > 1 && !p.multi) bad(`${at}: several recommendations without multi`);
                if (new Set(ro).size !== ro.length) bad(`${at}: recommendation numbers repeat`);
            }
            if (p.rec.text != null && (!isStr(p.rec.text) || !p.rec.text.trim() || p.rec.text.length > Q_TEXT_MAX)) bad(`${at}: recommendation text 1…${Q_TEXT_MAX} characters`);
            if (ro == null && p.rec.text == null) bad(`${at}: recommendation is empty — { options?: [number], text? }`);
            rec = { ...(ro != null ? { options: [...ro] } : {}), ...(p.rec.text != null ? { text: p.rec.text } : {}) };
        }
        return { text: p.text, ...(p.title != null ? { title: p.title } : {}), ...(options.length ? { options } : {}), ...(p.multi ? { multi: true } : {}), ...(rec ? { rec } : {}) };
    });
}
// a question with one part and no new properties (title, option descriptions, multi, numbers in the recommendation) is written in the old form:
// text / options / rec, parts = null, and old code reads it as before. The question text is the part's text (in the old form they are the same)
// a question context different from the part's text does not fit the old form (it has one text), so then parts are used rather than losing the context
const qOldForm = (parts, text) => {
    if (parts.length !== 1) return null;
    const p = parts[0];
    if (p.text !== text || p.title != null || p.multi || p.rec?.options || (p.options ?? []).some((o) => o.description != null)) return null;
    return { text: p.text, options: (p.options ?? []).map((o) => o.label), rec: p.rec?.text ?? null };
};
// the plans' questions (uid) with the state as of asOf (a day in the plan time zone, null means now): entries after asOf are not visible. Stages are current addresses by uid (a removed one has
// its last key, removed), the addressee is a person of this base by uid ({ key, name, uid }), "the plan owner" ({ owner: true }) or a key snapshot of
// a person of another base ({ key, unknown: true }: a mirror, a transfer without such a person)
// a plan's raw questions (without asOf) are a unit of the readScope cache; the rows are the same as in the single query below
function qRaw(db, uid) {
    return smemo(db, `qr|${uid}`, () => ({
        qs: db.prepare(`select q.*, p.name pname, p.owner_user_id powner from questions q join plans p on p.uid = q.plan_uid where q.plan_uid = ? order by q.n`).all(uid),
        evs: db.prepare("select * from question_events where plan_uid = ? order by id").all(uid),
    }));
}
function questionsRaw(db, pus, asOf = null) {
    const ph = pus.map(() => "?").join(", "), dayArg = asOf ? [asOf] : [];
    return {
        qs: db.prepare(`select q.*, p.name pname, p.owner_user_id powner from questions q join plans p on p.uid = q.plan_uid where q.plan_uid in (${ph})${asOf ? " and q.at <= ?" : ""} order by q.plan_uid, q.n`).all(...pus, ...dayArg),
        evs: db.prepare(`select * from question_events where plan_uid in (${ph})${asOf ? " and at <= ?" : ""} order by id`).all(...pus, ...dayArg),
    };
}
// a stage by uid for a question view, through the readScope cache; misses in one query, missing ones are warmed as null
function itemsOf(db, uids) {
    const c = scache(db);
    const out = new Map(), miss = [];
    for (const u of uids) { const k = `ir|${u}`; if (c && c.has(k)) { const r = c.get(k); if (r) out.set(u, r); } else if (!miss.includes(u)) miss.push(u); }
    if (miss.length) {
        const found = new Map(db.prepare(`select uid, plan, key, removed_at, removed_key, title, who_uid, who from items where uid in (${miss.map(() => "?").join(", ")})`).all(...miss).map((r) => [r.uid, r]));
        for (const u of miss) { const r = found.get(u) ?? null; if (c) c.set(`ir|${u}`, r); if (r) out.set(u, r); }
    }
    return out;
}
const warmItems = (db, uids) => { if (scache(db)) itemsOf(db, [...new Set(uids)]); };
function warmQuestions(db, uids) {
    const c = scache(db); if (!c) return;
    const miss = [...new Set(uids.filter(Boolean))].filter((u) => !c.has(`qr|${u}`)); if (!miss.length) return;
    const { qs, evs } = questionsRaw(db, miss);
    const qm = new Map(), em = new Map();
    for (const q of qs) (qm.get(q.plan_uid) ?? qm.set(q.plan_uid, []).get(q.plan_uid)).push(q);
    for (const e of evs) (em.get(e.plan_uid) ?? em.set(e.plan_uid, []).get(e.plan_uid)).push(e);
    for (const u of miss) c.set(`qr|${u}`, { qs: qm.get(u) ?? [], evs: em.get(u) ?? [] });
    warmItems(db, qs.flatMap((q) => parseList(q.item_uids)));
}
// the people directory in one set of rows per scope (peopleRows) and the former addresses in one (aliasesRows): the pplMap/pplByKey indexes
// are derived from them, so entry authors, "agent keys" and a stage's agent do not call the base once per call site
// color/sort are here too: peopleList builds its list from the same rows (one query per view instead of two)
// and with it — folded into the same statement — whether an account ever acted as a bot (bot_leads, 008): the views are counted against a
// query budget, so a store without bots must not pay a second query for the lead journal. The flag is kept apart, the rows keep their shape
const ANY_BOT = new WeakMap(); // db → boolean, set whenever peopleRows runs in the current scope
const peopleRows = (db) => smemo(db, "prows", () => {
    const rows = db.prepare(`select key, name, kind, owner_key, account_id, uid, color, sort,
        (select b.bot_user_id from bot_leads b where b.bot_user_id = people.account_id limit 1) as bot_of from people order by sort`).all();
    ANY_BOT.set(db, rows.some((r) => r.bot_of != null));
    return rows.map(({ bot_of, ...r }) => r);
});
const pplByKey = (db) => smemo(db, "pky", () => new Map(peopleRows(db).map((p) => [p.key, p])));
const aliasesRows = (db) => smemo(db, "alrw", () => db.prepare(`select slug, uid from names where kind = 'person' and place = 'local' and current = 0 and until is null order by seen_at, seq`).all());
const pplMap = (db) => smemo(db, "pplm", () => new Map(peopleRows(db).map((p) => [p.uid, p])));
// warmItems above; build is the common tail of the single and the batch paths: the same rows → the same output
function questionsOf(db, planUids, { asOf = null } = {}) {
    const pus = [...new Set(planUids.filter(Boolean))];
    if (!pus.length) return [];
    let qs, evs;
    if (asOf || !scache(db)) ({ qs, evs } = questionsRaw(db, pus, asOf));
    else {
        const parts = pus.map((u) => qRaw(db, u));
        qs = parts.flatMap((p) => p.qs).sort((a, b) => (a.plan_uid < b.plan_uid ? -1 : a.plan_uid > b.plan_uid ? 1 : a.n - b.n));
        evs = parts.flatMap((p) => p.evs).sort((a, b) => a.id - b.id);
    }
    if (!qs.length) return [];
    const byQ = new Map();
    for (const e of evs) (byQ.get(e.question_uid) ?? byQ.set(e.question_uid, []).get(e.question_uid)).push(e);
    const iu = [...new Set(qs.flatMap((q) => parseList(q.item_uids)))];
    const items = itemsOf(db, iu);
    const ppl = pplMap(db);
    const toOf = (uid, key) => {
        if (uid && ppl.has(uid)) { const p = ppl.get(uid); return { key: p.key, name: p.name, uid, account: p.account_id ?? null }; }
        if (!key || key === OWNER_TO) return { owner: true, key: null, name: "plan owner" };
        return { key, name: key, unknown: true };
    };
    return qs.map((q) => {
        const ev = byQ.get(q.uid) ?? [];
        const parts = qPartsOf(q), f = qFold(ev, parts), routes = f.routes.map((e) => ({ ...e, toLabel: toOf(e.to_uid, e.to_key) })), end = f.end, last = routes.at(-1);
        const keys = parseList(q.item_keys);
        // old question fields, for old clients and an answer without parts: for a one-part question the options and recommendation come from the part
        // (it could be written to parts because of a title, a description or multi); a multi-part one has no options
        const one = parts.length === 1 ? parts[0] : null, ro = one?.rec?.options;
        const options = parseList(q.options).length ? parseList(q.options) : one ? (one.options ?? []).map((o) => o.label) : [];
        const rec = q.rec ?? (one?.rec ? one.rec.text ?? (ro?.length === 1 ? one.options?.[ro[0] - 1]?.label ?? null : null) : null);
        return { uid: q.uid, id: `${q.pname}/Q-${q.n}`, n: q.n, plan: q.pname, planUid: q.plan_uid, ownerId: q.powner ?? null, text: q.text, options,
            rec, cost: q.cost ?? null, at: q.at, recorded_at: q.recorded_at, author: { actor_user_id: q.actor_user_id, via: q.via, actor_agent: q.actor_agent },
            event_uid: q.event_uid ?? null, firstTo: toOf(q.to_uid, q.to_key), to: last ? last.toLabel : toOf(q.to_uid, q.to_key), events: ev,
            items: parseList(q.item_uids).map((u, k) => { const r = items.get(u); return r ? { uid: u, key: r.removed_at ? r.removed_key : r.key, title: r.title || null, live: !r.removed_at, plan: r.plan } : { uid: u, key: keys[k] ?? u, title: null, live: false }; }),
            routes, end, past: f.past, state: f.state, parts, answers: f.answers, answered: f.answers.size, total: parts.length,
            raw: { to_uid: q.to_uid, to_key: q.to_key, item_uids: parseList(q.item_uids) } };
    });
}
// open questions of a plan's live stages: the stage's current key → [question…] in number order (fold: "waits for a decision")
function openByKey(db, name, { asOf = null } = {}) {
    return smemo(db, `ok|${name}|${asOf ?? ""}`, () => {
        const out = new Map();
        for (const q of questionsOf(db, [planUid(db, name)], { asOf })) if (q.state === "open") for (const i of q.items) if (i.live && i.plan === name) (out.get(i.key) ?? out.set(i.key, []).get(i.key)).push(q);
        return out;
    });
}
// the addressee's account, for rights (authz.mjs): a person means their account; "the plan owner" means the plan owner's account
const toAccount = (q) => (q.to.owner ? q.ownerId ?? null : q.to.account ?? null);
const questionRights = (q) => ({ to: toAccount(q), askedBy: q.author.actor_user_id ?? null });
// addressee by address: a person (key, former key, uuid) of this base, not an agent; "owner" (OWNER_TO, owner) means the plan owner
function questionTo(s, addr) {
    if (addr === OWNER_TO || addr === "owner") return { uid: null, key: OWNER_TO };
    const k = typeof addr === "string" && addr ? resolvePerson(s, addr) : null;
    const p = k ? s.db.prepare("select uid, key, kind from people where key = ?").get(k) : null;
    if (!p) fail("not_found", `no person ${String(addr).slice(0, 64)} (aiplan people; the plan owner is --to owner)`);
    if (p.kind !== "human") fail("invalid", `addressee ${p.key} is an agent: a question is addressed to a person (the agent's owner is ${s.db.prepare("select owner_key from people where key = ?").get(p.key)?.owner_key ?? "their person"})`);
    return { uid: p.uid, key: p.key };
}
// default addressee: if an agent asks, its owner (the account it writes under; locally without an account, the owner of the
// plan / base); if a person asks, the plan owner (a person of this base with the owner's account; for a plan without an owner or without such a person,
// "the plan owner")
function defaultTo(s, ctx, name) {
    const agent = ctx.via === "agent" || ctx.agent != null;
    const byAccount = (id) => (id == null ? null : s.db.prepare("select uid, key from people where account_id = ? and kind = 'human'").get(String(id)) ?? null);
    const p = agent ? byAccount(ctx.actor?.id) : byAccount(planRow(s, name)?.owner_user_id);
    return p ? { uid: p.uid, key: p.key } : { uid: null, key: OWNER_TO };
}
function insertQuestion(db, plan, q, who, { recordedAt = new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    return db.prepare(`insert into questions (uid, plan, plan_uid, n, item_uids, item_keys, text, options, rec, cost, to_uid, to_key, at, recorded_at, actor_user_id, via, actor_agent, event_uid, parts)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`).run(q.uid ?? randomUUID(), plan, pu, q.n, JSON.stringify(q.item_uids ?? []), JSON.stringify(q.item_keys ?? []), q.text,
        q.options?.length ? JSON.stringify(q.options) : null, q.rec ?? null, q.cost ?? null, q.to_uid ?? null, q.to_key ?? OWNER_TO, q.at, recordedAt, who.actor, who.via, who.agent, q.event_uid ?? null,
        q.parts?.length ? JSON.stringify(q.parts) : null).changes;
}
function insertQEvent(db, plan, e, who, { recordedAt = new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    return db.prepare(`insert into question_events (uid, question_uid, plan, plan_uid, ev, text, option, to_uid, to_key, at, recorded_at, actor_user_id, via, actor_agent, reopen, parts)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`).run(e.uid ?? randomUUID(), e.question_uid, plan, pu, e.ev, e.text ?? null, e.option ?? null, e.to_uid ?? null, e.to_key ?? null, e.at, recordedAt, who.actor, who.via, who.agent, e.reopen ? 1 : null,
        e.parts?.length ? JSON.stringify(e.parts) : null).changes;
}
// a plan's question by address: Q-<n>, <n> or the uuid of a question of this plan; otherwise not_found
function needQuestion(s, name, ref) {
    const r = String(ref ?? "");
    const m = QUESTION_RE.exec(r) ?? (/^[1-9]\d{0,8}$/.test(r) ? [r, r] : null);
    const all = questionsOf(s.db, [planUid(s.db, name)]);
    const q = m ? all.find((x) => x.n === Number(m[1])) : UUID_RE.test(r) ? all.find((x) => x.uid === r.toLowerCase()) : null;
    if (!q) fail("not_found", `no question ${name}/${r.slice(0, 40)} (aiplan questions --plan ${name})`);
    return q;
}
const STATE_LABEL = { open: "open", answered: "answered", dropped: "dropped" };
// ── questions in a transfer (export, publish, import, sync / mirror): questions and question_events have the same fields as in the base; stages by current
// keys (items) and uid (item_uids), the addressee is a person's key (to; each base has its own people, linked by key) or OWNER_TO;
// sync adds the write time and the author, the cursor is the entries' ids (q, a)
const curItemKey = (db, u) => db.prepare("select case when removed_at is null then key else removed_key end k from items where uid = ?").get(u)?.k ?? null;
const curPersonKey = (db, uid, key) => (uid ? db.prepare("select key from people where uid = ?").get(uid)?.key : null) ?? key ?? OWNER_TO;
function exportQuestions(db, name, { authors = false, after = null } = {}) {
    const pu = planUid(db, name), who = (r) => (authors ? { actor_user_id: r.actor_user_id, via: r.via, actor_agent: r.actor_agent } : {}), rec = (r) => (after ? { recorded_at: r.recorded_at } : {});
    const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
    const questions = db.prepare("select * from questions where plan_uid = ? and id > ? order by id").all(pu, after?.q ?? 0).map((q) => {
        const iu = parseList(q.item_uids), ik = parseList(q.item_keys);
        return clean({ uid: q.uid, n: q.n, at: q.at, text: q.text, ...(parseList(q.options).length ? { options: parseList(q.options) } : {}), ...(parseList(q.parts).length ? { parts: parseList(q.parts) } : {}), rec: q.rec, cost: q.cost,
            items: iu.map((u, k) => curItemKey(db, u) ?? ik[k] ?? u), item_uids: iu, to: curPersonKey(db, q.to_uid, q.to_key), event_uid: q.event_uid, ...(after ? { id: q.id } : {}), ...who(q), ...rec(q) });
    });
    const question_events = db.prepare("select * from question_events where plan_uid = ? and id > ? order by id").all(pu, after?.a ?? 0).map((e) => clean({ uid: e.uid, question_uid: e.question_uid, ev: e.ev, at: e.at, text: e.text,
        option: e.option, ...(parseList(e.parts).length ? { parts: parseList(e.parts) } : {}), ...(e.ev === "redirect" ? { to: curPersonKey(db, e.to_uid, e.to_key) } : {}), ...(e.reopen ? { reopen: true } : {}), ...(after ? { id: e.id } : {}), ...who(e), ...rec(e) }));
    return { questions, question_events };
}
// shape of questions in the input (import, publish): a stage by uid, then by key among the input's stages (and removed ones); the number is an integer ≥ 1, once
// in the body; a continuation belongs to a question of this body (have: uids of questions the plan already has in the base, a repeated publish), in fold order
// (qStep: an answer to an open or answered one; a drop of an open one; a reopen of an answered or dropped one; reopen only on redirect)
function questionsShape(qs, qe, src, have = new Set()) {
    const bad = (m) => fail("invalid", `questions: ${m}`);
    if (!Array.isArray(qs) || !Array.isArray(qe)) bad("questions, question_events are arrays");
    const inc = incomingItems(src), ns = new Set(), us = new Set(), np = new Map();
    for (const q of qs) {
        if (!isObj(q) || !Number.isInteger(q.n) || q.n < 1 || !isDate(q.at) || !isStr(q.text) || q.text.length > Q_TEXT_MAX || !optStr(q.uid) || !optStr(q.rec) || !optStr(q.cost) || !optStr(q.to) || !optStr(q.event_uid))
            bad("a question is { n, at, text, items?, item_uids?, options?, parts?, rec?, cost?, to?, uid?, event_uid? }");
        if (ns.has(q.n)) bad(`number Q-${q.n} repeats`);
        ns.add(q.n); if (q.uid) us.add(q.uid);
        if (q.options !== undefined && (!Array.isArray(q.options) || q.options.length > Q_OPTIONS_MAX || !q.options.every(isStr))) bad(`Q-${q.n}: options: up to ${Q_OPTIONS_MAX} strings`);
        // question parts (questions.parts): the same shape as in ask; an old question has none, which means one part
        if (q.parts !== undefined) { const parts = qCheckParts(q.parts, `Q-${q.n}`); if (q.uid) np.set(q.uid, parts.length); }
        if (q.items !== undefined && (!Array.isArray(q.items) || !q.items.every(isStr))) bad(`Q-${q.n}: items are stage keys`);
        if (q.item_uids !== undefined && (!Array.isArray(q.item_uids) || !q.item_uids.every(isStr))) bad(`Q-${q.n}: item_uids are stage uids`);
        for (const [k, key] of (q.items ?? []).entries()) if (!inc.ref(q.item_uids?.[k], key)) bad(`Q-${q.n}: no stage ${key}`);
    }
    const state = new Map();
    for (const e of qe) {
        if (!isObj(e) || !isStr(e.question_uid) || !QUESTION_EVENTS.has(e.ev) || !isDate(e.at) || !optStr(e.uid) || !optStr(e.text) || !optStr(e.to) || (e.option != null && !(Number.isInteger(e.option) && e.option >= 1))
            || (e.parts !== undefined && !Array.isArray(e.parts))
            || (e.reopen !== undefined && (typeof e.reopen !== "boolean" || (e.reopen && e.ev !== "redirect"))))
            bad("a continuation is { question_uid, ev: answer|drop|redirect, at, text?, option?, parts? (on answer), to?, reopen? (on redirect), uid? }");
        if (!us.has(e.question_uid) && !have.has(e.question_uid)) bad(`continuation ${String(e.uid ?? "").slice(0, 40)}: no question ${e.question_uid.slice(0, 40)} in the body`);
        // order is checked for questions of the body (for a question already in the base, by the write check, putQuestions)
        if (us.has(e.question_uid)) {
            const next = qStep(state.get(e.question_uid) ?? "open", e);
            if (next == null) bad(`question ${e.question_uid.slice(0, 40)}: ${isReopen(e) ? "only an answered or dropped one can be reopened" : e.ev === "answer" ? "an answer to a dropped one needs a reopen first" : "only an open one can be dropped"}`);
            state.set(e.question_uid, next);
        }
        // the entry's meaning: an answer is a text, an option or answers by part (the number from the body question's options), a drop has a reason,
        // a redirect says to whom. An answer by part: numbers within the parts of the body question
        const q = qs.find((x) => x.uid === e.question_uid);
        if (e.ev === "answer" && e.parts !== undefined) qCheckAnswerParts(e.parts, q ? np.get(q.uid) ?? 1 : null, "answer");
        else if (e.ev === "answer" && !isStr(e.text) && e.option == null) bad("an answer is text or option");
        // the option of an old entry is from the question's options; for a question with parts, option is an option number of part 1 (qCheckAnswerParts checks it)
        if (e.ev === "answer" && e.option != null && q && !np.has(q.uid) && e.parts === undefined && !(e.option <= (q.options ?? []).length)) bad(`answer: option ${e.option} — no such option`);
        if (e.ev === "drop" && !isStr(e.text)) bad("a drop needs a reason (text)");
        if (e.ev === "redirect" && !isStr(e.to)) bad("a redirect needs a target (to)");
    }
}
// answers by part in a transfer's input: [{ n, options?: [number], text? }]: the part number within the question (total), a part has an option or a text
function qCheckAnswerParts(parts, total, what) {
    const bad = (m) => fail("invalid", `questions: ${what}: ${m}`);
    if (!Array.isArray(parts) || !parts.length || parts.length > Q_PARTS_MAX) bad(`answers: 1…${Q_PARTS_MAX} parts`);
    const ns = new Set();
    for (const a of parts) {
        if (!isObj(a) || !Number.isInteger(a.n) || a.n < 1 || (total != null && a.n > total)) bad(total != null ? `part: number 1…${total}` : "part: number ≥ 1");
        if (ns.has(a.n)) bad(`part ${a.n} is named twice`);
        ns.add(a.n);
        if (a.options !== undefined && (!Array.isArray(a.options) || !a.options.every((x) => Number.isInteger(x) && x >= 1))) bad(`part ${a.n}: options are option numbers`);
        if (a.text !== undefined && (!isStr(a.text) || !a.text.trim() || a.text.length > Q_TEXT_MAX)) bad(`part ${a.n}: text 1…${Q_TEXT_MAX} characters`);
        if (a.options === undefined && a.text === undefined) bad(`part ${a.n}: an option (options) or a text is needed`);
    }
}
// addressee from a transfer → { uid, key }: a person of this base with this key; otherwise a key snapshot without a uid; OWNER_TO means "the plan owner"
const transferTo = (db, key) => (!key || key === OWNER_TO ? { uid: null, key: OWNER_TO } : { uid: db.prepare("select uid from people where key = ? and kind = 'human'").get(key)?.uid ?? null, key });
// write a transfer's questions into plan name. item(uid, key) → the stage's uid in this base; who(r) is the entry's author; ignore means a repeat by uid is not an error (mirror);
// otherwise a uid taken in the base gets a fresh one (import of a copy into the same base), a number taken by another question of the plan is a refusal. evUid is the uid of the review event
// in this base. Returns the number of rows written
function putQuestions(s, name, { questions = [], question_events = [] }, who, { item, ignore = false, recorded = false, evUid = (u) => u, fresh = false, uidMap = null } = {}) {
    const db = s.db, pu = needPlanUid(db, name), map = new Map();
    let n = 0;
    for (const q of questions) {
        const taken = !fresh && q.uid && db.prepare("select plan_uid from questions where uid = ?").get(q.uid);
        if (taken && !ignore && taken.plan_uid === pu) { map.set(q.uid, q.uid); continue; } // a repeated publish: the plan already has it
        // the plan already has a question from the same review (the server itself converted an old client's review): it is the same question
        const same = !ignore && q.event_uid && db.prepare("select uid from questions where plan_uid = ? and event_uid = ?").get(pu, evUid(q.event_uid));
        if (same) { map.set(q.uid ?? same.uid, same.uid); continue; }
        // fresh is a copy into a draft: its own uids (an experiment, not a copy of facts), the continuation by correspondence
        const u = ignore ? q.uid : fresh || taken || !q.uid ? randomUUID() : q.uid;
        map.set(q.uid ?? u, u);
        const other = db.prepare("select uid from questions where plan_uid = ? and n = ?").get(pu, q.n);
        if (other && other.uid !== u) { if (ignore) continue; fail("conflict", `question ${name}/Q-${q.n} already exists in the plan (another question) — the number is taken`); }
        const iu = (q.items ?? []).map((k, j) => item(q.item_uids?.[j], k));
        if (iu.some((x) => !x)) { if (ignore) continue; fail("invalid", `question Q-${q.n}: the stage is not in the plan`); }
        const to = transferTo(db, q.to);
        n += insertQuestion(db, name, { uid: u, n: q.n, item_uids: iu, item_keys: (q.items ?? []).map((k, j) => curItemKey(db, iu[j]) ?? k), text: q.text, options: q.options ?? [], parts: q.parts ?? null, rec: q.rec ?? null, cost: q.cost ?? null,
            to_uid: to.uid, to_key: to.key, at: q.at, event_uid: q.event_uid ? evUid(q.event_uid) : null }, who(q), { ...(recorded && q.recorded_at ? { recordedAt: q.recorded_at } : {}), ignore });
    }
    for (const e of question_events) {
        const qu = map.get(e.question_uid) ?? e.question_uid;
        const q = db.prepare("select uid from questions where uid = ? and plan_uid = ?").get(qu, pu);
        if (!q) { if (ignore) continue; fail("invalid", `question continuation: no question ${String(e.question_uid).slice(0, 40)}`); }
        const taken = !fresh && e.uid && db.prepare("select plan_uid from question_events where uid = ?").get(e.uid);
        if (taken && !ignore && taken.plan_uid === pu) continue;
        const u = ignore ? e.uid : fresh || taken || !e.uid ? randomUUID() : e.uid;
        if (e.ev !== "redirect" || e.reopen) {
            const qrow = db.prepare("select text, options, rec, parts from questions where uid = ?").get(qu);
            const cur = qFold(db.prepare("select * from question_events where question_uid = ? and uid <> ? order by id").all(qu, u), qrow ? qPartsOf(qrow) : null).state;
            if (qStep(cur, e) == null) { if (ignore) continue; fail("conflict", `question ${qu}: ${STATE_LABEL[cur]} — ${isReopen(e) ? "nothing to reopen" : e.ev === "answer" ? "an answer to a dropped one needs a reopen first" : "only an open one can be dropped"}`); }
        }
        const to = e.ev === "redirect" ? transferTo(db, e.to) : { uid: null, key: null };
        n += insertQEvent(db, name, { uid: u, question_uid: qu, ev: e.ev, text: e.text ?? null, option: e.option ?? null, parts: e.parts ?? null, to_uid: to.uid, to_key: to.key, at: e.at, reopen: !!e.reopen }, who(e), { ...(recorded && e.recorded_at ? { recordedAt: e.recorded_at } : {}), ignore });
    }
    if (uidMap) for (const [k, v] of map) uidMap.set(k, v); // the caller may need the input uid → uid in this base map (promise targets)
    return n;
}
// addressee in views: { key, name } of a person, { owner: true, name: "plan owner" } or { key, unknown: true } (a person of another base)
const toView = (x) => (x.owner ? { key: null, name: x.name, owner: true } : { key: x.key, name: x.name, ...(x.unknown ? { unknown: true } : {}) });
// whether a question is addressed to ctx's account: a person means it is theirs; "the plan owner" means the account owns the plan. Locally without an account (the base owner) it is "the plan owner"
const toMe = (ctx, q) => (ctx.actor ? (q.to.owner ? q.ownerId != null && q.ownerId === ctx.actor.id : q.to.account != null && q.to.account === ctx.actor.id) : !!q.to.owner);
// a question for views and the CLI: texts, stages (current addresses), who asked, the addressee and the redirect history, the answer or drop, former answers,
// drops and reopens (past), can is what the account may do with it now (the plan is not closed and not a mirror, the right comes from authz): answer an open one,
// change the answer of an answered one (both are answer), redirect and drop an open one, reopen an answered or dropped one
const Q_CAN = { answer: ["open", "answered"], redirect: ["open"], "drop-question": ["open"], "reopen-question": ["answered", "dropped"] };
function qView(s, ctx, A, q, { titles = null } = {}) {
    const row = planRow(s, q.plan);
    const writable = !!row && !row.mirror_of && !closedOf(s, q.plan);
    const can = (cmd) => writable && Q_CAN[cmd].includes(q.state) && !authorize(ctx.actor, cmd, row, questionRights(q));
    const ptitle = titles?.get(q.plan) ?? planTitle(s.db, q.plan) ?? q.plan;
    return { id: q.id, plan: q.plan, planTitle: ptitle, planUid: q.planUid, n: q.n, uid: q.uid, state: q.state, text: q.text, options: q.options, parts: qPartsView(q, A), answered: q.answered, total: q.total,
        ...(q.rec ? { rec: q.rec } : {}), ...(q.cost ? { cost: q.cost } : {}), at: q.at, recordedAt: q.recorded_at,
        items: q.items.map((i) => ({ id: `${i.plan ?? q.plan}/${i.key}`, key: i.key, title: i.title, uid: i.uid, ...(i.live ? {} : { removed: true }) })),
        asker: A.of(q.author), to: toView(q.to), mine: toMe(ctx, q),
        routes: q.routes.map((e) => ({ at: e.at, to: toView(e.toLabel), ...(e.text ? { why: e.text } : {}), ...A.of(e) })),
        ...(q.end?.ev === "answer" ? { answer: { text: q.end.text, ...(q.end.option != null ? { option: q.end.option } : {}), at: q.end.at, uid: q.end.uid, ...A.of(q.end) } } : {}),
        ...(q.end?.ev === "drop" ? { dropped: { why: q.end.text, at: q.end.at, ...A.of(q.end) } } : {}),
        ...(q.past.length ? { past: q.past.map(({ kind, e }) => ({ kind, at: e.at, ...(kind === "answer" ? { text: e.text, ...(e.option != null ? { option: e.option } : {}) } : e.text ? { why: e.text } : {}), ...A.of(e) })) } : {}),
        ...(q.event_uid ? { migrated: true } : {}), can: { answer: can("answer"), redirect: can("redirect"), drop: can("drop-question"), reopen: can("reopen-question") } };
}
// question parts in views: n from 1, the title (if any), the text (in the old form, the question text), options { label, description? }, multi,
// the recommendation and the part's current answer ({ options: [number], text?, at, uid, author }): the last answer entry after the boundary where the part is named
const qPartsView = (q, A = null) => q.parts.map((p, i) => {
    const n = i + 1, a = q.answers.get(n);
    return { n, ...(p.title ? { title: p.title } : {}), text: p.text ?? q.text, options: (p.options ?? []).map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })),
        multi: !!p.multi, ...(p.rec ? { rec: p.rec } : {}),
        ...(a ? { answer: { options: a.options ?? [], ...(a.text != null ? { text: a.text } : {}), at: a.e.at, uid: a.e.uid, ...(A ? { author: A.of(a.e) } : {}) } } : {}) };
});
// brief, on a stage (Gantt, panel, show): number, state, text, addressee, parts and "answered k of n"
const qBrief = (q, A = null) => ({ id: q.id, n: q.n, state: q.state, text: q.text, at: q.at, to: toView(q.to), ...(q.options.length ? { options: q.options } : {}),
    parts: qPartsView(q, A), answered: q.answered, total: q.total });
// question entries in a stage's journal (panel, show, Gantt): asked (except one created by the migration from a review: the journal already has the review event),
// answer, changed answer, drop, reopen, redirect: { at, ev: ask | answer | reanswer | unask | reopen | redirect, why: "Q-<n>: text",
// uid, author }; an entry out of order (qStep) is not in the journal
function qJournal(A, qs) {
    const out = [];
    for (const q of qs) {
        const tag = `Q-${q.n}`;
        if (!q.event_uid) out.push({ at: q.at, ev: "ask", why: `${tag}: ${q.text}`, uid: q.uid, ...A.of(q.author) });
        let state = "open";
        for (const e of q.events) {
            const next = qStep(state, e);
            if (next == null) continue;
            const ev = isReopen(e) ? "reopen" : e.ev === "drop" ? "unask" : e.ev === "answer" && state === "answered" ? "reanswer" : e.ev;
            state = next;
            out.push({ at: e.at, ev, why: ev === "redirect" ? `${tag} → ${toView(toLabelOf(q, e)).name}${e.text ? `: ${e.text}` : ""}` : `${tag}: ${e.text ?? ""}`, uid: e.uid, ...A.of(e) });
        }
    }
    return out;
}
const toLabelOf = (q, e) => q.routes.find((r) => r.uid === e.uid)?.toLabel ?? { key: e.to_key, name: e.to_key };
// a plan's questions by stage uid (Gantt, panel, show)
const qsByItem = (qs) => { const m = new Map(); for (const q of qs) for (const i of q.items) (m.get(i.uid) ?? m.set(i.uid, []).get(i.uid)).push(q); return m; };
// a plan's pilots by stage uid (Gantt, panel, show)
const pilotsByItem = (ps) => { const m = new Map(); for (const x of ps) (m.get(x.item.uid) ?? m.set(x.item.uid, []).get(x.item.uid)).push(x); return m; };
// questions of visible plans (no drafts and published copies): state is open (the default; only plans not closed) | answered | dropped |
// all; plan is one plan (the right as for ls); who is who asked (a person's key: their entries and their agents' entries; an agent's key: only its own);
// to is the addressee (a person's key; owner means "the plan owner"); mine means addressed to the account (locally without an account, "the plan owner")
function questionsView0(s, ctx, { plan = null, state = "open", who = null, to = null, mine = false } = {}) {
    if (!["open", "answered", "dropped", "all"].includes(state)) fail("invalid", "state: open | answered | dropped | all");
    // only a visible plan (as in the feed): a missing one and someone else's private one are the same "no plan"
    if (plan != null && !planNames(s, ctx).includes(plan)) fail("not_found", `no plan ${String(plan).slice(0, 80)}`);
    const names = plan != null ? [plan] : (state === "open" ? openNames(s, ctx) : planNames(s, ctx).filter((n) => { const r = planRow(s, n); return !r.draft_of && !r.published_to; }));
    warmReads(s, names); // questions of visible plans read each plan whole: rows, uids, titles and the questions themselves in a batch, not per plan
    const toKey = to == null ? null : to === OWNER_TO || to === "owner" ? OWNER_TO : resolvePerson(s, String(to)) ?? String(to);
    const whoKey = who == null ? null : resolvePerson(s, String(who)) ?? String(who);
    const A = authors(s), titles = new Map(names.map((n) => [n, planTitle(s.db, n) ?? n]));
    const rows = questionsOf(s.db, names.map((n) => planUid(s.db, n))).filter((q) => (state === "all" || q.state === state)
        && (toKey == null || (toKey === OWNER_TO ? q.to.owner : q.to.key === toKey)) && (!mine || toMe(ctx, q)))
        .map((q) => qView(s, ctx, A, q, { titles }))
        .filter((v) => whoKey == null || v.asker.actor?.key === whoKey || v.asker.actor?.owner_key === whoKey);
    // open ones: oldest on top (they have waited longest); closed ones: freshest on top
    rows.sort((a, b) => (a.state === "open") !== (b.state === "open") ? (a.state === "open" ? -1 : 1)
        : a.state === "open" ? a.at.localeCompare(b.at) || a.recordedAt.localeCompare(b.recordedAt) : (b.answer?.at ?? b.dropped?.at ?? "").localeCompare(a.answer?.at ?? a.dropped?.at ?? "") || b.recordedAt.localeCompare(a.recordedAt));
    return { kind: "questions", title: "Questions", today: todayTz(), rows, filter: { plan, state, who, to, mine: !!mine || undefined }, me: ctx.actor?.key ?? null, mrUrl: MR_URL };
}
// one question by address (Q-<n>, number, uuid) of plan name
function questionView0(s, ctx, name, ref) {
    allow(s, ctx, "ls", name);
    loadPlan(s.db, name);
    return qView(s, ctx, authors(s), needQuestion(s, name, ref));
}

// ── "remaining" of a stage and pilots inside a stage: journals, append-only ─────────────────────────────────────────────
// item_now is "what remains" of a stage: an entry is a text (null means withdrawn), "when" (by, a day in the plan time zone) and "what holds it" (held); the current one is the stage's last
// entry (by id), the former ones are history. The stage is by uid (item_uid), key is a snapshot of the key at write time; author, via, agent, uid are as in
// the other journals. pilots is a pilot on a stage: the number in the plan n (address <plan>/P-<n>, runs through the plan, not reused), a name, where (place:
// hosts, customers), since (the creation date and time in the plan time zone, "YYYY-MM-DD HH:MM"), the next check next ("YYYY-MM-DD HH:MM" or
// "YYYY-MM-DD", plan time zone), the decision criterion; from_uid is the pilot it continues (extend). pilot_events is the continuation: check
// (the result in one line is text, the next check is next, null means "waits for a decision"), accept / rollback (why is text), extend (why is
// text, the next pilot is to_uid). A pilot has one outcome: the unique index pilot_events_closed is a second wall behind the write check.
// pilot_marks are a pilot's status operations: pause / resume (with next), next (a move, with next), amend (an edit of fields, fields JSON:
// where/criterion/target/unit/thresholds), reopen (a reopen by continuation, to_uid); why is the reason. A separate journal: pilot_events has
// a CHECK on kinds and a unique "one outcome" index, changing them means rebuilding the journal; old code does not see pilot_marks and works as before
// goals: goals above plans with a measure, a journal of creation, edits (outcome_marks: amend/close/reopen/link/unlink)
// and measurements (outcome_points). n is a base-wide sequence (G-<n>), not reused
export const NOW_TEXT_MAX = 1000;
// the entry's day in the plan time zone (at), today by default; a real date
const npAt = (cmd, at) => { if (at != null && !isDate(at)) fail("invalid", `${cmd} --at: date YYYY-MM-DD`); return at ?? todayTz(); };
// a field's text: a string 1…max, not blank; need means required
const npText = (what, x, { need = true, max = NOW_TEXT_MAX } = {}) => {
    if (x == null && !need) return null;
    if (typeof x !== "string" || !x.trim() || x.length > max) fail("invalid", `${what}: text 1…${max} characters`);
    return x;
};
function insertNow(db, plan, r, who, { recordedAt = new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    const iu = itemRef(db, plan, r.item_uid, r.key);
    if (!iu) fail("invalid", `remaining ${r.at}: no stage ${r.key}`);
    // "by": BY is reserved in PG (in 001 the column is quoted too)
    return db.prepare(`insert into item_now (uid, plan, plan_uid, item_uid, key, text, "by", held, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`)
        .run(r.uid ?? randomUUID(), plan, pu, iu, curItemKey(db, iu) ?? r.key, r.text ?? null, r.text == null ? null : r.by ?? null, r.text == null ? null : r.held ?? null, r.at, recordedAt, who.actor, who.via, who.agent).changes;
}
// "remaining" of a plan (uid): item_uid → { cur: the current entry (with text) or null, log: all entries in order }; asOf means entries no later than the day
// raw entries go into the cache once; the Map and rows are built anew on every call: rowsOf adds cur.overdue,
// and the twin entry in log must get the same field (as today), but this change is not passed to the cache
const nowsRaw = (db, uid) => smemo(db, `nw|${uid}`, () => db.prepare("select * from item_now where plan_uid = ? order by id").all(uid));
function warmNows(db, uids) {
    const c = scache(db); if (!c) return;
    const miss = [...new Set(uids.filter(Boolean))].filter((u) => !c.has(`nw|${u}`)); if (!miss.length) return;
    const ph = miss.map(() => "?").join(", ");
    const m = new Map();
    for (const r of db.prepare(`select * from item_now where plan_uid in (${ph}) order by plan_uid, id`).all(...miss)) (m.get(r.plan_uid) ?? m.set(r.plan_uid, []).get(r.plan_uid)).push(r);
    for (const u of miss) c.set(`nw|${u}`, m.get(u) ?? []);
}
function nowsOf(db, planUid, { asOf = null } = {}) {
    const out = new Map();
    if (!planUid) return out;
    const rows = asOf ? db.prepare(`select * from item_now where plan_uid = ? and at <= ? order by id`).all(planUid, asOf) : nowsRaw(db, planUid);
    for (const row of rows) {
        const r = { ...row };
        const x = out.get(r.item_uid) ?? out.set(r.item_uid, { cur: null, log: [] }).get(r.item_uid);
        x.log.push(r); x.cur = r.text == null ? null : r;
    }
    return out;
}
// a "remaining" entry in views: { text, by, held, at, uid, author: { actor, via } }; a withdrawal (text null) is { text: null, at, uid, author }
const nowView = (A, r) => (r ? { text: r.text ?? null, ...(r.text != null ? { by: r.by ?? null, held: r.held ?? null } : {}), ...(r.overdue ? { overdue: r.overdue } : {}), at: r.at, uid: r.uid, author: A.of(r) } : null);
// stage fields in views: now is the current one (none means no field), nowLog is the history, freshest on top (no entries means no field)
const nowFields = (A, x) => (x ? { ...(x.cur ? { now: nowView(A, x.cur) } : {}), nowLog: x.log.map((r) => nowView(A, r)).reverse() } : {});
// set / withdraw "remaining" of a stage: the right is as for a stage event (anyone who can see the plan); the plan is not closed and not a mirror. text null means withdraw
// (then by and held are not allowed); the same text, "when" and "what holds it" is a refusal (nothing to change); nothing to withdraw is a refusal. A done or dropped stage
// does not get "remaining", but it can be withdrawn
function setNowTx(s, ctx, name, key, { text = null, by = null, held = null, at = null, take = null } = {}) {
    const { plan, events } = openPlan(s, ctx, "now", name);
    const k = need(plan, key, s);
    const id = `${name}/${k}`;
    if (text == null && (by != null || held != null)) fail("invalid", `now ${id} -: withdraw without --by and --held`);
    npText("now", text, { need: false });
    if (by != null && !isDate(by)) fail("invalid", "now --by: date YYYY-MM-DD (in the plan time zone)");
    npText("now --held", held, { need: false });
    const i = plan.items.find((x) => x.uid && x.key === k), x = fold(plan, events).get(k);
    if (text != null && (x.dropped || x.status === "done")) fail("conflict", `now: ${id} is ${x.dropped ? "dropped" : "done"} — «remaining» is set on an open stage (to withdraw: aiplan now ${id} -)`);
    const cur = nowsOf(s.db, plan.uid).get(i.uid)?.cur ?? null;
    if (text == null && !cur) fail("conflict", `now: ${id} has no «remaining» set — nothing to withdraw`);
    if (text != null && cur && cur.text === text && (cur.by ?? null) === (by ?? null) && (cur.held ?? null) === (held ?? null)) fail("invalid", `now: ${id} has the same «remaining» — nothing to change`);
    const day = npAt("now", at), uid = randomUUID();
    const g = agentGuard(s, ctx, plan, k, take);
    insertNow(s.db, name, { uid, item_uid: i.uid, key: k, text, by, held, at: day }, authorOf(ctx));
    const took = agentTake(s, ctx, name, g, day);
    return { plan: name, key: k, at: day, uid, now: text == null ? null : { text, by: by ?? null, held: held ?? null }, ...(cur ? { was: { text: cur.text, by: cur.by ?? null, held: cur.held ?? null, at: cur.at } } : {}), ...agentOut(g, took) };
}
// ── "remaining" in a transfer (export, publish, import, sync / mirror): journal entries with the stage's current key (key) and its uid (item_uid);
// sync adds the write time, the author and the id (cursor n)
function exportNows(db, name, { authors = false, after = null } = {}) {
    const pu = planUid(db, name);
    return db.prepare("select * from item_now where plan_uid = ? and id > ? order by id").all(pu, after?.n ?? 0).map((r) => Object.fromEntries(Object.entries({
        uid: r.uid, key: curItemKey(db, r.item_uid) ?? r.key, item_uid: r.item_uid, at: r.at, text: r.text, by: r.by, held: r.held,
        ...(after ? { id: r.id, recorded_at: r.recorded_at } : {}), ...(authors ? { actor_user_id: r.actor_user_id, via: r.via, actor_agent: r.actor_agent } : {}) }).filter(([, v]) => v !== null && v !== undefined)));
}
// shape of "remaining" in the input (import, publish): a stage by uid, then by key among the input's stages (and removed ones); the text is a string or absent (a withdrawal)
function nowsShape(xs, src) {
    if (!Array.isArray(xs)) fail("invalid", "nows is an array");
    const inc = incomingItems(src);
    for (const r of xs) if (!isObj(r) || !isDate(r.at) || !isStr(r.key) || !inc.ref(r.item_uid, r.key) || !optStr(r.uid) || !optStr(r.item_uid) || (r.text != null && !(isStr(r.text) && r.text.length <= NOW_TEXT_MAX))
        || (r.by != null && !isDate(r.by)) || (r.held != null && !(isStr(r.held) && r.held.length <= NOW_TEXT_MAX)) || (r.text == null && (r.by != null || r.held != null)))
        fail("invalid", "remaining is { at, key (a stage of the plan), item_uid?, text? (absent means withdrawn), by? (date), held?, uid? }");
}

// ── pilots inside a stage: create, check, close (accepted · rolled back · extended by the next one) ──
// The address is <plan>/P-<n> (the number runs through the plan, not reused), the uid is the permanent link /s/<uuid>. The state is a fold of the continuation
// (pFold): open → accepted | rolled back | extended (the next pilot of the same stage, to_uid). The next check is the last check's next (without
// next, "waits for a decision"), before the first one, the one set at creation. Anyone who can see the plan may create and check (like a stage event); closing is for
// the stage's assignee, the plan owner or the creator (authz.mjs, pilot-close)
export const PILOT_RE = /^P-([1-9]\d{0,8})$/;
export const PILOT_STATES = new Set(["open", "accepted", "rolled_back", "extended"]);
export const PILOT_TITLE_MAX = 300;
export const PILOT_TARGET_MAX = 1_000_000_000;
export const PILOT_UNIT_MAX = 40;
const PILOT_EVENTS = new Set(["check", "accept", "rollback", "extend"]);
const PILOT_END = { accept: "accepted", rollback: "rolled_back", extend: "extended" };
const PILOT_LABEL = { open: "open", accepted: "accepted", rolled_back: "rolled back", extended: "extended" };
// the next check: "YYYY-MM-DD HH:MM" or "YYYY-MM-DD" (plan time zone)
const NEXT_RE = /^(\d{4}-\d\d-\d\d)(?: ([01]\d|2[0-3]):([0-5]\d))?$/;
export const pilotNextOk = (x) => { const m = typeof x === "string" ? NEXT_RE.exec(x) : null; return !!m && isDate(m[1]); };
// A pilot's target is a number and a unit only together; a check's denominator may set the current target even without the pilot's original pair.
function pilotTarget(target, unit, what = "pilot") {
    if ((target == null) !== (unit == null)) fail("invalid", `${what}: --target and --unit go together`);
    if (target == null) return { target: null, unit: null };
    if (!Number.isInteger(target) || target < 1 || target > PILOT_TARGET_MAX) fail("invalid", `${what} --target: an integer 1…${PILOT_TARGET_MAX}`);
    npText(`${what} --unit`, unit, { max: PILOT_UNIT_MAX });
    return { target, unit };
}
// a percentage to one decimal; rounding does not produce the extremes: not all covered is not 100 % (26,034 of 26,047 is 99.9 %), anything covered is not 0 %
const coveragePct = (covered, total) => { const p = Math.round(covered / total * 1000) / 10; return covered < total && p >= 100 ? 99.9 : covered > 0 && p <= 0 ? 0.1 : p; };
// a stage's rollout target (set --rollout/--unit): number and unit only together, the same measure as a pilot's target; a null pair withdraws it
function rolloutGoal(target, unit, what = "set") {
    if ((target == null) !== (unit == null)) fail("invalid", `${what}: --rollout and --unit go together (--rollout - withdraws)`);
    if (target == null) return { rollout_target: null, rollout_unit: null };
    if (!Number.isInteger(target) || target < 1 || target > PILOT_TARGET_MAX) fail("invalid", `${what} --rollout: an integer 1…${PILOT_TARGET_MAX}`);
    npText(`${what} --unit`, unit, { max: PILOT_UNIT_MAX });
    return { rollout_target: target, rollout_unit: unit };
}
// check metrics and criterion thresholds: a name is 1…40 characters (letters of any script, e.g. Latin and Cyrillic, digits, "_", ".", "-"), case-sensitive;
// the number is finite, stored as entered, a comma as the decimal sign is a refusal with a hint. A threshold is { metric, op, value }, a string
// "<name><op><number>" (spaces around the operator are allowed); "=" is exact equality of numbers
export const PILOT_METRICS_MAX = 20, PILOT_THRESHOLDS_MAX = 10;
export const PILOT_OPS = ["=", "<=", ">=", "<", ">"];
const METRIC_NAME_RE = /^[\p{L}\p{N}_.-]{1,40}$/u;
export const pilotMetricNameOk = (v) => isStr(v) && METRIC_NAME_RE.test(v);
const METRIC_NUM_STR_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function pilotMetricName(name, what) { if (!pilotMetricNameOk(name)) fail("invalid", `${what}: a metric name is 1…40 characters: letters, digits, «_», «.», «-»`); return name; }
function pilotMetricValue(v, what) {
    if (typeof v === "string" && v.includes(",") && v !== "," && Number.isFinite(Number(v.replace(",", ".")))) fail("invalid", `${what}: the decimal sign is a dot`);
    if (typeof v !== "number" || !Number.isFinite(v)) fail("invalid", `${what}: a metric value is a number (12.5, -90, 0)`);
    return v;
}
// one metric "name=number" (CLI --metric) → { name, value }
export function pilotMetricOf(s, what = "--metric") {
    const str = String(s), i = str.indexOf("=");
    if (i < 1) fail("invalid", `${what} "name=number": a pair «name=number» is needed (the name is 1…40 characters, a number)`);
    const num = str.slice(i + 1).trim();
    return { name: pilotMetricName(str.slice(0, i).trim(), what), value: pilotMetricValue(METRIC_NUM_STR_RE.test(num) ? Number(num) : num, what) };
}
const THRESH_RE = /^\s*([\p{L}\p{N}_.-]{1,40})\s*(<=|>=|=|<|>)\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)\s*$/u;
const THRESH_COMMA_RE = /^\s*[\p{L}\p{N}_.-]{1,40}\s*(?:<=|>=|=|<|>)\s*[+-]?\d+(?:\.\d+)?,\d+\s*$/u;
// one threshold "<name><op><number>" (CLI --threshold, transfer) → { metric, op, value }
export function pilotThresholdOf(s, what = "--threshold") {
    const str = String(s), m = THRESH_RE.exec(str);
    if (m) return { metric: m[1], op: m[2], value: Number(m[3]) };
    if (THRESH_COMMA_RE.test(str)) fail("invalid", `${what} "${str.trim().slice(0, 80)}": the decimal sign is a dot`);
    fail("invalid", `${what} "<name><op><number>": the operator is ${PILOT_OPS.join(" ")}, the number is finite`);
}
function pilotThresholdOne(t, what) {
    if (typeof t === "string") return pilotThresholdOf(t, what);
    if (!isObj(t)) fail("invalid", `${what}: a threshold is a string "<name><op><number>" or { metric, op, value }`);
    return { metric: pilotMetricName(t.metric, what), op: PILOT_OPS.includes(t.op) ? t.op : fail("invalid", `${what}: unknown operator ${JSON.stringify(String(t.op ?? "").slice(0, 10))} — ${PILOT_OPS.join(" ")}`), value: pilotMetricValue(t.value, what) };
}
// a list of thresholds (strings or { metric, op, value }): up to 10, names do not repeat; empty means null (no fields)
function pilotThresholds(list, what = "thresholds") {
    if (list == null) return null;
    if (!Array.isArray(list)) fail("invalid", `${what}: thresholds are an array`);
    if (list.length > PILOT_THRESHOLDS_MAX) fail("invalid", `${what}: at most ${PILOT_THRESHOLDS_MAX} thresholds`);
    const seen = new Set();
    const out = list.map((t) => { const x = pilotThresholdOne(t, what); if (seen.has(x.metric)) fail("invalid", `${what}: threshold ${x.metric} repeats`); seen.add(x.metric); return x; });
    return out.length ? out : null;
}
// a list of check metrics { name, value }: up to 20, names do not repeat; empty means null
function pilotMetrics(list, what = "metrics") {
    if (list == null) return null;
    if (!Array.isArray(list)) fail("invalid", `${what}: metrics are an array of { name, value }`);
    if (list.length > PILOT_METRICS_MAX) fail("invalid", `${what}: at most ${PILOT_METRICS_MAX} metrics`);
    const seen = new Set();
    const out = list.map((m) => {
        if (!isObj(m)) fail("invalid", `${what}: a metric is { name, value }`);
        const x = { name: pilotMetricName(m.name, what), value: pilotMetricValue(m.value, what) };
        if (seen.has(x.name)) fail("invalid", `${what}: metric ${x.name} repeats`);
        seen.add(x.name); return x;
    });
    return out.length ? out : null;
}
const PILOT_CMP = { "=": (a, b) => a === b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b, "<": (a, b) => a < b, ">": (a, b) => a > b };
// a check against the pilot's thresholds: for each one ok, fail or missing (no such metric)
function pilotVerdicts(thresholds, metrics) {
    return (thresholds ?? []).map((t) => {
        const m = (metrics ?? []).find((x) => x.name === t.metric);
        return m ? { ...t, actual: m.value, state: PILOT_CMP[t.op](m.value, t.value) ? "ok" : "fail" } : { ...t, state: "missing" };
    });
}
const verdictsOk = (vs) => vs.reduce((n, v) => n + (v.state === "ok" ? 1 : 0), 0);
// normalization of transfer fields (putPilots, comparing a repeat by uid): strings like "name<=60" become { metric, op, value }, key order is metric, operator, value
const pilotThNorm = (v, what = "thresholds") => v == null ? null : pilotThresholds(v, what);
const pilotMetNorm = (v, what = "metrics") => v == null ? null : pilotMetrics(v, what);
const pilotThJson = (v) => { const z = pilotThNorm(v); return z == null ? null : JSON.stringify(z); };
const pilotMetJson = (v) => { const z = pilotMetNorm(v); return z == null ? null : JSON.stringify(z); };
// "now" in the plan time zone to the minute: "YYYY-MM-DD HH:MM"
export { nowTzMinute };
// overdue: the next check is earlier than "now" in the plan time zone; a date without a time lasts until the end of its day
export const pilotOverdue = (next, now = nowTzMinute()) => !!next && (next.length === 10 ? `${next} 23:59` : next) < now;
// sort key by the next check: a date without a time goes at the end of its day, no check goes after all
const nextKey = (x) => (!x ? "\uffff" : x.length === 10 ? `${x} 23:59` : x);
// fold of a pilot's journals: pilot_events (checks, outcome) and pilot_marks (pause, resume, move, edit, reopen)
// in one pass: events in journal order, marks between them by (at, recorded_at).
// A check carries a snapshot of the thresholds/target/unit at its moment ("a check is compared with the thresholds at the time of the check", field edits change
// only later checks); the following fields (where/criterion/target/unit/thresholds) evolve by edits. paused only on an open one,
// reopened is the first reopen mark on an accepted/rolled back one (an extended one already has a continuation, the core writes no mark)
function pFold(p, evs, mks = []) {
    let state = "open", next = p.next ?? null, end = null, paused = null, reopened = null;
    let where = p.place ?? null, criterion = p.criterion ?? null, target = p.target ?? null, unit = p.unit ?? null;
    let ths = p.thresholds != null ? JSON.parse(p.thresholds) : null;
    const checks = [], amends = [];
    // pilot_events among themselves go in journal order, as before marks (an entry dated by --at does not reorder the outcome and a check);
    // marks (also in journal order) are wedged in by (at, recorded_at): a mark goes before an event only if it is strictly earlier by this pair
    const mk = (x) => `${x.at}\u0000${x.recorded_at ?? ""}`, recs = [];
    for (let i = 0, j = 0; i < evs.length || j < mks.length;)
        recs.push(j >= mks.length || (i < evs.length && !(mk(mks[j]) < mk(evs[i]))) ? { e: evs[i++], m: 0 } : { e: mks[j++], m: 1 });
    for (const { e, m } of recs) {
        if (!m) {
            if (state !== "open") continue; // an entry after the outcome (an old transfer) does not change the state
            if (e.ev === "check") { checks.push({ ...e, _t: target, _u: unit, _th: ths }); if (e.total != null) target = e.total; next = e.next ?? null; continue; }
            end = e; state = PILOT_END[e.ev] ?? state; continue;
        }
        if (state === "open") {
            if (e.ev === "pause") { if (!paused) paused = { since: e.at, why: e.why ?? null }; }
            else if (e.ev === "resume") { if (paused) { paused = null; next = e.next ?? null; } }
            else if (e.ev === "next") { if (!paused) next = e.next ?? null; }
            else if (e.ev === "amend") {
                const f = e.fields != null ? JSON.parse(e.fields) : {};
                if (f.where != null) where = f.where;
                if (f.criterion != null) criterion = f.criterion;
                if (f.target != null) { target = f.target; unit = f.unit ?? null; }
                if (f.thresholds != null) ths = f.thresholds;
                amends.push({ at: e.at, why: e.why ?? null, fields: f, actor_user_id: e.actor_user_id, via: e.via, actor_agent: e.actor_agent });
            }
        } else if (e.ev === "reopen" && state !== "extended" && !reopened && e.to_uid) reopened = { to: e.to_uid, at: e.at, why: e.why ?? null };
    }
    return { state, next: state === "open" ? next : null, lastNext: next, checks, end, ...(state === "open" && paused ? { paused } : {}), amends, reopened,
        where, criterion, target, unit, thresholds: ths };
}
// the plans' pilots (uid) with the state as of asOf (a day in the plan time zone, null means now): the stage is the current address by uid (a removed one has its last key)
// a plan's raw pilots are a unit of the readScope cache (asOf bypasses the cache, as for questions)
function pRaw(db, uid) {
    return smemo(db, `prp|${uid}`, () => ({
        ps: db.prepare(`select x.*, p.name pname, p.owner_user_id powner from pilots x join plans p on p.uid = x.plan_uid where x.plan_uid = ? order by x.n`).all(uid),
        evs: db.prepare("select * from pilot_events where plan_uid = ? order by id").all(uid),
        mks: db.prepare("select * from pilot_marks where plan_uid = ? order by id").all(uid),
    }));
}
function pilotsRaw(db, pus, asOf = null) {
    const ph = pus.map(() => "?").join(", "), dayArg = asOf ? [asOf] : [];
    return {
        ps: db.prepare(`select x.*, p.name pname, p.owner_user_id powner from pilots x join plans p on p.uid = x.plan_uid where x.plan_uid in (${ph})${asOf ? " and x.at <= ?" : ""} order by x.plan_uid, x.n`).all(...pus, ...dayArg),
        evs: db.prepare(`select * from pilot_events where plan_uid in (${ph})${asOf ? " and at <= ?" : ""} order by id`).all(...pus, ...dayArg),
        mks: db.prepare(`select * from pilot_marks where plan_uid in (${ph})${asOf ? " and at <= ?" : ""} order by id`).all(...pus, ...dayArg),
    };
}
function warmPilots(db, uids) {
    const c = scache(db); if (!c) return;
    const miss = [...new Set(uids.filter(Boolean))].filter((u) => !c.has(`prp|${u}`)); if (!miss.length) return;
    const { ps, evs, mks } = pilotsRaw(db, miss);
    const pm = new Map(), em = new Map(), mm = new Map();
    for (const x of ps) (pm.get(x.plan_uid) ?? pm.set(x.plan_uid, []).get(x.plan_uid)).push(x);
    for (const e of evs) (em.get(e.plan_uid) ?? em.set(e.plan_uid, []).get(e.plan_uid)).push(e);
    for (const m of mks) (mm.get(m.plan_uid) ?? mm.set(m.plan_uid, []).get(m.plan_uid)).push(m);
    for (const u of miss) c.set(`prp|${u}`, { ps: pm.get(u) ?? [], evs: em.get(u) ?? [], mks: mm.get(u) ?? [] });
    warmItems(db, ps.map((x) => x.item_uid));
}
function pilotsOf(db, planUids, { asOf = null } = {}) {
    const pus = [...new Set(planUids.filter(Boolean))];
    if (!pus.length) return [];
    let ps, evs, mks;
    if (asOf || !scache(db)) ({ ps, evs, mks } = pilotsRaw(db, pus, asOf));
    else {
        const parts = pus.map((u) => pRaw(db, u));
        ps = parts.flatMap((p) => p.ps).sort((a, b) => (a.plan_uid < b.plan_uid ? -1 : a.plan_uid > b.plan_uid ? 1 : a.n - b.n));
        evs = parts.flatMap((p) => p.evs).sort((a, b) => a.id - b.id);
        mks = parts.flatMap((p) => p.mks).sort((a, b) => a.id - b.id);
    }
    if (!ps.length) return [];
    const byP = new Map();
    for (const e of evs) (byP.get(e.pilot_uid) ?? byP.set(e.pilot_uid, []).get(e.pilot_uid)).push(e);
    const byM = new Map();
    for (const m of mks) (byM.get(m.pilot_uid) ?? byM.set(m.pilot_uid, []).get(m.pilot_uid)).push(m);
    const iu = [...new Set(ps.map((x) => x.item_uid))];
    const items = itemsOf(db, iu);
    const nOf = new Map(ps.map((x) => [x.uid, x]));
    return ps.map((x) => {
        const ev = byP.get(x.uid) ?? [], f = pFold(x, ev, byM.get(x.uid) ?? []), it = items.get(x.item_uid);
        // The current target is the last explicit total of a check or an edit, otherwise the creation target. Coverage is the snapshot of the last check with covered:
        // its total keeps the target exactly as of that check, and a check without covered does not move the snapshot (the target/unit snapshot is in the check itself).
        let coverage = null;
        for (const e of f.checks) {
            const atTarget = e.total ?? e._t;
            if (e.covered != null && atTarget != null) coverage = { covered: e.covered, total: atTarget, unit: e._u ?? null, pct: coveragePct(e.covered, atTarget), at: e.at };
        }
        // Metrics and comparison: thresholds belong to the pilot, an edit is not retroactive (a check has a snapshot as of its moment), a check carries metrics.
        // The last comparison is by the last check with at least one metric; each metric's series is the points of all checks by date.
        const checks = f.checks.map((e) => ({ ...e, metrics: e.metrics != null ? JSON.parse(e.metrics) : null }));
        let last = null; const series = {};
        for (const c of checks) {
            if (!c.metrics?.length) continue;
            if (c._th?.length) last = { ok: verdictsOk(pilotVerdicts(c._th, c.metrics)), total: c._th.length, at: c.at };
            for (const m of c.metrics) (series[m.name] ??= []).push({ at: c.at, value: m.value });
        }
        const { lastNext, where, criterion, target, unit, thresholds, ...fs } = f;
        return { uid: x.uid, id: `${x.pname}/P-${x.n}`, n: x.n, plan: x.pname, planUid: x.plan_uid, ownerId: x.powner ?? null, title: x.title, where, criterion,
            since: x.since, at: x.at, recorded_at: x.recorded_at, firstNext: x.next ?? null, lastNext, author: { actor_user_id: x.actor_user_id, via: x.via, actor_agent: x.actor_agent }, from_uid: x.from_uid ?? null,
            fromN: x.from_uid ? nOf.get(x.from_uid)?.n ?? null : null, events: ev, ...fs, checks,
            ...(thresholds?.length ? { thresholds } : {}), ...(last ? { last } : {}), ...(Object.keys(series).length ? { series } : {}),
            ...(target != null ? { target, ...(unit != null ? { unit } : {}) } : {}), ...(coverage ? { coverage } : {}),
            item: it ? { uid: x.item_uid, key: it.removed_at ? it.removed_key : it.key, title: it.title || null, live: !it.removed_at, whoUid: it.who_uid ?? null, who: it.who ?? null } : { uid: x.item_uid, key: x.item_key, title: null, live: false } };
    });
}
// a stage's rollout waves: pilots in creation order; an extended pilot and its continuation (the from_uid chain) are one wave.
// The chain is linear (a pilot has one outcome), the order of waves and of pilots in them is by number n. The chain's root is a pilot that is not an extension
// from this same set (its from_uid is not here: the pilot started the wave)
function rolloutWaves(ps) {
    const byUid = new Map(ps.map((p) => [p.uid, p])), succ = new Map(), roots = [];
    for (const p of ps) p.from_uid && byUid.has(p.from_uid) && !succ.has(p.from_uid) ? succ.set(p.from_uid, p) : roots.push(p);
    const out = [];
    for (const r of roots.sort((a, b) => a.n - b.n)) { const chain = [], seen = new Set(); for (let cur = r; cur && !seen.has(cur.uid); cur = succ.get(cur.uid)) { seen.add(cur.uid); chain.push(cur); } out.push(chain); }
    return out;
}
// a stage's rollout for views: { target, unit, covered, pct, waves: [{ n, pilots: [id], covered?, total?, unit?, state, excluded? }] } or
// null (neither a target nor pilots: no field in the view). A wave's coverage is the coverage of its last pilot that has coverage (none means the wave adds 0);
// the state is the last one's. A wave with a coverage unit different from the rollout's unit is not in the sum and is marked excluded: true (no unit
// means it is included: a check's target without a unit is the same rollout). Without a target, only numbered waves, no total coverage
function rolloutOf(item, chains) {
    const target = item.rollout_target ?? null, unit = item.rollout_unit ?? null;
    if (target == null && !chains.length) return null;
    const waves = chains.map((chain, k) => {
        const cov = [...chain].reverse().find((p) => p.coverage)?.coverage ?? null;
        // a wave's unit is the coverage's, and without a check with coverage, the target of the last pilot with a target: a wave "in hosts" is named before the first check too
        const wu = cov?.unit ?? [...chain].reverse().find((p) => p.unit != null)?.unit ?? null;
        const w = { n: k + 1, pilots: chain.map((p) => p.id), ...(cov ? { covered: cov.covered, total: cov.total } : {}), ...(wu != null ? { unit: wu } : {}), state: chain[chain.length - 1].state };
        if (target != null && wu != null && wu !== unit) w.excluded = true;
        return w;
    });
    if (target == null) return { waves };
    const covered = waves.reduce((sum, w) => sum + (w.excluded || w.covered == null ? 0 : w.covered), 0);
    return { target, unit, covered, pct: coveragePct(covered, target), waves };
}
const rolloutField = (item, chains) => { const r = rolloutOf(item, chains ?? []); return r ? { rollout: r } : {}; };
// a pilot's wave number for views ("wave k of n"): uid → { n, of }
const wavesOfPilot = (chains) => { const m = new Map(); chains.forEach((chain, k) => chain.forEach((p) => m.set(p.uid, { n: k + 1, of: chains.length }))); return m; };
// pilots of a plan's live stages: current key → { open: [pilot…] by number, accepted: pilot | null, the last closed one accepted and no open ones,
// first: the creation day of the stage's first pilot } (fold: the stage is in observation)
function pilotsByKey(db, name, { asOf = null } = {}) {
    return smemo(db, `pb|${name}|${asOf ?? ""}`, () => {
        const out = new Map();
        for (const p of pilotsOf(db, [planUid(db, name)], { asOf })) {
            if (!p.item.live) continue;
            const x = out.get(p.item.key) ?? out.set(p.item.key, { open: [], last: null, first: null }).get(p.item.key);
            if (p.state === "open") x.open.push(p);
            else if (!x.last || p.end.id > x.last.end.id) x.last = p;
            if (!x.first || p.at < x.first) x.first = p.at;
        }
        for (const x of out.values()) x.accepted = !x.open.length && x.last?.state === "accepted" ? x.last : null;
        return out;
    });
}
// accounts for closing rights (authz.mjs): the stage's assignee (a person of this base with an account), the creator
const pilotRights = (db, p) => ({ performer: p.item.whoUid ? db.prepare("select account_id from people where uid = ?").get(p.item.whoUid)?.account_id ?? null : null, openedBy: p.author.actor_user_id ?? null });
function needPilot(s, name, ref) {
    const r = String(ref ?? "");
    const m = PILOT_RE.exec(r) ?? (/^[1-9]\d{0,8}$/.test(r) ? [r, r] : null);
    const all = pilotsOf(s.db, [planUid(s.db, name)]);
    const p = m ? all.find((x) => x.n === Number(m[1])) : UUID_RE.test(r) ? all.find((x) => x.uid === r.toLowerCase()) : null;
    if (!p) fail("not_found", `no pilot ${name}/${r.slice(0, 40)} (aiplan pilots --plan ${name})`);
    return p;
}
function insertPilot(db, plan, p, who, { recordedAt = new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    return db.prepare(`insert into pilots (uid, plan, plan_uid, n, item_uid, item_key, title, place, next, criterion, since, at, recorded_at, actor_user_id, via, actor_agent, from_uid, target, unit, thresholds)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`).run(p.uid ?? randomUUID(), plan, pu, p.n, p.item_uid, p.item_key, p.title, p.where ?? null, p.next ?? null, p.criterion ?? null, p.since, p.at, recordedAt, who.actor, who.via, who.agent, p.from_uid ?? null, p.target ?? null, p.unit ?? null, p.thresholds != null ? JSON.stringify(p.thresholds) : null).changes;
}
function insertPEvent(db, plan, e, who, { recordedAt = new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    return db.prepare(`insert into pilot_events (uid, pilot_uid, plan, plan_uid, ev, text, next, to_uid, at, recorded_at, actor_user_id, via, actor_agent, covered, total, metrics) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`)
        .run(e.uid ?? randomUUID(), e.pilot_uid, plan, pu, e.ev, e.text ?? null, e.next ?? null, e.to_uid ?? null, e.at, recordedAt, who.actor, who.via, who.agent, e.covered ?? null, e.total ?? null, e.metrics != null ? JSON.stringify(e.metrics) : null).changes;
}
// a pilot's status operations: the pilot_marks journal, pFold folds the state
const PILOT_MARK_EVS = new Set(["pause", "resume", "next", "amend", "reopen"]);
function insertPMark(db, plan, m, who, { recordedAt = new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    return db.prepare(`insert into pilot_marks (uid, pilot_uid, plan, plan_uid, ev, why, next, fields, to_uid, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`)
        .run(m.uid ?? randomUUID(), m.pilot_uid, plan, pu, m.ev, m.why ?? null, m.next ?? null, m.fields != null ? JSON.stringify(m.fields) : null, m.to_uid ?? null, m.at, recordedAt, who.actor, who.via, who.agent).changes;
}
// normalization of edit fields (amend): a fixed key order (where, criterion, target, unit, thresholds), so a repeated publish is compared
// by JSON; the target as a pair (pilotTarget), thresholds are set whole (pilotThresholds), at least one field
const pmFieldsNorm = (v, what = "pilot edit") => {
    if (!isObj(v)) fail("invalid", `${what}: an edit is an object of fields (where, criterion, target+unit, thresholds)`);
    const out = {};
    for (const k of ["where", "criterion"]) if (v[k] != null) { npText(`${what} --${k}`, v[k]); out[k] = v[k]; }
    if (v.target != null || v.unit != null) { const g = pilotTarget(v.target, v.unit, what); out.target = g.target; out.unit = g.unit; }
    if (v.thresholds != null) { const t = pilotThresholds(v.thresholds, `${what} --threshold`); if (!t) fail("invalid", `${what}: --threshold sets the thresholds whole — the list is not empty`); out.thresholds = t; }
    if (!Object.keys(out).length) fail("invalid", `${what}: at least one field — --where, --criterion, --target with --unit, --threshold`);
    return out;
};
const pmFieldsJson = (v) => { const z = v == null ? null : pmFieldsNorm(v); return z == null ? null : JSON.stringify(z); };
// a pilot for views and the CLI; can is what the account may do now (the plan is not closed and not a mirror; closing by the pilot-close right)
function pilotView(s, ctx, A, p, { titles = null, nowAt = nowTzMinute() } = {}) {
    const row = planRow(s, p.plan), writable = !!row && !row.mirror_of && !closedOf(s, p.plan), open = p.state === "open", paused = !!p.paused;
    const ptitle = titles?.get(p.plan) ?? planTitle(s.db, p.plan) ?? p.plan;
    const to = p.end?.ev === "extend" && p.end.to_uid ? s.db.prepare("select n from pilots where uid = ? and plan_uid = ?").get(p.end.to_uid, p.planUid)?.n ?? null : null;
    const ro = p.reopened ? s.db.prepare("select n from pilots where uid = ? and plan_uid = ?").get(p.reopened.to, p.planUid)?.n ?? null : null;
    return { id: p.id, plan: p.plan, planTitle: ptitle, planUid: p.planUid, n: p.n, uid: p.uid, state: p.state, title: p.title, where: p.where, criterion: p.criterion, since: p.since, at: p.at,
        ...(p.target != null ? { target: p.target, ...(p.unit != null ? { unit: p.unit } : {}) } : {}), ...(p.coverage ? { coverage: p.coverage } : {}),
        ...(p.thresholds ? { thresholds: p.thresholds } : {}), ...(p.last ? { last: p.last, thresholdsOk: { ok: p.last.ok, total: p.last.total } } : {}), ...(p.series ? { series: p.series } : {}),
        next: p.next, ...(open && !paused ? { overdue: pilotOverdue(p.next, nowAt), waiting: !p.next } : {}), ...(p.paused ? { paused: p.paused } : {}),
        item: { id: `${p.plan}/${p.item.key}`, key: p.item.key, title: p.item.title, uid: p.item.uid, ...(p.item.live ? {} : { removed: true }) },
        opener: A.of(p.author), checks: p.checks.map((e) => ({ at: e.at, text: e.text, next: e.next ?? null, uid: e.uid, recordedAt: e.recorded_at, ...A.of(e),
            ...(e.metrics ? { metrics: e.metrics } : {}), ...(e._th?.length && e.metrics ? { verdicts: pilotVerdicts(e._th, e.metrics) } : {}) })),
        ...(p.amends.length ? { amends: p.amends.map((a) => ({ at: a.at, why: a.why, fields: a.fields, ...A.of(a) })) } : {}),
        ...(p.end ? { end: { ev: p.end.ev, at: p.end.at, why: p.end.text ?? null, uid: p.end.uid, ...A.of(p.end), ...(to ? { to: `${p.plan}/P-${to}` } : {}) } } : {}),
        ...(p.reopened ? { reopened: { to: ro != null ? `${p.plan}/P-${ro}` : p.reopened.to, at: p.reopened.at, why: p.reopened.why } } : {}),
        ...(p.fromN ? { from: `${p.plan}/P-${p.fromN}` } : {}),
        can: { check: writable && open, close: writable && open && !authorize(ctx.actor, "pilot-close", row, pilotRights(s.db, p)),
            pause: writable && open && !paused, resume: writable && open && paused, next: writable && open && !paused,
            amend: writable && open && !authorize(ctx.actor, "pilot-amend", row, pilotRights(s.db, p)),
            reopen: writable && (p.state === "accepted" || p.state === "rolled_back") && !p.reopened && !authorize(ctx.actor, "pilot-reopen", row, pilotRights(s.db, p)) } };
}
// brief, on a stage (Gantt, panel, show). When paused, state stays open, overdue and "waits for a decision" are not counted: paused replaces them
const pilotBrief = (p, nowAt = nowTzMinute(), wave = null) => ({ id: p.id, n: p.n, state: p.state, title: p.title, next: p.next, ...(wave ? { wave } : {}),
    ...(p.target != null ? { target: p.target, ...(p.unit != null ? { unit: p.unit } : {}) } : {}), ...(p.coverage ? { coverage: p.coverage } : {}),
    ...(p.last ? { thresholdsOk: { ok: p.last.ok, total: p.last.total } } : {}),
    ...(p.state === "open" ? (p.paused ? { paused: { since: p.paused.since, why: p.paused.why } } : { overdue: pilotOverdue(p.next, nowAt), waiting: !p.next }) : {}) });
// pilots of visible plans (no drafts and published copies): state is open (the default; plans not closed) | closed | all; plan is one
// (the right as for ls). Open ones by the nearest check (no check goes last), closed ones with the freshest outcome on top
function pilotsView0(s, ctx, { plan = null, state = "open" } = {}) {
    if (!["open", "closed", "all"].includes(state)) fail("invalid", "state: open | closed | all");
    if (plan != null && !planNames(s, ctx).includes(plan)) fail("not_found", `no plan ${String(plan).slice(0, 80)}`);
    const names = plan != null ? [plan] : (state === "open" ? openNames(s, ctx) : planNames(s, ctx).filter((n) => { const r = planRow(s, n); return !r.draft_of && !r.published_to; }));
    const A = authors(s), nowAt = nowTzMinute(), titles = new Map(names.map((n) => [n, planTitle(s.db, n) ?? n]));
    const rows = pilotsOf(s.db, names.map((n) => planUid(s.db, n))).filter((p) => state === "all" || (state === "open") === (p.state === "open")).map((p) => pilotView(s, ctx, A, p, { titles, nowAt }));
    rows.sort((a, b) => (a.state === "open") !== (b.state === "open") ? (a.state === "open" ? -1 : 1)
        : a.state === "open" ? nextKey(a.next).localeCompare(nextKey(b.next)) || a.since.localeCompare(b.since) : (b.end?.at ?? "").localeCompare(a.end?.at ?? "") || b.n - a.n);
    return { kind: "pilots", title: "Pilots", today: todayTz(), now: nowAt, rows, filter: { plan, state }, mrUrl: MR_URL };
}
function pilotOne0(s, ctx, name, ref) {
    allow(s, ctx, "ls", name);
    loadPlan(s.db, name);
    return pilotView(s, ctx, authors(s), needPilot(s, name, ref));
}
const pilotText = (what, x, { need = true } = {}) => npText(what, x, { need });
const pilotNext = (what, x, { need = false } = {}) => {
    if (x == null) { if (need) fail("invalid", `${what}: the next check is needed — YYYY-MM-DD HH:MM or YYYY-MM-DD (plan time zone)`); return null; }
    if (!pilotNextOk(x)) fail("invalid", `${what}: the next check is YYYY-MM-DD HH:MM or YYYY-MM-DD (plan time zone)`);
    return x;
};
// create a stage's pilot: name, where, next check and criterion are required (from is the predecessor pilot, extend only)
function openPilot(s, ctx, name, plan, k, { title, where, next, criterion, at = null, from = null, target = null, unit = null, thresholds = null }) {
    npText("pilot", title, { max: PILOT_TITLE_MAX });
    pilotText("pilot --where", where); pilotText("pilot --criterion", criterion); pilotNext("pilot --next", next, { need: true });
    const goal = pilotTarget(target, unit), ths = pilotThresholds(thresholds, "pilot --threshold");
    const i = plan.items.find((x) => x.key === k);
    const pu = planUid(s.db, name), n = s.db.prepare("select coalesce(max(n), 0) + 1 n from pilots where plan_uid = ?").get(pu).n, uid = randomUUID(), day = npAt("pilot", at);
    insertPilot(s.db, name, { uid, n, item_uid: i.uid, item_key: k, title, where, next, criterion, since: nowTzMinute(), at: day, from_uid: from, ...goal, thresholds: ths }, authorOf(ctx));
    return { id: `${name}/P-${n}`, plan: name, n, uid, key: k, next, at: day, ...(goal.target != null ? goal : {}), ...(ths ? { thresholds: ths } : {}) };
}
function pilotTx(s, ctx, name, key, { take = null, ...fields } = {}) {
    const { plan, events } = openPlan(s, ctx, "pilot", name);
    const k = need(plan, key, s), x = fold(plan, events).get(k);
    if (x.dropped || x.status === "done") fail("conflict", `pilot: ${name}/${k} is ${x.dropped ? "dropped" : "done"} — a pilot is created on an open stage`);
    // the next wave: on a stage that already has pilots, a new pilot without --criterion takes the criterion of the last wave,
    // without --threshold its thresholds (the CLI then does not require them)
    if (fields.criterion == null || fields.thresholds == null) {
        const chains = rolloutWaves(pilotsOf(s.db, [plan.uid]).filter((p) => p.item.uid === plan.items.find((i) => i.key === k).uid));
        const lastWave = chains[chains.length - 1], last = lastWave?.[lastWave.length - 1] ?? null;
        if (last) {
            if (fields.criterion == null && last.criterion != null) fields.criterion = last.criterion;
            if (fields.thresholds == null && last.thresholds != null) fields.thresholds = last.thresholds;
        }
    }
    const g = agentGuard(s, ctx, plan, k, take);
    const r = openPilot(s, ctx, name, plan, k, fields);
    return { ...r, ...agentOut(g, agentTake(s, ctx, name, g, r.at)) };
}
// the agent of pilot p's stage (a live stage; a pilot of a removed stage goes without the check)
const pilotGuard = (s, ctx, plan, p, take) => (p.item.live && plan.items.some((i) => i.uid === p.item.uid) ? agentGuard(s, ctx, plan, plan.items.find((i) => i.uid === p.item.uid).key, take) : take != null ? fail("invalid", `--take: the stage of pilot ${p.id} was removed`) : {});
// a check: the result in one line; next is the next check (none means it is lifted: "waits for a decision")
function pilotCheckTx(s, ctx, name, ref, { text, next = null, at = null, take = null, covered = null, total = null, metrics = null } = {}) {
    const { plan } = openPlan(s, ctx, "pilot-check", name);
    const p = needPilot(s, name, ref);
    if (p.state !== "open") fail("conflict", `${p.id} is ${PILOT_LABEL[p.state]} (${p.end.at}) — checks of a closed pilot are not written`);
    pilotText("check", text); pilotNext("check --next", next);
    if (covered == null && total != null) fail("invalid", "check: total is set only together with covered (--covered k/n)");
    if (covered != null) {
        if (!Number.isInteger(covered) || covered < 0) fail("invalid", "check --covered: an integer k ≥ 0 or k/n");
        if (total != null && (!Number.isInteger(total) || total < 1 || total > PILOT_TARGET_MAX)) fail("invalid", `check --covered: total is an integer 1…${PILOT_TARGET_MAX}`);
        const current = total ?? p.target;
        if (current == null) fail("invalid", "check: the pilot has no target — --covered k/n or --target at creation");
        if (covered > current) fail("invalid", `check --covered: covered ${covered} is more than the target ${current}`);
    }
    const day = npAt("check", at), uid = randomUUID();
    const mets = pilotMetrics(metrics, "check --metric");
    const g = pilotGuard(s, ctx, plan, p, take);
    insertPEvent(s.db, name, { uid, pilot_uid: p.uid, ev: "check", text, next, at: day, covered, total, metrics: mets }, authorOf(ctx));
    const coverage = covered == null ? null : { covered, total: total ?? p.target, unit: p.unit ?? null, pct: coveragePct(covered, total ?? p.target), at: day };
    // this check against the pilot's thresholds, for the entry line ("thresholds k of n ✓"): k met of n, only when there are both thresholds and metrics
    const tOk = p.thresholds?.length && mets?.length ? { ok: verdictsOk(pilotVerdicts(p.thresholds, mets)), total: p.thresholds.length } : null;
    // goal: a check metric named like the measure of an open value goal linked to the pilot's stage is also a goal point
    const gp = mets?.length ? outCheckPoints(s, ctx, p.item.uid, `${name}/P-${p.n}`, day, uid, mets) : [];
    return { id: p.id, plan: name, n: p.n, uid, state: "open", next, at: day, key: p.item.key, ...(coverage ? { coverage } : {}), ...(tOk ? { thresholdsOk: tOk } : {}),
        ...(gp.length ? { goalPoints: gp.map((g1) => g1.id), goalWrites: gp } : {}), ...agentOut(g, agentTake(s, ctx, name, g, day)) };
}
// outcome: accept / rollback with a reason; extend closes it and creates the next one on the same stage with the same criterion (the name is new,
// where and the next check as given, otherwise the former ones). The right belongs to the stage's assignee, the plan owner or the creator
function pilotCloseTx(s, ctx, name, ref, { outcome, why = null, title = null, where = null, next = null, at = null, take = null, target = null, unit = null, thresholds = null } = {}) {
    // entry is as for a check (the plan is visible, not a mirror, not closed); the right to an outcome goes by the pilot (assignee, creator, owner)
    const { plan, events } = openPlan(s, ctx, "pilot-close", name, { auth: "pilot-check" });
    const p = needPilot(s, name, ref);
    allow(s, ctx, "pilot-close", name, pilotRights(s.db, p));
    if (!Object.hasOwn(PILOT_END, outcome ?? "")) fail("invalid", "pilot-close: --accept | --rollback | --extend \"<name of the next one>\"");
    if (p.state !== "open") fail("conflict", `${p.id} is already ${PILOT_LABEL[p.state]} (${p.end.at})`);
    let goal = { target: null, unit: null };
    if (outcome === "extend") {
        pilotText("pilot-close --why", why, { need: false }); if (title == null) fail("invalid", 'pilot-close --extend "<name of the next pilot>"');
        if (target != null || unit != null) goal = pilotTarget(target, unit, "pilot-close --extend");
        else if (p.target != null && p.unit == null) fail("invalid", "pilot-close --extend: the current target has no unit — set --target and --unit");
        else goal = { target: p.target ?? null, unit: p.unit ?? null };
        // thresholds: those given with --extend set the next pilot whole, otherwise they are inherited from the extended one
        goal.thresholds = thresholds != null ? pilotThresholds(thresholds, "pilot-close --threshold") : p.thresholds ?? null;
    } else { pilotText(`pilot-close --${outcome} --why`, why); if (title != null || where != null || next != null || target != null || unit != null || thresholds != null) fail("invalid", "pilot-close: --where, --next, --target, --unit and --threshold only with --extend"); }
    const day = npAt("pilot-close", at), uid = randomUUID();
    const g = pilotGuard(s, ctx, plan, p, take);
    let nx = null;
    if (outcome === "extend") {
        const k = p.item.live ? need(plan, p.item.key) : null, x = k ? fold(plan, events).get(k) : null;
        if (!x || x.dropped || x.status === "done") fail("conflict", `pilot-close --extend: stage ${p.item.key} is ${!x ? "removed" : x.dropped ? "dropped" : "done"} — the next pilot is not created`);
        nx = openPilot(s, ctx, name, plan, k, { title, where: where ?? p.where, next: next ?? p.next, criterion: p.criterion, at: day, from: p.uid, ...goal });
    }
    insertPEvent(s.db, name, { uid, pilot_uid: p.uid, ev: outcome, text: why, to_uid: nx?.uid ?? null, at: day }, authorOf(ctx));
    // the stage's last open pilot accepted: the stage waits for done with an effect (the CLI hints, it does not close by itself)
    const left = outcome === "accept" ? pilotsOf(s.db, [plan.uid]).filter((x) => x.item.uid === p.item.uid && x.state === "open").length : null;
    const took = agentTake(s, ctx, name, g, day);
    return { id: p.id, plan: name, n: p.n, uid, state: PILOT_END[outcome], at: day, key: p.item.key, ...(nx ? { extended: { id: nx.id, n: nx.n, uid: nx.uid, next: nx.next, ...(nx.target != null ? { target: nx.target, unit: nx.unit } : {}), ...(nx.thresholds ? { thresholds: nx.thresholds } : {}) } } : {}), ...(left === 0 ? { lastOpen: true } : {}), ...agentOut(g, took) };
}
// a pilot's status operations: the pilot_marks journal, pFold folds the state. Pause/resume/move have
// the right as for a check (anyone who can see the plan); edit and reopen as for an outcome (the stage's assignee, the creator, the owner)
function pausePilotTx(s, ctx, name, ref, { why, at = null, take = null } = {}) {
    const { plan } = openPlan(s, ctx, "pilot-pause", name);
    const p = needPilot(s, name, ref);
    if (p.state !== "open") fail("conflict", `${p.id} is ${PILOT_LABEL[p.state]} (${p.end.at}) — only an open pilot can be paused`);
    if (p.paused) fail("conflict", `${p.id} is already paused (${p.paused.since}) — aiplan pilot-resume ${p.id} --next "…" [--why "…"]`);
    pilotText("pilot-pause --why", why);
    const day = npAt("pilot-pause", at), uid = randomUUID(), g = pilotGuard(s, ctx, plan, p, take);
    insertPMark(s.db, name, { uid, pilot_uid: p.uid, ev: "pause", why, at: day }, authorOf(ctx));
    return { id: p.id, plan: name, n: p.n, uid, state: "open", at: day, key: p.item.key, paused: { since: day, why }, ...agentOut(g, agentTake(s, ctx, name, g, day)) };
}
function resumePilotTx(s, ctx, name, ref, { next, why = null, at = null, take = null } = {}) {
    const { plan } = openPlan(s, ctx, "pilot-resume", name);
    const p = needPilot(s, name, ref);
    if (p.state !== "open") fail("conflict", `${p.id} is ${PILOT_LABEL[p.state]} (${p.end.at}) — only an open pilot can be paused`);
    if (!p.paused) fail("conflict", `${p.id} is not paused (aiplan pilot-pause ${p.id} --why "…")`);
    pilotNext("pilot-resume --next", next, { need: true }); pilotText("pilot-resume --why", why, { need: false });
    const day = npAt("pilot-resume", at), uid = randomUUID(), g = pilotGuard(s, ctx, plan, p, take);
    insertPMark(s.db, name, { uid, pilot_uid: p.uid, ev: "resume", why, next, at: day }, authorOf(ctx));
    return { id: p.id, plan: name, n: p.n, uid, state: "open", next, at: day, key: p.item.key, paused: null, ...agentOut(g, agentTake(s, ctx, name, g, day)) };
}
function nextPilotTx(s, ctx, name, ref, { next, why, at = null, take = null } = {}) {
    const { plan } = openPlan(s, ctx, "pilot-next", name);
    const p = needPilot(s, name, ref);
    if (p.state !== "open") fail("conflict", `${p.id} is ${PILOT_LABEL[p.state]} (${p.end.at}) — checks of a closed pilot are not moved`);
    if (p.paused) fail("conflict", `${p.id} is paused (${p.paused.since}) — a move needs a pilot that is not paused (first aiplan pilot-resume ${p.id} --next "…")`);
    pilotNext("pilot-next --next", next, { need: true }); pilotText("pilot-next --why", why);
    const day = npAt("pilot-next", at), uid = randomUUID(), g = pilotGuard(s, ctx, plan, p, take);
    insertPMark(s.db, name, { uid, pilot_uid: p.uid, ev: "next", why, next, at: day }, authorOf(ctx));
    return { id: p.id, plan: name, n: p.n, uid, state: "open", next, at: day, key: p.item.key, ...agentOut(g, agentTake(s, ctx, name, g, day)) };
}
function amendPilotTx(s, ctx, name, ref, { where = null, criterion = null, target = null, unit = null, thresholds = null, why, at = null, take = null } = {}) {
    // entry is as for a check; the right to edit is as for an outcome (assignee, creator, owner)
    const { plan } = openPlan(s, ctx, "pilot-amend", name, { auth: "pilot-check" });
    const p = needPilot(s, name, ref);
    allow(s, ctx, "pilot-amend", name, pilotRights(s.db, p));
    if (p.state !== "open") fail("conflict", `${p.id} is ${PILOT_LABEL[p.state]} (${p.end.at}) — only an open pilot can be edited`);
    pilotText("pilot-amend --why", why);
    const fields = pmFieldsNorm({ where, criterion, target, unit, thresholds }, "pilot-amend");
    const day = npAt("pilot-amend", at), uid = randomUUID(), g = pilotGuard(s, ctx, plan, p, take);
    insertPMark(s.db, name, { uid, pilot_uid: p.uid, ev: "amend", why, fields, at: day }, authorOf(ctx));
    return { id: p.id, plan: name, n: p.n, uid, state: "open", at: day, key: p.item.key, amended: fields, ...agentOut(g, agentTake(s, ctx, name, g, day)) };
}
// a reopen by continuation: only for an accepted or rolled back one (an extended one already has a continuation); P-m is created with the current fields
// (the same wave: from_uid), a reopen mark on the reopened one (to_uid). A stage that is done/dropped/removed is a refusal: reopen the stage first
function reopenPilotTx(s, ctx, name, ref, { why, next = null, at = null, take = null } = {}) {
    const { plan, events } = openPlan(s, ctx, "pilot-reopen", name, { auth: "pilot-check" });
    const p = needPilot(s, name, ref);
    allow(s, ctx, "pilot-reopen", name, pilotRights(s.db, p));
    if (p.state === "open") fail("conflict", `pilot-reopen: ${p.id} is open — nothing to reopen, no outcome is written yet`);
    if (p.state === "extended") {
        const tn = p.end?.to_uid ? s.db.prepare("select n from pilots where uid = ? and plan_uid = ?").get(p.end.to_uid, p.planUid)?.n ?? null : null;
        fail("conflict", `pilot-reopen: ${p.id} is extended (${p.end.at}) — an extended pilot already has a continuation${tn ? ` ${name}/P-${tn}` : ""}`);
    }
    if (p.reopened) fail("conflict", `pilot-reopen: ${p.id} is already reopened (${p.reopened.at})`);
    pilotText("pilot-reopen --why", why); pilotNext("pilot-reopen --next", next);
    const nx = next ?? p.lastNext ?? p.firstNext;
    if (nx == null) fail("invalid", "pilot-reopen: the reopened pilot has no next check — set --next \"YYYY-MM-DD[ HH:MM]\"");
    const k = p.item.live ? need(plan, p.item.key) : null, x = k ? fold(plan, events).get(k) : null;
    if (!x || x.dropped || x.status === "done") fail("conflict", `pilot-reopen: stage ${p.item.key} is ${!x ? "removed" : x.dropped ? "dropped" : "done"} — it cannot be reopened (first aiplan reopen for the stage)`);
    const day = npAt("pilot-reopen", at), g = pilotGuard(s, ctx, plan, p, take);
    const np = openPilot(s, ctx, name, plan, k, { title: p.title, where: p.where, next: nx, criterion: p.criterion, at: day, from: p.uid, target: p.target, unit: p.unit, thresholds: p.thresholds ?? null });
    const uid = randomUUID();
    insertPMark(s.db, name, { uid, pilot_uid: p.uid, ev: "reopen", why, next: nx, to_uid: np.uid, at: day }, authorOf(ctx));
    return { id: p.id, plan: name, n: p.n, uid, state: p.state, at: day, key: p.item.key,
        reopened: { id: np.id, n: np.n, uid: np.uid, next: np.next, ...(np.target != null ? { target: np.target, unit: np.unit } : {}), ...(np.thresholds ? { thresholds: np.thresholds } : {}) }, ...agentOut(g, agentTake(s, ctx, name, g, day)) };
}

// ── pilots in transfer (export, publish, import, sync / mirror): pilots, pilot_events and pilot_marks are base fields; the stage goes by its current key (key) and uid
// (item_uid); sync also carries the write time, the author and the id (cursor i, j)
function exportPilots(db, name, { authors = false, after = null } = {}) {
    const pu = planUid(db, name), who = (r) => (authors ? { actor_user_id: r.actor_user_id, via: r.via, actor_agent: r.actor_agent } : {}), rec = (r) => (after ? { id: r.id, recorded_at: r.recorded_at } : {});
    const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
    const pilots = db.prepare("select * from pilots where plan_uid = ? and id > ? order by id").all(pu, after?.i ?? 0).map((p) => clean({ uid: p.uid, n: p.n, at: p.at, since: p.since, title: p.title, where: p.place,
        next: p.next, criterion: p.criterion, key: curItemKey(db, p.item_uid) ?? p.item_key, item_uid: p.item_uid, from_uid: p.from_uid, target: p.target, unit: p.unit,
        thresholds: p.thresholds != null ? JSON.parse(p.thresholds) : null, ...rec(p), ...who(p) }));
    const pilot_events = db.prepare("select * from pilot_events where plan_uid = ? and id > ? order by id").all(pu, after?.j ?? 0).map((e) => clean({ uid: e.uid, pilot_uid: e.pilot_uid, ev: e.ev, at: e.at, text: e.text,
        next: e.next, to_uid: e.to_uid, covered: e.covered, total: e.total, metrics: e.metrics != null ? JSON.parse(e.metrics) : null, ...rec(e), ...who(e) }));
    const pilot_marks = db.prepare("select * from pilot_marks where plan_uid = ? and id > ? order by id").all(pu, after?.k ?? 0).map((m) => clean({ uid: m.uid, pilot_uid: m.pilot_uid, ev: m.ev, at: m.at, why: m.why,
        next: m.next, to_uid: m.to_uid, fields: m.fields != null ? JSON.parse(m.fields) : null, ...rec(m), ...who(m) }));
    return { pilots, pilot_events, pilot_marks };
}
// shape of pilots in the input (import, publish): the number is an integer ≥ 1, once in the body; the stage is from the input; a continuation goes to a pilot of the body or one the
// plan already had (have), the outcome is one, and no records follow it; marks of status operations (pm) go to a pilot of the body or the plan
function pilotsShape(ps, pe, pm = [], src, have = new Set()) {
    const bad = (m) => fail("invalid", `pilots: ${m}`);
    if (!Array.isArray(ps) || !Array.isArray(pe) || !Array.isArray(pm)) bad("pilots, pilot_events, pilot_marks are arrays");
    const inc = incomingItems(src), ns = new Set(), us = new Set(), goals = new Map();
    for (const p of ps) {
        if (!isObj(p) || !Number.isInteger(p.n) || p.n < 1 || !isDate(p.at) || !isStr(p.since) || !isStr(p.title) || p.title.length > PILOT_TITLE_MAX || !isStr(p.key) || !optStr(p.uid) || !optStr(p.item_uid) || !optStr(p.from_uid)
            || (p.where != null && !(isStr(p.where) && p.where.length <= NOW_TEXT_MAX)) || (p.criterion != null && !(isStr(p.criterion) && p.criterion.length <= NOW_TEXT_MAX)) || (p.next != null && !pilotNextOk(p.next))
            || (p.thresholds != null && !Array.isArray(p.thresholds)))
            bad("a pilot is { n, at, since, title, key, item_uid?, where?, next?, criterion?, from_uid?, target?, unit?, thresholds?, uid? }");
        pilotTarget(p.target ?? null, p.unit ?? null, "pilot transfer");
        if (p.thresholds != null) { try { p.thresholds = pilotThresholds(p.thresholds, `P-${p.n} --threshold`); } catch (e) { bad(e.message); } }
        if (ns.has(p.n)) bad(`number P-${p.n} repeats`);
        if (!inc.ref(p.item_uid, p.key)) bad(`P-${p.n}: no stage ${p.key}`);
        ns.add(p.n); if (p.uid) { us.add(p.uid); goals.set(p.uid, p.target ?? null); }
    }
    // extension links (from_uid, to_uid) only to pilots of the body or of this same plan: a foreign uid would give a foreign pilot's number under our name
    const known = (u) => us.has(u) || have.has(u);
    for (const p of ps) if (p.from_uid != null && !known(p.from_uid)) bad(`P-${p.n}: continuation of pilot ${p.from_uid.slice(0, 40)}, which is in neither the body nor the plan`);
    const closed = new Set();
    for (const e of pe) {
        if (!isObj(e) || !isStr(e.pilot_uid) || !PILOT_EVENTS.has(e.ev) || !isDate(e.at) || !optStr(e.uid) || !optStr(e.to_uid) || (e.text != null && !(isStr(e.text) && e.text.length <= NOW_TEXT_MAX)) || (e.next != null && !pilotNextOk(e.next))
            || (e.metrics != null && !Array.isArray(e.metrics)))
            bad("a pilot continuation is { pilot_uid, ev: check|accept|rollback|extend, at, text?, next?, to_uid?, covered?, total?, metrics?, uid? }");
        if (e.ev !== "check" && (e.covered != null || e.total != null)) bad("covered and total are only for a check");
        if (e.metrics != null) { if (e.ev !== "check") bad("metrics are only for a check"); try { e.metrics = pilotMetrics(e.metrics, "check metrics"); } catch (err) { bad(err.message); } }
        if (e.ev === "check") {
            if (e.covered == null && e.total != null) bad("total is given only together with covered");
            if (e.covered != null) {
                if (!Number.isInteger(e.covered) || e.covered < 0 || (e.total != null && (!Number.isInteger(e.total) || e.total < 1 || e.total > PILOT_TARGET_MAX))) bad("covered is an integer ≥ 0, total is an integer 1…1000000000");
                // a pilot already in the base (have is a Map uid → current target): its target comes from the base, not from the body
                const current = e.total ?? goals.get(e.pilot_uid) ?? (have instanceof Map ? have.get(e.pilot_uid) : null) ?? null;
                if (current == null) bad("covered without total: the pilot has no current target");
                if (e.covered > current) bad("covered is greater than the current target");
            }
            if (e.total != null) goals.set(e.pilot_uid, e.total);
        }
        if (!known(e.pilot_uid)) bad(`continuation ${String(e.uid ?? "").slice(0, 40)}: no pilot ${e.pilot_uid.slice(0, 40)} in the body`);
        if (e.to_uid != null && (e.ev !== "extend" || !known(e.to_uid))) bad(`continuation ${String(e.uid ?? "").slice(0, 40)}: a next pilot only for extend, and from the body or the plan`);
        if (closed.has(e.pilot_uid)) bad(`pilot ${e.pilot_uid.slice(0, 40)}: a record after the outcome`);
        if (e.ev !== "check") closed.add(e.pilot_uid);
        if (e.ev === "check" && !isStr(e.text)) bad("a check needs a result (text)");
        if ((e.ev === "accept" || e.ev === "rollback") && !isStr(e.text)) bad("an outcome needs a reason (text)");
    }
    // marks of status operations: the pilot is from the body or the plan; why for pause and reopen, next for resume and next,
    // fields only for amend (and required), to_uid only for reopen
    const MFIELDS = new Set(["where", "criterion", "target", "unit", "thresholds"]);
    for (const m of pm) {
        if (!isObj(m) || !isStr(m.pilot_uid) || !PILOT_MARK_EVS.has(m.ev) || !isDate(m.at) || !optStr(m.uid) || !optStr(m.to_uid) || (m.why != null && !(isStr(m.why) && m.why.length <= NOW_TEXT_MAX)) || (m.next != null && !pilotNextOk(m.next))
            || (m.fields != null && !(isObj(m.fields) && Object.keys(m.fields).length && Object.entries(m.fields).every(([k, v]) => MFIELDS.has(k) && (k === "target" ? Number.isInteger(v) && v >= 1 && v <= PILOT_TARGET_MAX : k === "thresholds" ? Array.isArray(v) && v.length : isStr(v) && v.length <= NOW_TEXT_MAX)))))
            bad("a pilot mark is { pilot_uid, ev: pause|resume|next|amend|reopen, at, why?, next?, fields?, to_uid?, uid? }");
        if (!known(m.pilot_uid)) bad(`mark ${String(m.uid ?? "").slice(0, 40)}: no pilot ${m.pilot_uid.slice(0, 40)} in the body`);
        if (m.ev === "reopen") { if (!known(m.to_uid)) bad(`mark ${String(m.uid ?? "").slice(0, 40)}: the continuation of a reopen only from the body or the plan`); }
        else if (m.to_uid != null) bad("to_uid is only for reopen");
        if ((m.ev === "resume" || m.ev === "next") && m.next == null) bad(`${m.ev} needs the next check (next)`);
        if ((m.ev === "pause" || m.ev === "reopen") && !isStr(m.why)) bad(`${m.ev} needs a reason (why)`);
        if (m.ev === "amend") { if (m.fields == null) bad("amend needs the fields to amend"); try { m.fields = pmFieldsNorm(m.fields, `mark ${String(m.uid ?? "").slice(0, 40)}`); } catch (e) { bad(e.message); } }
        else if (m.fields != null) bad("fields is only for amend");
    }
}
// write the transferred pilots into plan name: item(uid, key) → the stage's uid here; who(r) is the author; ignore: a repeat by uid is not an error (mirror); otherwise
// a uid taken in the base gets a fresh one (fresh: a copy into a draft, always fresh), and a number taken by another pilot of the plan is refused. Links (pilot_uid,
// from_uid, to_uid) follow the mapping of body uids to written ones. Returns the number of rows written
function putPilots(s, name, { pilots = [], pilot_events = [], pilot_marks = [] }, who, { item, ignore = false, recorded = false, fresh = false } = {}) {
    const db = s.db, pu = needPlanUid(db, name), map = new Map();
    let n = 0;
    const uidFor = (t, u) => { const taken = !fresh && u && db.prepare(`select plan_uid from ${t} where uid = ?`).get(u); return { taken, u: ignore ? u : fresh || taken || !u ? randomUUID() : u }; };
    for (const p of pilots) {
        const { taken, u } = uidFor("pilots", p.uid);
        if (taken && !ignore && taken.plan_uid === pu) { // a repeated publish: the same record means the same content (thresholds by normalized JSON)
            const ex = db.prepare("select n, title, place, next, criterion, since, at, target, unit, thresholds from pilots where uid = ?").get(p.uid);
            if (ex.n !== p.n || ex.title !== p.title || (ex.place ?? null) !== (p.where ?? null) || (ex.next ?? null) !== (p.next ?? null) || (ex.criterion ?? null) !== (p.criterion ?? null) || ex.since !== p.since || ex.at !== p.at || (ex.target ?? null) !== (p.target ?? null) || (ex.unit ?? null) !== (p.unit ?? null) || (ex.thresholds ?? null) !== pilotThJson(p.thresholds))
                fail("conflict", `uid ${p.uid} is taken by another record`);
            map.set(p.uid, p.uid); continue;
        }
        map.set(p.uid ?? u, u);
        const other = db.prepare("select uid from pilots where plan_uid = ? and n = ?").get(pu, p.n);
        if (other && other.uid !== u) { if (ignore) continue; fail("conflict", `pilot ${name}/P-${p.n} is already in the plan (another pilot): the number is taken`); }
        const iu = item(p.item_uid, p.key);
        if (!iu) { if (ignore) continue; fail("invalid", `pilot P-${p.n}: the stage is not in the plan`); }
        n += insertPilot(db, name, { uid: u, n: p.n, item_uid: iu, item_key: curItemKey(db, iu) ?? p.key, title: p.title, where: p.where ?? null, next: p.next ?? null, criterion: p.criterion ?? null,
            since: p.since, at: p.at, from_uid: p.from_uid ? map.get(p.from_uid) ?? p.from_uid : null, target: p.target ?? null, unit: p.unit ?? null, thresholds: pilotThNorm(p.thresholds, `pilot P-${p.n}`) }, who(p), { ...(recorded && p.recorded_at ? { recordedAt: p.recorded_at } : {}), ignore });
    }
    for (const e of pilot_events) {
        const pid = map.get(e.pilot_uid) ?? e.pilot_uid;
        if (!db.prepare("select 1 from pilots where uid = ? and plan_uid = ?").get(pid, pu)) { if (ignore) continue; fail("invalid", `pilot continuation: no pilot ${String(e.pilot_uid).slice(0, 40)}`); }
        const { taken, u } = uidFor("pilot_events", e.uid);
        if (taken && !ignore && taken.plan_uid === pu) {
            const ex = db.prepare("select ev, text, next, at, covered, total, metrics from pilot_events where uid = ?").get(e.uid);
            if (ex.ev !== e.ev || (ex.text ?? null) !== (e.text ?? null) || (ex.next ?? null) !== (e.next ?? null) || ex.at !== e.at || (ex.covered ?? null) !== (e.covered ?? null) || (ex.total ?? null) !== (e.total ?? null) || (ex.metrics ?? null) !== pilotMetJson(e.metrics)) fail("conflict", `uid ${e.uid} is taken by another record`);
            continue;
        }
        if (e.ev !== "check" || !ignore) {
            const closed = db.prepare("select 1 from pilot_events where pilot_uid = ? and ev <> 'check' and uid <> ?").get(pid, u);
            if (closed) { if (ignore) continue; fail("conflict", `pilot ${pid}: the outcome is already recorded, a record after the outcome is not written`); }
        }
        n += insertPEvent(db, name, { uid: u, pilot_uid: pid, ev: e.ev, text: e.text ?? null, next: e.next ?? null, to_uid: e.to_uid ? map.get(e.to_uid) ?? e.to_uid : null, at: e.at, covered: e.covered ?? null, total: e.total ?? null,
            metrics: e.ev === "check" ? pilotMetNorm(e.metrics, "check metrics") : null },
            who(e), { ...(recorded && e.recorded_at ? { recordedAt: e.recorded_at } : {}), ignore });
    }
    // marks of status operations (pilot_marks): the pilot is already in the plan (ours were written above); an amend is compared by the normalized JSON of its fields
    for (const m of pilot_marks) {
        const pid = map.get(m.pilot_uid) ?? m.pilot_uid;
        if (!db.prepare("select 1 from pilots where uid = ? and plan_uid = ?").get(pid, pu)) { if (ignore) continue; fail("invalid", `pilot mark: no pilot ${String(m.pilot_uid).slice(0, 40)}`); }
        const { taken, u } = uidFor("pilot_marks", m.uid);
        if (taken && !ignore && taken.plan_uid === pu) { // a repeated publish: the same record means the same content (an amend by normalized JSON)
            const ex = db.prepare("select ev, why, next, at, fields, to_uid from pilot_marks where uid = ?").get(m.uid);
            if (ex.ev !== m.ev || (ex.why ?? null) !== (m.why ?? null) || (ex.next ?? null) !== (m.next ?? null) || ex.at !== m.at || (ex.fields ?? null) !== pmFieldsJson(m.fields) || (ex.to_uid ?? null) !== (m.to_uid ? map.get(m.to_uid) ?? m.to_uid : null)) fail("conflict", `uid ${m.uid} is taken by another record`);
            continue;
        }
        n += insertPMark(db, name, { uid: u, pilot_uid: pid, ev: m.ev, why: m.why ?? null, next: m.next ?? null, fields: m.fields != null ? pmFieldsNorm(m.fields, `mark ${String(m.uid ?? "").slice(0, 40)}`) : null,
            to_uid: m.to_uid ? map.get(m.to_uid) ?? m.to_uid : null, at: m.at }, who(m), { ...(recorded && m.recorded_at ? { recordedAt: m.recorded_at } : {}), ignore });
    }
    return n;
}

// ── date calculation: a forward pass over dependencies, then a backward one for slack and the critical path ────────────────
// calculation of one stage over its dependencies, lazy and memoized (schedule over the whole plan; the network of plans on demand). ext(address) is the end
// of a cross-plan target (Date) or null: it sets no dates (parked, dropped, unavailable, a cycle across plans); skip(key) is a target of our own plan that is parked
function makeCalc(C, items, state, today, ext = null, skip = null) {
    const { nextWork, addWork, after } = C;
    const out = new Map();
    const visiting = new Set();
    const calc = (k) => {
        if (out.has(k)) return out.get(k);
        if (visiting.has(k)) throw new Error(`dependency cycle through ${k}`);
        visiting.add(k);
        try {
            const i = items.get(k);
            const s = state?.get(k);
            const who = i.who;
            let start = i.after ? nextWork(d(i.after), who) : null;
            for (const w of i.waits ?? []) {
                if (isCross(w)) { const e = ext?.(w); if (e) { const a = after(e, who); if (!start || a > start) start = a; } continue; }
                if (skip?.(w)) continue;
                const p = calc(w); const a = after(p.end, who); if (!start || a > start) start = a;
            }
            start ??= nextWork(today, who);
            if (s?.started) start = d(s.started);                                   // the actual start beats the calculation
            else if (s && s.status !== "plan" && s.status !== "done" && s.first) start = d(s.first); // running without start (straight to mr/deployed): from the first event
            const dur = durOf(i, s);
            let end = addWork(start, dur, who);
            if (s?.done) {                                                         // the actual end; closed without start: the start is no later than
                end = d(s.done);                                                    // the first event and the close itself
                if (!s.started) { const f = d(s.first ?? s.done); if (f < start) start = f; if (end < start) start = end; }
            }
            else if (state && s?.status !== "plan" && end < today) end = nextWork(today, who); // running longer than planned: pull it to today
            else if (state && s?.status === "plan" && start < today) { start = nextWork(today, who); end = addWork(start, dur, who); } // not started, but it is time
            const r = { start, end };
            out.set(k, r);
            return r;
        } finally { visiting.delete(k); }
    };
    return { calc, out };
}
function schedule(C, plan, state, today, ext = null) {
    const { workBetween } = C;
    const items = new Map(plan.items.map((i) => [i.key, i]));
    const { calc, out } = makeCalc(C, items, state, today, ext);
    for (const k of items.keys()) calc(k);
    // slack is counted up to the milestone (plan.goal is the milestone, goal is the old name): how late a stage may be without moving its end; counted in working days.
    // Stages outside the milestone's chain have no slack (null) and are never critical.
    const W0 = d("2020-01-01");
    const idx = (t) => workBetween(W0, t);
    const goal = plan.goal && out.has(plan.goal) ? plan.goal : null;
    const anc = new Set();
    // cross-plan targets are outside the chain of the plan's milestone: slack is counted up to its own milestone over its own stages
    if (goal) { const st = [goal]; while (st.length) { const k = st.pop(); if (anc.has(k)) continue; anc.add(k); st.push(...(items.get(k).waits ?? []).filter((w) => !isCross(w))); } }
    const succ = new Map([...items.keys()].map((k) => [k, []]));
    for (const i of items.values()) for (const w of i.waits ?? []) if (anc.has(i.key) && !isCross(w)) succ.get(w).push(i.key);
    const lateEnd = new Map();
    const le = (k) => {
        if (lateEnd.has(k)) return lateEnd.get(k);
        let v = k === goal ? idx(out.get(goal).end) : Infinity;
        for (const n of succ.get(k)) { const r = out.get(n); v = Math.min(v, le(n) - (idx(r.end) - idx(r.start)) - 1); }
        lateEnd.set(k, v);
        return v;
    };
    for (const [k, r] of out) {
        // reported counts as finished (acceptance, 010): the work is over, its date is not slack
        const done = isFinished(state?.get(k));
        r.slack = anc.has(k) && !done ? Math.max(0, le(k) - idx(r.end)) : null;
        r.critical = r.slack === 0;
    }
    return out;
}

// ── checks ──────────────────────────────────────────────────────────────────────────────────────────────
// context: a stage and a question must be clear without the session that runs them (the standard is in the agent protocol doc, "Stage context")
export const NOTE_MIN = 120, WHY_MIN = 60;
function contextGaps(plan, st) {
    const out = [];
    if (!plan.note || plan.note.length < NOTE_MIN) out.push(`plan ${plan.name}: no description (aiplan about "…")`);
    for (const i of plan.items) {
        const s = st.get(i.key);
        if (!s || s.dropped || isFinished(s)) continue;
        if (!i.note || i.note.length < NOTE_MIN) out.push(`${i.key}: no context (describe: what, why, done when, where)`);
        // a question comes with options, a recommendation and the cost of waiting; waiting for something external comes with its reason
        const thin = s.waitingOwner ? (s.questions ?? []).some((q) => [q.text, ...q.options, q.rec, q.cost].filter(Boolean).join(" ").length < WHY_MIN) : s.waitingExternal && (s.why ?? "").length < WHY_MIN;
        if (thin) out.push(`${i.key}: a question without context (${s.waitingOwner ? "aiplan ask: question · --option · --rec · --cost (cost of waiting)" : "wait --why: what we wait for · from whom · when · what if it does not come"})`);
        if (typeof i.unplanned === "string" && i.unplanned.length < WHY_MIN) out.push(`${i.key}: unplanned without context (set --unplanned --why: where it came from · who/what caused it · why it cannot wait)`);
    }
    return out;
}
// started in fact while what it depends on is not deployed yet: not a write error but a warning (shown on the Gantt as a red link); a deployed input
// (`observe`, watching until `done`) is enough for the next stage to start
function earlyStarts(plan, st, X = null) {
    const out = [];
    for (const i of plan.items) {
        const s = st.get(i.key);
        if (!s || s.dropped || s.status === "plan") continue;
        for (const w of i.waits ?? []) { const p = isCross(w) ? X?.status(w) : st.get(w); if (p && !p.dropped && !isFinished(p) && p.status !== "observe") out.push({ key: i.key, waits: w }); }
    }
    return out;
}
function check(s, plan, events) {
    const errs = [];
    const keys = new Set();
    const tracks = new Set();
    for (const t of plan.tracks) { if (tracks.has(t.key)) errs.push(`track ${t.key} repeats`); if (UUID_RE.test(t.key)) errs.push(`track ${t.key}: a key in uuid form is not allowed`); tracks.add(t.key); }
    const dups = (xs = []) => [...new Set(xs.filter((x, n) => xs.indexOf(x) !== n))];
    for (const i of plan.items) {
        if (keys.has(i.key)) errs.push(`key ${i.key} repeats`);
        for (const w of dups(i.waits)) errs.push(`${i.key}: waits ${w} repeats`);
        for (const m of dups(i.mr)) errs.push(`${i.key}: mr ${m} repeats`);
        keys.add(i.key);
        if (UUID_RE.test(i.key)) errs.push(`${i.key}: a stage key in uuid form is not allowed: such an address reads as a uid`);
        if (QUESTION_RE.test(i.key)) errs.push(`${i.key}: a stage key of the form Q-<n> is not allowed: that is how a question is addressed (<plan>/Q-<n>)`);
        if (PILOT_RE.test(i.key) && !s.db.prepare("select 1 from items where plan = ? and key = ? and removed_at is null").get(plan.name, i.key)) errs.push(`${i.key}: a stage key of the form P-<n> is not allowed: it is a pilot's address (<plan>/P-<n>)`);
        if (!tracks.has(i.track)) errs.push(`${i.key}: no track ${i.track}`);
        if (i.dur === null) { if (typeof i.unplanned !== "string") errs.push(`${i.key}: ${NO_EST_ONLY}`); }
        else if (!(i.dur >= 1)) errs.push(`${i.key}: the duration must be ≥ 1 working day`);
        // a cross-plan target (<plan>/<key>) is checked by the write (crossWrite / crossTransfer) against the base: here only our own plan
        for (const w of i.waits ?? []) if (!isCross(w) && !plan.items.some((x) => x.key === w)) errs.push(`${i.key}: waits for a non-existent ${w}`);
        if (i.who && !s.people.has(i.who)) errs.push(`${i.key}: no assignee ${i.who} (aiplan person)`);
        // acceptance (010): the kind of the confirmation and the person who accepts it (a checker is a person of the directory, like an assignee)
        if (i.check != null && !CHECK_KINDS.includes(i.check)) errs.push(`${i.key}: check ${i.check} is not one of ${CHECK_KINDS.join(" | ")}`);
        if (i.checker && !s.people.has(i.checker)) errs.push(`${i.key}: no checker ${i.checker} (aiplan person)`);
    }
    if (plan.goal && !keys.has(plan.goal)) errs.push(`milestone ${plan.goal}: no such stage`);
    for (const e of events) if (!keys.has(e.key)) errs.push(`event ${e.at} ${e.ev}: no stage ${e.key}`);
    const st = fold(plan, events);
    const gone = DROPPED(st);
    for (const i of plan.items) if (!gone.has(i.key)) for (const w of i.waits ?? []) if (gone.has(w)) errs.push(`${i.key}: waits for the dropped ${w}`);
    if (plan.goal && gone.has(plan.goal)) errs.push(`milestone ${plan.goal} is dropped`);
    for (const [k, x] of st) {
        if (x.status === "done" && !x.effect) errs.push(`${k}: closed without an effect`);
        if (x.done && x.started && x.done < x.started) errs.push(`${k}: closed (${x.done}) before the start (${x.started})`);
    }
    // the exception text does not go out: a cycle has its own text, anything else a generic one
    if (!errs.length) try { schedule(calendar(s), live(plan, st), st, d(todayTz())); } catch (e) { errs.push(/^dependency cycle through [\w.~-]+$/.test(e?.message ?? "") ? e.message : "the date calculation did not converge"); }
    return errs;
}

// ── who acts: identity, visibility, rights ─────────────────────────────────────────────────────────────
// an account from the gateway without a row in people is created on first contact: the key is the email before @, with a suffix on collision
export function withActor(s, a) {
    const row = s.db.prepare("select key from people where account_id = ?").get(String(a.id));
    if (row) return { ...a, id: String(a.id), key: row.key };
    const b0 = (a.email ?? `u${a.id}`).split("@")[0].toLowerCase().replace(/[^a-z0-9_-]/g, "");
    const base = !b0 ? `u${a.id}` : UUID_RE.test(b0) ? `u${b0}` : b0; // a key in uuid form would read as a uid
    let key = base; for (let n = 2; s.db.prepare("select 1 from people where key = ?").get(key); n++) key = `${base}${n}`;
    releaseSlug(s.db, "person", "", key);
    s.db.prepare("insert into people (key, name, color, sort, account_id, email, uid) values (?, ?, null, (select coalesce(max(sort), 0) + 1 from people), ?, ?, ?)").run(key, a.name || key, String(a.id), a.email ?? null, randomUUID());
    s.people.add(key);
    return { ...a, id: String(a.id), key };
}
// identity of the chat bridge (plan-chat-answer): a person of the directory (kind='human') with this email (case-insensitive) and a gateway account.
// An agent, a person without an account, an unknown email give null: at the boundary (shared.mjs) this is 403, and we do not print the whole email, so the domain is not disclosed.
// Roles are empty: the bridge key brings no gateway roles, the rights are this person's, and the core checks them (authz)
export function bridgeActor(s, email) {
    if (typeof email !== "string") return null;
    const e = email.trim().slice(0, 254);
    if (!e) return null;
    const r = s.db.prepare("select name, account_id from people where kind = 'human' and account_id is not null and lower(email) = lower(?)").get(e);
    if (!r) return null;
    return { id: String(r.account_id), email: e, name: r.name ?? "", roles: [] };
}
// the lead journal of a bot (bot_leads, migration 008): a bot comes with its lead (shared.mjs actorOf), and a row is appended when the last
// row of this bot names another lead or there is none yet. One statement, idempotent: the same lead twice writes nothing, a change is a new row.
// Views name the lead of an entry as of the entry's time (the last row with since <= the entry's recorded_at), see authorsRows.
export function noteBotLead(s, actor) {
    const bot = actor?.bot ? String(actor.id) : null, lead = actor?.lead?.id != null ? String(actor.lead.id) : null;
    if (!bot || !lead) return;
    // read first: an insert of no rows still fires the statement trigger plan_gen_bump, which would drop every connection's cached views on
    // every request of a bot. Two first requests at once may both append the same lead — harmless, views read the last row by time
    const last = s.db.prepare("select lead_user_id from bot_leads where bot_user_id = ? order by id desc limit 1").get(bot);
    if (last?.lead_user_id === lead) return;
    const now = nowIso();
    s.db.prepare(`insert into bot_leads (bot_user_id, lead_user_id, since, recorded_at)
        select ?::text, ?::text, ?::text, ?::text where not exists (select 1 from bot_leads b where b.bot_user_id = ? and b.lead_user_id = ?
            and b.id = (select max(x.id) from bot_leads x where x.bot_user_id = b.bot_user_id))`).run(bot, lead, now, now, bot, lead);
}
// an account's agent: in the directory it has a compound key "<owner key>.<name>" (ivan.claude), the client sends the short name (claude).
// An unknown one is created as an agent of this account (kind=agent, owner_key) on first write; a compound key of another owner or a row
// that is not an agent is refused. actor = null (a local base without PLAN_ACTOR, its owner): the name is only written to the journal, the directory is not touched.
// A person's key (withActor, person) has no dot, so it never equals an agent's key
export const AGENT_NAME_RE = /^[A-Za-z0-9_~-]{1,32}$/;
export function agentKey(s, actor, name) {
    if (typeof name !== "string") fail("bad_request", "agent: a name from [A-Za-z0-9_~-], up to 32 characters");
    const dot = name.indexOf(".");
    const short = dot < 0 ? name : name.slice(dot + 1);
    if (!AGENT_NAME_RE.test(short) || (dot >= 0 && !actor)) fail("bad_request", "agent: a name from [A-Za-z0-9_~-], up to 32 characters (a compound key only on the server)");
    if (!actor) return { key: short, create: false };
    if (dot >= 0 && name.slice(0, dot) !== actor.key) fail("forbidden", `no rights: agent ${name} is an agent of another account`, { authz: true });
    const key = `${actor.key}.${short}`;
    const row = s.db.prepare("select kind, owner_key from people where key = ?").get(key);
    if (row && !(row.kind === "agent" && row.owner_key === actor.key)) fail("forbidden", `no rights: agent ${key}: the key is taken by something that is not an agent of this account`, { authz: true });
    return { key, create: !row };
}
function createAgent(s, actor, key) {
    releaseSlug(s.db, "person", "", key);
    s.db.prepare("insert into people (key, name, color, sort, kind, owner_key, uid) values (?, ?, null, (select coalesce(max(sort), 0) + 1 from people), 'agent', ?, ?) on conflict do nothing").run(key, key, actor.key, randomUUID());
}
// the agent in ctx is lazy, resolved when the journal is written (after all checks of the operation): a refused write leaves no agent row, a bad name
// breaks only the write, not the read. name is the short name (PLAN_AGENT / x-plan-agent)
export function withAgent(s, ctx, name) {
    let v;
    Object.defineProperty(ctx, "agent", { configurable: true, enumerable: true, get() {
        if (v === undefined) { const a = agentKey(s, ctx.actor, name); if (a.create) createAgent(s, ctx.actor, a.key); v = a.key; }
        return v;
    } });
    // the name is for reading without a write (hanging: "mine" by the session's agent): the agent is not created
    Object.defineProperty(ctx, "agentName", { configurable: true, enumerable: false, value: name });
    return ctx;
}
// ── agent of a plan, a track and a stage: whose hands do the work ──
// The assignment is an agent of the directory (people.kind = agent) by uid. --agent <name>: a short name is an agent of the writer's account (<account>.<name>,
// created like withAgent; a local base without an account gives an agent without an owner with key <name>); the full key <owner>.<name> is only
// an existing agent. The most specific one applies: stage → track → plan; on none of the levels, the agent of the stage's last start (without a write)
// the agent's key by name, without a write: { key, row } (row is the directory row, null if not created yet)
function agentRefKey(s, ctx, x) {
    if (typeof x !== "string" || !KEY_RE.test(x)) fail("invalid", "--agent: an agent name ([A-Za-z0-9_~-], up to 32 characters) or its key <owner>.<name>");
    const pick = (k) => s.db.prepare("select key, uid, kind, owner_key from people where key = ?").get(k) ?? null;
    if (x.includes(".")) {
        const row = pick(x) ?? (() => { const u = aliasUid(s.db, "person", "", x); return u ? s.db.prepare("select key, uid, kind, owner_key from people where uid = ?").get(u) ?? null : null; })();
        if (!row || row.kind !== "agent") fail("not_found", `no agent ${x} (a full key is only an existing agent; an agent of your own account goes by its short name)`);
        return { key: row.key, row };
    }
    if (!AGENT_NAME_RE.test(x)) fail("invalid", "--agent: an agent name is [A-Za-z0-9_~-], up to 32 characters");
    const key = ctx.actor ? `${ctx.actor.key}.${x}` : x, row = pick(key);
    if (row && row.kind !== "agent") fail("invalid", `--agent ${x}: ${key} is a person, not an agent`);
    if (row && ctx.actor && row.owner_key !== ctx.actor.key) fail("forbidden", `no rights: agent ${key}: the key is taken by something that is not an agent of this account`, { authz: true });
    return { key, row };
}
// the agent's row by name: if missing, it is created (an agent of the account or, locally without an account, an agent without an owner)
function agentRef(s, ctx, x) {
    const r = agentRefKey(s, ctx, x);
    if (r.row) return r.row;
    releaseSlug(s.db, "person", "", r.key);
    s.db.prepare("insert into people (key, name, color, sort, kind, owner_key, uid) values (?, ?, null, (select coalesce(max(sort), 0) + 1 from people), 'agent', ?, ?)").run(r.key, r.key, ctx.actor?.key ?? null, randomUUID());
    return s.db.prepare("select key, uid, kind, owner_key from people where key = ?").get(r.key);
}
// agents in an incoming structure (apply, import, publish, draft): a short name is an agent of the account (create: create it; without it, only the key),
// a full key as it is (strict: it must be an agent of this base; otherwise it stays the address of an agent of another base)
function agentsIn(s, ctx, src, { create = false, strict = false, known = new Set() } = {}) {
    const one = (x, uid) => {
        if (x == null) return x;
        if (typeof uid === "string" && s.db.prepare("select 1 from people where uid = ? and kind = 'agent' and key = ?").get(uid.toLowerCase(), x)) return x;
        if (x.includes(".")) {
            if (s.db.prepare("select 1 from people where key = ? and kind = 'agent'").get(x) || aliasUid(s.db, "person", "", x)) return x;
            // an address already in the plan (an agent of another base: a copy, an import) stays as it is: our own export passes apply
            if (strict && !known.has(x)) fail("invalid", `structure: no agent ${x} (a full key is only an existing agent)`);
            return x;
        }
        return create ? agentRef(s, ctx, x).key : agentRefKey(s, ctx, x).key;
    };
    return { ...src, ...(src.agent != null ? { agent: one(src.agent) } : {}), ...(src.tracks ? { tracks: src.tracks.map((t) => (t.agent != null ? { ...t, agent: one(t.agent) } : t)) } : {}),
        items: src.items.map((i) => (i.agent != null ? { ...i, agent: one(i.agent, i.agent_uid) } : i)) };
}
// the session's agent in ctx: the key without a write (hanging, "mine"); no agent or a bad name gives null
export function sessionAgentKey(s, ctx) {
    if (!ctx.agentName) return null;
    try { return agentKey(s, ctx.actor, ctx.agentName).key; } catch { return null; }
}
// a silent agent: no record in the journals for longer than PLAN_AGENT_SILENT_H hours (24); its stages count as free
const SILENT_MS = () => Number(process.env.PLAN_AGENT_SILENT_H ?? 24) * 3_600_000;
const AGENT_JOURNALS = ["events", "logs", "plan_closes", "plan_parks", "questions", "question_events", "item_now", "pilots", "pilot_events"];
// the keys the agent wrote under: the current one and the former ones (an owner's rekey gives aliases)
const agentKeysOf = (db, key) => { const u = pplByKey(db).get(key)?.uid; return [key, ...(u ? aliasesRows(db).filter((r) => r.uid === u && r.slug !== key).map((r) => r.slug) : [])]; };
// the agent's last record across all journals: one query for all keys, cached per base generation (like memo). Only records of our own plans:
// a draft, a mirror and a copy carry records with the former agent and the copy time, and those would "revive" the agent
function agentLastSeen(s, key) {
    return smemo(s.db, `al|${key}`, () => agentLastSeenRaw(s, key));
}
function agentLastSeenRaw(s, key) {
    const gen = storeGen(s); // the generation once per scope (storeGen), not two pragma queries per agent of the view
    if (s.agentSeen?.gen !== gen) {
        const own = `(select uid from plans where draft_of is null and mirror_of is null and published_to is null)`;
        const q = AGENT_JOURNALS.map((t) => `select actor_agent a, max(recorded_at) m from ${t} where actor_agent is not null and plan_uid in ${own} group by actor_agent`).join(" union all ");
        const m = new Map();
        for (const r of s.db.prepare(`select a, max(m) m from (${q}) z group by a`).all()) m.set(r.a, r.m);
        s.agentSeen = { gen, m };
    }
    return agentKeysOf(s.db, key).map((k) => s.agentSeen.m.get(k) ?? null).filter(Boolean).sort().at(-1) ?? null;
}
// the current key of a journal record's agent (actor_agent is a snapshot of the key at write time)
const agentNowRaw = (db, a) => (a == null ? null : pplByKey(db).has(a) ? a : (() => { const u = aliasUid(db, "person", "", a); return (u && pplMap(db).get(u)?.key) || a; })());
const agentNow = (db, a) => (a == null ? null : smemo(db, `an|${a}`, () => agentNowRaw(db, a)));
// the acting agent of the plan's stages: (stage) → { key, name, from: item|track|plan|start, silent_since? } or null, nobody's
function agentsOf(s, plan) {
    return smemo(s.db, `ag|${plan.uid}`, () => agentsOfBuild(s, plan));
}
function agentsOfBuild(s, plan) {
    const db = s.db, ppl = pplByKey(db); // key → people row (name/key are the same as in the former single read)
    const tr = new Map(plan.tracks.map((t) => [t.key, t.agent]));
    let starts = null;
    const seen = new Map();
    const silent = (k) => {
        if (!seen.has(k)) { const m = agentLastSeen(s, k); seen.set(k, m && Date.now() - Date.parse(m) > SILENT_MS() ? m : null); }
        return seen.get(k);
    };
    return (i) => {
        let key = null, from = null;
        if (i.agent) [key, from] = [i.agent, "item"];
        else if (tr.get(i.track)) [key, from] = [tr.get(i.track), "track"];
        else if (plan.agent) [key, from] = [plan.agent, "plan"];
        else {
            // events_live: a start annulled by a fix does not give the stage's agent (design "Readers")
            starts ??= smemo(db, `st|${plan.uid}`, () => new Map(db.prepare("select item_uid u, actor_agent a from events_live where plan_uid = ? and ev = 'start' order by id").all(plan.uid).map((r) => [r.u, r.a])));
            if (starts.get(i.uid)) [key, from] = [agentNow(db, starts.get(i.uid)), "start"];
        }
        if (!key) return null;
        const p = ppl.get(key), ss = silent(key);
        return { key, name: p && p.name !== p.key ? p.name : key.slice(key.indexOf(".") + 1), from, ...(ss ? { silent_since: ss } : {}) };
    };
}
// stage events that only its agent writes (another one is refused with 409, to take it: --take --why); now and pilots follow the same rule (agentGuard)
export const AGENT_EVENTS = new Set(["start", "mr", "deployed", "done", "wait"]);
// the agent check before a write into stage key of plan plan: a person (no agent in ctx) may always; the session's agent may in its own stage, nobody's, or
// the stage of a silent agent; another's is refused. take is the reason to "take" (--take --why): it allows the write, and the stage's assignment passes to the writer
// (agentTake after the write). Returns { note? (a silent agent), take? }
function agentGuard(s, ctx, plan, key, take) {
    if (take != null && (typeof take !== "string" || !take.trim())) fail("invalid", '--take: a reason is needed: --take --why "why this agent takes the stage"');
    const me = ctx.agent ?? null;
    if (me == null) { if (take != null) fail("invalid", "--take is for an agent's session (PLAN_AGENT): a person writes into the stage anyway"); return {}; }
    const i = plan.items.find((x) => x.key === key), cur = agentsOf(s, plan)(i);
    const other = cur && cur.key !== me ? cur : null;
    if (take != null) return { take: { item_uid: i.uid, key, from: other?.key ?? null, why: take.trim() } };
    if (!other) return {};
    // the agent is assigned by an address of another base (a copy, an import): it cannot write here, so it does not hold the stage
    if (other.from !== "start" && !s.db.prepare("select 1 from people where key = ? and kind = 'agent'").get(other.key)) return { note: `agent ${other.key} is not from this base (an address from a copy): the stage counts as free` };
    const where = { item: "on the stage", track: `on track ${i.track}`, plan: "on the plan", start: "by the last start" }[other.from];
    if (other.silent_since) return { note: `agent ${other.key} has been silent since ${other.silent_since.slice(0, 10)}: the stage counts as free (to take it for good: --take --why "…")` };
    return fail("conflict", `${plan.name}/${key} is a stage of agent ${other.key} (assigned ${where}): to take it: --take --why "…"`);
}
// "take" a stage (after the event is written, in the same transaction): the STAGE's assignment goes to the writing agent; if the stage had another agent, the reason goes to the journal
// (a log entry of the stage: seen in the feed and in aiplan show)
function agentTake(s, ctx, name, g, at) {
    if (!g?.take) return null;
    const me = ctx.agent, row = s.db.prepare("select key, uid from people where key = ? and kind = 'agent'").get(me) ?? agentRef(s, { ...ctx, actor: null }, me);
    s.db.prepare("update items set agent = ?, agent_uid = ? where uid = ?").run(row.key, row.uid, g.take.item_uid);
    if (g.take.from) insertLog(s.db, name, { at: at ?? todayTz(), item: g.take.key, item_uid: g.take.item_uid, text: `${TAKE_TEXT}${g.take.from}: ${g.take.why}` }, authorOf(ctx));
    return { from: g.take.from, to: row.key };
}
// the start of a "took the stage" log entry's text: aiplan show uses it to show assignment changes among the stage's events
export const TAKE_TEXT = "took the stage from agent ";
const agentOut = (g, t) => ({ ...(g?.note ? { agent_note: g.note } : {}), ...(t ? { took: t } : {}) });
const actorKey = (ctx) => (ctx.actor ? `u:${ctx.actor.id}` : "local"); // the slot key, as in memo: the view depends on the account
const PLAN_ROW_COLS = ["name", "uid", "draft_of_uid", "owner_user_id", "visibility", "draft_of", "draft_src", "published_to", "source_uid", "publish_pending", "mirror_of", "mirror_cursor", "mirror_at", "mirror_actor", "mirror_lost_at", "area", "space_uid"];
const PLAN_ROW_SELECT = `${PLAN_ROW_COLS.join(", ")}, ${coCol()}`;
export const planRow = (s, name) => smemo(s.db, `pr|${name}`, () => s.db.prepare(`select ${PLAN_ROW_SELECT} from plans where name = ?`).get(name) ?? null);
// plans rows for a list of plans in one query into the readScope cache (pr| is the same set of columns as planRow)
function warmPlanRows(s, names) {
    const c = scache(s.db); if (!c) return;
    const miss = [...new Set(names)].filter((n) => !c.has(`pr|${n}`)); if (!miss.length) return;
    const ph = miss.map(() => "?").join(", ");
    const seen = new Set();
    for (const r of s.db.prepare(`select ${PLAN_ROW_SELECT} from plans where name in (${ph})`).all(...miss)) { seen.add(r.name); if (!c.has(`pr|${r.name}`)) c.set(`pr|${r.name}`, r); }
    for (const n of miss) if (!seen.has(n) && !c.has(`pr|${n}`)) c.set(`pr|${n}`, null);
}
// the right to command cmd (command names are in authz.mjs); "no plan X" is an invisible plan, which for the service does not exist
// the spaces and the actor's grants (spaces.mjs), through the readScope cache: they depend on the actor and on the base generation
// whether the actor sees the plan row: the plan's own visibility and the closed spaces on the path of its space (the owner sees their plan
// anyway — a BOT does not: its role is the lower of its own and its lead's, so a bot that sees nothing sees no plan, even the one it created;
// the same holds in authz.authorize, where the plan's space role comes from roleIn through spaceModel)
const vis = (s, ctx, row) => { const a = ctx?.actor; if (!visible(a, row)) return false; if (!a || !row) return true; if (ownsPlan(row, a) && !a.bot) return true; return roleIn(spaceModel(s, ctx), a, row.space_uid) != null; };
// the spaces and the actor's grants, in the readScope cache (the model depends on the actor and on the base generation). A bot's model also
// carries its lead's grants as model.lead: roleIn takes the lower of the two roles, so the cap of a bot is in one place (spaces.mjs)
const spaceModel = (s, ctx) => smemo(s.db, `sm|${actorKey(ctx)}`, () => {
    const m = loadSpaceModel(s.db, ctx.actor);
    if (ctx.actor?.bot && ctx.actor.lead?.id != null) m.lead = { spaces: m.spaces, grants: loadGrants(s.db, { id: ctx.actor.lead.id }) };
    return m;
});
export function allow(s, ctx, cmd, name = null, extra = {}) {
    const row = name ? planRow(s, name) : null;
    // the actor's role in the plan's space (a plan without a space is in the root); no actor (local mode): roles are not asked
    if (ctx.actor && row && extra.spaceRole === undefined) extra = { ...extra, spaceRole: roleIn(spaceModel(s, ctx), ctx.actor, row.space_uid) };
    const e = authorize(ctx.actor, cmd, row, extra);
    if (e) fail(e.startsWith("no plan ") ? "not_found" : "forbidden", e, { authz: true });
}
// whether the plan is closed: the last plan_closes record is close (→ { at, why, forced }), otherwise null
const closedOf = (s, name) => smemo(s.db, `cl|${name}`, () => { const r = s.db.prepare(`select ev, at, why, forced from plan_closes where plan_uid = ${PU} order by id desc limit 1`).get(name);
    return r?.ev === "close" ? { at: r.at, why: r.why, ...(r.forced ? { forced: r.forced.split(",") } : {}) } : null; });
// closes of several plans in one query (the first row per plan is the last by id)
function warmClosed(db, names) {
    const c = scache(db); if (!c) return;
    const miss = [...new Set(names)].filter((n) => !c.has(`cl|${n}`)); if (!miss.length) return;
    const ph = miss.map(() => "?").join(", ");
    const seen = new Set();
    for (const r of db.prepare(`select p.name g, c.ev, c.at, c.why, c.forced from plan_closes c join plans p on p.uid = c.plan_uid where p.name in (${ph}) order by p.name, c.id desc`).all(...miss)) {
        if (seen.has(r.g)) continue; seen.add(r.g);
        c.set(`cl|${r.g}`, r.ev === "close" ? { at: r.at, why: r.why, ...(r.forced ? { forced: r.forced.split(",") } : {}) } : null);
    }
    for (const n of miss) if (!seen.has(n)) c.set(`cl|${n}`, null);
}
const CLOSED_HINT = (s, n) => `plan ${n} is closed (${closedOf(s, n).at}): writing to it only after aiplan reopen ${n} --why "…"`;
// visible plans (in order of creation)
// a removed mirror (published_to = MIRROR_REMOVED) is outside the lists: its journal rows stay (triggers), and a repeated aiplan mirror brings it back
export const MIRROR_REMOVED = "mirror-removed";
// a mirror whose access is lost is also outside the views (only plans/mirror with a mark and an explicit ls/show)
export const planNames = (s, ctx) => smemo(s.db, `pn|${actorKey(ctx)}`, () => s.db.prepare(`select name, owner_user_id, visibility, ${coCols()} from plans where published_to is distinct from ? and mirror_lost_at is null order by created_at`).all(MIRROR_REMOVED).filter((p) => vis(s, ctx, p)).map((r) => r.name));
// plans that are not closed: Hanging, /all, people's load; Done and report go over all (planNames), minus drafts
const openNames = (s, ctx) => smemo(s.db, `on|${actorKey(ctx)}`, () => {
    const names = new Set(planNames(s, ctx));
    const drafts = new Set(s.db.prepare("select name from plans where draft_of is not null or published_to is not null").all().map((r) => r.name));
    warmClosed(s.db, [...names]); // closes of all visible plans in one query, then closedOf takes them from the cache
    return [...names].filter((n) => !closedOf(s, n) && !drafts.has(n));
});
// a closed plan is only read
export const READ_CMDS = new Set(["ls", "show", "export", "check", "slip", "build", "sql"]);
// entry into a plan for command cmd: the right → the plan exists → a closed one is only read. Every operation starts with it; the CLI calls it
// right after choosing the plan, so that the order of refusals (rights, no plan, closed, before argument parsing) stays as before
// auth is the command for the rights check, if it differs from cmd (a dry run of apply is a read: anyone who sees the plan sees the difference)
export function openPlan(s, ctx, cmd, name, { auth = cmd } = {}) {
    allow(s, ctx, auth, name);
    const plan = loadPlan(s.db, name);
    const events = loadEvents(s.db, name);
    if (!READ_CMDS.has(cmd)) notMirror(s, name, cmd);
    if (closedOf(s, name) && !READ_CMDS.has(cmd)) fail("conflict", `${cmd}: ${CLOSED_HINT(s, name)}`);
    // race regression: the point "plan read, write ahead" (s.afterRead is for tests only: here a neighbour tries to rename a stage)
    if (!READ_CMDS.has(cmd)) s.afterRead?.(cmd, name);
    return { plan, events };
}
// a mirror is a copy of a server plan: a write to it goes to the server (the CLI route), the core does not accept it
function notMirror(s, name, cmd) {
    const m = s.db.prepare("select mirror_of from plans where name = ?").get(name)?.mirror_of;
    if (m) fail("conflict", `${cmd}: plan ${name} is a mirror of ${m}, write to the server (PLAN_URL)`);
}
// a plan's stage by address (key, uuid, former key) → current key; missing gives not_found
const need = (plan, k, s = null) => { const key = s ? resolveItem(s, plan, k) : plan.items.some((i) => i.key === k) ? k : null; if (!key) fail("not_found", `no stage ${k}`); return key; };

// ── addresses: current slug → former (names) → uid ──────────────────────────────────────────────────────────────
// Current names are in the tables themselves; our own former ones are in names (place = 'local', current = 0), and live until the slug is taken again (until).
// A slug in uuid form is forbidden: a uuid in an address is always a uid
const nowIso = () => new Date().toISOString();
// the slug is taken again: the former address with it leads nowhere any more
function releaseSlug(db, kind, scope, slug) { db.prepare("update names set until = ? where kind = ? and scope = ? and slug = ? and place = 'local' and until is null").run(nowIso(), kind, scope ?? "", slug); }
function addAlias(db, kind, scope, slug, uid, place = "local") {
    releaseSlug(db, kind, scope, slug);
    db.prepare("insert into names (kind, slug, scope, uid, place, current, seen_at) values (?, ?, ?, ?, ?, 0, ?)").run(kind, slug, scope ?? "", uid, place, nowIso());
}
// former address → uid: our own (local) before the server's names (a mirror has the server's names: a copy has none of its own)
// ⚠️ An empty address is cut off HERE, at the boundary: a command without a key (`aiplan show --plan P`) brought `undefined`, and
// the database driver failed on binding the parameter: a stack trace instead of a hint, and so for any command with an address, not only `show`.
const aliasUid = (db, kind, scope, slug) => (typeof slug !== "string" || !slug ? null : db.prepare(`select uid from names where kind = ? and scope = ? and slug = ? and current = 0 and until is null order by place = 'local' desc, seen_at desc, seq desc limit 1`).get(kind, scope ?? "", slug)?.uid ?? null);
// ── the server's name directory: name ↔ uid ↔ place of everything met in its answers (plans, ls, hanging, feed, show, mirror), without
// the content. A new name is current (current = 1), a former one is an alias (current = 0); a slug the server gave to another entity is
// released (until). A cache: if the base is busy the write is skipped (busy 200 ms), the command neither waits nor fails
export function observeNames(s, place, seen) {
    if (!place || !seen?.length) return;
    // a busy base gives lock_timeout: a writer holds an advisory lock for the whole
    // transaction (PG_WRITE_LOCK); the name directory is a convenience, not worth waiting for someone else's commit (lock_timeout=0 by default, which waits forever)
    s.db.exec("set lock_timeout = '200ms'");
    try { tx(s.db, () => { for (const x of seen) observe1(s.db, place, x); }); }
    catch (e) { if (!/locked|busy|lock timeout/i.test(String(e?.message))) throw e; }
    finally { s.db.exec("set lock_timeout = 0"); }
}
function observe1(db, place, { kind, slug, scope = "", uid }) {
    if (!["plan", "item", "track"].includes(kind) || typeof uid !== "string" || !UUID_RE.test(uid) || typeof slug !== "string" || !slug) return;
    const u = uid.toLowerCase(), sc = scope ? String(scope).toLowerCase() : "", now = nowIso();
    const ord = "seq";
    const cur = db.prepare(`select ${ord} r, slug from names where place = ? and kind = ? and uid = ? and current = 1`).get(place, kind, u);
    if (cur?.slug === slug) { db.prepare(`update names set seen_at = ? where ${ord} = ?`).run(now, cur.r); return; }
    if (cur) db.prepare(`update names set current = 0, seen_at = ? where ${ord} = ?`).run(now, cur.r);
    db.prepare("update names set current = 0, until = ? where place = ? and kind = ? and scope = ? and slug = ? and uid <> ? and until is null").run(now, place, kind, sc, slug, u);
    const back = db.prepare(`select ${ord} r from names where place = ? and kind = ? and uid = ? and slug = ? and current = 0`).get(place, kind, u, slug);
    if (back) db.prepare(`update names set current = 1, until = null, seen_at = ? where ${ord} = ?`).run(now, back.r);
    else db.prepare("insert into names (kind, slug, scope, uid, place, current, seen_at) values (?, ?, ?, ?, ?, 1, ?)").run(kind, slug, sc, u, place, now);
}
// plan names of server place from the directory (current) that are not among our own plans of this base: for "plan/key" links on the page
export const directoryPlans = (s, place) => s.db.prepare("select distinct slug from names where place = ? and kind = 'plan' and current = 1 and until is null and slug not in (select name from plans) order by slug").all(place).map((r) => r.slug);
// a server entity by the directory: a plan (name, former name, uuid) or "plan/key", "plan:track" → { kind, plan, key?, uid, place, by }:
// the current names on the server, by is current (the address is current) or alias. place: only this place; missing gives null
export function lookupName(s, addr, place = null) {
    if (typeof addr !== "string" || !addr) return null;
    const P = place ? " and place = ?" : "", pa = place ? [place] : [];
    const curOf = (kind, uid) => s.db.prepare(`select slug, scope, place from names where kind = ? and uid = ? and current = 1${P} order by seen_at desc limit 1`).get(kind, uid, ...pa);
    const bySlug = (kind, scope, slug) => s.db.prepare(`select uid, current from names where kind = ? and scope = ? and slug = ? and until is null${P} order by current desc, seen_at desc limit 1`).get(kind, scope, slug, ...pa);
    const plan = (a) => {
        const hit = UUID_RE.test(a) ? { uid: a.toLowerCase(), current: 1 } : bySlug("plan", "", a);
        const c = hit && curOf("plan", hit.uid);
        return c ? { uid: hit.uid, plan: c.slug, place: c.place, by: c.slug === a ? "current" : "alias" } : null;
    };
    for (const [sep, kind] of [["/", "item"], [":", "track"]]) {
        const at = addr.indexOf(sep);
        if (at <= 0) continue;
        const p = plan(addr.slice(0, at)), k = addr.slice(at + 1);
        if (!p) return null;
        const hit = UUID_RE.test(k) ? { uid: k.toLowerCase() } : bySlug(kind, p.uid, k);
        const c = hit && curOf(kind, hit.uid);
        return c ? { kind, plan: p.plan, key: c.slug, uid: hit.uid, place: c.place, by: p.by === "current" && c.slug === k ? "current" : "alias" } : null;
    }
    if (UUID_RE.test(addr)) {
        for (const kind of ["item", "track"]) {
            const c = curOf(kind, addr.toLowerCase());
            if (!c) continue;
            const pl = s.db.prepare(`select slug from names where kind = 'plan' and uid = ? and current = 1${P}`).get(c.scope, ...pa);
            if (pl) return { kind, plan: pl.slug, key: c.slug, uid: addr.toLowerCase(), place: c.place, by: "alias" };
        }
    }
    const p = plan(addr);
    return p ? { kind: "plan", ...p } : null;
}
// a plan by address (name, uuid, former name) → { name, uid, by: name|uid|alias } or null (missing or not visible to the account)
export function resolvePlan(s, ctx, addr) {
    if (typeof addr !== "string" || !addr) return null;
    let row = s.db.prepare(`select name, uid, owner_user_id, visibility, ${coCols()} from plans where name = ?`).get(addr), by = "name";
    if (!row && UUID_RE.test(addr)) { row = s.db.prepare(`select name, uid, owner_user_id, visibility, ${coCols()} from plans where uid = ?`).get(addr.toLowerCase()); by = "uid"; }
    if (!row) { const u = aliasUid(s.db, "plan", "", addr); if (u) { row = s.db.prepare(`select name, uid, owner_user_id, visibility, ${coCols()} from plans where uid = ?`).get(u); by = "alias"; } }
    return row && vis(s, ctx, row) ? { name: row.name, uid: row.uid, by } : null;
}
// a (live) stage of the plan by address: key, uuid, former key → current key or null
export function resolveItem(s, plan, addr) {
    if (plan.items.some((i) => i.key === addr)) return addr;
    const u = UUID_RE.test(addr ?? "") ? addr.toLowerCase() : aliasUid(s.db, "item", plan.uid, addr);
    return plan.items.find((i) => i.uid === u)?.key ?? null;
}
function resolveTrack(s, plan, addr) {
    if (plan.tracks.some((t) => t.key === addr)) return addr;
    const u = UUID_RE.test(addr ?? "") ? addr.toLowerCase() : aliasUid(s.db, "track", plan.uid, addr);
    return plan.tracks.find((t) => t.uid === u)?.key ?? null;
}
// a person by address: key, former key → current key or null
export function resolvePerson(s, addr) {
    if (s.db.prepare("select 1 from people where key = ?").get(addr)) return addr;
    const u = UUID_RE.test(addr ?? "") ? addr.toLowerCase() : aliasUid(s.db, "person", "", addr);
    return u ? s.db.prepare("select key from people where uid = ?").get(u)?.key ?? null : null;
}
// any address → an entity: "plan/key" is a stage, "plan:track" a track, a uuid is a plan, a stage, a track, a journal record or a person,
// otherwise a plan (name or former name). The answer has current addresses: { kind: plan|item|track|event|log|close|person, uid, plan?, key?,
// removed?, record? }; missing or the plan not visible to the account gives null
export function resolveAny(s, ctx, addr) {
    if (typeof addr !== "string" || !addr || addr.length > 200) return null;
    const plan = (n) => { const r = resolvePlan(s, ctx, n); return r ? loadPlan(s.db, r.name) : null; };
    for (const [sep, kind] of [["/", "item"], [":", "track"]]) {
        const at = addr.indexOf(sep);
        if (at <= 0) continue;
        const p = plan(addr.slice(0, at));
        if (!p) return null;
        // <plan>/Q-<n> is a question (a stage key of this form is not created)
        const qm = kind === "item" ? QUESTION_RE.exec(addr.slice(at + 1)) : null;
        if (qm && !p.items.some((i) => i.key === addr.slice(at + 1))) {
            const q = questionsOf(s.db, [p.uid]).find((x) => x.n === Number(qm[1]));
            return q ? { kind: "question", plan: p.name, uid: q.uid, id: q.id, n: q.n, record: qView(s, ctx, authors(s), q) } : null;
        }
        // <plan>/P-<n> is a pilot (a stage key of this form is not created)
        const pm = kind === "item" ? PILOT_RE.exec(addr.slice(at + 1)) : null;
        if (pm && !p.items.some((i) => i.key === addr.slice(at + 1))) {
            const x = pilotsOf(s.db, [p.uid]).find((y) => y.n === Number(pm[1]));
            return x ? { kind: "pilot", plan: p.name, uid: x.uid, id: x.id, n: x.n, record: pilotView(s, ctx, authors(s), x) } : null;
        }
        const k = (kind === "item" ? resolveItem : resolveTrack)(s, p, addr.slice(at + 1));
        if (!k) return null;
        return { kind, plan: p.name, key: k, uid: (kind === "item" ? p.items : p.tracks).find((x) => x.key === k).uid };
    }
    if (!UUID_RE.test(addr)) { const r = resolvePlan(s, ctx, addr); return r ? { kind: "plan", plan: r.name, uid: r.uid } : null; }
    const u = addr.toLowerCase();
    const seen = (name) => { const r = s.db.prepare(`select name, owner_user_id, visibility, ${coCols()} from plans where name = ?`).get(name); return r && vis(s, ctx, r) ? r.name : null; };
    const p0 = s.db.prepare("select name from plans where uid = ?").get(u);
    if (p0) { const n = seen(p0.name); return n ? { kind: "plan", plan: n, uid: u, title: s.db.prepare("select title from plans where uid = ?").get(u).title } : null; }
    for (const t of ["items", "tracks"]) {
        const r = s.db.prepare(`select plan, key, removed_at, removed_key from ${t} where uid = ?`).get(u);
        if (!r) continue;
        const n = seen(r.plan);
        return n ? { kind: t === "items" ? "item" : "track", plan: n, key: r.removed_at ? r.removed_key : r.key, uid: u, ...(r.removed_at ? { removed: r.removed_at } : {}) } : null;
    }
    for (const [t, kind] of [["events", "event"], ["logs", "log"], ["plan_closes", "close"]]) {
        const r = s.db.prepare(`select r.*, p.name pname${t === "plan_closes" ? "" : `, ${ITEM_KEY("i", t === "events" ? "r.key" : "r.item")} cur, i.removed_at gone`} from ${t} r left join plans p on p.uid = r.plan_uid${t === "plan_closes" ? "" : " left join items i on i.uid = r.item_uid"} where r.uid = ?`).get(u);
        if (!r) continue;
        const n = r.pname && seen(r.pname);
        if (!n) return null;
        const { pname, cur, gone, plan_uid, item_uid, who_uid, ...rec } = r;
        return { kind, plan: n, ...(cur ? { key: cur } : {}), ...(gone ? { removed: gone } : {}), uid: u, record: { ...rec, plan: n, ...(t === "events" ? { key: cur } : t === "logs" ? { item: cur ?? null } : {}) } };
    }
    // a question by its own uid and by the uid of a continuation record (answer, withdrawal, redirect)
    const qr = s.db.prepare("select plan_uid, uid from questions where uid = ? union all select q.plan_uid, q.uid from question_events x join questions q on q.uid = x.question_uid where x.uid = ?").get(u, u);
    if (qr) {
        const n = seen(s.db.prepare("select name from plans where uid = ?").get(qr.plan_uid)?.name);
        const q = n && questionsOf(s.db, [qr.plan_uid]).find((x) => x.uid === qr.uid);
        return q ? { kind: "question", plan: n, uid: q.uid, id: q.id, n: q.n, ...(q.uid !== u ? { event: u } : {}), record: qView(s, ctx, authors(s), q) } : null;
    }
    // a pilot by its own uid and by the uid of a continuation record (check, outcome)
    const pp = s.db.prepare("select plan_uid, uid from pilots where uid = ? union all select y.plan_uid, y.uid from pilot_events x join pilots y on y.uid = x.pilot_uid where x.uid = ?").get(u, u);
    if (pp) {
        const n = seen(s.db.prepare("select name from plans where uid = ?").get(pp.plan_uid)?.name);
        const x = n && pilotsOf(s.db, [pp.plan_uid]).find((y) => y.uid === pp.uid);
        return x ? { kind: "pilot", plan: n, uid: x.uid, id: x.id, n: x.n, ...(x.uid !== u ? { event: u } : {}), record: pilotView(s, ctx, authors(s), x) } : null;
    }
    const pr = s.db.prepare("select key, name, kind from people where uid = ?").get(u);
    return pr ? { kind: "person", key: pr.key, uid: u, name: pr.name } : null;
}
// a permanent link /s/<uuid> → the page's current address: a plan (and its track, a removed stage) goes to /p/<plan>, a stage and a journal record
// of a stage to /p/<plan>#<key>; not a plan and not a stage (a person), missing or not visible gives null (404, without a sign of existence)
export function permalink(s, ctx, uid) {
    if (typeof uid !== "string" || !UUID_RE.test(uid)) return null;
    const r = resolveAny(s, ctx, uid);
    if (!r?.plan) return null;
    const p = `/p/${encodeURIComponent(r.plan)}`;
    // a question opens in the Questions window, on its row
    if (r.kind === "question") return { kind: "redirect", href: `/questions?state=${r.record.state === "open" ? "open" : "done"}#q-${encodeURIComponent(r.plan)}-${r.n}` };
    // a pilot opens in the Pilots window, on its card
    if (r.kind === "pilot") return { kind: "redirect", href: `/pilots?state=${r.record.state === "open" ? "open" : "closed"}#p-${encodeURIComponent(r.plan)}-${r.n}` };
    return { kind: "redirect", href: r.key && !r.removed && r.kind !== "track" ? `${p}#${encodeURIComponent(r.key)}` : p };
}
// slug: not in uuid form (so an address is not confused with a uid)
const notUuid = (what, x) => { if (UUID_RE.test(String(x))) fail("invalid", `${what} ${x}: uuid form is not allowed: such an address reads as a uid`); return x; };
export const KEY_RE = /^[\w.~-]{1,64}$/;
const newKey = (what, k) => { if (typeof k !== "string" || !KEY_RE.test(k)) fail("invalid", `${what}: a key from [A-Za-z0-9_.~-], up to 64 characters`); if (QUESTION_RE.test(k)) fail("invalid", `${what} ${k}: the form Q-<n> is a question's address`);
    if (PILOT_RE.test(k)) fail("invalid", `${what} ${k}: the form P-<n> is a pilot's address`); return notUuid(what, k); };
// a plan without the foreign key check during a rename: the FKs tracks/items.plan hang on plans.name, while the plan_closes journal
// (a snapshot of the name) is not rewritten by a rename: the journal FK is dropped in the schema (the link is plan_uid), the others are deferred until commit
function withoutFk(db, fn) {
    // the FKs in the schema are deferrable initially immediate: deferred until commit, where both sides of the rename are already brought together
    if (OPEN_TX.has(db)) { db.exec("set constraints all deferred"); return fn(); }
    db.exec("begin"); OPEN_TX.add(db);
    // the same writer lock as in tx(): without it rename would bypass serialization (see PG_WRITE_LOCK)
    try { db.exec(`select pg_advisory_xact_lock(${PG_WRITE_LOCK})`); db.exec("set constraints all deferred"); const r = fn(); db.exec("commit"); return r; }
    catch (e) { db.exec("rollback"); throw e; } finally { OPEN_TX.delete(db); scopeClear(db); }
}
// rename a plan: the uid stays, the journal is not touched (it is read by uid), the former name is an alias until it is taken
// the check and the write are one transaction (the foreign key check is deferred until commit)
export function renamePlan(s, ctx, name, to) {
    return withoutFk(s.db, () => tx(s.db, () => {
        openPlan(s, ctx, "rename", name);
        const r = planRow(s, name);
        // a draft: the new name is also a draft's (with ~, in its account's space, not in uuid form), like --as of aiplan draft
        if (r.draft_of) { planName(to); notUuid("plan name", to); if (!to.includes("~")) fail("invalid", `rename: ${name} is a draft, the name is <plan>~<key> (${DRAFT_ONLY})`); if (to !== name) draftAs(s, ctx, r.draft_of, to); }
        else newPlanName(to);
        if (to === name) fail("invalid", `rename: the plan is already called ${name}`);
        noPlan(s, to);
        renameRowTx(s, name, to, r.uid, { alias: true });
        return { name: to, from: name, uid: r.uid };
    }));
}
// the plan's row under a new name (and its structure); alias: the former name becomes our own alias (a mirror: the names are the server's, in the directory)
function renameRow(s, name, to, uid, { alias }) { withoutFk(s.db, () => tx(s.db, () => renameRowTx(s, name, to, uid, { alias }))); }
function renameRowTx(s, name, to, uid, { alias }) {
    s.db.prepare("update plans set name = ? where name = ?").run(to, name);
    for (const t of ["tracks", "items"]) s.db.prepare(`update ${t} set plan = ? where plan = ?`).run(to, name);
    // derived addresses of links to the plan's stages come from the uid (rows without a uid by text: a migration fills them in by the new name)
    for (const { uid: u } of s.db.prepare("select uid from items where plan = ?").all(to)) deriveItemAddr(s.db, u);
    for (const t of ["waits", "item_mr"]) s.db.prepare(`update ${t} set plan = ? where plan = ? and item_uid is null`).run(to, name);
    s.db.prepare("update plans set draft_of = ? where draft_of_uid = ? and draft_src is null").run(to, uid);
    releaseSlug(s.db, "plan", "", to);
    if (alias) addAlias(s.db, "plan", "", name, uid);
}
// change a stage's key: the uid stays, so the journal, "waits", the target and the baseline follow it; the former key is an alias in the plan
function rekeyItemTx(s, ctx, name, key, to) {
    const { plan } = openPlan(s, ctx, "rekey", name);
    const k = need(plan, key, s);
    newKey("rekey", to);
    if (to === k) fail("invalid", `rekey: the stage is already ${name}/${k}`);
    if (plan.items.some((i) => i.key === to)) fail("conflict", `rekey: key ${to} is already in ${name}`);
    const u = plan.items.find((i) => i.key === k).uid;
    tx(s.db, () => {
        // links to the stage go by uid and do not change; only the derived address is rewritten
        s.db.prepare("update items set key = ? where uid = ?").run(to, u);
        deriveItemAddr(s.db, u);
        // goal and milestone are the same thing (goal is the old name): renaming the milestone carries both columns (milestone is empty or equals the key)
        s.db.prepare("update plans set goal = ?, milestone = case when milestone is null or milestone = ? then ? else milestone end where name = ? and goal = ?").run(to, k, to, name, k);
        releaseSlug(s.db, "item", plan.uid, to);
        addAlias(s.db, "item", plan.uid, k, u);
    });
    return { plan: name, key: to, from: k, uid: u };
}
function rekeyTrackTx(s, ctx, name, key, to) {
    const { plan } = openPlan(s, ctx, "rekey", name);
    const k = resolveTrack(s, plan, key);
    if (!k) fail("not_found", `no track ${key}`);
    newKey("rekey", to);
    if (to === k) fail("invalid", `rekey: the track is already ${name}:${k}`);
    if (plan.tracks.some((t) => t.key === to)) fail("conflict", `rekey: track ${to} is already in ${name}`);
    const u = plan.tracks.find((t) => t.key === k).uid;
    tx(s.db, () => {
        s.db.prepare("update tracks set key = ? where uid = ?").run(to, u);
        // stages refer to the track by uid: the derived address is rewritten, for removed ones too (a transfer carries them with the track's address)
        s.db.prepare("update items set track = ? where track_uid = ?").run(to, u);
        releaseSlug(s.db, "track", plan.uid, to);
        addAlias(s.db, "track", plan.uid, k, u);
    });
    return { plan: name, key: to, from: k, uid: u };
}
// change a person's key (the right is as for editing the directory: one's own row or admin): the assignee of stages, their days off, their agents
// (<key>.<name> → <new>.<name>) follow it; the journals read the person by uid, the agent through the former key
function rekeyPersonTx(s, ctx, key, to) {
    const k = resolvePerson(s, key);
    allow(s, ctx, "person", null, { personKey: k ?? key });
    if (!k) fail("not_found", `no person ${key} (aiplan people)`);
    const row = s.db.prepare("select uid, kind from people where key = ?").get(k);
    if (row.kind !== "human") fail("invalid", `rekey: ${k} is an agent; an agent's key is <owner>.<name> and changes together with the owner`);
    newKey("person --rekey", to);
    if (to.includes(".")) fail("invalid", `person ${to}: a key without a dot (a dot is for agents: <owner>.<name>)`);
    if (s.db.prepare("select 1 from people where key = ?").get(to)) fail("conflict", `key ${to} is already taken`);
    // an agent's key is <owner>.<name>; an agent with its own key (a former assignee merged into an agent during the move) keeps its key
    const agents = s.db.prepare("select key, uid from people where kind = 'agent' and owner_key = ?").all(k).filter((a) => a.key.startsWith(`${k}.`));
    for (const a of agents) if (s.db.prepare("select 1 from people where key = ?").get(`${to}${a.key.slice(k.length)}`)) fail("conflict", `agent key ${to}${a.key.slice(k.length)} is already taken`);
    tx(s.db, () => {
        // people_off refers to people(key): both sides are edited, the check is at commit (on PG the FK in the schema is deferrable)
        s.db.exec("set constraints all deferred");
        s.db.prepare("update people set key = ? where uid = ?").run(to, row.uid);
        s.db.prepare("update people_off set person = ? where person_uid = ?").run(to, row.uid);
        // the assignee of our own plans goes by uid, the derived address is rewritten. In a mirror and a published copy the assignee is a person
        // of the server (the address is their key there); the person of this base with the former key is no longer named by it: the link is dropped, the address stays
        s.db.prepare(`update items set who = ? where who_uid = ? and plan in (${OWN_PLANS})`).run(to, row.uid);
        s.db.prepare(`update items set who_uid = null where who_uid = ? and plan not in (${OWN_PLANS})`).run(row.uid);
        s.db.prepare("update people set owner_key = ? where owner_key = ?").run(to, k);
        releaseSlug(s.db, "person", "", to);
        addAlias(s.db, "person", "", k, row.uid);
        for (const a of agents) {
            const ak = `${to}${a.key.slice(k.length)}`;
            s.db.prepare("update people set key = ?, name = case when name = key then ? else name end where uid = ?").run(ak, ak, a.uid);
            // the agent's assignments go by uid: the derived address is the new key
            for (const t of ["plans", "tracks", "items"]) s.db.prepare(`update ${t} set agent = ? where agent_uid = ?`).run(ak, a.uid);
            releaseSlug(s.db, "person", "", ak);
            addAlias(s.db, "person", "", a.key, a.uid);
        }
    });
    reloadStore(s);
    return { key: to, from: k, uid: row.uid };
}

// The move to the shared service: people of the local base get gateway accounts (map: [{ key, id, email? }] → people.account_id / email);
// owner is the key of the person whose account becomes the owner of our own plans without an owner (mirrors and published copies are not ours: their
// owner is on the server); if there are such plans and owner is not named, it is refused (we do not pick an owner silently). If a person's account changed (a repeat
// with another id), the plans of the former account pass to the new one. merge: [{ from, to }]: stages of our own plans with assignee from (by uid) get
// the address and uid of to, and from itself becomes an agent with owner to (if from has an account, it is a person: refused). The journals are not touched: records
// stay with whoever made them (logs.who_uid is from, actor_user_id is the former account). Only the owner of the local base (without PLAN_ACTOR)
const ACCOUNT_KEY_RE = /^[\w-]{1,64}$/;
const EMAIL_RE = /^[^\s@,:]{1,64}@[^\s@,:]+\.[^\s@,:.]+$/;
const OWNERLESS = "select name from plans where owner_user_id is null and mirror_of is null and published_to is null";
function migrateIdentityTx(s, ctx, { map = [], merge = [], owner = null } = {}) {
    if (ctx.actor) fail("forbidden", "no rights: migrate-identity is only for the owner of the local base, without PLAN_ACTOR", { authz: true });
    if (!map.length && !merge.length && !owner) fail("bad_request", "migrate-identity: --map, --merge and/or --owner is needed");
    const person = (k, what) => {
        const r = s.db.prepare("select key, uid, kind, account_id, email from people where key = ?").get(k);
        if (!r) fail("not_found", `migrate-identity: no person ${k} (${what}; aiplan people)`);
        if (r.kind !== "human") fail("invalid", `migrate-identity: ${k} is an agent, not a person (${what})`);
        return r;
    };
    const ids = new Set(), keys = new Set();
    const mapped = map.map(({ key, id, email }) => {
        const p = person(key, "--map");
        if (typeof id !== "string" || !ACCOUNT_KEY_RE.test(id)) fail("bad_request", `migrate-identity: ${key}=${id ?? ""}: an account id from [A-Za-z0-9_-], up to 64 characters`);
        if (email != null && email !== "" && !EMAIL_RE.test(email)) fail("bad_request", `migrate-identity: ${key}=${id}:${email}: an email of the form name@domain`);
        if (ids.has(id)) fail("bad_request", `migrate-identity: account ${id} twice in --map`);
        if (keys.has(key)) fail("bad_request", `migrate-identity: ${key} twice in --map`);
        ids.add(id); keys.add(key);
        const other = s.db.prepare("select key from people where account_id = ? and key <> ?").get(id, key);
        if (other) fail("conflict", `migrate-identity: account ${id} already belongs to ${other.key}`);
        return { key, uid: p.uid, id, email: email || null, was: p.account_id ?? null };
    });
    const merges = merge.map(({ from, to }) => {
        if (from === to) fail("bad_request", `migrate-identity: --merge ${from}=${to}: into itself`);
        const f = person(from, "--merge"), t = person(to, "--merge");
        // people are not merged: from with an account is a real person, not an agent assignee
        if (f.account_id || keys.has(from)) fail("invalid", `migrate-identity: --merge ${from}=${to}: ${from} has a gateway account${f.account_id ? ` (${f.account_id})` : " (in --map)"}: this is a person, we do not merge people`);
        return { from: f, to: t };
    });
    if (new Set(merges.map((m) => m.from.key)).size !== merges.length) fail("bad_request", "migrate-identity: one assignee twice in --merge");
    if (merges.some((m) => merges.some((x) => x.from.key === m.to.key))) fail("bad_request", "migrate-identity: --merge as a chain (to is also a from): name the final person");
    const ownerless = s.db.prepare(`${OWNERLESS} order by created_at`).all().map((r) => r.name);
    let ownerId = null;
    if (owner) {
        const p = person(owner, "--owner");
        ownerId = mapped.find((m) => m.key === owner)?.id ?? p.account_id ?? null;
        if (!ownerId) fail("bad_request", `migrate-identity: --owner ${owner} has no account; add --map ${owner}=<id>[:<email>]`);
    } else if (map.length && ownerless.length)
        fail("bad_request", `migrate-identity: plans without an owner: ${ownerless.length} (${ownerless.slice(0, 5).join(", ")}${ownerless.length > 5 ? ", …" : ""}): name the owner: --owner <person key>`);
    for (const m of mapped) s.db.prepare("update people set account_id = ?, email = coalesce(?, email) where uid = ?").run(m.id, m.email, m.uid);
    // the account changed: plans of the former one pass to the new one (otherwise they would stay with an id that no person of the base has any more)
    const moved = mapped.filter((m) => m.was && m.was !== m.id).map((m) => ({ key: m.key, from: m.was, to: m.id,
        plans: s.db.prepare("update plans set owner_user_id = ? where owner_user_id = ? and mirror_of is null").run(m.id, m.was).changes }));
    if (ownerId) s.db.prepare(`update plans set owner_user_id = ? where name in (${OWNERLESS})`).run(ownerId);
    // from is an agent assignee (claude): its stages go to person to, and from itself becomes an agent with owner to: the journal (a log entry
    // --who from, PLAN_AGENT=from) shows as a record of an agent with an owner, and it can no longer be a stage's assignee
    const merged = merges.map(({ from, to }) => {
        const items = s.db.prepare(`update items set who = ?, who_uid = ? where who_uid = ? and removed_at is null and plan in (${OWN_PLANS})`).run(to.key, to.uid, from.uid).changes;
        s.db.prepare("update people set kind = 'agent', owner_key = ? where uid = ?").run(to.key, from.uid);
        s.db.prepare("update people set owner_key = ? where owner_key = ?").run(to.key, from.key); // the agents of from become agents of to
        return { from: from.key, to: to.key, items };
    });
    reloadStore(s);
    return { mapped: mapped.map(({ key, id, email, was }) => ({ key, id, email, was })), owner: owner ? { key: owner, id: ownerId } : null, owned: ownerId ? ownerless : [], moved, merged };
}

// a write by a uid taken at read time must touch exactly one row: 0 means the entity was renamed / removed between the read and the write
const same = (r, what) => { if (r.changes !== 1) fail("conflict", `${what}: changed while the write was going on (renamed or removed): repeat the command`); return r; };
// ── input shape: the plan name and the structure (import, apply), before calculation and write; a refusal is invalid ──────────────
export const EVENTS = new Set(["start", "review", "wait", "mr", "deployed", "done", "shift", "drop", "hitch", "accept", "reject"]);
// acceptance (010): how a stage's result is confirmed (items.check_kind) and the evidence an accept carries (events.effect, 1…max)
export const CHECK_KINDS = ["mr", "protocol", "schema", "research", "decision"];
export const EVIDENCE_MAX = 2000;
// the cost of a hitch (hitch --cost): working days, fractional, (0, HITCH_COST_MAX]
export const HITCH_COST_MAX = 1000;
export const costOk = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= HITCH_COST_MAX;
// chat is a write through the chat bridge (plan-chat-answer): the identity is the addressee from the directory, written on the shared service
export const VIAS = new Set(["ui", "cli", "agent", "chat", "legacy"]);
const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const isStr = (x) => typeof x === "string" && x.length > 0;
const optStr = (x) => x == null || typeof x === "string";
// a color is #hex only: it goes into the page's style attributes, so anything else (red;background:url(…)) is refused on write
// and replaced by the default on read (rows written before the check)
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const colorOk = (x) => x == null || (typeof x === "string" && COLOR_RE.test(x));
const colorOr = (x, d) => (typeof x === "string" && COLOR_RE.test(x) ? x : d);
function needColor(c) { if (!colorOk(c)) fail("invalid", `color ${String(c).slice(0, 40)}: #hex`); }
function planName(name) {
    if (typeof name !== "string" || !PLAN_NAME_RE.test(name)) fail("invalid", `plan name ${JSON.stringify(name)?.slice(0, 80)}: Latin letters, digits, _ . ~ -, not starting with a dot, up to 64 characters`);
    return name;
}
// ~ in a name is only for drafts: <plan>~<key> is the account's space (createDraft); init / import / publish do not create such a name.
// An already existing plan with ~ (a base from before this rule) keeps working: only creation is forbidden
const DRAFT_ONLY = "~ in a name is only for drafts (aiplan draft)";
function newPlanName(name) { planName(name); if (name.includes("~")) fail("invalid", `plan name ${name}: ${DRAFT_ONLY}`); return notUuid("plan name", name); }
const noPlan = (s, name) => { if (s.db.prepare("select 1 from plans where name = ?").get(name)) fail("conflict", `plan ${name} already exists`); };
// a program's area (AREA_MAX, areaOk - the rule lives in ui/route.mjs, shared with the query strings of the "Areas" screen)
// structure: tracks (if present) and items are arrays of objects with string keys; the rest (duplicates, tracks, a cycle, dur) is checked by check.
// uid (of the plan, track, stage) is optional: a structure without them (an old export file) is matched by key; removed is the removed stages
const optUid = (x) => x == null || (typeof x === "string" && UUID_RE.test(x));
// an agent key in the structure: a short name (an agent of the account) or <owner>.<name>
const agentKeyOk = (x) => typeof x === "string" && KEY_RE.test(x);
// the plan's milestone in the input (apply, import, publish, mirror, draft): goal is the former name of milestone; one field, both are filled in the object
// (the check "both and different" is in structureShape / init / patchPlan); if neither is there, the fields are not touched
const normMilestone = (src) => { const mv = src.milestone ?? src.goal; return src.milestone === mv && src.goal === mv ? src : { ...src, milestone: mv, goal: mv }; };
function structureShape(src, { tracksRequired }) {
    const bad = (m) => fail("invalid", `structure: ${m}`);
    if (!isObj(src)) bad("an object { title, tracks, items } is expected");
    if (src.title !== undefined && !isStr(src.title)) bad("title is a non-empty string");
    if (!optStr(src.note) || !optStr(src.goal) || !optStr(src.milestone)) bad("note, milestone, goal are strings");
    // the milestone (since 2026-11-20): goal is the former name of milestone; during the transition both are accepted, but with one value (otherwise they are different targets: refused)
    if (src.milestone !== undefined && src.goal !== undefined && src.goal !== src.milestone) bad("milestone and goal differ (goal is the former name of milestone)");
    if (src.source_uid != null && !(typeof src.source_uid === "string" && /^[\w-]{1,64}$/.test(src.source_uid))) bad("source_uid is a uid");
    if (!optUid(src.uid)) bad("uid is a uuid");
    if (src.area != null && !areaOk(src.area)) bad(`area is an area in one line, up to ${AREA_MAX} characters`);
    if (src.inbox != null && typeof src.inbox !== "boolean") bad("inbox is true | false (a plan \"outside programs\")");
    if (src.agent != null && !agentKeyOk(src.agent)) bad("agent is an agent key");
    if (tracksRequired || src.tracks !== undefined) {
        if (!Array.isArray(src.tracks)) bad("tracks is an array");
        for (const t of src.tracks) if (!isObj(t) || !isStr(t.key) || !isStr(t.title) || !colorOk(t.color) || !optUid(t.uid) || (t.agent != null && !agentKeyOk(t.agent))) bad("a track is { key, title, color?, uid?, agent? }");
    }
    if (!Array.isArray(src.items)) bad("items is an array");
    for (const i of src.items) {
        if (!isObj(i) || !isStr(i.key) || !isStr(i.track) || !isStr(i.title)) bad("a stage is { key, track, title, dur, … }");
        if (!Number.isInteger(i.dur) && i.dur !== null) bad(`${i.key}: dur is an integer number of working days or null (no estimate, only for an unplanned one)`);
        if (!optStr(i.after) || !optStr(i.note) || !optStr(i.who)) bad(`${i.key}: after, note, who are strings`);
        if (i.unplanned != null && i.unplanned !== false && !isStr(i.unplanned)) bad(`${i.key}: unplanned is where it came from (a string) or false (planned)`);
        if (i.unplanned_from != null && !isStr(i.unplanned_from)) bad(`${i.key}: unplanned_from is the source (a string)`);
        if (!optUid(i.uid)) bad(`${i.key}: uid is a uuid`);
        for (const f of ["waits", "mr"]) if (i[f] !== undefined && (!Array.isArray(i[f]) || !i[f].every(isStr))) bad(`${i.key}: ${f} is an array of strings`);
        if (!optUid(i.track_uid) || !optUid(i.who_uid) || !optUid(i.agent_uid)) bad(`${i.key}: track_uid, who_uid, agent_uid are uuids`);
        if (i.agent != null && !agentKeyOk(i.agent)) bad(`${i.key}: agent is an agent key`);
        // acceptance (010): the kind of the confirmation and the person who accepts it (a key of the directory, like who)
        if (i.check !== undefined && !CHECK_KINDS.includes(i.check)) bad(`${i.key}: check is one of ${CHECK_KINDS.join(" | ")}`);
        if (!optStr(i.checker)) bad(`${i.key}: checker is a string`);
        if (!optUid(i.checker_uid)) bad(`${i.key}: checker_uid is a uuid`);
        if (i.waits_uid !== undefined && (!isObj(i.waits_uid) || !Object.values(i.waits_uid).every((u) => typeof u === "string" && UUID_RE.test(u))))
            bad(`${i.key}: waits_uid is { target: uuid }`);
        if (i.waits_unavailable !== undefined && (!Array.isArray(i.waits_unavailable) || !i.waits_unavailable.every((u) => typeof u === "string" && UUID_RE.test(u))))
            bad(`${i.key}: waits_unavailable is [uuid] (unavailable cross-plan targets)`);
        // the rollout target: the number and the unit only together, the same measure as set --rollout/--unit
        if (i.rollout_target !== undefined || i.rollout_unit !== undefined) {
            if ((i.rollout_target == null) !== (i.rollout_unit == null)) bad(`${i.key}: rollout_target and rollout_unit only together`);
            if (i.rollout_target != null && (!Number.isInteger(i.rollout_target) || i.rollout_target < 1 || i.rollout_target > PILOT_TARGET_MAX)) bad(`${i.key}: rollout_target is an integer 1…${PILOT_TARGET_MAX}`);
            if (i.rollout_unit != null && (!isStr(i.rollout_unit) || i.rollout_unit.length > PILOT_UNIT_MAX)) bad(`${i.key}: rollout_unit is a string of 1…${PILOT_UNIT_MAX} characters`);
        }
    }
    if (src.removed !== undefined && (!Array.isArray(src.removed) || !src.removed.every((r) => isObj(r) && isStr(r.key) && optUid(r.uid) && optStr(r.title) && optStr(r.track) && optUid(r.track_uid)))) bad("removed is [{ key, uid?, title?, track?, track_uid? }]");
}
// links of the structure in the input (apply, import, publish, mirror, draft). A stage carries the keys of its links (track, who, waits) and, additively, their uids
// (track_uid, who_uid, waits_uid is { target: uid }: editing waits by hand, to add, remove or reorder, does not break it). A link (key k, uid u) goes to entity E with uid u if E is in the input (a stage,
// a track; without tracks in the input, the plan's tracks) or in this base (a person) and k is its address: E's key in the input, E's key in the aiplan now, or its
// former key (an alias). So a link follows a target renamed in the input (a key swap a ↔ b too) or in the base after export; a link key
// fixed by hand (k is not E's address) beats a stale uid. Without a uid, by key, as before. The result is a structure with keys
// (without *_uid): the write records the link by uid itself (track, assignee, targets by the keys of this plan after the write). cur is the aiplan now (apply)
function resolveRefs(s, src, cur = null) {
    const refs = src.items.some((i) => i.track_uid || i.who_uid || i.checker_uid || i.waits_uid) || (src.removed ?? []).some((r) => r.track_uid);
    if (!refs) return src;
    const low = (u) => (typeof u === "string" ? u.toLowerCase() : null);
    const curI = new Map((cur?.items ?? []).map((i) => [i.uid, i.key])), curT = new Map((cur?.tracks ?? []).map((t) => [t.uid, t.key]));
    const inI = new Map(src.items.filter((i) => i.uid).map((i) => [low(i.uid), i.key]));
    const inT = new Map((src.tracks ?? cur?.tracks ?? []).filter((t) => t.uid).map((t) => [low(t.uid), t.key]));
    const inKeysI = new Map(src.items.map((i) => [i.key, low(i.uid)])), inKeysT = new Map((src.tracks ?? cur?.tracks ?? []).map((t) => [t.key, low(t.uid)]));
    const addrOf = (kind, curMap, k, u) => curMap.get(u) === k || (cur?.uid && aliasUid(s.db, kind, cur.uid, k) === u);
    // a link to an entity that was removed from the input while its address was taken in the input by another stage / track is refused: by key the link would silently go to
    // someone else. Whether it is the same one in the input: with a uid by uid, without a uid if the key is current (apply matches by key). owner is the stage whose link it is
    const other = (inKeys, curMap, k, u) => inKeys.has(k) && (inKeys.get(k) ? inKeys.get(k) !== u : curMap.get(u) !== k);
    const via = (kind, inMap, curMap, inKeys, what) => (k, u0, owner) => {
        const u = low(u0);
        if (u && !inMap.has(u) && owner && curMap.has(u) && addrOf(kind, curMap, k, u) && other(inKeys, curMap, k, u))
            fail("invalid", `${owner}: ${what} the removed ${k} (uid ${u}): key ${k} in the input belongs to ${kind === "item" ? "another stage" : "another track"}: remove the link or give the new key`);
        if (!u || !inMap.has(u)) return k;
        const e = inMap.get(u);
        return e === k || addrOf(kind, curMap, k, u) ? e : k;
    };
    const item = via("item", inI, curI, inKeysI, "waits for"), track = via("track", inT, curT, inKeysT, "track is");
    const who = (k, u0) => {
        const u = low(u0), p = u ? s.db.prepare("select key from people where uid = ? and kind = 'human'").get(u) : null;
        return p && (p.key === k || aliasUid(s.db, "person", "", k) === u) ? p.key : k;
    };
    // uids of cross-plan targets (<plan>/<key>) stay in the input: the write (crossWrite / crossTransfer) resolves them against the base
    const crossUids = (wu) => (isObj(wu) ? Object.fromEntries(Object.entries(wu).filter(([k]) => isCross(k))) : {});
    const one = ({ track_uid, who_uid, checker_uid, waits_uid, ...i }) => ({ ...i, track: track(i.track, track_uid, i.key), ...(i.who != null ? { who: who(i.who, who_uid) } : {}), ...(i.checker != null ? { checker: who(i.checker, checker_uid) } : {}),
        ...(i.waits ? { waits: i.waits.map((w) => (isCross(w) ? w : item(w, isObj(waits_uid) && Object.hasOwn(waits_uid, w) ? waits_uid[w] : null, i.key))) } : {}),
        ...(Object.keys(crossUids(waits_uid)).length ? { waits_uid: crossUids(waits_uid) } : {}) });
    return { ...src, items: src.items.map(one), ...(src.removed ? { removed: src.removed.map(({ track_uid, ...r }) => (r.track != null ? { ...r, track: track(r.track, track_uid) } : r)) } : {}) };
}
// the plan's stages with the uids of their links (additive to the keys, for export, sync, publish, draft): track_uid, who_uid (a person of this base), waits_uid is
// { target: uid }
function withRefs(db, plan, items = plan.items) {
    const tu = new Map(plan.tracks.map((t) => [t.key, t.uid])), iu = new Map(plan.items.map((i) => [i.key, i.uid]));
    const wu = new Map(db.prepare("select uid, who_uid from items where plan = ? and removed_at is null").all(plan.name).map((r) => [r.uid, r.who_uid]));
    const cu = new Map(db.prepare("select uid, checker_uid from items where plan = ? and removed_at is null and checker_uid is not null").all(plan.name).map((r) => [r.uid, r.checker_uid]));
    const au = new Map(db.prepare("select uid, agent_uid from items where plan = ? and removed_at is null and agent_uid is not null").all(plan.name).map((r) => [r.uid, r.agent_uid]));
    return items.map((i) => {
        // cross-plan targets: available ones with address and uid, unavailable ones with the uid only (waits_unavailable: the address of another's plan does not go out)
        const w = i.waits?.map((k) => [k, isCross(k) ? i.waitsX?.[k] : iu.get(k)]).filter(([, u]) => u);
        const na = (i.waitsNA ?? []).map((y) => y.uid);
        return { ...i, ...(tu.get(i.track) ? { track_uid: tu.get(i.track) } : {}), ...(i.who && wu.get(i.uid) ? { who_uid: wu.get(i.uid) } : {}), ...(i.checker && cu.get(i.uid) ? { checker_uid: cu.get(i.uid) } : {}), ...(i.agent && au.get(i.uid) ? { agent_uid: au.get(i.uid) } : {}), ...(w?.length ? { waits_uid: Object.fromEntries(w) } : {}),
            ...(na.length ? { waits_unavailable: na } : {}) };
    });
}
// stages of an incoming structure for journal links: id is the uid (or the key if there is no uid); a link goes by the record's uid, otherwise a live stage by key,
// otherwise a removed one (the last with this key)
function incomingItems(src) {
    const live = src.items.map((i) => ({ id: i.uid?.toLowerCase() ?? `key:${i.key}`, key: i.key, live: true }));
    const gone = (src.removed ?? []).map((r, n) => ({ id: r.uid?.toLowerCase() ?? `removed:${n}`, key: r.key, live: false }));
    const byId = new Map([...live, ...gone].map((x) => [x.id, x])), liveKey = new Map(live.map((x) => [x.key, x])), goneKey = new Map(gone.map((x) => [x.key, x]));
    return { ref: (uid, key) => (typeof uid === "string" && byId.get(uid.toLowerCase())) || liveKey.get(key) || goneKey.get(key) || null };
}
function journalShape(evs, logs, src) {
    const bad = (m) => fail("invalid", `journal: ${m}`);
    if (!Array.isArray(evs)) bad("events is an array");
    const inc = incomingItems(src);
    for (const e of evs) {
        if (!isObj(e) || !isStr(e.key) || !isStr(e.at) || !EVENTS.has(e.ev)) bad("an event is { at, key, ev ∈ start|review|wait|mr|deployed|done|shift|drop }");
        if (!optStr(e.mr) || !optStr(e.why) || !optStr(e.effect) || !optStr(e.basis) || !optStr(e.uid) || !optStr(e.item_uid) || (e.days != null && !Number.isInteger(e.days)) || (e.cost != null && !costOk(e.cost))) bad(`event ${e.at} ${e.key}: mr, why, effect, uid, item_uid are strings, days is an integer, cost is working days > 0`);
        eventShape(null, e);
    }
    if (!Array.isArray(logs)) bad("logs is an array");
    for (const l of logs) {
        if (!isObj(l) || !isStr(l.text) || !isStr(l.at)) bad("a log entry is { at, text, item?, mr?, who? }");
        if (!optStr(l.item) || !optStr(l.mr) || !optStr(l.who) || !optStr(l.uid) || !optStr(l.item_uid) || !optStr(l.unplanned_why) || !optStr(l.unplanned_from)) bad(`log entry ${l.at}: item, mr, who, uid, item_uid, unplanned_why, unplanned_from are strings`);
        if (l.item && !inc.ref(l.item_uid, l.item)) bad(`log entry ${l.at}: no stage ${l.item}`);
    }
}

// ── calculation over the plan ───────────────────────────────────────────────────────────────────────────────────────
// the baseline: the last rebaseline snapshot (a stage that appeared after the snapshot has no baseline); without a snapshot, a calculation
// of the structure without the journal from the baseline date, without stages that did not exist on the baseline date (dateBaseSkip)
function baseOf(s, C, p, lp, ext = null) {
    const snap = smemo(s.db, `bs|${p.name}`, () => s.db.prepare(`select data, keymap from baselines where plan_uid = ${PU} order by id desc limit 1`).get(p.name));
    if (!snap) { const skip = dateBaseSkip(s, p); return schedule(C, withoutItems(lp, (k) => skip.has(k)), null, d(p.baseline ?? todayTz()), ext); }
    return new Map(Object.entries(JSON.parse(snap.data)).flatMap(([k, v]) => { const key = snapKey(p, snap.keymap)(k); return key ? [[key, { start: d(v.start), end: d(v.end) }]] : []; }));
}
// baseline snapshots in a batch: bs| is the last one (for baseOf), bsf| the first one (for afterBaseOf), abr| the created_at of live stages;
// a plan without snapshots gets undefined warmed: a miss must not query the base again
function warmBaselines(db, names) {
    const c = scache(db); if (!c) return;
    const miss = [...new Set(names)].filter((n) => !c.has(`bs|${n}`)); if (!miss.length) return;
    const ph = miss.map(() => "?").join(", ");
    const first = new Map(), last = new Map();
    for (const r of db.prepare(`select p.name g, b.data, b.keymap, b.recorded_at from baselines b join plans p on p.uid = b.plan_uid where p.name in (${ph}) order by p.name, b.id`).all(...miss)) {
        if (!first.has(r.g)) first.set(r.g, r);
        last.set(r.g, r);
    }
    for (const n of miss) {
        const f = first.get(n), l = last.get(n);
        if (!c.has(`bsf|${n}`)) c.set(`bsf|${n}`, f ? { recorded_at: f.recorded_at } : undefined);
        if (!c.has(`bs|${n}`)) c.set(`bs|${n}`, l ? { data: l.data, keymap: l.keymap } : undefined);
    }
    // the same rows warm ic| (the stage's creation date for crossBaseSkip): the uid is cut off, abr| keeps the former shape of the rows
    const m = new Map();
    for (const { uid, ...r } of db.prepare(`select plan g, uid, key, created_at from items where plan in (${ph}) and removed_at is null and created_at is not null`).all(...miss)) {
        (m.get(r.g) ?? m.set(r.g, []).get(r.g)).push(r);
        if (!c.has(`ic|${uid}`)) c.set(`ic|${uid}`, r.created_at);
    }
    for (const n of miss) if (!c.has(`abr|${n}`)) c.set(`abr|${n}`, m.get(n) ?? []);
}
// snapshot key → the stage's current key: a snapshot by uid goes through the uid; by keys, the translation key → uid at the time of the migration (keymap);
// without a translation (the row was added by old code, before the next opening of the base), the key as it is
function snapKey(p, keymap) {
    if (keymap == null) return (k) => k;
    const byUid = new Map(p.items.map((i) => [i.uid, i.key]));
    if (keymap === "uid") return (k) => byUid.get(k);
    let m = {};
    try { m = JSON.parse(keymap); } catch { /* a broken translation: the snapshot is not read */ }
    return (k) => byUid.get(m[k]);
}
// the order of a plan's rows is one for ls, the page, the Gantt and the panel (rowsOf): inside a track an input (a stage that is waited for, directly or by a chain
// through stages of the plan on any tracks) stands above the one that waits; what "waits" does not link goes by the manual order (sort: the order of items from loadPlan,
// edited by set/add --before|--after-item and by the order of stages in apply). An input is pulled up to the first one waiting, not to the start of the track; tracks
// take the same places in the common list as in the manual order and do not reorder each other. Cross-plan targets do not set the order; a loop
// (there should be none): the edge that closes it is skipped. items are the live stages (without dropped ones: they have no rows) in manual order; the result is
// the same stages in row order. The walk goes by the nearest inputs of its own track (frontier, memo by stage and track): O(stages · tracks + edges)
export function rowOrder(items) {
    const at = new Map(items.map((x, n) => [x.key, n]));
    const up = items.map((x) => [...new Set((x.waits ?? []).map((w) => at.get(w)).filter((n) => n !== undefined))]);
    // the nearest inputs of track t above stage n: the first stage of track t on each "waits" path upward
    const memo = new Map(), busy = new Set();
    const front = (n, t) => {
        const id = `${n}\n${t}`;
        if (memo.has(id)) return memo.get(id);
        if (busy.has(id)) return [];
        busy.add(id);
        const out = new Set();
        for (const m of up[n]) if (items[m].track === t) out.add(m); else for (const f of front(m, t)) out.add(f);
        busy.delete(id);
        const r = [...out].sort((x, y) => x - y);
        memo.set(id, r);
        return r;
    };
    const seen = new Array(items.length), byTrack = new Map();
    const visit = (n) => {
        if (seen[n]) return;
        seen[n] = true;
        for (const m of front(n, items[n].track)) visit(m);
        (byTrack.get(items[n].track) ?? byTrack.set(items[n].track, []).get(items[n].track)).push(items[n]);
    };
    items.forEach((_, n) => visit(n));
    const taken = new Map();
    return items.map((x) => { const n = taken.get(x.track) ?? 0; taken.set(x.track, n + 1); return byTrack.get(x.track)[n]; });
}
// stage key → row place (items are the live stages in manual order)
const rowRank = (items) => new Map(rowOrder(items).map((x, n) => [x.key, n]));
// the "waits" chain from stage key (without cross-plan ones; a loop does not cycle): up are its inputs, down (down) are the ones waiting for it
const waitChain = (items, key, down = false) => {
    const next = new Map(items.map((x) => [x.key, []]));
    for (const x of items) for (const w of x.waits ?? []) if (next.has(w)) (down ? next.get(w).push(x.key) : next.get(x.key).push(w));
    const out = new Set(), q = [...(next.get(key) ?? [])];
    while (q.length) { const k = q.pop(); if (out.has(k)) continue; out.add(k); q.push(...next.get(k)); }
    out.delete(key);
    return out;
};
// manual order: stage key moves before (before) or after (after) a stage of the same track. The rule "an input above the one waiting" beats the manual
// order: moving before one's own input or after one's own waiter is refused with the chain. A neighbour K pulled up as the input of stage R (R is the first
// in manual order of K and those who wait for K in this track) stands in the rows in the chain above R: --before K puts the stage above R, --after-item K
// right below R (anchor): the nearest places where it is seen above / below K. --after-item, when the stage is pulled up by its waiter D that stands above
// K, is refused: first move D. items are all the plan's stages in manual order (with stage key), gone are the dropped ones (no rows: they take part neither as a neighbour, nor as an
// anchor, nor in the check; in the manual order they stay in their places). The result is { order: all stages in the new manual order,
// to: the neighbour's key, anchor? }
function reorder(cmd, items, key, { before, after }, gone = new Set()) {
    const flag = before != null ? "--before" : "--after-item", to = before ?? after;
    const m = items.find((i) => i.key === key), x = items.find((i) => i.key === to);
    if (isCross(to)) fail("invalid", `${cmd} ${flag} ${to}: the order is inside the plan, a stage key of this plan is needed`);
    if (!x) fail("not_found", `${cmd} ${flag} ${to}: no stage ${to} in the plan`);
    if (to === key) fail("invalid", `${cmd} ${flag} ${to}: a stage relative to itself`);
    if (gone.has(key) || gone.has(to)) fail("invalid", `${cmd} ${flag} ${to}: ${gone.has(key) ? key : to} is dropped: it has no row, the order is not set`);
    if (x.track !== m.track) fail("invalid", `${cmd} ${flag} ${to}: ${to} is on track ${x.track}, ${key} on ${m.track}; the order is inside a track (to change the track: --track ${x.track})`);
    const live = items.filter((i) => !gone.has(i.key));
    if (before != null && waitChain(live, key).has(to)) fail("invalid", `${cmd} ${flag} ${to}: ${key} waits for ${to}: an input stands above the one waiting, ${key} will not move before ${to}`);
    if (after != null && waitChain(live, to).has(key)) fail("invalid", `${cmd} ${flag} ${to}: ${to} waits for ${key}: an input stands above the one waiting, ${key} will not move after ${to}`);
    const rest = items.filter((i) => i !== m), deps = waitChain(live, to, true);
    // R: in the rows K takes its place during the walk of R
    const r = rest.find((i) => i === x || (!gone.has(i.key) && i.track === x.track && deps.has(i.key)));
    const at = rest.indexOf(r) + (before != null ? 0 : 1);
    const order = [...rest.slice(0, at), m, ...rest.slice(at)];
    const shown = rowOrder(order.filter((i) => !gone.has(i.key))).filter((i) => i.track === m.track).map((i) => i.key), a = shown.indexOf(key), b = shown.indexOf(to);
    if (before != null ? a > b : a < b) {
        const mine = waitChain(live, key, true), d = shown.slice(0, b).find((k) => mine.has(k));
        fail("invalid", d ? `${cmd} ${flag} ${to}: ${key} is an input of ${d}, and ${d} stands above ${to}; an input stands above the one waiting: first move ${d}`
            : `${cmd} ${flag} ${to}: by the rule «an input above the one waiting» ${key} would stay ${before != null ? "below" : "above"} ${to}`);
    }
    return { order, to, ...(r !== x ? { anchor: r.key } : {}) };
}
// the neighbour for the order: a key of this plan (an alias and a uuid go to the current key); a cross-plan address and an unknown one as they are (reorder refuses)
const orderKey = (s, plan, k) => { const own = isCross(k) && k.startsWith(`${plan.name}/`) ? k.slice(plan.name.length + 1) : k; return isCross(own) ? own : resolveItem(s, plan, own) ?? own; };
// the answer of add / set about the place: the neighbour is pulled up as the input of anchor, so the stage stood above / below anchor (to is the neighbour's current key)
const placedOf = (ord) => (ord?.anchor ? { placed: { to: ord.to, anchor: ord.anchor } } : {});
const writeSort = (db, order) => { const q = db.prepare("update items set sort = ? where uid = ? and removed_at is null"); order.forEach((i, n) => q.run(n + 1, i.uid)); };
// the plan's rows: stage i, fold s, forecast r and baseline b; a parked stage (park is "plan" | "self" | "chain") has r null, no baseline, and pos, the place
// in the chain without a calendar. Dates and the baseline are calculated over stages with dates (links to parked stages from started ones are dropped: their start is a fact).
// The array also has parks: the fold of the parked journal
function rowsOf(s, p, evs) {
    const C = calendar(s);
    // cross-plan targets go through the network of plans: their current dates, parked by chain. Without them, the calculation is as it was, without the network
    const X = p.items.some((i) => i.waits?.some(isCross)) ? crossNet(s) : null;
    const st = foldFull(s.db, p, evs), lp = live(p, st), pk = parksOf(s, p.name), un = unscheduledOf(lp, st, pk, X);
    const isUn = (w) => (isCross(w) ? !!X?.un(w) : un.has(w));
    const sp = un.size || X ? withoutItems(lp, (k) => un.has(k), isUn) : lp;
    const ext = X ? (w) => X.end(w) : null;
    // a baseline without a snapshot: a cross-plan target that did not exist on the baseline date sets no dates, like our own (dateBaseSkip)
    const extBase = X ? (w) => (crossBaseSkip(s, p, X, w) ? null : X.end(w)) : null;
    const sch = schedule(C, sp, st, d(todayTz()), ext), base = baseOf(s, C, p, sp, extBase), pos = un.size ? chainOf(lp, st, un, X) : null;
    // without an estimate, no baseline even from a snapshot: the measure of such a stage is the fact
    const ord = rowRank(lp.items);
    const out = [...lp.items].sort((a, b) => ord.get(a.key) - ord.get(b.key)).map((i) => (un.has(i.key) ? { i, s: st.get(i.key), r: null, b: undefined, park: un.get(i.key), pos: pos.get(i.key) } : { i, s: st.get(i.key), r: sch.get(i.key), b: i.dur === null ? undefined : base.get(i.key) }));
    out.parks = pk;
    out.X = X;
    out.isUn = isUn;
    // "cut" (plan-cut-lint): a started/observed stage ends earlier than its open inputs: the closure of waits over the plan's unfinished,
    // undropped and undeployed stages (we do not go through a finished input); a cross-plan target only direct and open (X.end, without closure). An input that is parked
    // and has no forecast is skipped; the list has only those strictly later than the stage's end, the latest first. item_uid → [{ id, end }]
    out.cuts = new Map();
    const itByKey = new Map(lp.items.map((i) => [i.key, i]));
    for (const { i, s: x, r } of out) {
        if (!r || (x.status !== "progress" && x.status !== "observe")) continue;
        const cand = [], seen = new Set([i.key]), stack = [...(i.waits ?? [])];
        while (stack.length) {
            const w = stack.pop();
            if (isCross(w)) {
                const xs = X?.status(w);
                if (isUn(w) || !xs || xs.dropped || isFinished(xs) || xs.status === "observe") continue;
                const e = X?.end(w);
                if (e) cand.push({ id: w, end: e });
                continue;
            }
            if (seen.has(w)) continue;
            seen.add(w);
            const j = itByKey.get(w), sw = st.get(w);
            // finished, deployed (observing, as in "waits for an unclosed one"), dropped, parked: not an input, the closure does not go through it
            if (!j || !sw || isFinished(sw) || sw.status === "observe" || sw.dropped || un.has(w)) continue;
            const e = sch.get(w)?.end;
            if (e) cand.push({ id: w, end: e });
            stack.push(...(j.waits ?? []));
        }
        const list = cand.filter((c) => c.end > r.end).sort((a, b) => b.end - a.end);
        if (list.length) out.cuts.set(i.uid, list.map((c) => ({ id: c.id, end: iso(c.end) })));
    }
    // the stages' "remaining": item_uid → { cur, log } (nowsOf)
    out.nows = nowsOf(s.db, p.uid);
    // an overdue "remaining": its "when" has passed, and after it the stage has no event, no log entry, no new "remaining" record: overdue (days)
    const today = todayTz();
    if ([...out.nows.values()].some((n) => n.cur?.by && n.cur.by < today)) {
        const lastLog = new Map(s.db.prepare("select item_uid, max(at) at from logs where plan_uid = ? and item_uid is not null group by item_uid").all(p.uid).map((r) => [r.item_uid, r.at.slice(0, 10)]));
        for (const i of lp.items) {
            const n = out.nows.get(i.uid)?.cur, x = st.get(i.key);
            if (!n?.by || n.by >= today || !x || isFinished(x)) continue;
            const last = [n.at.slice(0, 10), x.events.at(-1)?.at.slice(0, 10), lastLog.get(i.uid)].filter(Boolean).sort().at(-1);
            if (last <= n.by) n.overdue = Math.round((d(today) - d(n.by)) / DAY);
        }
    }
    return out;
}
// the plan's unplanned stages: only an explicit mark: key → { why, from? }. There is no automatic mark: a stage created after the
// baseline and marked neither way is named by the report under "Not marked" (afterBaseUnmarked)
function unplannedOf(s, p) {
    const out = new Map();
    for (const i of p.items) if (typeof i.unplanned === "string") out.set(i.key, { why: i.unplanned, ...(i.unplanned_from ? { from: i.unplanned_from } : {}) });
    return out;
}
// the "unplanned" mark on write (add / set): --why no shorter than a question (WHY_MIN): where it came from, who/what caused it, why it cannot
// wait; --from is the source (a stage plan/key, an MR repo!N, a link or text), only for an unplanned one
const UNPLANNED_HINT = "where it came from · who/what caused it · why it cannot wait";
// without an estimate (dur null, "-" in the CLI) only for an unplanned one: a planned stage is measured against its estimate
export const NO_EST_ONLY = "no estimate (dur -) only for an unplanned stage: --unplanned --why \"…\" (a planned one needs an estimate of N working days)";
function unplannedOk(cmd, i) {
    if (i.unplanned == null || i.unplanned === false) { if (i.unplanned_from != null) fail("invalid", `${cmd} --from: a source only for an unplanned one (--unplanned --why)`); return; }
    if (!isStr(i.unplanned)) fail("invalid", `${cmd} --unplanned: --why "${UNPLANNED_HINT}" is needed`);
    if (i.unplanned.length < WHY_MIN) fail("invalid", `${cmd} --unplanned: --why no shorter than ${WHY_MIN} characters (${UNPLANNED_HINT})`);
    if (i.unplanned_from != null && (!isStr(i.unplanned_from) || i.unplanned_from.length > 4000)) fail("invalid", `${cmd} --from: the source is a stage plan/key, an MR repo!N, a link or text`);
}
// stages created after the baseline (with any mark): there is a created_at (new code: add / apply) and it is later than the baseline: the first snapshot (by write
// time) or, without a snapshot (byDate: the baseline calculated from a date), the plan's baseline date and the day it was created. Key → day of creation (the plan time zone). A stage without
// created_at (old code, a transfer, a mirror) is not "after": when it was created is unknown
function afterBaseOf(s, p, { byDate = false } = {}) {
    const out = new Map();
    const rows = smemo(s.db, `abr|${p.name}`, () => s.db.prepare("select key, created_at from items where plan = ? and removed_at is null and created_at is not null").all(p.name));
    if (!rows.length) return out;
    const snap = byDate ? null : smemo(s.db, `bsf|${p.name}`, () => s.db.prepare(`select recorded_at from baselines where plan_uid = ${PU} order by id limit 1`).get(p.name));
    const day = snap ? null : baseDayOf(s, p);
    for (const r of rows) {
        const after = snap ? r.created_at > snap.recorded_at : day ? tzDay(r.created_at) > day : false;
        if (after) out.set(r.key, tzDay(r.created_at));
    }
    return out;
}
// the baseline day without a snapshot: the plan's baseline date, but not earlier than the day it was created (a stage created together with the plan is from the baseline); no date gives null
function baseDayOf(s, p) {
    if (!p.baseline) return null;
    return smemo(s.db, `bd|${p.name}`, () => {
        const c = planCreatedAt(s.db, p.name);
        return [p.baseline, c ? tzDay(c) : ""].sort().at(-1);
    });
}
// created after the baseline and not marked: the report's "Not marked" hint
function afterBaseUnmarked(s, p) {
    const marked = new Set(p.items.filter((i) => i.unplanned !== undefined).map((i) => i.key));
    return new Map([...afterBaseOf(s, p)].filter(([k]) => !marked.has(k)));
}
// a baseline without a snapshot (a calculation of the structure from the baseline date) is not for a stage that did not exist on that date: an unplanned one (by mark) and one created
// after it (afterBaseOf by date). Otherwise such a stage would get a baseline earlier than its appearance, floating with each edit of the structure.
// Their dependants stay in the calculation, without edges to them (withoutItems): the dependant's baseline is the plan without the unplanned one, and the slip against it is its cost
function dateBaseSkip(s, p) {
    const out = new Set(afterBaseOf(s, p, { byDate: true }).keys());
    for (const i of p.items) if (typeof i.unplanned === "string") out.add(i.key); // without an estimate it is always unplanned (loadPlan)
    return out;
}
// cross-plan target w for a baseline without a snapshot of plan p: unplanned in its own plan or created after the baseline day of p: it did not exist on that date
function crossBaseSkip(s, p, X, w) {
    const a = X.at(w), i = a?.n.p.items.find((x) => x.key === a.k);
    if (!i) return false;
    if (typeof i.unplanned === "string") return true;
    const day = baseDayOf(s, p), c = day && itemCreatedAt(s.db, i.uid);
    return !!c && tzDay(c) > day;
}
// the structure without stages skip(key) and without the "waits" edges for which skipWait(target) holds (by default the same stages)
const withoutItems = (lp, skip, skipWait = skip) => ({ ...lp, items: lp.items.filter((i) => !skip(i.key)).map((i) => (i.waits?.some(skipWait) ? { ...i, waits: i.waits.filter((w) => !skipWait(w)) } : i)) });

// when the stage appeared (the plan time zone): items.created_at (written by add / apply) is exact (exact); a stage of old code without created_at gets the day of its first
// journal record (an event, a log entry, "parked"; only for the report's "Unplanned" section, an explicitly marked stage). Key → { at, exact }
function appearOf(s, name) {
    // events_live: the stage's first move in force (a start annulled by a fix gives no day). Three scalar subqueries instead of a union subquery
    // in FROM: PG does not let a correlated reference to i.uid go into FROM (that needs LATERAL); min over days in JS (strings YYYY-MM-DD)
    const rows = s.db.prepare(`select i.key, i.created_at c, (select min(substr(at, 1, 10)) from events_live where item_uid = i.uid) e,
        (select min(substr(at, 1, 10)) from logs where item_uid = i.uid) l,
        (select min(substr(at, 1, 10)) from plan_parks where item_uid = i.uid) p
        from items i where i.plan = ? and i.removed_at is null`).all(name);
    const out = new Map();
    for (const r of rows) {
        if (r.c) out.set(r.key, { at: tzDay(r.c), exact: true });
        else { const f = [r.e, r.l, r.p].filter((x) => x != null).sort()[0]; if (f) out.set(r.key, { at: f, exact: false }); }
    }
    return out;
}
const unplannedField = (u) => (u ? { unplanned: { why: u.why, ...(u.from ? { from: u.from } : {}) } } : {});
// ── the network of plans: cross-plan "waits" targets ──
// Dates, "parked" and the place in the chain of a stage of another plan, lazily, per stage (a target plan may itself wait for stages of the source plan without forming
// a cycle of stages). A plan's node is its structure and journal from the base; the cache is per base generation (like the memo of views: data_version is a write by another
// connection, total_changes by our own, and the day in the plan time zone): any change of any plan, the calendar or people resets the whole network. A cycle
// of stages across plans is not let through by the write (crossCycle); if it is in the base anyway (mirrors), the edge that closes the cycle sets no dates
function crossNet(s) {
    const gen = s.naiveCalendar ? null : storeGen(s);
    // inside an open transaction (a write), no cache: its reads see uncommitted data, and the generation after a rollback would match
    const cache = gen && !OPEN_TX.has(s.db);
    if (cache && s.netGen === gen && s.net) return s.net;
    const C = calendar(s), today = d(todayTz()), nodes = new Map();
    const CYCLE = /^dependency cycle through /;
    const X = {
        node(name) {
            if (nodes.has(name)) return nodes.get(name);
            if (!smemo(s.db, `pex|${name}`, () => (s.db.prepare("select 1 from plans where name = ?").get(name) ? 1 : null))) { nodes.set(name, null); return null; }
            const p = loadPlan(s.db, name), evs = loadEvents(s.db, name), st = foldFull(s.db, p, evs), lp = live(p, st), pk = parksOf(s, name);
            const items = new Map(lp.items.map((i) => [i.key, i])), unM = new Map(), unSeen = new Set(), posM = new Map();
            const un = (k) => {
                if (unM.has(k)) return unM.get(k);
                if (unSeen.has(k)) return null;
                unSeen.add(k);
                const i = items.get(k);
                let r = null;
                if (i && st.get(k)?.status === "plan") r = pk.plan ? "plan" : pk.items.has(k) ? "self" : (i.waits ?? []).map((w) => (isCross(w) ? !!X.un(w) : !!un(w))).some(Boolean) ? "chain" : null;
                unSeen.delete(k); unM.set(k, r);
                return r;
            };
            const { calc } = makeCalc(C, items, st, today, (w) => X.end(w), (w) => !!un(w));
            const pos = (k) => {
                if (posM.has(k)) return posM.get(k);
                posM.set(k, { from: 0, len: 1 }); // a cycle: without the chain's length
                const i = items.get(k);
                let from = 0;
                for (const w of i.waits ?? []) {
                    const p = isCross(w) ? (X.un(w) ? X.pos(w) : null) : un(w) ? pos(w) : null;
                    if (p) from = Math.max(from, p.from + p.len);
                }
                const r = { from, len: durOf(i, st.get(k)) };
                posM.set(k, r);
                return r;
            };
            const n = { p, st, items, un, calc, pos, title: p.title, tracks: new Map(p.tracks.map((t) => [t.key, t])) };
            nodes.set(name, n);
            return n;
        },
        at(w) { const [pl, k] = splitAddr(w); const n = X.node(pl); return n ? { n, k } : null; },
        // a cross-plan target: parked (the kind of "parked" or null)
        un(w) { const a = X.at(w); return a ? a.n.un(a.k) : null; },
        // the target's end (Date) or null, which sets no dates: parked, dropped, no such target, a cycle
        end(w) {
            const a = X.at(w);
            if (!a || !a.n.items.has(a.k) || a.n.un(a.k)) return null;
            try { return a.n.calc(a.k).end; } catch (e) { if (CYCLE.test(e?.message ?? "")) return null; throw e; }
        },
        pos(w) { const a = X.at(w); return a && a.n.items.has(a.k) ? a.n.pos(a.k) : null; },
        // the target's stage for views: title, status, dates (or parked), whether it is dropped
        item(w) {
            const a = X.at(w);
            if (!a) return null;
            const i = a.n.p.items.find((x) => x.key === a.k);
            if (!i) return null;
            const st = a.n.st.get(a.k), park = a.n.un(a.k);
            const r = !st.dropped && !park ? (() => { try { return a.n.calc(a.k); } catch (e) { if (CYCLE.test(e?.message ?? "")) return null; throw e; } })() : null;
            return { key: w, plan: splitAddr(w)[0], planTitle: a.n.title, title: i.title, status: st.status, uid: i.uid, ...(i.who ? { who: i.who } : {}),
                color: colorOr(a.n.tracks.get(i.track)?.color, "#64748b"), ...(st.dropped ? { dropped: st.dropped } : {}), ...(r ? { start: iso(r.start), end: iso(r.end) } : {}),
                ...(park ? { parked: { kind: park }, chain: (() => { const p = a.n.pos(a.k); return p.from + p.len; })() } : {}),
                waitingOwner: st.waitingOwner, waitingExternal: st.waitingExternal };
        },
        status(w) { const a = X.at(w); const st = a?.n.st.get(a.k); return st ? { status: st.status, dropped: !!st.dropped } : null; },
    };
    if (cache) { s.net = X; s.netGen = gen; }
    return X;
}
// a log entry's id: our own is L-<id><suffix> (a local one is @local), a mirrored one is the server's L-<n> without a place mark
const logId = (l, logSuffix) => (l.remote_id != null ? `L-${l.remote_id}` : `L-${l.id}${logSuffix}`);
// a stage's log entries: outside a scope, a query per stage, as before; inside a scope, the plan's whole journal once (logsRaw) and a selection by the stage's uid
const logsRaw = (s, plan) => smemo(s.db, `lgr|${plan}`, () => {
    const m = new Map();
    for (const r of s.db.prepare(`select id, remote_id, at, text, mr, actor_user_id, via, actor_agent, recorded_at, item_uid iu from logs where plan_uid = ${PU} order by id`).all(plan)) if (r.iu != null) (m.get(r.iu) ?? m.set(r.iu, []).get(r.iu)).push(r);
    return m;
});
function logsOf(s, plan, key, logSuffix, A = authors(s)) {
    const map = scache(s.db) ? logsRaw(s, plan) : null;
    const rows = map ? map.get(loadPlan(s.db, plan).items.find((i) => i.key === key)?.uid ?? "") ?? []
        : s.db.prepare(`select id, remote_id, at, text, mr, actor_user_id, via, actor_agent, recorded_at from logs where plan_uid = ${PU} and item_uid = (select uid from items where plan = ? and key = ? and removed_at is null) order by id`).all(plan, plan, key);
    return rows.map(({ iu, ...l }) => ({ at: l.at, ev: "log", why: `${logId(l, logSuffix)}: ${l.text}`, ...(l.mr ? { mr: l.mr } : {}), ...A.of(l) }));
}
// ── a record's author in views ──
// { actor, via } on every event and log entry. actor is who wrote it: a person (account → people by account_id) or an agent (actor_agent;
// the owner is the agent's owner_key, otherwise the record's account): { key, name, kind: human|agent, owner_key }. via: ui|cli|agent|legacy;
// legacy and a row without via (written before authors were recorded, or transferred by publish/import, where the author is not the original) are "before the move", actor null.
// A local record without an account (the owner's base, PLAN_ACTOR not set) has actor null with via ≠ legacy: "the base's owner".
// A BOT author (an account with rows in bot_leads, migration 008) also carries its lead: { key, name, id } — the lead of the last bot_leads
// row with since <= the entry's recorded_at, so an old entry keeps the lead it was written under (text views print "<bot>, lead <person>").
// the lead journal by the bot's account id, in journal order. Read only when the directory says an account ever acted as a bot (the flag
// comes with peopleRows, in the same statement): a store without bots does not pay this query at all
const botLeads = (db) => {
    peopleRows(db);
    if (!ANY_BOT.get(db)) return new Map();
    return smemo(db, "botleads", () => {
        const m = new Map();
        for (const r of db.prepare("select bot_user_id, lead_user_id, since from bot_leads order by id").all()) (m.get(r.bot_user_id) ?? m.set(r.bot_user_id, []).get(r.bot_user_id)).push(r);
        return m;
    });
};
// the lead of an entry: the last row with since <= the entry's recorded_at; without a recorded_at (a row read without it) — the last row
const leadOf = (rows, at) => { let out = null; for (const r of rows ?? []) if (at == null || r.since <= at) out = r; return out; };
function authors(s) {
    return smemo(s.db, "authors", () => authorsRows(s));
}
function authorsRows(s) {
    const ps = peopleRows(s.db);
    const byKey = pplByKey(s.db), byUid = new Map(ps.filter((p) => p.account_id != null).map((p) => [String(p.account_id), p]));
    // the agent's key in the journal is as of the write: if it changed (the owner's key was changed), go by the former key (names) to the current row
    const byPuid = new Map(ps.map((p) => [p.uid, p]));
    const was = new Map(aliasesRows(s.db).map((r) => [r.slug, byPuid.get(r.uid)]));
    const leads = botLeads(s.db); // the lead journal of the bots (once per view, as the rest of the directory)
    const of = (r) => {
        const via = VIAS.has(r?.via) ? r.via : "legacy";
        if (via === "legacy") return { actor: null, via };
        const human = r.actor_user_id != null ? byUid.get(String(r.actor_user_id)) : null;
        if (r.actor_agent) {
            const a = byKey.get(r.actor_agent) ?? was.get(r.actor_agent);
            // the agent's name in the directory = the key (<owner>.<name>): we show the short one; a local agent has no directory entry
            const name = a && a.name !== a.key ? a.name : (a?.key ?? r.actor_agent).slice((a?.key ?? r.actor_agent).indexOf(".") + 1);
            return { actor: { key: a?.key ?? r.actor_agent, name, kind: "agent", owner_key: a?.kind === "agent" ? a.owner_key ?? null : human?.key ?? null }, via };
        }
        if (r.actor_user_id == null) return { actor: null, via };
        // a bot writes as itself: its lead is named next to it, as of the entry's time (bot_leads)
        const lead = leadOf(leads.get(String(r.actor_user_id)), r.recorded_at);
        const lp = lead ? byUid.get(String(lead.lead_user_id)) : null;
        return { actor: { key: human?.key ?? null, name: human?.name ?? `account ${r.actor_user_id}`, kind: "human", owner_key: null,
            ...(lead ? { lead: { id: String(lead.lead_user_id), key: lp?.key ?? null, name: lp?.name ?? `account ${lead.lead_user_id}` } } : {}) }, via };
    };
    return { of };
}
// authors of the plan's journal records by uid (the fold carries events without them: the journal is read without the author for export/publish too);
// recorded_at is carried too: the lead of a bot entry is as of the entry's time
const journalAuthors = (s, table, plan) => smemo(s.db, `ja|${table}|${plan}`, () => new Map(s.db.prepare(`select uid, actor_user_id, via, actor_agent, recorded_at from ${table} where plan_uid = ${PU}`).all(plan).map((r) => [r.uid, r])));
// MR link template, e.g. https://gitlab.example.com/group/{repo}/-/merge_requests/{n}; not set — MRs are shown as repo!N without a link (D7)
const MR_URL = String(process.env.PLAN_MR_URL ?? "").trim() || null;
// the list comes from peopleRows (the same query per scope; the order is set there too): the row shape is as before, without service columns
// the list comes from peopleRows (the same query per scope; the order is set there too): the row shape is as before, without service columns;
// a BOT (an account with rows in bot_leads, migration 008) also names its current lead — bot: true, lead: { id, key, name }, the same shape
// the record authors carry (authorsRows), so the People section and the people pickers show the lead next to the bot: "<bot>, lead <person>"
const peopleList = (s) => smemo(s.db, "pplv", () => {
    const leads = botLeads(s.db), byAcct = new Map(peopleRows(s.db).filter((p) => p.account_id != null).map((p) => [String(p.account_id), p]));
    return peopleRows(s.db).map((p) => {
        const l = p.account_id != null ? leadOf(leads.get(String(p.account_id)), null) : null, lp = l ? byAcct.get(String(l.lead_user_id)) : null;
        return { key: p.key, name: p.name, color: colorOr(p.color, "#94a3b8"), kind: p.kind, owner_key: p.owner_key, off: [...(s.poff.get(p.key) ?? [])].sort(),
            ...(l ? { bot: true, lead: { id: String(l.lead_user_id), key: lp?.key ?? null, name: lp?.name ?? `account ${l.lead_user_id}` } } : {}) };
    });
});
// batch preloading of what the views read (readScope): plans rows, structure, journals, closes, parked, baselines, "remaining", questions, pilots,
// one "in (…)" query per group of misses; if everything is already cached, not a single query. Outside a scope it is a no-op
// stage starts in a batch over a set of plans: st| is the same answer as the single query of agentsOfBuild (order by id: the last start wins)
function warmStarts(db, uids) {
    const c = scache(db); if (!c) return;
    const need = [...new Set(uids)].filter((u) => u != null && !c.has(`st|${u}`)); if (!need.length) return;
    const m = new Map(need.map((u) => [u, new Map()]));
    const ph = need.map(() => "?").join(", ");
    for (const r of db.prepare(`select plan_uid pu, item_uid u, actor_agent a from events_live where plan_uid in (${ph}) and ev = 'start' order by id`).all(...need)) m.get(r.pu)?.set(r.u, r.a);
    for (const u of need) if (!c.has(`st|${u}`)) c.set(`st|${u}`, m.get(u));
}
// cross-plan "waits" targets: crossNet reads the nodes of target plans; their structure and journal in a batch are cheaper than rebuilding
// the network with single queries per node (the target's parks/pilots/questions stay lazy and are read on demand). A target already in the list costs nothing
function warmCross(s, names) {
    const c = scache(s.db); if (!c) return;
    const seen = new Set(names), targets = [];
    for (const n of names) for (const i of c.get(`pl|${n}`)?.items ?? []) for (const w of i.waits ?? []) if (isCross(w)) {
        const t = splitAddr(w)[0];
        if (!seen.has(t)) { seen.add(t); targets.push(t); }
    }
    if (!targets.length) return;
    warmPlans(s.db, targets);
    warmPlanEvents(s.db, targets.map((n) => [n, planUid(s.db, n)]));
}
function warmReads(s, names) {
    const list = [...new Set((names ?? []).filter(Boolean))];
    if (!list.length || !scache(s.db)) return;
    warmPlans(s.db, list); // pl| + pu| + pex| + pv| + pr| + pt| + pc| (plans rows come from planGroups, not from a second query)
    warmPlanRows(s, list); // only names missing in the base (the rest is already warmed by prow)
    warmPlanEvents(s.db, list.map((n) => [n, planUid(s.db, n)]));
    warmClosed(s.db, list);
    warmParks(s.db, list);
    warmBaselines(s.db, list); // + ic| (stages' creation dates)
    const uids = list.map((n) => planUid(s.db, n));
    warmStarts(s.db, uids);
    warmNows(s.db, uids);
    warmPromises(s.db, uids);
    warmQuestions(s.db, uids);
    warmPilots(s.db, uids);
    warmCross(s, list); // targets of cross-plan "waits" from the plans already read: the structure in a batch, not inside the crossNet rebuild
}
// Exported reading views go through readScope: pure readers are memoized by their arguments,
// per-plan parsing is warmed by batch queries (warmReads). A repeated call from inside a scope reuses
// the outer scope; any write (tx) resets the cache. Outside a scope the behaviour is exactly as before.
export function questionsView(s, ctx, o = {}) { return readScope(s, () => questionsView0(s, ctx, o)); }
export function questionView(s, ctx, name, ref) { return readScope(s, () => questionView0(s, ctx, name, ref)); }
export function pilotsView(s, ctx, o = {}) { return readScope(s, () => pilotsView0(s, ctx, o)); }
export function pilotOne(s, ctx, name, ref) { return readScope(s, () => pilotOne0(s, ctx, name, ref)); }
export function listPlans(s, ctx, o = {}) { return readScope(s, () => listPlans0(s, ctx, o)); }
export function planView(s, ctx, name, o = {}) { return readScope(s, () => { warmReads(s, o.standalone ? [name] : [name, ...openNames(s, ctx)]); return planView0(s, ctx, name, o); }); }
// the cross-plan parts of the screens, out of the views (plan-view-light): the side panel's list of plans with their hanging counters, the
// load of every person across open plans (with plans — only these of the open visible ones, in set order, as allView), the people
// directory (core.people). The reader's rights are the same as in the views: only the plans the actor sees.
export function plansIndexView(s, ctx) { return readScope(s, () => { warmReads(s, planNames(s, ctx)); return plansIndex(s, ctx); }); }
export function loadAllView(s, ctx, { plans = null, area = null } = {}) {
    return readScope(s, () => {
        if (!plans && area == null) return loadAll(s, ctx, null);
        const names = allNames(s, ctx, { plans, area });
        warmReads(s, names);
        return loadAll(s, ctx, names);
    });
}
// the first copy of the three for a served page's boot (a local serve embeds it into the HTML: the first draw is complete, no flicker)
export function sideView(s, ctx) { return { people: peopleList(s), plans: plansIndexView(s, ctx), loadAll: loadAllView(s, ctx) }; }
export function itemView(s, ctx, name, key) { return readScope(s, () => { warmReads(s, [name]); return itemView0(s, ctx, name, key); }); }
export function rows(s, ctx, name) { return readScope(s, () => { warmReads(s, [name]); return rows0(s, ctx, name); }); }
export function findView(s, ctx, o = {}) { return readScope(s, () => findView0(s, ctx, o)); }
export function hangingView(s, ctx, o = {}) { return readScope(s, () => hangingView0(s, ctx, o)); }
export function meView(s, ctx) { return readScope(s, () => meView0(s, ctx)); }
export function allView(s, ctx, o = {}) { return readScope(s, () => { warmReads(s, allNames(s, ctx, o)); return allView0(s, ctx, o); }); }
export function doneView(s, ctx, o = {}) { return readScope(s, () => doneView0(s, ctx, o)); }
export function reportView(s, ctx, o = {}) { return readScope(s, () => reportView0(s, ctx, o)); }
export function feedView(s, ctx, o = {}) { return readScope(s, () => feedView0(s, ctx, o)); }
export function outcomesView(s, ctx, o = {}) { return readScope(s, () => outcomesView0(s, ctx, o)); }
export function outcomeView(s, ctx, ref) { return readScope(s, () => outcomeView0(s, ctx, ref)); }
// hanging: waits for a decision · deployed but not closed · behind the baseline · in progress without events for 5+ working days
// mine (and there is an account): only one's own: the assignee is the account or its agent, or the stage's last event was written by it
function hanging(s, ctx, { mine = false } = {}) {
    return mine ? hangingRows(s, ctx, { mine }) : memo(s, ctx, "hanging", () => hangingRows(s, ctx, {}));
}
// progress (only "For me", meView): one's own stage in progress that hangs for nothing else gets a row of kind progress; hanging views never ask for it
function hangingRows(s, ctx, { mine = false, progress = false } = {}) {
    const out = [];
    // one's own: the assignee is the account or its agent (<key>.<name>), or the stage's last event is its; for a mirror the account is the one that
    // created it (mirror_actor; if none, nothing in the mirror is one's own)
    const ownOf = (a) => (a ? { id: a.id, set: new Set([a.key, ...s.db.prepare("select key from people where kind = 'agent' and owner_key = ?").all(a.key).map((r) => r.key)]), key: a.key } : { id: undefined, set: new Set(), key: null });
    const me = mine && ctx.actor ? ownOf(ctx.actor) : null;
    const { after, workBetween } = calendar(s);
    const today = d(todayTz()), nowAt = nowTzMinute();
    const names = openNames(s, ctx);
    warmReads(s, names); // each plan is one trip for its data, then the readers take it from the scope cache
    for (const name of names) {
        const pr = planRow(s, name);
        const own = !mine ? null : pr.mirror_of ? ownOf(mirrorActor(pr)) : me;
        const p = loadPlan(s.db, name), evs = loadEvents(s.db, name);
        // events_live: an annulled event does not make a stage "one's own" by the author of the last move
        const lastBy = own ? new Map(s.db.prepare(`select i.key, e.actor_user_id a from events_live e join items i on i.uid = e.item_uid and i.removed_at is null where e.plan_uid = ${PU} and e.ev <> 'hitch' order by e.id`).all(name).map((e) => [e.key, e.a])) : null;
        const shown = new Set();
        const rs = rowsOf(s, p, evs), A = authors(s), AG = agentsOf(s, p);
        // rollout: the wave number on the row of an open pilot and the stage's rollout next to the row
        const rw = new Map([...pilotsByItem(pilotsOf(s.db, [p.uid]))].map(([u, ps]) => [u, rolloutWaves(ps)]));
        const rwp = new Map([...rw].map(([u, ch]) => [u, wavesOfPilot(ch)]));
        // promises (009): the plan's current promises by target uid and the current moment; rules 1–4 of design "Hanging rows"
        const proms0 = currentPromises(s.db, p.uid), nowMs = Date.now();
        const dlbl = (pr) => { const loc = new Date(Date.parse(pr.due)).toLocaleString("sv-SE", { timeZone: pr.due_tz ?? PLAN_TZ, hourCycle: "h23" }); return `${loc.slice(8, 10)}.${loc.slice(5, 7)} ${loc.slice(11, 16)}`; };
        for (const { i, s: x, r, b, park } of rs) {
            if (x.status === "done") continue;
            // one's own: also a question of the stage that the account asked or that is addressed to it
            const myQ = own && (x.questions ?? []).some((q) => toMe({ actor: { id: own.id } }, q) || (own.id != null && q.author.actor_user_id === own.id));
            // one's own: also a pilot of the stage that the account created
            const myP = own && own.id != null && ([...(x.pilots ?? []), ...(x.pilotAccepted ? [x.pilotAccepted] : [])].some((pl) => pl.author.actor_user_id === own.id) || x.pilotAccepted?.end.actor_user_id === own.id);
            // acceptance (010): a reported stage is one's own for its checker (by account); without a checker, for the plan owner and co-owners
            const chkP = i.checker ? pplByKey(s.db).get(i.checker)?.account_id ?? null : null;
            const myChk = own && x.status === "reported" && (i.checker ? chkP != null && own.id != null && String(chkP) === String(own.id) : ownsPlan(pr, ctx.actor));
            if (own && !myQ && !myP && !myChk && !own.set.has(i.who) && !(own.key && i.who?.startsWith(`${own.key}.`)) && (own.id == null || lastBy.get(i.key) !== own.id)) continue;
            // a hitch is not a move of the work: "the last event" (staleness, one's own by --mine) does not count it, nor does the fold
            const last = x.events.filter((e) => e.ev !== "hitch").at(-1)?.at.slice(0, 10);
            const nw = rs.nows.get(i.uid)?.cur;
            const cuts = rs.cuts.get(i.uid);
            const dm = (v) => `${v.slice(8, 10)}.${v.slice(5, 7)}`; // "dd.mm" from an ISO day, for the "cut"
            const ag = AG(i);
            const pif = promInfo(proms0.get(i.uid), nowMs); // the stage's promise against now and the forecast (rules 1–2); null without a due
            const row = (kind, since, why, extra = {}) => out.push({ plan: name, planTitle: p.title, key: i.key, title: i.title, status: x.status, who: i.who, kind, since, why, note: i.note, mr: x.mr, end: r ? iso(r.end) : null, ...(park ? { parked: park } : {}), planUid: p.uid, uid: i.uid, ...(nw ? { now: nowView(A, nw) } : {}), ...(ag ? { agent: ag } : {}), ...extra });
            // waits for a decision: the stage's open questions; it hangs since the earliest one, the reason is the last one, the addressees are theirs.
            // rule 4: a question open with due < now — the row is overdue, the why is prefixed with the decide-by moment
            const owner = () => { const qs = x.questions; for (const q of qs) shown.add(q.uid); const od = qs.map((q) => proms0.get(q.uid)).find((pr) => pr?.due && Date.parse(pr.due) < nowMs); row("owner", qs.map((q) => q.at).sort()[0], od ? `decide by ${dlbl(od)} — overdue. ${x.why ?? ""}`.trimEnd() : x.why, { ...(od ? { overdue: true } : {}), questions: qs.map((q) => q.id), to: [...new Map(qs.map((q) => [q.to.owner ? OWNER_TO : q.to.key, toView(q.to)])).values()] }); };
            // a parked stage hangs only for a question, as a question; waiting, staleness and slip do not happen while parked.
            // rule 1 applies to a parked stage too: a promise passed is late even while parked
            if (park) { if (pif?.passed) row("late", pif.pday, `promised ${pif.by}, not done`, { promise: pif.extra }); if (x.waitingOwner) owner(); continue; }
            if (x.waitingOwner) owner();
            else if (x.waitingExternal) row("external", last, x.why);
            // observing with open pilots gives their rows (below), not "deployed, not closed"; the last pilot accepted: close with an effect
            else if (x.status === "observe") { if (!x.pilots?.length) row("observe", [x.deployed, x.observeSince].filter(Boolean).sort().at(-1), x.pilotAccepted ? `pilot ${x.pilotAccepted.id} accepted: close with an effect (aiplan done ${name}/${i.key} --effect "…")` : "deployed: close with an effect"); }
            // acceptance (010): a reported stage waits for a check — one row of kind "check" since the report, before the late checks (the work
            // is over, what hangs is the check); the addressee is the checker, or the plan owner when the stage names none
            else if (x.status === "reported") {
                const ck = i.checker ? pplByKey(s.db).get(i.checker) ?? null : null;
                row("check", x.reported, `reported ${dm(x.reported)}, waits for a check by ${ck?.name ?? i.checker ?? "plan owner"}`,
                    { check: i.check ?? null, checker: i.checker ?? null, to: [toView(ck ? { key: ck.key, name: ck.name } : { owner: true, name: "plan owner" })] });
            }
            else if (nw?.overdue) row("late", nw.by, `remaining by ${nw.by}: overdue by ${nw.overdue} days, no records after it`, { overdue: nw.overdue });
            // rules 1–2 (009): the promise passed → late since the promised day; else the forecast end is later than the promised day → late since today
            else if (pif?.passed) row("late", pif.pday, `promised ${pif.by}, not done`, { promise: pif.extra });
            else if (pif && r && iso(r.end) > pif.pday) row("late", todayTz(), `forecast ${dm(iso(r.end))}, promised ${pif.by}`, { promise: pif.extra });
            // a cut: the stage ends earlier than its open inputs (plan-cut-lint): one late row per stage, the inputs in cut
            else if (cuts?.length) row("late", iso(r.end), `cut: waits for ${cuts[0].id} (forecast ${dm(cuts[0].end)}), but itself ends ${dm(iso(r.end))}${cuts.length > 1 ? ` and ${cuts.length - 1} more` : ""}`, { cut: cuts });
            else if (x.status === "progress" && last && workBetween(after(d(last)), today) >= 5) row("stale", last, `no events for ${workBetween(after(d(last)), today)} working days`);
            else if (b && r.end > b.end && iso(b.end) < todayTz()) row("late", iso(b.end), `baseline ${iso(b.end)}, forecast ${iso(r.end)}`);
            else if (progress && x.status === "progress") row("progress", last ?? null, null);
            // the stage's open pilots, one row per pilot: where, the next check (overdue; if none, "waits for a decision"), the criterion
            for (const pl of x.pilots ?? []) row("pilot", pl.at, pl.criterion, { pilot: { ...pilotBrief(pl, nowAt, rwp.get(i.uid)?.get(pl.uid)), where: pl.where, criterion: pl.criterion, since: pl.since, uid: pl.uid }, ...rolloutField(i, rw.get(i.uid)) });
        }
        // an open question without a stage in the rows (a plan's question; the stages are dropped, done or removed) gets its own "waits for a decision" row: key null, question is the id.
        // rule 4: an open question with due < now is overdue like a stage's owner row
        for (const q of questionsOf(s.db, [p.uid])) {
            if (q.state !== "open" || shown.has(q.uid)) continue;
            if (own && !toMe({ actor: { id: own.id } }, q) && !(own.id != null && q.author.actor_user_id === own.id)) continue;
            const qpr = proms0.get(q.uid), qod = qpr?.due && Date.parse(qpr.due) < nowMs;
            out.push({ plan: name, planTitle: p.title, key: null, title: q.text.split("\n")[0].slice(0, 200), kind: "owner", since: q.at, why: qod ? `decide by ${dlbl(qpr)} — overdue. ${qOpenWhy(q)}` : qOpenWhy(q), ...(qod ? { overdue: true } : {}), question: q.id, questions: [q.id], to: [toView(q.to)], planUid: p.uid, uid: q.uid,
                ...(q.items.length ? { items: q.items.map((i) => `${i.plan ?? name}/${i.key}`) } : {}) });
        }
        // rule 3 (009): the plan's own promise against the latest forecast end of its not-done stages — one plan-level row (key null, planLevel),
        // shown on the page as a plan row; "For me" shows it to the plan owner and co-owners
        const ppr = proms0.get(p.uid), ppif = promInfo(ppr, nowMs);
        if (ppif && !closedOf(s, name)) {
            const ends = rs.filter(({ s: x, r }) => x.status !== "done" && r).map(({ r }) => iso(r.end)).sort();
            const lastEnd = ends.at(-1) ?? null;
            if (ppif.passed ? ends.length > 0 : lastEnd != null && lastEnd > ppif.pday)
                out.push({ plan: name, planTitle: p.title, key: null, title: p.title, kind: "late", since: ppif.passed ? ppif.pday : todayTz(),
                    why: ppif.passed ? `plan promised ${ppif.by}, not done` : `plan forecast ${lastEnd.slice(8, 10)}.${lastEnd.slice(5, 7)}, promised ${ppif.by}`, planLevel: true, promise: ppif.extra, planUid: p.uid, uid: p.uid });
        }
    }
    // goals: rows of kind goal are the reader's open goals, overdue by measurement or by date (see goalHangRows)
    for (const g of goalHangRows(s, ctx, mine)) out.push(g);
    // cards: a mismatch between a Kaiten card and the stages gives rows of kind card with the address C-n (see cardHangRows)
    for (const c of cardHangRows(s, ctx)) out.push(c);
    // inside a kind, by "when" ("remaining": by; pilots by the next check; goals and cards by the date of the mismatch), without a date at the end in the former order (the sort is stable)
    const at = (r) => (r.pilot ? nextKey(r.pilot.next) : r.goal || r.card ? r.since ?? "\uffff" : r.now?.by ?? "\uffff");
    return out.sort((a, b) => at(a).localeCompare(at(b)));
}
// people's load across plans names (by default all open ones): { who: { day: ["plan/key — title"…] } }: open stages on the assignee's working
// days
const loadAll = (s, ctx, names = null) => memo(s, ctx, names ? `loadAll:${names.join(",")}` : "loadAll", () => loadAllRows(s, ctx, names ?? openNames(s, ctx)));
function loadAllRows(s, ctx, names) {
    const out = {};
    const { isWork } = calendar(s);
    warmReads(s, names);
    for (const name of names) {
        const p = loadPlan(s.db, name);
        for (const { i, s: x, r } of rowsOf(s, p, loadEvents(s.db, name))) {
            if (!i.who || isFinished(x) || !r) continue; // parked and finished (done, reported — the work is over, the check is another's) are not in the load
            const per = (out[i.who] ??= {});
            for (let t = new Date(+r.start); t <= r.end; t = new Date(+t + DAY)) if (isWork(t, i.who)) (per[iso(t)] ??= []).push(`${name}/${i.key} — ${i.title}`);
        }
    }
    return out;
}
// the page's list of plans (the side panel): all visible ones except published drafts; owner: the plan is mine (locally there is no actor, so
// all are mine; a mirror is not mine), draft_of: a draft of which plan, mirror: a mirror of a server plan (aiplan mirror), closed: the close date; hanging: over open ones;
// who: per assignee of an open plan [in progress, waits for a decision, stale]
const plansIndex = (s, ctx) => memo(s, ctx, "plans", () => plansIndexRows(s, ctx, hanging(s, ctx)));
function plansIndexRows(s, ctx, h) {
    warmReads(s, planNames(s, ctx)); // the page's list of plans touches all visible ones, "open" ones are a subset of them
    const open = new Set(openNames(s, ctx));
    return planNames(s, ctx).map((n) => planRow(s, n)).filter((r) => !r.published_to).map((r) => {
        const p = loadPlan(s.db, r.name), mine = h.filter((x) => x.plan === r.name), who = {}, kinds = {};
        const closed = closedOf(s, r.name)?.at ?? null;
        const add = (k, n) => { if (k) (who[k] ??= [0, 0, 0])[n]++; };
        for (const x of mine) { kinds[x.kind] = (kinds[x.kind] ?? 0) + 1; if (x.kind === "owner" || x.kind === "stale") add(x.who, x.kind === "owner" ? 1 : 2); }
        let gaps = 0, parked = null; // the fold of the parked journal, one per plan: for an open one, from rowsOf
        if (open.has(r.name)) {
            // one fold per plan: "in progress" and "no context" come from the same rows (dropped ones are not in them, and contextGaps skips them too)
            const rows = rowsOf(s, p, loadEvents(s.db, r.name));
            parked = rows.parks.plan;
            for (const { i, s: x } of rows) if (x.status === "progress" || x.status === "observe") add(i.who, 0);
            gaps = contextGaps(p, new Map(rows.map(({ i, s: x }) => [i.key, x]))).length;
        } else if (!closed) gaps = contextGaps(p, foldFull(s.db, p, loadEvents(s.db, r.name))).length;
        if (!open.has(r.name)) parked = parksOf(s, r.name).plan;
        // the plan's open questions (the Questions section): for a plan that is not closed, all open ones
        const qn = open.has(r.name) ? questionsOf(s.db, [p.uid]).filter((q) => q.state === "open").length : 0;
        // open pilots (the Pilots section) by the plan's Hanging rows (live open stages)
        const pn = mine.filter((x) => x.kind === "pilot").length;
        return { name: r.name, title: p.title, area: r.area ?? null, gaps, hanging: mine.length, kinds, who, ...(qn ? { questions: qn } : {}), ...(pn ? { pilots: pn } : {}),
            owner: !r.mirror_of && (!ctx.actor || ownsPlan(r, ctx.actor)), draft_of: r.draft_of ?? null, mirror: !!r.mirror_of, closed,
            ...(parked ? { parked: true } : {}) };
    });
}
// done for a period: milestones (closed stages with an effect) and log entries (logs), the common source of the report and the Done tab
function doneRows(s, ctx, since, only, logSuffix) {
    const out = [], A = authors(s);
    for (const name of planNames(s, ctx).filter((n) => !planRow(s, n).draft_of)) {
        if (only && name !== only) continue;
        const p = loadPlan(s.db, name), evs = loadEvents(s.db, name), st = fold(p, evs), ja = journalAuthors(s, "events", name);
        const titles = new Map(p.items.map((i) => [i.key, i.title]));
        // the milestone's author is whoever recorded its done (the last one). Acceptance (010): a stage that reported and waits for a check is
        // not a milestone yet — its row is "reported" (with the kind of the check and who accepts); an accepted one is a milestone, with the evidence
        for (const i of p.items) {
            const x = st.get(i.key);
            if (!x.done || x.done < since || x.dropped) continue;
            const au = A.of(ja.get(x.events.filter((e) => e.ev === "done").at(-1)?.uid));
            const base = { at: x.done, id: `${name}/${i.key}`, plan: name, planTitle: p.title, key: i.key, title: i.title, effect: x.effect, mr: x.mr, note: i.note, who: i.who };
            if (x.status === "reported") out.push({ kind: "reported", ...base, check: i.check ?? null, checker: i.checker ?? null, ...au });
            else out.push({ kind: "milestone", ...base, ...(x.verified ? { verified: x.verified } : {}), ...au });
        }
        // the stage and the assignee of a log entry are current addresses (a rename does not break them; a removed stage gives its last key)
        for (const l of s.db.prepare(`select l.*, ${ITEM_KEY("i", "l.item")} ikey, i.title ititle, coalesce(w.key, l.who) wkey from logs l left join items i on i.uid = l.item_uid left join people w on w.uid = l.who_uid where l.plan_uid = ${PU} and l.at >= ? order by l.id`).all(name, since))
            out.push({ kind: "log", at: l.at, id: logId(l, logSuffix), plan: name, planTitle: p.title, item: l.ikey ? `${name}/${l.ikey}` : undefined, itemTitle: l.ikey ? l.ititle || titles.get(l.ikey) : undefined, title: l.text, mr: l.mr ? l.mr.split(",") : [], who: l.wkey, ...A.of(l) });
    }
    const num = (id) => Number(id.match(/^L-(\d+)/)?.[1] ?? 0);
    return out.sort((a, b) => a.at.localeCompare(b.at) || a.kind.localeCompare(b.kind) || num(a.id) - num(b.id) || a.id.localeCompare(b.id));
}
// the stage's agent in views: { agent: { key, name, from, silent_since? } } or nothing
const agentField = (a) => (a ? { agent: a } : {});
function ganttView(s, ctx, p, evs, logSuffix) {
    warmReads(s, [p.name]); // the plan's journal, questions, pilots, "remaining" and parked in a batch, before per-stage selections
    const { workBetween } = calendar(s);
    const A = authors(s), cf = fixRightOf(s, ctx, p.name), ce = eventRightOf(s, ctx, p.name);   // "fix" and "event" are flags of the reader, not in the views cache
    const rs = rowsOf(s, p, evs), pk = rs.parks, X = rs.X, AG = agentsOf(s, p);
    const early = new Map();
    for (const x of earlyStarts(p, foldFull(s.db, p, evs), X)) early.set(x.key, [...(early.get(x.key) ?? []), x.waits]);
    const un = unplannedOf(s, p);
    // the stages' questions: briefly on the stage, the records (asked, answer, withdrawal, redirect) in its journal
    const qi = qsByItem(questionsOf(s.db, [p.uid]));
    // the stages' pilots: briefly on the stage (all, by number), in full in the Pilots window; the rollout: waves and total coverage on the stage
    const pi = pilotsByItem(pilotsOf(s.db, [p.uid])), nowAt = nowTzMinute();
    const rw = new Map([...pi].map(([u, ps]) => [u, rolloutWaves(ps)])), rwp = new Map([...rw].map(([u, ch]) => [u, wavesOfPilot(ch)]));
    // the stages' goals: open goals linked to the plan's stages, on the stage's row
    const outg = outGoalsByItem(s, p.items.map((i) => i.uid));
    // a Kaiten card: the card field on the stage's row, if the stage is linked
    const cdo = cardsOfItem(s.db, p.items.map((i) => i.uid));
    // outputs in other plans (who waits for this plan's stages), visible to the reader; dates and status from the network of plans
    const outs = crossOuts(s, ctx, p.name), XN = outs.size ? crossNet(s) : null;
    const outOf = (u) => outs.get(u)?.map((o) => { const it = XN.item(o.key); return { ...o, ...(it ? { status: it.status, start: it.start, end: it.end, ...(it.parked ? { parked: it.parked, chain: it.chain } : {}), ...(it.dropped ? { dropped: it.dropped } : {}) } : {}) }; });
    // parked (r null): no dates, slack or critical path; parked says why (plan | self is a journal record, chain is what it waits for), pos and
    // chain are the place in the chain without a calendar and "≈ N working days to the end of the stage if started"
    const proms = currentPromises(s.db, p.uid), nowMs = Date.now(); // promises (009): once per plan, not per stage
    const items = rs.map(({ i, s: x, r, b, park, pos }) => {
        const na = crossOut(s, ctx, i), o = outOf(i.uid);
        // promises (009): the stage's promise and promiseLate on its row — "forecast" (the forecast end is later than the promise's day)
        // or "passed" (the promise has passed); a done stage keeps its promise, its lateness is history
        const pr = proms.get(i.uid), pl = pr && x.status !== "done" ? promiseLateOf(pr, r ? iso(r.end) : null, nowMs) : null;
        return { key: i.key, track: i.track, title: i.title, status: x.status, start: r ? iso(r.start) : undefined, end: r ? iso(r.end) : undefined, baseStart: b ? iso(b.start) : undefined, baseEnd: b ? iso(b.end) : undefined,
            days: r ? Math.max(1, workBetween(r.start, r.end, i.who)) : undefined, est: i.dur, who: i.who, waitingExternal: x.waitingExternal, shift: x.shift || undefined, waits: i.waits, critical: r?.critical, slack: r?.slack, waitingOwner: x.waitingOwner, why: x.why, mr: x.mr, effect: x.effect, note: i.note, early: early.get(i.key),
            // the stage's journal is the same itemEventViews as in itemView: n, state, at_was, fixes and can.fix, the panel is drawn from it
            events: [...itemEventViews(s.db, p, i.uid, i.key, A, cf), ...logsOf(s, p.name, i.key, logSuffix, A), ...parkEventsOf(A, pk, i.key), ...qJournal(A, qi.get(i.uid) ?? [])].sort((a, b) => a.at.localeCompare(b.at)), uid: i.uid, ...unplannedField(un.get(i.key)),
            ...(qi.get(i.uid)?.length ? { questions: qi.get(i.uid).map((q) => qBrief(q, A)) } : {}), ...nowFields(A, rs.nows.get(i.uid)),
            ...(rs.cuts.get(i.uid)?.length ? { cut: rs.cuts.get(i.uid) } : {}), // "cut": open inputs later than the stage's end (plan-cut-lint)
            ...(pr ? { promise: promiseView(pr) } : {}), ...(pl ? { promiseLate: pl } : {}), // the promise (009) and its risk against the forecast
            ...(outg.get(i.uid)?.length ? { goals: outg.get(i.uid) } : {}), // "works toward a goal"
            ...(cdo.get(i.uid) ? { card: cdo.get(i.uid) } : {}), // a Kaiten card
            ...(pi.get(i.uid)?.length ? { pilots: pi.get(i.uid).map((x) => pilotBrief(x, nowAt, rwp.get(i.uid)?.get(x.uid))) } : {}), ...rolloutField(i, rw.get(i.uid)),
            ...(park ? { parked: { kind: park, ...(park === "self" ? parkInfo(A, pk.items.get(i.key)) : park === "chain" ? { waits: i.waits.filter((w) => rs.some((y) => y.i.key === w && y.park) || (isCross(w) && rs.isUn(w))) } : {}) }, pos, chain: pos.from + pos.len } : {}),
            ...(na ? { waitsUnavailable: na } : {}), ...(o ? { outs: o } : {}), ...agentField(AG(i)),
            // acceptance (010): the kind of the confirmation and who accepts; a reported stage waits, an accepted one carries the evidence
            ...(i.check ? { check: i.check, checker: i.checker ?? null } : {}), ...(x.reported ? { reportedAt: x.reported } : {}), ...(x.verified ? { verified: x.verified } : {}), ...(x.rejected ? { rejected: x.rejected } : {}),
            can: { event: ce(i) } };
    });
    const g = p.goal && items.find((i) => i.key === p.goal);
    const gmv = g ? { key: g.key, title: g.title, end: g.end, baseEnd: g.baseEnd } : undefined;   // the milestone; goal is the former name, the same object
    const estimate = estimateOf(rs);
    // inputs from other plans are the Gantt's ghost bars: the target's title, status and dates (an available target is seen by every reader of the plan)
    const external = X ? [...new Set(p.items.flatMap((i) => (i.waits ?? []).filter(isCross)))].sort().map((w) => X.item(w)).filter(Boolean) : [];
    return { kind: "gantt", plan: p.name, uid: p.uid, title: p.title, note: p.note, ...ownersField(s, p.name), today: todayTz(), daysOff: [...s.off].sort(), tracks: p.tracks, items, mrUrl: MR_URL,
        milestone: gmv, goal: gmv,
        ...(pk.plan ? { parked: parkInfo(A, pk.plan) } : {}), ...(estimate ? { estimate } : {}), ...(external.length ? { external } : {}) };
}
// ── views (read only) ──────────────────────────────────────────────────────────────────────────────────
// plans: a plan's id is its name; closed ones only with all
function listPlans0(s, ctx, { all = false } = {}) {
    return s.db.prepare(`select p.name, p.title, p.goal, p.milestone, p.area, p.owner_user_id, p.visibility, ${coCols("p")} , p.source_uid, p.draft_of, p.mirror_of, p.mirror_at, p.mirror_lost_at, (select count(*) from items i where i.plan = p.name and i.removed_at is null) n, (select count(*) from events_live e where e.plan_uid = p.uid) ev, p.uid from plans p where p.published_to is distinct from ? order by p.created_at`).all(MIRROR_REMOVED)
        .filter((p) => vis(s, ctx, p))
        .map((p) => ({ ...p, parked: parksOf(s, p.name).plan }))
        .map((p) => ({ name: p.name, title: p.title, milestone: p.milestone ?? p.goal, goal: p.milestone ?? p.goal, area: p.area ?? null, items: p.n, events: p.ev, closed: closedOf(s, p.name), source_uid: p.source_uid ?? null, draft_of: p.draft_of ?? null,
            own: ownsPlan(p, ctx.actor), uid: p.uid, ...(p.draft_of && ownsPlan(p, ctx.actor) ? ((x) => (x ? { shared: x } : {}))(draftShareOf(s, ctx, p.name)) : {}), ...(p.mirror_of ? { mirror: { of: p.mirror_of, at: p.mirror_at, lost: p.mirror_lost_at ?? null } } : {}),
            ...(p.parked ? { parked: { at: p.parked.at, why: p.parked.why } } : {}) }))
        .filter((p) => all || !p.closed);
}
// a plan's Gantt; standalone: only the plan itself (build file), without closing, tabs and people's load
function planView0(s, ctx, name, { logSuffix = "", standalone = false } = {}) {
    allow(s, ctx, "ls", name);
    const pl0 = loadPlan(s.db, name);
    const v = ganttView(s, ctx, pl0, loadEvents(s.db, name), logSuffix);
    // promises (009): the plan's own promise, and the sums of the stage hours — "open" (not-done stages that have hours) and "all"
    const proms0 = currentPromises(s.db, pl0.uid), planPr = proms0.get(pl0.uid);
    if (planPr) v.promise = promiseView(planPr);
    const hs = v.items.map((it) => ({ st: it.status, h: it.promise?.hours })).filter((x) => x.h != null);
    v.hours = { open: hs.filter((x) => !FINISHED.has(x.st)).reduce((a, x) => a + x.h, 0), all: hs.reduce((a, x) => a + x.h, 0) };
    // the build file is one offline HTML: it keeps the people directory inline (a served page fetches it apart: /api/people)
    if (standalone) { v.people = peopleList(s); return v; }
    // the cross-plan parts (people, the plans index, the load across plans) are not in a view: they come from /api/people,
    // /api/plans-index and /api/load-all (core plansIndexView, loadAllView, people)
    v.closed = closedOf(s, name) ?? undefined; v.area = planRow(s, name).area ?? null;
    return v;
}
// a stage and its events; a dropped one: { dropped: true } and the journal
function itemView0(s, ctx, name, key) {
    const { plan, events } = openPlan(s, ctx, "show", name);
    key = need(plan, key, s);
    const allRows = rowsOf(s, plan, events), found = allRows.find((x) => x.i.key === key);
    if (!found) { const di = plan.items.find((x) => x.key === key); return { key, dropped: true, events: di ? itemEventViews(s.db, plan, di.uid, key, authors(s), fixRightOf(s, ctx, name)) : [] }; }
    const { i, s: x, r, park, pos } = found;
    const pk = parksOf(s, name), A = authors(s), nw = allRows.nows.get(i.uid), pls = pilotsOf(s.db, [plan.uid]).filter((x) => x.item.uid === i.uid);
    const qs = qsByItem(questionsOf(s.db, [plan.uid])).get(i.uid) ?? [];
    // moves of an agent's assignment (--take) are log entries of the stage: shown among its events
    const takes = logsOf(s, name, key, "", A).filter((l) => l.why.slice(l.why.indexOf(": ") + 2).startsWith(TAKE_TEXT)).map((l) => ({ ...l, ev: "take" }));
    const pe = [...parkEventsOf(A, pk, key), ...qJournal(A, qs), ...takes].map(({ actor, via, ...e }) => e);
    // cross-plan: unavailable targets for the reader (crossOut), outs in other plans that the reader can see
    const na = crossOut(s, ctx, i), outs = crossOuts(s, ctx, name).get(i.uid);
    const { unplanned: _mark, unplanned_from: _from, agent: _agent, rollout_target: _rt, rollout_unit: _ru, ...i0 } = i;
    // rollout (since 2026-11-19): the stage's waves and their numbers on short pilots ("wave k of n")
    const rch = rolloutWaves(pls), rwp = wavesOfPilot(rch), itemGoals = outGoalsByItem(s, [i.uid]).get(i.uid), ic = cardsOfItem(s.db, [i.uid]).get(i.uid);
    // stage history: the whole journal with numbers, annulled events and fixes (itemEventViews), not only events_live
    const ev = itemEventViews(s.db, plan, i.uid, key, A, fixRightOf(s, ctx, name));
    return { key, dropped: false, item: { ...i0, ...agentField(agentsOf(s, plan)(i)), ...unplannedField(unplannedOf(s, plan).get(key)), status: x.status, waitingOwner: x.waitingOwner, mr: x.mr, effect: x.effect, start: r ? iso(r.start) : null, end: r ? iso(r.end) : null, slack: r ? r.slack : null, critical: r ? r.critical : false,
        ...(park ? { parked: park, chain: pos.from + pos.len } : {}), ...(na ? { waitsUnavailable: na } : {}), ...(outs ? { outs } : {}), ...(qs.length ? { questions: qs.map((q) => qBrief(q, A)) } : {}), ...nowFields(A, nw),
        ...(allRows.cuts.get(i.uid)?.length ? { cut: allRows.cuts.get(i.uid) } : {}), ...(itemGoals?.length ? { goals: itemGoals } : {}), ...(pls.length ? { pilots: pls.map((x) => pilotBrief(x, undefined, rwp.get(x.uid))) } : {}), ...rolloutField(i, rch), ...(ic ? { card: ic } : {}),
        // acceptance (010): the day of the report, the evidence and the one who accepted, the reason of a rejection (check and checker are in i0)
        ...(x.reported ? { reportedAt: x.reported } : {}), ...(x.verified ? { verified: x.verified } : {}), ...(x.rejected ? { rejected: x.rejected } : {}),
        can: { event: eventRightOf(s, ctx, name)(i) } }, events: pe.length ? [...ev, ...pe].sort((a, b) => a.at.localeCompare(b.at)) : ev, plan: name, planUid: plan.uid };
}
// plan summary rows: status, forecast, baseline, slack, deviation from the baseline (slip, working days)
function rows0(s, ctx, name) {
    const { plan, events } = openPlan(s, ctx, "ls", name);
    const { workBetween } = calendar(s);
    const rs = rowsOf(s, plan, events), pk = rs.parks, estimate = estimateOf(rs), un = unplannedOf(s, plan), A = authors(s), AG = agentsOf(s, plan);
    // rollout (since 2026-11-19): waves and total coverage on a stage row
    const rwv = new Map([...pilotsByItem(pilotsOf(s.db, [plan.uid]))].map(([u, ps]) => [u, rolloutWaves(ps)]));
    // parked: start/end/days/slack/slip are null, park is why, est is the estimate, chain is "≈ N to the end of the stage, if started"
    return { name, closed: closedOf(s, name), tracks: plan.tracks, rows: rs.map(({ i, s: x, r, b, park, pos }) => ({
        key: i.key, track: i.track, title: i.title, who: i.who, status: x.status, waitingOwner: x.waitingOwner, waitingExternal: x.waitingExternal,
        start: r ? iso(r.start) : null, end: r ? iso(r.end) : null, days: r ? workBetween(r.start, r.end, i.who) : null, slack: r ? r.slack : null, critical: r ? r.critical : false,
        baseStart: b ? iso(b.start) : null, baseEnd: b ? iso(b.end) : null,
        slip: !b || !r ? null : r.end > b.end ? workBetween(b.end, r.end) - 1 : r.end < b.end ? -(workBetween(r.end, b.end) - 1) : 0,
        mr: x.mr, effect: x.effect, done: x.done, ...(park ? { park, est: i.dur, chain: pos.from + pos.len } : i.dur === null ? { est: null } : {}), uid: i.uid, ...unplannedField(un.get(i.key)),
        // waits for the plan owner: whom exactly (addressees of open questions) and with which questions
        ...(x.waitingOwner ? { waitingFor: [...new Map(x.questions.map((q) => [q.to.owner ? OWNER_TO : q.to.key, toView(q.to)])).values()], questions: x.questions.map((q) => q.id) } : {}),
        // "remaining": the current one (no history in rows: it is in show and the panel); "cut": open inputs later than the stage end (plan-cut-lint)
        ...(rs.nows.get(i.uid)?.cur ? { now: nowView(A, rs.nows.get(i.uid).cur) } : {}), ...(rs.cuts.get(i.uid)?.length ? { cut: rs.cuts.get(i.uid) } : {}), ...agentField(AG(i)), ...rolloutField(i, rwv.get(i.uid)),
        // acceptance (010): the kind of the confirmation and who accepts; a reported stage waits for a check, an accepted one carries the evidence
        ...(i.check ? { check: i.check, checker: i.checker ?? null } : {}), ...(x.reported ? { reportedAt: x.reported } : {}), ...(x.verified ? { verified: x.verified } : {}), ...(x.rejected ? { rejected: x.rejected } : {}) })),
        ...(pk.plan ? { parked: { at: pk.plan.at, why: pk.plan.why } } : {}), ...(estimate ? { estimate } : {}), uid: plan.uid };
}
// stage search (aiplan find, aiplan show by key prefix): q is a case-insensitive substring (Cyrillic too: case is lowered in JS,
// not in the database: SQLite's lower() lowers only ASCII) in the key, title, stage description and in the key / title of its track; prefix:
// stages whose key starts with prefix (exact case, like an address). Plans: plan is one (right as for ls, invisible is not_found);
// without it: open visible ones (as in "Hanging"), with all also closed ones; drafts and published copies only by explicit plan. Stages: open ones,
// with all (and for prefix) also closed and dropped ones; erased ones (rm) are never searched. snippet: a fragment of the description around the first match
export const FIND_Q_MAX = 200, FIND_SNIPPET = 80;
const lowerRu = (x) => String(x ?? "").toLocaleLowerCase("en");
export function snippetOf(text, needle, width = FIND_SNIPPET) {
    const flat = String(text).replace(/\s+/g, " ").trim(), low = lowerRu(flat);
    // lowering almost never changes the length (İ is the exception): then the index cannot be mapped to the source string, so the fragment is from the start
    const at = low.length === flat.length ? Math.max(0, low.indexOf(lowerRu(needle).replace(/\s+/g, " "))) : 0;
    let from = Math.max(0, at - Math.floor((width - needle.length) / 2));
    const to = Math.min(flat.length, from + width);
    from = Math.max(0, to - width);
    return `${from > 0 ? "…" : ""}${flat.slice(from, to)}${to < flat.length ? "…" : ""}`;
}
function findView0(s, ctx, { q, prefix, plan: only, all = false } = {}) {
    const needle = typeof q === "string" ? q.trim() : "";
    if (!needle && !(typeof prefix === "string" && prefix)) fail("bad_request", "find: search text (q) or key start (prefix) is required");
    if (needle.length > FIND_Q_MAX) fail("bad_request", `find: search text is up to ${FIND_Q_MAX} characters`);
    if (only) allow(s, ctx, "ls", only);
    const names = only ? [only] : (all ? planNames(s, ctx).filter((n) => { const r = planRow(s, n); return !r.draft_of && !r.published_to; }) : openNames(s, ctx));
    const low = lowerRu(needle), wide = all || prefix != null;
    const out = [];
    for (const name of names) {
        const p = loadPlan(s.db, name), evs = loadEvents(s.db, name), st = foldFull(s.db, p, evs);
        const rs = new Map(rowsOf(s, p, evs).map((x) => [x.i.key, x]));
        const tracks = new Map(p.tracks.map((t) => [t.key, t]));
        // in plan row order (as ls); dropped ones are not in rows: after the live ones, in manual order
        const rank = new Map([...rs.keys()].map((k, n) => [k, n])), at = (i) => rank.get(i.key) ?? Infinity;
        for (const i of [...p.items].sort((a, b) => at(a) - at(b))) {
            const x = st.get(i.key), closed = x.status === "done" || !!x.dropped;
            if (closed && !wide) continue;
            const t = tracks.get(i.track);
            let match;
            if (prefix != null) { if (!i.key.startsWith(prefix)) continue; match = ["key"]; }
            else {
                match = [["key", i.key], ["title", i.title], ["note", i.note], ["track", t?.key], ["track", t?.title]].filter(([, v]) => v && lowerRu(v).includes(low)).map(([f]) => f);
                if (!match.length) continue;
                match = [...new Set(match)];
            }
            const r = rs.get(i.key)?.r, park = rs.get(i.key)?.park;
            out.push({ plan: name, planUid: p.uid, key: i.key, uid: i.uid, track: i.track, trackTitle: t?.title ?? null, title: i.title,
                status: x.dropped ? "dropped" : x.status, waitingOwner: x.waitingOwner, waitingExternal: x.waitingExternal,
                start: r ? iso(r.start) : null, end: r ? iso(r.end) : null, done: x.done ?? null, dropped: x.dropped ?? null, ...(park ? { parked: park } : {}),
                match, ...(match.includes("note") ? { snippet: snippetOf(i.note, needle) } : {}) });
        }
    }
    return { kind: "find", q: needle || null, prefix: prefix ?? null, rows: out };
}
// agent is the session's agent (name or key): rows of its agent, nobody's and of a silent agent; others' as a count per agent (hidden); allAgents: everything;
// only: rows of this agent only. The filter runs after memo: the view cache is per account, the agent is not part of the slot key
function hangingView0(s, ctx, { mine = false, agent = null, allAgents = false, only = null } = {}) {
    let rows = hanging(s, ctx, { mine });
    const keyOf = (x) => (x == null ? null : x.includes(".") || !ctx.actor ? x : agentRefKey(s, ctx, x).key);
    const onlyKey = keyOf(only), me = allAgents ? null : keyOf(agent);
    const hidden = new Map();
    if (onlyKey) rows = rows.filter((r) => r.agent?.key === onlyKey);
    else if (me) rows = rows.filter((r) => {
        if (!r.agent || r.agent.key === me || r.agent.silent_since) return true;
        const h = hidden.get(r.agent.key) ?? hidden.set(r.agent.key, { key: r.agent.key, name: r.agent.name, n: 0 }).get(r.agent.key);
        h.n++;
        return false;
    });
    return { kind: "hanging", title: "Hanging", today: todayTz(), rows, mrUrl: MR_URL,
        ...(me && !onlyKey ? { agent: me, ...(hidden.size ? { hidden: [...hidden.values()] } : {}) } : {}) };
}
// "For me" (the first page): questions waiting for the account's answer (open, addressed to it, "the plan owner" included when it owns the plan),
// its stages (hanging --mine plus its stages in progress) — without pilot, goal and card rows and without a stage whose open questions are all
// already in questions — and the open questions it (or its agent) asked of others. Without an account (local serve) nothing is "mine": empty lists
const ME_KINDS = new Set(["progress", "external", "owner", "stale", "observe", "late", "check"]);
function meView0(s, ctx) {
    const v = { kind: "me", title: "For me", today: todayTz(), me: ctx.actor?.key ?? null, questions: [], asked: [], stages: [], mrUrl: MR_URL };
    if (!ctx.actor) return v;
    v.questions = questionsView0(s, ctx, { mine: true }).rows;
    const toMeIds = new Set(v.questions.map((r) => r.id));
    v.asked = questionsView0(s, ctx, { who: ctx.actor.key }).rows.filter((r) => !toMeIds.has(r.id));
    // a plan-level promise row (key null, planLevel) is shown in "For me" only to the plan owner and co-owners (009, rule 3)
    v.stages = hangingRows(s, ctx, { mine: true, progress: true })
        .filter((r) => (r.key != null || (r.planLevel && ownsPlan(planRow(s, r.plan), ctx.actor))) && ME_KINDS.has(r.kind) && !(r.kind === "owner" && (r.questions ?? []).every((id) => toMeIds.has(id))))
        // a check (010) is the checker's (the plan owners' when the stage names none), not the assignee's: the work is over, what hangs is the check
        .filter((r) => r.kind !== "check" || (r.checker ? String(pplByKey(s.db).get(r.checker)?.account_id ?? "") === String(ctx.actor?.id) : ownsPlan(planRow(s, r.plan), ctx.actor)));
    return v;
}
// all plans in one Gantt: a plan is a group, a track is a lane inside it; keys with the plan prefix. plans is a set (?plans=a,b,c, ui/route.mjs
// plansParam): only these of the open visible ones, in set order (groups on the canvas as in the address). area is the area screen
// (?area=<name>): only the open visible ones with this area. Both — the set limited to the area. Invisible and nonexistent names are
// dropped silently, as if absent (the answer does not tell "no" from "not visible"); people's load is by these names
const allNames = (s, ctx, { plans = null, area = null } = {}) => {
    const open = openNames(s, ctx), openSet = new Set(open);
    const base = plans ? plans.filter((n) => openSet.has(n)) : open;
    const ar = area == null ? null : String(area).trim();
    return ar == null ? base : base.filter((n) => (planRow(s, n).area ?? null) === ar);
};
function allView0(s, ctx, { logSuffix = "", plans = null, area = null } = {}) {
    const want = plans ? new Set(plans) : null;
    if (area != null) { if (!areaOk(area)) fail("invalid", `area is an area name on one line, up to ${AREA_MAX} characters`); area = area.trim(); }
    const names = allNames(s, ctx, { plans, area });
    const views = names.map((n) => ganttView(s, ctx, loadPlan(s.db, n), loadEvents(s.db, n), logSuffix));
    // a stage key with the plan prefix; a cross-plan target is already in this form
    const pk = (n, k) => (isCross(k) ? k : `${n}/${k}`);
    const here = new Set(views.flatMap((v) => v.items.map((i) => `${v.plan}/${i.key}`)));
    // ghost bars: only targets in plans not on the canvas (closed, drafts); outs already on the canvas are drawn as arrows
    const external = [...new Map(views.flatMap((v) => v.external ?? []).filter((e) => !here.has(e.key)).map((e) => [e.key, e])).values()];
    return { kind: "gantt", plan: "/all", title: area != null ? `Area: ${area}` : want ? "Selected plans" : "All plans", ...(area != null ? { area } : {}), ...(want ? { subset: names } : {}), today: todayTz(), daysOff: [...s.off].sort(), mrUrl: MR_URL,
        groups: views.map((v) => ({ key: v.plan, title: v.title, milestone: v.milestone ?? v.goal, goal: v.goal })),
        tracks: views.flatMap((v) => v.tracks.map((t) => ({ ...t, key: pk(v.plan, t.key), group: v.plan }))),
        items: views.flatMap((v) => v.items.map((i) => { const outs = i.outs?.filter((o) => !here.has(o.key));
            const { outs: _o, ...it } = i;
            return { ...it, key: pk(v.plan, i.key), track: pk(v.plan, i.track), waits: i.waits?.map((w) => pk(v.plan, w)), early: i.early?.map((w) => pk(v.plan, w)), critical: false, plan: v.plan, ...(outs?.length ? { outs } : {}) }; })),
        ...(external.length ? { external } : {}) };
}
function doneView0(s, ctx, { since = defaultSince(), plan, logSuffix = "" } = {}) {
    return { kind: "done", title: "Done", today: todayTz(), since, rows: doneRows(s, ctx, since, plan, logSuffix), mrUrl: MR_URL };
}
// ── task report: per plan of an area over a period — readiness, plan, forecast, status, forecast indicator, assignees, dynamics ──
// The snapshot day asOf = min(to, today); only events, questions and closes dated asOf or earlier count; "was" is the state at from − 1.
// Working days are the core calendar (Mon–Fri minus days off; a task with one assignee also uses that person's own days off).
const TR_ACTIVE_EV = new Set(["start", "mr", "deployed", "done", "accept", "wait"]);
const TR_BLOCK_SEQ = new Set(["wait", "start", "deployed", "done", "review"]);
const TR_RANK = { red: 0, yellow: 1, grey: 2, green: 3 };
const trDay = (x) => (typeof x === "string" ? x.slice(0, 10) : "");
const trTokens = (area) => (typeof area === "string" ? area.split("|").map((x) => x.trim()).filter(Boolean) : []);
// an area query matches a plan when one token of its area equals the query (case-insensitive) or one is a prefix of the other of at least 2 characters
export function taskReportAreaMatch(area, q) {
    if (q == null || q === "") return true;
    const ql = String(q).toLowerCase();
    return trTokens(area).some((t) => { const tl = t.toLowerCase(); return tl === ql || (tl.length >= 2 && ql.startsWith(tl)) || (ql.length >= 2 && tl.startsWith(ql)); });
}
function taskReportRow(s, name, { from, asOf }) {
    const C = calendar(s);
    const p = loadPlan(s.db, name);
    const prow = planRow(s, name);
    const evs = loadEvents(s.db, name);
    const atOf = (e) => trDay(e.at);
    const evsAt = evs.filter((e) => atOf(e) <= asOf);
    const stAt = fold(p, evsAt, openByKey(s.db, name, { asOf }), null);
    const gone = new Set([...stAt].filter(([, x]) => x.dropped).map(([k]) => k));
    const items = p.items.filter((i) => !gone.has(i.key));
    const keySet = new Set(items.map((i) => i.key));
    const WHOS = [...new Set(items.map((i) => i.who).filter(Boolean))];
    const ppl = pplByKey(s.db), assigneeNames = WHOS.map((k) => ppl.get(k)?.name || k);
    const whoC = WHOS.length === 1 ? WHOS[0] : null;
    const workBetween = (a, b) => C.workBetween(d(a), d(b), whoC);
    const parkedPlan = !!parksOf(s, name).plan;
    const totalN = items.length;
    const durItems = items.filter((i) => i.dur != null);
    const durAll = durItems.reduce((a, i) => a + i.dur, 0);
    const missingDur = totalN - durItems.length;
    // plan dates: the baseline end when a stage has a baseline row, otherwise the forecast end of today's calculation
    const rowsNow = rowsOf(s, p, evs);
    const rmap = new Map(rowsNow.map((x) => [x.i.key, x]));
    let schFall = null, baseFall = null, fallReady = false;
    const fallback = () => {
        if (fallReady) return; fallReady = true;
        const lp = { ...p, items };
        schFall = schedule(C, lp, stAt, d(todayTz()), null);
        baseFall = baseOf(s, C, lp, lp, null);
    };
    const endOf = (key) => { if (rmap.has(key)) { const r = rmap.get(key).r; return r ? iso(r.end) : null; } fallback(); const r = schFall?.get(key); return r ? iso(r.end) : null; };
    const baseEndOf = (key) => { if (rmap.has(key)) { const x = rmap.get(key); return x.b ? iso(x.b.end) : x.r ? iso(x.r.end) : null; } fallback(); const b = baseFall?.get(key); if (b) return iso(b.end); const r = schFall?.get(key); return r ? iso(r.end) : null; };
    let planDate = null;
    if (!parkedPlan && totalN > 0) for (const i of items) { const b = baseEndOf(i.key); if (b && (!planDate || b > planDate)) planDate = b; }
    const snapAt = (D, evD, stD) => {
        const doneFn = (key) => stD.get(key)?.status === "done";
        const doneN = items.filter((i) => doneFn(i.key)).length;
        const durDone = durItems.filter((i) => doneFn(i.key)).reduce((a, i) => a + i.dur, 0);
        const byDur = totalN === 0 ? { percent: 0, done: 0, total: 0, missing: 0 } : durAll > 0 ? { percent: Math.round(durDone / durAll * 100), done: durDone, total: durAll, missing: missingDur } : null;
        const ready = { percent: totalN ? Math.round(doneN / totalN * 100) : 0, done: doneN, total: totalN, byDur };
        const closed = totalN > 0 && doneN === totalN;
        let closeDate = null;
        for (const e of evD) if ((e.ev === "done" || e.ev === "accept") && keySet.has(e.key)) { const dd = atOf(e); if (!closeDate || dd > closeDate) closeDate = dd; }
        let firstAt = null;
        for (const e of evD) if (TR_ACTIVE_EV.has(e.ev) && keySet.has(e.key)) { const dd = atOf(e); if (!firstAt || dd < firstAt) firstAt = dd; }
        const T = firstAt ? workBetween(firstAt, D) : 0;
        let forecast = { kind: "none", date: null, raw: null, buffer: null };
        if (totalN === 0) forecast = { kind: "none", date: null, raw: null, buffer: null };
        else if (parkedPlan) forecast = { kind: "dash", date: null, raw: null, buffer: null };
        else if (closed) {
            const buffer = closeDate && planDate && closeDate <= planDate ? workBetween(iso(new Date(+d(closeDate) + DAY)), planDate) : null;
            forecast = { kind: "date", date: closeDate, raw: closeDate, buffer };
        } else if (doneN === 0 || T === 0 || durDone === 0 || durAll === 0) forecast = { kind: "none", date: null, raw: null, buffer: null };
        else {
            const R = Math.ceil((durAll - durDone) * T / durDone);
            const F_lin = R <= 0 ? D : iso(C.addWork(C.after(d(D), whoC), R, whoC));
            let F_net = null;
            for (const i of items) if (!doneFn(i.key)) { const e = endOf(i.key); if (e && (!F_net || e > F_net)) F_net = e; }
            const raw = F_net && F_net > F_lin ? F_net : F_lin;
            const date = planDate && raw <= planDate ? planDate : raw;
            const buffer = planDate && raw <= planDate ? workBetween(iso(new Date(+d(raw) + DAY)), planDate) : null;
            forecast = { kind: "date", date, raw, buffer };
        }
        return { ready, closed, closeDate, firstAt, T, doneN, durDone, forecast };
    };
    const Sminus = iso(new Date(+d(from) - DAY));
    const evsWas = evs.filter((e) => atOf(e) <= Sminus);
    const stWas = fold(p, evsWas, null, null);
    const nowS = snapAt(asOf, evsAt, stAt), wasS = snapAt(Sminus, evsWas, stWas);
    // blockers and overdue stages at asOf (only for an open task)
    const qsAt = questionsOf(s.db, [p.uid], { asOf });
    const qBlock = new Set();
    for (const q of qsAt) if (q.state === "open" && trDay(q.at) <= asOf)
        for (const it of q.items) if (it.live && it.plan === name && keySet.has(it.key)) qBlock.add(it.key);
    const waitBlock = new Set();
    for (const key of keySet) {
        if (stAt.get(key)?.status === "done") continue;
        let last = null;
        for (const e of evsAt) if (e.key === key && TR_BLOCK_SEQ.has(e.ev)) last = e.ev;
        if (last === "wait") waitBlock.add(key);
    }
    const blockerKeys = [...keySet].filter((k) => stAt.get(k)?.status !== "done" && (qBlock.has(k) || waitBlock.has(k)));
    const overdueStages = [...keySet].filter((k) => stAt.get(k)?.status !== "done" && (() => { const b = baseEndOf(k); return !!b && b < asOf; })());
    const blocker = blockerKeys.length > 0;
    const workEvent = new Set();
    for (const e of evsAt) if (TR_ACTIVE_EV.has(e.ev) && keySet.has(e.key)) workEvent.add(e.key);
    const doneNow = items.filter((i) => stAt.get(i.key)?.status === "done").length;
    const activeNow = items.filter((i) => stAt.get(i.key)?.status !== "done" && workEvent.has(i.key)).length;
    const waitingNow = totalN - doneNow - activeNow;
    // two indicators, in working days: status of a closed task (fact against the plan) and forecast indicator of an open task (F against the plan);
    // the cell of the other state is empty (null); no data → ⚪ (a closed task without a plan date, an open one without a forecast);
    // a blocker only marks the stages column, and a buffer ≥ 2 or an overdue stage does not change the colour (overdue stages stay in the row data)
    let status = null, statusLag = null;
    if (nowS.closed) {
        if (!planDate || !nowS.closeDate) status = "grey";
        else {
            statusLag = nowS.closeDate > planDate ? workBetween(iso(new Date(+d(planDate) + DAY)), nowS.closeDate) : 0;
            status = statusLag === 0 ? "green" : statusLag === 1 ? "yellow" : "red";
        }
    }
    let forecastIndicator = null, forecastLag = null;
    if (!nowS.closed) {
        if (totalN === 0 || parkedPlan || !planDate || nowS.forecast.kind !== "date") forecastIndicator = "grey";
        else {
            forecastLag = nowS.forecast.raw > planDate ? workBetween(iso(new Date(+d(planDate) + DAY)), nowS.forecast.raw) : 0;
            forecastIndicator = forecastLag === 0 ? "green" : forecastLag === 1 ? "yellow" : "red";
        }
    }
    const indicator = nowS.closed ? status : forecastIndicator;
    const reasons = [];
    if (statusLag > 0) reasons.push({ code: "late", lag: statusLag, fact: nowS.closeDate, plan: planDate });
    if (forecastLag > 0) reasons.push({ code: "forecast-lag", lag: forecastLag, forecast: nowS.forecast.raw, plan: planDate });
    if (blocker) reasons.push({ code: "blocker", keys: blockerKeys });
    // dynamics over the period
    const droppedKeys = [...new Set(evs.filter((e) => e.ev === "drop" && atOf(e) <= asOf && atOf(e) >= from).map((e) => e.key))]
        .sort((a, b) => p.items.findIndex((i) => i.key === a) - p.items.findIndex((i) => i.key === b));
    const closedKeys = items.filter((i) => stAt.get(i.key)?.status === "done" && stWas.get(i.key)?.status !== "done").map((i) => i.key);
    const fcOf = (f) => (f.kind === "date" ? f.date : null);
    const forecastWas = fcOf(wasS.forecast), forecastNow = fcOf(nowS.forecast);
    const forecastChanged = forecastWas !== forecastNow;
    const wasPct = wasS.ready.percent, nowPct = nowS.ready.percent;
    const wasDur = wasS.ready.byDur?.percent ?? null, nowDur = nowS.ready.byDur?.percent ?? null;
    const readyChanged = wasPct !== nowPct || wasDur !== nowDur;
    const arose = [], lifted = [];
    for (const e of evsAt) if (e.ev === "wait" && keySet.has(e.key) && atOf(e) >= from) arose.push(e.key);
    for (const q of qsAt) {
        if (trDay(q.at) >= from && trDay(q.at) <= asOf) arose.push(q.id);
        for (const e of q.events) { const dd = trDay(e.at); if ((e.ev === "answer" || e.ev === "drop") && dd >= from && dd <= asOf) lifted.push(q.id); }
    }
    for (const key of keySet) {
        let prev = null;
        for (const e of evsAt) {
            if (e.key !== key || !TR_BLOCK_SEQ.has(e.ev)) continue;
            if ((e.ev === "start" || e.ev === "deployed" || e.ev === "done") && prev === "wait" && atOf(e) >= from) lifted.push(key);
            prev = e.ev;
        }
    }
    const aroseList = [...new Set(arose)], liftedList = [...new Set(lifted)];
    const changed = readyChanged || closedKeys.length > 0 || droppedKeys.length > 0 || forecastChanged || aroseList.length > 0 || liftedList.length > 0;
    const dynamics = { changed, readyChanged, wasPercent: wasPct, nowPercent: nowPct, wasDurPercent: wasDur, nowDurPercent: nowDur,
        closedKeys, droppedKeys, forecastChanged, forecastWas, forecastNow, blockers: { arose: aroseList, lifted: liftedList } };
    const daysToPlan = !nowS.closed && planDate && planDate >= asOf ? workBetween(iso(new Date(+d(asOf) + DAY)), planDate) : null;
    return { plan: name, title: p.title, area: prow.area ?? null, indicator, status, statusLag, forecastIndicator, forecastLag, blocker, reasons, readiness: nowS.ready, readinessWas: wasS.ready,
        planDate, forecast: nowS.forecast.date, forecastKind: nowS.forecast.kind, forecastRaw: nowS.forecast.raw, forecastWas, forecastWasKind: wasS.forecast.kind,
        buffer: nowS.forecast.buffer, closed: nowS.closed, closeDate: nowS.closeDate, empty: totalN === 0,
        assignees: WHOS, assigneeNames, stages: { done: doneNow, active: activeNow, waiting: waitingNow }, blockers: blockerKeys, overdueStages,
        dynamics, daysToPlan, ...(parkedPlan ? { parked: true } : {}) };
}
function trRowCmp(a, b) {
    if (a.closed !== b.closed) return a.closed ? 1 : -1;
    const r = TR_RANK[a.indicator] - TR_RANK[b.indicator];
    if (r) return r;
    if (a.planDate !== b.planDate) { if (a.planDate == null) return 1; if (b.planDate == null) return -1; return a.planDate < b.planDate ? -1 : 1; }
    return a.plan.localeCompare(b.plan);
}
function taskReportView0(s, ctx, { from, to, area } = {}) {
    const today = todayTz();
    let f = from, t = to;
    if (f == null && t == null) { const r = reportRange("week", today); f = r.from; t = r.to; }
    if (!isDate(f) || !isDate(t) || t < f) fail("invalid", "task report: period is from ≤ to, dates YYYY-MM-DD");
    if ((+d(t) - +d(f)) / DAY > TASK_REPORT_MAX_DAYS) fail("invalid", `task report: period is no longer than ${TASK_REPORT_MAX_DAYS} days`);
    let ar = area == null || area === "" ? null : String(area).trim();
    if (ar != null && !areaOk(ar)) fail("invalid", `area is an area name on one line, up to ${AREA_MAX} characters`);
    const asOf = t < today ? t : today;
    const namesAll = planNames(s, ctx);
    warmClosed(s.db, namesAll);
    const tokens = new Set();
    for (const n of namesAll) { const r = planRow(s, n); if (r.draft_of || r.published_to) continue; for (const tk of trTokens(r.area)) tokens.add(tk); }
    const tokList = [...tokens];
    const areas = tokList.filter((tk) => !tokList.some((o) => o !== tk && o.length > tk.length && o.toLowerCase().startsWith(tk.toLowerCase())))
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    const names = [];
    for (const n of namesAll) {
        const r = planRow(s, n);
        if (r.draft_of || r.published_to) continue;
        const cl = closedOf(s, n);
        if (cl && trDay(cl.at) < f) continue;
        if (!taskReportAreaMatch(r.area ?? null, ar)) continue;
        names.push(n);
    }
    warmReads(s, names);
    const rows = names.map((n) => taskReportRow(s, n, { from: f, asOf })).sort(trRowCmp);
    const counts = { red: 0, yellow: 0, green: 0, grey: 0 };
    const done = { total: 0, onTime: 0, plus1: 0, later: 0, grey: 0 };
    const open = { total: 0, toPlan: 0, upTo1: 0, over1: 0, grey: 0 };
    for (const r of rows) {
        counts[r.indicator]++;
        if (r.closed) {
            done.total++;
            if (r.status === "green") done.onTime++; else if (r.status === "yellow") done.plus1++; else if (r.status === "red") done.later++; else done.grey++;
        } else {
            open.total++;
            if (r.forecastIndicator === "green") open.toPlan++; else if (r.forecastIndicator === "yellow") open.upTo1++; else if (r.forecastIndicator === "red") open.over1++; else open.grey++;
        }
    }
    const noForecast = done.grey + open.grey;
    const attention = rows.filter((r) => r.reasons.length > 0)
        .map((r) => ({ plan: r.plan, title: r.title, indicator: r.indicator, status: r.status, forecastIndicator: r.forecastIndicator, reasons: r.reasons }));
    const nearest = rows.filter((r) => !r.closed && r.daysToPlan != null && r.daysToPlan >= 0 && r.daysToPlan <= 7)
        .sort((a, b) => a.planDate.localeCompare(b.planDate) || a.plan.localeCompare(b.plan))
        .map((r) => ({ plan: r.plan, title: r.title, planDate: r.planDate, days: r.daysToPlan, indicator: r.indicator }));
    return { kind: "task-report", title: "Task report", today, from: f, to: t, asOf, area: ar, areas, summary: { total: rows.length, ...counts, done, open, noForecast, attention, nearest }, rows };
}
export function taskReportView(s, ctx, o = {}) { return readScope(s, () => taskReportView0(s, ctx, o)); }
// ── day and week report: done, what moved, unplanned, hitches, time, waits for the plan owner ──
// period: day is day D (today in the plan time zone by default), week is the Mon–Sun week that contains D
export function reportRange(kind, day = todayTz()) {
    if (!isDate(day)) fail("invalid", `report --${kind} [YYYY-MM-DD]`);
    if (kind === "day") return { from: day, to: day };
    const t = d(day), back = (t.getUTCDay() + 6) % 7;
    return { from: iso(new Date(+t - back * DAY)), to: iso(new Date(+t + (6 - back) * DAY)) };
}
export const REPORT_MAX_DAYS = 62;
const noUndef = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));
// fields where null is a value, not absence (est: null means no estimate): restored after noUndef
const withNull = (o, keep) => { for (const [k, v] of Object.entries(keep)) if (v === null) o[k] = null; return o; };
// a stage key at the start of a log entry's text (characters before the first letter/digit are skipped, "<plan>/" before the key too): it links if the key is a live
// stage of the plan and either the key is at least 3 characters with a digit ("t2a2 wave", "api5 …"), or a colon or dash follows the key ("hwm: …", "jrnl — …").
// log without --item with such text is refused: the entry seems to belong to a stage (--plan-level links it to the plan explicitly)
function leadKey(text, plan, keys) {
    const m = /^[^\p{L}\p{N}_]*([\w.~-]+?(?:\/[\w.~-]+?)?)(?=[\s:,;—–)]|$)/u.exec(String(text ?? ""));
    if (!m) return null;
    const w = m[1].startsWith(`${plan}/`) ? m[1].slice(plan.length + 1) : m[1];
    if (!keys.has(w)) return null;
    const rest = String(text).slice(m[0].length);
    return (w.length >= 3 && /\d/.test(w)) || /^(:|\s+[—–-](\s|$))/.test(rest) ? w : null;
}
// Sections by stages of visible plans (without drafts), the period is by entry date (at, plan time zone), from…to inclusive. Everything is as of the period end
// (asOf = min(to, today)): status, waiting, "parked", baseline come from the journal no later than asOf, so a report for a past period does not change
// over time; the forecast (end) only in a report that covers today.
// done: closed in the period (effect, MR); progress: other stages that have an event, a "parked" record, a hitch
// or a log entry in the period (closed before the period with log entries only go to closedLogs); in both, events are the period's events, logs are the stage's log entries;
// planParks: park / unpark of plans (explicit); unplanned: unplanned stages that appeared in the period (appearOf); hitches: hitches,
// hitchCost: total cost; time: estimate against fact for started stages (fact is working days from start to close, for rollouts to observe,
// or asOf; slip is against the baseline, an unplanned stage has none); base: { plan: snapshot | date | null }; owner: open questions to the plan owner as of
// asOf; loose: log entries without a stage; days: entries per day (by: per plan)
function reportView0(s, ctx, { from, to = from, plan: only, logSuffix = "" } = {}) {
    if (!isDate(from) || !isDate(to) || to < from) fail("invalid", "report: period is from ≤ to, dates YYYY-MM-DD");
    if ((+d(to) - +d(from)) / DAY >= REPORT_MAX_DAYS) fail("invalid", `report: period is no longer than ${REPORT_MAX_DAYS} days`);
    const day = (at) => (at ?? "").slice(0, 10), inP = (at) => !!at && day(at) >= from && day(at) <= to;
    const C = calendar(s), { workBetween } = C;
    const today = todayTz(), asOf = to < today ? to : today, current = to >= today, A = d(asOf);
    const out = { kind: "report", from, to, asOf, today, plans: [], base: {}, done: [], reported: [], progress: [], planParks: [], unplanned: [], unplannedLogs: [], unmarked: [], hitches: [], time: [], owner: [], questions: { asked: [], resolved: [], redirected: [], changed: [], reopened: [] }, inboxLogs: [], loose: [], closedLogs: [] };
    const perDay = new Map();
    for (let t = d(from); t <= d(to); t = new Date(+t + DAY)) perDay.set(iso(t), new Map());
    const tick = (at, plan) => { const m = perDay.get(day(at)); if (m) m.set(plan, (m.get(plan) ?? 0) + 1); };
    let logsN = 0;
    for (const name of planNames(s, ctx).filter((n) => !planRow(s, n).draft_of)) {
        if (only && name !== only) continue;
        out.plans.push(name);
        const p = loadPlan(s.db, name), all = loadEvents(s.db, name), evs = all.filter((e) => day(e.at) <= asOf);
        const st = foldFull(s.db, p, evs, { asOf }), pk = parksOf(s, name), un = unplannedOf(s, p), ap = appearOf(s, name), ub = afterBaseUnmarked(s, p);
        // the forecast only in a report as of today
        const fc = current ? new Map(rowsOf(s, p, all).filter((r) => r.r).map((r) => [r.i.key, r.r.end])) : new Map();
        // baseline as of asOf: the snapshot in force at the period end (the last one no later than asOf), otherwise the structure computed from the plan's baseline date
        const snap = s.db.prepare(`select data, keymap from baselines where plan_uid = ${PU} and at <= ? order by id desc limit 1`).get(name, asOf);
        let base = new Map();
        if (snap) { try { const m = snapKey(p, snap.keymap); for (const [k, v] of Object.entries(JSON.parse(snap.data))) { const key = m(k); if (key) base.set(key, d(v.end)); } } catch { /* broken snapshot: no baseline */ } }
        else if (p.baseline) { const skip = dateBaseSkip(s, p); base = new Map([...schedule(C, withoutItems(live(p, st), (k) => skip.has(k)), null, d(p.baseline))].map(([k, r]) => [k, r.end])); }
        out.base[name] = snap ? "snapshot" : p.baseline ? "date" : null;
        // parked as of asOf
        let planParked = false;
        const parkedItems = new Set(), parkIn = new Map();
        for (const r of pk.rows) {
            if (day(r.at) > asOf) continue;
            if (r.item_uid == null) planParked = r.ev === "park"; else if (!r.gone) { if (r.ev === "park") parkedItems.add(r.key); else parkedItems.delete(r.key); }
            // records of the period: explicit ones (an implicit unpark is a mark on its own event, not a separate move)
            const implicit = r.ev === "unpark" && (r.event_uid != null || /^implicit: /.test(r.why ?? ""));
            if (!inP(r.at) || implicit) continue;
            tick(r.at, name);
            if (r.item_uid == null) out.planParks.push(noUndef({ plan: name, at: day(r.at), ev: r.ev, why: r.why }));
            else if (!r.gone) (parkIn.get(r.key) ?? parkIn.set(r.key, []).get(r.key)).push(noUndef({ at: day(r.at), ev: r.ev, why: r.why }));
        }
        // log entries of the period: for a live stage, under it; without a stage or for a removed one (last key), in loose
        const logs = s.db.prepare(`select l.id, l.remote_id, l.at, l.text, l.mr, l.unplanned_why, l.unplanned_from, i.key ikey, i.removed_at gone, i.removed_key rkey from logs l left join items i on i.uid = l.item_uid
            where l.plan_uid = ${PU} and substr(l.at, 1, 10) between ? and ? order by l.id`).all(name, from, to);
        const logsBy = new Map();
        for (const l of logs) {
            logsN++; tick(l.at, name);
            const x = { id: logId(l, logSuffix), at: day(l.at), text: l.text, mr: l.mr ? l.mr.split(",") : [] };
            if (l.ikey && !l.gone) (logsBy.get(l.ikey) ?? logsBy.set(l.ikey, []).get(l.ikey)).push(x);
            // without a stage: an unplanned one goes to "Unplanned"; of an "outside programs" plan, its own section; other ones (before the rule or for a removed stage) go to loose
            else if (l.unplanned_why) out.unplannedLogs.push(noUndef({ plan: name, ...x, why: l.unplanned_why, from: l.unplanned_from }));
            else if (p.inbox && !l.gone) out.inboxLogs.push({ plan: name, ...x });
            else out.loose.push({ plan: name, ...(l.gone ? { item: `${name}/${l.rkey}` } : {}), ...x });
        }
        for (const i of p.items) {
            const x = st.get(i.key), id = `${name}/${i.key}`, u = un.get(i.key);
            const evIn = x.events.filter((e) => inP(e.at));
            for (const e of evIn) tick(e.at, name);
            const work = evIn.filter((e) => e.ev !== "hitch"), hit = evIn.filter((e) => e.ev === "hitch"), lg = logsBy.get(i.key) ?? [], pkIn = parkIn.get(i.key) ?? [];
            const parked = (x.status === "plan" || x.status === "progress") && !x.dropped && (planParked || parkedItems.has(i.key));
            const status = x.dropped ? "drop" : x.status;
            const base0 = { id, plan: name, key: i.key, title: i.title, status, ...(i.who ? { who: i.who } : {}), ...unplannedField(u) };
            for (const e of hit) out.hitches.push(noUndef({ id, plan: name, key: i.key, title: i.title, at: day(e.at), why: e.why, cost: e.cost, ...unplannedField(u) }));
            const doneIn = !x.dropped && !!x.done && inP(x.done);
            // acceptance (010): a stage that names a check and reported in the period is listed apart from the done ones (its report day), an
            // accepted one is a done with the evidence; a rejected one is back in progress (its report is not a close)
            const repIn = !x.dropped && x.status === "reported" && !!x.reported && inP(x.reported);
            const events = [...work.map((e) => noUndef({ at: day(e.at), ev: e.ev, mr: e.mr, why: e.why, effect: e.effect, days: e.days })), ...pkIn].sort((a, b) => a.at.localeCompare(b.at));
            const brief = { ...base0, events, logs: lg, ...(hit.length ? { hitches: hit.length } : {}) };
            if (repIn) out.reported.push(noUndef({ ...brief, at: x.reported, effect: x.effect, mr: x.mr, check: i.check ?? undefined, checker: i.checker ?? undefined, ...(i.note ? { note: i.note } : {}) }));
            else if (doneIn) out.done.push({ ...brief, at: x.done, effect: x.effect, mr: x.mr, ...(x.verified ? { verified: x.verified } : {}), ...(i.note ? { note: i.note } : {}) });
            else if (x.done && x.done < from && !x.dropped && !work.length && !hit.length && !pkIn.length) { if (lg.length) out.closedLogs.push({ id, plan: name, title: i.title, done: x.done, logs: lg }); }
            else if (work.length || lg.length || hit.length || pkIn.length) out.progress.push(noUndef({ ...brief, mr: x.mr, why: x.dropped || x.waitingOwner || x.waitingExternal ? x.why : undefined,
                end: fc.has(i.key) && !x.dropped && x.status !== "done" ? iso(fc.get(i.key)) : undefined, waitingOwner: x.waitingOwner || undefined, waitingExternal: x.waitingExternal || undefined, parked: parked || undefined }));
            const a = ap.get(i.key);
            if (u && a && inP(a.at)) out.unplanned.push(noUndef({ ...base0, appeared: a.at, ...(a.exact ? {} : { appearedApprox: true }), why: u.why, from: u.from }));
            // created in the period after the baseline and not marked: hint "planned?"
            if (ub.has(i.key) && inP(ub.get(i.key))) out.unmarked.push({ id, plan: name, key: i.key, title: i.title, status, created: ub.get(i.key) });
            // time: a stage started as of asOf (closed, deployed or in progress) that closed or moved in the period
            if ((doneIn || work.length || lg.length || hit.length) && x.status !== "plan" && !x.dropped) {
                const start = x.started ?? x.first ?? x.done;
                const end = isFinished(x) ? x.done : x.status === "observe" && x.deployed ? x.deployed : asOf;
                const fact = Math.max(1, workBetween(d(start), d(end), i.who));
                const b = u || i.dur === null ? null : base.get(i.key) ?? null;
                // against the baseline: closed / deployed, the end is the fact; in progress, the delay as of asOf if the baseline has passed
                const fin = x.status !== "progress";
                const slip = !b ? undefined : fin ? (d(end) > b ? workBetween(b, d(end)) - 1 : d(end) < b ? -(workBetween(d(end), b) - 1) : 0) : A > b ? workBetween(b, A) - 1 : undefined;
                // without an estimate: est null, no deviation from the plan, the measure is the fact
                out.time.push(withNull(noUndef({ id, title: i.title, status: x.status, est: i.dur, shift: i.dur !== null && x.shift || undefined, fact, start, end: fin ? end : undefined, forecast: !fin && fc.has(i.key) ? iso(fc.get(i.key)) : undefined,
                    baseEnd: b ? iso(b) : undefined, baseBy: b ? out.base[name] : undefined, slip, over: (i.dur !== null && fact > i.dur) || (slip ?? 0) > 0 || undefined, ...unplannedField(u) }), { est: i.dur }));
            }
        }
        // questions to the plan owner: open as of asOf go to "Waits for the plan owner" (per question, with id, stages and addressee); asked, resolved (answer or withdrawal
        // of an open one), changed answers and reopenings in the period go to questions.asked / resolved / changed / reopened (each record on its own row)
        const AU = authors(s), titles = new Map(p.items.map((i) => [i.key, i.title]));
        const qb = (q) => noUndef({ id: q.id, plan: name, title: q.items.length ? q.items.map((i) => titles.get(i.key) ?? i.title).filter(Boolean)[0] : null, stages: q.items.map((i) => `${i.plan ?? name}/${i.key}`),
            why: q.text, since: q.at, to: toView(q.to), options: q.options.length ? q.options : undefined, rec: q.rec, cost: q.cost, asker: AU.of(q.author).actor?.name ?? undefined,
            ...(q.items.length === 1 ? unplannedField(un.get(q.items[0].key)) : {}) });
        for (const q of questionsOf(s.db, [p.uid], { asOf })) {
            if (q.state === "open") out.owner.push({ ...qb(q), why: qOpenWhy(q) });
            if (inP(q.at)) { out.questions.asked.push({ ...qb(q), state: q.state }); if (!q.event_uid) tick(q.at, name); }
            let st = "open", last = null;
            for (const e of q.events) {
                const next = qStep(st, e);
                if (next == null || (e.ev === "redirect" && !isReopen(e))) continue;
                const by = AU.of(e).actor?.name ?? undefined;
                if (inP(e.at)) {
                    if (isReopen(e)) out.questions.reopened.push(noUndef({ id: q.id, plan: name, at: e.at, was: st, why: e.text ?? undefined, by, state: q.state }));
                    else if (st === "answered") out.questions.changed.push(noUndef({ id: q.id, plan: name, title: qb(q).title, stages: qb(q).stages, at: e.at, answer: e.text, option: e.option ?? undefined,
                        was: last.text, wasOption: last.option ?? undefined, wasAt: last.at, by, state: q.state }));
                    else out.questions.resolved.push({ ...qb(q), state: next, at: e.at, [e.ev === "answer" ? "answer" : "dropWhy"]: e.text, ...(e.option != null ? { option: e.option } : {}), by });
                    tick(e.at, name);
                }
                st = next; last = e;
            }
            for (const e of q.routes) if (inP(e.at)) { out.questions.redirected.push({ id: q.id, plan: name, at: e.at, to: toView(e.toLabel), why: e.text ?? undefined }); tick(e.at, name); }
        }
    }
    out.owner.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
    out.hitches.sort((a, b) => a.at.localeCompare(b.at));
    out.hitchCost = Math.round(out.hitches.reduce((n, h) => n + (h.cost ?? 0), 0) * 100) / 100;
    out.hitchUnpriced = out.hitches.filter((h) => h.cost == null).length;
    out.days = [...perDay].map(([at, m]) => ({ at, n: [...m.values()].reduce((a, b) => a + b, 0), by: Object.fromEntries(m) }));
    out.totals = { done: out.done.length, reported: out.reported.length, progress: out.progress.length, unplanned: out.unplanned.length + out.unplannedLogs.length, hitches: out.hitches.length, logs: logsN,
        questions: { open: out.owner.length, asked: out.questions.asked.length, resolved: out.questions.resolved.length, changed: out.questions.changed.length, reopened: out.questions.reopened.length } };
    return out;
}
// ── feed: events, log entries and the "parked" journal of all visible plans by write time (recorded_at), in pages ──
// filters: plan · actor (a person's key: their records and their agents' records; an agent's key: only its own) · via (human: people, agent:
// agents, ui | cli: the channel, legacy: before the move) · ev (event kind, log: log entry, park | unpark) · kind (event: events,
// log: log entries, park: parked/unparked) · since (date in the plan time zone). The page cursor before = "<recorded_at>~<e|l|p>~<id>" of the last row
// of the previous page; next is the cursor of the next one or null
// chat: records that came through the chat bridge (plan-chat-answer)
export const FEED_VIAS = new Set(["human", "agent", "ui", "cli", "chat", "legacy"]);
// questions: ask is asked, answer is answered, reanswer is the answer changed, unask is withdrawn, reopen is reopened, redirect is redirected (kind question: all)
export const QUESTION_FEED = new Set(["ask", "answer", "reanswer", "unask", "reopen", "redirect"]);
// "remaining" of a stage: now is set or cleared (text null)
export const NOW_FEED = new Set(["now"]);
// pilots: pilot is created, check is a check, accept is accepted, rollback is rolled back, extend is extended by the next one (kind pilot: all)
export const PILOT_FEED = new Set(["pilot", "check", "accept", "rollback", "extend"]);
// fix: a fix of a stage event (plan-event-fixes): its own feed row, the original event stays on its own
export const FEED_EVENTS = new Set([...EVENTS, "log", ...PARK_EVENTS, ...QUESTION_FEED, ...NOW_FEED, ...PILOT_FEED, "fix"]);
export const FEED_KINDS = new Map([["event", "e"], ["log", "l"], ["park", "p"], ["question", "q"], ["now", "n"], ["pilot", "r"], ["fix", "f"]]);
// feed filter vocabulary for the page (ui/route.mjs feedQueryOf): the same one feedView checks; for the shell page, in boot
export const FEED_VOCAB = Object.freeze({ vias: [...FEED_VIAS], events: [...FEED_EVENTS], kinds: [...FEED_KINDS.keys()] });
export const FEED_MAX = 500;
export const FEED_BASE = "~base"; // "local base owner" in the author filter: records without an account (local base without PLAN_ACTOR)
const LEGACY_SQL = "coalesce(via, 'legacy') not in ('ui', 'cli', 'agent')";
const AGENT_SQL = "(actor_agent is not null or via = 'agent')";
// implicit unpark (start / mr / deployed of a parked stage, addEventTx) is an unpark record with event_uid of the event that caused it (the same
// transaction; moved with the record). Records without event_uid (before the column) or with an event missing in the base take the fallback path: why
// "implicit: <ev> <key>", the same author and via, at, stage (item_uid; a plan record has no stage), the last such event of the plan written
// no later than the journal record (in the transaction the event is written first). The event id or null: then the record is not implicit but an explicit row
// events_live: an annulled event does not bind an implicit unpark (an annulled start's unpark is its own row)
const PARK_EVENT_OF = (r) => `coalesce((select e.id from events_live e where e.uid = ${r}.event_uid and e.plan_uid = ${r}.plan_uid),
    (select e.id from events_live e where e.plan_uid = ${r}.plan_uid and e.ev in (${[...WORK_EVENTS].map((x) => `'${x}'`).join(", ")})
        and ${r}.why like 'implicit: ' || e.ev || ' %' and e.at = ${r}.at and e.recorded_at <= ${r}.recorded_at
        and e.actor_user_id is not distinct from ${r}.actor_user_id and e.actor_agent is not distinct from ${r}.actor_agent and e.via is not distinct from ${r}.via
        and (${r}.item_uid is null or e.item_uid = ${r}.item_uid) order by e.recorded_at desc, e.id desc limit 1))`;
const IMPLICIT_SQL = (r) => `${r}.ev = 'unpark' and (${r}.event_uid is not null or ${r}.why like 'implicit: %')`;
const IMPLICIT_PARK = (r) => `(${IMPLICIT_SQL(r)} and ${PARK_EVENT_OF(r)} is not null)`;
// the record kind of a question's follow-up in the feed: withdrawal is unask, reopening is reopen, an answer after an answer (the previous state-changing record is
// an answer) is reanswer
const QEV_FEED = (x) => `case when ${x}.ev = 'drop' then 'unask' when ${x}.ev = 'redirect' and ${x}.reopen = 1 then 'reopen'
    when ${x}.ev = 'answer' and (select y.ev from question_events y where y.question_uid = ${x}.question_uid and y.id < ${x}.id and (y.ev in ('answer', 'drop') or y.reopen = 1) order by y.id desc limit 1) = 'answer' then 'reanswer'
    else ${x}.ev end`;
function feedView0(s, ctx, { plan, actor, via, ev, kind, before, since, limit = 50, logSuffix = "" } = {}) {
    // drafts ("what if", not facts) are not in the feed, not even for the owner, as in "Hanging" and "Done"; ?plan=<draft> is treated as no plan
    const feedNames = planNames(s, ctx).filter((n) => { const r = planRow(s, n); return !r.published_to && !r.draft_of; });
    if (plan != null && (typeof plan !== "string" || !feedNames.includes(plan))) fail("not_found", `no plan ${String(plan).slice(0, 80)} in the feed (drafts are not in it)`);
    if (via != null && !FEED_VIAS.has(via)) fail("invalid", `via: ${[...FEED_VIAS].join("|")}`);
    if (ev != null && !FEED_EVENTS.has(ev)) fail("invalid", `ev: ${[...FEED_EVENTS].join("|")}`);
    if (kind != null && !FEED_KINDS.has(kind)) fail("invalid", `kind: ${[...FEED_KINDS.keys()].join("|")}`);
    if (before != null && !(typeof before === "string" && FEED_CURSOR_RE.test(before))) fail("invalid", "before: a feed page cursor (next of the previous one)");
    if (since != null && !isDate(since)) fail("invalid", "since: date YYYY-MM-DD");
    if (!Number.isInteger(limit) || limit < 1 || limit > FEED_MAX) fail("invalid", `limit: integer 1…${FEED_MAX}`);
    const names = (plan != null ? [plan] : feedNames).map((n) => planUid(s.db, n));
    const inPlans = `plan_uid in (${names.map(() => "?").join(", ") || "null"})`;
    // remote_id: the server id of a mirror's log entry (printed as L-<n> without a place mark); plan and stage are current addresses by uid; the journal
    // "parked": explicit park / unpark (an implicit unpark is a back mark on the row of its own event)
    // questions: q is asked (except one created by migration from review: the feed already has a review event), a is an answer, withdrawal, redirect; the stage is the first
    // stage of the question, qn is the question number, qto is the redirect addressee (key snapshot)
    // "remaining": n is a stage record (text null: cleared), xby / xheld are "when" and "what holds it"; pilots: r is created (ev pilot, text is the title), s is
    // a check and outcome (ev check | accept | rollback | extend, text is the result or why), pn is the pilot number, pnext is the next check
    const NP0 = "null xby, null xheld, null pn, null pnext", NP = "null, null, null, null", FXP = "null, null, null";
    // the first element of the question's JSON array of uids/keys: a jsonb operator (text columns, cast to jsonb)
    const JX0 = (c) => `(${c}::jsonb ->> 0)`;
    // f is an event fix (event_fixes): ev is 'fix' (the record kind in the feed), why is the reason, at is the fix date; fixop is what was done
    // (annul | at | restore), fixev is the original event kind (the feed prints "event fix: <what> — …"), fixat is the new time (for at)
    const JOURNAL = `select j.*, p.name plan, ${ITEM_KEY("i", "j.item0")} item, i.title ititle from (select 'e' src, id, plan_uid, at, item_uid, key item0, ev, why, effect, mr, days, null text, recorded_at, actor_user_id, via, actor_agent, null remote_id, cost, null qn, null qto, ${NP0}, null fixev, null fixat, null fixop from events
        union all select 'l', id, plan_uid, at, item_uid, item, 'log', unplanned_why, null, mr, null, text, recorded_at, actor_user_id, via, actor_agent, remote_id, null, null, null, ${NP}, ${FXP} from logs
        union all select 'p', id, plan_uid, at, item_uid, key, ev, why, null, null, null, null, recorded_at, actor_user_id, via, actor_agent, null, null, null, null, ${NP}, ${FXP} from plan_parks r where not ${IMPLICIT_PARK("r")}
        union all select 'q', id, plan_uid, at, ${JX0("item_uids")}, ${JX0("item_keys")}, 'ask', null, null, null, null, text, recorded_at, actor_user_id, via, actor_agent, null, null, cast(n as text), null, ${NP}, ${FXP} from questions where event_uid is null
        union all select 'a', x.id, x.plan_uid, x.at, ${JX0("q.item_uids")}, ${JX0("q.item_keys")}, ${QEV_FEED("x")}, null, null, null, null, x.text, x.recorded_at, x.actor_user_id, x.via, x.actor_agent, null, null, cast(q.n as text), x.to_key, ${NP}, ${FXP}
            from question_events x join questions q on q.uid = x.question_uid
        union all select 'n', id, plan_uid, at, item_uid, key, 'now', null, null, null, null, text, recorded_at, actor_user_id, via, actor_agent, null, null, null, null, "by", held, null, null, ${FXP} from item_now
        union all select 'r', id, plan_uid, at, item_uid, item_key, 'pilot', null, null, null, null, title, recorded_at, actor_user_id, via, actor_agent, null, null, null, null, null, place, cast(n as text), next, ${FXP} from pilots
        union all select 's', x.id, x.plan_uid, x.at, y.item_uid, y.item_key, x.ev, null, null, null, null, x.text, x.recorded_at, x.actor_user_id, x.via, x.actor_agent, null, null, null, null, null, null, cast(y.n as text),
            case when x.ev = 'extend' then (select cast(z.n as text) from pilots z where z.uid = x.to_uid and z.plan_uid = x.plan_uid) else x.next end, ${FXP}
            from pilot_events x join pilots y on y.uid = x.pilot_uid
        union all select 'f', x.id, x.plan_uid, x.at, x.item_uid, null, 'fix', x.why, null, null, null, null, x.recorded_at, x.actor_user_id, x.via, x.actor_agent, null, null, null, null, null, null, null, null,
            (select e.ev from events e where e.uid = x.event_uid), x.at_new, x.ev from event_fixes x) j
        left join plans p on p.uid = j.plan_uid left join items i on i.uid = j.item_uid`;
    // author: a person's or agent's key from the directory; FEED_BASE is the local base owner (records without an account); a local agent
    // (PLAN_AGENT without an account) is not created in the directory: it is recognized from the journal
    let person = null;
    if (actor === FEED_BASE) person = { key: FEED_BASE, kind: "base" };
    else if (actor != null) {
        person = s.db.prepare("select key, kind, account_id from people where key = ?").get(resolvePerson(s, String(actor)) ?? String(actor))
            ?? (s.db.prepare(`select 1 from (${JOURNAL}) z where actor_agent = ? limit 1`).get(String(actor)) ? { key: String(actor), kind: "agent" } : null);
        if (!person) fail("not_found", `no person ${String(actor).slice(0, 64)} (aiplan people)`);
    }
    const where = [inPlans], args = [...names];
    if (ev) { where.push("ev = ?"); args.push(ev); }
    if (kind === "question") where.push("src in ('q', 'a')");
    else if (kind === "pilot") where.push("src in ('r', 's')");
    else if (kind) { where.push("src = ?"); args.push(FEED_KINDS.get(kind)); }
    if (via === "legacy") where.push(LEGACY_SQL);
    else if (via === "agent") where.push(`not ${LEGACY_SQL} and ${AGENT_SQL}`);
    else if (via === "human") where.push(`not ${LEGACY_SQL} and not ${AGENT_SQL}`);
    else if (via) { where.push("via = ?"); args.push(via); }
    // the author "before the move" is unknown: a person filter does not take it
    // an agent's key in the journal is as of the write: so also the agent's former keys (the owner changed its key)
    const AGENT_KEYS = "(select key from people where kind = 'agent' and owner_key = ? union select n.slug from names n join people a on a.uid = n.uid where n.kind = 'person' and n.place = 'local' and a.kind = 'agent' and a.owner_key = ?)";
    if (person?.kind === "base") where.push(`not ${LEGACY_SQL} and actor_user_id is null`);
    else if (person?.kind === "agent") { where.push(`not ${LEGACY_SQL} and (actor_agent = ? or actor_agent in (select n.slug from names n join people a on a.uid = n.uid where n.kind = 'person' and n.place = 'local' and a.key = ?))`); args.push(person.key, person.key); }
    else if (person) {
        where.push(`not ${LEGACY_SQL} and (actor_user_id = ? or actor_agent = ? or actor_agent in ${AGENT_KEYS})`);
        args.push(person.account_id ?? null, person.key, person.key, person.key);
    }
    if (since) { where.push("recorded_at >= ?"); args.push(new Date(tzMs(since)).toISOString()); }
    if (before) { const [t, src, id] = before.split("~"); where.push("(recorded_at, src, id) < (?, ?, ?)"); args.push(t, src, Number(id)); }
    const got = s.db.prepare(`select * from (${JOURNAL}) z
        where ${where.join(" and ")} order by recorded_at desc, src desc, id desc limit ?`).all(...args, limit + 1);
    const more = got.length > limit, page = got.slice(0, limit);
    const A = authors(s), titles = new Map(), planTitles = new Map();
    const titleOf = (pl, k) => { if (!titles.has(pl)) titles.set(pl, new Map(s.db.prepare("select key, title from items where plan = ? and removed_at is null").all(pl).map((r) => [r.key, r.title]))); return titles.get(pl).get(k); };
    const planTitle = (pl) => { if (!planTitles.has(pl)) planTitles.set(pl, s.db.prepare("select title from plans where name = ?").get(pl)?.title ?? pl); return planTitles.get(pl); };
    // implicit unpark in dates: the page's event → what came back (item: stage, plan: plan)
    const back = new Map(), evIds = page.filter((r) => r.src === "e" && WORK_EVENTS.has(r.ev)).map((r) => r.id);
    if (evIds.length) for (const b of s.db.prepare(`select * from (select r.item_uid, ${PARK_EVENT_OF("r")} eid from plan_parks r where ${IMPLICIT_SQL("r")}
        and r.plan_uid in (${[...new Set(page.map((r) => r.plan_uid))].map(() => "?").join(", ")})) z where eid in (${evIds.map(() => "?").join(", ")}) order by eid, item_uid is null`).all(...new Set(page.map((r) => r.plan_uid)), ...evIds))
        (back.get(b.eid) ?? back.set(b.eid, []).get(b.eid)).push(b.item_uid == null ? "plan" : "item");
    const SRC = { e: "event", l: "log", p: "park", q: "question", a: "question", n: "now", r: "pilot", s: "pilot", f: "fix" };
    const rows = page.map((r) => ({ t: r.recorded_at, at: r.at, src: SRC[r.src], id: r.src === "l" ? logId(r, logSuffix) : r.qn != null ? `${r.plan}/Q-${r.qn}` : r.pn != null ? `${r.plan}/P-${r.pn}` : null,
        ...(r.ev === "redirect" ? { to: r.qto === OWNER_TO ? null : r.qto } : {}),
        plan: r.plan, planTitle: planTitle(r.plan), key: r.item ?? null, title: r.item ? r.ititle || titleOf(r.plan, r.item) || null : null, ev: r.ev,
        text: (r.src === "l" ? r.text : r.why ?? r.text) ?? null, ...(r.src === "l" && r.why ? { unplanned: { why: r.why } } : {}), effect: r.effect ?? null, mr: r.mr ? r.mr.split(",") : [], days: r.days ?? null, ...(r.cost != null ? { cost: r.cost } : {}), ...(r.src === "e" && back.has(r.id) ? { back: back.get(r.id) } : {}),
        ...(r.src === "n" ? { now: r.text == null ? null : { text: r.text, by: r.xby ?? null, held: r.xheld ?? null } } : {}),
        // pilot: created, where and the next check; check, the next one (none: "waits for a decision"); extended, the next pilot
        ...(r.src === "r" ? { pilot: { where: r.xheld ?? null, next: r.pnext ?? null } } : r.src === "s" ? { pilot: r.ev === "extend" ? { to: r.pnext != null ? `${r.plan}/P-${r.pnext}` : null } : r.ev === "check" ? { next: r.pnext ?? null } : {} } : {}),
        // event fix: op is what was done (annul | at | restore), ev is the original event kind, at_new is the new time (for at);
        // the row text is "why"
        ...(r.src === "f" ? { fix: { op: r.fixop ?? null, ev: r.fixev ?? null, at_new: r.fixat ?? null } } : {}),
        ...A.of(r), planUid: r.plan_uid, itemUid: r.item_uid ?? null }));
    const last = page.at(-1);
    // who can be picked as "author": those with records in visible plans (people with their agents), and "local base owner" if there are records without an account
    const who = new Map();
    let base = false;
    for (const r of s.db.prepare(`select distinct actor_user_id, actor_agent, via from (${JOURNAL}) z where ${inPlans} and not ${LEGACY_SQL}`).all(...names)) {
        const { actor: a } = A.of(r);
        if (!a) { base = true; continue; }
        if (a.key) who.set(a.key, a);
        if (a.kind === "agent" && a.owner_key == null && r.actor_user_id == null) base = true;
        if (a.kind === "agent" && a.owner_key && !who.has(a.owner_key)) { const o = s.db.prepare("select key, name from people where key = ?").get(a.owner_key); if (o) who.set(o.key, { key: o.key, name: o.name, kind: "human", owner_key: null }); }
    }
    return { kind: "feed", title: "Feed", today: todayTz(), rows, next: more && last ? `${last.recorded_at}~${last.src}~${last.id}` : null, before: before ?? null,
        filter: { plan: plan ?? null, who: actor ?? null, via: via ?? null, ev: ev ?? null, kind: kind ?? null, since: since ?? null },
        // author order is by key: select distinct sets no order (SQLite and PG return different orders, and the "author" filter would jump)
        authors: [...who.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)), baseOwner: base, mrUrl: MR_URL };
}
// filters of the feed and "Questions" pages → the view query (local serve, plan.mjs); shell routes are in ui/route.mjs shellRoute
export const feedQuery = (query) => feedQueryOf(query, FEED_VOCAB);
export const questionsQuery = (query) => questionsQueryOf(query);
export const pilotsQuery = (query) => pilotsQueryOf(query);
// log entries (logs) for a period: the same rows as in "Done"
export const logList = (s, ctx, { since = "0000-00-00", plan, logSuffix = "" } = {}) => doneRows(s, ctx, since, plan, logSuffix).filter((r) => r.kind === "log");
// a plan with its journal; structure: only the structure (input to applyStructure); logs: with log entries (as they are in the base)
// logs: also log entries and baseline snapshots (moving a whole plan: publish, service export)
// the lead journal (bot_leads, 008) of the bots among the authors of an export or sync answer: the rows carry a bot's account id only, and a
// reader names the lead of a bot entry by the last row of that bot with since <= the entry's recorded_at, as the views do. Only the bots the
// answer itself names: the pairs of other bots are not shown. A store without bots pays one cheap query (an empty list)
function botLeadsFor(db, out) {
    const ids = new Set(), walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) k === "actor_user_id" && x != null ? ids.add(String(x)) : walk(x); };
    walk(out);
    if (!ids.size) return [];
    const list = [...ids];
    return db.prepare(`select bot_user_id, lead_user_id, since from bot_leads where bot_user_id in (${list.map(() => "?").join(", ")}) order by id`).all(...list);
}
const withBotLeads = (db, out) => { const bl = botLeadsFor(db, out); return bl.length ? { ...out, bot_leads: bl } : out; };
export function exportPlan(s, ctx, name, { structure = false, logs = false } = {}) {
    const { plan, events } = openPlan(s, ctx, "export", name);
    if (structure) return { title: plan.title, note: plan.note, milestone: plan.milestone ?? plan.goal, goal: plan.goal ?? plan.milestone, ...(plan.agent ? { agent: plan.agent } : {}), tracks: plan.tracks, items: withRefs(s.db, plan, live(plan, fold(plan, events)).items) };
    // moving a whole plan: the whole event journal (removed stages too, they are in removed), addresses are current, uids are its own
    const removed = removedOf(s.db, name);
    // parks: the "parked" journal: with logs always, otherwise only when non-empty (a aiplan export without it does not change)
    const parks = exportParks(s.db, name);
    // questions like parks: with logs always, otherwise only when non-empty
    const qx = exportQuestions(s.db, name), qs = logs || qx.questions.length ? qx : {};
    // "remaining" like parks: with logs always, otherwise only when non-empty
    const nows = exportNows(s.db, name), nx = logs || nows.length ? { nows } : {};
    // pilots like questions: with logs always, otherwise only when non-empty
    const px = exportPilots(s.db, name), pls = logs || px.pilots.length ? px : {};
    // event fixes like pilots: with logs always, otherwise only when non-empty (authors as for events: legacy on move)
    const fxs = exportFixes(s.db, name, { authors: true }), fixs = logs || fxs.length ? { event_fixes: fxs } : {};
    // cards: stage-card links and the cards themselves with the current snapshot, like pilots
    const cx = exportCards(s.db, name), cds = logs || cx.item_cards.length ? cx : {};
    // external references like the others: with logs always, otherwise only when non-empty (a card's reference goes with the board, if one exists)
    const refs = exportRefs(s.db, name), rx = logs || refs.length ? { refs } : {};
    // promises journal like the others: with logs always, otherwise only when non-empty
    const prms = exportPromises(s.db, name), prx = logs || prms.length ? { promises: prms } : {};
    // named snapshots like the others: with logs always, otherwise only when non-empty (the whole answer carries all of them)
    const psns = exportSnaps(s, ctx, name), pxs = logs || psns.length ? { plan_snaps: psns } : {};
    return withBotLeads(s.db, { ...plan, items: withRefs(s.db, plan), ...(removed.length ? { removed } : {}), ...(planRow(s, name).area ? { area: planRow(s, name).area } : {}), events: allEvents(s.db, name), ...(logs ? { logs: allLogs(s.db, name),
        baselines: s.db.prepare(`select at, why, data, keymap from baselines where plan_uid = ${PU} order by id`).all(name),
        closes: s.db.prepare(`select at, ev, why, forced, uid from plan_closes where plan_uid = ${PU} order by id`).all(name), parks } : parks.length ? { parks } : {}), ...qs, ...nx, ...pls, ...fixs, ...cds, ...rx, ...prx, ...pxs });
}
// records of the three journals and baseline snapshots newer than the cursor after = { e, l, c, b } and the new cursor; people: assignees the plan
// refers to (stages, log entries): the mirror creates missing ones. The plan comes with its own uids and removed stages (removed); records carry
// the current addresses of the stage and person and item_uid
export function syncPlan(s, ctx, name, after = {}) {
    allow(s, ctx, "ls", name);
    const plan = loadPlan(s.db, name);
    const removed = removedOf(s.db, name);
    const pu = plan.uid;
    const events = s.db.prepare(`select e.*, ${ITEM_KEY("i", "e.key")} cur from events e left join items i on i.uid = e.item_uid where e.plan_uid = ? and e.id > ? order by e.id`).all(pu, after.e ?? 0)
        .map(({ cur, ...e }) => ({ ...e, key: cur }));
    const logsAfter = s.db.prepare(`select l.*, ${ITEM_KEY("i", "l.item")} cur, coalesce(w.key, l.who) wcur from logs l left join items i on i.uid = l.item_uid left join people w on w.uid = l.who_uid where l.plan_uid = ? and l.id > ? order by l.id`).all(pu, after.l ?? 0)
        .map(({ cur, wcur, ...l }) => ({ ...l, item: cur, who: wcur }));
    const maxOf = (t) => s.db.prepare(`select coalesce(max(id), 0) m from ${t} where plan_uid = ?`).get(pu).m;
    const qx = exportQuestions(s.db, name, { authors: true, after });
    // people the plan refers to: assignees, log entries, question addressees (the mirror creates missing ones)
    const used = new Set([...plan.items.map((i) => i.who), ...s.db.prepare("select distinct coalesce(w.key, l.who) who from logs l left join people w on w.uid = l.who_uid where l.plan_uid = ?").all(pu).map((r) => r.who),
        ...s.db.prepare("select distinct coalesce(w.key, x.to_key) who from (select to_uid, to_key from questions where plan_uid = ? union all select to_uid, to_key from question_events where plan_uid = ? and ev = 'redirect') x left join people w on w.uid = x.to_uid").all(pu, pu).map((r) => r.who)].filter((k) => k && k !== OWNER_TO));
    // bot_leads: the whole lead journal of the bots among the authors of this answer (not by cursor: it is small, and a reader needs it whole)
    return withBotLeads(s.db, {
        plan: { ...plan, items: withRefs(s.db, plan), ...(removed.length ? { removed } : {}) },
        events, logs: logsAfter, closes: s.db.prepare("select * from plan_closes where plan_uid = ? and id > ? order by id").all(pu, after.c ?? 0),
        parks: parkRows(s.db, name, after.p ?? 0).map(({ gone, plan_uid, ...r }) => r),
        questions: qx.questions, question_events: qx.question_events, nows: exportNows(s.db, name, { authors: true, after }), ...exportPilots(s.db, name, { authors: true, after }),
        baselines: s.db.prepare("select id, at, why, data, keymap from baselines where plan_uid = ? and id > ? order by id").all(pu, after.b ?? 0),
        event_fixes: exportFixes(s.db, name, { authors: true, after }),
        // external references of the plan and its stages by cursor x (a card's go with the board, if one exists)
        refs: exportRefs(s.db, name, after.x ?? 0),
        // the promise journal of the plan by cursor w
        promises: exportPromises(s.db, name, after.w ?? 0),
        // named snapshots of the plan by cursor y (the structure and the rows as they were taken)
        plan_snaps: exportSnaps(s, ctx, name, after.y ?? 0),
        // cards: link records by cursor r, the cards of those records and snapshots by cursor s
        ...exportCards(s.db, name, { authors: true, after }),
        people: peopleList(s).filter((p) => used.has(p.key) && p.kind === "human").map(({ key, name: n, color }) => ({ key, name: n, color })),
        max: { e: maxOf("events"), l: maxOf("logs"), c: maxOf("plan_closes"), b: maxOf("baselines"), p: maxOf("plan_parks"), q: maxOf("questions"), a: maxOf("question_events"), n: maxOf("item_now"), i: maxOf("pilots"), j: maxOf("pilot_events"), k: maxOf("pilot_marks"), f: maxOf("event_fixes"), ...cardCursors(s.db, name), x: extRefsMax(s.db, name), y: snapsMax(s.db, name), w: promisesMax(s.db, name) },
        cursor: { e: Math.max(after.e ?? 0, maxOf("events")), l: Math.max(after.l ?? 0, maxOf("logs")), c: Math.max(after.c ?? 0, maxOf("plan_closes")), b: Math.max(after.b ?? 0, maxOf("baselines")),
            p: Math.max(after.p ?? 0, maxOf("plan_parks")), q: Math.max(after.q ?? 0, maxOf("questions")), a: Math.max(after.a ?? 0, maxOf("question_events")), n: Math.max(after.n ?? 0, maxOf("item_now")),
            i: Math.max(after.i ?? 0, maxOf("pilots")), j: Math.max(after.j ?? 0, maxOf("pilot_events")), k: Math.max(after.k ?? 0, maxOf("pilot_marks")), f: Math.max(after.f ?? 0, maxOf("event_fixes")),
            r: Math.max(after.r ?? 0, cardCursors(s.db, name).r), s: Math.max(after.s ?? 0, cardCursors(s.db, name).s), x: Math.max(after.x ?? 0, extRefsMax(s.db, name)), y: Math.max(after.y ?? 0, snapsMax(s.db, name)), w: Math.max(after.w ?? 0, promisesMax(s.db, name)) },
    });
}
// checking the plan structure's "uid ⇔ key" links: the link is by uid, the text address must derive from it. A mismatch (the address
// rewritten bypassing uid by old code or by hand, a uid pointing nowhere, a link without uid) is an error: views read uid, and the text lies to whoever reads
// the base by text (old code, sql). People's days off are shared: their mismatches are in each plan's check
// A cross-plan target (§5d): removed or missing in this base is not a mismatch but "unavailable"; a live one must have a derived
// address; a target in a plan invisible to the reader (ctx) is named without an address
function refErrors(db, name, ctx = { actor: null }) {
    const out = [];
    const own = !!db.prepare(`select 1 from plans where name = ? and name in (${OWN_PLANS})`).get(name);
    const bad = (what, rows, f) => { for (const r of rows) out.push(`uid link differs from the key: ${what} ${f(r)}`); };
    const seen = (pl) => { const b = pl && db.prepare(`select owner_user_id, visibility, ${coCols()} from plans where name = ?`).get(pl); return !!b && vis({ db }, ctx, b); };
    const cross = (r) => (r.bp != null ? r.bp !== r.ap : isCross(r.waits));
    bad("«waits»", db.prepare(`select w.key, w.waits, w.item_uid, w.waits_uid, a.key ak, a.plan ap, a.removed_at ag, b.removed_at bg, b.plan bp, ${WAITS_ADDR("a", "b")} bk from waits w
        left join items a on a.uid = w.item_uid left join items b on b.uid = w.waits_uid where w.plan = ? or a.plan = ?`).all(name, name)
        .filter((r) => !r.item_uid || !r.waits_uid || r.ak == null || r.ag || r.ap !== name || r.ak !== r.key
            || (cross(r) ? r.bk != null && !r.bg && r.bk !== r.waits : r.bk == null || r.bg || r.bk !== r.waits)),
        (r) => `${r.key} → ${cross(r) && !seen(r.bp) && r.bp ? "‹cross-plan target›" : r.waits}: ${!r.item_uid || !r.waits_uid ? "no uid" : r.ak == null || r.bk == null ? "uid points to no stage" : r.ag || r.bg ? "stage removed" : `by uid — ${r.ak} → ${cross(r) && !seen(r.bp) ? "‹stage of an unavailable plan›" : r.bk}${r.ap !== name ? ` (plan ${r.ap})` : ""}`}`);
    bad("MR", db.prepare("select m.key, m.mr, m.item_uid, a.key ak, a.plan ap, a.removed_at ag from item_mr m left join items a on a.uid = m.item_uid where m.plan = ? or a.plan = ?").all(name, name)
        .filter((r) => !r.item_uid || r.ak == null || r.ag || r.ap !== name || r.ak !== r.key),
        (r) => `${r.key} ${r.mr}: ${!r.item_uid ? "no uid" : r.ak == null ? "uid points to no stage" : r.ag ? "stage removed" : `by uid — ${r.ap}/${r.ak}`}`);
    bad("track", db.prepare("select i.key, i.track, i.track_uid, t.key tk, t.plan tp, t.removed_at tg from items i left join tracks t on t.uid = i.track_uid where i.plan = ? and i.removed_at is null").all(name)
        .filter((r) => !r.track_uid || r.tk == null || r.tg || r.tp !== name || r.tk !== r.track),
        (r) => `of stage ${r.key} (${r.track}): ${!r.track_uid ? "no uid" : r.tk == null ? "uid points to no track" : r.tg ? "track removed" : `by uid — ${r.tp}:${r.tk}`}`);
    // the assignee of an own plan is a person of this base (uid required); for a mirror and a copy, a person of the server: uid exists only if the same key is here
    bad("assignee", db.prepare("select i.key, i.who, i.who_uid, w.key wk from items i left join people w on w.uid = i.who_uid where i.plan = ? and i.removed_at is null and (i.who is not null or i.who_uid is not null)").all(name)
        .filter((r) => (r.who_uid ? r.wk !== r.who : own)),
        (r) => `of stage ${r.key} (${r.who ?? "—"}): ${!r.who_uid ? "no uid" : r.wk == null ? "uid points to no person" : `by uid — ${r.wk}`}`);
    bad("day off", db.prepare("select o.person, o.day, o.person_uid, p.key pk from people_off o left join people p on p.uid = o.person_uid").all().filter((r) => !r.person_uid || r.pk !== r.person),
        (r) => `${r.person} ${r.day}: ${!r.person_uid ? "no uid" : r.pk == null ? "uid points to no person" : `by uid — ${r.pk}`}`);
    return out;
}
// plan and journal errors; warnings only for a clean plan
export function checkPlan(s, ctx, name) {
    const { plan, events } = openPlan(s, ctx, "check", name);
    const errors = [...check(s, plan, events), ...refErrors(s.db, name, ctx)];
    const st0 = foldFull(s.db, plan, events);
    const X = plan.items.some((i) => i.waits?.some(isCross)) ? crossNet(s) : null;
    // cross-plan: a dropped target and an unavailable one (they set no dates) are warnings, not errors: the target plan is not changed by this plan's owner
    const crossWarn = [...plan.items.flatMap((i) => (st0.get(i.key)?.dropped ? [] : (i.waits ?? []).filter((w) => isCross(w) && X?.status(w)?.dropped).map((w) => `warning: ${i.key} waits for dropped ${w} (another plan): dates are not counted from it`))),
        ...plan.items.flatMap((i) => (st0.get(i.key)?.dropped ? [] : (crossOut(s, ctx, i) ?? []).map((y) => `warning: ${i.key}: dependency unavailable${y.key ? ` — ${y.key}` : ""}${y.why ? ` (${y.why})` : ""} — sets no dates`)))];
    const cyc = crossCycleFind(s, ctx, name, plan.items);
    if (cyc) crossWarn.push(`warning: dependency cycle across plans: ${cyc}: the edge that closes the cycle sets no dates`);
    const warnings = errors.length ? [] : [...earlyStarts(plan, st0, X).map((x) => `warning: ${x.key} started, but ${x.waits} is not deployed yet: the link is wrong or ${x.waits} was not marked`), ...crossWarn,
        ...contextGaps(plan, st0).map((x) => `warning: ${x}`)];
    return { errors, warnings };
}
export const people = (s, ctx) => peopleList(s);
// days off: common and per person (personal); with who, only theirs
// reading the calendar needs no rights: days off are in every view anyway
export function offList(s, ctx, { who } = {}) {
    if (who) {
        if (!s.people.has(who)) fail("not_found", `no assignee ${who} (aiplan people)`);
        // cast(... as text): a parameter in the select list needs a type: SQLite does not care, PG refuses without the cast
        // "could not determine data type of parameter" (42P18); the form is the same for both engines
        return { common: [], personal: s.db.prepare("select cast(? as text) person, day, why from people_off where person_uid = ? or (person_uid is null and person = ?) order by day").all(who, personUid(s.db, who), who) };
    }
    return { common: s.db.prepare("select day, why from days_off order by day").all(), personal: s.db.prepare(`select ${PERSON_OF("o")} person, o.day, o.why from people_off o left join people p on p.uid = o.person_uid order by o.day`).all() };
}
export function me(s, ctx) {
    if (!ctx.actor) return null;
    return { id: ctx.actor.id, key: ctx.actor.key, email: ctx.actor.email ?? null, owns: s.db.prepare(`select name from plans p where owner_user_id = ? or (${coCol("p").replace(/ as co_owners$/, "")}) like ?`).all(ctx.actor.id, `%${ctx.actor.id}%`).map((r) => r.name).filter((n) => { const row = planRow(s, n); return ownsPlan(row, ctx.actor) && vis(s, ctx, row); }) };
}

// ── write operations ───────────────────────────────────────────────────────────────────────────────────────
export function initPlan(s, ctx, { name, title, goal, milestone, baseline, inbox = false, agent = null, space = null, ref = null, hours = null, due = null } = {}) {
    if (!name || !title) fail("invalid", 'init <name> "<title>" [--milestone K] [--baseline D]');
    newPlanName(name);
    // milestone: goal is the former name of milestone, both are accepted during the transition (both and different: refused)
    if (milestone !== undefined && goal !== undefined && goal !== milestone) fail("invalid", "milestone and goal differ (goal is the former name of milestone)");
    const mv = milestone ?? goal;
    if (typeof title !== "string" || !optStr(mv) || !optStr(baseline)) fail("invalid", "init: title, milestone, baseline must be strings");
    allow(s, ctx, "init");
    // create with a reference: the reference is looked up first — a retry returns the plan it already points at (existed: true), never a second one
    const rv = ref == null ? null : parseRef(ref, "init --ref");
    // the plan as init returns it (space, inbox and agent too, when the plan has them)
    const planHit = (hit) => refCreateHit(s, ctx, hit, "plan", (t) => {
        const r = s.db.prepare("select inbox, agent, space_uid from plans where uid = ?").get(t.uid);
        return { name: t.plan, title: t.title, ...(r?.space_uid ? { space: spaceAddr(s.db, r.space_uid) } : {}), ...(r?.inbox ? { inbox: true } : {}), ...(r?.agent ? { agent: r.agent } : {}) };
    });
    if (rv) { const hit = extRefRow(s.db, rv.kind, rv.ext_id); if (hit) return planHit(hit); }
    noPlan(s, name);
    releaseSlug(s.db, "plan", "", name);
    if (typeof inbox !== "boolean") fail("invalid", "init: inbox — true | false");
    // --space: the plan is created in this space (the role needs plan-create); not given — the root (NULL), as before
    const sp = spaceFind(s, ctx, space ?? "root");
    spaceNeed(s, ctx, sp.uid, "plan-create", "creating a plan");
    // the promise at creation (--hours / --due, 009): a promise record with why "set at creation", in the same transaction
    const pv = creationPromise(hours, due, "init");
    return tx(s.db, () => {
        // the reference again under the write lock (every write transaction takes it): a concurrent creator with the same reference that
        // committed between the lookup above and this transaction is found here, so the second one returns its plan instead of a unique violation
        if (rv) { const hit = extRefRow(s.db, rv.kind, rv.ext_id); if (hit) return planHit(hit); }
        const a = agent == null ? null : agentRef(s, ctx, agent);
        // goal and milestone are one milestone, written to both columns (old code reads goal)
        const pu = randomUUID();
        s.db.prepare("insert into plans (name, title, goal, milestone, baseline, created_at, owner_user_id, uid, inbox, agent, agent_uid, space_uid) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(name, title, mv ?? null, mv ?? null, baseline ?? todayTz(), new Date().toISOString(), ctx.actor?.id ?? null, pu, inbox ? 1 : null, a?.key ?? null, a?.uid ?? null, sp && sp.parent_uid ? sp.uid : null);
        // the reference is written with the plan in the same transaction
        if (rv) insertExtRef(s.db, rv.kind, rv.ext_id, "plan", pu, authorOf(ctx));
        if (pv) insertPromise(s.db, { type: "plan", uid: pu, pu, ...pv }, authorOf(ctx));
        return { name, title, ...(space != null ? { space: spaceAddr(s.db, sp.uid) } : {}), ...(inbox ? { inbox } : {}), ...(a ? { agent: a.key } : {}) };
    });
}
// moving a plan from JSON: plan is the structure (uids of the plan, tracks, stages, and removed stages in removed, if any), events / logs / closes are
// journals, baselines are baseline snapshots. uids of records and entities from another base are kept; one that collides here gets a fresh one (journal
// and snapshot references are moved to it). The plan uid is fresh (keepPlanUid for publish: the same as the copy's). The record author: with an account (service) it is that account
// and via=legacy (a record cannot be attributed to another account); locally, as in the source record, none means null and legacy
// keepAuthors: internal call only (copy into a draft): the author comes from the source record, with the account; not reachable over HTTP
// draft: a name with ~ is allowed, entity uids are fresh, each has draft_of_uid of its source (only createDraft calls it)
export function importPlan(s, ctx, { name, plan: src, events: evs = [], logs = [], baselines = [], closes = [], parks = [], questions = [], question_events = [], nows = [], pilots = [], pilot_events = [], pilot_marks = [], event_fixes: fixes = [], cards: cardSrc = [], item_cards: clinks = [], promises: prms = [] } = {}, { keepAuthors = false, draft = false, keepPlanUid = false } = {}) {
    if (draft) planName(name); else newPlanName(name);
    allow(s, ctx, "import");
    structureShape(src, { tracksRequired: true });
    if (!isStr(src.title)) fail("invalid", "structure: title must be a non-empty string");
    src = resolveRefs(s, normMilestone(src));
    // cross-plan targets by uid as is (the target may be missing in this base), an address without uid is a live stage visible to the actor
    const ct = crossTransfer(s, ctx, src.items);
    src = { ...src, items: ct.items };
    journalShape(evs, logs, src);
    baselinesShape(baselines);
    closesShape(closes);
    parksShape(parks, src);
    questionsShape(questions, question_events, src);
    nowsShape(nows, src);
    pilotsShape(pilots, pilot_events, pilot_marks, src);
    fixesShape(fixes);
    cardsShape(cardSrc);
    itemCardsShape(clinks, src);
    promisesShape(prms);
    uniqueUids({ events: evs, logs, closes, parks, questions, question_events, nows, pilots, pilot_events, pilot_marks, event_fixes: fixes, item_cards: clinks, promises: prms });
    noPlan(s, name);
    if (keepPlanUid && src.uid && !freeUid(s.db, "plans", src.uid)) fail("conflict", `plan ${src.uid} already exists in this base under another name`);
    for (const l of logs) if (l.who && !s.people.has(l.who)) fail("invalid", `log entry ${l.at}: no assignee ${l.who} (aiplan person)`);
    const inc = incomingItems(src);
    const errs = [...check(s, src, liveOnly(inc, evs)), ...ct.errs];
    if (errs.length) fail("invalid", `not imported:\n  ${errs.join("\n  ")}`);
    // the stage uid it will get: its own if free in the base (not a draft); otherwise a fresh one, which does not enter the uid loop (a planted uid
    // of another stage does not make it that stage)
    crossCycle(s, ctx, name, src.items.map((i) => { const o = carry({ ...i }, i); if (draft || !freeUid(s.db, "items", i.uid)) delete o.uid; else o.uid = i.uid.toLowerCase(); return o; }));
    tx(s.db, () => {
        const pu = keepPlanUid && src.uid ? src.uid.toLowerCase() : randomUUID();
        releaseSlug(s.db, "plan", "", name);
        // agents: a short name is the account's agent (created), a full key from another base is an address
        src = agentsIn(s, ctx, src, { create: true });
        s.db.prepare("insert into plans (name, title, goal, milestone, baseline, created_at, note, owner_user_id, source_uid, area, uid, inbox, agent, agent_uid) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(name, src.title, src.goal ?? null, src.milestone ?? null, src.baseline ?? todayTz(), new Date().toISOString(), src.note ?? null, ctx.actor?.id ?? null, null, src.area?.trim() ?? null, pu, src.inbox ? 1 : null, ...agentCols(s.db, src.agent));
        src.tracks.forEach((t, n) => insertTrack(s.db, name, t, n + 1, draft ? { uid: null, draftOf: t.uid ?? null } : {}));
        // incoming stage → uid in this base (references of the journal and baseline snapshots)
        const ids = new Map(), keys = new Map();
        for (const i of src.items) { const u = insertItem(s.db, name, i, draft ? { uid: null, draftOf: i.uid ?? null } : {}); ids.set(i.uid?.toLowerCase() ?? `key:${i.key}`, u); keys.set(i.key, u); }
        linkAllWaits(s.db, name, src.items);
        deriveTargetsOf(s.db, name);
        (src.removed ?? []).forEach((r, n) => ids.set(r.uid?.toLowerCase() ?? `removed:${n}`, insertRemovedItem(s.db, name, draft ? { ...r, uid: null } : r)));
        const at = (r, k) => { const x = inc.ref(r.item_uid, k); return x ? { item_uid: ids.get(x.id), key: x.key } : {}; };
        // uid: mirror/repeat without duplicates: a foreign uid (from another base) is kept, and one that already exists in this base
        // (import into another plan of the same base) means a unique-index collision, so a fresh one is taken
        const uidOf = (t, r) => (r.uid && !s.db.prepare(`select 1 from ${t} where uid = ?`).get(r.uid) ? r.uid : randomUUID());
        // keepAuthors: ctx without an account, uploadAuthor takes the record's author (ctx is not unfolded: the agent getter would create its row)
        // the implicit unpark event (event_uid) by the event's uid in this base (fresh on collision)
        const evUids = new Map(), events = evs.map((e) => { const u = uidOf("events", e); if (e.uid) evUids.set(e.uid, u); return { ...e, uid: u, ...at(e, e.key) }; });
        insertJournal(s, keepAuthors ? { actor: null, via: ctx.via } : ctx, name, { events,
            logs: logs.map((l) => ({ ...l, uid: uidOf("logs", l), ...(l.item ? at(l, l.item) : {}) })),
            closes: closes.map((c) => ({ ...c, uid: uidOf("plan_closes", c) })), baselines: baselines.map((b) => remapBaseline(b, ids, keys)),
            parks: parks.map((r) => ({ ...r, uid: r.uid && !parkOwner(s.db, r.uid) ? r.uid : randomUUID(), ...(r.event_uid ? { event_uid: evUids.get(r.event_uid) ?? r.event_uid } : {}), ...(r.key != null || r.item_uid != null ? at(r, r.key) : { key: null, item_uid: null }) })) });
        // questions: the stage by input uid (as the journal), the addressee is a person of this base by key, a migration review is the event uid in this base
        const author = keepAuthors ? (r) => uploadAuthor({ actor: null }, r) : (r) => uploadAuthor(ctx, r);
        const qids = new Map(); // input question uid → uid in this base (promise targets)
        putQuestions(s, name, { questions, question_events }, author, { item: (u, k) => { const x = inc.ref(u, k); return x ? ids.get(x.id) : null; }, evUid: (u) => evUids.get(u) ?? u, fresh: draft, uidMap: qids });
        // a moved review (old client) with no question becomes one as in migration: a hanging one becomes a question at once, not after a restart
        if (!draft) fillQuestions(s.db, planUid(s.db, name));
        // "remaining": the stage by input uid, the record uid is its own if free (draft: fresh)
        for (const r of nows) { const x = inc.ref(r.item_uid, r.key); insertNow(s.db, name, { ...r, uid: !draft && r.uid && !s.db.prepare("select 1 from item_now where uid = ?").get(r.uid) ? r.uid : randomUUID(), item_uid: ids.get(x.id), key: x.key }, author(r)); }
        // pilots: the stage by input uid, uids are their own if free (draft: fresh)
        putPilots(s, name, { pilots, pilot_events, pilot_marks }, author, { item: (u, k) => { const x = inc.ref(u, k); return x ? ids.get(x.id) : null; }, fresh: draft });
        // event fixes: the event by input uid (as the journal, fresh on collision); a fix of an event missing in the plan is
        // refused in the same transaction with a clear error (a string): a fix without an event is a lost record
        for (const f of fixes) insertFix(s.db, name, { ...f, event_uid: evUids.get(f.event_uid) ?? f.event_uid, uid: uidOf("event_fixes", f) }, author(f), { recordedAt: f.recorded_at ?? new Date().toISOString() });
        // cards: a Kaiten card is one row per (source, ext_id) in the whole base (another plan may have created it earlier: the same
        // row, no duplicates); links: the stage by input uid, the record uid is its own if free (draft: fresh)
        for (const cd of cardSrc) putImportCard(s, cd, draft);
        for (const r of clinks) { const x = inc.ref(r.item_uid, r.key);
            insertCardLink(s.db, { uid: !draft && r.uid && !s.db.prepare("select 1 from item_cards where uid = ?").get(r.uid) ? r.uid : randomUUID(),
                item_uid: ids.get(x.id), card_uid: r.card ? ensureCardRow(s.db, r.card).uid : null, at: r.at, why: r.why }, author(r)); }
        // promises: replayed by their own uid (a repeat is ignored, as the references), the target remapped to this base: the plan itself,
        // a stage or a question by its input uid; a promise of a target not in the incoming structure is dropped, not an error.
        // The authorship is kept as it was recorded on the server (like the mirror's rows)
        for (const r of prms) {
            const tu = r.target_type === "plan" ? pu : r.target_type === "stage" ? ids.get(r.target_uid.toLowerCase()) : qids.get(r.target_uid.toLowerCase()) ?? qids.get(r.target_uid);
            if (!tu) continue;
            s.db.prepare("insert into promises (uid, target_type, target_uid, plan_uid, hours, due, due_tz, why, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing")
                .run(uidOf("promises", r), r.target_type, tu, pu, r.hours ?? null, r.due ?? null, r.due_tz ?? null, r.why, r.recorded_at, r.actor_user_id ?? null, r.via ?? null, r.actor_agent ?? null);
        }
    });
    return { name, items: src.items.length, events: evs.length, logs: logs.length, baselines: baselines.length, closes: closes.length, ...(parks.length ? { parks: parks.length } : {}), ...(questions.length ? { questions: questions.length } : {}), ...(nows.length ? { nows: nows.length } : {}), ...(pilots.length ? { pilots: pilots.length } : {}), ...(fixes.length ? { event_fixes: fixes.length } : {}), ...(clinks.length ? { item_cards: clinks.length } : {}), ...(prms.length ? { promises: prms.length } : {}) };
}
// events of live stages of the incoming structure with their current key: what check verifies (events of removed stages are not counted)
const liveOnly = (inc, evs) => evs.flatMap((e) => { const x = inc.ref(e.item_uid, e.key); return x?.live ? [{ ...e, key: x.key }] : x ? [] : [e]; });
// a baseline snapshot onto this base's uids: by uid for data keys, by keys for mapping values; a snapshot without a mapping (old file) is mapped
// key → uid as of the move. Unchanged means the same text (publish and mirror reconciliation compares text)
function remapBaseline(b, ids, keys) {
    const out = { at: b.at, why: b.why, data: b.data, keymap: b.keymap };
    if (b.keymap == null) out.keymap = JSON.stringify(Object.fromEntries(Object.keys(JSON.parse(b.data)).filter((k) => keys.has(k)).map((k) => [k, keys.get(k)])));
    else if (b.keymap === "uid") {
        const data = Object.entries(JSON.parse(b.data));
        if (data.some(([k]) => ids.has(k) && ids.get(k) !== k)) out.data = JSON.stringify(Object.fromEntries(data.map(([k, v]) => [ids.get(k) ?? k, v])));
    } else {
        const m = Object.entries(JSON.parse(b.keymap));
        if (m.some(([, u]) => ids.has(u) && ids.get(u) !== u)) out.keymap = JSON.stringify(Object.fromEntries(m.map(([k, u]) => [k, ids.get(u) ?? u])));
    }
    return out;
}
const uploadAuthor = (ctx, r) => (ctx.actor ? { actor: ctx.actor.id, via: "legacy", agent: null }
    : { actor: r.actor_user_id == null ? null : String(r.actor_user_id), via: VIAS.has(r.via) ? r.via : "legacy", agent: typeof r.actor_agent === "string" ? r.actor_agent : null });
function insertJournal(s, ctx, name, { events: evs = [], logs = [], closes = [], baselines = [], parks = [] }) {
    for (const e of evs) insertEvent(s.db, ctx, name, e, uploadAuthor(ctx, e));
    for (const l of logs) insertLog(s.db, name, l, uploadAuthor(ctx, l));
    for (const c of closes) insertClose(s.db, name, c, uploadAuthor(ctx, c));
    for (const b of baselines) insertBaseline(s.db, name, b);
    for (const r of parks) insertPark(s.db, name, r, uploadAuthor(ctx, r));
}
// baseline snapshots: { at, why, data, keymap? }: data is JSON { key: { start, end } }; keymap is 'uid' (data keys are stage uids, as
// rebaseline writes) or JSON { key: uid } (data by stage keys); none means data by keys, mapped as of the move
function baselinesShape(baselines) {
    if (!Array.isArray(baselines)) fail("invalid", "baselines must be an array");
    for (const b of baselines) {
        let snap = null, map = "uid";
        try { snap = isObj(b) && isStr(b.data) ? JSON.parse(b.data) : null; if (isObj(b) && b.keymap != null && b.keymap !== "uid") map = typeof b.keymap === "string" ? JSON.parse(b.keymap) : null; } catch { /* refused below */ }
        if (!isObj(b) || !isDate(b.at) || !isStr(b.why) || !isObj(snap) || !Object.values(snap).every((v) => isObj(v) && isDate(v.start) && isDate(v.end))
            || !(map === "uid" || (isObj(map) && Object.values(map).every((u) => typeof u === "string" && UUID_RE.test(u)))))
            fail("invalid", "baseline snapshot is { at: YYYY-MM-DD, why, data: JSON { key: { start, end } }, keymap?: 'uid' | JSON { key: uid } }");
    }
}
function closesShape(closes) {
    if (!Array.isArray(closes)) fail("invalid", "closes must be an array");
    for (const c of closes) if (!isObj(c) || !isStr(c.at) || !["close", "reopen"].includes(c.ev) || !isStr(c.why) || !optStr(c.forced) || !optStr(c.uid))
        fail("invalid", "close is { at, ev: close|reopen, why, forced?, uid? }");
}
// the parked journal: { at, ev: park|unpark, key? (a stage of the plan), item_uid?, why?, uid?, event_uid? }: the stage is looked up by uid, then by key (also among removed ones)
function parksShape(parks, src) {
    if (!Array.isArray(parks)) fail("invalid", "parks must be an array");
    const inc = incomingItems(src);
    for (const r of parks) if (!isObj(r) || !isStr(r.at) || !PARK_EVENTS.has(r.ev) || !optStr(r.why) || !optStr(r.uid) || !optStr(r.item_uid) || !optStr(r.event_uid) || (r.key != null && !(isStr(r.key) && inc.ref(r.item_uid, r.key))))
        fail("invalid", "parked is { at, ev: park|unpark, key? (a stage of the plan), why?, uid?, event_uid? }");
}
// a record uid appears once in one body: a duplicate is a form error, not a "silent" skip
function uniqueUids({ events: evs = [], logs = [], closes = [], parks = [], questions = [], question_events = [], nows = [], pilots = [], pilot_events = [], pilot_marks = [], event_fixes = [], item_cards = [], promises = [] }) {
    for (const [t, xs] of [["events", evs], ["logs", logs], ["closes", closes], ["parks", parks], ["questions", questions], ["question_events", question_events], ["nows", nows], ["pilots", pilots], ["pilot_events", pilot_events], ["pilot_marks", pilot_marks], ["event_fixes", event_fixes], ["item_cards", item_cards], ["promises", promises]]) {
        const seen = new Set();
        for (const x of xs) { if (!x?.uid) continue; if (seen.has(x.uid)) fail("bad_request", `${t}: uid ${String(x.uid).slice(0, 64)} repeats in the body`); seen.add(x.uid); }
    }
}
// publish as one idempotent operation, the plan is recognized by uid (plan.uid; from the client to entity uids, plan.source_uid, the same
// uid): none, create it (owner is the account, uid is the one sent); exists with the same owner, reconcile (the name on the server may have changed:
// the answer carries the current one): the structure must match the one sent (a mismatch is 409 with the difference in detail), journal records by uid
// missing ones are appended, ones matching by uid must match by content; a name taken by another plan is refused. All in one transaction
function upsertPlanTx(s, ctx, { name, plan: src, events: evs = [], logs = [], baselines = [], closes = [], parks = [], questions = [], question_events = [], nows = [], pilots = [], pilot_events = [], pilot_marks = [], event_fixes: fixes = [], cards: cardSrc = [], item_cards: clinks = [] } = {}) {
    newPlanName(name);
    const uid = isObj(src) ? [src.uid, src.source_uid].find((u) => typeof u === "string" && UUID_RE.test(u))?.toLowerCase() : null;
    if (!uid) fail("invalid", "publish: plan.uid (the plan's uuid) is required");
    structureShape(src, { tracksRequired: true });
    journalShape(evs, logs, src);
    baselinesShape(baselines);
    closesShape(closes);
    parksShape(parks, src);
    questionsShape(questions, question_events, src);
    nowsShape(nows, src);
    fixesShape(fixes);
    // a follow-up may belong to a pilot that is already on the server (publish repeated)
    pilotsShape(pilots, pilot_events, pilot_marks, src, new Map(s.db.prepare("select x.uid, coalesce((select e.total from pilot_events e where e.pilot_uid = x.uid and e.total is not null order by e.id desc limit 1), x.target) t from pilots x join plans p on p.uid = x.plan_uid where p.uid = ?").all(uid).map((r) => [r.uid, r.t])));
    cardsShape(cardSrc);
    itemCardsShape(clinks, src);
    for (const x of [...evs, ...logs, ...closes, ...parks, ...questions, ...question_events, ...nows, ...pilots, ...pilot_events, ...pilot_marks, ...fixes, ...clinks]) if (!isStr(x.uid)) fail("invalid", "publish: every journal record needs a uid");
    uniqueUids({ events: evs, logs, closes, parks, questions, question_events, nows, pilots, pilot_events, pilot_marks, event_fixes: fixes, item_cards: clinks });
    return tx(s.db, () => {
        const row = s.db.prepare(`select name, owner_user_id, ${coCols()} from plans where uid = ?`).get(uid);
        let created = false, added = 0, at = name;
        if (!row) {
            if (planRow(s, name)) fail("conflict", `name ${name} is taken by another plan`);
            const r = importPlan(s, ctx, { name, plan: { ...src, uid }, events: evs, logs, baselines, closes, parks, questions, question_events, nows, pilots, pilot_events, pilot_marks, event_fixes: fixes, cards: cardSrc, item_cards: clinks }, { keepPlanUid: true });
            created = true; added = r.events + r.logs + r.closes + (r.parks ?? 0) + questions.length + question_events.length + nows.length + pilots.length + pilot_events.length + pilot_marks.length + fixes.length + clinks.length;
        } else {
            if (!(row.owner_user_id === (ctx.actor?.id ?? null) || (ctx.actor && coOwnerIds(row).includes(String(ctx.actor.id))))) fail("conflict", `name ${name} is taken by another plan`);
            at = row.name;
            // the server plan's structure must match the one sent: a mismatch means the plan changed after the first attempt (or a copy
            // bypassing the mark); we do not overwrite: refused with the difference, nothing is lost
            const diff = applyStructure(s, ctx, at, { structure: { title: src.title, note: src.note, ...(src.milestone !== undefined ? { milestone: src.milestone } : {}), goal: src.goal, tracks: src.tracks, items: src.items }, why: "publish: reconcile", dry: true });
            const { added: dA, changed: dC, toDrop: dD, toRm: dR, renamed: dN = [] } = diff;
            if (dA.length || dC.length || dD.length || dR.length || dN.length) fail("conflict", `server plan ${at} changed after the first publish attempt: the structure differs from the local one`, { detail: { added: dA, changed: dC, toDrop: dD, toRm: dR, renamed: dN } });
            const pu = planUid(s.db, at);
            // a record matching by uid is the same one: in this plan, the same stage (by current key) and the same content
            const fresh = (t, xs, cols, keyCol) => xs.filter((x) => {
                // quoted columns: among them is by (reserved in PG); double quotes are an identifier in SQLite too, the result column name is unquoted
                const ex = s.db.prepare(`select r.plan_uid, ${cols.map((c) => `r."${c}"`).join(", ")}${keyCol ? `, ${ITEM_KEY("i", `r."${keyCol}"`)} cur` : ""} from ${t} r${keyCol ? " left join items i on i.uid = r.item_uid" : ""} where r.uid = ?`).get(x.uid);
                if (!ex) return true;
                if (ex.plan_uid !== pu || cols.some((c) => (ex[c] ?? null) !== (x[c] ?? null)) || (keyCol && (ex.cur ?? null) !== (x[keyCol] ?? null))) fail("conflict", `uid ${x.uid} is taken by another record`);
                return false;
            });
            const newEvs = fresh("events", evs, ["at", "ev", "mr", "why", "effect", "days", "cost", "basis"], "key");
            const newLogs = fresh("logs", logs, ["at", "text", "mr", "unplanned_why", "unplanned_from"], "item");
            const newCloses = fresh("plan_closes", closes, ["at", "ev", "why", "forced"]);
            const newParks = fresh("plan_parks", parks, ["at", "ev", "why"], "key");
            const newNows = fresh("item_now", nows, ["at", "text", "by", "held"], "key");
            const newFixes = fresh("event_fixes", fixes, ["event_uid", "ev", "at_new", "why", "at"]);
            const have = new Set(s.db.prepare("select at, why, data from baselines where plan_uid = ?").all(pu).map((b) => JSON.stringify([b.at, b.why, b.data])));
            const newBase = baselines.filter((b) => !have.has(JSON.stringify([b.at, b.why, b.data])));
            for (const l of newLogs) if (l.who && !s.people.has(l.who)) fail("invalid", `log entry ${l.at}: no assignee ${l.who} (aiplan person)`);
            for (const l of newLogs) if (l.item && !itemRef(s.db, at, l.item_uid, l.item)) fail("invalid", `log entry ${l.at}: no stage ${l.item}`);
            const errs = check(s, loadPlan(s.db, at), [...loadEvents(s.db, at), ...liveOnly(incomingItems(src), newEvs)]);
            if (errs.length) fail("invalid", `not reconciled:\n  ${errs.join("\n  ")}`);
            const p0 = loadPlan(s.db, at);
            insertJournal(s, ctx, at, { events: newEvs, logs: newLogs, closes: newCloses, baselines: newBase.map((b) => remapBaseline(b, new Map(), new Map(p0.items.map((i) => [i.key, i.uid])))), parks: newParks });
            // fixes after events (they refer to them by uid; an event from the same body may have just been added)
            for (const f of newFixes) insertFix(s.db, at, f, uploadAuthor(ctx, f), { recordedAt: f.recorded_at ?? new Date().toISOString() });
            // questions: ones matching by uid in this plan already exist (repeat), in another plan refused; new ones are appended
            for (const x of [...questions.map((q) => ["questions", q]), ...question_events.map((e) => ["question_events", e])]) { const ex = s.db.prepare(`select plan_uid from ${x[0]} where uid = ?`).get(x[1].uid); if (ex && ex.plan_uid !== pu) fail("conflict", `uid ${x[1].uid} is taken by another record`); }
            const qAdded = putQuestions(s, at, { questions, question_events }, (r) => uploadAuthor(ctx, r), { item: (u, k) => itemRef(s.db, at, u, k) });
            fillQuestions(s.db, planUid(s.db, at));
            for (const r of newNows) insertNow(s.db, at, r, uploadAuthor(ctx, r));
            // cards: a Kaiten card in this base (including one created by another plan) is the same row by (source, ext_id),
            // no duplicates; links are reconciled by uid (the same record: repeat, a foreign one: refused), new ones are appended (the stage by current key)
            for (const cd of cardSrc) putImportCard(s, cd);
            let newClinks = 0;
            for (const r of clinks) {
                const ex = s.db.prepare("select j.at, j.why, j.item_uid, c.source, c.ext_id from item_cards j left join cards c on c.uid = j.card_uid where j.uid = ?").get(r.uid);
                if (ex) {
                    const same = (ex.at ?? null) === r.at && (ex.why ?? null) === (r.why ?? null)
                        && (r.card == null ? ex.source == null : ex.source === r.card.source && ex.ext_id === r.card.ext_id);
                    if (!same || s.db.prepare("select plan from items where uid = ?").get(ex.item_uid)?.plan !== at) fail("conflict", `uid ${r.uid} is taken by another record`);
                    continue;
                }
                const iu = itemRef(s.db, at, r.item_uid, r.key);
                if (!iu) fail("invalid", `card link ${r.at}: no stage ${r.key} in plan ${at}`);
                insertCardLink(s.db, { uid: r.uid, item_uid: iu, card_uid: r.card ? ensureCardRow(s.db, r.card).uid : null, at: r.at, why: r.why }, uploadAuthor(ctx, r));
                newClinks++;
            }
            // pilots: ones matching by uid in this plan already exist (repeat), in another plan refused; new ones are appended
            for (const x of [...pilots.map((q) => ["pilots", q]), ...pilot_events.map((e) => ["pilot_events", e]), ...pilot_marks.map((e) => ["pilot_marks", e])]) { const ex = s.db.prepare(`select plan_uid from ${x[0]} where uid = ?`).get(x[1].uid); if (ex && ex.plan_uid !== pu) fail("conflict", `uid ${x[1].uid} is taken by another record`); }
            const pAdded = putPilots(s, at, { pilots, pilot_events, pilot_marks }, (r) => uploadAuthor(ctx, r), { item: (u, k) => itemRef(s.db, at, u, k) });
            // the area is not structure: a repeated publish carries it as is (to clear it on the server: aiplan area -)
            if (src.area != null) s.db.prepare("update plans set area = ? where name = ?").run(src.area.trim(), at);
            if (src.inbox != null) s.db.prepare("update plans set inbox = ? where name = ?").run(src.inbox ? 1 : null, at);
            added = newEvs.length + newLogs.length + newCloses.length + newParks.length + qAdded + newNows.length + pAdded + newFixes.length + newClinks;
        }
        const pu = planUid(s.db, at);
        const n = (t) => s.db.prepare(`select count(*) n from ${t} where plan_uid = ?`).get(pu).n;
        return { name: at, uid, created, added, items: s.db.prepare("select count(*) n from items where plan = ? and removed_at is null").get(at).n, events: n("events"), logs: n("logs") };
    });
}
// a plan's description (about), milestone (milestone; goal is the former name), title and area (area; null clears it): only the fields passed
function patchPlanTx(s, ctx, name, fields = {}) {
    const has = (f) => Object.hasOwn(fields, f);
    const hasMilestone = has("milestone") || has("goal");
    if (has("milestone") && has("goal") && fields.goal !== fields.milestone) fail("invalid", "milestone and goal differ (goal is the former name of milestone)");
    const mv = has("milestone") ? fields.milestone : fields.goal;
    const only = (f) => has(f) && ["about", "goal", "milestone", "title", "area", "agent"].every((x) => x === f || !has(x));
    const { plan } = openPlan(s, ctx, only("goal") || only("milestone") ? (has("milestone") ? "milestone" : "goal") : only("area") ? "area" : only("agent") ? "set-plan" : "about", name);
    if (!has("about") && !hasMilestone && !has("title") && !has("area") && !has("agent")) fail("invalid", "nothing to change (title, about, milestone, area, agent)");
    if (has("area") && fields.area !== null && !areaOk(fields.area))
        fail("invalid", `area is an area name on one line, up to ${AREA_MAX} characters (to clear: null, in the CLI «-»)`);
    if (hasMilestone && !isStr(mv)) fail("invalid", `${has("milestone") ? "milestone" : "goal"} <key> is a stage key`);
    if (has("title") && !isStr(fields.title)) fail("invalid", "title must be a non-empty string");
    if (hasMilestone) fields = { ...fields, goal: need(plan, mv, s), milestone: need(plan, mv, s) };
    if (has("about") && fields.about == null) fail("invalid", 'about "<what the program is, why, how it ends, where it lives>"');
    tx(s.db, () => {
        if (has("about")) s.db.prepare("update plans set note = ? where name = ?").run(fields.about, name);
        // goal and milestone are one milestone, written to both columns (old code reads goal)
        if (hasMilestone) s.db.prepare("update plans set goal = ?, milestone = ? where name = ?").run(fields.goal, fields.milestone, name);
        if (has("title")) s.db.prepare("update plans set title = ? where name = ?").run(fields.title, name);
        if (has("area")) s.db.prepare("update plans set area = ? where name = ?").run(fields.area === null ? null : fields.area.trim(), name);
        // the plan's agent: a name or key (agentRef), null clears it (the level below applies: track, stage, start)
        if (has("agent")) { const a = fields.agent === null ? null : agentRef(s, ctx, fields.agent); fields = { ...fields, agent: a?.key ?? null }; s.db.prepare("update plans set agent = ?, agent_uid = ? where name = ?").run(a?.key ?? null, a?.uid ?? null, name); }
    });
    return { name, ...fields, ...(has("area") && fields.area !== null ? { area: fields.area.trim() } : {}) };
}
function closeOrReopen(s, ctx, cmd, name, { why, force = false, at } = {}) {
    if (!name || !why || why === true) fail("invalid", `${cmd} <name> --why "…"${cmd === "close" ? " [--force]" : ""}`);
    if (!planNames(s, ctx).includes(name)) fail("not_found", `no plan ${name} (aiplan plans --all)`);
    allow(s, ctx, cmd, name);
    notMirror(s, name, cmd);
    // a published copy is a trace of the move: the plan lives on the server, reopening the copy would create a second one with the same name
    const pub = planRow(s, name)?.published_to;
    if (cmd === "reopen" && pub) fail("conflict", `plan ${name} is published at ${pub}: the local copy is not reopened (write to the server plan)`);
    const c = closedOf(s, name);
    let forced = null;
    if (cmd === "close") {
        if (c) fail("conflict", `plan ${name} is already closed (${c.at})`);
        // not in a final status: not done and not dropped (rowsOf has already removed dropped ones)
        const open = rowsOf(s, loadPlan(s.db, name), loadEvents(s.db, name)).filter(({ s: x }) => x.status !== "done");
        if (open.length && !force) fail("conflict", `plan ${name} not closed: stages not in a final status (done or drop):\n${open.map(({ i, s: x }) => `  ${name}/${i.key}  ${(x.waitingOwner ? "waits for a decision" : x.waitingExternal ? "waits for something external" : LABEL[x.status]).padEnd(13)} ${i.title}`).join("\n")}\nto close anyway: --force (open stages stay in the close journal)`);
        if (open.length) forced = open.map(({ i }) => i.key).join(",");
        // an open question in a closed plan cannot be answered (a closed plan is read only): answer or withdraw it first; --force closes anyway
        const oq = planRow(s, name)?.draft_of ? [] : questionsOf(s.db, [planUid(s.db, name)]).filter((q) => q.state === "open");
        const op = planRow(s, name)?.draft_of ? [] : pilotsOf(s.db, [planUid(s.db, name)]).filter((x) => x.state === "open");
        if (op.length && !force) fail("conflict", `plan ${name} not closed: open pilots:\n${op.map((x) => `  ${x.id}  ${x.item.key}  ${x.title.slice(0, 100)}`).join("\n")}\noutcome: aiplan pilot-close <pilot> --accept|--rollback --why "…"; to close anyway: --force`);
        if (oq.length && !force) fail("conflict", `plan ${name} not closed: open questions:\n${oq.map((q) => `  ${q.id}  waits for ${q.to.owner ? "the plan owner" : q.to.key}  ${q.text.split("\n")[0].slice(0, 100)}`).join("\n")}\nanswer (aiplan answer) or withdraw (aiplan drop-question --why); to close anyway: --force`);
    } else if (!c) fail("conflict", `plan ${name} is not closed`);
    insertClose(s.db, name, { at: at ?? todayTz(), ev: cmd, why: String(why), forced }, authorOf(ctx));
    // closing a draft revokes its share links for good: a later reopen does not bring an old link back
    const pr = cmd === "close" ? planRow(s, name) : null;
    if (pr?.draft_of && pr.uid) s.db.prepare("update draft_shares set revoked_at = ? where plan_uid = ? and revoked_at is null").run(nowIso(), pr.uid);
    return { name, closed: cmd === "close", forced };
}
export const closePlan = (s, ctx, name, opts) => tx(s.db, () => closeOrReopen(s, ctx, "close", name, opts));
export const setPublishPending = (s, name, url) => s.db.prepare("update plans set publish_pending = ? where name = ?").run(url ?? null, name);
// the plan moved to the server (aiplan publish): the local copy is closed (--force, with a mark) and marked with the address: the route does not take it
export function markPublished(s, ctx, name, url) {
    return tx(s.db, () => {
        const r = closeOrReopen(s, ctx, "close", name, { why: "published on the server", force: true });
        s.db.prepare("update plans set published_to = ?, publish_pending = null where name = ?").run(url, name);
        return r;
    });
}
export const reopenPlan = (s, ctx, name, opts) => tx(s.db, () => closeOrReopen(s, ctx, "reopen", name, opts));
// ── drafts: a private copy of a plan, editing "in place" without affecting the source ───────────────────────────────
// A draft is a regular plan (draft_of = source, visibility = private, owner is the author): anything is allowed in it, events included.
// The name is <source>~<account key> (locally without an account ~me; a source from the server ~local); if the name is taken by a closed draft,
// the next one with -2, -3…; as is your own. The copy is the structure, the journal and baseline snapshots with fresh uids; the source's closes are not copied.
// Drafts do not get into "Hanging", /all, "Done" and the report (openNames, doneRows). diff/apply: the draft's structure against the CURRENT
// source (applyStructure); the draft's events do not go to the source. After apply and drop the draft is closed.
// source: a source not from this base (draft --local: a server export with the journal and people); then draft_src = 'server'
function createDraftTx(s, ctx, src, { as, source = null } = {}) {
    planName(src);
    let x;
    if (source) {
        if (!isObj(source) || !isObj(source.plan)) fail("invalid", "draft: the source must be a aiplan export with the journal");
        x = source;
    } else {
        openPlan(s, ctx, "draft", src);
        if (planRow(s, src).draft_of) fail("invalid", `${src} is a draft of plan ${planRow(s, src).draft_of}: a draft of a draft is not created, edit ${src} itself`);
        const e = exportPlan(s, ctx, src, { logs: true });
        // events with authors (export does not carry them): the copy keeps who recorded the source's fact and how
        x = { plan: e, events: allEvents(s.db, src, { authors: true }), event_fixes: exportFixes(s.db, src), logs: e.logs, baselines: e.baselines, parks: exportParks(s.db, src, { authors: true }), ...exportQuestions(s.db, src, { authors: true }), nows: exportNows(s.db, src, { authors: true }), ...exportPilots(s.db, src, { authors: true }) };
    }
    const name = as != null ? draftAs(s, ctx, src, as) : draftName(s, ctx, `${src}~${source ? "local" : ctx.actor?.key ?? "me"}`);
    if (name === src) fail("invalid", "draft: the draft name equals the source");
    const p = x.plan;
    // the source's entity uids go into the copy (importPlan draft: the copy gets fresh ones, the source is draft_of_uid)
    const plan = { title: p.title, note: p.note ?? undefined, milestone: p.milestone ?? p.goal ?? undefined, goal: p.goal ?? p.milestone ?? undefined, baseline: p.baseline ?? undefined, ...(p.inbox ? { inbox: true } : {}), ...(p.agent ? { agent: p.agent } : {}),
        tracks: (p.tracks ?? []).map((t) => ({ key: t.key, title: t.title, color: colorOr(t.color, null), ...(t.uid ? { uid: t.uid } : {}), ...(t.agent ? { agent: t.agent } : {}) })), items: p.items, ...(p.removed?.length ? { removed: p.removed } : {}) };
    // uids are fresh: the draft's journal is an experiment, not a copy of the source's facts (mirror/repeat must not glue them)
    const fresh = (r) => { const { uid, id, plan: _p, recorded_at, ...rest } = r; return rest; };
    // events in their effective form (plan-event-fixes): the copy's uids are fresh, fixes cannot be bound to them, so annulled ones are not copied,
    // moved ones with their effective time; otherwise a done annulled in the source would be "in force" again in the draft
    const fixState = new Map();
    for (const f of x.event_fixes ?? []) { const st = fixState.get(f.event_uid) ?? { on: true, at: null }; if (f.ev === "annul") st.on = false; else if (f.ev === "restore") st.on = true; else if (f.ev === "at") st.at = f.at_new; fixState.set(f.event_uid, st); }
    const liveEvents = (x.events ?? []).flatMap((e) => { const st = fixState.get(e.uid); return !st ? [e] : st.on ? [st.at ? { ...e, at: st.at } : e] : []; });
    // the source's assignees from the server that are missing in this base are created (otherwise the copy's check would refuse on who); in memory (s.people)
    // they are needed already for check inside the transaction: removed on rollback
    const added = [];
    try {
        return tx(s.db, () => {
            if (source) for (const who of new Set([...plan.items.map((i) => i.who), ...(x.logs ?? []).map((l) => l.who)].filter(Boolean)))
                if (!s.people.has(who)) { const pr = (x.people ?? []).find((q) => q.key === who && (q.kind ?? "human") === "human"); if (insertPersonRow(s, who, pr?.name ?? who, colorOr(pr?.color, null))) added.push(who); }
            for (const k of added) s.people.add(k);
            // authors of the copy's journal are the authors of the source's records (keepAuthors), uids are fresh
            const r = importPlan(s, ctx, { name, plan, events: liveEvents.map(fresh), logs: (x.logs ?? []).map(fresh), baselines: (x.baselines ?? []).map((b) => ({ at: b.at, why: b.why, data: b.data, keymap: b.keymap })),
                parks: (x.parks ?? []).map(fresh),
                // questions with the source's state (an open one hangs in the draft too); uids are fresh (putQuestions fresh), the link to review is dropped:
                // the copy's events got their own uids
                questions: (x.questions ?? []).map(({ event_uid, id, recorded_at, ...q }) => q), question_events: (x.question_events ?? []).map(({ id, recorded_at, ...e }) => e),
                nows: (x.nows ?? []).map(fresh),
                // pilots with the source's state; uids are fresh (putPilots fresh), links between them by correspondence
                pilots: (x.pilots ?? []).map(({ id, recorded_at, ...q }) => q), pilot_events: (x.pilot_events ?? []).map(({ id, recorded_at, ...e }) => e),
                pilot_marks: (x.pilot_marks ?? []).map(({ id, recorded_at, ...m }) => m) }, { keepAuthors: true, draft: true });
            s.db.prepare("update plans set draft_of = ?, draft_src = ?, visibility = 'private', owner_user_id = ?, draft_of_uid = ? where name = ?").run(p.name ?? src, source ? "server" : null, ctx.actor?.id ?? null, (typeof p.uid === "string" && UUID_RE.test(p.uid) ? p.uid.toLowerCase() : null), name);
            return { ...r, name, src, place: source ? "server" : null };
        });
    } catch (e) { for (const k of added) s.people.delete(k); throw e; }
}
// a taken name: one text for all cases except your own visible draft: an invisible foreign plan (including a draft) cannot be told from any taken one
const nameTaken = (name) => fail("conflict", `name ${name} is taken: another name: --as <name>`);
const ownDraft = (s, ctx, r) => !!r.draft_of && vis(s, ctx, r) && (!ctx.actor || r.owner_user_id === ctx.actor.id);
// your own name (--as): "<plan>~<key>" is the space of the account with this key: with ~ only <source>~<your key>[~…] (without an account, no limit)
function draftAs(s, ctx, src, as) {
    planName(as);
    const mine = ctx.actor ? `${src}~${ctx.actor.key}` : null;
    if (mine && as.includes("~") && as !== mine && !as.startsWith(`${mine}~`)) fail("forbidden", `name ${as}: <plan>~<key> is the space of the account with this key; yours is ${mine} or ${mine}~<anything>`, { authz: true });
    const r = planRow(s, as);
    if (r) { if (ownDraft(s, ctx, r) && !closedOf(s, as)) fail("conflict", `draft ${as} is already open: aiplan draft diff|apply|drop ${as}; another name: --as <name>`); nameTaken(as); }
    return as;
}
// a free default draft name: base; taken by your own closed draft, base~2, base~3… (~ never occurs in an account key, so it never matches a foreign
// key); by your own open one, refused with a hint; by a foreign or invisible one, "name taken", without trying others
function draftName(s, ctx, base) {
    planName(base);
    for (let n = 1; ; n++) {
        const name = n === 1 ? base : `${base}~${n}`;
        const r = planRow(s, name);
        if (!r) return planName(name);
        if (!ownDraft(s, ctx, r)) nameTaken(name);
        if (!closedOf(s, name)) fail("conflict", `draft ${name} is already open: aiplan draft diff|apply|drop ${name}; another name: --as <name>`);
    }
}
// a draft and its source: not a draft is invalid; a source on the server (draft_src) is server: true, the client does diff and apply over REST
// the draft's structure is in the source's uids (draft_of_uid): a key changed in the draft is seen by apply as a rename; new things in the draft have no uid.
// A source in this base: the current name by uid (it may have been renamed); on the server: srcUid for the request address
export function draftOf(s, ctx, d, cmd = "export") {
    const { plan } = openPlan(s, ctx, cmd, d);
    const r = planRow(s, d);
    if (!r.draft_of) fail("invalid", `${d} is not a draft (aiplan draft <plan> creates one)`);
    const st = exportPlan(s, ctx, d, { structure: true });
    const of = (t) => new Map(s.db.prepare(`select uid, draft_of_uid o from ${t} where plan = ?`).all(d).map((x) => [x.uid, x.o]));
    const src = (t, m) => { const { uid, ...rest } = t; return m.get(uid) ? { ...rest, uid: m.get(uid) } : rest; };
    const mi = of("items"), mt = of("tracks");
    // reference uids are the source's too: the track and "waits" targets via draft_of_uid; what is new in the draft is not in the source, so it refers by key
    const refs = ({ track_uid, waits_uid, ...i }) => {
        const w = Object.entries(waits_uid ?? {}).map(([k, u]) => [k, isCross(k) ? u : mi.get(u)]).filter(([, u]) => u); // a cross-plan target is the same stage
        return { ...i, ...(mt.get(track_uid) ? { track_uid: mt.get(track_uid) } : {}), ...(w.length ? { waits_uid: Object.fromEntries(w) } : {}) };
    };
    const structure = { ...st, tracks: st.tracks.map((t) => src(t, mt)), items: st.items.map((i) => src(refs(i), mi)) };
    const here = r.draft_src !== "server" && r.draft_of_uid ? s.db.prepare("select name from plans where uid = ?").get(r.draft_of_uid)?.name : null;
    return { name: d, src: here ?? r.draft_of, srcUid: r.draft_of_uid ?? null, server: r.draft_src === "server", structure, title: plan.title };
}
const notHere = (x) => { if (x.server) fail("bad_request", `draft ${x.name}: source ${x.src} is on the server: diff and apply go through the client (aiplan draft)`); };
// the fingerprint of a draft's structure (plan-draft-expect): 16 hex characters of the sha256 of its canonical JSON (keys sorted, so the same content gives
// the same fingerprint); a reviewer's "ok" is tied to it, `draft apply --expect` refuses when the draft has changed since
const canonJson = (v) => (Array.isArray(v) ? `[${v.map(canonJson).join(",")}]` : isObj(v) ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonJson(v[k])}`).join(",")}}` : JSON.stringify(v) ?? "null");
export const draftFingerprint = (structure) => createHash("sha256").update(canonJson(structure)).digest("hex").slice(0, 16);
// the difference of the draft with the current source: a dry run of applyStructure
export function draftDiff(s, ctx, d) {
    const x = draftOf(s, ctx, d);
    notHere(x);
    return { ...applyStructure(s, ctx, x.src, { structure: x.structure, why: `draft ${d}`, dry: true }), name: d, src: x.src, fingerprint: draftFingerprint(x.structure) };
}
// the check of --expect: the fingerprint of the draft now against the one the question was asked about
export function draftExpect(x, expect) {
    if (expect == null) return;
    const now = draftFingerprint(x.structure);
    if (String(expect).trim() !== now) fail("conflict", `draft ${x.name} changed after the question: its fingerprint is ${now}, expected ${String(expect).trim()} — ask again about the current version (aiplan draft diff ${x.name})`);
}
// apply a draft to its source (the right is the source owner's) and close the draft, in one transaction
function applyDraftTx(s, ctx, d, { why, expect } = {}) {
    const x = draftOf(s, ctx, d, "apply");
    notHere(x);
    draftExpect(x, expect);
    return tx(s.db, () => {
        const r = applyStructure(s, ctx, x.src, { structure: x.structure, why: why ?? `from draft ${d}`, dry: false });
        closeDraft(s, ctx, d, `applied to ${x.src}`);
        return { ...r, name: d, src: x.src };
    });
}
// close a draft with a reason (after apply, "applied to <src>"; drop, "discarded"); the source is not touched
export function closeDraft(s, ctx, d, why) {
    const r = planRow(s, d);
    if (!r || !planNames(s, ctx).includes(d)) fail("not_found", `no plan ${d}`);
    if (!r.draft_of) fail("invalid", `${d} is not a draft`);
    return closeOrReopen(s, ctx, "close", d, { why, force: true });
}
export const dropDraft = (s, ctx, d) => ({ ...closeDraft(s, ctx, d, "discarded"), src: planRow(s, d).draft_of });
// ── draft shares: a read-only link to a draft (aiplan draft share) ──────────────────────────────────
// The link is /s/<token> of the page; whoever is logged in to the service and has it sees the draft's CURRENT state (sharedView), read-only, nobody
// else: there is no anonymous access, and without the link the draft stays invisible (lists, routes /api/plans/<draft>/… — all as before).
// The token is 32 random bytes in base64url, the base keeps only its sha256 (draft_shares, 005). One active link per draft: a new one revokes
// the previous one. The link lives SHARE_DAYS days (1…SHARE_DAYS_MAX), expired, revoked or of a closed draft (applied, dropped) is 404.
// Only the draft's author (its primary owner, not a co-owner) shares and revokes; for anyone else the draft does not exist (404, as for other draft operations). Server only: a local
// base has no accounts to show the link to (no actor — refused).
export const SHARE_DAYS = 14, SHARE_DAYS_MAX = 90;
const shareHash = (t) => createHash("sha256").update(String(t)).digest("hex");
const activeShare = (s, planUid, now = nowIso()) => s.db.prepare("select id, uid, expires_at, created_at from draft_shares where plan_uid = ? and revoked_at is null and expires_at > ? order by id desc limit 1").get(planUid, now) ?? null;
// a draft the actor owns, or not_found without telling whether it exists
function ownDraftRow(s, ctx, d, what) {
    if (!ctx.actor) fail("bad_request", `${what}: a share link needs the server (PLAN_URL): a local base has no accounts to show the draft to`);
    const r = typeof d === "string" ? planRow(s, d) : null;
    if (!r || !r.draft_of || !planNames(s, ctx).includes(d) || String(r.owner_user_id ?? "") !== String(ctx.actor.id)) fail("not_found", `no draft ${String(d).slice(0, 80)}`);
    return r;
}
function shareDraftTx(s, ctx, d, { days = SHARE_DAYS } = {}) {
    if (!Number.isInteger(days) || days < 1 || days > SHARE_DAYS_MAX) fail("bad_request", `days: an integer 1…${SHARE_DAYS_MAX}`);
    const r = ownDraftRow(s, ctx, d, "draft share");
    if (closedOf(s, d)) fail("conflict", `draft ${d} is closed (${closedOf(s, d).at}): a closed draft is not shared`);
    const now = nowIso(), prev = activeShare(s, r.uid, now);
    const token = randomBytes(32).toString("base64url"), expires = new Date(Date.parse(now) + days * DAY).toISOString(), a = authorOf(ctx);
    s.db.prepare("update draft_shares set revoked_at = ? where plan_uid = ? and revoked_at is null").run(now, r.uid);
    s.db.prepare("insert into draft_shares (uid, plan_uid, token_hash, created_at, expires_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), r.uid, shareHash(token), now, expires, a.actor, a.via ?? null, a.agent);
    return { name: d, src: r.draft_of, token, path: `/s/${token}`, expires, until: tzMinute(expires), days, replaced: !!prev };
}
// revoke the draft's active link (a closed draft too: its link is dead anyway, the revocation is a record); none active — revoked: false
function unshareDraftTx(s, ctx, d) {
    const r = ownDraftRow(s, ctx, d, "draft share --rm");
    const now = nowIso(), prev = activeShare(s, r.uid, now);
    s.db.prepare("update draft_shares set revoked_at = ? where plan_uid = ? and revoked_at is null").run(now, r.uid);
    return { name: d, src: r.draft_of, revoked: !!prev };
}
// the owner's active link of a draft: { until, expires } or null (plans: "shared until"); the token itself is not kept, so it is not shown again
export function draftShareOf(s, ctx, d) {
    const r = planRow(s, d);
    if (!ctx.actor || !r?.draft_of || !ownsPlan(r, ctx.actor) || closedOf(s, d)) return null;
    const x = activeShare(s, r.uid);
    return x ? { expires: x.expires_at, until: tzMinute(x.expires_at) } : null;
}
// token → the shared draft { name, src, expires, until } for a logged-in reader; unknown, expired, revoked, a closed or missing draft — not_found
export function sharedDraft(s, ctx, token) {
    const none = () => fail("not_found", "no such link");
    if (!ctx.actor || typeof token !== "string" || !SHARE_TOKEN_RE.test(token)) none();
    const x = s.db.prepare("select p.name, d.expires_at from draft_shares d join plans p on p.uid = d.plan_uid where d.token_hash = ? and d.revoked_at is null and d.expires_at > ?").get(shareHash(token), nowIso());
    const r = x ? planRow(s, x.name) : null;
    if (!r?.draft_of || r.mirror_of || r.published_to || r.mirror_lost_at || closedOf(s, x.name)) none();
    return { name: x.name, src: r.draft_of, expires: x.expires_at, until: tzMinute(x.expires_at) };
}
// the shared draft's Gantt for the reader ctx: the same view as the plan page builds (standalone: no plan list, no load, the draft is in no list),
// with every write capability off, and the reader stays the actor: a cross-plan link to a plan the reader cannot see is hidden exactly as for a reader
// of a plan (the draft's own owner may see more: their private plans). share: { draft, src, until } is the page's banner
export function sharedView(s, ctx, token) {
    return readScope(s, () => {
        const x = sharedDraft(s, ctx, token);
        const v = ganttView(s, ctx, loadPlan(s.db, x.name), loadEvents(s.db, x.name), "");
        const seen = new Set(planNames(s, ctx)), ok = (w) => !isCross(w) || seen.has(splitAddr(w)[0]);
        const off = (c) => (c && typeof c === "object" ? Object.fromEntries(Object.keys(c).map((k) => [k, false])) : c);
        for (const i of v.items) {
            const hid = (i.waits ?? []).filter((w) => !ok(w));
            if (hid.length) { i.waits = i.waits.filter(ok); i.waitsUnavailable = [...(i.waitsUnavailable ?? []), ...hid.map(() => ({ key: null }))]; }
            if (i.early) { i.early = i.early.filter(ok); if (!i.early.length) delete i.early; }
            if (i.cut) { i.cut = i.cut.filter((c) => ok(c.id)); if (!i.cut.length) delete i.cut; }
            if (i.parked?.waits) i.parked.waits = i.parked.waits.filter(ok);
            if (i.outs) { i.outs = i.outs.filter((o) => seen.has(o.plan)); if (!i.outs.length) delete i.outs; }
            i.can = off(i.can);
            for (const e of i.events ?? []) if (e.can) e.can = off(e.can);
        }
        if (v.external) { v.external = v.external.filter((g) => seen.has(g.plan)); if (!v.external.length) delete v.external; }
        v.share = { draft: x.name, src: x.src, until: x.until };
        return v;
    });
}
// ── mirror: a read-only local copy of a server plan (aiplan mirror) ──────────────────────────────────
// A plans row with mirror_of = the server address; the CLI routes writes to the plan to the server, the core rejects them (notMirror). Loading more is
// the answer of GET /api/plans/<p>/sync?after=<cursor> in one transaction (a transaction with the writer lock: parallel reads wait instead of failing on lock
// escalation): the structure is replaced whole (the source has already checked it, so check is not called here, only the answer's form), journals
// are appended with insert or ignore by uid with the original author, via, at and recorded_at, baseline snapshots by cursor; the cursor and mirror_at
// are updated. Rights are not checked here: this is a copy, the server made the decisions. The core does not write to the server.
// mirror_actor: { id, key } of the account that created the mirror (hanging --mine without the server: its rows); mirror_lost_at: the server
// answered 403/404: access lost, the mirror leaves the views, the copy is read only by explicit ls/show
// r: the cursor of card link records (item_cards), s: the cursor of card snapshots (card_snaps),
// x: the cursor of external references (ext_refs) of this plan's targets, y: the cursor of named snapshots (plan_snaps) of the plan,
// w: the cursor of the promise journal (promises) of the plan
const CURSOR0 = { e: 0, l: 0, c: 0, b: 0, p: 0, q: 0, a: 0, n: 0, i: 0, j: 0, k: 0, f: 0, r: 0, s: 0, x: 0, y: 0, w: 0 };
export const mirrorCursor = (row) => { try { return { ...CURSOR0, ...JSON.parse(row?.mirror_cursor ?? "{}") }; } catch { return { ...CURSOR0 }; } };
export const mirrorActor = (row) => { try { const a = JSON.parse(row?.mirror_actor ?? "null"); return a && isStr(a.key) ? { id: a.id == null ? null : String(a.id), key: a.key } : null; } catch { return null; } };
// mirrors (rows with mirror_of), with url only that one; lost: false excludes those that lost access
export const mirrorList = (s, url = null, { lost = true } = {}) => s.db.prepare("select name, title, mirror_of, mirror_at, mirror_lost_at from plans where mirror_of is not null order by created_at").all()
    .filter((r) => (!url || r.mirror_of === url) && (lost || !r.mirror_lost_at));
// the sync answer's form is checked before writing: a broken answer is bad_request, not an exception in the middle of a transaction
function syncShape(x) {
    const bad = (m) => fail("bad_request", `mirror: the sync answer has the wrong form: ${m}`);
    if (!isObj(x) || !isObj(x.plan) || !isObj(x.cursor)) bad("expected { plan, events, logs, closes, cursor }");
    try { structureShape(x.plan, { tracksRequired: true }); } catch (e) { bad(e.message); }
    if (!isStr(x.plan.title) || !optStr(x.plan.baseline)) bad("title must be a string");
    for (const f of ["events", "logs", "closes", "baselines", "people", "parks", "questions", "question_events", "nows", "pilots", "pilot_events", "pilot_marks", "event_fixes", "cards", "item_cards", "snaps", "refs", "promises", "plan_snaps"]) if (x[f] !== undefined && !Array.isArray(x[f])) bad(`${f} must be an array`);
    const rec = (r) => isObj(r) && isStr(r.uid) && isStr(r.at) && isStr(r.recorded_at) && optStr(r.actor_user_id) && optStr(r.via) && optStr(r.actor_agent) && optStr(r.item_uid);
    for (const e of x.events ?? []) if (!rec(e) || !isStr(e.key) || !EVENTS.has(e.ev) || !optStr(e.mr) || !optStr(e.why) || !optStr(e.effect) || !optStr(e.basis) || (e.days != null && !Number.isInteger(e.days)) || (e.cost != null && !(e.ev === "hitch" && costOk(e.cost)))) bad("event");
    for (const l of x.logs ?? []) if (!rec(l) || !isStr(l.text) || !optStr(l.item) || !optStr(l.mr) || !optStr(l.who) || !optStr(l.unplanned_why) || !optStr(l.unplanned_from) || (l.id != null && !Number.isSafeInteger(l.id))) bad("log entry");
    for (const c of x.closes ?? []) if (!rec(c) || !["close", "reopen"].includes(c.ev) || !isStr(c.why) || !optStr(c.forced)) bad("close");
    for (const b of x.baselines ?? []) if (!isObj(b) || !isStr(b.at) || !isStr(b.why) || !isStr(b.data) || !optStr(b.keymap)) bad("baseline snapshot");
    for (const r of x.parks ?? []) if (!rec(r) || !PARK_EVENTS.has(r.ev) || !optStr(r.key) || !optStr(r.why)) bad("parked");
    for (const f of x.event_fixes ?? []) if (!rec(f) || !isStr(f.event_uid) || !EVENT_FIXES.has(f.ev) || !isStr(f.why) || !isStr(f.at) || !optStr(f.at_new)) bad("event fix");
    for (const q of x.questions ?? []) if (!rec(q) || !isDate(q.at) || !Number.isInteger(q.n) || q.n < 1 || !isStr(q.text) || !optStr(q.rec) || !optStr(q.cost) || !optStr(q.to) || !optStr(q.event_uid)
        || (q.items !== undefined && !(Array.isArray(q.items) && q.items.every(isStr))) || (q.item_uids !== undefined && !(Array.isArray(q.item_uids) && q.item_uids.every(isStr))) || (q.options !== undefined && !(Array.isArray(q.options) && q.options.every(isStr)))) bad("question");
    for (const e of x.question_events ?? []) if (!rec(e) || !isDate(e.at) || !isStr(e.question_uid) || !QUESTION_EVENTS.has(e.ev) || !optStr(e.text) || !optStr(e.to) || (e.option != null && !Number.isInteger(e.option)) || (e.reopen != null && typeof e.reopen !== "boolean")) bad("question follow-up");
    for (const r of x.nows ?? []) if (!rec(r) || !isDate(r.at) || !isStr(r.key) || !optStr(r.text) || (r.by != null && !isDate(r.by)) || !optStr(r.held)) bad("remaining");
    const goalOk = (p) => (p.target == null) === (p.unit == null) && (p.target == null || (Number.isInteger(p.target) && p.target >= 1 && p.target <= PILOT_TARGET_MAX && isStr(p.unit) && p.unit.length >= 1 && p.unit.length <= PILOT_UNIT_MAX));
    const coverOk = (e) => e.ev !== "check" ? e.covered == null && e.total == null
        : (e.covered != null || e.total == null) && (e.covered == null || (Number.isInteger(e.covered) && e.covered >= 0 && (e.total == null || (Number.isInteger(e.total) && e.total >= 1 && e.total <= PILOT_TARGET_MAX && e.covered <= e.total))));
    const thOk = (p) => p.thresholds == null || (Array.isArray(p.thresholds) && p.thresholds.length <= PILOT_THRESHOLDS_MAX && p.thresholds.every((t) => isObj(t) && pilotMetricNameOk(t.metric) && PILOT_OPS.includes(t.op) && Number.isFinite(t.value)));
    const metOk = (e) => (e.metrics == null || (e.ev === "check" && Array.isArray(e.metrics) && e.metrics.length <= PILOT_METRICS_MAX && e.metrics.every((m) => isObj(m) && pilotMetricNameOk(m.name) && Number.isFinite(m.value))));
    for (const p of x.pilots ?? []) if (!rec(p) || !isDate(p.at) || !Number.isInteger(p.n) || p.n < 1 || !isStr(p.title) || !isStr(p.since) || !isStr(p.key) || !optStr(p.where) || !optStr(p.criterion) || !optStr(p.from_uid) || (p.next != null && !pilotNextOk(p.next)) || !goalOk(p) || !thOk(p)) bad("pilot");
    for (const e of x.pilot_events ?? []) if (!rec(e) || !isDate(e.at) || !isStr(e.pilot_uid) || !PILOT_EVENTS.has(e.ev) || !optStr(e.text) || !optStr(e.to_uid) || (e.next != null && !pilotNextOk(e.next)) || !coverOk(e) || !metOk(e)) bad("pilot follow-up");
    const mfieldsOk = (m) => m.fields == null || (isObj(m.fields) && Object.keys(m.fields).length && Object.entries(m.fields).every(([k, v]) => (k === "where" || k === "criterion" ? isStr(v) : k === "unit" ? isStr(v) && v.length >= 1 && v.length <= PILOT_UNIT_MAX : k === "target" ? Number.isInteger(v) && v >= 1 && v <= PILOT_TARGET_MAX : k === "thresholds" ? Array.isArray(v) && v.length && v.length <= PILOT_THRESHOLDS_MAX && v.every((t) => isObj(t) && pilotMetricNameOk(t.metric) && PILOT_OPS.includes(t.op) && Number.isFinite(t.value)) : false)));
    for (const m of x.pilot_marks ?? []) if (!rec(m) || !isDate(m.at) || !isStr(m.pilot_uid) || !PILOT_MARK_EVS.has(m.ev) || !optStr(m.why) || (m.next != null && !pilotNextOk(m.next)) || !optStr(m.to_uid) || !mfieldsOk(m)) bad("pilot mark");
    // cards: links like the journal (uid/at/author), a card by (source, ext_id), a snapshot by the source's fields
    for (const r of x.item_cards ?? []) if (!rec(r) || !isStr(r.key) || !optStr(r.why) || (r.card !== undefined && !(isObj(r.card) && isStr(r.card.source) && isStr(r.card.ext_id) && optStr(r.card.url)))) bad("card link");
    for (const c of x.cards ?? []) if (!isObj(c) || !isStr(c.source) || !isStr(c.ext_id) || !optStr(c.url) || (c.n != null && !Number.isSafeInteger(c.n))) bad("card");
    const snapOk = (sn) => isObj(sn) && isObj(sn.card) && isStr(sn.card.source) && isStr(sn.card.ext_id) && isStr(sn.at) && CARD_VIA.has(sn.via)
        && ["title", "type", "board", "column", "due", "src_updated_at"].every((f) => optStr(sn[f])) && (sn.state == null || CARD_STATE.has(sn.state))
        && (sn.members == null || (Array.isArray(sn.members) && sn.members.every((mm) => isObj(mm) && mm.id != null)));
    for (const sn of x.snaps ?? []) if (!snapOk(sn)) bad("card snapshot");
    // promise records: a uid, a target kind, the journal row's own fields and authorship
    const promOk = (r) => isObj(r) && isStr(r.uid) && ["plan", "stage", "question"].includes(r.target_type) && isStr(r.target_uid)
        && (r.hours == null || (typeof r.hours === "number" && Number.isFinite(r.hours) && r.hours > 0 && r.hours <= 10000)) && optStr(r.due) && optStr(r.due_tz)
        && isStr(r.why) && isStr(r.recorded_at) && optStr(r.actor_user_id) && optStr(r.via) && optStr(r.actor_agent);
    for (const r of x.promises ?? []) if (!promOk(r)) bad("promise");
}
// the mirror plan's uid is the server plan's uid; a mirror created before entity uids (its uid came from a migration) cannot be matched with the server by uid
function applyMirror(s, name, x, { reset = false } = {}) {
    syncShape(x);
    const db = s.db, p0 = resolveRefs(s, x.plan);
    // the mirror's cross-plan targets by server uid: the target plan may be missing in this base, the link is "unavailable" and comes alive with its mirror
    const p = { ...p0, items: crossTransfer(s, null, p0.items, { lenient: true }).items };
    const pu = planUid(db, name);
    if (p.uid && p.uid.toLowerCase() !== pu) fail("conflict", `mirror ${name}: the copy's uid does not match the server's (${p.uid}): the mirror was created before entity uids; create it again in a new local base`);
    const added = [];
    for (const pr of x.people ?? []) if (isObj(pr) && isStr(pr.key) && !s.people.has(pr.key) && insertPersonRow(s, pr.key, isStr(pr.name) ? pr.name : pr.key, colorOr(pr.color, null))) added.push(pr.key);
    // goal and milestone are one milestone (a mirror of an old server carries only goal), written to both columns
    const mv = p.milestone ?? p.goal ?? null;
    db.prepare("update plans set title = ?, goal = ?, milestone = ?, note = ?, baseline = ?, inbox = ?, agent = ?, agent_uid = ? where name = ?").run(p.title, mv, mv, p.note ?? null, p.baseline ?? null, p.inbox ? 1 : null, ...agentCols(db, p.agent), name);
    // the structure is replaced whole by server uid: the same uid is the same row (the copy's journal is bound to it), what disappeared is removed
    writeStructure(db, name, p.tracks, p.items, { newUids: true, place: planRow(s, name).mirror_of ?? "local" });
    for (const r of p.removed ?? []) if (!r.uid || !db.prepare("select 1 from items where uid = ?").get(r.uid.toLowerCase())) insertRemovedItem(db, name, r);
    // insert or ignore skip: the uid already exists in this plan, a repeat (normal); exists in another plan of the base, the record did not get into the copy (skipped)
    let skipped = 0;
    const put = (table, r, ins) => { if (!ins().changes && db.prepare(`select plan_uid from ${table} where uid = ?`).get(r.uid)?.plan_uid !== pu) skipped++; };
    const from = (r) => ({ actor: r.actor_user_id ?? null, via: r.via ?? null, agent: r.actor_agent ?? null });
    for (const e of x.events ?? []) put("events", e, () => insertEvent(db, null, name, e, from(e), { recordedAt: e.recorded_at, ignore: true }));
    for (const l of x.logs ?? []) put("logs", l, () => insertLog(db, name, l, from(l), { uid: l.uid, recordedAt: l.recorded_at, remoteId: l.id ?? null, ignore: true }));
    for (const c of x.closes ?? []) put("plan_closes", c, () => insertClose(db, name, c, from(c), { uid: c.uid, recordedAt: c.recorded_at, ignore: true }));
    for (const r of x.parks ?? []) put("plan_parks", r, () => ({ changes: insertPark(db, name, r, from(r), { recorded: r.recorded_at, ignore: true }) }));
    // event fixes by server uid; the event must be in the copy (it came in the same answer or earlier): if not, the record did not get in (skipped)
    for (const f of x.event_fixes ?? []) put("event_fixes", f, () => db.prepare("select 1 from events where uid = ? and plan_uid = ?").get(f.event_uid, pu)
        ? insertFix(db, name, f, from(f), { recordedAt: f.recorded_at, ignore: true }) : { changes: 0 });
    // questions by server uid; the stage by uid (the mirror carries server uids), the addressee is a person by key (created from the answer's people)
    for (const q of x.questions ?? []) put("questions", q, () => ({ changes: putQuestions(s, name, { questions: [q] }, from, { item: (u, k) => itemRef(db, name, u, k), ignore: true, recorded: true }) }));
    for (const e of x.question_events ?? []) put("question_events", e, () => ({ changes: putQuestions(s, name, { question_events: [e] }, from, { item: () => null, ignore: true, recorded: true }) }));
    // "remaining" by server uid; the stage by uid (the copy has the same stage uids)
    for (const r of x.nows ?? []) put("item_now", r, () => ({ changes: itemRef(db, name, r.item_uid, r.key) ? insertNow(db, name, r, from(r), { recordedAt: r.recorded_at, ignore: true }) : 0 }));
    // pilots by server uid; the stage by uid (the copy has the same stage uids)
    for (const p of x.pilots ?? []) put("pilots", p, () => ({ changes: putPilots(s, name, { pilots: [p] }, from, { item: (u, k) => itemRef(db, name, u, k), ignore: true, recorded: true }) }));
    for (const e of x.pilot_events ?? []) put("pilot_events", e, () => ({ changes: putPilots(s, name, { pilot_events: [e] }, from, { item: () => null, ignore: true, recorded: true }) }));
    for (const m of x.pilot_marks ?? []) put("pilot_marks", m, () => ({ changes: putPilots(s, name, { pilot_marks: [m] }, from, { item: () => null, ignore: true, recorded: true }) }));
    // cards: a card is one row per (source, ext_id) (already in this base: the same one); snapshots
    // only of cards new to the copy and of repeated deliveries; links by server uid, the stage must be in the copy
    for (const cd of x.cards ?? []) ensureCardRow(db, { source: cd.source, ext_id: cd.ext_id, url: cd.url }, { uid: cd.uid, n: cd.n, ...(cd.created_at ? { created_at: cd.created_at } : {}) });
    for (const sn of x.snaps ?? []) {
        const c = ensureCardRow(db, { source: sn.card.source, ext_id: sn.card.ext_id, url: sn.card.url ?? null }, {});
        const prev = cardSnapOf(db, c.uid);
        if ((prev && snapSame(prev, sn) && (prev.at ?? null) === sn.at) || db.prepare("select 1 from card_snaps where card_uid = ? and at = ? and via = ?").get(c.uid, sn.at, sn.via)) continue;
        insertCardSnap(db, c.uid, { at: sn.at, title: sn.title ?? null, type: sn.type ?? null, board: sn.board ?? null, column: sn.column ?? null, state: sn.state ?? null,
            members: sn.members ? JSON.stringify(sn.members.map((mm) => ({ id: String(mm.id), name: typeof mm.name === "string" ? mm.name : null }))) : null, due: sn.due ?? null, src_updated_at: sn.src_updated_at ?? null, via: sn.via });
    }
    for (const r of x.item_cards ?? []) {
        const iu = itemRef(db, name, r.item_uid, r.key), c = r.card ? db.prepare("select uid from cards where source = ? and ext_id = ?").get(r.card.source, r.card.ext_id) : null;
        if (!iu || (r.card && !c)) { skipped++; continue; }
        if (!insertCardLink(db, { uid: r.uid, item_uid: iu, card_uid: c?.uid ?? null, at: r.at, why: r.why }, from(r), { ignore: true, recordedAt: r.recorded_at }).changes
            && !db.prepare("select 1 from items where uid = (select item_uid from item_cards where uid = ?) and plan = ?").get(r.uid, name)) skipped++;
    }
    // external references of the plan and its stages by their own uid (a repeat is ignored); the target must be in the copy (server uids)
    for (const r of x.refs ?? []) {
        if (!isObj(r) || !isStr(r.ref_uid) || !isStr(r.kind) || !isStr(r.ext_id) || !["plan", "stage"].includes(r.type) || !isStr(r.uid)) { skipped++; continue; }
        const here = r.type === "plan" ? r.uid.toLowerCase() === pu : !!db.prepare("select 1 from items where uid = ? and plan = ?").get(r.uid.toLowerCase(), name);
        if (!here) { skipped++; continue; }
        db.prepare("insert into ext_refs (uid, kind, ext_id, target_type, target_uid, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing")
            .run(r.ref_uid, r.kind, r.ext_id, r.type, r.uid.toLowerCase(), r.recorded_at ?? new Date().toISOString(), r.actor_user_id ?? null, r.via ?? null, r.actor_agent ?? null);
    }
    // the plan's promise journal by its own uid (a repeat is ignored, as the references); the target must be in the copy: the plan itself,
    // a stage or a question by their server uid. The row's authorship is kept as it was recorded on the server
    for (const r of x.promises ?? []) {
        const here = r.target_type === "plan" ? r.target_uid.toLowerCase() === pu
            : r.target_type === "stage" ? !!db.prepare("select 1 from items where uid = ? and plan = ?").get(r.target_uid.toLowerCase(), name)
                : !!db.prepare("select 1 from questions where uid = ? and plan_uid = ?").get(r.target_uid.toLowerCase(), pu);
        if (!here) { skipped++; continue; }
        db.prepare("insert into promises (uid, target_type, target_uid, plan_uid, hours, due, due_tz, why, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing")
            .run(r.uid, r.target_type, r.target_uid.toLowerCase(), pu, r.hours ?? null, r.due ?? null, r.due_tz ?? null, r.why, r.recorded_at, r.actor_user_id ?? null, r.via ?? null, r.actor_agent ?? null);
    }
    // named snapshots of the plan by their own uid (a repeat is ignored, as the references); the structure and the rows are the stored JSON as is
    for (const sn of x.plan_snaps ?? []) {
        if (!isObj(sn) || !isStr(sn.uid) || !isStr(sn.name) || !isStr(sn.at) || !isStr(sn.structure) || !isStr(sn.rows) || !isStr(sn.recorded_at)) { skipped++; continue; }
        db.prepare("insert into plan_snaps (uid, plan_uid, name, at, why, structure, rows, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing")
            .run(sn.uid, pu, sn.name, sn.at, sn.why ?? null, sn.structure, sn.rows, sn.recorded_at, sn.actor_user_id ?? null, sn.via ?? null, sn.actor_agent ?? null);
    }
    const haveB = db.prepare("select 1 from baselines where plan_uid = ? and at = ? and why = ? and data = ?");
    const keys = new Map(p.items.map((i) => [i.key, i.uid?.toLowerCase()]).filter(([, u]) => u));
    for (const b of x.baselines ?? []) if (!haveB.get(pu, b.at, b.why, b.data)) insertBaseline(db, name, remapBaseline(b, new Map(), keys));
    const cur = reset ? CURSOR0 : mirrorCursor(planRow(s, name)), c = x.cursor;
    const next = Object.fromEntries(Object.keys(CURSOR0).map((k) => [k, Math.max(cur[k], Number.isSafeInteger(c[k]) ? c[k] : 0)]));
    db.prepare("update plans set mirror_cursor = ?, mirror_at = ?, mirror_lost_at = null where name = ?").run(JSON.stringify(next), new Date().toISOString(), name);
    return { added, skipped };
}
// the sync answer from the cursor; the server is behind the cursor (restored from a backup: the journal's max id is below the cursor): again from zero (uid prevents duplicates)
async function fetchFrom(fetchSync, cur) {
    const x = await fetchSync(cur);
    const behind = isObj(x?.max) && Object.keys(CURSOR0).some((k) => Number.isSafeInteger(x.max[k]) && x.max[k] < cur[k]);
    return behind ? { x: await fetchSync({ ...CURSOR0 }), reset: true } : { x, reset: false };
}
// apply the answer in one transaction; s.people after success
function applyNow(s, name, x, reset, before = () => {}) {
    let added = [];
    try {
        return tx(s.db, () => { before(); const r = applyMirror(s, name, x, { reset }); added = r.added; for (const k of added) s.people.add(k); return r; });
    } catch (e) { for (const k of added) s.people.delete(k); throw e; }
}
const definite = (e) => e instanceof PlanError && (e.status === 403 || e.status === 404);
// mirror: no row, it is created; a removed one (MIRROR_REMOVED) comes back and loads more by uid; one that lost access has access checked
// again, success clears the mark. A row with the same name that is not a mirror is refused (the name would be ambiguous); drafts (~) are not mirrored.
// fetchSync(cursor) → the sync answer (async); actor: { id, key } of the server account (GET /api/me)
export function mirrorPrecheck(s, name) {
    planName(name);
    if (name.includes("~")) fail("invalid", `${name}: a draft is not mirrored (${DRAFT_ONLY})`);
    const row = planRow(s, name);
    if (row?.mirror_of && !row.mirror_lost_at) fail("conflict", `${name} is already a mirror of ${row.mirror_of}`);
    if (row && !row.mirror_of && row.published_to !== MIRROR_REMOVED) fail("conflict", `plan ${name} exists in the local base${row.published_to ? ` (a published copy at ${row.published_to})` : ""}: a mirror with the same name is not created`);
    return row;
}
export async function createMirror(s, name0, url, fetchSync, actor = null) {
    let name = name0, row = mirrorPrecheck(s, name);
    if (row?.mirror_of && row.mirror_of !== url) fail("conflict", `${name} is a mirror of ${row.mirror_of}, but PLAN_URL is different`);
    const { x, reset } = await fetchFrom(fetchSync, mirrorCursor(row));
    // the address is a former name or uuid: the copy goes under the server's current name (the copy has no names of its own)
    if (!row && isObj(x?.plan) && typeof x.plan.name === "string" && x.plan.name !== name && PLAN_NAME_RE.test(x.plan.name)) { name = x.plan.name; row = mirrorPrecheck(s, name); if (row) fail("conflict", `${name0} on the server is ${name}: row ${name} already exists in the local base (a removed mirror: aiplan mirror ${name})`); }
    const r = applyNow(s, name, x, reset, () => {
        mirrorPrecheck(s, name); // a neighbour may have created the row between the request and the write
        const who = actor ? JSON.stringify({ id: actor.id == null ? null : String(actor.id), key: actor.key }) : null;
        if (row) s.db.prepare("update plans set mirror_of = ?, published_to = null, mirror_actor = coalesce(?, mirror_actor) where name = ?").run(url, who, name);
        else {
            // the mirror's uid is the server plan's uid (a server from before entity uids does not send it: fresh)
            const u = typeof x.plan.uid === "string" && UUID_RE.test(x.plan.uid) ? x.plan.uid.toLowerCase() : randomUUID();
            const other = s.db.prepare("select name from plans where uid = ?").get(u);
            if (other) fail("conflict", `plan ${u} already exists in the local base as ${other.name}: a mirror of the same plan is not created`);
            releaseSlug(s.db, "plan", "", name);
            s.db.prepare("insert into plans (name, title, goal, baseline, created_at, mirror_of, mirror_cursor, mirror_actor, uid) values (?, ?, null, null, ?, ?, ?, ?, ?)").run(name, String(x.plan.title), new Date().toISOString(), url, JSON.stringify(CURSOR0), who, u);
        }
    });
    const info = {};
    name = followServerName(s, name, x, url, info);
    const cnt = (t) => (t === "items" ? s.db.prepare("select count(*) n from items where plan = ? and removed_at is null").get(name).n : s.db.prepare(`select count(*) n from ${t} where plan_uid = ${PU}`).get(name).n);
    return { name, ...(info.renamed ? { renamed: info.renamed } : {}), revived: !!row && !row.mirror_of, restored: !!row?.mirror_lost_at, resynced: reset, skipped: r.skipped, items: cnt("items"), events: cnt("events"), logs: cnt("logs") };
}
// load more into a mirror. false: the server is unavailable (offline), the copy is untouched; true: the server answered: loaded, or (403/404) access lost:
// the mark mirror_lost_at, info.lost is the refusal text. info.skipped: records that did not get into the copy; info.resynced: loaded from zero.
// Other refusals go out
export async function refreshMirror(s, name, fetchSync, info = {}) {
    const row = planRow(s, name);
    if (!row?.mirror_of) fail("not_found", `${name} is not a mirror (aiplan mirror)`);
    let got;
    try { got = await fetchFrom(fetchSync, mirrorCursor(row)); } catch (e) {
        if (e instanceof PlanError && e.offline) return false;
        if (definite(e)) { markMirrorLost(s, name); info.lost = e.message; return true; }
        throw e;
    }
    const r = applyNow(s, name, got.x, got.reset);
    info.skipped = r.skipped; info.resynced = got.reset;
    followServerName(s, name, got.x, row.mirror_of, info);
    return true;
}
// the mirror's names are the server's names: into the directory (the place is the server address) go the plan, stages, tracks; a plan renamed on the server renames
// the copy (info.renamed), the former name is an alias in the directory; if the new one is taken by a local plan, the copy stays under the former one
// (info.renameBlocked). Returns the copy's name
function followServerName(s, name, x, url, info) {
    const p = x.plan, u = planUid(s.db, name);
    const to = typeof p.name === "string" && PLAN_NAME_RE.test(p.name) ? p.name : name;
    observeNames(s, url, [{ kind: "plan", slug: name, uid: u }]);
    observeNames(s, url, [{ kind: "plan", slug: to, uid: u }, ...p.items.map((i) => ({ kind: "item", slug: i.key, scope: u, uid: i.uid })), ...p.tracks.map((t) => ({ kind: "track", slug: t.key, scope: u, uid: t.uid }))]);
    if (to === name) return name;
    if (planRow(s, to)) { info.renameBlocked = to; return name; }
    renameRow(s, name, to, u, { alias: false });
    info.renamed = { from: name, to };
    return to;
}
export const markMirrorLost = (s, name) => s.db.prepare("update plans set mirror_lost_at = coalesce(mirror_lost_at, ?) where name = ? and mirror_of is not null").run(new Date().toISOString(), name);
// remove a mirror: journal rows are not deleted (triggers): the plan leaves the lists (published_to = MIRROR_REMOVED), the cursor stays
export function removeMirror(s, name) {
    const row = planRow(s, name);
    if (!row?.mirror_of) fail("not_found", `${name} is not a mirror (aiplan mirror lists them)`);
    s.db.prepare("update plans set mirror_of = null, published_to = ? where name = ?").run(MIRROR_REMOVED, name);
    return { name };
}
// fix the current forecast as the new baseline
function rebaselineTx(s, ctx, name, { why } = {}) {
    const { plan, events } = openPlan(s, ctx, "rebaseline", name);
    if (!why) fail("invalid", "rebaseline: --why is required (what was rebuilt and who agreed)");
    // the snapshot is by stage uids: renaming a stage does not lose the baseline
    const snap = Object.fromEntries(rowsOf(s, plan, events).filter(({ i, r }) => r && i.dur !== null).map(({ i, r }) => [i.uid, { start: iso(r.start), end: iso(r.end) }])); // parked and without an estimate: outside the snapshot
    const at = todayTz();
    insertBaseline(s.db, name, { at, why: String(why), data: JSON.stringify(snap), keymap: "uid" });
    return { name, at, items: Object.keys(snap).length };
}
// ── named snapshots (plan_snaps, 007): the plan as it is at a moment, under a name ────────────────────────────────────
// A snapshot fixes the structure (the export form: stage and track uids, so a rename is seen as a rename) and the rows (the "ls"
// answer keyed by stage uid) at one moment. The baseline stays as it is (slip is still counted from it), a snapshot moves nothing.
// The name is unique per plan forever: a removed or misnamed snapshot is superseded by a new name (the journal is append-only).
// Several plans in one call: one snapshot per plan with the same name and moment, all or nothing in one transaction.
// the two halves of a snapshot at a moment: the structure (exportPlan's structure part, no journals) and the rows keyed by stage uid.
// snapTake stores them, snapDiff compares them with "now" (the same way, without writing)
function snapParts(s, ctx, name) {
    const st = exportPlan(s, ctx, name, { structure: true });
    // cross-plan "waits" as they are: { plan_uid, item_uid, addr } — the target's plan and stage by uid, the address at the moment
    // (an unavailable target has no address any more: null). Only inside the snapshot: the export itself is not changed
    const cross = (i) => Object.entries(i.waits_uid ?? {}).filter(([w]) => isCross(w)).map(([w, u]) => ({ u, addr: w }))
        .concat((i.waits_unavailable ?? []).map((u) => ({ u, addr: null })));
    const us = [...new Set(st.items.flatMap(cross).map((x) => x.u))];
    const pu = new Map(us.length ? s.db.prepare(`select i.uid u, p.uid pu from items i join plans p on p.name = i.plan where i.uid in (${us.map(() => "?").join(", ")})`).all(...us).map((r) => [r.u, r.pu]) : []);
    for (const i of st.items) {
        // an unavailable target's plan is not named (neither its address nor its uid: the taker does not see that plan)
        const wx = cross(i).map((x) => ({ plan_uid: x.addr === null ? null : pu.get(x.u) ?? null, item_uid: x.u, addr: x.addr }));
        if (wx.length) i.waits_x = wx;
    }
    return { structure: st, rows: Object.fromEntries(rows(s, ctx, name).rows.map((r) => [r.uid, r])) };
}
// a stored structure as the reader ctx may see it: a cross-plan wait into a plan the reader does not see loses its address and plan
// (it becomes waits_unavailable, as in export), the same rule as for the plan itself — the snapshot was taken with the taker's eyes
function snapSeen(s, ctx, st) {
    const seen = new Set(planNames(s, ctx)), hid = (w) => isCross(w) && !seen.has(splitAddr(w)[0]);
    for (const i of st.items ?? []) {
        const gone = (i.waits ?? []).filter(hid);
        if (!gone.length && !(i.waits_x ?? []).some((x) => x.addr && hid(x.addr))) continue;
        const na = new Set(i.waits_unavailable ?? []);
        for (const w of gone) { if (i.waits_uid?.[w]) na.add(i.waits_uid[w]); if (i.waits_uid) delete i.waits_uid[w]; }
        i.waits = i.waits.filter((w) => !hid(w));
        if (na.size) i.waits_unavailable = [...na];
        if (i.waits_x) i.waits_x = i.waits_x.map((x) => x.addr && hid(x.addr) ? { plan_uid: null, item_uid: x.item_uid, addr: null } : x);
    }
    return st;
}
// take: the right as rebaseline (openPlan "rebaseline"): the plan owner, a co-owner or a PM in its space; a closed plan and a mirror
// are refused as for it. The name: 1–80 characters, no control characters. A name already used for any of the plans — conflict
// naming that plan, and nothing is written (one transaction for all the plans)
function snapTakeTx(s, ctx, plans, name, { why } = {}) {
    if (!Array.isArray(plans)) fail("invalid", "snap: plans is a list of plan names");
    if (typeof name !== "string" || !name.length || [...name].length > 80 || /[\p{Cc}]/u.test(name)) fail("invalid", "snap: the name is 1–80 characters, without control characters");
    if (name === "now") fail("invalid", 'snap: "now" is reserved (snap diff … now is the current state)');
    plans = [...new Set(plans)];   // a plan named twice is one snapshot
    const at = new Date().toISOString(), a = authorOf(ctx), out = [];
    for (const planName of plans) {
        const { plan } = openPlan(s, ctx, "rebaseline", planName);
        if (s.db.prepare("select 1 from plan_snaps where plan_uid = ? and name = ?").get(plan.uid, name)) fail("conflict", `snap: the name "${name}" is already taken in plan ${planName}`);
        const { structure, rows } = snapParts(s, ctx, planName);
        const uid = randomUUID();
        s.db.prepare("insert into plan_snaps (uid, plan_uid, name, at, why, structure, rows, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .run(uid, plan.uid, name, at, why == null ? null : String(why), JSON.stringify(structure), JSON.stringify(rows), nowIso(), a.actor, a.via ?? null, a.agent);
        out.push({ plan: planName, name, at, uid, items: Object.keys(rows).length });
    }
    return out;
}
// the plan's snapshots by the moment: { name, at, why, author, items } (items — the stages in the snapshot). A closed plan's snapshots stay readable
export function snapList(s, ctx, plan) {
    openPlan(s, ctx, "show", plan);
    const A = authors(s);
    return s.db.prepare("select name, at, why, rows, actor_user_id, via, actor_agent from plan_snaps where plan_uid = ? order by at, id").all(planUid(s.db, plan))
        .map((r) => ({ name: r.name, at: r.at, why: r.why, author: A.of(r), items: Object.keys(JSON.parse(r.rows)).length }));
}
// one snapshot: the structure and the rows as they were taken; an unknown name — not_found. A closed plan's snapshots stay readable
export function snapShow(s, ctx, plan, name) {
    openPlan(s, ctx, "show", plan);
    const r = s.db.prepare("select name, at, why, structure, rows from plan_snaps where plan_uid = ? and name = ?").get(planUid(s.db, plan), name);
    if (!r) fail("not_found", `snap: no snapshot "${name}" in plan ${plan}`);
    return { name: r.name, at: r.at, why: r.why, structure: snapSeen(s, ctx, JSON.parse(r.structure)), rows: JSON.parse(r.rows) };
}
// the difference of two moments of the plan: a snapshot against another one or against now (b defaults to "now" — the current
// structure and rows, built as in snapTake, without writing). Stages are matched by uid; the "waits" are compared by the target's
// uid (the address at the moment is not content, as in apply; a cross-plan target by its item_uid); moved — the shift of start
// and end in working days (the difference as the slip from the baseline); status — planned → done …
export function snapDiff(s, ctx, plan, a, b = "now") {
    openPlan(s, ctx, "show", plan);
    if (typeof a !== "string" || !a) fail("invalid", "snap diff: the first snapshot name (a) is required");
    b ??= "now";
    if (typeof b !== "string" || !b) fail("invalid", "snap diff: the second moment (b) is a snapshot name or now");
    const pu = planUid(s.db, plan);
    const one = (x) => {
        const r = s.db.prepare("select structure, rows from plan_snaps where plan_uid = ? and name = ?").get(pu, x);
        if (!r) fail("not_found", `snap: no snapshot "${x}" in plan ${plan}`);
        return { structure: snapSeen(s, ctx, JSON.parse(r.structure)), rows: JSON.parse(r.rows) };
    };
    const A = one(a), B = b === "now" ? snapParts(s, ctx, plan) : one(b);
    const ia = new Map(A.structure.items.map((i) => [i.uid, i])), ib = new Map(B.structure.items.map((i) => [i.uid, i]));
    const added = B.structure.items.filter((i) => !ia.has(i.uid)).map((i) => i.key);
    const removed = A.structure.items.filter((i) => !ib.has(i.uid)).map((i) => i.key);
    const renamed = [], changed = [], moved = [], status = [];
    const { workBetween } = calendar(s);
    // the shift of one date to another in working days (the common calendar, as the slip from the baseline): 0 when equal
    const shift = (x, y) => (y > x ? workBetween(d(x), d(y)) - 1 : y < x ? -(workBetween(d(y), d(x)) - 1) : 0);
    // the "waits" as a set of target uids: an own-plan one by the target's uid too (a rename of the target is not a change of the dependency)
    const wset = (i) => [...new Set([...Object.values(i.waits_uid ?? {}), ...(i.waits_unavailable ?? [])])].sort();
    for (const [u, x] of ia) {
        const y = ib.get(u);
        if (!y) continue;
        const key = y.key; // the current address (a renamed stage under its new key)
        if (x.key !== y.key) renamed.push({ from: x.key, to: y.key });
        for (const f of ["dur", "who", "track"]) if ((x[f] ?? null) !== (y[f] ?? null)) changed.push({ key, field: f, from: x[f] ?? null, to: y[f] ?? null });
        const wx = wset(x), wy = wset(y);
        if (wx.join() !== wy.join()) changed.push({ key, field: "waits", from: x.waits ?? [], to: y.waits ?? [] });
        for (const f of ["after", "title"]) if ((x[f] ?? null) !== (y[f] ?? null)) changed.push({ key, field: f, from: x[f] ?? null, to: y[f] ?? null });
        const rx = A.rows[u], ry = B.rows[u];
        if (!rx || !ry) continue;
        const ms = rx.start && ry.start ? shift(rx.start, ry.start) : 0, me = rx.end && ry.end ? shift(rx.end, ry.end) : 0;
        if (ms || me) moved.push({ key, start: ms, end: me });
        if (rx.status !== ry.status) status.push({ key, from: rx.status, to: ry.status });
    }
    return { plan, a, b, added, removed, renamed, changed, moved, status };
}
// the plan's named snapshots for export and sync: { uid, name, at, why, structure, rows, recorded_at, actor_user_id, via, actor_agent }
// (structure and rows — the stored JSON), in the order they were taken. after — the cursor (id), export passes 0 (all).
// The structure as the reader ctx may see it (snapSeen): a cross-plan wait into a plan the reader does not see goes out without its address
function exportSnaps(s, ctx, name, after = 0) {
    return s.db.prepare(`select uid, name, at, why, structure, rows, recorded_at, actor_user_id, via, actor_agent from plan_snaps
        where plan_uid = (select uid from plans where name = ?) and id > ? order by id`).all(name, after)
        .map((r) => ({ ...r, structure: JSON.stringify(snapSeen(s, ctx, JSON.parse(r.structure))) }));
}
// the plan's snapshot cursor (sync's max/cursor y): the id of the last snapshot of the plan
const snapsMax = (db, name) => db.prepare("select coalesce(max(id), 0) m from plan_snaps where plan_uid = (select uid from plans where name = ?)").get(name).m;
// full rebuild: the structure from structure, the journal is untouched; a missing stage with events is dropped (drop), without events it is removed
// (the removed_at mark: the journal and baseline snapshots refer to it). A stage and a track are matched by uid (of this plan), without it by key;
// another key with the same uid is a rename (renamed: [{ from, to }]), not "remove + add".
// dry: only the difference (the right is read: a draft's difference by a non-owner of the source is shown to the owner). A refusal carries the difference in detail
function applyStructureTx(s, ctx, name, { structure: src, why, dry = true } = {}) {
    const { plan, events } = openPlan(s, ctx, "apply", name, { auth: dry ? "export" : "apply" });
    structureShape(src, { tracksRequired: false });
    src = normMilestone(src);   // milestone: goal is the former name, both are accepted on input (written to both columns)
    // agents: a short name is the account's agent (created only on write), a full key is an existing agent
    const known = new Set([plan.agent, ...plan.tracks.map((t) => t.agent), ...plan.items.map((i) => i.agent)].filter(Boolean));
    src = resolveRefs(s, agentsIn(s, ctx, src, { create: !dry, strict: true, known }), plan);
    const matched = matchByUid(plan.items, src.items);
    const tracks = src.tracks ? matchByUid(plan.tracks, src.tracks) : plan.tracks;
    const byUid = new Map(plan.items.map((i) => [i.uid, i])), tByUid = new Map(plan.tracks.map((t) => [t.uid, t]));
    // former key → new one for matched ones: the journal, "waits" of dropped ones and the milestone live by former keys
    const ren = new Map(matched.filter((i) => i.uid).map((i) => [byUid.get(i.uid).key, i.key]));
    const tren = new Map(tracks.filter((t) => t.uid && tByUid.has(t.uid)).map((t) => [tByUid.get(t.uid).key, t.key]));
    // a structure reference to the former key of a renamed stage (no stage under that key in the input) goes to the new one: a rename by editing
    // one key in the file
    const inKeys = new Set(matched.map((i) => i.key)), inTracks = new Set(tracks.map((t) => t.key));
    const items0 = matched.map((i) => ({ ...i, ...(i.waits ? { waits: i.waits.map((w) => (inKeys.has(w) ? w : ren.get(w) ?? w)) } : {}), track: inTracks.has(i.track) ? i.track : tren.get(i.track) ?? i.track }));
    // cross-plan targets: former links (by stage uid) as they are, new ones checked for visibility and availability (crossWrite)
    const cw = crossWrite(s, ctx, name, planRow(s, name), items0, byUid);
    const items = cw.items;
    if (src.goal && !inKeys.has(src.goal) && ren.has(src.goal)) src = { ...src, goal: ren.get(src.goal), milestone: ren.get(src.goal) };
    const kept = new Set(items.map((i) => i.uid).filter(Boolean));
    const nextGoal = src.goal ?? (plan.goal && (ren.get(plan.goal) ?? plan.goal));
    const next = { ...plan, title: src.title ?? plan.title, goal: nextGoal, milestone: nextGoal, tracks, items };
    const want = new Set(items.map((i) => i.key));
    // a "parked" record, a question, "remaining" and a pilot are a journal too: such a stage is dropped, not removed
    const npKeys = s.db.prepare(`select distinct i.key from items i where i.plan = ? and i.removed_at is null and (exists (select 1 from item_now x where x.item_uid = i.uid) or exists (select 1 from pilots x where x.item_uid = i.uid))`).all(name).map((r) => r.key);
    const withEv = new Set([...events.map((e) => e.key), ...parkKeys(s.db, name), ...questionKeys(s.db, name), ...npKeys]);
    const gone = plan.items.filter((i) => !kept.has(i.uid)).map((i) => i.key);
    const toDrop = gone.filter((k) => withEv.has(k)), toRm = gone.filter((k) => !withEv.has(k));
    // dropping a stage with an open pilot is refused (as drop): the pilot would stay open on a dropped stage, invisible in "Hanging"
    const pk0 = pilotsByKey(s.db, name), pOpen = toDrop.filter((k) => pk0.get(k)?.open.length);
    if (pOpen.length) fail("conflict", `apply: dropping stages with an open pilot: ${pOpen.map((k) => `${name}/${k} (${pk0.get(k).open.map((x) => x.id).join(", ")})`).join(", ")}: set the outcome first (aiplan pilot-close … --rollback --why "…")`);
    const added = items.filter((i) => !i.uid).map((i) => i.key);
    const renamed = items.filter((i) => i.uid && byUid.get(i.uid).key !== i.key).map((i) => ({ from: byUid.get(i.uid).key, to: i.key }));
    const renamedTracks = tracks.filter((t) => t.uid && tByUid.has(t.uid) && tByUid.get(t.uid).key !== t.key).map((t) => ({ from: tByUid.get(t.uid).key, to: t.key }));
    // cross-plan targets as a set of uids (available and unavailable): the target's address (former key, plan name) is not content
    const xw = (i) => [...Object.values(i.waitsX ?? {}), ...(i.waitsNA ?? []).map((y) => y.uid)].sort();
    const norm = (i, track = i.track, xs = xw(i)) => JSON.stringify({ track, title: i.title, dur: i.dur, after: i.after, waits: (i.waits ?? []).filter((w) => !isCross(w)), xw: xs, who: i.who, agent: i.agent, note: i.note, unplanned: i.unplanned ?? undefined, from: typeof i.unplanned === "string" ? i.unplanned_from ?? undefined : undefined, rollout: i.rollout_target != null ? [i.rollout_target, i.rollout_unit ?? null] : undefined });
    // changed: by content (the key is not content; "waits" references and the track are in new addresses)
    const changed = items.filter((i) => i.uid && norm({ ...byUid.get(i.uid), waits: byUid.get(i.uid).waits?.map((w) => ren.get(w) ?? w) }, tren.get(byUid.get(i.uid).track) ?? byUid.get(i.uid).track, xw(byUid.get(i.uid))) !== norm(i)).map((i) => i.key);
    const st0 = fold(plan, events);
    const dropEvs = toDrop.filter((k) => !st0.get(k).dropped).map((k) => ({ at: todayTz(), key: k, item_uid: plan.items.find((i) => i.key === k).uid, ev: "drop", why: String(why ?? "plan rebuild") }));
    // dropped stages stay in the structure (the journal refers to them), the drop event removes them from the calculation
    const keep = toDrop.map((k) => { const i = plan.items.find((x) => x.key === k); return carry({ ...i, track: tren.get(i.track) ?? i.track, waits: i.waits?.map((w) => ren.get(w) ?? w).filter((w) => isCross(w) || want.has(w) || toDrop.includes(w)) }, i); });
    const lostTracks = [...new Set(keep.map((i) => i.track))].filter((k) => !next.tracks.some((x) => x.key === k)).map((k) => plan.tracks.find((x) => x.key === k));
    next.tracks = [...next.tracks, ...lostTracks];
    const merged = { ...next, items: [...next.items, ...keep] };
    const errs = [...check(s, merged, [...events.map((e) => ({ ...e, key: ren.get(e.key) ?? e.key })), ...dropEvs]), ...cw.errs];
    // manual stage order (sort) is the items order: if it changed for remaining ones, reordered (rows follow it and the rule "input above the waiting one")
    const ord0 = plan.items.filter((i) => kept.has(i.uid)).map((i) => i.uid), ord1 = items.filter((i) => i.uid && byUid.has(i.uid)).map((i) => i.uid);
    const reordered = ord0.join() !== ord1.join();
    const diff = { added, changed, toDrop, toRm, renamed, renamedTracks, ...(reordered ? { reordered } : {}) };
    if (errs.length) fail("invalid", `not applied:\n  ${errs.join("\n  ")}`, { detail: diff });
    crossCycle(s, ctx, name, merged.items);
    if (toDrop.length && !why) fail("invalid", "apply: dropping stages with events: --why is required", { detail: diff });
    if (dry) return { ...diff, applied: false };
    // a dependency on a parked stage was removed: stages back in dates get a baseline from this day (rebaseAfterUnpark)
    const before = hasParks(s.db, name) || plan.items.some((i) => i.waits?.some(isCross)) ? unscheduledUids(s, plan, events) : null;
    tx(s.db, () => {
        // goal and milestone are one milestone, written to both columns (old code reads goal)
        s.db.prepare("update plans set title = ?, goal = ?, milestone = ?, note = ? where name = ?").run(next.title, next.goal ?? null, next.milestone ?? null, src.note ?? plan.note ?? null, name);
        // the plan's agent only if it is in the input (to clear: set-plan --agent -)
        if (src.agent !== undefined) s.db.prepare("update plans set agent = ?, agent_uid = ? where name = ?").run(...agentCols(s.db, src.agent), name);
        writeStructure(s.db, name, next.tracks, merged.items, { mergeMr: true });
        for (const e of dropEvs) insertEvent(s.db, ctx, name, e);
        if (before?.size) rebaseAfterUnpark(s, name, before, { full: false, why: `apply: stages back in dates${why ? ` — ${why}` : ""}` });
    });
    return { ...diff, applied: true };
}
// match incoming entities (stages or tracks) with existing ones: by uid, then by key (if the existing one is still free);
// a matched one gets the existing uid, a new one has no uid
function matchByUid(have, want) {
    const byUid = new Map(have.map((x) => [x.uid, x]));
    const taken = new Set(want.map((w) => w.uid?.toLowerCase()).filter((u) => byUid.has(u))), used = new Set();
    const out = [];
    for (const w of want) {
        const u = w.uid?.toLowerCase();
        // uid repeated in the input: the second one as new (a repeated key, if any, is reported by check)
        if (u && byUid.has(u) && !used.has(u)) { used.add(u); out.push({ ...w, uid: u }); continue; }
        const k = have.find((x) => x.key === w.key && !taken.has(x.uid));
        if (k) { taken.add(k.uid); used.add(k.uid); out.push({ ...w, uid: k.uid }); continue; }
        const { uid, ...rest } = w;
        out.push(rest);
    }
    return out;
}
// write the plan structure: tracks and stages with uids of existing ones edit the row (key, fields, order), without uid they are new; live ones missing
// from the list are removed (a mark, the key is freed). Keys are uids during the write: a key swap (a ↔ b) does not hit the PK.
// newUids: new entities get their own uid (mirror: the server uid), otherwise a fresh one; mergeMr: the stage's MRs are added to the former ones
function writeStructure(db, name, tracks, items, { newUids = false, mergeMr = false, place = "local" } = {}) {
    const now = new Date().toISOString(), pu = planUid(db, name);
    const curT = new Map(db.prepare("select uid, key from tracks where plan = ? and removed_at is null").all(name).map((r) => [r.uid, r.key]));
    const curI = new Map(db.prepare("select uid, key from items where plan = ? and removed_at is null").all(name).map((r) => [r.uid, r.key]));
    const oldMr = new Map();
    for (const r of db.prepare("select i.uid, m.mr from item_mr m join items i on i.uid = m.item_uid and i.removed_at is null where i.plan = ?").all(name)) (oldMr.get(r.uid) ?? oldMr.set(r.uid, []).get(r.uid)).push(r.mr);
    for (const tb of ["waits", "item_mr"]) db.prepare(`delete from ${tb} where plan = ? or item_uid in (select uid from items where plan = ? and removed_at is null)`).run(name, name);
    for (const tb of ["items", "tracks"]) db.prepare(`update ${tb} set key = uid where plan = ? and removed_at is null`).run(name);
    const keptT = new Set(), keptI = new Set();
    tracks.forEach((t, n) => {
        const u = t.uid?.toLowerCase();
        if (u && curT.has(u)) {
            db.prepare("update tracks set key = ?, title = ?, color = ?, sort = ?, agent = ?, agent_uid = ? where uid = ?").run(t.key, t.title, colorOr(t.color, null), n + 1, ...agentCols(db, t.agent, t.agent_uid), u); keptT.add(u);
            if (curT.get(u) !== t.key) { releaseSlug(db, "track", pu, t.key); addAlias(db, "track", pu, curT.get(u), u, place); }
        }
        else insertTrack(db, name, t, n + 1, newUids ? {} : { uid: null });
    });
    items.forEach((i, n) => {
        const u = i.uid?.toLowerCase();
        const mr = mergeMr ? [...new Set([...(i.mr ?? []), ...(oldMr.get(u) ?? [])])] : i.mr ?? [];
        if (u && curI.has(u)) {
            db.prepare("update items set key = ?, track = ?, title = ?, dur = ?, after = ?, note = ?, who = ?, sort = ?, track_uid = ?, who_uid = ?, unplanned = ?, unplanned_why = ?, unplanned_from = ?, no_est = ?, agent = ?, agent_uid = ?, rollout_target = ?, rollout_unit = ?, check_kind = ?, checker = ?, checker_uid = ?, check_set_at = ? where uid = ?")
                .run(i.key, i.track, i.title, durCol(i), i.after ?? null, i.note ?? null, i.who ?? null, n + 1, trackUid(db, name, i.track), personUid(db, i.who), ...unplannedCols(i), noEstCol(i), ...agentCols(db, i.agent, i.agent_uid), ...rolloutCols(i), ...checkCols(db, u, i, true), u);
            // the key changed with the same uid: a rename: the former key becomes an alias
            if (curI.get(u) !== i.key) { releaseSlug(db, "item", pu, i.key); addAlias(db, "item", pu, curI.get(u), u, place); }
            for (const m of mr) insertMr(db, u, m);
            keptI.add(u);
        // a new stage of one's own rebuild: the creation time (the mirror carries the server's stages: when they were created is unknown)
        } else insertItem(db, name, { ...i, mr }, newUids ? { sort: n + 1 } : { uid: null, sort: n + 1, created: now });
    });
    // "waits" when all stages of the plan are under new keys: the link is by the target's uid
    linkAllWaits(db, name, items);
    for (const [u, k] of curT) if (!keptT.has(u)) db.prepare("update tracks set removed_at = ?, removed_key = ? where uid = ?").run(now, k, u);
    for (const [u, k] of curI) if (!keptI.has(u)) db.prepare("update items set removed_at = ?, removed_key = ? where uid = ?").run(now, k, u);
    deriveRemovedTracks(db, name);
    deriveTargetsOf(db, name);
}
// track: exists, rename/recolor; missing, add (a title is required). mode: upsert (CLI) · create: exists → conflict ·
// update: missing → not_found
function upsertTrackTx(s, ctx, name, { key, title, color, agent } = {}, mode = "upsert") {
    const { plan } = openPlan(s, ctx, "track", name);
    if (!key || (!title && !color && agent === undefined)) fail("invalid", 'track <key> "<title>" [--color #hex] [--agent <name>|-] · track <key> --rm');
    needColor(color);
    // editing by address (REST PATCH) also by a former key or uuid; upsert (CLI) with a former key creates a new track
    if (mode === "update") key = resolveTrack(s, plan, key) ?? key;
    const exists = plan.tracks.some((x) => x.key === key);
    if (exists && mode === "create") fail("conflict", `track ${key} already exists`);
    if (!exists && mode === "update") fail("not_found", `no track ${key}`);
    // the track's agent: a name or key (agentRef), null clears it (the plan's applies)
    const a = agent == null ? null : agentRef(s, ctx, agent), ag = agent === undefined ? {} : { agent: a?.key ?? null };
    if (exists) {
        s.db.prepare("update tracks set title = coalesce(?, title), color = coalesce(?, color) where plan = ? and key = ?").run(title ?? null, color ?? null, name, key);
        if (agent !== undefined) s.db.prepare("update tracks set agent = ?, agent_uid = ? where plan = ? and key = ? and removed_at is null").run(a?.key ?? null, a?.uid ?? null, name, key);
        return { key, created: false, ...ag };
    }
    if (!title) fail("invalid", `no track ${key}: a new one needs a title`);
    notUuid("track", key);
    const n = s.db.prepare("select coalesce(max(sort), 0) + 1 n from tracks where plan = ?").get(name).n;
    insertTrack(s.db, name, { key, title, color, agent: a?.key, agent_uid: a?.uid }, n, { uid: null });
    return { key, created: true, ...ag };
}
// remove an empty track (the removed_at mark); removed: false means there was none
function removeTrackTx(s, ctx, name, key) {
    const { plan } = openPlan(s, ctx, "track", name);
    key = resolveTrack(s, plan, key) ?? key;
    const used = plan.items.filter((i) => i.track === key).map((i) => i.key);
    if (used.length) fail("conflict", `track --rm: track ${key} has stages ${used.join(", ")}: move them (set --track) or drop them`);
    // removal is a mark: the key is freed (key = uid), the former one is removed_key
    return { key, removed: !!s.db.prepare("update tracks set removed_at = ?, removed_key = key, key = uid where plan = ? and key = ? and removed_at is null").run(new Date().toISOString(), name, key).changes };
}
// item = { key, track, title, dur, note?, waits?, after?, mr?, who?, before?, after_item?, ref? }: before / after_item place it right before /
// after a stage of the same track (reorder), without them at the end of the plan; ref <kind>:<ext_id> creates the stage with an external
// reference (a retry of the same reference returns the existing stage, existed: true)
function addItemTx(s, ctx, name, item0) {
    const { before, after_item: afterItem, ref, hours, due, ...item0rest } = item0 ?? {};
    let item = item0 ? item0rest : item0;
    if (before != null && afterItem != null) fail("invalid", "add: --before or --after-item, not both");
    const { plan, events } = openPlan(s, ctx, "add", name);
    if (!item?.key || !item.track || !item.title || item.dur === undefined) fail("invalid", 'add <key> <track> "<title>" <dur|-> [--waits a,b] [--after D] [--mr repo!N]');
    if (item.dur === null && typeof item.unplanned !== "string") fail("invalid", `add: ${NO_EST_ONLY}`);
    // create with a reference: the reference is looked up before the key check — a retry returns the stage it already points at (existed: true),
    // even when the stage took the key (a removed stage stays referenced: it is returned with its removed state, never re-created)
    const rv = ref == null ? null : parseRef(ref, "add --ref");
    if (rv) { const hit = extRefRow(s.db, rv.kind, rv.ext_id); if (hit) return refCreateHit(s, ctx, hit, "stage", (t) => stageHit(s, t)); }
    if (plan.items.some((i) => i.key === item.key)) fail("conflict", `key ${item.key} already exists`);
    // the stage's agent: a name or key → a directory agent (a short name is created as the account's agent)
    if (item.agent != null) { const { agent_uid: _u, ...rest } = item; item = { ...rest, agent: agentRef(s, ctx, item.agent).key }; }
    const cw = crossWrite(s, ctx, name, planRow(s, name), [item]);
    item = cw.items[0];
    const errs = [...check(s, { ...plan, items: [...plan.items, item] }, events), ...cw.errs];
    if (errs.length) fail("invalid", `not added:\n  ${errs.join("\n  ")}`);
    crossCycle(s, ctx, name, [...plan.items, item]);
    unplannedOk("add", item);
    const ord = before != null || afterItem != null ? reorder("add", [...plan.items, item], item.key, { before: before != null ? orderKey(s, plan, before) : null, after: afterItem != null ? orderKey(s, plan, afterItem) : null }, DROPPED(fold(plan, events))) : null;
    // the promise at creation (--hours / --due, 009): a promise record with why "set at creation", in the same transaction
    const pv = creationPromise(hours, due, "add");
    tx(s.db, () => {
        const u = insertItem(s.db, name, item, { waits: true, created: new Date().toISOString() });
        // the reference is written with the stage in the same transaction (a unique violation aborts it, the caller retries once)
        if (rv) insertExtRef(s.db, rv.kind, rv.ext_id, "stage", u, authorOf(ctx));
        if (pv) insertPromise(s.db, { type: "stage", uid: u, pu: planUid(s.db, name), ...pv }, authorOf(ctx));
        if (ord) writeSort(s.db, ord.order.map((i) => (i === item ? { uid: u } : i)));
    });
    return { plan: name, ...item, ...placedOf(ord) };
}
// editing a stage. Only note is the description (describe); the rest (title dur track after waits who; null clears; mr adds) is set
function patchItemTx(s, ctx, name, key, fields0 = {}) {
    // before / after_item: manual order (reorder): place before / after a stage of the same track; the journal is untouched
    const { before, after_item: afterItem, ...fields } = fields0;
    if (before != null && afterItem != null) fail("invalid", "set: --before or --after-item, not both");
    const move = before != null || afterItem != null;
    const describe = !move && Object.keys(fields).length === 1 && "note" in fields;
    const { plan, events } = openPlan(s, ctx, describe ? "describe" : "set", name);
    const k = need(plan, key, s);
    if (describe) {
        // undefined: no text (CLI describe without text), null clears the description
        if (fields.note === undefined) fail("invalid", 'describe <key> "<stage description: what we do, why, what counts as done>"');
        same(s.db.prepare("update items set note = ? where uid = ? and key = ? and removed_at is null").run(fields.note, plan.items.find((i) => i.key === k).uid, k), `${name}/${k}`);
        return { key: k, note: fields.note };
    }
    const cur = plan.items.find((i) => i.key === k);
    const next = { ...cur };
    const opt = (f, v) => { if (v !== undefined) next[f] = v === null ? undefined : v; };
    // dur: null means without an estimate (not "clear"): only for an unplanned stage, after the mark (in this same edit or earlier)
    opt("title", fields.title); if (fields.dur !== undefined) next.dur = fields.dur; opt("track", fields.track); opt("after", fields.after); opt("waits", fields.waits);
    if (fields.mr?.length) next.mr = [...new Set([...(cur.mr ?? []), ...fields.mr])];
    opt("who", fields.who); opt("note", fields.note); opt("unplanned", fields.unplanned);
    // acceptance (010): how the result is confirmed (--check mr|protocol|schema|research|decision) and who accepts it (--checker <person>);
    // null clears, and a cleared check clears the checker with it (the moment of the setting goes with the field, checkCols)
    opt("check", fields.check); opt("checker", fields.checker);
    if (next.check == null) delete next.checker;
    // the stage's agent: a name or key (agentRef), null clears it (the track, plan, start applies)
    if (fields.agent !== undefined) opt("agent", fields.agent === null ? null : agentRef(s, ctx, fields.agent).key);
    if (fields.unplanned !== undefined || fields.unplanned_from !== undefined) { opt("unplanned_from", fields.unplanned_from); if (typeof next.unplanned !== "string") delete next.unplanned_from; unplannedOk("set", next); }
    // rollout target (since 2026-11-19, set --rollout N --unit "…" / --rollout -): the pair only together, a null pair is cleared
    if (fields.rollout_target !== undefined || fields.rollout_unit !== undefined) {
        const g = rolloutGoal(fields.rollout_target === undefined ? next.rollout_target ?? null : fields.rollout_target,
            fields.rollout_unit === undefined ? next.rollout_unit ?? null : fields.rollout_unit);
        if (g.rollout_target == null) { delete next.rollout_target; delete next.rollout_unit; } else { next.rollout_target = g.rollout_target; next.rollout_unit = g.rollout_unit; }
    }
    if (next.dur === null && typeof next.unplanned !== "string")
        fail("invalid", fields.dur === null ? `set --dur -: ${NO_EST_ONLY}` : `set: a stage without an estimate: the «unplanned» mark cannot be cleared until there is an estimate (first or together: --dur N)`);
    // cross-plan targets: former links without checks, unavailable ones stay (set --waits does not see or list them), new ones go through crossWrite
    const cw = fields.waits !== undefined ? crossWrite(s, ctx, name, planRow(s, name), [next], new Map([[cur.uid, cur]]), { keepNA: true }) : { items: [carry(next, cur)], errs: [] };
    const nx = cw.items[0];
    if (cw.errs.length) fail("invalid", `not changed:\n  ${cw.errs.join("\n  ")}`);
    const same0 = JSON.stringify(nx) === JSON.stringify(cur) && JSON.stringify(nx.waitsX ?? {}) === JSON.stringify(cur.waitsX ?? {});
    if (same0 && !move) fail("invalid", "set: nothing to change (--title --dur --track --after --waits --mr --who --checker --check --agent --unplanned --planned --rollout --before --after-item)");
    const errs = [...check(s, { ...plan, items: plan.items.map((i) => (i.key === k ? nx : i)) }, events), ...cw.errs];
    if (errs.length) fail("invalid", `not changed:\n  ${errs.join("\n  ")}`);
    crossCycle(s, ctx, name, plan.items.map((i) => (i.key === k ? nx : i)));
    // the order is by the already changed stage (new track, new "waits"); the neighbour's key is an address (alias, uuid) of this plan
    const ord = move ? reorder("set", plan.items.map((i) => (i.key === k ? nx : i)), k, { before: before != null ? orderKey(s, plan, before) : null, after: afterItem != null ? orderKey(s, plan, afterItem) : null }, DROPPED(fold(plan, events))) : null;
    if (same0) {
        tx(s.db, () => writeSort(s.db, ord.order));
        return { ...nx, ...placedOf(ord) };
    }
    const before0 = hasParks(s.db, name) || cur.waits?.some(isCross) ? unscheduledUids(s, plan, events) : null; // a removed dependency on a parked stage: a baseline for those back in dates
    tx(s.db, () => {
        // by the uid taken at read: a stage renamed between the read and the write is refused, not a silent 0 rows
        same(s.db.prepare("update items set title = ?, dur = ?, track = ?, after = ?, who = ?, note = ?, track_uid = ?, who_uid = ?, unplanned = ?, unplanned_why = ?, unplanned_from = ?, no_est = ?, agent = ?, agent_uid = ?, rollout_target = ?, rollout_unit = ?, check_kind = ?, checker = ?, checker_uid = ?, check_set_at = ? where uid = ? and key = ? and removed_at is null")
            .run(next.title, durCol(next), next.track, next.after ?? null, next.who ?? null, next.note ?? null, trackUid(s.db, name, next.track), personUid(s.db, next.who), ...unplannedCols(next), noEstCol(next), ...agentCols(s.db, next.agent), ...rolloutCols(next), ...checkCols(s.db, cur.uid, next), cur.uid, k), `${name}/${k}`);
        linkWaits(s.db, name, k, nx.waits, crossOf(nx));
        for (const m of next.mr ?? []) insertMr(s.db, cur.uid, m, { ignore: true });
        if (before0?.size) rebaseAfterUnpark(s, name, before0, { full: false, why: `set ${k}: stages back in dates` });
        if (ord) writeSort(s.db, ord.order);
    });
    return { ...nx, ...placedOf(ord) };
}
// remove a stage without events (a typo); with events, addEvent drop
function removeItemTx(s, ctx, name, key) {
    const { plan, events } = openPlan(s, ctx, "rm", name);
    const k = need(plan, key, s);
    if (events.some((e) => e.key === k)) fail("conflict", `rm: ${k} has events: drop it with drop --why`);
    if (parkKeys(s.db, name).includes(k)) fail("conflict", `rm: ${k} has «parked» records: drop it with drop --why`);
    if (questionKeys(s.db, name).includes(k)) fail("conflict", `rm: ${k} has a question: drop it with drop --why`);
    if (s.db.prepare("select 1 from item_now where item_uid = ?").get(plan.items.find((i) => i.key === k).uid)) fail("conflict", `rm: ${k} has «remaining» records: drop it with drop --why`);
    if (s.db.prepare("select 1 from pilots where item_uid = ?").get(plan.items.find((i) => i.key === k).uid)) fail("conflict", `rm: ${k} has a pilot: drop it with drop --why`);
    const users = plan.items.filter((i) => i.waits?.includes(k)).map((i) => i.key);
    if (users.length) fail("conflict", `rm: ${users.join(", ")} wait for ${k}`);
    if (plan.goal === k) fail("conflict", `rm: ${k} is the plan's milestone`);
    // removal is a mark (log entries and baseline snapshots refer to the stage): the key is freed, a stage that takes it will be a new entity
    tx(s.db, () => {
        const u = plan.items.find((i) => i.key === k).uid;
        for (const tb of ["waits", "item_mr"]) s.db.prepare(`delete from ${tb} where item_uid = ? or (item_uid is null and plan = ? and key = ?)`).run(u, name, k);
        same(s.db.prepare("update items set removed_at = ?, removed_key = key, key = uid where uid = ? and key = ? and removed_at is null").run(new Date().toISOString(), plan.items.find((i) => i.key === k).uid, k), `${name}/${k}`);
        // cross-plan links to the stage (from other plans): the derived address of a dropped target <plan>/<uid>: the key is free for a new stage
        deriveTargetsOf(s.db, name);
    });
    return { key: k };
}
// a journal event: start · review · wait · mr · deployed · done · shift · drop; written only if the plan passes check after it
// requirements for an event by kind are the same for writing an event, import and publish (reconciliation on the server); plan: check that the stage exists
export function eventShape(plan, e) {
    const r = eventShape0(plan, e);
    // basis (011): the confirmation the entry stands on, an optional string 1…BASIS_MAX for any kind of event
    if (e.basis == null) return r;
    if (typeof e.basis !== "string" || !e.basis.trim() || e.basis.trim().length > BASIS_MAX) fail("invalid", `${e.ev}: --basis is a non-empty string of at most ${BASIS_MAX} characters (a link or an id of the confirmation)`);
    return { ...r, basis: e.basis.trim() };
}
export const BASIS_MAX = 500;
function eventShape0(plan, e) {
    if (!isObj(e) || !EVENTS.has(e.ev)) fail("invalid", `event is { key, ev ∈ ${[...EVENTS].join("|")} }`);
    const { key, ev, why, effect, mr, days, cost } = e;
    if (plan && !plan.items.some((i) => i.key === key)) fail("invalid", `event ${ev}: no stage ${key}`);
    // cost only for a hitch
    if (cost != null && ev !== "hitch") fail("invalid", `${ev}: --cost is only for hitch`);
    switch (ev) {
        case "start": case "deployed": return { key, ev };
        case "drop": if (!why) fail("invalid", "drop: --why is required"); return { key, ev, why };
        case "wait": if (!why) fail("invalid", "wait: --why is required (what we wait for)"); return { key, ev, why };
        case "review": if (!why) fail("invalid", "review: --why is required"); return { key, ev, why };
        case "mr": if (!/^[\w-]+![0-9]+$/.test(mr ?? "")) fail("invalid", "mr: <repo!N> is required"); return { key, ev, mr };
        case "done": if (!effect) fail("invalid", "done: --effect is required (the measured effect)"); return { key, ev, effect, ...(mr ? { mr } : {}) };
        // acceptance (010): accept carries the evidence in --effect (required, 1–2000) and an optional --why; reject requires --why (what is not right)
        case "accept":
            if (!effect) fail("invalid", "accept: --effect is required (the evidence: the link, the protocol, the decision)");
            if (String(effect).length > EVIDENCE_MAX) fail("invalid", `accept: --effect is no longer than ${EVIDENCE_MAX} characters`);
            return { key, ev, effect, ...(why ? { why } : {}) };
        case "reject": if (!why) fail("invalid", "reject: --why is required (what is not accepted)"); return { key, ev, why };
        // hitch: what got in the way (required) and the cost in working days (optional); does not change the stage status
        case "hitch":
            if (!why) fail("invalid", 'hitch: text is required: what got in the way (aiplan hitch <key> "…" [--cost 0.5d])');
            if (cost != null && !costOk(cost)) fail("invalid", `hitch: --cost is working days, > 0 and ≤ ${HITCH_COST_MAX} (0.5d, 1, 1.5)`);
            return { key, ev, why, ...(cost != null ? { cost } : {}) };
        case "shift": {
            const n = Number(days);
            if (!Number.isInteger(n) || !n) fail("invalid", "shift: ±N working days is required");
            if (!why) fail("invalid", "shift: --why is required");
            return { key, ev, days: n, why };
        }
    }
    return fail("invalid", `unknown event ${ev}`);
}
// the right to accept or reject a report (010, design "Rights"): the stage's checker by account (a bot whose lead is the checker too), without
// a checker the plan owner and co-owners, an admin always. Never the stage's assignee, nor an agent whose owner is the assignee. The local mode
// (ctx.actor null: the owner of the base) is allowed, as everywhere else
function acceptRight(s, ctx, plan, it, cmd) {
    const a = ctx.actor;
    if (!a) return;
    const no = (why) => fail("forbidden", `no rights: ${cmd} of ${plan.name}/${it.key} is ${why}`, { authz: true });
    const acc = (key) => (key ? pplByKey(s.db).get(key)?.account_id ?? null : null);
    const id = String(a.id);
    if (it.who && acc(it.who) === id) no("for the checker, not for the stage's assignee");
    const agOwner = ctx.agent ? s.db.prepare("select owner_key from people where key = ?").get(ctx.agent)?.owner_key ?? null : null;
    if (agOwner && it.who && agOwner === it.who) no(`for the checker, not for an agent of the stage's assignee (${ctx.agent})`);
    if (isAdmin(a)) return;
    const ck = acc(it.checker);
    if (ck != null) {
        const lead = a.bot && a.lead?.id != null ? String(a.lead.id) : null;
        if (id === ck || lead === ck) return;
        no(`for its checker (${it.checker}), not for a stranger`);
    }
    if (isPlanOwner(planRow(s, plan.name), a)) return; // the plan row (owner, co-owners): openPlan's plan carries no owner, and isPlanOwner lets everyone into an ownerless plan
    no("for its checker or the plan owner");
}
function addEventTx(s, ctx, name, key, { ev, why, effect, mr, days, cost, at, take, due, basis } = {}) {
    if (!EVENTS.has(ev)) fail("bad_request", `unknown event ${String(ev).slice(0, 40)} (${[...EVENTS].join("|")})`);
    // review (an event before questions existed) is compatible: a question to this stage, the text is why; the review event is no longer written
    if (ev === "review") {
        if (!why) fail("invalid", "review: --why is required");
        if (effect != null || mr != null || days != null || cost != null || basis != null) fail("invalid", "review: only --why and --due (a question to the stage)");
        const r = askTx(s, ctx, name, { text: why, items: [key], at, due }, { cmd: "review" });
        return { plan: name, key: r.items[0], ev: "review", at: r.at, question: r.id, to: r.to };
    }
    const { plan, events } = openPlan(s, ctx, ev, name);
    const e = eventShape(null, { key: need(plan, key, s), ev, why, effect, mr, days, cost, basis });
    if (ev === "shift" && plan.items.find((i) => i.key === e.key)?.dur === null) fail("invalid", "shift: a stage without an estimate has nothing to shift: its measure is the fact; to set an estimate: set --dur N");
    // acceptance (010): the stage must name a check and be reported (a done at or after the moment the check was set); the right goes by the
    // stage — its checker, else the plan owner — and never by its assignee (design "Rights")
    if (ev === "accept" || ev === "reject") {
        const it = plan.items.find((i) => i.key === e.key);
        if (!it?.check) fail("conflict", `${ev}: ${name}/${e.key} does not name a check (set it first: aiplan set ${e.key} --check mr|protocol|schema|research|decision)`);
        acceptRight(s, ctx, plan, it, ev);
        const x = fold(plan, events).get(e.key);
        if (x?.status !== "reported") fail("conflict", `${ev}: ${name}/${e.key} is not reported (now: ${x?.status ?? "no events"}) — ${ev === "accept" ? "accept closes a report" : "reject sends a report back to work"}, the stage's done comes first`);
    }
    // a stage with an open pilot is not closed: the pilot's outcome comes first (accepted → done with an effect)
    // dropping too: the pilot would stay open on a dropped stage, invisible in "Hanging"
    if (ev === "done" || ev === "drop") { const op = pilotsByKey(s.db, name).get(e.key)?.open ?? []; if (op.length) fail("conflict", `${ev}: ${name}/${e.key} has an open pilot ${op.map((x) => x.id).join(", ")}: set the outcome first: aiplan pilot-close ${op[0].id} --${ev === "done" ? "accept" : "rollback"} --why "…"`); }
    if (take != null && !AGENT_EVENTS.has(ev)) fail("invalid", `${ev}: --take is only for ${[...AGENT_EVENTS].join(", ")}, now and pilots`);
    const rec = { at: at ?? todayTz(), ...e };
    const errs = check(s, plan, [...events, rec]);
    if (errs.length) fail("invalid", `event not written:\n  ${errs.join("\n  ")}`);
    // someone else's stage (the agent of the stage, track, plan or last start is another one) is refused; --take writes and assigns the stage to the writer
    const g = AGENT_EVENTS.has(ev) ? agentGuard(s, ctx, plan, e.key, take) : {};
    // the stage by the uid taken at read (a key swap a ↔ b between the read and the write will not move the event to another stage)
    rec.item_uid = plan.items.find((i) => i.key === rec.key).uid;
    // starting work on a parked stage (start, mr, deployed of an unstarted one) is an implicit unpark of the stage and the plan: a record in the parked journal,
    // the baseline is from this day. Any other event after which stages came back in dates (done of a parked stage: the dependent ones
    // got dates) makes a baseline snapshot with those that came back (rebaseAfterUnpark skips by itself if nobody came back)
    const before = hasParks(s.db, name) ? unscheduledUids(s, plan, events) : null;
    let took = null;
    const out = ({ item_uid, ...r }) => ({ plan: name, ...r, ...agentOut(g, took) });
    if (!before?.size) return tx(s.db, () => { insertEvent(s.db, ctx, name, rec); took = agentTake(s, ctx, name, g, rec.at); return out(rec); });
    return tx(s.db, () => {
        const event_uid = randomUUID();
        insertEvent(s.db, ctx, name, { ...rec, uid: event_uid });
        took = agentTake(s, ctx, name, g, rec.at);
        if (!(WORK_EVENTS.has(ev) && before.has(rec.item_uid))) { rebaseAfterUnpark(s, name, before, { full: false, why: `${ev} ${rec.key}: stages back in dates` }); return out(rec); }
        const pk = parksOf(s, name), why = `implicit: ${ev} ${rec.key}`, who = authorOf(ctx), unparked = [];
        if (pk.items.has(rec.key)) { insertPark(s.db, name, { key: rec.key, item_uid: rec.item_uid, at: rec.at, ev: "unpark", why, event_uid }, who); unparked.push(`${name}/${rec.key}`); }
        if (pk.plan) { insertPark(s.db, name, { at: rec.at, ev: "unpark", why, event_uid }, who); unparked.push(name); }
        rebaseAfterUnpark(s, name, before, { full: !!pk.plan, why });
        return { ...out(rec), unparked };
    });
}
// events with which work on a stage started (the status leaves plan)
const WORK_EVENTS = new Set(["start", "mr", "deployed"]);
// ── a fix of a stage event (openspec plan-event-fixes): a new journal record event_fixes, the original event is untouched.
// Fixes fold in id order: annul → annulled, restore → in force again, at → time at_new (the last at wins,
// on an annulled one too: visible after restore). Readers get the state through the view events_live.
export const EVENT_FIXES = new Set(["annul", "at", "restore"]);
// fixes of a set of events: event uid → list of records in append order (journal readers, move)
export function eventFixes(db, eventUids) {
    const uids = [...new Set(eventUids ?? [])].filter((u) => typeof u === "string" && u);
    const out = new Map(uids.map((u) => [u, []]));
    for (let i = 0; i < uids.length; i += 500) {   // sqlite parameters in parts: a plan used to have more events than the bind limit
        const part = uids.slice(i, i + 500);
        for (const r of db.prepare(`select * from event_fixes where event_uid in (${part.map(() => "?").join(", ")}) order by id`).all(...part)) out.get(r.event_uid)?.push(r);
    }
    return out;
}
// folding an event's fixes into its effective state (fixes in id order; f is { ev, at_new })
const foldFixes = (e, fixes) => {
    let annulled = false, at = e.at;
    for (const f of fixes) { if (f.ev === "annul") annulled = true; else if (f.ev === "restore") annulled = false; else if (f.ev === "at" && f.at_new != null) at = f.at_new; }
    return { annulled, at };
};
// the stage history view: the whole journal from events (id order, annulled ones too: numbers n are stable, the journal is append only),
// the effective at and state are the fold of fixes; fixes: all fixes with the author; at_was: the former time (only if the time was edited);
// the record's own author (actor/via) as in the Gantt views; canFix (a callback on an event row) is the flag can.fix, the right "fix" from the panel
// a plan's events in a batch (readScope): all journal records in one query, fixes via eventFixes for all uids at once;
// the stage view takes its own subset: the same id order as a single query
const planEventsRaw = (db, plan) => smemo(db, `evx|${plan.uid}`, () => {
    const by = new Map();
    const rows = db.prepare("select uid, ev, at, mr, why, effect, days, cost, basis, actor_user_id, via, actor_agent, recorded_at, item_uid iu from events where plan_uid = ? order by id").all(plan.uid);
    for (const r of rows) (by.get(r.iu) ?? by.set(r.iu, []).get(r.iu)).push(r);
    return { by, fx: eventFixes(db, rows.map((r) => r.uid)) };
});
const buildEventViews = (rows, fx, itemKey, A, canFix) => rows.map((r, n) => {
        const fixes = fx.get(r.uid) ?? [];
        const { annulled, at } = foldFixes(r, fixes);
        // the order of keys shared with fold/loadEvents (at, key, ev, mr, why, effect, days, cost, uid, author) is as in the old core's Gantt
        // view: views-equal compares the plan byte by byte, new fields (n, can, state, at_was, fixes) only after the shared ones
        return { at, key: itemKey, ev: r.ev,
            ...(r.mr != null ? { mr: r.mr } : {}), ...(r.why != null ? { why: r.why } : {}), ...(r.effect != null ? { effect: r.effect } : {}),
            ...(r.days != null ? { days: r.days } : {}), ...(r.cost != null ? { cost: r.cost } : {}), ...(r.basis != null ? { basis: r.basis } : {}),
            uid: r.uid, ...A.of(r), n: n + 1,
            ...(canFix ? { can: { fix: !!canFix(r) } } : {}),   // "fix" from the panel: the same right as for the write (fix-event)
            state: annulled ? "annulled" : "in force", ...(fixes.some((f) => f.ev === "at" && f.at_new != null) ? { at_was: r.at } : {}),
            ...(fixes.length ? { fixes: fixes.map((f) => ({ ev: f.ev, at_new: f.at_new, why: f.why, at: f.at, author: A.of(f) })) } : {}) };
    });
const itemEventViews = (db, plan, itemUid, itemKey, A, canFix) => {
    if (scache(db)) { const { by, fx } = planEventsRaw(db, plan); return buildEventViews(by.get(itemUid) ?? [], fx, itemKey, A, canFix); }
    const rows = db.prepare("select uid, ev, at, mr, why, effect, days, cost, basis, actor_user_id, via, actor_agent, recorded_at from events where item_uid = ? and plan_uid = ? order by id").all(itemUid, plan.uid);
    return buildEventViews(rows, eventFixes(db, rows.map((r) => r.uid)), itemKey, A, canFix);
};
// fixes in a move (export, publish, import) and in sync/mirror: the same fields as in the base; sync also has id (cursor f), write time and author
function exportFixes(db, name, { authors = false, after = null } = {}) {
    const pu = planUid(db, name), clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
    return db.prepare("select * from event_fixes where plan_uid = ? and id > ? order by id").all(pu, after?.f ?? 0).map((f) => clean({ uid: f.uid, event_uid: f.event_uid, ev: f.ev, at_new: f.at_new, why: f.why, at: f.at,
        recorded_at: f.recorded_at, ...(after ? { id: f.id } : {}), ...(authors ? { actor_user_id: f.actor_user_id, via: f.via, actor_agent: f.actor_agent } : {}) }));
}
// the form of fixes on input (import, publish): the event by uid (mapped to this plan's uid on import); meaning (order, future
// time) is checked only on a live write: a move carries what was already written
function fixesShape(fixes) {
    if (!Array.isArray(fixes)) fail("invalid", "event_fixes must be an array");
    for (const f of fixes) if (!isObj(f) || !isStr(f.event_uid) || !EVENT_FIXES.has(f.ev) || !isStr(f.why) || !isStr(f.at) || !optStr(f.at_new) || !optStr(f.uid) || !optStr(f.recorded_at))
        fail("invalid", "event fix is { event_uid, ev: annul|at|restore, why, at, at_new?, uid?, recorded_at? }");
}
// writing a fix on move and in a mirror: the event must belong to this plan (the uid is already mapped), item_uid comes from the event
function insertFix(db, plan, f, who, { recordedAt = f.recorded_at ?? new Date().toISOString(), ignore = false } = {}) {
    const pu = needPlanUid(db, plan);
    const e = db.prepare("select item_uid from events where uid = ? and plan_uid = ?").get(f.event_uid, pu);
    if (!e) fail("invalid", `event fix: no event ${String(f.event_uid).slice(0, 64)} in plan ${plan}: a fix moves together with its event`);
    return db.prepare(`insert into event_fixes (uid, event_uid, plan, plan_uid, item_uid, ev, at_new, why, at, recorded_at, actor_user_id, via, actor_agent)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`).run(f.uid ?? randomUUID(), f.event_uid, plan, pu, e.item_uid, f.ev, f.at_new ?? null, f.why, f.at, recordedAt, who.actor, who.via, who.agent);
}
// rights to a fix are in authz.mjs: the event's author (the event's actor_user_id, for an agent its owner) or the plan owner;
// a plan without an owner: everyone; locally without an actor: everyone (authorize(null) is null); the chat bridge gets no fixes (BRIDGE_ROUTES)
// the role of the plan's space goes in as spaceRole (a PM may fix the events of others); no actor: not asked
const spaceRoleOf = (s, ctx, row) => (ctx.actor && row ? roleIn(spaceModel(s, ctx), ctx.actor, row.space_uid) : undefined);
const authorizeFix = (s, ctx, plan, eventActor) => {
    const err = authorize(ctx.actor, "fix-event", plan, { eventActor, spaceRole: spaceRoleOf(s, ctx, plan) });
    if (err) fail("forbidden", err);
};
// the "fix" right for views (the stage panel): the same authorize as for the write (fixEventTx), but without the future exception, only a flag
// "the request would pass the rights". A mirror and a closed plan are false (a write to them would be refused anyway); locally without an account authorize(null) = null
const fixRightOf = (s, ctx, name) => {
    const row = planRow(s, name);
    if (!row || row.mirror_of || closedOf(s, name)) return () => false;
    const spaceRole = spaceRoleOf(s, ctx ?? { actor: null }, row);
    return (e) => !authorize(ctx?.actor, "fix-event", row, { eventActor: e.actor_user_id, spaceRole });
};
// the "stage events" right for views (can.event: the event buttons of the stage panel): own stages only — the stage's assignee (i.who is the
// account's person key) or the plan owner / co-owner (isPlanOwner: a plan without an owner belongs to everyone) — and the same authorize as the write
// (addEvent: the space role needs "event"). A mirror, a closed plan, a draft, a plan moved from this base and a parked plan are false (the page offers
// no events there; the write still checks for itself). Locally without an account authorize(null) is null and isPlanOwner is true: every stage
const eventRightOf = (s, ctx, name) => {
    const row = planRow(s, name), a = ctx?.actor ?? null;
    if (!row || row.mirror_of || row.draft_of || row.published_to || closedOf(s, name) || parksOf(s, name).plan) return () => false;
    if (authorize(a, "start", row, { spaceRole: spaceRoleOf(s, ctx ?? { actor: null }, row) })) return () => false;
    const owner = isPlanOwner(row, a);
    return (i) => owner || (!!a?.key && i.who === a.key);
};
function fixEventTx(s, ctx, name, key, eventUid, { ev, at, why } = {}) {
    if (!EVENT_FIXES.has(ev)) fail("bad_request", `fix is ${[...EVENT_FIXES].join("|")}, not ${String(ev).slice(0, 40)}`);
    const { plan } = openPlan(s, ctx, "fix", name);
    const k = need(plan, key, s);
    const item = plan.items.find((i) => i.key === k);
    // the event comes from events (not events_live: an annulled one is editable too, restore), of its own plan and this stage;
    // a removed stage is not in plan.items → need has already refused with not_found
    const e0 = s.db.prepare("select id, uid, ev, at, item_uid, actor_user_id from events where uid = ? and plan_uid = (select uid from plans where name = ?)").get(typeof eventUid === "string" ? eventUid : "", name);
    if (!e0 || e0.item_uid !== item.uid) fail("not_found", `no event ${String(eventUid).slice(0, 64)} at stage ${name}/${k}`);
    authorizeFix(s, ctx, planRow(s, name), e0.actor_user_id);   // planRow, not plan from loadPlan: the view has no owner_user_id/visibility
    const whyOk = npText("fix --why", why);   // the reason is required (the column is not null, as for drop/shift)
    const before = s.db.prepare("select ev, at_new from event_fixes where event_uid = ? order by id").all(e0.uid);
    const state = foldFixes(e0, before);
    if (ev === "annul" && state.annulled) fail("conflict", `annul: event ${name}/${k} is already annulled: to bring it back: restore`);
    if (ev === "restore" && !state.annulled) fail("conflict", `restore: event ${name}/${k} is already in force (to annul: annul)`);
    let atNew = null;
    if (ev === "at") {
        if (state.annulled) fail("conflict", `at: event ${name}/${k} is annulled: restore first`);
        atNew = typeof at === "string" ? at.trim() : null;
        if (!atNew || !pilotNextOk(atNew)) fail("invalid", "at: time YYYY-MM-DD or YYYY-MM-DD HH:MM (plan time zone)");
        // not in the future, as an event's time; it does not break the order: not earlier than the previous and not later than the next
        // event of the stage in force (by id, the neighbour's time is the effective one, from events_live)
        if (atNew.slice(0, 10) > todayTz() || (atNew.length > 10 && atNew > nowTzMinute())) fail("conflict", `at: ${atNew} is in the future`);
        const prev = s.db.prepare("select id, at from events_live where item_uid = ? and id < ? order by id desc limit 1").get(item.uid, e0.id);
        const next = s.db.prepare("select id, at from events_live where item_uid = ? and id > ? order by id limit 1").get(item.uid, e0.id);
        if (prev && atNew < prev.at) fail("conflict", `at: ${atNew} is earlier than the previous event in force (${prev.at}): a fix cannot reorder events`);
        if (next && atNew > next.at) fail("conflict", `at: ${atNew} is later than the next event in force (${next.at}): a fix cannot reorder events`);
    }
    // the write is a single point (locked: read and write in one transaction, no stage reordering between them)
    const who = authorOf(ctx), uid = randomUUID(), recAt = new Date().toISOString(), atCol = todayTz();
    s.db.prepare(`insert into event_fixes (uid, event_uid, plan, plan_uid, item_uid, ev, at_new, why, at, recorded_at, actor_user_id, via, actor_agent)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(uid, e0.uid, name, plan.uid, item.uid, ev, atNew, whyOk, atCol, recAt, who.actor, who.via, who.agent);
    return { plan: name, key: k, event: e0.uid, uid, ev, at_new: atNew, why: whyOk, at: atCol,
        recorded_at: recAt, actor_user_id: who.actor, via: who.via, actor_agent: who.agent,
        state: foldFixes(e0, [...before, { ev, at_new: atNew }]) };
}
// uids of parked stages (uids, not keys: apply between "before" and "after" may change keys)
const unscheduledUids = (s, plan, events) => new Set(rowsOf(s, plan, events).filter((r) => r.park).map((r) => r.i.uid));
// the baseline after returning to work: the whole plan (full) is a snapshot of all stages' forecast (as rebaseline); a stage: the former baseline of the others plus
// the forecast of those that came back (parked in before, now with dates): the slip of those that came back is measured from the real start, of the others as
// before. Not full and nobody came back: no snapshot. Called wherever the parked set may shrink: unpark, events, set, apply.
// The snapshot is by stage uids (keymap 'uid')
function rebaseAfterUnpark(s, name, before, { full, why }) {
    const snap = {};
    const rs = rowsOf(s, loadPlan(s.db, name), loadEvents(s.db, name));
    if (!full && !rs.some(({ i, r }) => r && before.has(i.uid))) return;
    for (const { i, r, b } of rs) {
        if (!r) continue;
        const x = full || before.has(i.uid) ? r : b;
        if (x) snap[i.uid] = { start: iso(x.start), end: iso(x.end) };
    }
    if (!Object.keys(snap).length) return;
    insertBaseline(s.db, name, { at: todayTz(), why: String(why), data: JSON.stringify(snap), keymap: "uid" });
}
// parked: a plan (key null; the right is the plan owner's) or a stage (the right is as for the stage's events). Only unstarted work can be parked: a plan with no stages
// in progress or observed, a stage in status plan and not in a parked plan; why is required
// the state check and the write are one transaction: two parallel parks will not both be written
export function park(s, ctx, name, opts = {}) { return tx(s.db, () => parkTx(s, ctx, name, opts)); }
function parkTx(s, ctx, name, { key = null, why } = {}) {
    const { plan, events } = openPlan(s, ctx, key == null ? "park" : "park-item", name);
    if (key != null) key = need(plan, key, s);
    const id = key == null ? name : `${name}/${key}`;
    if (!isStr(why)) fail("invalid", `park ${id} --why "<why parked, when to bring it back>"`);
    // status with observation by pilots: a stage under a pilot is not parked, nor is a plan with one
    const st = foldFull(s.db, plan, events), pk = parksOf(s, name);
    if (key == null) {
        if (pk.plan) fail("conflict", `plan ${name} is already parked (since ${pk.plan.at})`);
        const busy = live(plan, st).items.filter((i) => ["progress", "observe"].includes(st.get(i.key).status) && !pk.items.has(i.key));
        if (busy.length) fail("conflict", `plan ${name} cannot be parked: stages in progress:\n${busy.map((i) => `  ${name}/${i.key}  ${LABEL[st.get(i.key).status]}  ${i.title}`).join("\n")}\nclose them first (done --effect) or drop them (drop --why)`);
    } else {
        const x = st.get(key);
        if (x.dropped) fail("conflict", `${id} is dropped`);
        if (pk.plan) fail("conflict", `plan ${name} is parked as a whole: a stage is not parked separately`);
        if (pk.items.has(key)) fail("conflict", `${id} is already parked (since ${pk.items.get(key).at})`);
        if (x.status !== "plan" && x.status !== "progress") fail("conflict", `${id} is ${LABEL[x.status]}: only an unstarted or an in-progress stage can be parked`);
    }
    const at = todayTz();
    insertPark(s.db, name, { key, item_uid: key == null ? null : plan.items.find((i) => i.key === key).uid, at, ev: "park", why: String(why) }, authorOf(ctx));
    return { plan: name, key, at, ev: "park" };
}
// return to work: dates from today, the baseline is a snapshot on this day (rebaseAfterUnpark)
export function unpark(s, ctx, name, opts = {}) { return tx(s.db, () => unparkTx(s, ctx, name, opts)); }
function unparkTx(s, ctx, name, { key = null, why } = {}) {
    const { plan, events } = openPlan(s, ctx, key == null ? "unpark" : "unpark-item", name);
    if (key != null) key = need(plan, key, s);
    const id = key == null ? name : `${name}/${key}`;
    if (why != null && !isStr(why)) fail("invalid", `unpark ${id} [--why "…"]`);
    const pk = parksOf(s, name);
    if (key == null && !pk.plan) fail("conflict", `plan ${name} is not parked`);
    if (key != null && pk.plan) fail("conflict", `plan ${name} is parked as a whole: to bring the plan back: aiplan unpark ${name}`);
    if (key != null && !pk.items.has(key)) fail("conflict", `${id} is not parked${unscheduledUids(s, plan, events).has(plan.items.find((i) => i.key === key).uid) ? " itself: parked by the chain: bring back what it waits for" : ""}`);
    const before = unscheduledUids(s, plan, events), at = todayTz();
    insertPark(s.db, name, { key, item_uid: key == null ? null : plan.items.find((i) => i.key === key).uid, at, ev: "unpark", why: why ?? null }, authorOf(ctx));
    rebaseAfterUnpark(s, name, before, { full: key == null, why: `unpark ${id}${why ? `: ${why}` : ""}` });
    return { plan: name, key, at, ev: "unpark" };
}
// ── questions: ask, answer, drop, redirect (the journal is append-only) ──
// Ask: anyone who can see the plan (like stage events); answer and redirect: the addressee or the plan owner; drop: also the asker
// (authz.mjs). Stages: 0..n stages of this plan (a dropped one is refused); addressee: --to (a person of this base, not an agent; owner is the plan owner), by
// default defaultTo. The number is the next after the largest in the plan (a transaction with the writer lock: two asks do not get one number; a unique index is the second wall)
const qText = (what, x, { need = true } = {}) => {
    if (x == null && !need) return null;
    if (typeof x !== "string" || !x.trim() || x.length > Q_TEXT_MAX) fail("invalid", `${what}: text of 1…${Q_TEXT_MAX} characters`);
    return x;
};
const qAt = (at) => { if (at != null && !isDate(at)) fail("invalid", "--at: date YYYY-MM-DD"); return at ?? todayTz(); };
const qOut = (q) => ({ id: q.id, plan: q.plan, n: q.n, uid: q.uid, state: q.state, to: q.to.owner ? null : q.to.key });
function askTx(s, ctx, name, { text, items = [], options = [], parts = null, rec = null, cost = null, to = null, at = null, due = null } = {}, { cmd = "ask" } = {}) {
    const { plan, events } = openPlan(s, ctx, cmd, name, { auth: "ask" });
    qText(cmd === "review" ? "review --why" : "ask", text);
    if (!Array.isArray(items) || items.length > 50 || !items.every(isStr)) fail("invalid", "ask: stages are keys of the plan's stages (up to 50)");
    // parts: 1…Q_PARTS_MAX, checked per part, a refusal names its number. One part without new properties and with the question's text
    // is written in the old form (text / options / rec, parts = null), so old code reads it as before; otherwise parts go into JSON
    let qOptions = options, qRec = rec, qParts = null;
    if (parts != null) {
        if ((Array.isArray(options) && options.length) || rec != null) fail("invalid", "ask: options and the recommendation belong to a part (--part), not to the question");
        qParts = qCheckParts(parts, cmd === "review" ? "review" : "ask");
        const old = qOldForm(qParts, text);
        if (old) { text = old.text; qOptions = old.options; qRec = old.rec; qParts = null; } else { qOptions = []; qRec = null; }
    } else {
        if (!Array.isArray(options) || options.length > Q_OPTIONS_MAX) fail("invalid", `ask: --option, up to ${Q_OPTIONS_MAX} options`);
        for (const o of options) qText("ask --option", o);
        if (new Set(options).size !== options.length) fail("invalid", "ask: options repeat");
        qText("ask --rec", rec, { need: false });
    }
    qText("ask --cost", cost, { need: false });
    const keys = [...new Set(items.map((k) => need(plan, k, s)))];
    const st = fold(plan, events);
    for (const k of keys) if (st.get(k).dropped) fail("invalid", `ask: stage ${name}/${k} is dropped — a question to a dropped stage is not asked`);
    const dest = to != null ? questionTo(s, to) : defaultTo(s, ctx, name);
    const pu = planUid(s.db, name), n = s.db.prepare("select coalesce(max(n), 0) + 1 n from questions where plan_uid = ?").get(pu).n, uid = randomUUID(), day = qAt(at);
    insertQuestion(s.db, name, { uid, n, item_uids: keys.map((k) => plan.items.find((i) => i.key === k).uid), item_keys: keys, text, options: qOptions, parts: qParts, rec: qRec, cost, to_uid: dest.uid, to_key: dest.key, at: day }, authorOf(ctx));
    // the question's "decide by" (--due, 009): a promise record with why "set at creation", in the same transaction; the hours are not for a question
    if (due != null) { const pr = parseDueC(due, "ask --due"); if (pr) insertPromise(s.db, { type: "question", uid, pu, hours: null, due: pr.due, due_tz: pr.due_tz, why: CREATION_WHY }, authorOf(ctx)); }
    return { id: `${name}/Q-${n}`, plan: name, n, uid, items: keys, to: dest.key === OWNER_TO ? null : dest.key, at: day, total: qParts?.length ?? 1 };
}
// answer / drop / redirect / reopen: the plan is checked as for writing an event (visible, not a mirror, not closed), the question must be in a state where
// the action is possible (Q_CAN: answer: open or answered, reopen: answered or dropped, the rest: open), the right is per question
function qWrite(s, ctx, cmd, name, ref) {
    openPlan(s, ctx, cmd, name, { auth: "ask" });
    const q = needQuestion(s, name, ref);
    allow(s, ctx, cmd, name, questionRights(q));
    if (!Q_CAN[cmd].includes(q.state)) {
        if (cmd === "reopen-question") fail("conflict", `${q.id} is already open`);
        if (cmd === "answer") fail("conflict", `${q.id} is dropped (${q.end.at}) — an answer to a dropped question is not written: reopen it first (aiplan reopen-question ${q.id} --why "…")`);
        fail("conflict", `${q.id} is already ${STATE_LABEL[q.state]} (${q.end.at})`);
    }
    return q;
}
// answer by parts: [{ n, options?: [number], text? }]: 1…Q_PARTS_MAX parts of the question, each named once, the number within the parts;
// a part without multi takes at most one option, numbers from its options; a named part needs an option or its own text (text is allowed
// on a part with options too). Returns the normalized answers
function qAnswerCheck(q, parts) {
    const bad = (m) => fail("invalid", `answer ${q.id}: ${m}`);
    if (!Array.isArray(parts) || !parts.length || parts.length > Q_PARTS_MAX) bad(`parts: 1…${Q_PARTS_MAX}`);
    const ns = new Set();
    return parts.map((a) => {
        if (!isObj(a) || !Number.isInteger(a.n) || a.n < 1 || a.n > q.total) bad(`part: number 1…${q.total}`);
        const p = q.parts[a.n - 1], at = `part ${a.n}`;
        if (ns.has(a.n)) bad(`${at} is named twice`);
        ns.add(a.n);
        let opts = [];
        if (a.options != null) {
            const have = (p.options ?? []).length;
            if (!Array.isArray(a.options) || !a.options.length || !a.options.every((x) => Number.isInteger(x) && x >= 1 && x <= have))
                bad(have ? `${at}: options are numbers 1…${have}` : `${at}: the part has no options`);
            if (new Set(a.options).size !== a.options.length) bad(`${at}: options repeat`);
            if (!p.multi && a.options.length > 1) bad(`${at}: without multi, at most one option`);
            opts = [...a.options];
        }
        if (a.text != null && (!isStr(a.text) || !a.text.trim() || a.text.length > Q_TEXT_MAX)) bad(`${at}: text of 1…${Q_TEXT_MAX} characters`);
        if (!opts.length && a.text == null) bad(`${at}: an option or a text is needed`);
        return { n: a.n, ...(opts.length ? { options: opts } : {}), ...(a.text != null ? { text: a.text } : {}) };
    });
}
// a part's answer with the old form in mind: its own text, otherwise the label of the single chosen option (an old record keeps it in text)
const qAnswerText = (a, p) => a.text ?? (a.options?.length === 1 ? p.options?.[a.options[0] - 1]?.label ?? null : null);
const qSameAnswer = (cur, a, p) => (cur.options ?? []).join() === (a.options ?? []).join() && qAnswerText(cur, p) === qAnswerText(a, p);
// answer; on an answered question, a change of the answer (a new record, the current one is the last). prev: which answer the writer is changing (the window: the uid of the last
// answer record after the boundary, or "none" if there were no answers): if the question has changed since (answered, changed, reopened), refuse instead of
// silently overwriting someone else's answer. Without parts: an answer to part 1 (for a one-part question, as before); for a multi-part one without parts: refuse
// with the hint --part N. With parts: answers by part in one record (question_events.parts); the question is answered when all parts are answered
function answerTx(s, ctx, name, ref, { text = null, option = null, at = null, prev = undefined, parts = null } = {}) {
    const q = qWrite(s, ctx, "answer", name, ref);
    let answers = null;
    if (parts == null) {
        if (q.total > 1) fail("invalid", `answer ${q.id}: the question has ${q.total} parts — answer by part: --part N`);
        if (option != null && !(Number.isInteger(option) && option >= 1 && option <= q.options.length)) fail("invalid", q.options.length ? `answer --option: option number 1…${q.options.length}` : `answer --option: ${q.id} has no options`);
        if (text == null && option == null) fail("invalid", `answer ${q.id} "<answer>" [--option N]`);
        qText("answer", text, { need: false });
    } else {
        if (text != null || option != null) fail("invalid", `answer ${q.id}: answers by part go in --part, a common text is not written`);
        answers = qAnswerCheck(q, parts);
    }
    const last = q.end?.ev === "answer" ? q.end : null;
    if (prev !== undefined && prev !== (last ? last.uid : "none"))
        fail("conflict", `${q.id} changed while you were answering (${last ? `answer ${last.at}: ${String(last.text ?? "").slice(0, 80)}` : STATE_LABEL[q.state]}) — refresh and answer again`);
    const day = qAt(at);
    if (answers == null) {
        const value = text ?? q.options[option - 1];
        if (q.state === "answered" && q.end.text === value && (q.end.option ?? null) === (option ?? null)) fail("invalid", `${q.id}: the answer is the same — nothing to change`);
        insertQEvent(s.db, name, { question_uid: q.uid, ev: "answer", text: value, option, at: day }, authorOf(ctx));
        return { ...qOut(q), state: "answered", at: day, option, ...(q.state === "answered" ? { changed: true, was: { text: q.end.text, ...(q.end.option != null ? { option: q.end.option } : {}), at: q.end.at } } : {}) };
    }
    // "nothing to change": the answer matches the current one for every named part
    if (answers.every((a) => { const cur = q.answers.get(a.n); return !!cur && qSameAnswer(cur, a, q.parts[a.n - 1]); })) fail("invalid", `${q.id}: the answer is the same — nothing to change`);
    const now = new Map(q.answers);
    for (const a of answers) now.set(a.n, { n: a.n, options: a.options ?? [], ...(a.text != null ? { text: a.text } : {}) });
    // for a one-part question, the record's old columns, for old code: the text (its own or the label of the single option) and the option number
    const one = q.total === 1 ? answers[0] : null, oldOption = one?.options?.length === 1 ? one.options[0] : null;
    const oldText = one ? qAnswerText(one, q.parts[0]) : null;
    insertQEvent(s.db, name, { question_uid: q.uid, ev: "answer", text: oldText, option: oldOption, parts: answers, at: day }, authorOf(ctx));
    const complete = [...Array(q.total)].every((_, i) => now.has(i + 1));
    return { ...qOut(q), state: complete ? "answered" : "open", at: day, answered: now.size, total: q.total, ...(q.answered ? { changed: true } : {}) };
}
// reopen an answered or dropped question: a redirect record with reopen to the current addressee (QUESTIONS_SCHEMA); the stages "wait" for it again. Right:
// the addressee, the plan owner and the asker (their own), as for dropping
function reopenQuestionTx(s, ctx, name, ref, { why, at = null } = {}) {
    const q = qWrite(s, ctx, "reopen-question", name, ref);
    qText("reopen-question --why", why);
    const cur = q.routes.at(-1) ?? q.raw, day = qAt(at);
    insertQEvent(s.db, name, { question_uid: q.uid, ev: "redirect", reopen: true, text: why, to_uid: cur.to_uid ?? null, to_key: cur.to_key ?? OWNER_TO, at: day }, authorOf(ctx));
    return { ...qOut(q), state: "open", was: q.state, at: day };
}
function dropQuestionTx(s, ctx, name, ref, { why, at = null } = {}) {
    const q = qWrite(s, ctx, "drop-question", name, ref);
    qText("drop-question --why", why);
    const day = qAt(at);
    insertQEvent(s.db, name, { question_uid: q.uid, ev: "drop", text: why, at: day }, authorOf(ctx));
    return { ...qOut(q), state: "dropped", at: day };
}
function redirectTx(s, ctx, name, ref, { to, why = null, at = null } = {}) {
    const q = qWrite(s, ctx, "redirect", name, ref);
    if (to == null) fail("invalid", `redirect ${q.id} --to <person> [--why "…"]`);
    qText("redirect --why", why, { need: false });
    const dest = questionTo(s, to);
    if ((dest.uid ?? null) === (q.to.uid ?? null) && (dest.uid != null || q.to.owner)) fail("invalid", `redirect: ${q.id} is already addressed to ${q.to.owner ? "the plan owner" : q.to.key}`);
    const day = qAt(at);
    insertQEvent(s.db, name, { question_uid: q.uid, ev: "redirect", text: why, to_uid: dest.uid, to_key: dest.key, at: day }, authorOf(ctx));
    return { ...qOut(q), to: dest.key === OWNER_TO ? null : dest.key, from: q.to.owner ? null : q.to.key, at: day };
}
// log entry: a record closed at once (L-<id>) against a plan or its stage
// a log entry says explicitly where it belongs: in a program's plan, against a stage (item) or unplanned without a stage (unplanned:
// where it came from, no shorter than WHY_MIN; from: the source); with neither, only in an "outside programs" plan (plans.inbox). internal: a record
// of the tool itself (publish --abandon), without the rule; not reachable from REST
function addLogTx(s, ctx, name, { text, item = null, mr = null, who = null, at, unplanned = null, from = null } = {}, { internal = false } = {}) {
    if (name == null) fail("invalid", `log: what is the entry for? --item <plan>/<key> or --plan <plan> (${planNames(s, ctx).join(", ")}); a log entry outside programs: --plan owner`);
    if (!planNames(s, ctx).includes(name)) fail("not_found", `log: no plan ${name}`);
    notMirror(s, name, "log");
    if (closedOf(s, name)) fail("conflict", `log: ${CLOSED_HINT(s, name)}`);
    allow(s, ctx, "log", name);
    if (item && !liveItemUid(s.db, name, item)) fail("not_found", `log: no stage ${name}/${item}`);
    if (mr && !mr.split(",").every((m) => /^[\w-]+![0-9]+$/.test(m))) fail("invalid", "log: --mr as repo!N[,repo!M]");
    if (who && !s.people.has(who)) fail("not_found", `log: no assignee ${who}`);
    if (text == null) fail("invalid", "log: no entry text");
    if (from != null && unplanned == null) fail("invalid", "log --from: a source only for an unplanned log entry (--unplanned --why)");
    if (unplanned != null) {
        if (item) fail("invalid", "log: --unplanned is a log entry without a stage; for a stage's log entry (--item) the stage itself is unplanned (set --unplanned)");
        if (!isStr(unplanned) || unplanned.length < WHY_MIN) fail("invalid", `log --unplanned: --why no shorter than ${WHY_MIN} characters (${UNPLANNED_HINT})`);
        if (from != null && (!isStr(from) || from.length > 4000)) fail("invalid", "log --from: the source is a stage plan/key, an MR repo!N, a link or a text");
    } else if (!item && !internal && !s.db.prepare("select inbox from plans where name = ?").get(name)?.inbox) {
        const k = leadKey(text, name, new Set(s.db.prepare("select key from items where plan = ? and removed_at is null").all(name).map((r) => r.key)));
        const inbox = s.db.prepare("select name from plans where inbox = 1 order by created_at").all().map((r) => r.name).filter((n) => planNames(s, ctx).includes(n));
        fail("invalid", `log: which stage is it for? — --item ${name}/${k ?? "<key>"}${k ? ` (looks like stage ${name}/${k})` : ""}; if it belongs to none, it is unplanned: --unplanned --why "${UNPLANNED_HINT}"${inbox.length ? `; a log entry outside programs: --plan ${inbox[0]}` : ""}`);
    }
    const day = at ?? todayTz();
    const id = insertLog(s.db, name, { at: day, item, text, mr, who, unplanned_why: unplanned, unplanned_from: from }, authorOf(ctx)).lastInsertRowid;
    return { id: Number(id), plan: name, item, at: day, ...(unplanned != null ? { unplanned: true } : {}) };
}
// assignee (shared by all plans): if present, rename/recolor
function upsertPersonTx(s, ctx, { key, name, color } = {}) {
    allow(s, ctx, "person", null, { personKey: key });
    if (!key || !name) fail("invalid", 'person <key> "<name>" [--color #hex]');
    needColor(color);
    // the dot separates an agent's key (<owner>.<name>): a person with a dot would take someone's agent key; an agent is not an assignee
    if (String(key).includes(".")) fail("invalid", `person ${key}: a key without a dot (a dot is for agents: <owner>.<name>)`);
    notUuid("person", key);
    if (s.db.prepare("select 1 from people where key = ? and kind = 'agent'").get(key)) fail("conflict", `person ${key}: this is an agent, not an assignee`);
    if (!s.db.prepare("select 1 from people where key = ?").get(key)) releaseSlug(s.db, "person", "", key);
    s.db.prepare("insert into people (key, name, color, sort, uid) values (?, ?, ?, (select coalesce(max(sort), 0) + 1 from people), ?) on conflict (key) do update set name = excluded.name, color = coalesce(excluded.color, people.color)")
        .run(key, name, color ?? null, randomUUID());
    s.people.add(key);
    return { key, name };
}
// an assignee row without a rights check (a draft copy adds the source's missing people); true if added. The memory (s.people) is the caller's
function insertPersonRow(s, key, name, color) {
    if (String(key).includes(".") || UUID_RE.test(String(key)) || s.db.prepare("select 1 from people where key = ?").get(key)) return false;
    releaseSlug(s.db, "person", "", key);
    s.db.prepare("insert into people (key, name, color, sort, uid) values (?, ?, ?, (select coalesce(max(sort), 0) + 1 from people), ?)").run(key, name, color, randomUUID());
    return true;
}
// days off from..to (inclusive): shared or, with who, a person's
function setOffTx(s, ctx, { from, to = from, who, why = null } = {}) {
    allow(s, ctx, "off", null, { offWho: who });
    if (who && !s.people.has(who)) fail("not_found", `no assignee ${who} (aiplan people)`);
    if (!isDate(from) || !isDate(to) || to < from) fail("invalid", `off <YYYY-MM-DD> [<YYYY-MM-DD>]${who ? " --who P" : ""} [--why …]`);
    // a person's day is by the person's uid (the key is a derived address)
    const ins = who ? s.db.prepare("insert into people_off (person, day, why, person_uid) select key, ?, ?, uid from people where key = ? on conflict (person, day) do update set why = excluded.why, person_uid = excluded.person_uid")
        : s.db.prepare("insert into days_off values (?, ?) on conflict (day) do update set why = excluded.why");
    let n = 0;
    const days = [];
    for (let x = d(from); x <= d(to); x = new Date(+x + DAY)) days.push(iso(x));
    if (days.length > 366) fail("invalid", "off: no more than a year at once");
    tx(s.db, () => { for (const day of days) { if (who) ins.run(day, why, who); else ins.run(day, why); n++; } });
    const into = who ? (s.poff.get(who) ?? s.poff.set(who, new Set()).get(who)) : s.off;
    for (const day of days) into.add(day);
    s.cal = null;
    return { added: n, from, to, who };
}
function removeOffTx(s, ctx, { day, who } = {}) {
    allow(s, ctx, "off", null, { offWho: who });
    if (who && !s.people.has(who)) fail("not_found", `no assignee ${who} (aiplan people)`);
    if (!isDate(day)) fail("invalid", "off --rm <YYYY-MM-DD>");
    const n = who ? s.db.prepare("delete from people_off where (person_uid = ? or (person_uid is null and person = ?)) and day = ?").run(personUid(s.db, who), who, day).changes : s.db.prepare("delete from days_off where day = ?").run(day).changes;
    (who ? s.poff.get(who) : s.off)?.delete(day);
    s.cal = null;
    return { day, who, removed: !!n };
}

// ── page ──────────────────────────────────────────────────────────────────────────────────────────────
// the page title is in HTML text, not in <script>: escaped separately from JSON
const escapeHtml = (x) => String(x ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// JSON inside <script>: a closing tag and the line separators U+2028/U+2029 break the parser/context, so they are escaped as literals
const jsonForScript = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
// opts.live: the view address to poll (the page redraws); opts.shell: a shell without data (shared service, a token from the
// parent window, links under opts.base); without them, a self-contained file
// the browser part is the ui/ files by screen, glued into one <script> in order (shared code first)
const UI_FILES = ["i18n.js", "frame.js", "route.mjs", "shell.js", "gantt.js", "panel.js", "lists.js", "boards.js", "me.js"];
// the page's libraries are in ui/vendor (source, licenses, sha256, updating: ui/vendor/README.md); the version is in the file name.
// The server serves only these names (vendorAsset): the string from the request is compared with the list and never gets into a file path
export const VENDOR = Object.freeze({ marked: "marked-18.1.3.umd.js", purify: "purify-3.4.17.min.js", mermaid: "mermaid-12.3.0.min.js" });
const VENDOR_NAMES = new Set(Object.values(VENDOR));
const vendorBody = new Map();
const vendorRead = (name) => { let b = vendorBody.get(name); if (!b) vendorBody.set(name, (b = readFileSync(join(here, "ui", "vendor", name)))); return b; };
// GET /ui/vendor/<name> of both servers: { body, headers } or null (→ 404); browser cache for a year, a new version gets a new name
export function vendorAsset(name) {
    if (typeof name !== "string" || !VENDOR_NAMES.has(name)) return null;
    return { body: vendorRead(name), headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" } };
}
// inlining a library into the <script> of the build file: the source map link is removed (there is no file next to it); the code must not contain a closing tag
// a text can be inlined into <script> if it has no </script (closes the element) and no <!-- together with <script (the parser goes into "double
// escaping" and swallows the rest of the page); if it cannot, the build fails loudly instead of producing a silently broken page
export const scriptSafe = (t) => !(/<\/script/i.test(t) || (/<!--/.test(t) && /<script/i.test(t)));
const vendorInline = (name) => {
    const t = vendorRead(name).toString("utf8").replace(/^\/\/# sourceMappingURL=.*$/gm, "");
    if (!scriptSafe(t)) throw new Error(`ui/vendor/${name}: the code has </script or <!-- with <script — it cannot be inlined into the page`);
    return t;
};
// ── Content-Security-Policy of the pages, the second wall behind DOMPurify (MODEL.md, "Security"): the page is embedded in the host app on the same
// origin, so an XSS in it is the signed-in user's session. A script runs only with this response's nonce: no 'unsafe-inline', no 'unsafe-eval', no
// hosts; a handler in markup and a javascript: link do not run. Styles are 'unsafe-inline': mermaid creates <style> and style attributes
// itself, and its built-in DOMPurify parses its own SVG with <style> in an inert document, so a nonce on styles would give a violation
// report for every diagram and a replaced document.createElement. A CSS injection runs no code and has nothing to carry data out with: an address
// (external or our own) is blocked by img-src/font-src, @import by style-src. The nonce is new for every response (htmlResponse); HTML with a nonce is cached nowhere,
// the view is cached. DOMPurify parses harmful markup in an inert document, and the browser reports its handlers as a CSP violation
// without running anything: on harmful data such reports are normal.
export const newNonce = () => randomBytes(18).toString("base64");
const cspOf = (nonce, { meta = false } = {}) => [
    // 'report-sample': the violation report (console, securitypolicyviolation event) carries the first 40 characters of what was rejected, so you see exactly what
    "default-src 'none'", `script-src 'nonce-${nonce}' 'report-sample'`, "style-src 'unsafe-inline'",
    // the page needs no images or fonts from its own origin (markdown has no img, url() in a diagram is only #id): img is only data:,
    // fonts fall under default-src 'none'; otherwise CSS that got past DOMPurify would send GETs to our own origin with the signed-in user's cookies
    "connect-src 'self'", "img-src data:", "object-src 'none'", "base-uri 'none'", "form-action 'self'",
    // the browser does not apply frame-ancestors in <meta> (and complains in the console), only as a header
    ...(meta ? [] : ["frame-ancestors 'self'"]),
].join("; ");
// headers of an HTML page; non-HTML responses (JSON, error text) get API_HEADERS: they load nothing and are not embedded
export const pageHeaders = (nonce) => ({ "content-type": "text/html; charset=utf-8", "content-security-policy": cspOf(nonce),
    "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
export const API_HEADERS = Object.freeze({ "content-security-policy": "default-src 'none'; frame-ancestors 'none'", "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin" });
// a page with the headers of one response: { body, headers }; the nonce is fresh
export function htmlResponse(v, opts = {}) {
    const nonce = newNonce();
    return { body: renderPage(v, { ...opts, nonce }), headers: pageHeaders(nonce) };
}
// opts.vendor: the /ui/vendor address on this server: marked and DOMPurify as separate files (browser cache), mermaid on demand;
// without it (the build file) marked and DOMPurify are inlined and mermaid is not, so a diagram is shown as its source.
// opts.nonce: the response's nonce (htmlResponse); without it, its own (the build file). The build file also carries the policy in <meta>: opened from disk,
// it has no headers; the file's nonce is visible in the file itself, but it will not let through a script inserted into the DOM or a handler in markup
// the page language: "ru" for a Russian locale (ru, ru-RU, ru_RU), otherwise English; from the gateway (x-acting-user-locale) or PLAN_LANG
export const pageLang = (x) => (/^ru(?:$|[-_])/i.test(String(x ?? "").trim()) ? "ru" : "en");
export function renderPage(v, opts = {}) {
    const { live: liveUrl = null, side = null } = opts;
    const nonce = opts.nonce ?? newNonce();
    if (!/^[A-Za-z0-9+/=]{22,}$/.test(nonce)) throw new Error("renderPage: nonce must be base64 of at least 16 bytes");
    const na = ` nonce="${nonce}"`;
    const standalone = !opts.shell && !liveUrl;
    const lib = UI_FILES.map((f) => readFileSync(join(here, "ui", f), "utf8").replace(/^export /gm, "")).join("\n");
    const vendorUrl = opts.shell ? `${opts.base ?? ""}/ui/vendor` : opts.vendor ?? null;
    const libs = vendorUrl
        ? [VENDOR.marked, VENDOR.purify].map((f) => `<script${na} src="${escapeHtml(`${vendorUrl}/${f}`)}"></script>`).join("")
        : [VENDOR.marked, VENDOR.purify].map((f) => `<script${na}>\n${vendorInline(f)}\n</script>`).join("\n");
    // PLAN_NONCE is for a script the UI adds itself (mermaid on demand); it is taken from the running script, not
    // written in as a literal: the DOM hides the nonce attribute from markup reads (getAttribute gives ""), only our own code can read it
    // PLAN_WRITE(path, body): a write from the page (POST JSON to a REST path /api/…; an answer to a question from the "Questions" window): in the shared service's shell,
    // with a Bearer from the parent through the gateway (identity is the gateway's x-acting-*), in local serve with the process token (opts.write: header x-plan-write;
    // the server also checks Origin and Host), in the build file null (no writes). A refusal is an exception with the service's error text
    const lang = pageLang(opts.lang ?? process.env.PLAN_LANG);
    const vendorBoot = `const PLAN_TZ = ${jsonForScript(PLAN_TZ)}, PLAN_LANG = ${jsonForScript(lang)};
const PLAN_VENDOR = ${jsonForScript(vendorUrl ? { base: vendorUrl, mermaid: VENDOR.mermaid } : null)};
// the first copy of the cross-plan parts (people, the side panel's plans, the load across open plans) — the local serve's boot only;
// the shell fetches them with its token (plan-view-light)
const PLAN_SIDE = ${jsonForScript(side)};
const PLAN_NONCE = document.currentScript?.nonce ?? "";
let PLAN_WRITE = null, PLAN_READ = null, PLAN_GET = null;
// reads revalidate (cache: "no-cache"): the service answers an unchanged view with 304 by its ETag, the browser serves the body it has
const planPost = async (url, headers, body) => { const r = await fetch(url, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store", credentials: "same-origin" });
  const t = await r.text(); let v = null; try { v = t ? JSON.parse(t) : null; } catch {} if (!r.ok) throw new Error(v?.error?.message ?? ("HTTP " + r.status)); return v; };
// PLAN_READ(plan): the plan view for the stage panel in the "Questions"/"Pilots" windows (a click on a stage link stays in the window):
// in the shell, GET /api/plans/<plan> with a Bearer from the parent, 401 handled like the view poll (drop the token and request a new one);
// in local serve, GET /api/p/<plan>; in the build file null (the panel opens as a link to the Gantt). PLAN_GET(path): the same read of another
// /api/… address (a board card for the "Boards" panel): in the shell with the Bearer, in local serve as is, in the build file null
const planGet = async (url, headers) => { const r = await fetch(url, { headers, cache: "no-cache" });
  const t = await r.text(); let v = null; try { v = t ? JSON.parse(t) : null; } catch {} if (!r.ok) throw new Error(v?.error?.message ?? ("HTTP " + r.status)); return v; };`;
    // live updates and drawing are live() from ui/frame.js; here only where to get the view from
    const boot = opts.shell
        ? `let token = null, viewUrl = ${jsonForScript(liveUrl)}; const base = new URL(${jsonForScript((opts.base ?? ".") + "/")}, location.href).pathname.replace(/\\/$/, "");
if (PLAN_VENDOR) PLAN_VENDOR.base = base + "/ui/vendor";
// soft navigation (ui/shell.js): route → view by the ui/route.mjs table; the same document, the token already received
connectShell(base + "/ui", { vocab: ${jsonForScript(FEED_VOCAB)}, open: (r) => { viewUrl = r.live; document.title = r.title; pull.reset(); } });
const pull = live(document.getElementById("g"), { base: base + "/ui", fetchText: async () => { if (!token) return null;
  const r = await fetch(base + viewUrl, { headers: { authorization: "Bearer " + token }, cache: "no-cache" });
  if (r.status === 401) { token = null; parent.postMessage({ type: "tool-token-request" }, location.origin); return null; } return r.ok ? r.text() : { failed: r.status }; } });
addEventListener("message", (e) => { if (e.origin !== location.origin || e.source !== parent || e.data?.type !== "tool-token") return; token = e.data.token; pull(); });
PLAN_WRITE = async (path, body) => { if (!token) throw new Error("not signed in — refresh the page"); return planPost(base + path, { authorization: "Bearer " + token }, body); };
PLAN_GET = async (path) => { if (!token) throw new Error("not signed in — refresh the page");
  const r = await fetch(base + path, { headers: { authorization: "Bearer " + token }, cache: "no-cache" });
  if (r.status === 401) { token = null; parent.postMessage({ type: "tool-token-request" }, location.origin); throw new Error("not signed in — refresh the page"); }
  const t = await r.text(); let v = null; try { v = t ? JSON.parse(t) : null; } catch {} if (!r.ok) throw new Error(v?.error?.message ?? ("HTTP " + r.status)); return v; };
PLAN_READ = (plan) => PLAN_GET("/api/plans/" + encodeURIComponent(plan));
parent.postMessage({ type: "tool-token-request" }, location.origin);`
        : liveUrl
        ? `${opts.write ? `PLAN_WRITE = (path, body) => planPost(path, { "x-plan-write": ${jsonForScript(String(opts.write))} }, body);
` : ""}PLAN_READ = (plan) => planGet("/api/p/" + encodeURIComponent(plan)); PLAN_GET = (path) => planGet(path);
live(document.getElementById("g"), { first: ${jsonForScript(v)}, fetchText: async () => { const r = await fetch(${jsonForScript(liveUrl)}, { cache: "no-cache" }); return r.ok ? r.text() : { failed: r.status }; } });`
        : `renderGantt(document.getElementById("g"), ${jsonForScript(v)});`;
    return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${standalone ? `<meta http-equiv="Content-Security-Policy" content="${cspOf(nonce, { meta: true })}">\n` : ""}<title>${escapeHtml(v.title)}</title><style>:root{color-scheme:dark} html,body{margin:0;height:100%;overflow:hidden;background:#0b1220}</style></head>
<body><div id="g"></div>${libs}<script${na}>
${vendorBoot}
${lib}
${boot}
</script></body></html>`;
}

// ── writing operations: read and write in one transaction: between reading the plan (keys, uids) and the write nobody renames,
// removes or swaps stage keys (rekey a ↔ b), so the write does not go to another stage and does not touch 0 rows. A nested call is part of the outer one
const locked = (fn) => function (s, ...a) { return tx(s.db, () => fn(s, ...a)); };
export const patchPlan = locked(patchPlanTx);
export const rebaseline = locked(rebaselineTx);
export const snapTake = locked(snapTakeTx);
export const applyStructure = locked(applyStructureTx);
export const upsertTrack = locked(upsertTrackTx);
export const removeTrack = locked(removeTrackTx);
export const addItem = locked(addItemTx);
export const patchItem = locked(patchItemTx);
export const removeItem = locked(removeItemTx);
export const addEvent = locked(addEventTx);
export const fixEvent = locked(fixEventTx);
export const addLog = locked(addLogTx);
export const upsertPerson = locked(upsertPersonTx);
export const setOff = locked(setOffTx);
export const removeOff = locked(removeOffTx);
export const rekeyItem = locked(rekeyItemTx);
export const rekeyTrack = locked(rekeyTrackTx);
export const rekeyPerson = locked(rekeyPersonTx);
export const migrateIdentity = locked(migrateIdentityTx);
export const upsertPlan = locked(upsertPlanTx);
export const applyDraft = locked(applyDraftTx);
export const createDraft = locked(createDraftTx);
export const shareDraft = locked(shareDraftTx);
export const unshareDraft = locked(unshareDraftTx);
export const askQuestion = locked(askTx);
export const answerQuestion = locked(answerTx);
export const dropQuestion = locked(dropQuestionTx);
export const redirectQuestion = locked(redirectTx);
export const reopenQuestion = locked(reopenQuestionTx);
export const setNow = locked(setNowTx);
export const openPilotOn = locked(pilotTx);
export const checkPilot = locked(pilotCheckTx);
export const closePilot = locked(pilotCloseTx);
export const pausePilot = locked(pausePilotTx);
export const resumePilot = locked(resumePilotTx);
export const nextPilot = locked(nextPilotTx);
export const amendPilot = locked(amendPilotTx);
export const reopenPilot = locked(reopenPilotTx);

// ── goals: goals above plans with a measure ──────────────────────────────────────────────
// A goal lives in the same base as its stages: on the server or locally. Creation: outcomes (n is a global sequence,
// G-<n>, never reused), amendments/outcomes/links: outcome_marks (folded by oFold in journal order), measurements: outcome_points
// (the current value is the last point by (at, recorded_at), otherwise the base). Rights: authorize (outcome-*, measure), see authz.mjs.
export const OUTCOME_RE = /^G-([1-9]\d{0,6})$/;
export const OUTCOME_POINTS_MAX = 60;
const OUTCOME_SOURCE_MAX = 120;
const OUTCOME_EVERY_MAX = 366;
// goal units: the cap on the unit list in a measurement, the length of a unit's key and name; the "per day" threshold for the shift
export const OUTCOME_ITEMS_MAX = 10_000;
const OUT_UNIT_KEY_MAX = 200;
const OUT_UNIT_TITLE_MAX = 300;
const OUT_UNIT_SHIFT_MS = 24 * 60 * 60 * 1000;
// a measure's number: finite, |value| with the same cap as a pilot's target; a ratio's denominator is an integer 1…cap
function outNum(v, what) {
    if (typeof v === "string" && v.includes(",") && v !== "," && Number.isFinite(Number(v.replace(",", ".")))) fail("invalid", `${what}: the decimal separator is a dot`);
    if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > PILOT_TARGET_MAX) fail("invalid", `${what}: a finite number, |value| ≤ ${PILOT_TARGET_MAX}`);
    return v;
}
function outTotal(t, what) { if (!Number.isInteger(t) || t < 1 || t > PILOT_TARGET_MAX) fail("invalid", `${what}: the denominator is an integer 1…${PILOT_TARGET_MAX}`); return t; }
const outDate = (v, what) => { if (v != null && !isDate(v)) fail("invalid", `${what}: date YYYY-MM-DD`); return v ?? null; };
// a measure's fraction: kind value is the value itself, ratio is value/total
const outFrac = (kind, v, total) => (kind === "ratio" ? v / total : v);
// progress percent to a tenth, without clipping: went backwards is negative, overachieved is above 100
const outPct = (cur, base, target) => Math.round((cur - base) / (target - base) * 1000) / 10 || 0;
// a whole number of days between "YYYY-MM-DD" days (an at with a time is cut to the day)
const outDays = (a, b) => Math.round((Date.parse(`${String(b).slice(0, 10)}T00:00:00Z`) - Date.parse(`${String(a).slice(0, 10)}T00:00:00Z`)) / DAY);
// a goal by reference: G-<n> or uid
function needOutcome(s, ref) {
    const r = String(ref ?? "");
    const m = OUTCOME_RE.exec(r) ?? (/^[1-9]\d{0,6}$/.test(r) ? [r, r] : null);
    const o = m ? s.db.prepare("select * from outcomes where n = ?").get(Number(m[1])) : UUID_RE.test(r) ? s.db.prepare("select * from outcomes where uid = ?").get(r.toLowerCase()) : null;
    if (!o) fail("not_found", `no goal ${r.slice(0, 40)} (aiplan outcomes)`);
    return o;
}
// a goal's journals are pure readers, through the readScope cache (the outFolded folds themselves are rebuilt: readers change them)
const outcomeMks = (db, uid) => smemo(db, `om|${uid}`, () => db.prepare("select * from outcome_marks where outcome_uid = ? order by id").all(uid));
const outcomePts = (db, uid) => smemo(db, `op|${uid}`, () => db.prepare("select * from outcome_points where outcome_uid = ? order by id").all(uid));
// goal states: the journal of a goal's states
const oStateMarks = (db, uid) => smemo(db, `osm|${uid}`, () => db.prepare("select * from outcome_state_marks where outcome_uid = ? order by id").all(uid));
// all goals: one query per scope (list views reread them for every plan)
const outcomesAll = (db) => smemo(db, "outcomes", () => db.prepare("select * from outcomes order by n").all());
const insertOMark = (db, m, who, { recordedAt = new Date().toISOString() } = {}) =>
    db.prepare(`insert into outcome_marks (uid, outcome_uid, ev, fields, why, item_uid, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(m.uid ?? randomUUID(), m.outcome_uid, m.ev, m.fields != null ? JSON.stringify(m.fields) : null, m.why ?? null, m.item_uid ?? null, m.at, recordedAt, who.actor, who.via, who.agent).changes;
const insertOStateMark = (db, m, who, { recordedAt = new Date().toISOString() } = {}) =>
    db.prepare(`insert into outcome_state_marks (uid, outcome_uid, ev, why, due, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(m.uid ?? randomUUID(), m.outcome_uid, m.ev, m.why ?? null, m.due ?? null, m.at, recordedAt, who.actor, who.via, who.agent).changes;
// goal states: a goal's states are set | paused | reached | cancelled;
// writes and amendments on set and paused, reached/cancelled only after reopen
const OUT_STATE = { set: "set", paused: "paused", reached: "reached", cancelled: "cancelled" };
const outActive = (st) => st === "set" || st === "paused";
// merge of two journals by record time (recorded_at, ISO; on a tie outcome_marks first): amendments and links interleave
// with states, and the earlier close/reopen fold together with the new journal by time
function outMerge(mks, smks) {
    const out = []; let i = 0, j = 0;
    while (i < mks.length || j < smks.length)
        out.push(j >= smks.length || (i < mks.length && String(mks[i].recorded_at) <= String(smks[j].recorded_at)) ? mks[i++] : smks[j++]);
    return out;
}
// fold: amendments evolve the creation fields, link/unlink the set of stages, states come from outcome_state_marks plus the earlier
// close/reopen from outcome_marks (together by time). An old close is reached if by the moment of closing there was a measurement that reached
// the goal by the fields of that moment, otherwise cancelled; an old reopen is set. states is the history of states since creation.
// Marks after a final state do not move the fields and links (the core refuses writes to a finished goal; the fold keeps the journal's meaning)
function oFold(o, mks, pts = [], smks = []) {
    let state = "set";
    let title = o.title, why = o.why ?? null, unit = o.unit ?? null;
    let base = o.base, baseTotal = o.base_total ?? null, baseAt = o.base_at ?? null, target = o.target, targetTotal = o.target_total ?? null;
    let due = o.due ?? null, every = o.every ?? 7;
    // goal units: the kind flag is the column (created as a list) or an amend with fields.units; there is no conversion back
    let units = o.units === 1;
    const amends = [], links = new Set();
    const states = [{ state: "set", at: o.at, why: null, actor_user_id: o.actor_user_id, via: o.via ?? "cli", actor_agent: o.actor_agent ?? null }];
    const enter = (st, e) => { state = st; states.push({ state: st, at: e.at, why: e.why ?? null, actor_user_id: e.actor_user_id, via: e.via ?? "cli", actor_agent: e.actor_agent ?? null }); };
    // whether by the moment of mark e there was a measurement that reached the goal by the fields in force then (for an old close → reached | cancelled);
    // points have no recorded_at (the measurement date is the at column), so days are compared: a point "before" the close has an at no later than the mark's day
    const hitBy = (e) => {
        const cut = String(e.at).slice(0, 10);
        return pts.some((p) => String(p.at).slice(0, 10) <= cut && (units
            ? p.total > 0 && p.value >= p.total
            : (o.better === "more" ? outFrac(o.kind, p.value, p.total ?? 1) >= outFrac(o.kind, target, targetTotal) : outFrac(o.kind, p.value, p.total ?? 1) <= outFrac(o.kind, target, targetTotal))));
    };
    for (const e of outMerge(mks, smks)) {
        const active = outActive(state);
        if (active && e.ev === "amend") {
            const f = e.fields != null ? JSON.parse(e.fields) : {};
            if (f.units === true) units = true;
            if (f.title != null) title = f.title;
            if (f.why !== undefined) why = f.why;
            if (f.unit !== undefined) unit = f.unit;
            if (f.base != null) { base = f.base; if (f.base_total !== undefined) baseTotal = f.base_total; }
            if (f.base_at !== undefined) baseAt = f.base_at;
            if (f.target != null) { target = f.target; if (f.target_total !== undefined) targetTotal = f.target_total; }
            if (f.due !== undefined) due = f.due;
            if (f.every != null) every = f.every;
            amends.push({ at: e.at, why: e.why ?? null, fields: f, actor_user_id: e.actor_user_id, via: e.via, actor_agent: e.actor_agent });
        } else if (active && e.ev === "link" && e.item_uid) links.add(e.item_uid);
        else if (active && e.ev === "unlink" && e.item_uid) links.delete(e.item_uid);
        else if (e.ev === "close") { if (active) enter(hitBy(e) ? "reached" : "cancelled", e); }
        else if (e.ev === "reopen") { if (!active) enter("set", e); }
        else if (e.ev === "pause") { if (state === "set") enter("paused", e); }
        else if (e.ev === "resume") { if (state === "paused") { enter("set", e); if (e.due != null) due = e.due; } }
        else if (e.ev === "reach") { if (active) enter("reached", e); }
        else if (e.ev === "cancel") { if (active) enter("cancelled", e); }
    }
    const since = states[states.length - 1];
    return { state, states, since, term: state === "reached" || state === "cancelled" ? since : null, amends, links, title, why, unit, base, base_total: baseTotal, base_at: baseAt, target, target_total: targetTotal, due, every, units };
}
// goal states: a goal with its full folded state (journals of amendments, states and measurements), one place for all checks
function outFolded(s, o) { return oFold(o, outcomeMks(s.db, o.uid), outcomePts(s.db, o.uid), oStateMarks(s.db, o.uid)); }
// writes go to a set or paused goal (measurements are accepted while paused); a reached or cancelled one
// refuses with a hint about reopen (amend/link/unlink/measure/skip go through this)
function outWritable(s, o) {
    const f = outFolded(s, o);
    if (!outActive(f.state)) fail("conflict", `G-${o.n} ${OUT_STATE[f.state]} (${f.term?.at?.slice(0, 10) ?? "?"}) — writes only after aiplan goal reopen G-${o.n} --why "…"`);
    return f;
}
// goal units: fold of the skip journal, the last event per key (skip puts it into skipMap, unskip removes it);
// the kind mark and the measurements relate to each other like amendments, in journal order
function outSkips(s, uid) {
    const m = new Map();
    for (const r of s.db.prepare("select * from outcome_unit_marks where outcome_uid = ? order by id").all(uid)) {
        if (r.ev === "skip") m.set(r.key, r); else m.delete(r.key);
    }
    return m;
}
// a point's "at" (a day, or a day+time in the plan time zone) in milliseconds, for the "per day" threshold of the shift
const outAtMs = (at) => { const a = String(at); return tzMs(a.slice(0, 10), a.length >= 16 ? a.slice(11, 16) : "00:00"); };
// fold of a goal's units: list rows by point, the last list, skips, k/N and the shift against the last list ≥ 24 h before last
// (design "Calculation": N = |last| − |last ∩ skip|, k = |done ∩ last \ skip|, pct = k/N). null if the goal is not a unit list
function outUnits(s, o, f, pts) {
    if (!f.units) return null;
    const byPoint = new Map();
    for (const r of s.db.prepare("select * from outcome_units where outcome_uid = ? order by id").all(o.uid))
        (byPoint.get(r.point_uid) ?? byPoint.set(r.point_uid, []).get(r.point_uid)).push(r);
    const sorted = [...pts].sort((a, b) => (`${a.at} ${a.recorded_at ?? ""}`).localeCompare(`${b.at} ${b.recorded_at ?? ""}`) || a.id - b.id);
    const listPts = sorted.filter((p) => byPoint.has(p.uid));
    const skipMap = outSkips(s, o.uid);
    const last = listPts[listPts.length - 1] ?? null;
    const lastRows = last ? byPoint.get(last.uid) : [];
    const lastKeys = new Map(lastRows.map((r) => [r.key, r]));
    const live = (r) => !skipMap.has(r.key);
    const k = lastRows.filter((r) => r.status === "done" && live(r)).length;
    const N = lastRows.filter(live).length;
    let shift = null;
    if (last) {
        const cut = outAtMs(last.at) - OUT_UNIT_SHIFT_MS;
        const prev = listPts.slice(0, -1).reverse().find((p) => outAtMs(p.at) <= cut) ?? null;
        if (prev) {
            const prevRows = byPoint.get(prev.uid), pm = new Map(prevRows.map((r) => [r.key, r]));
            const both = lastRows.filter((r) => pm.has(r.key));
            const pick = (arr, pred) => arr.filter(pred).map((r) => ({ key: r.key, title: r.title ?? null }));
            shift = { since: prev.at,
                done: pick(both, (r) => r.status === "done" && pm.get(r.key).status !== "done"),
                back: pick(both, (r) => r.status !== "done" && pm.get(r.key).status === "done"),
                added: pick(lastRows, (r) => !pm.has(r.key)),
                removed: pick(prevRows, (r) => !lastKeys.has(r.key)) };
        }
    }
    return { k, N, last, lastRows, lastKeys, listByPoint: byPoint, skipMap, shift };
}
// view calculation: cur (the value and denominator of the last point, otherwise the base), pct by kind fractions, reached (the first point that reached the goal
// in its direction), onTrack/late only with a due date, stale: days since the last point (otherwise since creation) above every.
// goal units: the base is 0, the goal is the whole list (fraction 1), cur/pct by the fold u (the last list minus skips); u null works as without lists
function outcomeComputed(o, f, pts, today = todayTz(), u = null) {
    // goal units: a list's goal is fixed (0 → the whole list), the direction is "more", even if a converted goal's column better is less
    const units = !!f.units, kind = o.kind, better = units ? "more" : o.better;
    const baseF = units ? 0 : outFrac(kind, f.base, f.base_total), targetF = units ? 1 : outFrac(kind, f.target, f.target_total);
    const frac = (p) => (units ? (p.total > 0 ? p.value / p.total : 0) : outFrac(kind, p.value, p.total ?? 1));
    const sorted = [...pts].sort((a, b) => (`${a.at} ${a.recorded_at ?? ""}`).localeCompare(`${b.at} ${b.recorded_at ?? ""}`) || a.id - b.id);
    const last = units ? u?.last ?? null : sorted[sorted.length - 1] ?? null;
    const curF = last ? frac(last) : baseF;
    const hit = (v) => better === "more" ? v >= targetF : v <= targetF;
    const out = { cur: last ? last.value : f.base, cur_total: (last ? last.total : f.base_total) ?? null, pct: outPct(curF, baseF, targetF) };
    if (units && u) { out.cur = u.k; out.cur_total = u.N; out.pct = u.N > 0 ? Math.round(u.k / u.N * 1000) / 10 : 0; }
    const reached = (units ? sorted.filter((p) => u?.listByPoint.has(p.uid)) : sorted).find((x) => hit(frac(x)));
    if (reached) out.reached = { at: reached.at };
    if (f.due) {
        const baseDay = String(f.base_at ?? o.at).slice(0, 10), atDay = String(last ? last.at : today).slice(0, 10);
        const span = outDays(baseDay, f.due);
        const k = span <= 0 ? 1 : Math.max(0, Math.min(1, outDays(baseDay, atDay) / span));
        const lineF = baseF + (targetF - baseF) * k;
        out.onTrack = better === "more" ? curF >= lineF : curF <= lineF;
        if (!hit(curF) && today > f.due) out.late = true;
    }
    const days = outDays(last ? last.at : o.at, today);
    if (days > f.every) out.stale = days;
    return out;
}
// linked stages for the view: visible ones get id/title/status/forecast end; a stage of a plan the actor cannot see is { hidden: true } (no leak);
// a stage erased from this base by old code is left out of the list
function outItems(s, ctx, uids) {
    const out = [];
    if (!uids.length) return out;
    const rows = s.db.prepare(`select i.uid, i.key, i.removed_at, i.removed_key, i.title, p.name plan, p.visibility, p.owner_user_id, ${coCols("p")}
        from items i join plans p on p.name = i.plan where i.uid in (${uids.map(() => "?").join(", ")})`).all(...uids);
    const byUid = new Map(rows.map((r) => [r.uid, r])), cache = new Map();
    for (const uid of uids) {
        const r = byUid.get(uid);
        if (!r) continue;
        if (!vis(s, ctx, r)) { out.push({ hidden: true }); continue; }
        const key = r.removed_at ? r.removed_key ?? r.key : r.key;
        if (r.removed_at) { out.push({ id: `${r.plan}/${key}`, title: r.title || null, removed: true }); continue; }
        let rs = cache.get(r.plan);
        if (rs === undefined) { try { rs = rowsOf(s, loadPlan(s.db, r.plan), loadEvents(s.db, r.plan)); } catch { rs = null; } cache.set(r.plan, rs); }
        const row = rs?.find((x) => x.i.uid === uid) ?? null;
        out.push({ id: `${r.plan}/${key}`, title: r.title || null, ...(row ? { status: row.s.status, end: row.r ? iso(row.r.end) : null } : {}) });
    }
    return out;
}
// goal units: a unit's stage for the view, like outItems, but as a map by uid (list units refer to a stage repeatedly). An invisible plan is
// { hidden: true }, an erased stage is removed, a stage without a row gets no entry (the CLI prints "no stage")
function outUnitItemMap(s, ctx, uids) {
    const map = new Map();
    if (!uids.length) return map;
    const rows = s.db.prepare(`select i.uid, i.key, i.removed_at, i.removed_key, i.title, p.name plan, p.visibility, p.owner_user_id, ${coCols("p")}
        from items i join plans p on p.name = i.plan where i.uid in (${uids.map(() => "?").join(", ")})`).all(...uids);
    const byUid = new Map(rows.map((r) => [r.uid, r])), cache = new Map();
    for (const uid of uids) {
        const r = byUid.get(uid);
        if (!r) continue;
        if (!vis(s, ctx, r)) { map.set(uid, { hidden: true }); continue; }
        const key = r.removed_at ? r.removed_key ?? r.key : r.key;
        if (r.removed_at) { map.set(uid, { id: `${r.plan}/${key}`, title: r.title || null, removed: true }); continue; }
        let rs = cache.get(r.plan);
        if (rs === undefined) { try { rs = rowsOf(s, loadPlan(s.db, r.plan), loadEvents(s.db, r.plan)); } catch { rs = null; } cache.set(r.plan, rs); }
        const row = rs?.find((x) => x.i.uid === uid) ?? null;
        map.set(uid, { id: `${r.plan}/${key}`, title: r.title || null, ...(row ? { status: row.s.status } : {}) });
    }
    return map;
}
// the unit list view (design "View"): todo with stages, collapsed done and skipped, the per-day shift against the previous list ≥ 24 h
function unitsView(s, ctx, u) {
    const itemMap = outUnitItemMap(s, ctx, [...new Set(u.lastRows.map((r) => r.item_uid).filter(Boolean))]);
    const ent = (r) => ({ key: r.key, title: r.title ?? null });
    const withItem = (r) => { const e = ent(r); const it = r.item_uid ? itemMap.get(r.item_uid) : undefined; if (it) e.item = it; return e; };
    const live = u.lastRows.filter((r) => !u.skipMap.has(r.key));
    return { done: u.k,
        todo: live.filter((r) => r.status !== "done").map(withItem),
        doneList: live.filter((r) => r.status === "done").map(ent),
        skipped: u.lastRows.filter((r) => u.skipMap.has(r.key)).map((r) => ({ ...ent(r), why: u.skipMap.get(r.key).why ?? null, at: u.skipMap.get(r.key).at })),
        shift: u.shift };
}
// goal states: whether the goal is reached "in fact": the last point reached the goal (units: the last list, all live units done).
// Needed for the reach refusal ("now X %, the goal is not reached") and for can.reach in the window
function outAtGoal(o, f, pts, u = null) {
    if (f.units) return !!u?.last && u.k === u.N;
    const sorted = [...pts].sort((a, b) => (`${a.at} ${a.recorded_at ?? ""}`).localeCompare(`${b.at} ${b.recorded_at ?? ""}`) || a.id - b.id);
    const last = sorted[sorted.length - 1];
    if (!last) return false;
    const v = outFrac(o.kind, last.value, last.total ?? 1), targetF = outFrac(o.kind, f.target, f.target_total);
    return o.better === "more" ? v >= targetF : v <= targetF;
}
// a goal's row for views and the CLI
function outcomeEntry(s, ctx, A, o, mks, pts, today = todayTz()) {
    const f = oFold(o, mks, pts, oStateMarks(s.db, o.uid));
    const u = f.units ? outUnits(s, o, f, pts) : null;
    const sorted = [...pts].sort((a, b) => (`${a.at} ${a.recorded_at ?? ""}`).localeCompare(`${b.at} ${b.recorded_at ?? ""}`) || a.id - b.id);
    const open = outActive(f.state);   // writes and amendments on set and paused
    const goal = outAtGoal(o, f, pts, u);
    return { id: `G-${o.n}`, n: o.n, uid: o.uid, title: f.title, why: f.why, metric: o.metric, unit: f.unit, kind: o.kind,
        base: f.base, base_total: f.base_total, base_at: f.base_at, target: f.target, target_total: f.target_total,
        // goal units: a list's direction is always "more" (a converted goal keeps less in the column; the view must not falsely say "falling")
        better: f.units ? "more" : o.better, due: f.due, every: f.every,
        ...outcomeComputed(o, f, pts, today, u),
        ...(u ? { units: unitsView(s, ctx, u) } : {}),
        points: sorted.slice(-OUTCOME_POINTS_MAX).map((p) => ({ at: p.at, value: p.value, total: p.total ?? null, source: p.source, author: A.of(p) })),
        items: outItems(s, ctx, [...f.links]),
        owner: A.of({ actor_user_id: o.owner_user_id, via: o.via ?? "cli", actor_agent: o.actor_agent ?? null }),
        ...(f.amends.length ? { amends: f.amends.map((a) => ({ at: a.at, why: a.why, fields: a.fields, ...A.of(a) })) } : {}),
        state: f.state, at: o.at, stateAt: f.since, ...(f.term ? { ended: f.term } : {}),
        states: f.states.map((e) => ({ state: e.state, at: e.at, why: e.why, ...A.of(e) })),
        can: { amend: open && !authorize(ctx.actor, "outcome-amend", null, { outcomeOwner: o.owner_user_id }),
            reach: open && goal && !authorize(ctx.actor, "outcome-reach", null, { outcomeOwner: o.owner_user_id }),
            cancel: open && !authorize(ctx.actor, "outcome-cancel", null, { outcomeOwner: o.owner_user_id }),
            pause: f.state === "set" && !authorize(ctx.actor, "outcome-pause", null, { outcomeOwner: o.owner_user_id }),
            resume: f.state === "paused" && !authorize(ctx.actor, "outcome-resume", null, { outcomeOwner: o.owner_user_id }),
            reopen: !open && !authorize(ctx.actor, "outcome-reopen", null, { outcomeOwner: o.owner_user_id }),
            ...(f.units ? { skip: open && !authorize(ctx.actor, "outcome-skip", null, { outcomeOwner: o.owner_user_id }) } : {}),
            link: open, measure: open } };
}
// goal states: the list of goals: state active (default: set + paused) | set | paused | reached | cancelled | all
// ("open" is the former name for active); active ones first by number, finished ones after
function outcomesView0(s, ctx, { state = "active" } = {}) {
    if (state === "open") state = "active";
    if (!["active", "set", "paused", "reached", "cancelled", "all"].includes(state)) fail("invalid", "state: active | set | paused | reached | cancelled | all");
    const A = authors(s), today = todayTz();
    const mks = new Map(), pts = new Map();
    for (const m of s.db.prepare("select * from outcome_marks order by id").all()) (mks.get(m.outcome_uid) ?? mks.set(m.outcome_uid, []).get(m.outcome_uid)).push(m);
    for (const p of s.db.prepare("select * from outcome_points order by id").all()) (pts.get(p.outcome_uid) ?? pts.set(p.outcome_uid, []).get(p.outcome_uid)).push(p);
    const rows = outcomesAll(s.db).map((o) => outcomeEntry(s, ctx, A, o, mks.get(o.uid) ?? [], pts.get(o.uid) ?? [], today))
        .filter((r) => state === "all" || (state === "active" ? outActive(r.state) : r.state === state));
    rows.sort((a, b) => (outActive(a.state) === outActive(b.state) ? a.n - b.n : outActive(a.state) ? -1 : 1));
    return { kind: "outcomes", title: "Goals", today, now: nowTzMinute(), rows, filter: { state }, mrUrl: MR_URL };
}
function outcomeView0(s, ctx, ref) {
    const o = needOutcome(s, ref);
    return outcomeEntry(s, ctx, authors(s), o, outcomeMks(s.db, o.uid), outcomePts(s.db, o.uid));
}
// summary for the "recorded" line: the same calculated fields as the view (the CLI prints one line without a second request)
function outWriteResult(s, ctx, o) {
    const v = outcomeView(s, ctx, o.uid);
    return { id: v.id, n: v.n, uid: v.uid, state: v.state, stateAt: v.stateAt, ...(v.ended ? { ended: v.ended } : {}), metric: v.metric, unit: v.unit, kind: v.kind, base: v.base, target: v.target, better: v.better,
        cur: v.cur, cur_total: v.cur_total, pct: v.pct, every: v.every, ...("units" in v ? { units: true } : {}),
        ...(v.due != null ? { due: v.due } : {}), ...("onTrack" in v ? { onTrack: v.onTrack } : {}),
        ...("late" in v ? { late: v.late } : {}), ...("stale" in v ? { stale: v.stale } : {}), ...("reached" in v ? { reached: v.reached } : {}) };
}
// create a goal: the measure is kind value (a number) or ratio (a fraction N/M, denominators on the base and the goal together); base = goal is refused.
// goal units (units = true): a unit list is kind ratio, base 0, the goal is the whole list (no numbers needed), better "more";
// base/goal numbers with --units are refused, the flag is the column outcomes.units
function outcomeAddTx(s, ctx, { title, why = null, metric, unit = null, base, base_total = null, base_at = null, target, target_total = null, better, due = null, every = null, units = false } = {}) {
    allow(s, ctx, "outcome-add");
    npText("outcome", title, { max: PILOT_TITLE_MAX });
    npText("outcome --why", why, { need: false });
    pilotMetricName(metric, "outcome --metric");
    npText("outcome --unit", unit, { need: false, max: PILOT_UNIT_MAX });
    if (units) {
        if (base != null || base_total != null || target != null || target_total != null) fail("invalid", "outcome --units: the base and the goal are the whole list, --base/--target are not needed (aiplan measure G-<n> --items <file|->)");
        if (better != null) fail("invalid", "outcome --units: --better is not needed — the measure grows up to the whole list");
    } else {
        outNum(base, "outcome --base"); outNum(target, "outcome --target");
        if (better !== "less" && better !== "more") fail("invalid", "outcome --better: less | more");
    }
    const ratio = base_total != null || target_total != null;
    if (ratio) {
        if (base_total == null || target_total == null) fail("invalid", "outcome: for a fraction, the denominator is given on the base and the goal together (N/M)");
        outTotal(base_total, "outcome --base"); outTotal(target_total, "outcome --target");
    }
    if (!units && (ratio ? outFrac("ratio", base, base_total) === outFrac("ratio", target, target_total) : base === target)) fail("invalid", "outcome: the base equals the goal — progress cannot be measured");
    outDate(due, "outcome --due"); outDate(base_at, "outcome --base-at");
    if (every != null && (!Number.isInteger(every) || every < 1 || every > OUTCOME_EVERY_MAX)) fail("invalid", `outcome --every: an integer 1…${OUTCOME_EVERY_MAX}`);
    const n = s.db.prepare("select coalesce(max(n), 0) + 1 n from outcomes").get().n, uid = randomUUID(), at = nowTzMinute(), who = authorOf(ctx);
    s.db.prepare(`insert into outcomes (uid, n, title, why, metric, unit, kind, base, base_total, base_at, target, target_total, better, due, every, owner_user_id, at, recorded_at, actor_user_id, via, actor_agent, units)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uid, n, title, why, metric, unit, units || ratio ? "ratio" : "value", units ? 0 : base, units ? null : ratio ? base_total : null, base_at,
            units ? 0 : target, units ? null : ratio ? target_total : null,
            units ? "more" : better, due, every ?? 7, who.actor, at, new Date().toISOString(), who.actor, who.via, who.agent, units ? 1 : null);
    return { ...outWriteResult(s, ctx, s.db.prepare("select * from outcomes where uid = ?").get(uid)), title };
}
// amending the measure: only the owner (authz), --reason is required, at least one field; base = goal after the amendment is refused.
// goal units: units = true converts the goal into a unit list (amend field units, no conversion back); already units is refused
function outcomeAmendTx(s, ctx, ref, { title = null, why = undefined, unit = undefined, base = null, base_total = undefined, base_at = undefined, target = null, target_total = undefined, due = undefined, every = null, units = undefined, reason } = {}) {
    const o = needOutcome(s, ref);
    allow(s, ctx, "outcome-amend", null, { outcomeOwner: o.owner_user_id });
    const f = outWritable(s, o);
    const W = "outcome set";
    npText(`${W} --reason`, reason);
    const fields = {};
    if (units !== undefined) {
        if (units !== true) fail("invalid", `${W} --units: the «unit list» kind can only be switched on — there is no conversion back`);
        if (f.units) fail("conflict", `G-${o.n} is already a unit-list goal — no need to repeat`);
        fields.units = true;
    }
    if (title != null) { npText(`${W} --title`, title, { max: PILOT_TITLE_MAX }); fields.title = title; }
    if (why !== undefined) { if (why !== null) npText(`${W} --why`, why); fields.why = why; }
    if (unit !== undefined) { if (unit !== null) npText(`${W} --unit`, unit, { max: PILOT_UNIT_MAX }); fields.unit = unit; }
    if (base != null) {
        outNum(base, `${W} --base`); fields.base = base;
        if (base_total !== undefined) { if (o.kind !== "ratio") fail("invalid", `${W}: a goal in values has no denominator`); if (base_total !== null) outTotal(base_total, `${W} --base`); fields.base_total = base_total; }
    } else if (base_total !== undefined) fail("invalid", `${W}: the base's denominator is given together with --base`);
    if (target != null) {
        outNum(target, `${W} --target`); fields.target = target;
        if (target_total !== undefined) { if (o.kind !== "ratio") fail("invalid", `${W}: a goal in values has no denominator`); if (target_total !== null) outTotal(target_total, `${W} --target`); fields.target_total = target_total; }
    } else if (target_total !== undefined) fail("invalid", `${W}: the goal's denominator is given together with --target`);
    if (base_at !== undefined) { outDate(base_at, `${W} --base-at`); fields.base_at = base_at; }
    if (due !== undefined) { outDate(due, `${W} --due`); fields.due = due; }
    if (every != null) { if (!Number.isInteger(every) || every < 1 || every > OUTCOME_EVERY_MAX) fail("invalid", `${W} --every: an integer 1…${OUTCOME_EVERY_MAX}`); fields.every = every; }
    if (!Object.keys(fields).length) fail("invalid", `${W}: at least one field — --title, --why, --unit, --base, --base-at, --target, --due, --every, --units`);
    const nb = fields.base ?? f.base, nbt = fields.base_total !== undefined ? fields.base_total : f.base_total;
    const nt = fields.target ?? f.target, ntt = fields.target_total !== undefined ? fields.target_total : f.target_total;
    if (!fields.units && !f.units && (o.kind === "ratio" ? outFrac("ratio", nb, nbt) === outFrac("ratio", nt, ntt) : nb === nt)) fail("invalid", `${W}: the base equals the goal — progress cannot be measured`);
    const at = nowTzMinute(), uid = randomUUID();
    insertOMark(s.db, { uid, outcome_uid: o.uid, ev: "amend", why: reason, fields, at }, authorOf(ctx));
    return { ...outWriteResult(s, ctx, o), uid, at, amended: fields };
}
// goal states: state transitions, only by the goal's owner (authz), into the outcome_state_marks journal.
// A refusal names the current state in words; for final states the hint is reopen
function outcomeReachTx(s, ctx, ref, { why = null } = {}) {
    const o = needOutcome(s, ref);
    allow(s, ctx, "outcome-reach", null, { outcomeOwner: o.owner_user_id });
    const f = outFolded(s, o);
    if (!outActive(f.state)) fail("conflict", `G-${o.n} ${OUT_STATE[f.state]} (${f.term?.at?.slice(0, 10) ?? "?"}) — goal reach only for a set or paused goal (aiplan goal reopen G-${o.n} --why "…")`);
    npText("goal reach --why", why, { need: false });
    const pts = outcomePts(s.db, o.uid), u = f.units ? outUnits(s, o, f, pts) : null;
    if (!outAtGoal(o, f, pts, u)) {
        const comp = outcomeComputed(o, f, pts, todayTz(), u);
        const cur = `${comp.cur}${comp.cur_total != null ? `/${comp.cur_total}` : ""}${f.unit ? ` ${f.unit}` : ""}`;
        fail("conflict", `G-${o.n}: now ${String(comp.pct)} % (${cur}), the goal is not reached (aiplan measure G-${o.n} …)`);
    }
    const at = nowTzMinute(), uid = randomUUID();
    insertOStateMark(s.db, { uid, outcome_uid: o.uid, ev: "reach", why, at }, authorOf(ctx));
    return { ...outWriteResult(s, ctx, o), uid, at, state: "reached" };
}
function outcomeCancelTx(s, ctx, ref, { why } = {}) {
    const o = needOutcome(s, ref);
    allow(s, ctx, "outcome-cancel", null, { outcomeOwner: o.owner_user_id });
    const f = outFolded(s, o);
    if (!outActive(f.state)) fail("conflict", `G-${o.n} ${OUT_STATE[f.state]} (${f.term?.at?.slice(0, 10) ?? "?"}) — goal cancel only for a set or paused goal (aiplan goal reopen G-${o.n} --why "…")`);
    npText("goal cancel --why", why);
    const at = nowTzMinute(), uid = randomUUID();
    insertOStateMark(s.db, { uid, outcome_uid: o.uid, ev: "cancel", why, at }, authorOf(ctx));
    return { ...outWriteResult(s, ctx, o), uid, at, state: "cancelled" };
}
function outcomePauseTx(s, ctx, ref, { why } = {}) {
    const o = needOutcome(s, ref);
    allow(s, ctx, "outcome-pause", null, { outcomeOwner: o.owner_user_id });
    const f = outFolded(s, o);
    if (f.state === "paused") fail("conflict", `G-${o.n} is already paused (${f.since?.at?.slice(0, 10) ?? "?"}) — aiplan goal resume G-${o.n}`);
    if (f.state !== "set") fail("conflict", `G-${o.n} ${OUT_STATE[f.state]} — goal pause only for a set goal`);
    npText("goal pause --why", why);
    const at = nowTzMinute(), uid = randomUUID();
    insertOStateMark(s.db, { uid, outcome_uid: o.uid, ev: "pause", why, at }, authorOf(ctx));
    return { ...outWriteResult(s, ctx, o), uid, at, state: "paused" };
}
// a goal off pause is set again; --due is a new due date (optional), --why is optional
function outcomeResumeTx(s, ctx, ref, { due = null, why = null } = {}) {
    const o = needOutcome(s, ref);
    allow(s, ctx, "outcome-resume", null, { outcomeOwner: o.owner_user_id });
    const f = outFolded(s, o);
    if (f.state !== "paused")
        fail("conflict", f.state === "set" ? `G-${o.n} is set — goal resume only for a paused goal` : `G-${o.n} ${OUT_STATE[f.state]} (${f.term?.at?.slice(0, 10) ?? "?"}) — aiplan goal reopen G-${o.n} --why "…"`);
    outDate(due, "goal resume --due");
    npText("goal resume --why", why, { need: false });
    const at = nowTzMinute(), uid = randomUUID();
    insertOStateMark(s.db, { uid, outcome_uid: o.uid, ev: "resume", why, due, at }, authorOf(ctx));
    return { ...outWriteResult(s, ctx, o), uid, at, state: "set" };
}
// goal states: there is no goal close any more, a person picks the outcome explicitly: reach (reached) or cancel (not needed). The right is checked
// before the refusal (someone else's goal: "only the owner", as before), nothing is written
function outcomeCloseTx(s, ctx, ref) {
    const o = needOutcome(s, ref);
    allow(s, ctx, "outcome-close", null, { outcomeOwner: o.owner_user_id });
    fail("invalid", `there is no goal close any more: aiplan goal reach G-${o.n} if the goal is reached; aiplan goal cancel G-${o.n} --why "…" if the goal is no longer needed`);
}
// goal states: reopen takes reached and cancelled goals back to set (for a set or paused one, "nothing to reopen")
function outcomeReopenTx(s, ctx, ref, { why } = {}) {
    const o = needOutcome(s, ref);
    allow(s, ctx, "outcome-reopen", null, { outcomeOwner: o.owner_user_id });
    const f = outFolded(s, o);
    if (outActive(f.state)) fail("conflict", `G-${o.n} ${OUT_STATE[f.state]} — nothing to reopen`);
    npText("goal reopen --why", why);
    const at = nowTzMinute(), uid = randomUUID();
    insertOStateMark(s.db, { uid, outcome_uid: o.uid, ev: "reopen", why, at }, authorOf(ctx));
    return { ...outWriteResult(s, ctx, o), uid, at, state: "set" };
}
// a goal's stage is <plan>/<key>: the right is the goal's owner or writing events of the stage's plan (stageVisible: the plan is visible, not a mirror, not closed).
// A plan invisible to the actor is "no plan" (no leak), for the goal's owner too: linking needs a visible plan, otherwise the answer
// ("linked" / "no stage") would tell whether a stage exists in someone else's closed plan. Unlinking a stage whose plan became invisible
// after linking stays with the goal's owner, but only among the goal's linked stages (links), so it reveals nothing new either
function outStage(s, ctx, o, item, { forLink = true, links = null } = {}) {
    const str = String(item ?? ""), i = str.indexOf("/");
    if (i < 1 || i === str.length - 1) fail("invalid", "the stage is <plan>/<key> (aiplan outcome link G-<n> <plan>/<key>)");
    const pname = str.slice(0, i), k = str.slice(i + 1);
    const isOwner = !o.owner_user_id || !ctx.actor || String(o.owner_user_id) === ctx.actor.id;
    const row = planRow(s, pname);
    if (!row || !vis(s, ctx, row)) {
        if (forLink || !isOwner || !row) fail("not_found", `no plan ${pname}`);
        const linked = s.db.prepare("select uid from items where plan = ? and (key = ? or removed_key = ?)").all(pname, k, k).find((r) => links?.has(r.uid));
        if (!linked) fail("not_found", `no plan ${pname}`);
        allow(s, ctx, "outcome-unlink", null, { outcomeOwner: o.owner_user_id, stageVisible: false });
        return { pname, k, uid: linked.uid };
    } else if (forLink) {
        if (row.mirror_of) fail("conflict", `plan ${pname} is a mirror — a goal is linked to a stage of a plan in this base`);
        if (closedOf(s, pname)) fail("conflict", CLOSED_HINT(s, pname));
    }
    const stageVisible = !!row && vis(s, ctx, row) && !row.mirror_of && !closedOf(s, pname);
    allow(s, ctx, forLink ? "outcome-link" : "outcome-unlink", null, { outcomeOwner: o.owner_user_id, stageVisible });
    if (!row) fail("not_found", `no plan ${pname}`);
    const r = s.db.prepare("select uid, removed_at from items where plan = ? and (key = ? or removed_key = ?) order by removed_at is null desc limit 1").get(pname, k, k);
    if (!r) fail("not_found", `no stage ${pname}/${k}`);
    if (forLink && r.removed_at) fail("not_found", `no stage ${pname}/${k}`);
    return { pname, k, uid: r.uid };
}
function outcomeLinkTx(s, ctx, ref, { item } = {}) {
    const o = needOutcome(s, ref);
    const f = outWritable(s, o);
    const st = outStage(s, ctx, o, item, { forLink: true });
    if (f.links.has(st.uid)) fail("conflict", `G-${o.n}: stage ${st.pname}/${st.k} is already linked`);
    const at = nowTzMinute(), uid = randomUUID();
    insertOMark(s.db, { uid, outcome_uid: o.uid, ev: "link", item_uid: st.uid, at }, authorOf(ctx));
    return { ...outWriteResult(s, ctx, o), uid, at, item: `${st.pname}/${st.k}` };
}
function outcomeUnlinkTx(s, ctx, ref, { item, why = null } = {}) {
    const o = needOutcome(s, ref);
    const f = outWritable(s, o);
    const st = outStage(s, ctx, o, item, { forLink: false, links: f.links });
    if (!f.links.has(st.uid)) fail("conflict", `G-${o.n}: stage ${st.pname}/${st.k} is not linked`);
    npText("outcome unlink --why", why, { need: false });
    const at = nowTzMinute(), uid = randomUUID();
    insertOMark(s.db, { uid, outcome_uid: o.uid, ev: "unlink", why, item_uid: st.uid, at }, authorOf(ctx));
    return { ...outWriteResult(s, ctx, o), uid, at, item: `${st.pname}/${st.k}` };
}
// goal units: parsing and checking a measurement's unit list (design "Measurement"): an array of 1…10 000 objects { key, title?, status, item? },
// the key is 1…200 characters without control characters, unique in the list; the status is done|todo; the stage is "<plan>/<key>", an unknown one (or a plan invisible
// to the actor) is refused with a list. The local CLI comes here with raw JSON, REST after the boundary's form; the core always checks
function outUnitsParse(s, ctx, items, what) {
    if (!Array.isArray(items) || items.length < 1 || items.length > OUTCOME_ITEMS_MAX) fail("invalid", `${what}: the unit list is an array of 1…${OUTCOME_ITEMS_MAX} objects`);
    const seen = new Set(), out = [];
    for (const [n, it] of items.entries()) {
        if (!it || typeof it !== "object" || Array.isArray(it)) fail("invalid", `${what}[${n}]: an object { key, title?, status, item? }`);
        const extra = Object.keys(it).filter((k) => !["key", "title", "status", "item"].includes(k));
        if (extra.length) fail("invalid", `${what}[${n}]: extra fields ${extra.slice(0, 5).join(", ")}`);
        if (typeof it.key !== "string" || !it.key.trim() || it.key.length > OUT_UNIT_KEY_MAX || /[\p{Cc}]/u.test(it.key)) fail("invalid", `${what}[${n}].key: a string of 1…${OUT_UNIT_KEY_MAX} characters`);
        if (seen.has(it.key)) fail("invalid", `${what}[${n}].key: key ${it.key} repeats in the list`);
        seen.add(it.key);
        if (it.title !== undefined && it.title !== null && (typeof it.title !== "string" || it.title.length > OUT_UNIT_TITLE_MAX || /[\p{Cc}]/u.test(it.title))) fail("invalid", `${what}[${n}].title: a string of up to ${OUT_UNIT_TITLE_MAX} characters`);
        if (it.status !== "done" && it.status !== "todo") fail("invalid", `${what}[${n}].status: done | todo`);
        if (it.item !== undefined && it.item !== null && (typeof it.item !== "string" || it.item.length < 3 || it.item.length > 400 || it.item.indexOf("/") < 1 || it.item.indexOf("/") === it.item.length - 1)) fail("invalid", `${what}[${n}].item: the stage is «<plan>/<key>»`);
        out.push({ key: it.key, title: it.title ?? null, status: it.status, item: it.item ?? null });
    }
    const need = [...new Set(out.filter((x) => x.item).map((x) => x.item))], uidOf = new Map(), unknown = [];
    for (const str of need) {
        const i = str.indexOf("/"), pname = str.slice(0, i), k = str.slice(i + 1);
        const row = s.db.prepare("select uid from items where plan = ? and key = ? and removed_at is null").get(pname, k);
        const prow = row ? planRow(s, pname) : null;
        if (row && (!ctx.actor || vis(s, ctx, prow ?? { visibility: "shared" }))) uidOf.set(str, row.uid); else unknown.push(str);
    }
    if (unknown.length) fail("invalid", `${what}: unknown stage — ${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? ` … and ${unknown.length - 5} more` : ""} (aiplan ls --plan <plan>)`);
    for (const x of out) x.item_uid = x.item ? uidOf.get(x.item) : null;
    return out;
}
// goal units: a list point: k/N are counted at the moment of writing against the current fold of skips; a repeat (the same day, source and the same
// list by keys and statuses) is "already recorded" without a new row
function measureUnitsTx(s, ctx, o, { items, at, source, pilot_event_uid }) {
    const list = outUnitsParse(s, ctx, items, "measure --items");
    npText("measure --source", source, { max: OUTCOME_SOURCE_MAX });
    let atV;
    if (at == null) atV = nowTzMinute();
    else { atV = String(at); if (!pilotNextOk(atV)) fail("invalid", "measure --at: date YYYY-MM-DD or YYYY-MM-DD HH:MM (the plan time zone)"); }
    const skipMap = outSkips(s, o.uid);
    const k = list.filter((x) => x.status === "done" && !skipMap.has(x.key)).length;
    const N = list.filter((x) => !skipMap.has(x.key)).length;
    const who = authorOf(ctx);
    const want = list.map((x) => `${x.key}\u0000${x.status}`).sort().join("\n");
    const cands = s.db.prepare(`select p.uid from outcome_points p join outcome_units u on u.point_uid = p.uid
        where p.outcome_uid = ? and substr(p.at, 1, 10) = ? and p.source = ? group by p.uid`).all(o.uid, atV.slice(0, 10), source);
    for (const c of cands) {
        const rows = s.db.prepare("select key, status from outcome_units where point_uid = ?").all(c.uid);
        if (rows.length === list.length && rows.map((r) => `${r.key}\u0000${r.status}`).sort().join("\n") === want)
            return { id: `G-${o.n}`, n: o.n, at: atV, value: k, total: N, source, duplicate: true, units: true };
    }
    const uid = randomUUID();
    s.db.prepare(`insert into outcome_points (uid, outcome_uid, value, total, at, source, pilot_event_uid, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uid, o.uid, k, N, atV, source, pilot_event_uid, who.actor, who.via, who.agent);
    const ins = s.db.prepare("insert into outcome_units (uid, point_uid, outcome_uid, key, title, status, item_uid) values (?, ?, ?, ?, ?, ?, ?)");
    for (const x of list) ins.run(randomUUID(), uid, o.uid, x.key, x.title, x.status, x.item_uid);
    return { ...outWriteResult(s, ctx, o), uid, at: atV, value: k, total: N, source };
}
// measurement: a value (kind value) or a fraction k/N (kind ratio), the form must match the goal; at is a day or a day+time in the plan time zone (default
// "now"); source is required. A repeat of the same value on the same day from the same source is "already recorded" without a new row (a timer
// may have restarted); a different value is a new point. goal units: such a goal takes only a list (--items), a manual number is refused
function measureTx(s, ctx, ref, { value, total = null, at = null, source, pilot_event_uid = null, items = null } = {}) {
    const o = needOutcome(s, ref);
    const f = outWritable(s, o);
    allow(s, ctx, "measure");
    // goal units: a number for a list goal and a list for an ordinary goal are both errors with a hint at the right command (design "Measurement")
    if (f.units) {
        if (items == null) fail("invalid", `goal G-${o.n} has a unit list: aiplan measure G-${o.n} --items <file.json|-> --source "…"`);
        return measureUnitsTx(s, ctx, o, { items, at, source, pilot_event_uid });
    }
    if (items != null) fail("invalid", `G-${o.n} is not a unit list: the measurement is a number (aiplan measure G-${o.n} <number>[/N] --source "…")`);
    outNum(value, "measure");
    if (o.kind === "ratio") { if (total == null) fail("invalid", "measure: the goal is in fractions — a measurement of the form k/N (for example 10/21)"); outTotal(total, "measure"); }
    else if (total != null) fail("invalid", "measure: the goal is in values — no denominator needed");
    npText("measure --source", source, { max: OUTCOME_SOURCE_MAX });
    let atV;
    if (at == null) atV = nowTzMinute();
    else { atV = String(at); if (!pilotNextOk(atV)) fail("invalid", "measure --at: date YYYY-MM-DD or YYYY-MM-DD HH:MM (the plan time zone)"); }
    const who = authorOf(ctx);
    const dup = s.db.prepare("select 1 from outcome_points where outcome_uid = ? and substr(at, 1, 10) = ? and source = ? and value = ? and total is not distinct from ?").get(o.uid, atV.slice(0, 10), source, value, total);
    if (dup) return { id: `G-${o.n}`, n: o.n, at: atV, value, ...(total != null ? { total } : {}), source, duplicate: true };
    const uid = randomUUID();
    s.db.prepare(`insert into outcome_points (uid, outcome_uid, value, total, at, source, pilot_event_uid, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uid, o.uid, value, total, atV, source, pilot_event_uid, who.actor, who.via, who.agent);
    return { ...outWriteResult(s, ctx, o), uid, at: atV, value, ...(total != null ? { total } : {}), source };
}

// goal units: skipping a unit (design "Skip"): only the goal's owner (authz outcome-skip/outcome-unskip), the key must be in the
// last list, a reason is required; it lives in the outcome_unit_marks journal between measurements, unskip removes it (reason optional)
function outUnitKey(key) {
    if (typeof key !== "string" || !key.trim() || key.length > OUT_UNIT_KEY_MAX || /[\p{Cc}]/u.test(key)) fail("invalid", `unit key: a string of 1…${OUT_UNIT_KEY_MAX} characters`);
    return key;
}
function outcomeSkipTx(s, ctx, ref, { key, why } = {}) {
    const o = needOutcome(s, ref);
    allow(s, ctx, "outcome-skip", null, { outcomeOwner: o.owner_user_id });
    const f = outWritable(s, o);
    if (!f.units) fail("conflict", `G-${o.n} is not a unit list: nothing to skip`);
    npText("goal skip --why", why);
    const k = outUnitKey(key);
    const u = outUnits(s, o, f, outcomePts(s.db, o.uid));
    if (!u.lastKeys.has(k)) fail("invalid", `G-${o.n}: unit ${k} is not in the last list (aiplan measure G-${o.n} --items <file.json|-> …)`);
    if (u.skipMap.has(k)) fail("conflict", `G-${o.n}: unit ${k} is already skipped (${u.skipMap.get(k).why ?? "no reason"}) — first aiplan goal unskip G-${o.n} ${k}`);
    const at = nowTzMinute(), uid = randomUUID(), who = authorOf(ctx);
    s.db.prepare(`insert into outcome_unit_marks (uid, outcome_uid, key, ev, why, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, 'skip', ?, ?, ?, ?, ?, ?)`)
        .run(uid, o.uid, k, why, at, new Date().toISOString(), who.actor, who.via, who.agent);
    return { ...outWriteResult(s, ctx, o), uid, at, key: k, skipped: true };
}
function outcomeUnskipTx(s, ctx, ref, { key, why = null } = {}) {
    const o = needOutcome(s, ref);
    allow(s, ctx, "outcome-unskip", null, { outcomeOwner: o.owner_user_id });
    const f = outWritable(s, o);
    if (!f.units) fail("conflict", `G-${o.n} is not a unit list: nothing to bring back`);
    npText("goal unskip --why", why, { need: false });
    const k = outUnitKey(key);
    const u = outUnits(s, o, f, outcomePts(s.db, o.uid));
    if (!u.skipMap.has(k)) fail("conflict", `G-${o.n}: unit ${k} is not skipped`);
    const at = nowTzMinute(), uid = randomUUID(), who = authorOf(ctx);
    s.db.prepare(`insert into outcome_unit_marks (uid, outcome_uid, key, ev, why, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, 'unskip', ?, ?, ?, ?, ?, ?)`)
        .run(uid, o.uid, k, why, at, new Date().toISOString(), who.actor, who.via, who.agent);
    return { ...outWriteResult(s, ctx, o), uid, at, key: k, unskipped: true };
}

// a goal point from a pilot check: a check metric with the measure name of a live goal of kind value linked to the pilot's stage
// takes the same write path as measure (the same source <plan>/P-<n>, the check's day and the check's author, so a repeat does not duplicate).
// A ratio goal is skipped: a pilot metric has no denominator; goal states: for a reached, cancelled goal or another metric name no point is written
function outCheckPoints(s, ctx, itemUid, source, at, pilotEventUid, mets) {
    const writes = [];
    for (const m of mets) {
        for (const o of s.db.prepare("select * from outcomes where metric = ? order by n").all(m.name)) {
            const f = outFolded(s, o);
            // goal units: a converted goal may stay kind value; a number point has no place there (lists only via measure --items)
            if (!outActive(f.state) || o.kind !== "value" || f.units || !f.links.has(itemUid)) continue;
            const r = measureTx(s, ctx, o.uid, { value: m.value, at, source, pilot_event_uid: pilotEventUid });
            if (!r.duplicate) writes.push({ id: `G-${o.n}`, metric: m.name, value: m.value });
        }
    }
    return writes;
}
// "Hanging" rows of goals: the reader's set goal that is stale or late. On the server (there is an account), only in the "own" filter
// (--mine/--own) and only this account's goals; locally (no account), all of them: the base is personal, like the plans in it.
// goal states: a paused goal does not hang ("no measurement" and "due date passed" count only for set goals)
function goalHangRows(s, ctx, mine) {
    if (ctx.actor && !mine) return [];
    const out = [];
    for (const o of outcomesAll(s.db)) {
        if (ctx.actor && o.owner_user_id != null && String(o.owner_user_id) !== ctx.actor.id) continue;
        const f = outFolded(s, o);
        if (f.state !== "set") continue;
        const pts = outcomePts(s.db, o.uid);
        const comp = outcomeComputed(o, f, pts, todayTz(), f.units ? outUnits(s, o, f, pts) : null);
        if (!comp.stale && !comp.late) continue;
        const sorted = [...pts].sort((a, b) => (`${a.at} ${a.recorded_at ?? ""}`).localeCompare(`${b.at} ${b.recorded_at ?? ""}`) || a.id - b.id);
        const since = sorted.length ? String(sorted[sorted.length - 1].at).slice(0, 10) : String(o.at).slice(0, 10);
        const id = `G-${o.n}`, pctText = `${String(comp.pct)} %`;
        const why = comp.late ? `goal ${id}: due ${String(f.due).slice(8, 10)}.${String(f.due).slice(5, 7)} has passed, ${pctText}` : `goal ${id}: no measurement for ${comp.stale} d.`;
        out.push({ plan: null, planTitle: null, key: null, title: f.title, who: null, kind: "goal", since, why, note: null, mr: [], end: null,
            planUid: null, uid: o.uid, goal: { id, title: f.title, pct: comp.pct, ...("stale" in comp ? { stale: comp.stale } : {}), ...("late" in comp ? { late: true } : {}) } });
    }
    return out;
}
// live goals (set and paused) linked to stages: stage uid → [{ id, title, pct }], so the stage panel sees "works toward a goal";
// goal states: a reached or cancelled goal leaves the panel, a paused one stays (work on the stage goes on, the number just does not accumulate)
function outGoalsByItem(s, itemUids) {
    const map = new Map(), want = new Set(itemUids);
    if (!want.size) return map;
    for (const o of outcomesAll(s.db)) {
        const f = outFolded(s, o);
        if (!outActive(f.state)) continue;
        const links = [...f.links].filter((u) => want.has(u));
        if (!links.length) continue;
        const pts = outcomePts(s.db, o.uid);
        const e = { id: `G-${o.n}`, title: f.title, pct: outcomeComputed(o, f, pts, todayTz(), f.units ? outUnits(s, o, f, pts) : null).pct };
        for (const u of links) (map.get(u) ?? map.set(u, []).get(u)).push(e);
    }
    return map;
}

export const outcomeAdd = locked(outcomeAddTx);
export const outcomeAmend = locked(outcomeAmendTx);
export const outcomeClose = locked(outcomeCloseTx);
export const outcomeReach = locked(outcomeReachTx);
export const outcomeCancel = locked(outcomeCancelTx);
export const outcomePause = locked(outcomePauseTx);
export const outcomeResume = locked(outcomeResumeTx);
export const outcomeReopen = locked(outcomeReopenTx);
export const outcomeLink = locked(outcomeLinkTx);
export const outcomeUnlink = locked(outcomeUnlinkTx);
export const measure = locked(measureTx);
export const outcomeSkip = locked(outcomeSkipTx);
export const outcomeUnskip = locked(outcomeUnskipTx);

// ── access to the shared service ────────────────────────────────────────────────────────────────
// The mode is the access_marks journal (on / off, the last record applies; no records means off: the gateway lets people in, as before). When on,
// serve --shared lets in accounts with granted access (the access_grants journal: grant / revoke by account_id, the account's last record) and
// admins (the role from x-acting-roles). Both journals are append-only; the mode and the list are in the base, not in env: switching on and
// adding a person is a write, without editing variables on the host. Only admins may change and read them (authz "access");
// locally without an account, the base's owner
// cards: a card is its own row per (source, ext_id) (one Kaiten card is one row in any base),
// the number C-n is the base's global sequence; field snapshots are appended only when the fields change (the last one applies);
// a stage's link is a journal (card_uid null means removed), the last record of the stage applies; card_links is the back link in the source
// (written elsewhere; here only the table)
export const ACCESS_IDS_MAX = 100;
// an account id is the gateway's opaque id (x-acting-user-id): [\w-]{1,64}, compared as a string (D5)
export const ACCOUNT_ID_RE = /^[\w-]{1,64}$/;
const accessIdOk = (x) => typeof x === "string" && ACCOUNT_ID_RE.test(x);
const accessIdOf = (id) => (typeof id === "string" ? id : typeof id === "number" && Number.isSafeInteger(id) ? String(id) : null);
const accessActive = (db, id) => db.prepare("select ev from access_grants where account_id = ? order by id desc limit 1").get(id)?.ev === "grant";
const accessMark = (db) => db.prepare("select ev, why, at, via, actor_user_id from access_marks order by id desc limit 1").get();
// whether the "by list" mode is on (the last access_marks record is on); no records means off
export const accessOn = (s) => accessMark(s.db)?.ev === "on";
// whether to let an account in when the mode is on: admins always, others by the last access_grants record
export function hasAccess(s, actor) {
    if (!actor) return false;
    if (isAdmin(actor)) return true;
    const id = accessIdOf(actor.id);
    return id != null && accessIdOk(id) && accessActive(s.db, id);
}
function accessIds(cmd, ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > ACCESS_IDS_MAX || !ids.every(accessIdOk)) fail("invalid", `access ${cmd}: account ids are [A-Za-z0-9_-]{1,64}, from 1 to ${ACCESS_IDS_MAX}`);
    return [...new Set(ids)];
}
const accessGrantedCount = (db) => db.prepare("select count(*) n from access_grants g where g.ev = 'grant' and g.id = (select max(x.id) from access_grants x where x.account_id = g.account_id)").get().n;
function accessWrite(s, ctx, ev, { ids, why } = {}) {
    allow(s, ctx, "access");
    const cmd = ev === "grant" ? "add" : "rm";
    const list = accessIds(cmd, ids);
    npText(`access ${cmd} --why`, why);
    const at = nowTzMinute(), who = authorOf(ctx), done = [], unchanged = [];
    for (const id of list) {
        const active = accessActive(s.db, id);
        if (ev === "revoke" && !active && !s.db.prepare("select 1 from access_grants where account_id = ?").get(id)) fail("conflict", `access rm: account ${id} was never granted access`);
        if (active === (ev === "grant")) { unchanged.push(id); continue; }
        s.db.prepare("insert into access_grants (uid, account_id, ev, why, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .run(randomUUID(), id, ev, why, at, new Date().toISOString(), who.actor, who.via, who.agent);
        done.push(id);
    }
    return { at, [ev === "grant" ? "granted" : "revoked"]: done, unchanged };
}
// mode on/off: the same mode is not written (unchanged); granted is how many accounts are in the list (switching on with an empty list lets in only admins)
function accessModeTx(s, ctx, ev, { why } = {}) {
    allow(s, ctx, "access");
    npText(`access ${ev} --why`, why);
    const at = nowTzMinute(), who = authorOf(ctx), granted = accessGrantedCount(s.db);
    if (accessOn(s) === (ev === "on")) return { on: ev === "on", unchanged: true, granted };
    s.db.prepare("insert into access_marks (uid, ev, why, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), ev, why, at, new Date().toISOString(), who.actor, who.via, who.agent);
    return { on: ev === "on", unchanged: false, at, granted };
}
export const accessGrant = locked((s, ctx, b) => accessWrite(s, ctx, "grant", b));
export const accessRevoke = locked((s, ctx, b) => accessWrite(s, ctx, "revoke", b));
export const accessEnable = locked((s, ctx, b) => accessModeTx(s, ctx, "on", b));
export const accessDisable = locked((s, ctx, b) => accessModeTx(s, ctx, "off", b));
// view: the mode (on/off, the last record: when, who, why) and the last record of each account: state, who (the directory key)
// and when, why; the person is found by the directory's account_id
export function accessList(s, ctx) {
    allow(s, ctx, "access");
    const byKey = (id) => (id == null ? null : s.db.prepare("select key from people where account_id = ?").get(String(id))?.key ?? String(id));
    const m = accessMark(s.db);
    const rows = s.db.prepare(`select g.account_id id, g.ev, g.why, g.at, g.via, g.actor_user_id, p.key, p.name, p.email
        from access_grants g left join people p on p.account_id = cast(g.account_id as text)
        where g.id = (select max(x.id) from access_grants x where x.account_id = g.account_id) order by g.account_id`).all()
        .map((r) => ({ id: r.id, active: r.ev === "grant", key: r.key ?? null, name: r.name ?? null, email: r.email ?? null, by: byKey(r.actor_user_id), via: r.via, at: r.at, why: r.why }));
    return { on: m?.ev === "on", mode: m ? { at: m.at, by: byKey(m.actor_user_id), via: m.via, why: m.why } : null, rows };
}

// ── co-owners of a plan ─────────────────────────────────────────────────────────────────────────────
// A plan has one primary owner (plans.owner_user_id) and any number of co-owners: the plan_owner_marks journal (grant / revoke by account, the
// account's last entry applies; append-only). A co-owner has every right of the owner (authz isPlanOwner) except being removed by another
// co-owner: the primary owner is not in the journal, so a plan always keeps it. Granting and revoking: the primary owner, a co-owner and admin
// (authz "owner"). A plan without an owner, a draft (private, its author is its owner) and a mirror take no co-owners.
// the person for owner add|rm: a key, an email or an account id of the directory (a person without an account cannot own)
function ownerPerson(s, what) {
    const w = String(what ?? "").trim();
    if (!w) fail("invalid", 'owner add|rm <plan> <person> --why "…"');
    const row = s.db.prepare("select key, name, email, account_id from people where kind = 'human' and account_id is not null and (key = ? or lower(email) = lower(?) or account_id = ?) order by (key = ?) desc limit 1").get(w, w, w, w);
    if (!row) fail("not_found", `no person ${w.slice(0, 60)} with an account in the directory (a key, an email or an account id; the person appears there on their first login)`);
    return { id: String(row.account_id), key: row.key, name: row.name, email: row.email ?? null };
}
const ownerLast = (db, planUid, id) => db.prepare("select ev from plan_owner_marks where plan_uid = ? and account_id = ? order by id desc limit 1").get(planUid, id)?.ev ?? null;
function ownerPlan(s, ctx, name, cmd) {
    allow(s, ctx, cmd, name);
    const row = planRow(s, name);
    if (!row) fail("not_found", `no plan ${name}`);
    return row;
}
function ownerWrite(s, ctx, ev, name, { person, why } = {}) {
    const row = ownerPlan(s, ctx, name, "owner");
    if (row.draft_of) fail("conflict", `plan ${name} is a draft: its owner is its author, drafts take no co-owners`);
    if (row.mirror_of) fail("conflict", `plan ${name} is a mirror: co-owners are set on the source plan`);
    if (!row.owner_user_id) fail("conflict", `plan ${name} has no owner: everyone may change it, there is nobody to share with`);
    npText(`owner ${ev === "grant" ? "add" : "rm"} --why`, why);
    const p = ownerPerson(s, person), last = ownerLast(s.db, row.uid, p.id);
    if (p.id === String(row.owner_user_id)) fail("conflict", ev === "grant" ? `${p.key} is already the owner of plan ${name}` : `${p.key} is the primary owner of plan ${name}: not removed (transfer or ask an admin)`);
    if (ev === "revoke" && last == null) fail("conflict", `${p.key} is not a co-owner of plan ${name}`);
    if ((last === "grant") === (ev === "grant")) return { plan: name, person: p.key, id: p.id, unchanged: true };
    const at = nowTzMinute(), who = authorOf(ctx);
    s.db.prepare("insert into plan_owner_marks (uid, plan_uid, account_id, ev, why, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), row.uid, p.id, ev, why, at, new Date().toISOString(), who.actor, who.via, who.agent);
    return { plan: name, person: p.key, id: p.id, [ev === "grant" ? "granted" : "revoked"]: true, at };
}
export const ownerAdd = locked((s, ctx, name, b) => ownerWrite(s, ctx, "grant", name, b));
export const ownerRemove = locked((s, ctx, name, b) => ownerWrite(s, ctx, "revoke", name, b));
// the plan view's field owners: the primary owner and the co-owners by directory key; only when the plan has co-owners (readers of a single-owner plan see nothing new)
function ownersField(s, name) {
    const r = planRow(s, name), ids = coOwnerIds(r);
    if (!ids.length || !r.owner_user_id) return {};
    const k = (id) => s.db.prepare("select key from people where account_id = ?").get(String(id))?.key ?? null;
    return { owners: { owner: k(r.owner_user_id), co: ids.map(k).filter(Boolean) } };
}
// view: the primary owner, the current co-owners (who granted, when, why) and whether the viewer may grant and revoke
export function ownerList(s, ctx, name) {
    const row = ownerPlan(s, ctx, name, "ls");
    const byId = (id) => (id == null ? null : s.db.prepare("select key, name, email from people where account_id = ?").get(String(id)) ?? null);
    const key = (id) => (id == null ? null : byId(id)?.key ?? String(id));
    const co = s.db.prepare(`select g.account_id id, g.at, g.why, g.via, g.actor_user_id from plan_owner_marks g where g.plan_uid = ? and g.ev = 'grant'
        and g.id = (select max(x.id) from plan_owner_marks x where x.plan_uid = g.plan_uid and x.account_id = g.account_id) order by g.id`).all(row.uid)
        .map((r) => ({ id: r.id, key: byId(r.id)?.key ?? null, name: byId(r.id)?.name ?? null, by: key(r.actor_user_id), via: r.via, at: r.at, why: r.why }));
    const o = byId(row.owner_user_id);
    return { plan: name, owner: row.owner_user_id == null ? null : { id: String(row.owner_user_id), key: o?.key ?? null, name: o?.name ?? null }, co,
        can: !!row.owner_user_id && !row.draft_of && !row.mirror_of && !authorize(ctx.actor, "owner", row) };
}

// ── spaces: a tree above plans (plan-spaces) ──────────────────────────────────────────────────────
// An address is root/team/sub (the first segment may be left out). The role in a space is spaces.mjs roleIn; every right is a flag of the role
// (authz ROLE_RIGHTS). No actor (the local mode) may do everything. A space the actor cannot see is "no space" (not_found), not "forbidden".
const SPACE_KEY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const spaceByUid = (db, uid) => db.prepare("select uid, key, parent_uid, title, note, visibility, owner_user_id, created_at, removed_at from spaces where uid = ?").get(uid) ?? null;
// the address of a space by its uid (the path of keys from root)
function spaceAddr(db, uid) {
    const keys = []; let cur = uid ?? ROOT_UID;
    for (let i = 0; cur && i < 64; i++) { const r = db.prepare("select key, parent_uid from spaces where uid = ?").get(cur); if (!r) break; keys.unshift(r.key); cur = r.parent_uid; }
    return keys.join("/");
}
// the address as the actor may see it: an ancestor that is closed to them is shown as "…" (a grant on a nested space does not reveal its parent)
function spaceAddrFor(s, ctx, uid) {
    if (!ctx.actor) return spaceAddr(s.db, uid);
    const m = spaceModel(s, ctx), keys = [];
    let cur = uid ?? ROOT_UID;
    for (let i = 0; cur && i < 64; i++) { const r = spaceByUid(s.db, cur); if (!r) break; keys.unshift(roleIn(m, ctx.actor, cur) == null ? "…" : r.key); cur = r.parent_uid; }
    return keys.join("/");
}
// the space by address; an invisible one is not found
function spaceFind(s, ctx, addr) {
    const parts = String(addr ?? "").trim().replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    if (!parts.length) fail("invalid", "a space address is root/team/…");
    if (parts[0] !== "root") parts.unshift("root");
    let row = s.db.prepare("select uid, key, parent_uid, title, note, visibility, owner_user_id, created_at, removed_at from spaces where parent_uid is null").get();
    for (const k of parts.slice(1)) {
        row = s.db.prepare("select uid, key, parent_uid, title, note, visibility, owner_user_id, created_at, removed_at from spaces where parent_uid = ? and key = ? and removed_at is null").get(row.uid, k);
        if (!row) fail("not_found", `no space ${parts.join("/")}`);
    }
    if (ctx.actor && roleIn(spaceModel(s, ctx), ctx.actor, row.uid) == null) fail("not_found", `no space ${parts.join("/")}`);
    return row;
}
// the role in the space has the right (the local mode has all)
function spaceNeed(s, ctx, uid, right, what) {
    if (!ctx.actor) return;
    const role = roleIn(spaceModel(s, ctx), ctx.actor, uid);
    if (!can(role, right)) fail("forbidden", `no rights: ${what} in space ${spaceAddr(s.db, uid)} needs the role with "${right}" (now: ${role ?? "none"})`, { authz: true });
}
const spaceMark = (s, ctx, uid, ev, value, why) => { const who = authorOf(ctx);
    s.db.prepare("insert into space_marks (uid, space_uid, ev, value, why, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), uid, ev, value ?? null, why, nowTzMinute(), new Date().toISOString(), who.actor, who.via, who.agent); };
export const spaceAdd = locked((s, ctx, { parent = "root", key, title, visibility = "open", note = null } = {}) => {
    const par = spaceFind(s, ctx, parent);
    spaceNeed(s, ctx, par.uid, "subspace", "a subspace");
    if (!SPACE_KEY_RE.test(String(key ?? ""))) fail("invalid", "space key: lowercase letters, digits and dashes, up to 40, not starting with a dash");
    if (!["open", "closed"].includes(visibility)) fail("invalid", "visibility is open or closed");
    if (s.db.prepare("select 1 from spaces where parent_uid = ? and key = ? and removed_at is null").get(par.uid, key)) fail("conflict", `space ${spaceAddr(s.db, par.uid)}/${key} already exists`);
    const uid = randomUUID();
    s.db.prepare("insert into spaces (uid, key, parent_uid, title, note, visibility, owner_user_id, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(uid, key, par.uid, npText("space title", title ?? key), note, visibility, ctx.actor?.id ?? null, new Date().toISOString());
    return { space: spaceAddr(s.db, uid), uid, visibility };
});
function spaceGrantWrite(s, ctx, ev, addr, { person, role, why } = {}) {
    const sp = spaceFind(s, ctx, addr);
    spaceNeed(s, ctx, sp.uid, "grant", "granting roles");
    npText(`space ${ev} --why`, why);
    if (ev === "grant" && !ROLES.includes(role)) fail("invalid", `role is one of ${ROLES.join(", ")}`);
    const p = ownerPerson(s, person), pu = s.db.prepare("select uid from people where account_id = ?").get(p.id)?.uid;
    if (!pu) fail("not_found", `no person ${p.key} in the directory`);
    const last = s.db.prepare("select ev, role from space_grants where space_uid = ? and person_uid = ? order by id desc limit 1").get(sp.uid, pu);
    if (ev === "revoke" && last?.ev !== "grant") fail("conflict", `${p.key} has no role in space ${spaceAddr(s.db, sp.uid)}`);
    if (ev === "grant" && last?.ev === "grant" && last.role === role) return { space: spaceAddr(s.db, sp.uid), person: p.key, role, unchanged: true };
    const who = authorOf(ctx);
    s.db.prepare("insert into space_grants (uid, space_uid, person_uid, role, ev, why, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), sp.uid, pu, role ?? last.role, ev, why, nowTzMinute(), new Date().toISOString(), who.actor, who.via, who.agent);
    return { space: spaceAddr(s.db, sp.uid), person: p.key, ...(ev === "grant" ? { role, granted: true } : { revoked: true }) };
}
export const spaceGrant = locked((s, ctx, addr, b) => spaceGrantWrite(s, ctx, "grant", addr, b));
export const spaceRevoke = locked((s, ctx, addr, b) => spaceGrantWrite(s, ctx, "revoke", addr, b));
const spaceRoot = (s, sp, what) => { if (!sp.parent_uid) fail("conflict", `the root space cannot be ${what}`); };
export const spaceSetVisibility = locked((s, ctx, addr, visibility, { why } = {}) => {
    if (!["open", "closed"].includes(visibility)) fail("invalid", "visibility is open or closed");
    const sp = spaceFind(s, ctx, addr); spaceRoot(s, sp, visibility === "closed" ? "closed" : "reopened"); spaceNeed(s, ctx, sp.uid, "space-admin", visibility === "closed" ? "closing" : "opening");
    npText("space --why", why);
    if (sp.visibility === visibility) return { space: spaceAddr(s.db, sp.uid), visibility, unchanged: true };
    s.db.prepare("update spaces set visibility = ? where uid = ?").run(visibility, sp.uid);
    spaceMark(s, ctx, sp.uid, visibility === "closed" ? "close" : "open", null, why);
    return { space: spaceAddr(s.db, sp.uid), visibility };
});
export const spaceRename = locked((s, ctx, addr, { key, title, why } = {}) => {
    const sp = spaceFind(s, ctx, addr); spaceNeed(s, ctx, sp.uid, "space-admin", "renaming");
    npText("space rename --why", why);
    if (key != null) {
        spaceRoot(s, sp, "renamed");
        if (!SPACE_KEY_RE.test(String(key))) fail("invalid", "space key: lowercase letters, digits and dashes, up to 40");
        if (s.db.prepare("select 1 from spaces where parent_uid = ? and key = ? and removed_at is null and uid <> ?").get(sp.parent_uid, key, sp.uid)) fail("conflict", `space ${key} already exists next to it`);
    }
    if (key == null && title == null) fail("invalid", "space rename: --key and/or --title");
    s.db.prepare("update spaces set key = ?, title = ? where uid = ?").run(key ?? sp.key, title != null ? npText("space title", title) : sp.title, sp.uid);
    spaceMark(s, ctx, sp.uid, "rename", JSON.stringify({ key: key ?? sp.key, title: title ?? sp.title, was: { key: sp.key, title: sp.title } }), why);
    return { space: spaceAddr(s.db, sp.uid) };
});
export const spaceMove = locked((s, ctx, addr, to, { why } = {}) => {
    const sp = spaceFind(s, ctx, addr), dest = spaceFind(s, ctx, to);
    spaceRoot(s, sp, "moved"); spaceNeed(s, ctx, sp.uid, "space-admin", "moving"); spaceNeed(s, ctx, dest.uid, "space-admin", "moving into");
    npText("space move --why", why);
    for (let c = dest.uid, i = 0; c && i < 64; i++, c = spaceByUid(s.db, c)?.parent_uid) if (c === sp.uid) fail("conflict", "a space cannot be moved into itself or its own subspace");
    if (s.db.prepare("select 1 from spaces where parent_uid = ? and key = ? and removed_at is null and uid <> ?").get(dest.uid, sp.key, sp.uid)) fail("conflict", `space ${sp.key} already exists in ${spaceAddr(s.db, dest.uid)}`);
    const was = spaceAddr(s.db, sp.uid);
    s.db.prepare("update spaces set parent_uid = ? where uid = ?").run(dest.uid, sp.uid);
    spaceMark(s, ctx, sp.uid, "move", was, why);
    return { space: spaceAddr(s.db, sp.uid), was };
});
export const spaceRemove = locked((s, ctx, addr, { why } = {}) => {
    const sp = spaceFind(s, ctx, addr); spaceRoot(s, sp, "removed"); spaceNeed(s, ctx, sp.uid, "space-admin", "removing");
    npText("space rm --why", why);
    if (s.db.prepare("select 1 from spaces where parent_uid = ? and removed_at is null").get(sp.uid)) fail("conflict", `space ${spaceAddr(s.db, sp.uid)} has subspaces: move or remove them first`);
    if (s.db.prepare("select 1 from plans where space_uid = ?").get(sp.uid)) fail("conflict", `space ${spaceAddr(s.db, sp.uid)} has plans: move them first`);
    const a = spaceAddr(s.db, sp.uid);
    s.db.prepare("update spaces set removed_at = ?, removed_key = key where uid = ?").run(new Date().toISOString(), sp.uid);
    spaceMark(s, ctx, sp.uid, "remove", a, why);
    return { space: a, removed: true };
});
// the spaces the actor sees, with their role and the number of plans straight in them
export function spaceList(s, ctx) {
    const model = spaceModel(s, ctx), out = [];
    const cnt = new Map();
    for (const r of s.db.prepare(`select coalesce(space_uid, ?) u, owner_user_id, visibility, space_uid, ${coCol("p").replace(/ as co_owners$/, "")} as co_owners from plans p`).all(ROOT_UID))
        if (vis(s, ctx, r)) cnt.set(r.u, (cnt.get(r.u) ?? 0) + 1);
    for (const r of s.db.prepare("select uid, title, visibility from spaces where removed_at is null").all()) {
        const role = ctx.actor ? roleIn(model, ctx.actor, r.uid) : "admin";
        if (role != null) out.push({ space: spaceAddrFor(s, ctx, r.uid), title: r.title, visibility: r.visibility, role, plans: cnt.get(r.uid) ?? 0 });
    }
    return out.sort((a, b) => a.space.localeCompare(b.space));
}
export function spaceShow(s, ctx, addr) {
    const sp = spaceFind(s, ctx, addr), role = ctx.actor ? roleIn(spaceModel(s, ctx), ctx.actor, sp.uid) : "admin";
    const roles = s.db.prepare(`select p.key, g.role, g.why, g.at from space_grants g join people p on p.uid = g.person_uid where g.space_uid = ? and g.ev = 'grant'
        and g.id = (select max(x.id) from space_grants x where x.space_uid = g.space_uid and x.person_uid = g.person_uid) order by g.id`).all(sp.uid);
    // the journal carries addresses and plan names: only for those who administer the space
    const log = can(role, "space-admin") || !ctx.actor ? s.db.prepare("select ev, value, why, at from space_marks where space_uid = ? order by id").all(sp.uid) : [];
    const subs = s.db.prepare("select uid from spaces where parent_uid = ? and removed_at is null").all(sp.uid)
        .filter((r) => !ctx.actor || roleIn(spaceModel(s, ctx), ctx.actor, r.uid) != null).map((r) => spaceAddrFor(s, ctx, r.uid)).sort();
    return { space: spaceAddrFor(s, ctx, sp.uid), title: sp.title, note: sp.note, visibility: sp.visibility, role, roles, subspaces: subs, log,
        plans: s.db.prepare(`select name, owner_user_id, visibility, space_uid, ${coCol("p").replace(/ as co_owners$/, "")} as co_owners from plans p where coalesce(space_uid, ?) = ? order by created_at`).all(ROOT_UID, sp.uid)
            .filter((r) => vis(s, ctx, r)).map((r) => r.name) };
}
// move a plan between spaces: a PM in both, or the plan owner with DEV or more in the target (design 0.2)
export const planMoveSpace = locked((s, ctx, name, to, { why } = {}) => {
    allow(s, ctx, "ls", name);
    const row = planRow(s, name), dest = spaceFind(s, ctx, to);
    npText("move --why", why);
    if (row.draft_of || row.mirror_of) fail("conflict", `plan ${name} is a draft or a mirror: it moves with its source`);
    const from = row.space_uid ?? ROOT_UID;
    if (from === dest.uid) return { plan: name, space: spaceAddr(s.db, dest.uid), unchanged: true };
    if (ctx.actor) {
        const m = spaceModel(s, ctx), a = roleIn(m, ctx.actor, from), b = roleIn(m, ctx.actor, dest.uid);
        const pm = can(a, "structure") && can(b, "structure"), own = ownsPlan(row, ctx.actor) && can(b, "plan-create");
        if (!pm && !own) fail("forbidden", `no rights: moving plan ${name} needs PM in both spaces or the plan owner with DEV in ${spaceAddr(s.db, dest.uid)}`, { authz: true });
    }
    s.db.prepare("update plans set space_uid = ? where uid = ?").run(dest.uid, row.uid);
    spaceMark(s, ctx, dest.uid, "move", `plan:${name}`, why);
    return { plan: name, space: spaceAddr(s.db, dest.uid), was: spaceAddr(s.db, from) };
});

// ── boards and board cards (plan-kanban) ──────────────────────────────────────────────────────────
// A board lives in a space and has its own columns; a card (K-<n>) is its own entity on a board. Everything is an append-only journal (migration 004):
// the board's columns and the card's fields are folded from marks in journal order (the last mark of a field wins). The role of the space decides:
// reading — any role, cards (create, edit, move, comment) — "card-move", the board and its columns — "board". The position in a column is a fractional
// rank string inside the `place` mark (a move writes one mark and leaves the neighbours alone). A card may point at a stage of a plan (`stage`).
export const KCARD_RE = /^K-([1-9]\d{0,8})$/i;
const BOARD_KEY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/, COL_KEY_RE = /^[a-z0-9][a-z0-9-]{0,29}$/, LABEL_RE = /^[^\s,][^,]{0,29}$/;
const DEFAULT_COLS = ["To do", "Doing", "Done"], KTEXT_MAX = 20000, KDUE_RE = /^\d{4}-\d{2}-\d{2}$/;
const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "col";
// a rank strictly between a and b (null: no bound); digits 0-9a-z, a result never ends with the lowest digit
const RANK_D = "0123456789abcdefghijklmnopqrstuvwxyz";
export function rankMid(a, b) {
    a = a ?? ""; let out = "", tight = b != null;
    for (let i = 0; i < 200; i++) {
        const lo = i < a.length ? RANK_D.indexOf(a[i]) : 0, hi = tight && i < b.length ? RANK_D.indexOf(b[i]) : RANK_D.length;
        if (hi - lo > 1) return out + RANK_D[Math.floor((lo + hi) / 2)];
        out += RANK_D[lo]; if (hi > lo) tight = false;
    }
    fail("conflict", "rank space exhausted: rebalance the column");
}
const wmark = (s, ctx, table, idcol, uid, ev, value, why) => { const who = authorOf(ctx);
    s.db.prepare(`insert into ${table} (uid, ${idcol}, ev, value, why, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), uid, ev, value == null ? null : typeof value === "string" ? value : JSON.stringify(value), why ?? null, nowTzMinute(), new Date().toISOString(), who.actor, who.via, who.agent); };
const bmark = (s, ctx, buid, ev, value, why) => wmark(s, ctx, "board_marks", "board_uid", buid, ev, value, why);
const kmark = (s, ctx, kuid, ev, value, why) => wmark(s, ctx, "kcard_marks", "kcard_uid", kuid, ev, value, why);
const jparse = (v) => { try { return JSON.parse(v); } catch { return null; } };
// the board's folded state: title, archived, columns in order
function boardState(db, buid) {
    const st = { title: null, archived: false, columns: [] };
    for (const m of db.prepare("select ev, value from board_marks where board_uid = ? order by id").all(buid)) {
        const v = m.ev === "title" || m.ev === "archive" || m.ev === "restore" ? m.value : jparse(m.value) ?? {};
        if (m.ev === "title") st.title = v; else if (m.ev === "archive") st.archived = true; else if (m.ev === "restore") st.archived = false;
        else if (m.ev === "col-add") { const c = { key: v.key, title: v.title, wip: v.wip ?? null }; const i = v.after ? st.columns.findIndex((x) => x.key === v.after) : -1; st.columns.splice(v.after && i >= 0 ? i + 1 : st.columns.length, 0, c); }
        else if (m.ev === "col-rename") { const c = st.columns.find((x) => x.key === v.key); if (c) c.title = v.title; }
        else if (m.ev === "col-wip") { const c = st.columns.find((x) => x.key === v.key); if (c) c.wip = v.wip ?? null; }
        else if (m.ev === "col-move") { const i = st.columns.findIndex((x) => x.key === v.key); if (i >= 0) { const [c] = st.columns.splice(i, 1); const j = v.after ? st.columns.findIndex((x) => x.key === v.after) : -1; st.columns.splice(v.after && j >= 0 ? j + 1 : 0, 0, c); } }
        else if (m.ev === "col-rm") st.columns = st.columns.filter((x) => x.key !== v.key);
    }
    return st;
}
// a board by "<space>/<key>" or "<key>" (in the root); one the actor cannot see is not found
function boardFind(s, ctx, addr) {
    const a = String(addr ?? "").trim().replace(/^\/+|\/+$/g, ""), i = a.lastIndexOf("/"), key = a.slice(i + 1);
    if (!key) fail("invalid", "a board is <space>/<key>");
    const sp = spaceFind(s, ctx, i < 0 ? "root" : a.slice(0, i));
    const b = s.db.prepare("select uid, key, space_uid from boards where space_uid = ? and key = ?").get(sp.uid, key);
    if (!b) fail("not_found", `no board ${spaceAddr(s.db, sp.uid)}/${key}`);
    return { ...b, space: spaceAddr(s.db, sp.uid) };
}
// a column is found by its key first: titles may repeat, keys never do
const colOf = (st, ref) => { const r = String(ref ?? "").toLowerCase(); const c = st.columns.find((x) => x.key === r) ?? st.columns.find((x) => x.title.toLowerCase() === r); if (!c) fail("not_found", `no column ${ref} (${st.columns.map((x) => x.key).join(", ")})`); return c; };
export const boardAdd = locked((s, ctx, { space = "root", key, title, columns = null } = {}) => {
    const sp = spaceFind(s, ctx, space); spaceNeed(s, ctx, sp.uid, "board", "creating a board");
    if (!BOARD_KEY_RE.test(String(key ?? ""))) fail("invalid", "board key: lowercase letters, digits and dashes, up to 40");
    if (s.db.prepare("select 1 from boards where space_uid = ? and key = ?").get(sp.uid, key)) fail("conflict", `board ${spaceAddr(s.db, sp.uid)}/${key} already exists`);
    const cols = columns ?? DEFAULT_COLS; if (!Array.isArray(cols) || !cols.length || cols.length > 30) fail("invalid", "columns: 1…30 titles");
    const keys = new Set(), list = cols.map((t) => { const title = npText("column title", String(t)); let k = slug(title), n = 2; while (keys.has(k)) k = `${slug(title)}-${n++}`; keys.add(k); return { key: k, title }; });
    const uid = randomUUID(), who = authorOf(ctx);
    s.db.prepare("insert into boards (uid, space_uid, key, created_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?)").run(uid, sp.uid, key, new Date().toISOString(), who.actor, who.via, who.agent);
    bmark(s, ctx, uid, "title", npText("board title", title ?? key), null);
    for (const c of list) bmark(s, ctx, uid, "col-add", c, null);
    return { board: `${spaceAddr(s.db, sp.uid)}/${key}`, columns: list.map((c) => c.key) };
});
function boardRows(s, ctx) {
    const out = [];
    for (const b of s.db.prepare("select uid, key, space_uid from boards order by id").all()) {
        if (ctx.actor && roleIn(spaceModel(s, ctx), ctx.actor, b.space_uid ?? ROOT_UID) == null) continue;
        out.push(b);
    }
    return out;
}
export function boardList(s, ctx, { archived = false } = {}) {
    const n = new Map(s.db.prepare("select board_uid u, count(*) c from kcards group by 1").all().map((r) => [r.u, Number(r.c)]));
    return boardRows(s, ctx).map((b) => ({ b, st: boardState(s.db, b.uid) })).filter((x) => archived || !x.st.archived)
        .map((x) => ({ board: `${spaceAddrFor(s, ctx, x.b.space_uid)}/${x.b.key}`, title: x.st.title, columns: x.st.columns.map((c) => c.key), cards: n.get(x.b.uid) ?? 0, ...(x.st.archived ? { archived: true } : {}) }));
}
function boardWrite(s, ctx, addr, fn) {
    const b = boardFind(s, ctx, addr); spaceNeed(s, ctx, b.space_uid, "board", "changing a board");
    const st = boardState(s.db, b.uid); return fn(b, st) ?? { board: `${b.space}/${b.key}` };
}
export const boardSet = locked((s, ctx, addr, { title, archive, why } = {}) => boardWrite(s, ctx, addr, (b) => {
    if (title != null) bmark(s, ctx, b.uid, "title", npText("board title", title), why);
    if (archive === true) bmark(s, ctx, b.uid, "archive", "1", why); if (archive === false) bmark(s, ctx, b.uid, "restore", "1", why);
}));
export const colAdd = locked((s, ctx, addr, { title, after = null, wip = null } = {}) => boardWrite(s, ctx, addr, (b, st) => {
    title = npText("column title", title); let k = slug(title), n = 2; while (st.columns.some((c) => c.key === k)) k = `${slug(title)}-${n++}`;
    if (st.columns.length >= 30) fail("conflict", "a board has up to 30 columns");
    const w = wip == null ? null : Number.isInteger(wip) && wip >= 1 && wip <= 999 ? wip : fail("invalid", "wip: an integer 1…999");
    bmark(s, ctx, b.uid, "col-add", { key: k, title, wip: w, after: after ? colOf(st, after).key : null }, null); return { board: `${b.space}/${b.key}`, column: k };
}));
export const colRename = locked((s, ctx, addr, col, { title } = {}) => boardWrite(s, ctx, addr, (b, st) => { bmark(s, ctx, b.uid, "col-rename", { key: colOf(st, col).key, title: npText("column title", title) }, null); }));
export const colMove = locked((s, ctx, addr, col, { after = null } = {}) => boardWrite(s, ctx, addr, (b, st) => { const c = colOf(st, col); bmark(s, ctx, b.uid, "col-move", { key: c.key, after: after ? colOf(st, after).key : null }, null); }));
export const colWip = locked((s, ctx, addr, col, { wip = null } = {}) => boardWrite(s, ctx, addr, (b, st) => {
    const c = colOf(st, col); if (wip != null && !(Number.isInteger(wip) && wip >= 1 && wip <= 999)) fail("invalid", "wip: an integer 1…999");
    bmark(s, ctx, b.uid, "col-wip", { key: c.key, wip }, null); }));
export const colRemove = locked((s, ctx, addr, col) => boardWrite(s, ctx, addr, (b, st) => {
    const c = colOf(st, col); if (st.columns.length <= 1) fail("conflict", "a board keeps at least one column");
    const held = cardsOfBoard(s.db, b.uid).filter((k) => !k.archived && k.col === c.key);
    if (held.length) fail("conflict", `column ${c.key} holds ${held.length} card(s): move them first`);
    bmark(s, ctx, b.uid, "col-rm", { key: c.key }, null); }));
// the cards of a board, folded: fields by the last mark, the place (column, rank), comment count
function cardsOfBoard(db, buid, only = null) {
    const rows = db.prepare(`select uid, n, created_at, actor_user_id, via from kcards where board_uid = ? ${only ? "and n = ?" : ""} order by id`).all(...(only ? [buid, only] : [buid]));
    if (!rows.length) return [];
    const byUid = new Map(rows.map((r) => [r.uid, { n: r.n, key: `K-${r.n}`, uid: r.uid, created_at: r.created_at, title: null, body: null, assignee: null, due: null, labels: [], col: null, rank: "", stage: null, mirror: null, archived: false, comments: 0 }]));
    const ph = rows.map(() => "?").join(", ");
    for (const m of db.prepare(`select kcard_uid u, ev, value from kcard_marks where kcard_uid in (${ph}) order by id`).all(...rows.map((r) => r.uid))) {
        const c = byUid.get(m.u); if (!c) continue;
        if (m.ev === "labels") c.labels = jparse(m.value) ?? []; else if (m.ev === "place") { const v = jparse(m.value) ?? {}; c.col = v.col ?? null; c.rank = v.rank ?? ""; }
        else if (m.ev === "archive") c.archived = true; else if (m.ev === "restore") c.archived = false; else c[m.ev] = m.value;
    }
    for (const r of db.prepare(`select kcard_uid u, count(*) n from kcard_comments where kcard_uid in (${ph}) group by 1`).all(...rows.map((x) => x.uid))) byUid.get(r.u).comments = Number(r.n);
    return [...byUid.values()];
}
function kcardFind(s, ctx, ref, right = "read") {
    const m = KCARD_RE.exec(String(ref ?? "").trim()); if (!m) fail("invalid", "a card is K-<n>");
    const r = s.db.prepare("select k.uid, k.board_uid, b.space_uid, b.key bkey from kcards k join boards b on b.uid = k.board_uid where k.n = ?").get(Number(m[1]));
    if (!r || (ctx.actor && roleIn(spaceModel(s, ctx), ctx.actor, r.space_uid) == null)) fail("not_found", `no card K-${m[1]}`);
    if (right !== "read") spaceNeed(s, ctx, r.space_uid, right, "changing a card");
    const card = cardsOfBoard(s.db, r.board_uid, Number(m[1]))[0];
    return { ...r, card, st: boardState(s.db, r.board_uid) };
}
const kDue = (v) => (v == null || v === "" || v === "-" ? null : KDUE_RE.test(String(v)) ? String(v) : fail("invalid", "due: YYYY-MM-DD"));
function kLabels(v) {
    const l = (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean);
    if (l.length > 20 || l.some((x) => !LABEL_RE.test(x))) fail("invalid", "labels: up to 20, each up to 30 characters, no commas");
    return [...new Set(l)];
}
function kAssignee(s, v) {
    if (v == null || v === "" || v === "-") return null;
    const p = s.db.prepare("select key from people where key = ?").get(String(v)); if (!p) fail("not_found", `no person ${String(v).slice(0, 40)} in the directory`);
    return p.key;
}
// the rank at the end of a column, or after / before a given card
function placeRank(s, cards, col, selfN, { after = null, before = null } = {}) {
    const inCol = cards.filter((c) => !c.archived && c.col === col && c.n !== selfN).sort((x, y) => (x.rank < y.rank ? -1 : x.rank > y.rank ? 1 : x.n - y.n));
    if (after != null || before != null) {
        const ref = KCARD_RE.exec(String(after ?? before)); const i = ref ? inCol.findIndex((c) => c.n === Number(ref[1])) : -1;
        if (i < 0) fail("not_found", `card ${after ?? before} is not in column ${col}`);
        return after != null ? rankMid(inCol[i].rank, inCol[i + 1]?.rank ?? null) : rankMid(inCol[i - 1]?.rank ?? null, inCol[i].rank);
    }
    return rankMid(inCol.at(-1)?.rank ?? null, null);
}
export const cardAdd = locked((s, ctx, addr, { title, body = null, col = null, assignee = null, due = null, labels = null, after = null, before = null, stage = null, ref = null } = {}) => {
    const b = boardFind(s, ctx, addr); spaceNeed(s, ctx, b.space_uid, "card-move", "adding a card");
    const st = boardState(s.db, b.uid); if (st.archived) fail("conflict", "the board is archived");
    // create with a reference: the reference is looked up before the card is made — a retry returns the card it already points at (existed: true)
    const rv = ref == null ? null : parseRef(ref, "kcard add --ref");
    if (rv) { const hit = extRefRow(s.db, rv.kind, rv.ext_id); if (hit) return refCreateHit(s, ctx, hit, "kcard", (t) => ({ card: t.card, board: t.board, column: t.col })); }
    const c = col == null ? st.columns[0] : colOf(st, col); if (!c) fail("conflict", "the board has no columns");
    const t = npText("card title", title), uid = randomUUID(), who = authorOf(ctx), n = s.db.prepare("select coalesce(max(n), 0) + 1 n from kcards").get().n;
    const cards = cardsOfBoard(s.db, b.uid), held = cards.filter((k) => !k.archived && k.col === c.key).length;
    s.db.prepare("insert into kcards (uid, n, board_uid, created_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?)").run(uid, n, b.uid, new Date().toISOString(), who.actor, who.via, who.agent);
    kmark(s, ctx, uid, "title", t, null);
    if (body != null) kmark(s, ctx, uid, "body", npText("card body", String(body), { max: KTEXT_MAX }), null);
    const a = kAssignee(s, assignee), d = kDue(due), l = labels == null ? [] : kLabels(labels);
    if (a) kmark(s, ctx, uid, "assignee", a, null); if (d) kmark(s, ctx, uid, "due", d, null); if (l.length) kmark(s, ctx, uid, "labels", l, null);
    if (stage != null) kmark(s, ctx, uid, "stage", stageUid(s, ctx, stage), null);
    kmark(s, ctx, uid, "place", { col: c.key, rank: placeRank(s, cards, c.key, -1, { after, before }) }, null);
    // the reference is written with the card in the same transaction (a unique violation aborts it, the caller retries once)
    if (rv) insertExtRef(s.db, rv.kind, rv.ext_id, "kcard", uid, authorOf(ctx));
    return { card: `K-${n}`, board: `${b.space}/${b.key}`, column: c.key, ...(c.wip && held + 1 > c.wip ? { wip_exceeded: true } : {}) };
});
function stageUid(s, ctx, ref) {
    const [plan, key] = String(ref).split("/"); if (!plan || !key) fail("invalid", "a stage is <plan>/<key>");
    allow(s, ctx, "ls", plan);
    if (!planRow(s, plan)) fail("not_found", `no plan ${plan}`); // the same text as for a hidden plan: no probing which plans exist
    const it = s.db.prepare("select uid from items where plan = ? and key = ? and removed_at is null").get(plan, key); if (!it) fail("not_found", `no stage ${ref}`);
    return it.uid;
}
export const cardSet = locked((s, ctx, ref, { title, body, assignee, due, labels, addLabels, rmLabels, stage, why } = {}) => {
    const k = kcardFind(s, ctx, ref, "card-move"), c = k.card, did = [];
    if (title !== undefined) { kmark(s, ctx, k.uid, "title", npText("card title", title), why); did.push("title"); }
    if (body !== undefined) { kmark(s, ctx, k.uid, "body", body === null || body === "-" ? "" : npText("card body", String(body), { max: KTEXT_MAX }), why); did.push("body"); }
    if (assignee !== undefined) { kmark(s, ctx, k.uid, "assignee", kAssignee(s, assignee) ?? "", why); did.push("assignee"); }
    if (due !== undefined) { kmark(s, ctx, k.uid, "due", kDue(due) ?? "", why); did.push("due"); }
    if (labels !== undefined || addLabels || rmLabels) {
        let l = labels !== undefined ? kLabels(labels) : c.labels; if (addLabels) l = [...new Set([...l, ...kLabels(addLabels)])]; if (rmLabels) { const r = new Set(kLabels(rmLabels)); l = l.filter((x) => !r.has(x)); }
        if (l.length > 20) fail("invalid", "labels: up to 20"); kmark(s, ctx, k.uid, "labels", l, why); did.push("labels");
    }
    if (stage !== undefined) { kmark(s, ctx, k.uid, "stage", stage === null || stage === "-" ? "" : stageUid(s, ctx, stage), why); did.push("stage"); }
    if (!did.length) fail("invalid", "card set: nothing to change (--title --body --assignee --due --labels --add-label --rm-label --stage)");
    return { card: c.key, changed: did };
});
export const cardMove = locked((s, ctx, ref, { col, after = null, before = null, why } = {}) => {
    const k = kcardFind(s, ctx, ref, "card-move"), c = k.card; if (c.archived) fail("conflict", `card ${c.key} is archived`);
    const target = colOf(k.st, col ?? c.col), cards = cardsOfBoard(s.db, k.board_uid);
    const rank = placeRank(s, cards, target.key, c.n, { after, before });
    const held = cards.filter((x) => !x.archived && x.col === target.key && x.n !== c.n).length;
    kmark(s, ctx, k.uid, "place", { col: target.key, rank }, why);
    return { card: c.key, column: target.key, was: c.col, ...(target.wip && held + 1 > target.wip ? { wip_exceeded: true } : {}) };
});
export const cardComment = locked((s, ctx, ref, text) => {
    const k = kcardFind(s, ctx, ref, "card-move"), who = authorOf(ctx);
    s.db.prepare("insert into kcard_comments (uid, kcard_uid, text, at, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), k.uid, npText("comment", String(text ?? ""), { max: KTEXT_MAX }), nowTzMinute(), new Date().toISOString(), who.actor, who.via, who.agent);
    return { card: k.card.key, comments: k.card.comments + 1 };
});
export const cardArchive = locked((s, ctx, ref, { restore = false, why } = {}) => {
    const k = kcardFind(s, ctx, ref, "card-move"); if (k.card.archived === !restore) return { card: k.card.key, unchanged: true };
    kmark(s, ctx, k.uid, restore ? "restore" : "archive", "1", why);
    if (restore) { const cols = k.st.columns; const col = cols.some((c) => c.key === k.card.col) ? k.card.col : cols[0]?.key; kmark(s, ctx, k.uid, "place", { col, rank: placeRank(s, cardsOfBoard(s.db, k.board_uid), col, k.card.n) }, why); }
    return { card: k.card.key, [restore ? "restored" : "archived"]: true };
});
// the board with its cards by columns; filters: col, assignee (key or "me"), label, dueBefore, overdue, q (text), archived
export function boardView(s, ctx, addr, f = {}) {
    const b = boardFind(s, ctx, addr), st = boardState(s.db, b.uid), today = todayTz();
    const me = ctx.actor?.key ?? null, q = f.q ? String(f.q).toLowerCase() : null;
    let cards = cardsOfBoard(s.db, b.uid).filter((c) => (f.archived ? c.archived : !c.archived));
    if (q) {
        const txt = new Map(); for (const r of s.db.prepare("select k.n, c.text from kcard_comments c join kcards k on k.uid = c.kcard_uid where k.board_uid = ?").all(b.uid)) txt.set(r.n, `${txt.get(r.n) ?? ""} ${r.text}`);
        cards = cards.filter((c) => `${c.key} ${c.title} ${c.body ?? ""} ${txt.get(c.n) ?? ""}`.toLowerCase().includes(q));
    }
    if (f.assignee) { const a = f.assignee === "me" ? me : String(f.assignee); cards = cards.filter((c) => a != null && c.assignee === a); } // "me" without an account — nobody's cards, not the unassigned ones
    if (f.label) cards = cards.filter((c) => c.labels.includes(String(f.label)));
    if (f.dueBefore) cards = cards.filter((c) => c.due && c.due < String(f.dueBefore));
    if (f.overdue) cards = cards.filter((c) => c.due && c.due < today);
    const cmp = (x, y) => (x.rank < y.rank ? -1 : x.rank > y.rank ? 1 : x.n - y.n);
    const col = (k) => cards.filter((c) => c.col === k).sort(cmp).map((c) => ({ card: c.key, title: c.title, assignee: c.assignee || null, due: c.due || null, ...(c.due && c.due < today ? { overdue: true } : {}), labels: c.labels, comments: c.comments, stage: c.stage || null }));
    const columns = st.columns.map((c) => { const list = col(c.key); return { key: c.key, title: c.title, wip: c.wip, cards: list, ...(c.wip && list.length > c.wip ? { over: true } : {}) }; });
    const known = new Set(st.columns.map((c) => c.key)), lost = cards.filter((c) => !known.has(c.col));
    return { board: `${spaceAddrFor(s, ctx, b.space_uid)}/${b.key}`, title: st.title, ...(st.archived ? { archived: true } : {}), columns, ...(lost.length ? { unplaced: lost.map((c) => c.key) } : {}), can: { card: !ctx.actor || can(roleIn(spaceModel(s, ctx), ctx.actor, b.space_uid), "card-move"), board: !ctx.actor || can(roleIn(spaceModel(s, ctx), ctx.actor, b.space_uid), "board") } };
}
export function cardShow(s, ctx, ref) {
    const k = kcardFind(s, ctx, ref), c = k.card;
    const marks = s.db.prepare(`select m.ev, m.value, m.why, m.at, p.key by, m.via, m.actor_agent agent from kcard_marks m left join people p on p.account_id = m.actor_user_id where m.kcard_uid = ? order by m.id`).all(k.uid);
    const comments = s.db.prepare(`select c.text, c.at, p.key by, c.via from kcard_comments c left join people p on p.account_id = c.actor_user_id where c.kcard_uid = ? order by c.id`).all(k.uid);
    const col = k.st.columns.find((x) => x.key === c.col);
    return { card: c.key, board: k.bkey, title: c.title, body: c.body || null, column: col?.title ?? c.col, assignee: c.assignee || null, due: c.due || null, labels: c.labels, stage: c.stage || null, ...cardStageRef(s, ctx, c.stage), archived: c.archived, created_at: c.created_at, comments, history: marks };
}
// the readable address of a card's stage ({ stage_ref: "<plan>/<key>", stage_title }) — only if the reader may see that plan (the same rule as
// stageUid: allow "ls") and the stage is not removed; otherwise nothing, so a hidden plan does not reveal its name or its stage's
function cardStageRef(s, ctx, uid) {
    if (!uid) return {};
    const it = s.db.prepare("select plan, key, title from items where uid = ? and removed_at is null").get(uid); if (!it) return {};
    try { allow(s, ctx, "ls", it.plan); } catch (e) { if (e?.code === "forbidden" || e?.code === "not_found") return {}; throw e; }
    return { stage_ref: `${it.plan}/${it.key}`, stage_title: it.title };
}

// ── external references (ext_refs): (kind, ext_id) → target, a plan, a stage or a board card by uid ────────────────
// An agent that turns an outside thing (a chat thread, an issue) into a plan, a stage or a card must be able to retry safely: init, add and
// kcard add take --ref <kind>:<ext_id> and write the object with the reference in one transaction; a repeated call with the same reference
// returns the existing object with existed: true instead of making a second one. ref <kind>:<ext_id> looks the target up, ref add <target>
// <ref> attaches a reference to an existing object, ref ls <target> lists an object's references. One external id points to at most one
// target, forever (the unique index on (kind, ext_id)); a removed target stays referenced and is returned with its removed state, so a retry
// never re-creates something that was deliberately removed. The journal is append-only (migration 006): a reference is never re-pointed, a
// mistake is fixed by a new external id.
const REF_KIND_RE = /^[a-z][a-z0-9-]{0,31}$/;
// "<kind>:<ext_id>": the first ":" splits it, ext_id may itself contain ":". kind is a short slug of the source system (mm-post, gitlab-issue),
// ext_id the source's own id (1…200 characters, no control characters)
function parseRef(ref, what = "ref") {
    const str = String(ref ?? ""), i = str.indexOf(":");
    if (i < 0) fail("invalid", `${what}: a reference is <kind>:<ext_id> (kind: lowercase letters, digits and dashes, up to 32; ext_id: 1…200 characters)`);
    const kind = str.slice(0, i), extId = str.slice(i + 1);
    if (!REF_KIND_RE.test(kind)) fail("invalid", `${what}: kind «${kind.slice(0, 40)}» is lowercase letters, digits and dashes, up to 32, starting with a letter`);
    if (!extId || extId.length > 200 || /[\x00-\x1f\x7f]/.test(extId)) fail("invalid", `${what}: ext_id is 1…200 characters without control characters`);
    return { kind, ext_id: extId };
}
const extRefRow = (db, kind, extId) => db.prepare("select uid, kind, ext_id, target_type, target_uid, recorded_at, actor_user_id, via, actor_agent from ext_refs where kind = ? and ext_id = ?").get(kind, extId) ?? null;
const insertExtRef = (db, kind, extId, type, targetUid, who) => {
    db.prepare("insert into ext_refs (uid, kind, ext_id, target_type, target_uid, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), kind, extId, type, targetUid, new Date().toISOString(), who.actor, who.via ?? null, who.agent);
};
// the target of a reference row as the actor sees it: { type, uid, plan?, title?, key?, card?, board?, col?, removed? }; null when the target
// row is gone or invisible to the actor (a not_found, the same text as a missing reference — no leak that it exists). A removed stage is
// returned with removed: true: it does not hide, so a retry never re-creates something that was deliberately removed. Visibility is as for
// show: the plan (resolvePlan), the stage through its plan, the card through the role in the board's space (as kcardFind)
function refTarget(s, ctx, row) {
    const uid = row.target_uid;
    if (row.target_type === "plan") {
        const p = s.db.prepare("select name, title from plans where uid = ?").get(uid);
        if (!p || !resolvePlan(s, ctx, p.name)) return null;
        return { type: "plan", uid, plan: p.name, title: p.title };
    }
    if (row.target_type === "stage") {
        const i = s.db.prepare("select plan, key, removed_at, removed_key from items where uid = ?").get(uid);
        if (!i || !resolvePlan(s, ctx, i.plan)) return null;
        return { type: "stage", uid, plan: i.plan, key: i.removed_at ? (i.removed_key ?? i.key) : i.key, removed: i.removed_at != null };
    }
    const k = s.db.prepare("select n, board_uid from kcards where uid = ?").get(uid);
    const b = k && s.db.prepare("select space_uid, key from boards where uid = ?").get(k.board_uid);
    if (!k || !b) return null;
    if (ctx.actor && roleIn(spaceModel(s, ctx), ctx.actor, b.space_uid) == null) return null;
    return { type: "kcard", uid, plan: null, card: `K-${k.n}`, board: `${spaceAddr(s.db, b.space_uid)}/${b.key}`, col: cardsOfBoard(s.db, k.board_uid, k.n)[0]?.col ?? null };
}
// a target address <plan> | <plan>/<key> | K-<n> → { type, uid, plan?, key?, card?, board?, col? }. mode "read": the target must be visible
// to the actor (as for show); mode "write": the right to change the target — the structure right for a plan or stage (the same check as
// rename/set: a closed plan and a mirror are refused) and the card edit right for a K-card
function refTargetAt(s, ctx, addr, mode) {
    const a = String(addr ?? "").trim();
    if (!a) fail("invalid", "a target is <plan>, <plan>/<key> or K-<n>");
    if (KCARD_RE.test(a)) {
        const k = kcardFind(s, ctx, a, mode === "write" ? "card-move" : "read");
        return { type: "kcard", uid: k.uid, plan: null, card: k.card.key, board: `${spaceAddr(s.db, k.space_uid)}/${k.bkey}`, col: k.card.col ?? null };
    }
    const i = a.indexOf("/");
    if (i < 0) {
        // a plan: write — the structure right as for rename/set; read — visible as for show (a uuid or a former name resolves too)
        if (mode === "write") { openPlan(s, ctx, "set", a); return { type: "plan", uid: planRow(s, a).uid, plan: a }; }
        const rp = resolvePlan(s, ctx, a); if (!rp) fail("not_found", `no plan ${a}`);
        return { type: "plan", uid: rp.uid, plan: rp.name };
    }
    // a stage of the plan; the write path is the same entry as set (openPlan "set" + need), the read path only the plan's visibility
    const plan = a.slice(0, i), key = a.slice(i + 1);
    let p;
    if (mode === "write") p = openPlan(s, ctx, "set", plan).plan;
    else { const rp = resolvePlan(s, ctx, plan); if (!rp) fail("not_found", `no plan ${plan}`); p = loadPlan(s.db, rp.name); }
    const k = need(p, key, s);
    return { type: "stage", uid: p.items.find((x) => x.key === k).uid, plan: p.name, key: k };
}
// a create with a reference that already exists: the same target type and visible to the actor → the object as the command returns it, plus
// existed: true (arguments that differ from the existing object are ignored: the caller asked "make sure it exists"); a different target type
// → conflict; the target invisible or gone → not_found (the same text as a missing reference, no leak that it exists)
function refCreateHit(s, ctx, row, type, shape) {
    if (row.target_type !== type) fail("conflict", `${row.kind}:${row.ext_id} already refers to a ${row.target_type}`);
    const t = refTarget(s, ctx, row);
    if (!t) fail("not_found", `no reference ${row.kind}:${row.ext_id}`);
    return { ...shape(t), existed: true, ...(t.removed ? { removed: true } : {}) };
}
// the stage a found reference points at, as add returns it: the loaded plan's stage (the internal uid is not part of the answer);
// a removed stage with its last key and the removed mark — the retry returns it, never re-creates it
const stageHit = (s, t) => {
    if (t.removed) return { plan: t.plan, key: t.key };
    const { uid: _u, ...i } = loadPlan(s.db, t.plan).items.find((x) => x.uid === t.uid) ?? { key: t.key };
    return { plan: t.plan, ...i };
};
// ref <kind>:<ext_id> → { kind, ext_id, type, uid, plan, key?, card?, removed?, recorded_at, author }; visibility as for show, a removed
// target is returned with its removed state; a missing reference and an invisible target are the same not_found
export function refFind(s, ctx, ref) {
    const { kind, ext_id } = parseRef(ref);
    const row = extRefRow(s.db, kind, ext_id);
    const t = row && refTarget(s, ctx, row);
    if (!t) fail("not_found", `no reference ${kind}:${ext_id}`);
    return { kind, ext_id, type: t.type, uid: t.uid, plan: t.plan ?? null, ...(t.title != null ? { title: t.title } : {}), ...(t.key != null ? { key: t.key } : {}),
        ...(t.card != null ? { card: t.card, board: t.board, col: t.col } : {}), ...(t.removed ? { removed: true } : {}), recorded_at: row.recorded_at, author: authors(s).of(row) };
}
// ref add <target> <ref>: attach a reference to an existing object. Existing reference to the same target → no-op, existed: true;
// to another target → conflict (one external id points to at most one target, forever)
export const refAdd = locked((s, ctx, target, ref) => {
    const { kind, ext_id } = parseRef(ref);
    const t = refTargetAt(s, ctx, target, "write");
    const row = extRefRow(s.db, kind, ext_id);
    if (row) {
        if (row.target_uid !== t.uid) fail("conflict", `${kind}:${ext_id} already refers to a ${row.target_type}`);
        return { kind, ext_id, type: t.type, uid: t.uid, existed: true };
    }
    insertExtRef(s.db, kind, ext_id, t.type, t.uid, authorOf(ctx));
    return { kind, ext_id, type: t.type, uid: t.uid };
});
// ref ls <target> → [{ kind, ext_id, recorded_at, author }]: the references of a plan, a stage or a card, in the order they were written
export function refList(s, ctx, target) {
    const t = refTargetAt(s, ctx, target, "read");
    return s.db.prepare("select kind, ext_id, recorded_at, actor_user_id, via, actor_agent from ext_refs where target_uid = ? order by id").all(t.uid)
        .map((r) => ({ kind: r.kind, ext_id: r.ext_id, recorded_at: r.recorded_at, author: authors(s).of(r) }));
}
// the plan's and its stages' references for export and sync: { kind, ext_id, type, uid, recorded_at }, in the order they were written.
// A card's reference goes with the board export if one exists, otherwise only through ref; after — the cursor (id), export passes 0 (all)
function exportRefs(db, name, after = 0) {
    return db.prepare(`select uid ref_uid, kind, ext_id, target_type, target_uid, recorded_at, actor_user_id, via, actor_agent from ext_refs
        where id > ? and target_type in ('plan', 'stage') and target_uid in (select uid from plans where name = ? union all select uid from items where plan = ?)
        order by id`).all(after, name, name)
        .map((r) => ({ kind: r.kind, ext_id: r.ext_id, type: r.target_type, uid: r.target_uid, recorded_at: r.recorded_at, ref_uid: r.ref_uid,
            actor_user_id: r.actor_user_id, via: r.via, actor_agent: r.actor_agent }));
}
// the plan's reference cursor (sync's max/cursor x): the id of the last reference of the plan or of its stages
const extRefsMax = (db, name) => db.prepare(`select coalesce(max(id), 0) m from ext_refs
    where target_type in ('plan', 'stage') and target_uid in (select uid from plans where name = ? union all select uid from items where plan = ?)`).get(name, name).m;
// the plan's promise journal rows for export and sync (like exportRefs): the whole record with its uid and authorship, in the order it was
// written. The targets are the plan, its stages and its questions; plan_uid is the join (questions carry no uid in the export's target map)
function exportPromises(db, name, after = 0) {
    return db.prepare(`select ${PROMISE_COLS} from promises where id > ? and plan_uid = (select uid from plans where name = ?) order by id`).all(after, name);
}
// the plan's promise cursor (sync's max/cursor w): the id of the last promise record of the plan
const promisesMax = (db, name) => db.prepare("select coalesce(max(id), 0) m from promises where plan_uid = (select uid from plans where name = ?)").get(name).m;

// ── promises (promises journal, 009): the effort in hours and a promised deadline with its time zone, of a plan, a stage or a question ──
// The last record of a target is its current promise; a record with both fields empty withdraws it; the earlier ones are its history
// ("the promise was moved from 15.12 18:00 to 17.12 12:00, why: …"). A field not given keeps its value: promiseSet copies the previous
// values into the new row, so the last row is always complete. The journal is append-only: a promise is never re-pointed, a mistake is
// fixed by a new record. Hours never move the forecast (the calendar runs on dur); they are an estimate of work, shown and summed.
const PROMISE_COLS = "uid, target_type, target_uid, hours, due, due_tz, why, recorded_at, actor_user_id, via, actor_agent";
// the plan's promises, oldest first; a unit of the readScope cache like the other journals (a write drops the cache anyway)
const promiseRowsOf = (db, pu) => smemo(db, `pm|${pu}`, () => db.prepare(`select ${PROMISE_COLS} from promises where plan_uid = ? order by id`).all(pu));
// target uid → the current promise (the last record of the target); a withdrawal (both fields empty) removes the target
function currentPromises(db, pu) {
    const out = new Map();
    for (const r of promiseRowsOf(db, pu)) { if (r.hours == null && r.due == null) out.delete(r.target_uid); else out.set(r.target_uid, r); }
    return out;
}
const lastPromiseOf = (rows, targetUid) => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i].target_uid === targetUid) return rows[i]; return null; };
// the promise as a view or an answer shows it: the hours, the moment with its zone and the label of the moment ("15.12 18:00 MSK")
const promiseView = (r) => ({ hours: r.hours, due: r.due, due_tz: r.due_tz, by: r.due ? dueLabel(r.due, r.due_tz) : null });
// the promise against the forecast: "passed" (the promise has passed) or "forecast" (the forecast end day is later than the promise's day)
const promiseLateOf = (r, endDay, nowMs) => (!r?.due ? null : Date.parse(r.due) < nowMs ? "passed" : endDay != null && endDay > tzDay(Date.parse(r.due)) ? "forecast" : null);
// the promise's moment against now and the forecast end day, for the hanging rows (rules 1–2) and the question's "decide by" (rule 4)
const promInfo = (r, nowMs) => (!r?.due ? null : { ms: Date.parse(r.due), pday: tzDay(Date.parse(r.due)), passed: Date.parse(r.due) < nowMs, by: dueLabel(r.due, r.due_tz), extra: { due: r.due, due_tz: r.due_tz, hours: r.hours, by: dueLabel(r.due, r.due_tz) } });
const insertPromise = (db, { type, uid, pu, hours, due, due_tz, why }, who, { recordedAt = new Date().toISOString() } = {}) => {
    db.prepare("insert into promises (uid, target_type, target_uid, plan_uid, hours, due, due_tz, why, recorded_at, actor_user_id, via, actor_agent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), type, uid, pu, hours, due, due_tz, why, recordedAt, who.actor, who.via ?? null, who.agent);
};
// parseDue (tz.mjs) refuses with an Error of code "invalid"; the core refuses with its own PlanError
const parseDueC = (text, what) => {
    try { return parseDue(text); } catch (e) { if (e?.code === "invalid") fail("invalid", `${what}: ${e.message}`); throw e; }
};
// --hours / --due at creation (init, add, ask): the promise record with why "set at creation"; null when there is nothing to write
const CREATION_WHY = "set at creation";
function creationPromise(hours, due, what) {
    if (hours == null && due == null) return null;
    if (hours != null && (typeof hours !== "number" || !Number.isFinite(hours) || hours <= 0 || hours > 10000)) fail("invalid", `${what} --hours: a number more than 0 and not more than 10000`);
    const pr = due == null ? null : parseDueC(due, `${what} --due`);
    if (hours == null && !pr) return null; // nothing to write ("none" withdraws what was never set)
    return { hours: hours ?? null, due: pr?.due ?? null, due_tz: pr?.due_tz ?? null, why: CREATION_WHY };
}
const hoursOk = (hours, what) => {
    if (hours !== undefined && hours !== null && (typeof hours !== "number" || !Number.isFinite(hours) || hours <= 0 || hours > 10000)) fail("invalid", `${what} --hours: a number more than 0 and not more than 10000`);
};
// the incoming promises journal of an import: the rows export carries, as they were recorded (uid, target, the row's own authorship)
function promisesShape(prms) {
    if (!Array.isArray(prms)) fail("invalid", "promises is an array");
    for (const r of prms) {
        if (!isObj(r) || !isStr(r.uid) || !["plan", "stage", "question"].includes(r.target_type) || !isStr(r.target_uid) || !isStr(r.why) || !isStr(r.recorded_at)
            || (r.hours != null && !(typeof r.hours === "number" && Number.isFinite(r.hours) && r.hours > 0 && r.hours <= 10000))
            || !optStr(r.due) || !optStr(r.due_tz) || !optStr(r.actor_user_id) || !optStr(r.via) || !optStr(r.actor_agent))
            fail("invalid", "a promise is { uid, target_type (plan, stage or question), target_uid, hours?, due?, due_tz?, why, recorded_at, actor_user_id?, via?, actor_agent? }");
    }
}
// the target of a promise: the plan (neither key nor question), a stage by key, a question by its id (Q-<n>, <n>) or uid —
// as answer/redirect resolve a question (needQuestion). The right is checked by the caller (promiseSet: the structure right or the
// question's author/addressee; the reads below: as for show)
function promiseTargetAt(s, ctx, name, { key = null, question = null } = {}) {
    if (key != null && question != null) fail("invalid", "promise: the target is the plan, a stage (--key) or a question — not two at once");
    const { plan } = openPlan(s, ctx, "show", name);
    if (question != null) { const q = needQuestion(s, name, question); return { plan, uid: q.uid }; }
    if (key != null) { const k = need(plan, key, s); return { plan, uid: plan.items.find((i) => i.key === k).uid }; }
    return { plan, uid: plan.uid };
}
// promise <target> [--hours N] [--due "<when>"] --why "…": one record; a field not given keeps its value, --due none (or null)
// withdraws the due, both fields empty withdraw the promise. The hours are not for a question. The right: the structure right for
// a plan or a stage (STRUCT_CMDS, like set); for a question its author, its addressee or whoever may change the plan's structure (like answer)
export const promiseSet = locked((s, ctx, name, { key = null, question = null, hours, due, why } = {}) => {
    if (key != null && question != null) fail("invalid", "promise: the target is the plan, a stage (--key) or a question — not two at once");
    qText("promise --why", why);
    const isQ = question != null;
    const { plan } = isQ ? openPlan(s, ctx, "promise", name, { auth: "ask" }) : openPlan(s, ctx, "promise", name);
    let type, uid;
    if (isQ) {
        const q = needQuestion(s, name, question);
        allow(s, ctx, "promise", name, { ...questionRights(q), question: true });
        type = "question"; uid = q.uid;
    } else if (key != null) {
        type = "stage"; uid = plan.items.find((i) => i.key === need(plan, key, s)).uid;
    } else { type = "plan"; uid = plan.uid; }
    if (isQ && hours != null) fail("invalid", "promise: a question has no hours — the effort is a plan's or a stage's");
    hoursOk(hours, "promise");
    let dueIso, dueTz;
    if (due !== undefined) { const pr = due == null ? null : parseDueC(due, "promise --due"); dueIso = pr?.due ?? null; dueTz = pr?.due_tz ?? null; }
    const prev = lastPromiseOf(promiseRowsOf(s.db, plan.uid), uid);
    const h = hours === undefined ? prev?.hours ?? null : hours;
    const du = due === undefined ? prev?.due ?? null : dueIso;
    const dz = due === undefined ? prev?.due_tz ?? null : dueTz;
    insertPromise(s.db, { type, uid, pu: plan.uid, hours: h, due: du, due_tz: dz, why }, authorOf(ctx));
    return { hours: h, due: du, due_tz: dz, ...(h == null && du == null ? { withdrawn: true } : {}) };
});
// the current promise of a target (as promiseSet's target): { hours, due, due_tz, by } | null; a withdrawn promise is null
export function promiseOf(s, ctx, name, target = {}) {
    const t = promiseTargetAt(s, ctx, name, target);
    const r = currentPromises(s.db, t.plan.uid).get(t.uid);
    return r ? promiseView(r) : null;
}
// the promise's history: every record of the target, oldest first, with the author of each (as refFind / snapList)
export function promiseHistory(s, ctx, name, target = {}) {
    const t = promiseTargetAt(s, ctx, name, target);
    const A = authors(s);
    return promiseRowsOf(s.db, t.plan.uid).filter((r) => r.target_uid === t.uid)
        .map((r) => ({ uid: r.uid, hours: r.hours, due: r.due, due_tz: r.due_tz, why: r.why, recorded_at: r.recorded_at, author: A.of(r) }));
}
// the promises journal of a plan in a batch (warmReads): pm| is the same answer as the single query of promiseRowsOf
function warmPromises(db, uids) {
    const c = scache(db); if (!c) return;
    const miss = [...new Set(uids)].filter((u) => u != null && !c.has(`pm|${u}`)); if (!miss.length) return;
    const ph = miss.map(() => "?").join(", ");
    const by = new Map(miss.map((u) => [u, []]));
    for (const r of db.prepare(`select plan_uid pu, ${PROMISE_COLS} from promises where plan_uid in (${ph}) order by plan_uid, id`).all(...miss))
        by.get(r.pu)?.push(Object.fromEntries(Object.entries(r).filter(([k]) => k !== "pu")));
    for (const u of miss) c.set(`pm|${u}`, by.get(u));
}

// ── cards: their own entity, for now a mirror of Kaiten cards ─────────────────────────────
// The core does not call Kaiten: the caller brings the snapshot (the CLI via kaiten.mjs with ITS OWN key, the REST route in the body, Kaiten by webhook),
// the core checks the form, creates the card by (source, ext_id) and writes the journal. The right to link/unlink is like editing a stage: the holder
// (the stage's assignee) or the plan owner (authz "card-link" / "card-unlink"); the chat bridge has none (there is no route in BRIDGE_ROUTES).
// The result of a snapshot/back link can be written by any account that can see the plan with this card's stage (cardRecorderOk). The service has NO
// Kaiten key: the key is only with the person running the CLI (PLAN_KAITEN_TOKEN / KAITEN_TOKEN);
// its value never gets into the base, the output or error texts
export const CARD_RE = /^C-([1-9]\d{0,8})$/;
const CARD_SOURCE = "kaiten", CARD_EXT_RE = /^[1-9]\d{0,14}$/;
const CARD_STATE = new Set(["queued", "in_progress", "done"]), CARD_VIA = new Set(["link", "poll", "hook"]);
const SNAP_CMP = ["title", "type", "board", "column", "state", "members", "due", "src_updated_at"];
const CARD_FIELD_MAX = 1000, CARD_MEMBER_MAX = 500;
// a card's address in the plan: PLAN_PUBLIC_URL (what the reader sees) + /c/C-<n>; not set — PLAN_URL (the service as this process reaches it)
export const PLAN_APP = String(process.env.PLAN_URL ?? "").trim();
export function planCardUrl(n, { env = process.env } = {}) {
    const base = String(env.PLAN_PUBLIC_URL ?? "").trim();
    return `${(base || PLAN_APP).replace(/\/+$/, "")}/c/C-${n}`;
}
// a Kaiten card (a raw API response or a webhook body) → a snapshot: the same fields for fetchCard and the webhook, so that a card looks
// the same wherever it came from; no card object or no id in the body gives null (the webhook silently ignores it); no network calls
export function kaitenCardSnap(d) {
    if (!isObj(d) || d.id == null) return null;
    const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : null);
    const COL_STATE = { 1: "queued", 2: "in_progress", 3: "done" };
    const members = (Array.isArray(d.users) ? d.users : Array.isArray(d.members) ? d.members : [])
        .map((u) => ({ id: str(u?.id ?? u?.user_id), name: str(u?.name ?? u?.full_name) })).filter((m) => m.id !== null);
    const colType = Number(d.column?.type ?? d.column_type);
    return { ext_id: String(d.id), url: str(d.url ?? d.html_url), title: str(d.name ?? d.title), type: str(d.type ?? d.card_type),
        board: str(d.board?.name ?? d.board_name), column: str(d.column?.name ?? d.column_name), state: COL_STATE[colType] ?? null,
        members, due: str(d.due_date ?? d.due), src_updated_at: str(d.updated_at ?? d.src_updated_at) };
}
// snapshot fields: non-empty strings or nothing; members: [{ id, name? }] → a json string; at/via only on carried-over snapshots
function snapFields(x) {
    if (!isObj(x)) fail("invalid", "card: the snapshot is an object");
    const f = (v, name) => { if (v == null) return null; if (typeof v !== "string") fail("invalid", `card: ${name} is a string`); const t = v.trim(); if (t.length > CARD_FIELD_MAX) fail("invalid", `card: ${name} up to ${CARD_FIELD_MAX} characters`); return t || null; };
    const state = x.state == null ? null : (CARD_STATE.has(x.state) ? x.state : fail("invalid", "card: state is queued | in_progress | done"));
    let members = null;
    if (x.members != null) {
        if (!Array.isArray(x.members) || x.members.length > CARD_MEMBER_MAX) fail("invalid", `card: members is an array of up to ${CARD_MEMBER_MAX}`);
        members = x.members.length ? JSON.stringify(x.members.map((m, j) => {
            if (!isObj(m) || m.id == null || String(m.id).length > 64) fail("invalid", `card: members[${j}] is { id, name? }`);
            return { id: String(m.id), name: f(m.name, `members[${j}].name`) };
        })) : null;
    }
    if (x.at != null && !isStr(x.at)) fail("invalid", "card: at is a string");
    if (x.via != null && !CARD_VIA.has(x.via)) fail("invalid", "card: via is link | poll | hook");
    return { at: x.at ?? null, url: f(x.url, "url"), title: f(x.title, "title"), type: f(x.type, "type"), board: f(x.board, "board"), column: f(x.column, "column"),
        state, members, due: f(x.due, "due"), src_updated_at: f(x.src_updated_at, "src_updated_at"), via: x.via ?? null };
}
// the snapshot of a link operation: the card's ext_id is required (the rest is as it came from Kaiten)
function cardSnapOk(snap) {
    if (!isObj(snap) || !isStr(snap.ext_id) || !CARD_EXT_RE.test(snap.ext_id)) fail("invalid", "card: the snapshot is { ext_id, url?, title?, ... } (the caller reads Kaiten)");
    return { ...snapFields(snap), ext_id: snap.ext_id };
}
// a card by (source, ext_id): if present, its own row; if not, it is created (with the brought uid/n, if they are free in this base:
// a move and a mirror keep the C-n address when it is not taken)
function ensureCardRow(db, { source = CARD_SOURCE, ext_id, url = null }, keep = {}) {
    const c = db.prepare("select * from cards where source = ? and ext_id = ?").get(source, ext_id);
    if (c) return c;
    const uid = keep.uid && !db.prepare("select 1 from cards where uid = ?").get(keep.uid) ? keep.uid : randomUUID();
    const n = Number.isSafeInteger(keep.n) && keep.n > 0 && !db.prepare("select 1 from cards where n = ?").get(keep.n) ? keep.n : db.prepare("select coalesce(max(n), 0) + 1 n from cards").get().n;
    db.prepare("insert into cards (uid, n, source, ext_id, url, created_at) values (?, ?, ?, ?, ?, ?)")
        .run(uid, n, source, ext_id, url ?? null, keep.created_at ?? new Date().toISOString());
    return db.prepare("select * from cards where uid = ?").get(uid);
}
const cardSnapOf = (db, cardUid) => db.prepare("select * from card_snaps where card_uid = ? order by id desc limit 1").get(cardUid) ?? null;
const snapSame = (a, b) => a && SNAP_CMP.every((f) => (a[f] ?? null) === (b[f] ?? null));
function insertCardSnap(db, cardUid, v, { ignore = false } = {}) {
    return db.prepare(`insert into card_snaps (card_uid, at, title, type, board, "column", state, members, due, src_updated_at, via)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`)
        .run(cardUid, v.at, v.title, v.type, v.board, v.column, v.state, v.members, v.due, v.src_updated_at, v.via).changes;
}
// a record of a stage's link to a card: card_uid null means removal; the uid is its own (a move and a mirror carry the record's address)
function insertCardLink(db, { uid = null, item_uid, card_uid, at, why }, who, { ignore = false, recordedAt = new Date().toISOString() } = {}) {
    return db.prepare(`insert into item_cards (uid, item_uid, card_uid, at, why, recorded_at, actor_user_id, via, actor_agent)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?)${ignore ? " on conflict do nothing" : ""}`)
        .run(uid ?? randomUUID(), item_uid, card_uid, at, why ?? null, recordedAt, who.actor, who.via, who.agent).changes;
}
const curCardLink = (db, itemUid) => db.prepare("select * from item_cards where item_uid = ? order by id desc limit 1").get(itemUid) ?? null;
// the stage's holder is the account of the stage's assignee (a person of this base), like a pilot's assignee (pilotRights)
const cardHolder = (db, item) => (item?.uid ? db.prepare("select p.account_id s from items i join people p on p.uid = i.who_uid where i.uid = ?").get(item.uid)?.s ?? null : null);
// link: the card is created/found, a snapshot only if the fields changed (via=link); a stage already with another card is refused
// without move; with the same one there is nothing to change (the snapshot may have been updated); a move is two journal records (removal and the new link)
// link rights are checked before reading Kaiten (the service does not call Kaiten for someone who may not link, and does not tell them whether the card exists)
export function cardLinkCheck(s, ctx, name, key) {
    const { plan } = openPlan(s, ctx, "card-link", name, { auth: "show" });
    const k = need(plan, key, s);
    allow(s, ctx, "card-link", name, { holder: cardHolder(s.db, plan.items.find((x) => x.key === k)) });
}
function cardLinkTx(s, ctx, name, key, { snap = null, why = null, move = false } = {}) {
    const v = cardSnapOk(snap);
    const { plan } = openPlan(s, ctx, "card-link", name, { auth: "show" });
    const k = need(plan, key, s);
    const i = plan.items.find((x) => x.key === k);
    allow(s, ctx, "card-link", name, { holder: cardHolder(s.db, i) });
    npText("card link --why", why);
    if (typeof move !== "boolean") fail("invalid", "card link: move — true | false");
    const had = !!s.db.prepare("select 1 from cards where source = ? and ext_id = ?").get(CARD_SOURCE, v.ext_id);
    const card = ensureCardRow(s.db, { ext_id: v.ext_id, url: v.url });
    const prev = cardSnapOf(s.db, card.uid), changed = !prev || !snapSame(prev, v);
    const at = nowTzMinute();
    if (changed) insertCardSnap(s.db, card.uid, { ...v, at, via: "link" });
    const out = { plan: name, key: k, at, cardUid: card.uid, card: { n: card.n, title: v.title, column: v.column, state: v.state, url: v.url } };
    const last = curCardLink(s.db, i.uid);
    if (last?.card_uid === card.uid) return { ...out, noop: true, ...(changed ? { snapChanged: true } : {}) };
    let moved = null;
    if (last?.card_uid) {
        const other = s.db.prepare("select n, ext_id from cards where uid = ?").get(last.card_uid);
        if (!move) fail("conflict", `stage ${name}/${k} is already linked to C-${other.n} (Kaiten ${other.ext_id}) — to move: aiplan card link ${name}/${k} <card> --move --why "…"`);
        insertCardLink(s.db, { item_uid: i.uid, card_uid: null, at, why }, authorOf(ctx));
        moved = { from: other.n, fromUid: last.card_uid };
    }
    insertCardLink(s.db, { item_uid: i.uid, card_uid: card.uid, at, why }, authorOf(ctx));
    return { ...out, ...(moved ? { moved } : {}), ...(changed ? { snapChanged: true } : {}), ...(!had ? { created: true } : {}) };
}
// unlinking is a new journal record (card_uid null), earlier ones do not change; if not linked, it is refused
function cardUnlinkTx(s, ctx, name, key, { why = null } = {}) {
    const { plan } = openPlan(s, ctx, "card-unlink", name, { auth: "show" });
    const k = need(plan, key, s);
    const i = plan.items.find((x) => x.key === k);
    allow(s, ctx, "card-unlink", name, { holder: cardHolder(s.db, i) });
    npText("card unlink --why", why);
    const last = curCardLink(s.db, i.uid);
    if (!last?.card_uid) fail("conflict", `${name}/${k} is not linked to a card — nothing to unlink`);
    const card = s.db.prepare("select * from cards where uid = ?").get(last.card_uid);
    const uid = randomUUID(), at = nowTzMinute();
    insertCardLink(s.db, { uid, item_uid: i.uid, card_uid: null, at, why }, authorOf(ctx));
    return { plan: name, key: k, at, uid, was: card.n, wasUid: card.uid, title: cardSnapOf(s.db, card.uid)?.title ?? null };
}
export const cardLink = locked(cardLinkTx);
export const cardUnlink = locked(cardUnlinkTx);
// ── the back link in Kaiten and rereading: the core knows the state (how many links are in force
// and the last card_links record), the request to Kaiten itself is made by kaiten.mjs; the core makes no network calls ────────────────────────
// the state of a card's back link: how many are in force (the stage's last record points to it) and the last card_links record
// (state set: ext_link_id lives in Kaiten; failed: an attempt failed; removed: removed)
export function cardBacklink(s, cardUid) {
    const c = s.db.prepare("select n, ext_id from cards where uid = ?").get(cardUid);
    if (!c) return null;
    const active = s.db.prepare(`select count(*) n from item_cards j where j.card_uid = ? and j.id = (select max(x.id) from item_cards x where x.item_uid = j.item_uid)`).get(cardUid).n;
    const last = s.db.prepare("select ext_link_id, at, state, error from card_links where card_uid = ? order by id desc limit 1").get(cardUid) ?? null;
    return { n: c.n, ext_id: c.ext_id, active, last };
}
const CARD_LINK_STATE = new Set(["set", "failed", "removed"]);
// a record of the outcome of a back link operation; the error text is one line and without the key (kaiten.mjs errors do not contain the key,
// and the REST text is brought by the assignee who reads Kaiten with their own key; the key's value does not get into it)
function recordCardLinkRow(s, { cardUid, extLinkId = null, state, error = null }) {
    if (!CARD_LINK_STATE.has(state)) fail("invalid", "card_links: state — set | failed | removed");
    const err = error == null ? null : String(error).replace(/\s+/g, " ").trim().slice(0, 400) || null;
    s.db.prepare("insert into card_links (card_uid, ext_link_id, at, state, error) values (?, ?, ?, ?, ?)")
        .run(cardUid, extLinkId == null ? null : String(extLinkId), nowTzMinute(), state, err);
    return { state };
}
export const recordCardBacklink = locked(recordCardLinkRow);
// the back link decision: the request to Kaiten is made by the assignee with their own key (the CLI), the core only decides
// WHAT they should do, by a state machine (the last card_links record × the plan's links), the same one syncCardBacklink ran:
//   no record / removed     × link    → put                    | on failure the assignee reports failed (no id)
//   set(id)                 × link    → noop (the link is set) | set(id) × unlink → remove | on failure failed(id)
//   failed (no id)          × link    → put again              | failed (no id) × unlink → the core itself appends removed (reconciled)
//   failed(id) (link alive) × link    → noop, the journal appends set | failed(id) × unlink → remove again
// Journal transitions that need no Kaiten (noop-set, reconciled-removed) the core appends itself, so the view and a retry read
// reality, not the last failure. The decision is synchronous, atomic within the process (no await between reading the journal and deciding).
// kind: put/remove is an action for the assignee; noop/reconciled: nothing to write to Kaiten, the journal has caught up; null: no card
export function cardBacklinkAction(s, cardUid, { urlOf = (n) => planCardUrl(n) } = {}) {
    const st = cardBacklink(s, cardUid);
    if (!st) return null;
    const alive = !!st.last && st.last.state !== "removed" && st.last.ext_link_id != null;
    const card = `C-${st.n}`;
    if (st.active) {
        // the link lives in Kaiten (set, or failed with an id that was not removed on failure) and the links came back: the journal appends set,
        // otherwise the card falsely says "not set" and a retry chews noop forever
        if (alive) {
            if (st.last.state !== "set") recordCardLinkRow(s, { cardUid, extLinkId: st.last.ext_link_id, state: "set" });
            return { kind: "noop", card, ext_id: st.ext_id, link_id: st.last.ext_link_id };
        }
        return { kind: "put", card, ext_id: st.ext_id, url: urlOf(st.n) };
    }
    if (alive) return { kind: "remove", card, ext_id: st.ext_id, link_id: st.last.ext_link_id };
    // there are links neither in the plan nor in Kaiten, and the last record is a failed attempt: append removed, so the view and a retry read "removed"
    if (st.last?.state === "failed") { recordCardLinkRow(s, { cardUid, state: "removed" }); return { kind: "reconciled", card, ext_id: st.ext_id }; }
    return null;
}
// the backlink form in a REST response: an action for the assignee or null (nothing to write / the core has caught up the journal itself)
function cardBacklinkOut(s, cardUid) {
    const a = cardBacklinkAction(s, cardUid);
    if (!a || (a.kind !== "put" && a.kind !== "remove")) return null;
    return a.kind === "put" ? { action: "put", card: a.card, ext_id: a.ext_id, url: a.url } : { action: "remove", card: a.card, ext_id: a.ext_id, link_id: a.link_id };
}
// link/unlink for REST: a write by the core + the back link decision in the response (the CLI carries it out with its own key and reports
// the result with POST /api/cards/<C-n>/backlink); on a move, an action for the old card too (backlinkFrom)
export function cardLinkApi(s, ctx, name, key, { snap = null, why = null, move = false } = {}) {
    const r = cardLink(s, ctx, name, key, { snap, why, move });
    if (r.cardUid) { const a = cardBacklinkOut(s, r.cardUid); if (a) r.backlink = a; }
    if (r.moved?.fromUid) { const a = cardBacklinkOut(s, r.moved.fromUid); if (a) r.backlinkFrom = a; }
    return r;
}
export function cardUnlinkApi(s, ctx, name, key, { why = null } = {}) {
    const r = cardUnlink(s, ctx, name, key, { why });
    if (r.wasUid) { const a = cardBacklinkOut(s, r.wasUid); if (a) r.backlink = a; }
    return r;
}
// the right to report (a snapshot, a back link result): the account sees a plan whose stage was ever linked to the card.
// Not only links in force: removing the last link also has to be reported somewhere (the remove action comes AFTER unlink)
function cardRecorderOk(s, ctx, cardUid) {
    for (const { plan } of s.db.prepare("select distinct i.plan plan from item_cards j join items i on i.uid = j.item_uid where j.card_uid = ?").all(cardUid)) {
        const p = planRow(s, plan);
        if (p && !p.draft_of && p.published_to !== MIRROR_REMOVED && vis(s, ctx, p)) return true;
    }
    return false;
}
// writing a card snapshot: a row only if the fields changed (SNAP_CMP); via is link | poll | hook (since 2026-11-24: poll is a report of
// an agent that reread the card with its own key, hook is a Kaiten webhook; there is no reader service any more)
function writeCardSnap(s, cardUid, snap, via, at) {
    const v = cardSnapOk(snap);
    const prev = cardSnapOf(s.db, cardUid);
    if (prev && snapSame(prev, v)) return { changed: false };
    insertCardSnap(s.db, cardUid, { ...v, at: at ?? nowTzMinute(), via });
    return { changed: true };
}
// POST /api/cards/<C-n>/snap: an agent with its own key brought a reread snapshot (via=poll, written only on change)
export const cardSnapUpdate = locked((s, ctx, ref, snap, { via = "poll", at = null } = {}) => {
    const c = cardByRef(s.db, ref);
    if (!c) fail("not_found", `card ${String(ref).slice(0, 80)} is not in plan — a snapshot is written for a linked card`);
    if (!cardRecorderOk(s, ctx, c.uid)) fail("forbidden", "a card snapshot can be written by an account that can see the plan with this card's stage");
    if (isObj(snap) && snap.ext_id != null && String(snap.ext_id) !== c.ext_id) fail("invalid", "card: the snapshot of another card — ext_id does not match");
    const r = writeCardSnap(s, c.uid, snap, via, at);
    return { id: `C-${c.n}`, ext_id: c.ext_id, ...r };
});
// Kaiten webhook: a snapshot of a card already linked to a plan; an unknown card and a malformed body are skipped (the webhook must
// get 200, otherwise Kaiten sends it again); no rights: the body's secret is enough, and it gives nothing out
export const cardHookSnap = locked((s, snap) => {
    if (!isObj(snap) || !isStr(snap.ext_id) || !CARD_EXT_RE.test(snap.ext_id)) return { changed: false, ignored: true };
    const c = s.db.prepare("select uid, n from cards where source = ? and ext_id = ?").get(CARD_SOURCE, snap.ext_id);
    if (!c) return { changed: false, ignored: true };
    return { id: `C-${c.n}`, ...writeCardSnap(s, c.uid, snap, "hook", null) };
});
// POST /api/cards/<C-n>/backlink: the assignee reported the result of the action in Kaiten (set with the link id, failed with an error
// text without the key, removed when removed); the same record syncCardBacklink wrote locally
export const cardBacklinkRecord = locked((s, ctx, ref, { state, link_id = null, error = null }) => {
    const c = cardByRef(s.db, ref);
    if (!c) fail("not_found", `card ${String(ref).slice(0, 80)} is not in plan — a result is reported for a linked card`);
    if (!cardRecorderOk(s, ctx, c.uid)) fail("forbidden", "a back link result can be written by an account that can see the plan with this card's stage");
    recordCardLinkRow(s, { cardUid: c.uid, extLinkId: link_id, state, error });
    return { id: `C-${c.n}`, state };
});
// POST /api/cards/refresh: the list for an agent's "aiplan cards refresh" on a server plan: candidates for rereading
// (cards of plans visible to the reader) + cards whose last result is failed and their back actions (a retry sets or removes)
export function cardRefreshView(s, ctx, { limit = 50 } = {}) {
    const cands = cardRefreshCandidates(s, { limit }).filter((c) => cardRecorderOk(s, ctx, c.uid));
    const failed = cardsFailedBacklinks(s).filter((uid) => cardRecorderOk(s, ctx, uid)).map((uid) => {
        const c = s.db.prepare("select n, ext_id from cards where uid = ?").get(uid);
        const a = cardBacklinkOut(s, uid);
        return { id: `C-${c.n}`, ext_id: c.ext_id, ...(a ? { backlink: a } : {}) };
    });
    return { kind: "card-refresh", today: todayTz(), candidates: cands.map((c) => ({ id: `C-${c.n}`, ext_id: c.ext_id })), failed };
}
// cards whose last back link outcome is failed: the assignee retries (cards refresh)
export function cardsFailedBacklinks(s) {
    return s.db.prepare(`select l.card_uid uid from card_links l where l.state = 'failed' and l.id = (select max(x.id) from card_links x where x.card_uid = l.card_uid)`).all().map((r) => r.uid);
}
// rereading candidates: a card with a link in force whose snapshot is not done or younger than a week; an old snapshot goes earlier,
// one without a snapshot goes ahead of the queue altogether (budget: no more than limit per call)
export function cardRefreshCandidates(s, { limit = 50, today = todayTz() } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1) fail("invalid", "card refresh: limit is a natural number");
    const cutoff = iso(new Date(+d(today) - 7 * DAY));
    return s.db.prepare(`select c.uid, c.n, c.ext_id, sn.at, sn.state from cards c
        join (select distinct j.card_uid u from item_cards j where j.card_uid is not null and j.id = (select max(x.id) from item_cards x where x.item_uid = j.item_uid)) a on a.u = c.uid
        left join card_snaps sn on sn.id = (select max(id) from card_snaps where card_uid = c.uid)
        where sn.id is null or sn.state is null or sn.state <> 'done' or sn.at >= ?
        order by sn.at, c.n limit ?`).all(cutoff, limit);
}
// a snapshot from rereading: a row only if the fields changed (SNAP_CMP); at is the read time (tests use their own)
export const putPolledSnap = locked((s, cardUid, snap, { at = nowTzMinute(), via = "poll" } = {}) => {
    const v = cardSnapOk(snap);
    const prev = cardSnapOf(s.db, cardUid);
    if (prev && snapSame(prev, v)) return { changed: false };
    insertCardSnap(s.db, cardUid, { ...v, at, via });
    return { changed: true };
});
// a card by address: C-n, a Kaiten id, a Kaiten link (…/card/<id>) or uid
function cardByRef(db, ref) {
    const r = String(ref ?? "").trim(), m = CARD_RE.exec(r);
    if (m) return db.prepare("select * from cards where n = ?").get(Number(m[1])) ?? null;
    const mm = /\/card\/([1-9]\d{0,14})/.exec(r), ext = CARD_EXT_RE.test(r) ? r : mm?.[1];
    if (ext) return db.prepare("select * from cards where source = ? and ext_id = ?").get(CARD_SOURCE, ext) ?? null;
    return db.prepare("select * from cards where uid = ?").get(r) ?? null;
}
// card: { n, title, column, state, url } of a stage (the link in force is the stage's last record, the snapshot in force is the last one)
// The links in force of the whole base come in one query per scope (readScope, like peopleRows): the plan view reads them twice (Gantt and
// "Hanging" through cardHangRows), so there is no need for a second query (the budget); outside a scope, its own query per call, as before.
// The order is by link record id (the same as walking item_cards in the earlier distinct), the snapshot through a left join with the flag sid: for a card
// without a snapshot the link row stays for cardHangRows, but cardsOfItem does not return it (like the earlier inner join). "column" is quoted (PG).
const cardCurRows = (db) => smemo(db, "cardscur", () => db.prepare(`select j.item_uid iu, j.card_uid cu, c.n n, c.url url, s.id sid, s.title title, s."column" col, s.state state
    from item_cards j join cards c on c.uid = j.card_uid
    left join card_snaps s on s.id = (select max(id) from card_snaps where card_uid = j.card_uid)
    where j.card_uid is not null and j.id = (select max(x.id) from item_cards x where x.item_uid = j.item_uid) order by j.id`).all());
function cardsOfItem(db, itemUids) {
    const out = new Map();
    if (!itemUids.length) return out;
    const want = new Set(itemUids);
    for (const r of cardCurRows(db)) if (want.has(r.iu) && r.sid != null) out.set(r.iu, { n: r.n, title: r.title, column: r.col, state: r.state, url: r.url });
    return out;
}
const snapBrief = (sn) => (sn ? { at: sn.at, title: sn.title, type: sn.type, board: sn.board, column: sn.column, state: sn.state,
    members: sn.members ? JSON.parse(sn.members) : [], due: sn.due, src_updated_at: sn.src_updated_at, via: sn.via } : null);
// a card's roll-up over its stages: in_progress if one is started; done if all are done or dropped; waiting if they wait; otherwise planned
const cardRoll = (stages) => {
    if (!stages.length) return null;
    const live = stages.filter((x) => !x.dropped);
    if (live.every((x) => x.status === "done")) return "done";
    if (live.some((x) => x.status !== "plan")) return "in_progress";
    if (live.some((x) => x.waitingOwner || x.waitingExternal)) return "waiting";
    return "planned";
};
// a card's stages in plans visible to the reader: the status is the fold of the plan's journal (a dropped stage is dropped without a status)
function cardStages(s, ctx, cardUid) {
    const rows = s.db.prepare(`select j.*, i.plan, i.key, i.title, i.removed_at from item_cards j join items i on i.uid = j.item_uid
        where j.card_uid = ? and j.id = (select max(x.id) from item_cards x where x.item_uid = j.item_uid) order by j.id`).all(cardUid);
    const A = authors(s), foldOf = new Map(), out = [];
    for (const r of rows) {
        const p = planRow(s, r.plan);
        if (!p || p.draft_of || p.published_to === MIRROR_REMOVED || !vis(s, ctx, p)) continue;
        // removedAt is the time of aiplan rm: a stage removed this way has no done/drop events, and "Hanging" counts the mismatch from the removal (cardHangRows)
        if (r.removed_at) { out.push({ plan: r.plan, key: r.key, id: `${r.plan}/${r.key}`, itemUid: r.item_uid, title: r.title, dropped: true, at: r.at, removedAt: r.removed_at, by: A.of(r) }); continue; }
        let st = foldOf.get(r.plan);
        if (!st) { const pl = loadPlan(s.db, r.plan); st = foldFull(s.db, pl, loadEvents(s.db, r.plan)); foldOf.set(r.plan, st); }
        const x = st.get(r.key);
        out.push({ plan: r.plan, key: r.key, id: `${r.plan}/${r.key}`, itemUid: r.item_uid, title: r.title, status: x?.status ?? "plan", ...(x?.status ? { statusLabel: LABEL[x.status] } : {}),
            ...(x?.dropped ? { dropped: true } : {}), ...(x?.waitingOwner ? { waitingOwner: true } : {}), ...(x?.waitingExternal ? { waitingExternal: true } : {}), at: r.at, by: A.of(r) });
    }
    return out;
}
// "Hanging": a mismatch between a card and its stages: rows of kind card with the address C-n, like goals (goalHangRows):
// (a) the card is done in the last snapshot, but at least one stage is open ("done in Kaiten, a stage is open"); (b) all linked stages
// are done/dropped, but the card has not been done for more than 2 working days ("stages done, the card is not closed in Kaiten"). Stage visibility is
// as in cardStages (stages of other people's private plans do not reveal a mismatch); the snapshot is what Kaiten said at the last read.
// The row carries plan/plans, the plans of the linked stages: the CLI merge ("local" + "server") hides the local mirror's copy
// in the same place as the other rows (plan.mjs, hide by mirrorsHere); the "stages done" age counts from the stage's last done/drop,
// for one removed by aiplan rm from removed_at (not from the snapshot's day: a fresh poll must not move a row that is already due)
function cardHangRows(s, ctx) {
    const out = [];
    const { after, workBetween } = calendar(s);
    const today = d(todayTz());
    // cards with a link in force come from the scope's shared query (cardCurRows): the plan view does not pay for "Hanging" with a second query
    const seen = new Set(), uids = [];
    for (const { cu } of cardCurRows(s.db)) if (!seen.has(cu)) { seen.add(cu); uids.push(cu); }
    for (const uid of uids) {
        const stages = cardStages(s, ctx, uid);
        if (!stages.length) continue;
        const c = s.db.prepare("select n from cards where uid = ?").get(uid), sn = cardSnapOf(s.db, uid);
        const open = stages.filter((x) => !x.dropped && x.status !== "done");
        const id = `C-${c.n}`, title = `${id}${sn?.title ? ` «${sn.title}»` : ""}`;
        const list = (xs) => xs.map((x) => x.id).slice(0, 3).join(", ") + (xs.length > 3 ? ` and ${xs.length - 3} more` : "");
        const plans = [...new Set(stages.map((x) => x.plan))];
        // the row's address is still C-n; plan/plans are the plans of the linked stages, by them the CLI merge hides the mirror copy
        const row = (since, why, card) => out.push({ plan: plans[0] ?? null, planTitle: null, plans, key: null, title, who: null, kind: "card", since, why, note: null, mr: [], end: null, planUid: null, uid, card });
        if (sn?.state === "done" && open.length) row(sn.at?.slice(0, 10) ?? null, `done in Kaiten, a stage is open: ${list(open)}`, { id, state: "done", open: open.map((x) => x.id) });
        else if (!open.length && sn?.state !== "done") {
            // a stage's "done" is its last done/drop (events_live: an annulled event does not count); a stage removed by aiplan rm
            // has no events, its time is removed_at; when there is neither, there is nothing to move the row by (skip)
            const lastDone = stages.map((x) => {
                const ev = x.itemUid ? s.db.prepare(`select max(at) at from events_live where item_uid = ? and ev in ('done', 'drop')`).get(x.itemUid)?.at : null;
                return ev && x.removedAt ? (ev > x.removedAt ? ev : x.removedAt) : ev ?? x.removedAt ?? null;
            }).filter(Boolean).sort().at(-1);
            if (!lastDone) continue;
            const day = String(lastDone).slice(0, 10), wd = workBetween(after(d(day)), today);
            if (wd > 2) row(day, `stages done, the card is not closed in Kaiten (${wd} working days)`, { id, state: sn?.state ?? null, allDone: true });
        }
    }
    return out;
}
export function cardView(s, ctx, ref) {
    const c = cardByRef(s.db, ref);
    if (!c) fail("not_found", `card ${String(ref).slice(0, 80)} is not in plan — a card appears when a stage is linked to it (aiplan card link <plan>/<stage> <card> --why "…")`);
    const stages = cardStages(s, ctx, c.uid), link = s.db.prepare("select * from card_links where card_uid = ? order by id desc limit 1").get(c.uid);
    return { kind: "card", n: c.n, id: `C-${c.n}`, uid: c.uid, source: c.source, ext_id: c.ext_id, url: c.url, created_at: c.created_at,
        snap: snapBrief(cardSnapOf(s.db, c.uid)), roll: cardRoll(stages), stages, ...(link ? { ext_link: { state: link.state, at: link.at, ...(link.error ? { error: link.error } : {}) } } : {}) };
}
// linked cards: a card has a link in force from at least one stage of a plan visible to the reader
export function cardsView(s, ctx, { open = false, plan = null } = {}) {
    if (plan) openPlan(s, ctx, "ls", plan);
    const seenPl = new Map();
    const isVisible = (name) => { if (!seenPl.has(name)) { const p = planRow(s, name); seenPl.set(name, !!p && !p.draft_of && p.published_to !== MIRROR_REMOVED && vis(s, ctx, p)); } return seenPl.get(name); };
    const links = s.db.prepare(`select j.card_uid, i.plan from item_cards j join items i on i.uid = j.item_uid
        where j.card_uid is not null and j.id = (select max(x.id) from item_cards x where x.item_uid = j.item_uid)${plan ? " and i.plan = ?" : ""}`).all(...(plan ? [plan] : []));
    const rows = [];
    for (const uid of new Set(links.filter((r) => isVisible(r.plan)).map((r) => r.card_uid))) {
        const c = s.db.prepare("select * from cards where uid = ?").get(uid), stages = cardStages(s, ctx, c.uid), roll = cardRoll(stages);
        if (open && roll === "done") continue;
        const sn = cardSnapOf(s.db, c.uid);
        rows.push({ n: c.n, id: `C-${c.n}`, ext_id: c.ext_id, url: c.url, title: sn?.title ?? null, board: sn?.board ?? null, column: sn?.column ?? null,
            state: sn?.state ?? null, snap_at: sn?.at ?? null, due: sn?.due ?? null, roll, stages: stages.map((x) => x.id), items: stages.length });
    }
    rows.sort((a, b) => a.n - b.n);
    return { kind: "cards", title: "Cards", today: todayTz(), rows, filter: { open: !!open, plan: plan ?? null } };
}
// ── cards in transfer (export, publish, import, sync / mirror): item_cards by record uid, a card by (source, ext_id):
// one Kaiten card is one cards row in any base. export carries the plan's cards with the snapshot in force; sync also carries
// snapshots by cursor s and the ids/authors of link records (cursor r)
const planCardUids = (db, name) => db.prepare(`select distinct j.card_uid u from item_cards j join items i on i.uid = j.item_uid
    where j.card_uid is not null and i.plan = ?`).all(name).map((r) => r.u);
function exportCards(db, name, { authors = false, after = null } = {}) {
    const links = db.prepare("select j.* from item_cards j join items i on i.uid = j.item_uid where i.plan = ? and j.id > ? order by j.id").all(name, after?.r ?? 0);
    const item_cards = links.map((r) => { const c = r.card_uid ? db.prepare("select source, ext_id, url from cards where uid = ?").get(r.card_uid) : null;
        return Object.fromEntries(Object.entries({ uid: r.uid, item_uid: r.item_uid, key: curItemKey(db, r.item_uid), at: r.at, why: r.why,
            card: c ? { source: c.source, ext_id: c.ext_id, url: c.url } : null,
            ...(after ? { id: r.id, recorded_at: r.recorded_at } : {}), ...(authors ? { actor_user_id: r.actor_user_id, via: r.via, actor_agent: r.actor_agent } : {}) }).filter(([, v]) => v !== null && v !== undefined)); });
    const refs = new Set(links.map((r) => r.card_uid).filter((u) => u));
    const snaps = [];
    if (after) {
        for (const r of db.prepare(`select s.*, c.source, c.ext_id from card_snaps s join cards c on c.uid = s.card_uid
            where s.id > ? and s.card_uid in (select distinct j.card_uid from item_cards j join items i on i.uid = j.item_uid where j.card_uid is not null and i.plan = ?) order by s.id`).all(after.s ?? 0, name)) {
            refs.add(r.card_uid);
            snaps.push({ card: { source: r.source, ext_id: r.ext_id }, at: r.at, title: r.title, type: r.type, board: r.board, column: r.column,
                state: r.state, members: r.members ? JSON.parse(r.members) : null, due: r.due, src_updated_at: r.src_updated_at, via: r.via });
        }
    } else for (const u of planCardUids(db, name)) refs.add(u);
    const cards = [...refs].map((u) => { const c = db.prepare("select * from cards where uid = ?").get(u), sn = cardSnapOf(db, u);
        return { source: c.source, ext_id: c.ext_id, url: c.url, n: c.n, ...(sn ? { snap: { at: sn.at, title: sn.title, type: sn.type, board: sn.board, column: sn.column,
            state: sn.state, members: sn.members ? JSON.parse(sn.members) : null, due: sn.due, src_updated_at: sn.src_updated_at, via: sn.via } } : {}) }; });
    return { cards, item_cards, ...(after ? { snaps } : {}) };
}
// the plan's card cursors: r is the id of the plan's last link record, s is the id of the last snapshot of the plan's cards
const cardCursors = (db, name) => ({ r: db.prepare("select coalesce(max(j.id), 0) m from item_cards j join items i on i.uid = j.item_uid where i.plan = ?").get(name).m,
    s: db.prepare("select coalesce(max(s.id), 0) m from card_snaps s where s.card_uid in (select distinct j.card_uid from item_cards j join items i on i.uid = j.item_uid where j.card_uid is not null and i.plan = ?)").get(name).m });
// the input form (import, publish): a card is { source, ext_id, url?, n?, created_at?, snap? }; a link is { at, key (a stage of the plan), item_uid, why?, card? (none means removal), uid? }
function cardsShape(xs) {
    if (!Array.isArray(xs)) fail("invalid", "cards is an array");
    for (const c of xs) {
        if (!isObj(c) || !isStr(c.source) || !isStr(c.ext_id) || !CARD_EXT_RE.test(c.ext_id) || !optStr(c.url) || (c.n != null && !Number.isSafeInteger(c.n)) || (c.created_at != null && !isStr(c.created_at)))
            fail("invalid", "a card is { source, ext_id, url?, n?, snap? }");
        if (c.snap != null) { const v = snapFields(c.snap); if (!isStr(v.at) || !CARD_VIA.has(v.via)) fail("invalid", "a card snapshot is { at, via: link|poll|hook, ... }"); }
    }
}
function itemCardsShape(xs, src) {
    if (!Array.isArray(xs)) fail("invalid", "item_cards is an array");
    const inc = incomingItems(src);
    for (const r of xs) {
        if (!isObj(r) || !isStr(r.at) || !inc.ref(r.item_uid, r.key) || !optStr(r.uid) || !optStr(r.item_uid) || (r.why != null && !optStr(r.why))
            || (r.card !== undefined && !(isObj(r.card) && isStr(r.card.source) && isStr(r.card.ext_id) && CARD_EXT_RE.test(r.card.ext_id) && optStr(r.card.url))))
            fail("invalid", "a link to a card is { at, key (a stage of the plan), item_uid, why?, card?: { source, ext_id, url? }, uid? }");
    }
}
// a card from a transfer body: an existing one by (source, ext_id) is the same row (a Kaiten card is one in all bases); a snapshot
// is brought only for a card that does not exist in this base yet (the local snapshot may be fresher)
function putImportCard(s, cd, draft = false) {
    const had = !!s.db.prepare("select 1 from cards where source = ? and ext_id = ?").get(cd.source, cd.ext_id);
    const c = ensureCardRow(s.db, { source: cd.source, ext_id: cd.ext_id, url: cd.url }, { ...(draft ? {} : { uid: cd.uid, n: cd.n }), ...(cd.created_at ? { created_at: cd.created_at } : {}) });
    if (!had && cd.snap) { const v = snapFields(cd.snap); insertCardSnap(s.db, c.uid, { ...v, at: cd.snap.at, via: cd.snap.via ?? "link" }); }
    return c;
}
