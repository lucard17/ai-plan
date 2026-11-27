// plan output without uid differences between copies (local / server parity in plan.test.sh): each uuid becomes the address of an entity of the same output
// (plan, track:<key>, item:<key>, removed:<key>), the others (uids of journal records) become "uuid". Links are compared by the target's address:
// waits_uid { a: <uid> } → { a: "item:a" }. Not JSON: a uuid in the text → "uuid".
const UU = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let b = "";
process.stdin.on("data", (d) => (b += d)).on("end", () => {
    let j;
    try { j = JSON.parse(b); } catch { process.stdout.write(b.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "uuid")); return; }
    const name = new Map();
    if (j && typeof j.uid === "string") name.set(j.uid, "plan");
    for (const t of j?.tracks ?? []) if (t.uid) name.set(t.uid, `track:${t.key}`);
    for (const i of j?.items ?? []) if (i.uid) name.set(i.uid, `item:${i.key}`);
    for (const r of j?.removed ?? []) if (r.uid) name.set(r.uid, `removed:${r.key}`);
    const norm = (v) => (typeof v === "string" && UU.test(v) ? name.get(v) ?? "uuid" : Array.isArray(v) ? v.map(norm) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)])) : v);
    console.log(JSON.stringify(norm(j), null, 2));
});
