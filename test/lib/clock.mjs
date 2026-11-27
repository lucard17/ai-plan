// Shifted clock for the regression (tests only): NODE_OPTIONS=--import=<this file> PLAN_TEST_SHIFT_DAYS=N — "now" (Date without arguments,
// Date.now) is shifted by N days (negative: into the past). This checks what depends on today: a report for a past period
// does not change after the fact, a stage added "earlier" goes by the date of the database.
const shift = Number(process.env.PLAN_TEST_SHIFT_DAYS ?? 0) * 86_400_000;
if (shift) {
    const Real = Date;
    class Shifted extends Real {
        constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); }
        static now() { return Real.now() + shift; }
    }
    globalThis.Date = Shifted;
}
