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
// epoch ms of a local wall time in the plan time zone ("YYYY-MM-DD", "HH:MM"); the offset is taken at that moment (DST-safe:
// one correction step from the UTC guess)
export function tzMs(day, hhmm = "00:00") {
    const guess = Date.parse(`${day}T${hhmm}:00Z`);
    const off = (t) => Date.parse(local(t).replace(" ", "T") + "Z") - t;
    const first = guess - off(guess);
    return guess - off(first);
}
