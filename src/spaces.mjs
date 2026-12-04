// Spaces above plans (plan-spaces): the tree, the actor's role in a space and who sees a closed space. Pure functions over rows loaded once
// (loadSpaceModel); the callers keep the model in the readScope cache (it depends on the actor and on the base generation).
// The role in a space is the role of the NEAREST grant of the actor on the path from the space up to root (a role is inherited downwards, a narrower grant overrides a wider one);
// no grant on the path: DEV (an open space) or none (a closed node on the path: the space does not exist for the actor);
// a gateway admin is admin everywhere. A closed node on the path hides the space from someone with no grant on the path; a grant below the closed node opens only the space it is on.
import { ROLES, isAdmin } from "./authz.mjs";

export const ROOT_UID = "00000000-0000-4000-8000-000000000001";
const rank = (r) => ROLES.indexOf(r);

// all living spaces and the actor's current grants (the last journal entry per space is "grant"); the tables are small (tens of rows)
export function loadSpaceModel(db, actor) {
    const spaces = new Map(db.prepare("select uid, key, parent_uid, visibility, removed_at from spaces").all().map((r) => [r.uid, r]));
    const grants = new Map();
    if (actor) {
        const rows = db.prepare(`select g.space_uid, g.role from space_grants g join people p on p.uid = g.person_uid
            where p.account_id = ? and g.ev = 'grant' and g.id = (select max(x.id) from space_grants x where x.space_uid = g.space_uid and x.person_uid = g.person_uid)`).all(String(actor.id));
        for (const r of rows) grants.set(r.space_uid, r.role);
    }
    return { spaces, grants };
}
// the path from the space up to root (a null/unknown space is the root: plans made before the spaces)
export function spaceChain(model, uid) {
    const out = []; let cur = uid ?? ROOT_UID;
    for (let i = 0; cur && i < 64; i++) { const s = model.spaces.get(cur); if (!s) break; out.push(s); cur = s.parent_uid; }
    return out;
}
// the role of the actor in the space: a role name, or null (no role, the space is closed to them); the local mode (no actor) is not asked here
export function roleIn(model, actor, uid) {
    if (isAdmin(actor)) return "admin";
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
