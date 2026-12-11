import assert from "node:assert/strict";
import { authorize, visible, isAdmin } from "../src/authz.mjs";

const me = { id: "1", key: "me", roles: ["admin"] };
const bob = { id: "2", key: "bob", roles: ["support_read"] };
const shared = { name: "hash", owner_user_id: "1", visibility: "shared" };
const draft = { name: "hash~me", owner_user_id: "1", visibility: "private", draft_of: "hash" };

assert.equal(authorize(null, "add", shared, {}), null, "local: everything");
assert.equal(authorize(me, "add", shared, {}), null, "the owner changes the structure");
assert.match(authorize(bob, "add", shared, {}), /no rights: add in plan hash/);
assert.equal(authorize(bob, "start", shared, {}), null, "events: anyone");
assert.equal(authorize(bob, "log", shared, {}), null);
assert.match(authorize(bob, "park", shared, {}), /no rights: park in plan hash/, "parking a plan: the owner");
assert.match(authorize(bob, "unpark", shared, {}), /no rights: unpark/);
assert.equal(authorize(me, "park", shared, {}), null);
assert.equal(authorize(bob, "park-item", shared, {}), null, "parking a stage: like stage events");
assert.equal(authorize(bob, "unpark-item", shared, {}), null);
assert.match(authorize(bob, "start", draft, {}), /no plan hash~me/, "someone else's draft does not exist");
assert.equal(authorize(bob, "init", null, {}), null, "create a plan: anyone");
// directories (for now, until the role model): one's own people row and days off are for the person; others' and the shared ones are for admin
const sup = { id: "3", key: "sup", roles: ["super_admin"] };
const owner = { id: "4", key: "own", roles: [] }; // being a plan owner is no ground
assert.equal(authorize(bob, "person", null, { personKey: "bob" }), null, "own people row");
assert.match(authorize(bob, "person", null, { personKey: "me" }), /no rights: person/, "another person's row: no");
assert.match(authorize(owner, "person", null, { personKey: "bob", ownsAnyPlan: true }), /no rights: person/, "owning a plan gives no rights on the directory");
assert.equal(authorize(me, "person", null, { personKey: "bob" }), null, "admin: any row");
assert.match(authorize(sup, "person", null, { personKey: "bob" }), /no rights: person/, "super_admin gives no admin rights");
assert.equal(authorize(bob, "off", null, { offWho: "bob" }), null, "own day off");
assert.match(authorize(bob, "off", null, { offWho: "me" }), /no rights: off/);
assert.match(authorize(owner, "off", null, {}), /no rights: off/, "shared calendar: not for a plan owner");
assert.equal(authorize(me, "off", null, {}), null, "shared calendar: admin");
assert.match(authorize(sup, "off", null, { offWho: "bob" }), /no rights: off/, "another person's day off: super_admin gives no admin rights");
assert.equal(authorize(null, "person", null, { personKey: "x" }), null, "local: everything");
assert.match(authorize(me, "sql", shared, {}), /does not run on the server/);
// questions: ask is for anyone who can see the plan; answer and redirect for the addressee or the plan owner; drop also for the asker
const carl = { id: "5", key: "carl", roles: [] };
assert.equal(authorize(bob, "ask", shared, {}), null, "ask: anyone");
assert.match(authorize(bob, "ask", draft, {}), /no plan/, "ask in an invisible plan: like no plan");
assert.equal(authorize(me, "answer", shared, { to: "2", askedBy: "5" }), null, "plan owner: answer (fallback)");
assert.equal(authorize(bob, "answer", shared, { to: "2", askedBy: "5" }), null, "addressee: answer");
assert.match(authorize(carl, "answer", shared, { to: "2", askedBy: "5" }), /no rights: answering the question in plan hash/, "the asker does not answer");
assert.equal(authorize(bob, "redirect", shared, { to: "2", askedBy: "5" }), null, "addressee: redirect");
assert.match(authorize(carl, "redirect", shared, { to: "2", askedBy: "5" }), /no rights: redirecting the question/, "the asker does not redirect");
assert.equal(authorize(carl, "drop-question", shared, { to: "2", askedBy: "5" }), null, "the asker drops their own");
assert.equal(authorize(bob, "drop-question", shared, { to: "2", askedBy: "5" }), null, "addressee: drop");
assert.match(authorize(sup, "drop-question", shared, { to: "2", askedBy: "5" }), /no rights: dropping the question/, "a gateway role gives no rights on a question");
assert.match(authorize(bob, "answer", shared, { to: null, askedBy: "2" }), /no rights/, "addressee \"plan owner\" without an account: only the owner");
assert.equal(authorize(bob, "answer", { ...shared, owner_user_id: null }, { to: null }), null, "plan without an owner: like the structure, allowed");
assert.equal(authorize(null, "answer", shared, { to: "2" }), null, "local: everything");
assert.equal(authorize(carl, "reopen-question", shared, { to: "2", askedBy: "5" }), null, "the asker reopens their own");
assert.equal(authorize(bob, "reopen-question", shared, { to: "2", askedBy: "5" }), null, "addressee: reopen");
assert.equal(authorize(me, "reopen-question", shared, { to: "2", askedBy: "5" }), null, "plan owner: reopen");
assert.match(authorize(sup, "reopen-question", shared, { to: "2", askedBy: "5" }), /no rights: reopening the question in plan hash is for the asker, the addressee or the plan owner/, "a stranger does not reopen");
// pilots: open and check for anyone who can see the plan; close for the stage assignee, the opener or the plan owner; "remaining" like an event
assert.equal(authorize(bob, "pilot", shared, {}), null, "open a pilot: anyone");
assert.equal(authorize(bob, "pilot-check", shared, {}), null, "check a pilot: anyone");
assert.equal(authorize(bob, "now", shared, {}), null, "\"remaining\": anyone who can see the plan");
assert.match(authorize(bob, "pilot", draft, {}), /no plan/, "pilot in an invisible plan: like no plan");
assert.equal(authorize(me, "pilot-close", shared, { performer: "5", openedBy: "5" }), null, "plan owner: close");
assert.equal(authorize(bob, "pilot-close", shared, { performer: "2", openedBy: "5" }), null, "stage assignee: close");
assert.equal(authorize(carl, "pilot-close", shared, { performer: "2", openedBy: "5" }), null, "opener: close");
assert.match(authorize(sup, "pilot-close", shared, { performer: "2", openedBy: "5" }), /no rights: closing the pilot in plan hash is for the stage assignee, the opener or the plan owner/, "a stranger (and a gateway role): no");
assert.match(authorize(bob, "pilot-close", shared, { performer: null, openedBy: null }), /no rights/, "no assignee and no opener: only the owner");
assert.equal(authorize(bob, "pilot-close", { ...shared, owner_user_id: null }, {}), null, "plan without an owner: allowed");
assert.equal(authorize(null, "pilot-close", shared, {}), null, "local: everything");
// status operations: pause/resume/move take the check right (anyone who can see the plan); amend and reopen are like the outcome
for (const cmd of ["pilot-pause", "pilot-resume", "pilot-next"]) {
    assert.equal(authorize(bob, cmd, shared, {}), null, `${cmd}: anyone who can see the plan`);
    assert.match(authorize(bob, cmd, draft, {}), /no plan/, `${cmd} in an invisible plan: like no plan`);
    assert.equal(authorize(null, cmd, shared, {}), null, `${cmd} local: everything`);
}
assert.equal(authorize(me, "pilot-amend", shared, { performer: "5", openedBy: "5" }), null, "plan owner: amend");
assert.equal(authorize(bob, "pilot-amend", shared, { performer: "2", openedBy: "5" }), null, "stage assignee: amend");
assert.equal(authorize(carl, "pilot-amend", shared, { performer: "2", openedBy: "5" }), null, "opener: amend");
assert.match(authorize(sup, "pilot-amend", shared, { performer: "2", openedBy: "5" }), /no rights: amending the pilot in plan hash is for the stage assignee, the opener or the plan owner/, "amending someone else's: no (a gateway role does not help)");
assert.equal(authorize(bob, "pilot-amend", { ...shared, owner_user_id: null }, {}), null, "plan without an owner: amend allowed");
assert.equal(authorize(me, "pilot-reopen", shared, { performer: "5", openedBy: "5" }), null, "plan owner: reopen");
assert.equal(authorize(bob, "pilot-reopen", shared, { performer: "2", openedBy: "5" }), null, "stage assignee: reopen");
assert.equal(authorize(carl, "pilot-reopen", shared, { performer: "2", openedBy: "5" }), null, "opener: reopen");
assert.match(authorize(sup, "pilot-reopen", shared, { performer: "2", openedBy: "5" }), /no rights: reopening the pilot in plan hash is for the stage assignee, the opener or the plan owner/, "reopening someone else's: no");
assert.match(authorize(bob, "pilot-reopen", shared, { performer: null, openedBy: null }), /no rights/, "no assignee and no opener: only the owner");
assert.equal(authorize(null, "pilot-reopen", shared, {}), null, "local: everything");
// goals above plans: add and measure for anyone logged in; amend/close/reopen for the goal owner
// (ctx.outcomeOwner); link/unlink a stage for the goal owner or whoever writes events of the stage's plan (ctx.stageVisible). Rights go by the goal, no plan needed
assert.equal(authorize(bob, "outcome-add", null, {}), null, "add a goal: anyone logged in");
assert.equal(authorize(bob, "measure", null, {}), null, "measure: anyone logged in");
assert.equal(authorize(me, "outcome-amend", null, { outcomeOwner: "1" }), null, "goal owner: amend");
assert.match(authorize(bob, "outcome-amend", null, { outcomeOwner: "1" }), /no rights: amending the goal is only for the goal owner/);
assert.match(authorize(sup, "outcome-close", null, { outcomeOwner: "1" }), /no rights: closing the goal/, "a gateway role gives no rights on a goal");
assert.equal(authorize(bob, "outcome-reopen", null, { outcomeOwner: "2" }), null, "own goal: reopen");
assert.equal(authorize(bob, "outcome-amend", null, { outcomeOwner: null }), null, "goal without an owner (local): allowed to all");
assert.equal(authorize(bob, "outcome-link", null, { outcomeOwner: "1", stageVisible: true }), null, "writer of the stage plan's events: link");
assert.equal(authorize(bob, "outcome-link", null, { outcomeOwner: "2", stageVisible: false }), null, "own goal: link even to an invisible stage");
assert.match(authorize(bob, "outcome-link", null, { outcomeOwner: "1", stageVisible: false }), /no rights: linking a stage to the goal is for the goal owner or whoever writes events of the stage's plan/);
assert.match(authorize(bob, "outcome-unlink", null, { outcomeOwner: "1", stageVisible: false }), /no rights: unlinking a stage from the goal/);
assert.equal(authorize(bob, "outcome-unlink", null, { outcomeOwner: "1", stageVisible: true }), null, "unlink: the same set");
assert.equal(authorize(null, "outcome-amend", null, { outcomeOwner: "1" }), null, "local: everything");
// goal units: skipping a unit and returning it are only for the goal owner (like an amend), a goal without an owner: for all
assert.equal(authorize(me, "outcome-skip", null, { outcomeOwner: "1" }), null, "goal owner: skip a unit");
assert.match(authorize(bob, "outcome-skip", null, { outcomeOwner: "1" }), /no rights: skipping a unit is only for the goal owner/);
assert.match(authorize(sup, "outcome-unskip", null, { outcomeOwner: "1" }), /no rights: returning a unit to work/, "a gateway role gives no right on a unit");
assert.equal(authorize(bob, "outcome-unskip", null, { outcomeOwner: "2" }), null, "own goal: return a unit");
assert.equal(authorize(bob, "outcome-skip", null, { outcomeOwner: null }), null, "goal without an owner: skip allowed");
assert.equal(authorize(null, "outcome-skip", null, { outcomeOwner: "1" }), null, "local: everything");
// goal states: state transitions (reached/cancelled/paused/resumed) are like an amend: only the goal owner
for (const [cmd, what] of [["outcome-reach", "marking the goal reached"], ["outcome-cancel", "cancelling the goal"], ["outcome-pause", "pausing the goal"], ["outcome-resume", "resuming the goal"]]) {
    assert.equal(authorize(me, cmd, null, { outcomeOwner: "1" }), null, `${cmd}: for the goal owner`);
    assert.equal(authorize(bob, cmd, null, { outcomeOwner: "2" }), null, `${cmd}: own goal`);
    assert.equal(authorize(bob, cmd, null, { outcomeOwner: null }), null, `${cmd}: goal without an owner`);
    assert.match(authorize(bob, cmd, null, { outcomeOwner: "1" }), new RegExp(`no rights: ${what} is only for the goal owner`), `${cmd} on someone else's goal: no`);
    assert.match(authorize(sup, cmd, null, { outcomeOwner: "1" }), new RegExp(`no rights: ${what}`), `${cmd}: a gateway role gives no right`);
    assert.equal(authorize(null, cmd, null, { outcomeOwner: "1" }), null, `${cmd} local: everything`);
}
// agent of a plan, track and stage: assigned by whoever changes the structure (the plan owner); set-plan is a plan change
assert.match(authorize(bob, "set-plan", shared, {}), /no rights: set-plan in plan hash is for the owner/, "plan agent: the owner");
assert.equal(authorize(me, "set-plan", shared, {}), null, "the owner assigns the plan agent");
assert.equal(authorize(bob, "set-plan", { ...shared, owner_user_id: null }, {}), null, "plan without an owner: allowed to all");
assert.equal(authorize(null, "set-plan", shared, {}), null, "local: everything");
// access list: access to the service is granted and revoked only by admin; local without an account: the database owner
assert.equal(authorize(null, "access", null, {}), null, "access list: local is allowed");
assert.equal(authorize(me, "access", null, {}), null, "access list: admin grants");
assert.match(authorize(sup, "access", null, {}) ?? "", /no rights: access to plan/, "access list: super_admin gives no admin rights");
assert.match(authorize(bob, "access", null, {}) ?? "", /no rights: access to plan is granted by an admin/, "access list: non-admin cannot grant (support_read)");
assert.match(authorize(owner, "access", shared, {}) ?? "", /no rights: access to plan/, "access list: owning a plan gives no rights");
assert.equal(isAdmin(me) && !isAdmin(sup) && !isAdmin(bob) && !isAdmin({ id: "9" }), true, "access list: isAdmin is admin only");
assert.equal(visible(bob, draft), false);
assert.equal(visible(me, draft), true);
assert.equal(visible(null, draft), true);
// fixes of stage events: the event's author (ctx.eventActor is the event's actor_user_id, for an agent its owner)
// or the plan owner; a plan without an owner: all; local without an actor: all; a gateway role gives no rights; someone else's draft: like no plan
assert.equal(authorize(me, "fix-event", shared, { eventActor: "2" }), null, "event fix: plan owner, any event");
assert.equal(authorize(bob, "fix-event", shared, { eventActor: "2" }), null, "event fix: event author, own");
assert.equal(authorize(bob, "fix-event", shared, { eventActor: 2 }), null, "event fix: eventActor as a number, the same author");
assert.match(authorize(bob, "fix-event", shared, { eventActor: "5" }), /no rights: a fix of an event is for its author or the plan owner/, "event fix: someone else's event in someone else's plan: no");
assert.match(authorize(sup, "fix-event", shared, { eventActor: "5" }), /no rights: a fix of an event/, "event fix: a gateway role gives no right");
assert.equal(authorize(bob, "fix-event", { ...shared, owner_user_id: null }, {}), null, "event fix: plan without an owner, all");
assert.equal(authorize(bob, "fix-event", { ...shared, owner_user_id: null }, { eventActor: "5" }), null, "event fix: without an owner, also not the author");
assert.equal(authorize(null, "fix-event", shared, {}), null, "event fix: local without an actor, everything");
assert.match(authorize(bob, "fix-event", draft, { eventActor: "2" }), /no plan hash~me/, "event fix: someone else's draft, like no plan");
assert.match(authorize(bob, "fix-event", shared, {}), /no rights: a fix of an event/, "event fix: no event author and not the owner: no");
// cards: link/unlink is like changing a stage: the stage holder (ctx.holder is the account of the stage's assignee)
// or the plan owner; a plan without an owner is like the structure: all; a gateway role gives no rights; local without an actor: all
for (const cmd of ["card-link", "card-unlink"]) {
    assert.equal(authorize(null, cmd, shared, { holder: "5" }), null, `${cmd}: local without an actor, everything`);
    assert.equal(authorize(me, cmd, shared, {}), null, `${cmd}: plan owner`);
    assert.equal(authorize(bob, cmd, shared, { holder: "2" }), null, `${cmd}: stage holder`);
    assert.equal(authorize(bob, cmd, shared, { holder: 2 }), null, `${cmd}: holder as a number, the same account`);
    assert.match(authorize(bob, cmd, shared, { holder: "5" }), /no rights: (linking the stage to a card|unlinking the stage from a card) in plan hash is for the stage holder or the plan owner/, `${cmd}: someone else's stage in someone else's plan: no`);
    assert.match(authorize(bob, cmd, shared, {}), /no rights/, `${cmd}: stage without a holder: only the plan owner`);
    assert.match(authorize(sup, cmd, shared, { holder: "5" }), /no rights/, `${cmd}: a gateway role gives no right`);
    assert.equal(authorize(bob, cmd, { ...shared, owner_user_id: null }, {}), null, `${cmd}: plan without an owner: allowed to all`);
    assert.match(authorize(bob, cmd, draft, { holder: "2" }), /no plan hash~me/, `${cmd}: someone else's draft, like no plan`);
}

console.log("authz ok");

// ── co-owners (plan_owner_marks): the plan owner for rights is the primary owner OR a co-owner (isPlanOwner, the single predicate) ──
{
    const { isPlanOwner, ownsPlan, coOwnerIds } = await import("../src/authz.mjs");
    const first = { id: "1", key: "first", roles: [] }, second = { id: "2", key: "second", roles: [] }, revoked = { id: "3", key: "gone", roles: [] };
    const stranger = { id: "9", key: "str", roles: [] }, adm = { id: "8", key: "adm", roles: ["admin"] };
    const epic = { name: "epic", owner_user_id: "1", visibility: "shared", co_owners: "2" };   // the string from SQL
    const epicArr = { ...epic, co_owners: ["2"] };                                           // an array is the same
    const secret = { name: "secret", owner_user_id: "1", visibility: "private", co_owners: "2" };
    const none = { name: "free", owner_user_id: null, visibility: "shared" };
    assert.deepEqual(coOwnerIds(epic), ["2"]); assert.deepEqual(coOwnerIds({ owner_user_id: "1" }), [], "a row without the column has none");
    // (command, ctx, who may) over structure, questions, pilots, cards, fix-event — owner and co-owner pass, revoked and a stranger do not
    const rows = [
        ["add", {}], ["set", {}], ["park", {}], ["apply", {}], ["close", {}],
        ["answer", { to: "5", askedBy: "5" }], ["redirect", { to: "5", askedBy: "5" }],
        ["pilot-close", { performer: "5", openedBy: "5" }], ["card-link", { holder: "5" }], ["fix-event", { eventActor: "5" }],
    ];
    for (const plan of [epic, epicArr]) for (const [cmd, ctx] of rows) {
        assert.equal(authorize(first, cmd, plan, ctx), null, `owner: ${cmd}`);
        assert.equal(authorize(second, cmd, plan, ctx), null, `co-owner: ${cmd} (full parity)`);
        assert.match(authorize(revoked, cmd, plan, ctx), /no rights/, `a revoked co-owner is a stranger: ${cmd}`);
        assert.match(authorize(stranger, cmd, plan, ctx), /no rights/, `a stranger: ${cmd}`);
    }
    // events stay for anyone; a private plan is seen by the owner and the co-owner only
    assert.equal(authorize(stranger, "start", epic, {}), null);
    assert.equal(authorize(second, "start", secret, {}), null, "a co-owner sees and acts on a private plan");
    assert.equal(authorize(second, "add", secret, {}), null);
    assert.match(authorize(stranger, "add", secret, {}), /no plan secret/);
    assert.match(authorize(revoked, "start", secret, {}), /no plan secret/);
    assert.equal(visible(second, secret), true); assert.equal(visible(stranger, secret), false);
    // "owner" itself: the owner, a co-owner (parity) and admin grant and revoke; others do not; a plan without an owner is everyone's
    assert.equal(authorize(first, "owner", epic, {}), null); assert.equal(authorize(second, "owner", epic, {}), null, "a co-owner may grant and revoke");
    assert.equal(authorize(adm, "owner", epic, {}), null, "admin grants and revokes without being an owner");
    assert.equal(authorize(adm, "add", epic, {}) === null, false, "admin is not an owner for the structure");
    assert.match(authorize(stranger, "owner", epic, {}), /no rights: owner in plan epic/); assert.match(authorize(revoked, "owner", epic, {}), /no rights: owner/);
    // the predicate itself
    assert.equal(isPlanOwner(epic, second), true); assert.equal(isPlanOwner(epic, stranger), false); assert.equal(isPlanOwner(none, stranger), true, "no owner: everyone");
    assert.equal(ownsPlan(none, stranger), false, "ownsPlan: no owner belongs to nobody"); assert.equal(ownsPlan(epic, second), true); assert.equal(ownsPlan(epic, null), false);
    assert.equal(authorize(null, "add", epic, {}), null, "local: everything");
}

// ── spaces: the role of the plan's space (ctx.spaceRole) only narrows; undefined = as before the roles ──
{
    const { can, ROLE_RIGHTS } = await import("../src/authz.mjs");
    const owner = { id: "1", key: "me", roles: [] }, other = { id: "2", key: "bob", roles: [] };
    const pl = { name: "spc", owner_user_id: "1", visibility: "shared" };
    const A = (actor, cmd, role, ctx = {}) => authorize(actor, cmd, pl, role === undefined ? ctx : { ...ctx, spaceRole: role });
    assert.deepEqual(ROLE_RIGHTS.reader, ["read", "log", "ask"]); assert.equal(can("DEV", "event"), true); assert.equal(can("DEV", "structure"), false); assert.equal(can(null, "read"), false);
    for (const cmd of ["start", "done", "now", "pilot", "park-item"]) {
        assert.equal(A(other, cmd, undefined), null, `${cmd}: no role asked = as before`); assert.equal(A(other, cmd, "DEV"), null, `${cmd}: DEV`);
        assert.match(A(other, cmd, "reader"), /needs the space role with "event"/, `${cmd}: reader refused`); assert.match(A(other, cmd, null), /no plan spc/, `${cmd}: no role is no plan`);
    }
    assert.equal(A(other, "log", "reader"), null); assert.equal(A(other, "ask", "reader"), null); assert.match(A(other, "log", null), /no plan spc/);
    assert.match(A(other, "add", "DEV"), /is for the owner/, "DEV is not the structure");
    assert.equal(A(other, "add", "PM"), null, "PM: the structure of any plan"); assert.equal(A(owner, "add", "reader"), null, "the owner keeps the structure of their own plan");
    assert.match(A(other, "add", "DEV"), /is for the owner/);
    assert.equal(A(other, "fix-event", "PM", { eventActor: "9" }), null, "PM fixes others' events"); assert.match(A(other, "fix-event", "DEV", { eventActor: "9" }), /no rights/);
    assert.equal(A(other, "answer", "PM", { to: "9" }), null, "PM answers for the addressee"); assert.match(A(other, "answer", "DEV", { to: "9" }), /no rights/);
    assert.equal(A(null, "add", "reader"), null, "local mode: no actor, no roles");
}

// ── promise (009): a plan or a stage goes by the structure right; a question by its author, its addressee or the plan owner ──
{
    const owner = { id: "1", key: "me", roles: [] }, other = { id: "2", key: "bob", roles: [] }, carl = { id: "5", key: "carl", roles: [] }, dave = { id: "7", key: "dave", roles: [] };
    const pl = { name: "pm", owner_user_id: "1", visibility: "shared" };
    assert.equal(authorize(owner, "promise", pl, {}), null, "the plan owner promises the plan");
    assert.match(authorize(other, "promise", pl, {}), /no rights: promise in plan pm is for the owner/, "a stranger: the structure right");
    assert.equal(authorize(other, "promise", { ...pl, owner_user_id: null }, {}), null, "a plan without an owner: allowed to all, like the structure");
    const q = { to: "2", askedBy: "5", question: true };
    assert.equal(authorize(carl, "promise", pl, q), null, "the question's author promises it");
    assert.equal(authorize(other, "promise", pl, q), null, "the addressee promises it");
    assert.equal(authorize(owner, "promise", pl, q), null, "the plan owner promises any question");
    assert.match(authorize(dave, "promise", pl, q), /promising a question in plan pm is for its author, its addressee or the plan owner/, "a stranger of the question");
    // the space role: a promise of a plan or a stage is structure; of a question the question's right passes too, the structure right passes too
    assert.match(authorize(other, "promise", pl, { spaceRole: "reader" }), /needs the space role with "structure"/, "reader: no structure");
    assert.equal(authorize(other, "promise", pl, { spaceRole: "PM" }), null, "PM: the structure right");
    assert.equal(authorize(owner, "promise", pl, { spaceRole: "reader" }), null, "the owner keeps the structure of their own plan");
    assert.equal(authorize(other, "promise", pl, { ...q, spaceRole: "reader" }), null, "a question: the addressee keeps the right even with a reader role");
    assert.match(authorize(dave, "promise", pl, { to: "2", askedBy: "5", question: true, spaceRole: "reader" }), /needs the space role with "structure"/, "a stranger of a question with a reader role: the structure refusal");
    assert.match(authorize(dave, "promise", pl, { to: "2", askedBy: "5", question: true, spaceRole: "DEV" }), /promising a question/, "a stranger of a question with DEV: refused");
    assert.equal(authorize(null, "promise", pl, {}), null, "local: everything");
}
