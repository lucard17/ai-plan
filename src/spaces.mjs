// Spaces above plans (plan-spaces): the tree, the actor's role in a space and who sees a closed space. Pure functions over rows loaded once
// (loadSpaceModel); the callers keep the model in the readScope cache (it depends on the actor and on the base generation).
// The role in a space is the role of the NEAREST grant of the actor on the path from the space up to root (a role is inherited downwards, a narrower grant overrides a wider one);
// no grant on the path: DEV (an open space) or none (a closed node on the path: the space does not exist for the actor);
// a gateway admin is admin everywhere. A closed node on the path hides the space from someone with no grant on the path; a grant below the closed node opens only the space it is on.
// A BOT is capped by its lead (plan-bot-reader): its right is never more than the lead's, so roleIn takes the LOWER of the bot's own role
// and the lead's role (model.lead — the lead's grants, loaded with the bot's model by the caller), and null when either is null.
import { ROLES, isAdmin } from "./authz.mjs";

export const ROOT_UID = "00000000-0000-4000-8000-000000000001";
const rank = (r) => ROLES.indexOf(r);

// the actor's current grants alone: space_uid → role (the last journal entry per space is "grant"); the tables are small (tens of rows)
export function loadGrants(db, actor) {
    const grants = new Map();
    if (actor) {
        const rows = db.prepare(`select g.space_uid, g.role from space_grants g join people p on p.uid = g.person_uid
            where p.account_id = ? and g.ev = 'grant' and g.id = (select max(x.id) from space_grants x where x.space_uid = g.space_uid and x.person_uid = g.person_uid)`).all(String(actor.id));
        for (const r of rows) grants.set(r.space_uid, r.role);
    }
    return grants;
}
// all living spaces and the actor's current grants
export function loadSpaceModel(db, actor) {
    const spaces = new Map(db.prepare("select uid, key, parent_uid, visibility, removed_at from spaces").all().map((r) => [r.uid, r]));
    return { spaces, grants: loadGrants(db, actor) };
}
// the path from the space up to root (a null/unknown space is the root: plans made before the spaces)
export function spaceChain(model, uid) {
    const out = []; let cur = uid ?? ROOT_UID;
    for (let i = 0; cur && i < 64; i++) { const s = model.spaces.get(cur); if (!s) break; out.push(s); cur = s.parent_uid; }
    return out;
}
// the role of one account in the space: a role name, or null (no role, the space is closed to them)
function roleOf(model, uid) {
    const chain = spaceChain(model, uid); // from the space up
    let best = null, closed = false;
    for (const n of chain) {
        const g = model.grants.get(n.uid);
        if (g && best === null) best = g; // the nearest grant wins (the chain goes from the space up), the narrower one overrides the wider
        if (n.visibility === "closed") closed = true;
    }
    // a closed node on the path hides the space unless the actor has a grant somewhere on the path (at the space itself, above it, or on a closed
    // node in between): a grant on a nested space opens that space only, not the closed parent or its neighbours (the way groups of GitLab work)
    if (closed && best === null) return null;
    return best ?? "DEV";
}
// The role of the actor in the space: a role name, or null (no role, the space is closed to them); the local mode (no actor) is not asked here.
// This is the ONE place a right or a visibility is decided for an actor, and the cap of a bot is here too (plan-bot-reader): a bot's effective
// role is the LOWER of its own role and its lead's role (model.lead — the lead's grants, loaded with the bot's model), and null when either is
// null (the bot sees no more than its lead does). A gateway admin is admin everywhere, and a bot never is (its roles carry no admin).
// Every place that decides a role or the visibility of a plan or a space goes through it (all in core.mjs, all with the model of spaceModel):
//   vis — whether the actor sees a plan row, hence planNames and every list of plans (listPlans, allView, done, report, feed, the plans of a space);
//   allow → authorize — the spaceRole of every command; spaceRoleOf — the right to fix an event;
//   spaceAddrFor (the "…" of an ancestor closed to the actor), spaceFind (an invisible space is not found), spaceNeed (a right in a space),
//   spaceList and spaceShow (the role, the journal of a space, its subspaces), planMoveSpace (PM in both spaces or the owner with DEV);
//   boards and cards: boardRows, kcardFind, boardView (can: card-move, board) and resolveAny (a card target).
export function roleIn(model, actor, uid) {
    if (!actor) return roleOf(model, uid);
    if (isAdmin(actor)) return "admin"; // a bot is never an admin (authz.isAdmin)
    const own = roleOf(model, uid);
    if (!actor.bot) return own;
    // a bot: the lead's grants are in model.lead (the caller loads them); no lead model — no role for the bot (it never gets more than its lead)
    const lead = model.lead ? roleOf(model.lead, uid) : null;
    if (own == null || lead == null) return null;
    return rank(lead) < rank(own) ? lead : own;
}
