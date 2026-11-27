// Expression for browser.mjs (md mode): the SVG filter of a diagram on the plan page (MD.svg + SVG_PURIFY from ui/panel.js) against CSS bypasses.
// Returns { name: result }: true for style checks = the external address (e.x) stayed in the result (bad); own: whether url(#g) stayed.
(() => {
    mdEngine();
    const one = (x) => { const f = MD.svg.sanitize(`<svg xmlns="http://www.w3.org/2000/svg">${x}</svg>`, SVG_PURIFY); const d = document.createElement("div"); d.append(f); return d.innerHTML; };
    const style = (css) => /e\.x|#g/.test(one(`<style>${css}</style>`));
    return {
        esc: style("a{fill:\\75rl(https://e.x/a)}"), imp: style('@\\69mport "https://e.x/a";'), bs: style("a{fill:u\\rl(https://e.x/a)}"),
        cm: style("a{fill:url(/*x*/https://e.x/a)}"), plain: style("a{fill:url(https://e.x/a)}"), iset: style('a{background:image-set("https://e.x/a" 1x)}'),
        own: style("#m .a{fill:url(#g)}"),
        fill: one('<rect fill="url(https://e.x/a)"/>'), fillEsc: one('<rect fill="\\75rl(https://e.x/a)"/>'), fillOwn: one('<rect fill="url(#g)"/>'),
        marker: one('<path marker-end="url(#m)"/>'), st: one('<rect style="fill:\\75rl(https://e.x/a)"/>'), stOk: one('<rect style="fill:red"/>'),
        href: one('<a href="https://e.x"><text>t</text></a>'),
    };
})()
