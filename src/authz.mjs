// Rights in the shared plan service. One function is the single point that a future role model will replace.
// actor = null is the local mode: the owner of the database, everything is allowed.
// roles of a space (plan-spaces), from the weakest to the strongest: reader ⊂ DEV ⊂ PM ⊂ writer ⊂ admin. A right is a separate flag, a role is a set
// of flags (ROLE_RIGHTS, the only table): a new role or another set is an edit of this table, not of the model or of the grants already given
// (a grant stores the role's NAME; the flags come from here).
export const ROLES = ["reader", "DEV", "PM", "writer", "admin"];
// read: see a plan · log: log entries · ask: questions · event: stage events · plan-create: new plans in the space · card-move: moving cards (kanban) ·
// structure: the structure of any plan of the subtree · history: fixes of other people's events ("edit history") · board: boards ·
// subspace: subspaces · grant: granting and revoking roles · space-admin: close/open, rename, move, remove the space
export const RIGHTS = ["read", "log", "ask", "event", "plan-create", "card-move", "structure", "history", "board", "subspace", "grant", "space-admin"];
const READER_R = ["read", "log", "ask"];
const DEV_R = [...READER_R, "event", "plan-create", "card-move"];
const PM_R = [...DEV_R, "structure", "history", "board"];
const WRITER_R = [...PM_R, "subspace"];
export const ROLE_RIGHTS = { reader: READER_R, DEV: DEV_R, PM: PM_R, writer: WRITER_R, admin: [...WRITER_R, "grant", "space-admin"] };
// whether the role has the flag; a null role (a closed space, no role) has none
export const can = (role, right) => !!role && (ROLE_RIGHTS[role]?.includes(right) ?? false);
// park / unpark: a parked plan (plan owner); a parked stage is park-item / unpark-item, like stage events (anyone who can see the plan)
// promise: the promise of a plan or a stage (the effort and the promised deadline, 009); of a question its author and its addressee too (below)
export const STRUCT_CMDS = new Set(["track", "add", "about", "describe", "set", "set-plan", "drop", "rm", "goal", "milestone", "area", "apply", "rebaseline", "close", "reopen", "park", "unpark", "rename", "rekey", "promise"]);
// questions: ask is like events; answer (and changing an answer) / redirect / drop-question / reopen-question go by the question (addressee,
// plan owner, asker)
export const QUESTION_CMDS = new Set(["ask", "answer", "redirect", "drop-question", "reopen-question"]);
// pilots inside a stage: open (pilot) and check (pilot-check) are like stage events; close (pilot-close: accepted, rolled back, extended) is for
// the stage assignee, the plan owner or the opener. A stage's "remaining" (now) is like stage events. Status operations:
// pause / resume / move (pilot-pause, pilot-resume, pilot-next) are like a check; amend and reopen (pilot-amend, pilot-reopen) are like an outcome
export const PILOT_CMDS = new Set(["pilot", "pilot-check", "pilot-close", "pilot-pause", "pilot-resume", "pilot-next", "pilot-amend", "pilot-reopen"]);
// goals above plans: add (outcome-add) and measure (measure) are for anyone logged in (a goal is visible to all, like a shared plan);
// amend, close, reopen are for the goal owner (the author of add, ctx.outcomeOwner); link/unlink a stage (outcome-link, outcome-unlink) is for
// the goal owner or whoever may write events of the stage's plan (ctx.stageVisible: the core checks the plan's visibility, its closing and the mirror).
// The core never links a stage of a plan invisible to the actor, the goal owner included; the owner may only unlink an already linked one.
// Owner null (created without an account) is like a plan without an owner: allowed to all
// skipping a unit of a list goal (goal skip / unskip) is only for the goal owner, like an amend
// goal states: reached/cancelled/paused/resumed (outcome-reach/-cancel/-pause/-resume) are also for the goal owner
export const OUTCOME_CMDS = new Set(["outcome-add", "outcome-amend", "outcome-close", "outcome-reopen", "outcome-reach", "outcome-cancel", "outcome-pause", "outcome-resume", "outcome-link", "outcome-unlink", "outcome-skip", "outcome-unskip", "measure"]);
// cards: linking a stage to a card and unlinking (card-link / card-unlink) is like changing a stage: the stage holder
// (ctx.holder is the account of the stage's assignee) or the plan owner; not the chat bridge (there is no route in BRIDGE_ROUTES)
export const CARD_CMDS = new Set(["card-link", "card-unlink"]);
// stage events (the flag "event", DEV and up): a stage's journal, "remaining" (now), a pilot and its status operations, a stage "without a date" (park-item /
// unpark-item); a review reaches authorize only as the question "ask". accept / reject (the acceptance of a report, 010) are events too: the
// right to a plan (who accepts) is checked by the core, not here — it goes by the stage's checker
export const EVENT_CMDS = new Set(["start", "review", "wait", "mr", "deployed", "done", "shift", "drop", "hitch", "now", "pilot", "pilot-check", "pilot-pause", "pilot-resume", "pilot-next", "park-item", "unpark-item", "accept", "reject"]);
// not run on the server: reading/writing the server's files and access to the database past visibility. The client (plan.mjs), by the same set,
// does not send them to the server: for a server plan sql/serve/migrate-identity/publish are refused, build makes the page itself from the server's view
export const REMOTE_DENY = new Set(["serve", "sql", "build", "migrate-identity", "publish"]);
// a bot is never an admin of ai-plan, whatever its roles say (actorOf strips admin from a bot's roles; this keeps it so for any actor)
export const isAdmin = (actor) => !!actor && !actor.bot && (actor.roles ?? []).some((r) => r === "admin");
// co-owners (the plan_owner_marks journal): plan.co_owners is the list of accounts whose last entry for the plan is "grant", a comma-separated
// string (from SQL) or an array; a row loaded without the column has none, and then the plan has its single owner, as before
export const coOwnerIds = (plan) => { const c = plan?.co_owners; return Array.isArray(c) ? c.map(String) : typeof c === "string" && c ? c.split(",") : []; };
// the plan owner for rights: a plan without an owner (everyone), its primary owner (owner_user_id) or a co-owner. The ONLY place that answers it
export const isPlanOwner = (plan, actor) => !plan?.owner_user_id || !actor || plan.owner_user_id === actor.id || coOwnerIds(plan).includes(String(actor.id));
// whether the account is the plan's owner or a co-owner by name (a plan without an owner belongs to nobody: unlike isPlanOwner, which lets everyone in)
export const ownsPlan = (plan, actor) => !!actor && plan?.owner_user_id != null && isPlanOwner(plan, actor);
const sees = (actor, plan) => !actor || !plan || plan.visibility !== "private" || ownsPlan(plan, actor);
// the lead of a bot as an actor of its own (plan-bot-reader): a person with no roles from the gateway (the service does not know them)
export const leadActor = (actor) => (actor?.bot && actor.lead?.id != null ? { id: String(actor.lead.id), email: actor.lead.email ?? null, name: actor.lead.name ?? "", roles: [] } : null);
// a plan's own visibility; for a bot both the bot and its lead must see it (a private plan the bot owns and its lead does not is hidden from the bot)
export const visible = (actor, plan) => sees(actor, plan) && (!actor?.bot || sees(leadActor(actor) ?? { id: "", roles: [] }, plan));
export function authorize(actor, cmd, plan, ctx = {}) {
    if (!actor) return null;
    if (REMOTE_DENY.has(cmd)) return `${cmd} does not run on the server`;
    if (plan && !visible(actor, plan)) return `no plan ${plan.name}`;
    // roles of the plan's space (plan-spaces): ctx.spaceRole is the actor's role there; undefined = the space model is not asked (local mode, a caller
    // without a space), and the rights are as before the roles (DEV). A role only NARROWS: what the owner checks below allow, a role that lacks the flag still refuses
    // a closed space with no role on the path does not exist for the actor, but the plan's owner sees their plan anyway — EXCEPT a bot:
    // a bot's role is the lower of its own and its lead's (spaces.mjs roleIn), and a bot that sees nothing sees no plan, even the one it created
    if (plan && ctx.spaceRole === null && (!ownsPlan(plan, actor) || actor.bot)) return `no plan ${plan.name}`;
    if (plan && ctx.spaceRole !== undefined) {
        const role = ctx.spaceRole, no = (what, right) => `no rights: ${what} in plan ${plan.name} needs the space role with "${right}" (now: ${role ?? "none"})`;
        if (EVENT_CMDS.has(cmd) && !can(role, "event")) return no(cmd, "event");
        if (cmd === "log" && !can(role, "log")) return no("log", "log");
        if (cmd === "ask" && !can(role, "ask")) return no("ask", "ask");
        // promise of a question (ctx.question): like answer — the addressee, the author or the plan owner; the structure right also passes (a promise is a structure command)
        if (cmd === "promise" && ctx.question && (isPlanOwner(plan, actor) || (ctx.to != null && String(ctx.to) === actor.id) || (ctx.askedBy != null && String(ctx.askedBy) === actor.id) || can(role, "structure"))) return null;
        if (STRUCT_CMDS.has(cmd) && (!isPlanOwner(plan, actor) || (plan.owner_user_id == null && role === "reader"))) { if (can(role, "structure")) return null; if (role === "reader") return no(cmd, "structure"); }
        // a PM may answer and redirect questions and fix events of others, like the owner
        const pm = (r) => can(role, r);
        if (["answer", "redirect", "drop-question", "reopen-question"].includes(cmd) && pm("structure")) return null;
        if (cmd === "fix-event" && pm("history")) return null;
    }
    if (["init", "import", "draft"].includes(cmd)) return null;
    // access to the service (plan-access): the access_grants journal is granted, revoked (and read) only by an admin
    if (cmd === "access") return isAdmin(actor) ? null : "no rights: access to plan is granted by an admin (role admin)";
    // directories (for now, until the role model): one's own people row and one's own days off are for the person; others' rows and the shared
    // calendar are for an admin (the account's roles from x-acting-roles). Owning a plan gives no rights on directories
    if (cmd === "person" || cmd === "off") {
        if ((cmd === "person" ? ctx.personKey : ctx.offWho) === actor.key && actor.key) return null;
        return isAdmin(actor) ? null : `no rights: ${cmd}: ${cmd === "person" ? "another person's row" : "the shared or another person's calendar"} is changed by an admin`;
    }
    // questions: ask is for anyone who can see the plan (like stage events); answer and redirect are for the question's addressee or
    // the plan owner (a fallback: the addressee is on leave, the addressee is a person without an account); changing an answer, the same; drop and reopen also for
    // the asker (their own question).
    // ctx.to is the addressee's account (for the addressee "plan owner", the owner's account), ctx.askedBy is the account the question was recorded under (for an agent, its owner).
    // A plan without an owner is like the structure: allowed to all
    if (QUESTION_CMDS.has(cmd) && cmd !== "ask") {
        const owner = isPlanOwner(plan, actor);
        if (owner || (ctx.to != null && String(ctx.to) === actor.id)) return null;
        const asker = cmd === "drop-question" || cmd === "reopen-question";
        if (asker && ctx.askedBy != null && String(ctx.askedBy) === actor.id) return null;
        const what = { answer: "answering the question", redirect: "redirecting the question", "drop-question": "dropping the question", "reopen-question": "reopening the question" }[cmd];
        return `no rights: ${what} in plan ${plan?.name ?? ""} is for ${asker ? "the asker, " : ""}the addressee or the plan owner`;
    }
    // promise of a question (ctx.question): its author, its addressee or the plan owner (like answer); a plan or a stage goes by STRUCT_CMDS below
    if (cmd === "promise" && ctx.question) {
        if (isPlanOwner(plan, actor)) return null;
        if ((ctx.to != null && String(ctx.to) === actor.id) || (ctx.askedBy != null && String(ctx.askedBy) === actor.id)) return null;
        return `no rights: promising a question in plan ${plan?.name ?? ""} is for its author, its addressee or the plan owner`;
    }
    // ctx.performer is the account of the stage's assignee (a person of this database), ctx.openedBy is the account the pilot was opened under (for an agent, its owner).
    // A plan without an owner is like the structure: allowed to all
    if (cmd === "pilot-close" || cmd === "pilot-amend" || cmd === "pilot-reopen") {
        if (isPlanOwner(plan, actor)) return null;
        if ((ctx.performer != null && String(ctx.performer) === actor.id) || (ctx.openedBy != null && String(ctx.openedBy) === actor.id)) return null;
        const what = { "pilot-close": "closing the pilot", "pilot-amend": "amending the pilot", "pilot-reopen": "reopening the pilot" }[cmd];
        return `no rights: ${what} in plan ${plan.name} is for the stage assignee, the opener or the plan owner`;
    }
    // cards: link/unlink is for the stage holder (the account of its assignee) or the plan owner.
    // A plan without an owner is like the structure: allowed to all
    if (CARD_CMDS.has(cmd)) {
        if (isPlanOwner(plan, actor)) return null;
        if (ctx.holder != null && String(ctx.holder) === actor.id) return null;
        return `no rights: ${cmd === "card-link" ? "linking the stage to a card" : "unlinking the stage from a card"} in plan ${plan.name} is for the stage holder or the plan owner`;
    }
    // fixes of stage events: the event's author (ctx.eventActor is the event's actor_user_id, for an agent its owner)
    // or the plan owner. A plan without an owner is like the structure: allowed to all
    if (cmd === "fix-event") {
        if (isPlanOwner(plan, actor)) return null;
        if (ctx.eventActor != null && String(ctx.eventActor) === actor.id) return null;
        return `no rights: a fix of an event is for its author or the plan owner`;
    }
    // co-owners of a plan: granted and revoked by the plan owner, a co-owner or admin (full parity; the primary owner is protected by the core)
    if (cmd === "owner") return plan && (isPlanOwner(plan, actor) || isAdmin(actor)) ? null : `no rights: owner in plan ${plan?.name ?? ""} is for the plan owner, a co-owner or an admin`;
    // goals: rights go by the goal, not by the plan: no plan is passed to authorize
    if (cmd === "outcome-add" || cmd === "measure") return null;
    // goal states: goal state transitions are like an amend: the owner only
    if (["outcome-amend", "outcome-close", "outcome-reopen", "outcome-reach", "outcome-cancel", "outcome-pause", "outcome-resume"].includes(cmd)) {
        if (!ctx.outcomeOwner || String(ctx.outcomeOwner) === actor.id) return null;
        const what = { "outcome-amend": "amending the goal", "outcome-close": "closing the goal", "outcome-reopen": "reopening the goal",
            "outcome-reach": "marking the goal reached", "outcome-cancel": "cancelling the goal", "outcome-pause": "pausing the goal", "outcome-resume": "resuming the goal" }[cmd];
        return `no rights: ${what} is only for the goal owner`;
    }
    if (cmd === "outcome-link" || cmd === "outcome-unlink") {
        if (!ctx.outcomeOwner || String(ctx.outcomeOwner) === actor.id || ctx.stageVisible) return null;
        return `no rights: ${cmd === "outcome-link" ? "linking a stage to the goal" : "unlinking a stage from the goal"} is for the goal owner or whoever writes events of the stage's plan`;
    }
    // goal units: skipping a unit and unskipping it are only for the goal owner (like amending the measure)
    if (cmd === "outcome-skip" || cmd === "outcome-unskip") {
        if (!ctx.outcomeOwner || String(ctx.outcomeOwner) === actor.id) return null;
        return `no rights: ${cmd === "outcome-skip" ? "skipping a unit" : "returning a unit to work"} is only for the goal owner`;
    }
    if (plan && STRUCT_CMDS.has(cmd) && !isPlanOwner(plan, actor)) return `no rights: ${cmd} in plan ${plan.name} is for the owner`;
    return null;
}
