// Kaiten card client (plan-cards): reading a card through the API, a mirror of fields for the plan entity "card", and writing
// the back link (the card's external links). ONLY THE CLI CALLS THIS, ON BEHALF OF A PERSON (since 2026-11-24):
// the plan service has no Kaiten key and never will; it accepts ready snapshots in the body and webhooks, and the back link is set
// by the person who made the link, with their own key, who reports the outcome into card_links. Requests use fetch, no dependencies.
// The key is the caller's environment variable PLAN_KAITEN_TOKEN (or KAITEN_TOKEN): its value never appears in argv, output or
// an error text. The API address is PLAN_KAITEN_URL (https://<your-space>.kaiten.ru/api/latest); there is no default (D7).
// fetchCard(ref, { url, token }) → snapshot { ext_id, url, title, type, board, column, state, members, due, src_updated_at }:
//   ref is a numeric card id or a Kaiten link (…/card/<id>); state goes by the column type: 1 → queued, 2 → in_progress, 3 → done;
//   members is [{ id, name }]; 404/403 is "no such card or the key has no access" (PlanError not_found, one text, no distinction);
//   the answer is parsed by core.kaitenCardSnap (the webhook does the same field for field, so a card looks the same wherever it came from).
import * as core from "./core.mjs";
import { PlanError } from "./core.mjs";

const env = process.env;
// the Kaiten API of your space; not set — card commands refuse with a hint
export const KAITEN_API = () => String(env.PLAN_KAITEN_URL ?? "").trim();
export const NO_URL = "kaiten: the Kaiten API address is needed (PLAN_KAITEN_URL=https://<your-space>.kaiten.ru/api/latest)";

