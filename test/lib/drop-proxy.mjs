// Test proxy for test/plan.test.sh: forwards everything to the service and loses the answer to the first DROPS (default 1) plan publishes
// (PUT /api/plans/<p>): the server has carried out the request, the client gets no answer. Not part of the product.
import http from "node:http";
const [lport, tport] = process.argv.slice(2).map(Number);
let dropped = 0;
http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c)).on("end", () => {
        const body = Buffer.concat(chunks);
        const up = http.request({ host: "127.0.0.1", port: tport, path: req.url, method: req.method, headers: req.headers }, (ur) => {
            const b = [];
            ur.on("data", (c) => b.push(c)).on("end", () => {
                if (req.method === "PUT" && /^\/api\/plans\/[^/?]+$/.test(req.url) && dropped < Number(process.env.DROPS ?? 1)) { dropped++; req.socket.destroy(); return; }
                res.writeHead(ur.statusCode, ur.headers); res.end(Buffer.concat(b));
            });
        });
        up.end(body);
    });
}).listen(lport, "127.0.0.1");
