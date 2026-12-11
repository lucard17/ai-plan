// tz.mjs — the plan time zone: "today", day boundaries and local times of journal entries (D4).
// PLAN_TZ is an IANA zone name (Europe/Berlin, America/New_York …), default UTC. An unknown zone refuses at start: dates
// computed in a silently wrong zone are worse than no dates. Days are "YYYY-MM-DD", minutes "YYYY-MM-DD HH:MM", in the zone.
export const PLAN_TZ = (() => {
    const z = String(process.env.PLAN_TZ ?? "").trim() || "UTC";
    try { new Intl.DateTimeFormat("en-US", { timeZone: z }); } catch { throw new Error(`PLAN_TZ=${z.slice(0, 64)} — not an IANA time zone (for example Europe/Berlin or UTC)`); }
    return z;
})();

// "sv-SE" formats as ISO: "YYYY-MM-DD HH:MM:SS"
const local = (t) => new Date(t).toLocaleString("sv-SE", { timeZone: PLAN_TZ, hourCycle: "h23" });
// the day of a moment in the plan time zone
export const tzDay = (t) => local(t).slice(0, 10);
// today in the plan time zone
export const todayTz = () => tzDay(Date.now());
// a moment as "YYYY-MM-DD HH:MM" in the plan time zone
export const tzMinute = (t) => local(t).slice(0, 16);
export const nowTzMinute = () => tzMinute(Date.now());
// epoch ms of a local wall time in a time zone ("YYYY-MM-DD", "HH:MM"; the zone defaults to the plan one); the offset is taken
// at that moment (DST-safe: one correction step from the UTC guess)
export function tzMs(day, hhmm = "00:00", tz = PLAN_TZ) {
    const loc = (t) => new Date(t).toLocaleString("sv-SE", { timeZone: tz, hourCycle: "h23" });
    const guess = Date.parse(`${day}T${hhmm}:00Z`);
    const off = (t) => Date.parse(loc(t).replace(" ", "T") + "Z") - t;
    const first = guess - off(guess);
    return guess - off(first);
}

// a moment as "YYYY-MM-DDTHH:MM:SS±HH:MM" in a zone (the offset of that moment: DST-safe)
const isoWithOffset = (ms, tz) => {
    const loc = new Date(ms).toLocaleString("sv-SE", { timeZone: tz, hourCycle: "h23" });
    const off = Date.parse(loc.replace(" ", "T") + "Z") - ms;
    const sign = off < 0 ? "-" : "+", a = Math.abs(off);
    return `${loc.replace(" ", "T")}${sign}${String(Math.floor(a / 3600000)).padStart(2, "0")}:${String(Math.floor((a % 3600000) / 60000)).padStart(2, "0")}`;
};
// the day of a "YYYY-MM-DD" is a real calendar day (Date.parse rolls 2026-02-30 over to March, silently)
const dayOk = (day) => { const [y, m, d] = day.split("-").map(Number); const c = new Date(Date.UTC(y, m - 1, d)); return c.getUTCFullYear() === y && c.getUTCMonth() === m - 1 && c.getUTCDate() === d; };
// the moment of a promised deadline ("due") as a person writes it (009, design "Parsing <when>"):
//   "2026-12-15 18:00"               18:00 in the plan zone (tz)
//   "2026-12-15 18:00 Europe/Moscow" 18:00 in that zone; due_tz is it
//   "2026-12-15T18:00+03:00" / "…Z"  that exact moment; due_tz is the plan zone (shown there)
//   "2026-12-15"                     the end of that day in the plan zone, stored as 23:59 with its offset
//   "none"                           withdraw the field
// Returns { due: "ISO with the offset", due_tz } or null for "none"; anything else, an unknown zone, a moment before 2000 —
// an Error with code "invalid" and the accepted forms in the message (the core turns it into its own refusal)
const DUE_FORMS = 'accepted: "YYYY-MM-DD HH:MM [zone]", "YYYY-MM-DDTHH:MM+HH:MM" (or …Z), "YYYY-MM-DD" (the end of the day), "none" (withdraw)';
export function parseDue(text, tz = PLAN_TZ) {
    const s = String(text ?? "").trim();
    const bad = () => { const e = new Error(`«${s.slice(0, 60)}»: ${DUE_FORMS}; the moment is not before 2000`); e.code = "invalid"; throw e; };
    if (s.toLowerCase() === "none") return null;
    if (!s) bad();
    const zoneOk = (z) => { try { new Intl.DateTimeFormat("en-US", { timeZone: z }); return true; } catch { return false; } };
    const at = (ms) => { if (!Number.isFinite(ms) || ms < Date.UTC(2000, 0, 1)) bad(); return ms; };
    let ms, zone;
    const mIso = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?(Z|[+-]\d{2}:\d{2})$/.exec(s);
    const mWall = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?: (\S+))?$/.exec(s);
    if (mIso) {
        if (!dayOk(mIso[1])) bad();
        ms = Date.parse(s); // the offset (or Z) is in the string itself
        if (!Number.isFinite(ms)) bad();
        zone = tz;          // shown in the plan zone
    } else if (mWall) {
        if (!dayOk(mWall[1])) bad();
        zone = mWall[3] ?? tz;
        if (!zoneOk(zone)) bad();
        ms = at(tzMs(mWall[1], mWall[2], zone));
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        if (!dayOk(s)) bad();
        zone = tz;
        ms = at(tzMs(s, "23:59", zone)); // the end of the day
    } else bad();
    return { due: isoWithOffset(ms, zone), due_tz: zone };
}
// the promise's moment as a person reads it: "15.12 18:00 MSK" — the day and time in the zone the person meant (due_tz),
// the short zone name from Intl; "UTC+3" style when the zone has no short name
export function dueLabel(due, due_tz = PLAN_TZ) {
    const ms = Date.parse(due);
    if (!Number.isFinite(ms)) return String(due ?? "");
    const loc = new Date(ms).toLocaleString("sv-SE", { timeZone: due_tz, hourCycle: "h23" });
    let name = "";
    try { name = new Intl.DateTimeFormat("en-US", { timeZone: due_tz, timeZoneName: "short" }).formatToParts(ms).find((p) => p.type === "timeZoneName")?.value ?? ""; } catch { name = ""; }
    if (!name) {
        const off = (Date.parse(loc.replace(" ", "T") + "Z") - ms) / 3600000;
        const sign = off < 0 ? "-" : "+", h = Math.floor(Math.abs(off)), m = Math.round((Math.abs(off) - h) * 60);
        name = `UTC${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
    }
    return `${loc.slice(8, 10)}.${loc.slice(5, 7)} ${loc.slice(11, 16)} ${name}`;
}
