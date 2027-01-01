// A TLS-terminating proxy, as in front of a hosted Next.js app: keeps Host, adds X-Forwarded-Proto.
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
createServer({ key: readFileSync("key.pem"), cert: readFileSync("cert.pem") }, (req, res) => {
  const up = request({ port: 3000, host: "127.0.0.1", path: req.url, method: req.method, headers: { ...req.headers, "x-forwarded-proto": "https" } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on("error", () => { res.writeHead(502); res.end(); });
  req.pipe(up);
}).listen(5443, () => console.log("tls up"));
