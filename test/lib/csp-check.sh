# csp_check <what> <curl arguments…> — an HTML answer (two requests in a row: the second one of the shared service comes from the view cache) carries a strict CSP:
# script-src is only a nonce (and 'report-sample'), without 'unsafe-inline'/'unsafe-eval' and hosts; style-src 'unsafe-inline'; frame-ancestors 'self'; the nonce of the two answers
# differs and matches the nonce of each <script> of its body; nosniff, referrer-policy. Sourced from plan.test.sh (ok/bad are its own).
csp_check() {
    local what="$1"; shift
    local line f="$T/csp-check"
    curl -s -D - -o "$f.b1" "$@" > "$f.h1"; curl -s -D - -o "$f.b2" "$@" > "$f.h2"
    line="$(node -e '
const fs = require("fs"), f = process.argv[1];
const [a, b] = ["1", "2"].map((n) => ({ h: fs.readFileSync(`${f}.h${n}`, "utf8"), body: fs.readFileSync(`${f}.b${n}`, "utf8") }));
const pol = (x) => (x.h.match(/^content-security-policy: (.*)$/im) ?? [])[1]?.trim() ?? "";
const nonceOf = (p) => (p.match(/script-src '\''nonce-([a-z0-9+/=]+)'\''/i) ?? [])[1];
const bad = [];
for (const [n, x] of [["1", a], ["2", b]]) {
    const p = pol(x), d = Object.fromEntries(p.split(";").map((s) => s.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(" ")]));
    if (!p) { bad.push(`answer ${n}: no content-security-policy`); continue; }
    // exactly one policy: a second one (for example default-src '''none''' of non-HTML answers) intersects with the first and breaks the page
    if ((x.h.match(/^content-security-policy:/gim) ?? []).length !== 1) bad.push(`answer ${n}: more than one content-security-policy header`);
    // <meta> (the build file) is the same policy without frame-ancestors (the browser does not apply it in meta)
    const meta = (x.body.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/) ?? [])[1];
    if (meta !== undefined && meta !== p.replace(/; frame-ancestors [^;]*$/, "")) bad.push(`answer ${n}: <meta> CSP is not the header policy without frame-ancestors: ${meta}`);
    if (!/^'\''nonce-[a-z0-9+/=]{22,}'\'' '\''report-sample'\''$/i.test(d["script-src"] ?? "")) bad.push(`answer ${n}: script-src: ${d["script-src"]}`);
    if (d["style-src"] !== "'\''unsafe-inline'\''") bad.push(`answer ${n}: style-src: ${d["style-src"]}`);
    if (/unsafe-eval|strict-dynamic|\*|https?:/.test(p)) bad.push(`answer ${n}: extra in the policy: ${p}`);
    for (const [k, v] of [["default-src", "'\''none'\''"], ["object-src", "'\''none'\''"], ["base-uri", "'\''none'\''"], ["frame-ancestors", "'\''self'\''"], ["connect-src", "'\''self'\''"], ["form-action", "'\''self'\''"], ["img-src", "data:"], ["font-src", undefined]])
        if (d[k] !== v) bad.push(`answer ${n}: ${k}: ${d[k]}`);
    if (!/^x-content-type-options: nosniff/im.test(x.h)) bad.push(`answer ${n}: no nosniff`);
    if (!/^referrer-policy: same-origin/im.test(x.h)) bad.push(`answer ${n}: no referrer-policy`);
    // the nonce in the body is only the nonce of the header of this answer, and it is there (own <script>)
    const ns = [...x.body.matchAll(/nonce="([^"]*)"/g)].map((m) => m[1]);
    if (ns.length < 1 || ns.some((v) => v !== nonceOf(p))) bad.push(`answer ${n}: the body nonce is not the one in the header (${ns.length})`);
}
if (nonceOf(pol(a)) && nonceOf(pol(a)) === nonceOf(pol(b))) bad.push("the nonce of the two answers is the same");
console.log(bad.length ? "FAIL " + bad.join("; ") : "ok");
' "$f")"
    [ "$line" = ok ] && ok "$what: CSP with a nonce per answer (different for two answers), without unsafe-inline/eval" || bad "$what: ${line#FAIL }"
}