// ref → numeric id: "12345678" or a link like …/card/12345678 (trailing /?… allowed); anything else is refused
export function cardRefId(ref) {
    const s = String(ref ?? "").trim();
    if (/^[1-9]\d{0,14}$/.test(s)) return s;
    const m = /\/card\/([1-9]\d{0,14})(?=$|[/?#])/.exec(s);
    if (m) return m[1];
    throw new PlanError("invalid", `kaiten: a card is a numeric id or a Kaiten link (…/card/<id>), got: ${s.slice(0, 80)}`);
}

// the key of the person who ran the CLI: PLAN_KAITEN_TOKEN, KAITEN_TOKEN is an equal name from other environments; refusal without the value
const userToken = () => env.PLAN_KAITEN_TOKEN || env.KAITEN_TOKEN || "";
export const NO_KEY = "kaiten: a Kaiten key is needed (PLAN_KAITEN_TOKEN): cards are read and changed with your key, the plan service has none";

// reading a card; network/parse errors are a PlanError with a text without the token; 404 and 403 are one message ("missing or no access")
export async function fetchCard(ref, { url = KAITEN_API(), token = userToken(), timeout = 15000 } = {}) {
    const id = cardRefId(ref);
    if (!url) throw new PlanError("bad_request", NO_URL);
    if (!token) throw new PlanError("bad_request", NO_KEY);
    let res;
    try {
        res = await fetch(`${String(url).replace(/\/+$/, "")}/cards/${id}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeout) });
    } catch (e) {
        const why = e?.name === "TimeoutError" || e?.name === "AbortError" ? `timeout ${Math.round(timeout / 100) / 10} s` : e?.cause?.code ?? e?.cause?.message ?? "network error";
        throw new PlanError("bad_request", `kaiten: service unreachable (${url}): ${why}`);
    }
    if (res.status === 404 || res.status === 403) throw new PlanError("not_found", `kaiten: card ${id} is missing or there is no access`);
    if (!res.ok) throw new PlanError("bad_request", `kaiten: the service answered HTTP ${res.status}`);
    const snap = core.kaitenCardSnap(await res.json().catch(() => null));
    if (!snap) throw new PlanError("bad_request", "kaiten: the service's answer was not parsed (it has no card id)");
    return snap;
}

// ── back link (since 2026-11-24 the CLI carries it out, not the service) ────────────────────────────────────────────────
// Back link (design "Back link in Kaiten"): a card with linked stages has one external link to the plan
// (…/c/C-<n>), description "plan: stages"; the write is on behalf of the person who linked the stage (their key). The outcome of each operation goes
// into card_links (core.recordCardBacklink / REST POST /api/cards/<C-n>/backlink): set with the link id, failed with the error (text without
// the key), removed means removed. The link to the plan is not lost on a refusal: the link stays, retry with aiplan cards refresh. Re-reading is
// cardsRefresh: linked cards only, not done or younger than a week, oldest-first, no more than limit per call; a snapshot is written when
// fields change (via=poll). The state machine is core.cardBacklinkAction; here only its actions are carried out.

// the card's address in the plan lives in the core (the REST answer needs it too); re-exported for older consumers
export const PLAN_APP = core.PLAN_APP;
export const planCardUrl = core.planCardUrl;
export const BACK_DESC = "plan: stages";
const errText = (e) => String(e?.message ?? e ?? "error").replace(/\s+/g, " ").trim().slice(0, 400);

// a writing request to Kaiten (the card's external links): the key is the person's env, it is not in the error text; 404 on removal is "already gone" (ok404)
async function writeApi(id, method, path, { url = KAITEN_API(), token = userToken(), timeout = 15000, body = null, ok404 = false } = {}) {
    if (!url) throw new PlanError("bad_request", NO_URL);
    if (!token) throw new PlanError("bad_request", NO_KEY);
    let res;
    try {
        res = await fetch(`${String(url).replace(/\/+$/, "")}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeout) });
    } catch (e) {
        const why = e?.name === "TimeoutError" || e?.name === "AbortError" ? `timeout ${Math.round(timeout / 100) / 10} s` : e?.cause?.code ?? e?.cause?.message ?? "network error";
        throw new PlanError("bad_request", `kaiten: service unreachable (${url}): ${why}`);
    }
    if (ok404 && res.status === 404) return null;
    if (res.status === 404 || res.status === 403) throw new PlanError("not_found", `kaiten: card ${id} is missing or there is no access`);
    if (!res.ok) throw new PlanError("bad_request", `kaiten: the service answered HTTP ${res.status}`);
    return method === "DELETE" ? null : await res.json().catch(() => null);
}
// create an external link of a card → its id in Kaiten; remove → ok404 (the link is already gone: the goal is reached)
export async function addExternalLink(ref, { url = null, description = null } = {}, opts = {}) {
    const id = cardRefId(ref);
    const d = await writeApi(id, "POST", `/cards/${id}/external-links`, { body: { url, ...(description ? { description } : {}) }, ...opts });
    const lid = d?.id ?? d?.external_link_id ?? d?.link?.id ?? d?.data?.id;
    if (lid == null || lid === "") throw new PlanError("bad_request", "kaiten: the link was created, but its id was not found in the answer");
    return String(lid);
}
export async function removeExternalLink(ref, linkId, opts = {}) {
    const id = cardRefId(ref);
    await writeApi(id, "DELETE", `/cards/${id}/external-links/${encodeURIComponent(String(linkId))}`, { ok404: true, ...opts });
    return true;
}
// carry out the core's decision (core.cardBacklinkAction) locally: put → add and record set, remove → delete and record removed,
// a refusal is failed with a text (the link in the plan stays, retry with cards refresh); noop/reconciled: the core has already caught up the journal.
// For a server plan the CLI in plan.mjs does the same, reporting the outcome with POST /api/cards/<C-n>/backlink. null means nothing to write.
async function syncCardBacklinkNow(s, cardUid, { add = addExternalLink, remove = removeExternalLink, publicUrl = (n) => planCardUrl(n), ...opts } = {}) {
    const a = core.cardBacklinkAction(s, cardUid, { urlOf: publicUrl });
    if (!a) return null;
    if (a.kind === "noop") return { state: "set", ext_link_id: a.link_id, noop: true };
    if (a.kind === "reconciled") return { state: "removed", reconciled: true };
    if (a.kind === "put") {
        try {
            const lid = await add(a.ext_id, { url: a.url, description: BACK_DESC }, opts);
            core.recordCardBacklink(s, { cardUid, extLinkId: lid, state: "set" });
            return { state: "set", ext_link_id: lid };
        } catch (e) {
            core.recordCardBacklink(s, { cardUid, state: "failed", error: errText(e) });
            return { state: "failed", error: errText(e) };
        }
    }
    try {
        await remove(a.ext_id, a.link_id, opts);
        core.recordCardBacklink(s, { cardUid, extLinkId: a.link_id, state: "removed" });
        return { state: "removed", ext_link_id: a.link_id };
    } catch (e) {
        core.recordCardBacklink(s, { cardUid, extLinkId: a.link_id, state: "failed", error: errText(e) });
        return { state: "failed", action: "remove", ext_link_id: a.link_id, error: errText(e) };
    }
}
// back link operations of one card run in turn (a promise chain per uid in this process): the decision is read
// from the journal AFTER the previous operation; otherwise two concurrent links (CLI in a row) read an empty card_links
// before the other await add finishes and send two POSTs: Kaiten gets two links, and the journal remembers the last one (removal removes
// one, the second stays forever). The chain lives while calls are queued in it; a failed step does not break it (a step does not throw anyway, but
// recordCardBacklink under a database lock may)
const backlinkChains = new Map();
export function syncCardBacklink(s, cardUid, opts = {}) {
    const step = () => syncCardBacklinkNow(s, cardUid, opts);
    const prev = backlinkChains.get(cardUid);
    const run = prev ? prev.then(step, step) : step();
    const tail = run.then(() => {}, () => {});
    backlinkChains.set(cardUid, tail);
    tail.then(() => { if (backlinkChains.get(cardUid) === tail) backlinkChains.delete(cardUid); }).catch(() => {});
    return run;
}
// back links after a link is written in the LOCAL base: the card of the new link, the removed one on unlink, and the old one on
// a move; the result goes to r.backlink (and r.backlinkFrom on a move), printed by the CLI. For a server plan the decisions come
// in the link/unlink answer, and the CLI carries them out and reports the outcome (plan.mjs, sendBacklinks)
export async function linkBacklinks(s, r) {
    if (!r) return r;
    if (r.cardUid) r.backlink = await syncCardBacklink(s, r.cardUid);
    else if (r.wasUid) r.backlink = await syncCardBacklink(s, r.wasUid);
    if (r.moved?.fromUid) r.backlinkFrom = await syncCardBacklink(s, r.moved.fromUid);
    return r;
}
// re-read the linked cards of the local base (budget: limit per call): a card with a live link, a snapshot not done
// or younger than a week, oldest snapshot first; a snapshot only when fields change (core.putPolledSnap, via=poll). An error
// of one card is a line in errors, the batch goes on; with no key set there is nothing to read the candidates with (errors in every line)
export async function cardsRefresh(s, { limit = 50, read = fetchCard, put = core.putPolledSnap, today = () => core.todayTz() } = {}) {
    const errors = [];
    let checked = 0, changed = 0;
    const cands = core.cardRefreshCandidates(s, { limit, today: today() });
    for (const c of cands) {
        try {
            const snap = await read(c.ext_id);
            checked++;
            if (put(s, c.uid, snap).changed) changed++;
        } catch (e) { errors.push({ id: `C-${c.n}`, ext_id: c.ext_id, error: errText(e) }); }
    }
    return { candidates: cands.length, checked, changed, errors };
}
// retry failed back links of the local base (both sides): cards whose last card_links record is failed
export async function cardLinksRetry(s, opts = {}) {
    const errors = [];
    let set = 0, removed = 0;
    for (const uid of core.cardsFailedBacklinks(s)) {
        const r = await syncCardBacklink(s, uid, opts);
        if (r?.state === "set") set++;
        else if (r?.state === "removed") removed++;
        else if (r?.state === "failed") errors.push({ uid, error: r.error });
    }
    return { retried: set + removed + errors.length, set, removed, errors };
}
