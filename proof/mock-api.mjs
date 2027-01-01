// Local stand-in for the Authbound API. MOCK_STREAM=stall: the event stream never answers.
import { createServer } from "node:http";
const PORT = 4610;
const stall = process.env.MOCK_STREAM === "stall";
const started = new Map();
const policies = new Map();
// The route reads the policy from the token; it arrives over the same authenticated call as the status.
const token = (policy_id) => ["e30", Buffer.from(JSON.stringify({ policy_id })).toString("base64url"), "sig"].join(".");
const ready = (id) => process.env.MOCK_STREAM !== "phone" && Date.now() - (started.get(id) ?? 0) > 2500;
const cors = (req) => ({
  "access-control-allow-origin": req.headers.origin ?? "*",
  "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
});
createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  console.log(`[mock] ${req.method} ${pathname} origin=${req.headers.origin ?? "-"}`);
  const send = (code, body) => {
    res.writeHead(code, { "content-type": "application/json", ...cors(req) });
    res.end(JSON.stringify(body));
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors(req)); return res.end(); }
  const secret = String(req.headers["x-authbound-key"] ?? "").startsWith("sk_test_");
  const client = req.headers.authorization === "Bearer client_token_mock";
  if (!secret && !client) return send(401, { error: { type: "authentication_error", message: "bad key" } });
  if (req.method === "POST" && pathname === "/v1/verifications") {
    const id = `vrf_mock${started.size + 1}`;
    started.set(id, Date.now());
    let body = "";
    for await (const chunk of req) body += chunk;
    policies.set(id, JSON.parse(body).policy_id);
    const at = new Date().toISOString();
    const expires = new Date(Date.now() + 600_000).toISOString();
    return send(201, {
      object: "verification", id, status: "awaiting_user", policy_id: policies.get(id), provider: "eudi",
      env_mode: "test", created_at: at, expires_at: expires, client_token: "client_token_mock",
      client_action: { kind: "link", data: "openid4vp://authorize?request_uri=https%3A%2F%2Fexample.test%2Fr", expires_at: expires },
    });
  }
  const [, id, rest] = pathname.match(/^\/v1\/verifications\/([^/]+)\/(.+)$/) ?? [];
  if (!id) return send(404, { error: { type: "not_found", message: "not found" } });
  const status = ready(id) ? "verified" : "awaiting_user";
  if (rest === "result" && secret) return send(200, { verification_id: id, status: "verified", result_token: token(process.env.MOCK_STREAM === "other-policy" ? "pol_other_v1" : policies.get(id)), claims_status: "none" });
  if (rest === "status") return send(200, { object: "verification_status", id, status });
  if (rest === "events/sse") {
    if (stall) return; // held back, as by a buffering proxy
    res.writeHead(200, { "content-type": "text/event-stream", ...cors(req) });
    res.write(": open\n\n");
    const push = () => res.write(`event: status\ndata: ${JSON.stringify({ status: ready(id) ? "verified" : "awaiting_user" })}\n\n`);
    push();
    setTimeout(() => { push(); res.end(); }, 3000);
    return;
  }
  send(404, { error: { type: "not_found", message: "not found" } });
}).listen(PORT, () => console.log("[mock] up"));
