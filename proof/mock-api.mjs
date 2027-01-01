// Local stand-in for the Authbound API. Fake keys only.
// POST /__mode {"mode": "...", "sse": "on"|"off"} switches what every later answer looks like:
//   plain          the answers the SDK knows
//   fields         every successful answer, and every stream event, gets unknown fields holding MARK:
//                  one at the top, one inside every object below it (metadata excepted),
//                  and an unknown object that holds one more
//   magic-status   get, status and stream say status "approved_by_magic" once the wallet is done
//                  (the result answer still says verified)
//   magic-result   status and stream say verified, get and result say "approved_by_magic"
//   badtype-create the create answer has created_at as a number
//   badtype-result the result answer has claims_status as a number
//   leak-token     browser status answers and stream events carry result_token once verified
//   leak-claims    browser status answers and stream events carry claims once verified
//   nulls          verified browser status answers and stream events carry client_action: null and failure_code: null
//   null-status    the browser status answer is the JSON value null
// sse off: the stream answers 503, so the browser falls back to polling.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
export const MARK = "QAMARK7f3c91";
const key = MARK.toLowerCase();
const PORT = Number(process.env.MOCK_PORT ?? 4610);
const definition = JSON.parse(readFileSync(new URL("./definition.json", import.meta.url), "utf8")).definition;
let mode = "plain", sse = "on";
const started = new Map();
const policies = new Map();
const token = (policy_id) => ["e30", Buffer.from(JSON.stringify({ policy_id })).toString("base64url"), "sig"].join(".");
const ready = (id) => Date.now() - (started.get(id) ?? 0) > 2500;
const cors = (req) => ({
  "access-control-allow-origin": req.headers.origin ?? "*",
  "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
});
function mark(value, depth = 0) {
  if (Array.isArray(value)) return value.map((v) => mark(v, depth + 1));
  if (!value || typeof value !== "object") return value;
  const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "metadata" ? v : mark(v, depth + 1)]));
  out[`${key}_field`] = `${MARK} unknown field at depth ${depth}`;
  if (depth === 0) out[`${key}_object`] = { [`${key}_nested`]: `${MARK} unknown nested field` };
  return out;
}
const shape = (body) => (mode === "fields" ? mark(body) : body);
createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (pathname === "/__mode") {
    ({ mode, sse = "on" } = JSON.parse(raw));
    console.log(`[mock] mode=${mode} sse=${sse}`);
    res.writeHead(204); return res.end();
  }
  console.log(`[mock] ${mode}/${sse} ${req.method} ${pathname} origin=${req.headers.origin ?? "-"}`);
  const send = (code, body) => {
    res.writeHead(code, { "content-type": "application/json", ...cors(req) });
    res.end(JSON.stringify(code < 300 ? shape(body) : body));
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors(req)); return res.end(); }
  const secret = String(req.headers["x-authbound-key"] ?? "").startsWith("sk_test_");
  const client = req.headers.authorization === "Bearer client_token_mock";
  if (!secret && !client) return send(401, { error: { type: "authentication_error", message: "bad key" } });
  if (secret && pathname === "/v1/issuer/credential-definitions") return send(200, { object: "list", data: [definition] });
  if (secret && pathname.startsWith("/v1/issuer/credential-definitions/")) return send(200, definition);
  const at = new Date().toISOString();
  const expires = new Date(Date.now() + 600_000).toISOString();
  const action = { kind: "link", data: "openid4vp://authorize?request_uri=https%3A%2F%2Fexample.test%2Fr", expires_at: expires };
  const verification = (id, status) => ({
    object: "verification", id, status, policy_id: policies.get(id) ?? "pol_age_over_18_eudi_v1", provider: "eudi",
    env_mode: "test", created_at: mode === "badtype-create" ? 1767225600 : at, expires_at: expires,
    ...(status === "awaiting_user" ? { client_action: action } : {}),
  });
  if (req.method === "POST" && pathname === "/v1/verifications") {
    const id = `vrf_mock${started.size + 1}`;
    started.set(id, Date.now());
    policies.set(id, JSON.parse(raw || "{}").policy_id);
    return send(201, { ...verification(id, "awaiting_user"), client_token: "client_token_mock" });
  }
  if (secret && req.method === "GET" && pathname === "/v1/verifications") return send(200, { object: "list", data: [], has_more: false });
  const [, id, rest] = pathname.match(/^\/v1\/verifications\/([^/]+)(?:\/(.+))?$/) ?? [];
  if (!id) return send(404, { error: { type: "not_found", message: "not found" } });
  const browserStatus = () => {
    if (!ready(id)) return "awaiting_user";
    return mode === "magic-status" ? "approved_by_magic" : "verified";
  };
  const leak = () => (!ready(id) ? {} : mode === "leak-token" ? { result_token: token(policies.get(id)) } : mode === "leak-claims" ? { claims: { age_over_18: true } } : mode === "nulls" ? { client_action: null, failure_code: null } : {});
  if (rest === undefined && secret) return send(200, verification(id, !ready(id) ? "awaiting_user" : mode.startsWith("magic") ? "approved_by_magic" : "verified"));
  if (rest === "result" && secret) {
    return send(200, {
      verification_id: id, status: mode === "magic-result" ? "approved_by_magic" : "verified",
      result_token: token(policies.get(id)), claims_status: mode === "badtype-result" ? 5 : "none",
    });
  }
  if (rest === "status") {
    if (mode === "null-status") return send(200, null);
    const status = browserStatus();
    return send(200, { object: "verification_status", id, status, ...(status === "awaiting_user" ? { client_action: action } : {}), ...leak() });
  }
  if (rest === "events/sse") {
    if (sse === "off") return send(503, { error: { type: "api_error", message: "stream unavailable" } });
    res.writeHead(200, { "content-type": "text/event-stream", ...cors(req) });
    res.write(": open\n\n");
    const push = () => {
      const data = JSON.stringify(shape({ status: browserStatus(), ...leak() }));
      console.log(`[mock] event ${data.length} bytes${data.includes(MARK) ? " (marked)" : ""}`);
      res.write(`event: status\ndata: ${data}\n\n`);
    };
    push();
    setTimeout(() => { push(); res.end(); }, 3000);
    return;
  }
  send(404, { error: { type: "not_found", message: "not found" } });
}).listen(PORT, () => console.log("[mock] up"));
