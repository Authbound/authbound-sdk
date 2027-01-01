// Local stand-in for the Authbound API: just enough for the Nuxt module's
// verification and session routes. Shapes follow packages/server/src/core tests.
import { createServer } from "node:http";

const port = Number(process.env.MOCK_PORT ?? 4610);
const now = () => new Date().toISOString();
let counter = 0;

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  // Server calls carry the secret key in X-Authbound-Key; browser calls a client token.
  const key = String(req.headers["x-authbound-key"] ?? "");
  const auth = req.headers.authorization ?? "";
  console.log(`[mock] ${req.method} ${url.pathname} key=${key.slice(0, 8)} bearer=${auth.length > 0}`);
  const browserStatus = req.method === "GET" && /\/status$/.test(url.pathname) && auth === "Bearer client_token_mock";
  if (!key.startsWith("sk_test_") && !browserStatus) {
    return send(res, 401, { error: { type: "authentication_error", message: "bad key" } });
  }
  if (req.method === "POST" && url.pathname === "/v1/verifications") {
    counter += 1;
    const expires = new Date(Date.now() + 600_000).toISOString();
    return send(res, 201, {
      object: "verification",
      id: `vrf_mock${counter}`,
      status: "awaiting_user",
      policy_id: "pol_age_over_18_eudi_v1",
      provider: "eudi",
      env_mode: "test",
      created_at: now(),
      expires_at: expires,
      client_action: {
        kind: "link",
        data: "openid4vp://authorize?request_uri=https%3A%2F%2Fexample.test%2Frequest",
        expires_at: expires,
      },
      client_token: "client_token_mock",
    });
  }
  const result = url.pathname.match(/^\/v1\/verifications\/([^/]+)\/result$/);
  if (req.method === "GET" && result) {
    return send(res, 200, {
      verification_id: result[1],
      status: "verified",
      result_token: ["e30", Buffer.from(JSON.stringify({ policy_id: "pol_age_over_18_eudi_v1" })).toString("base64url"), "sig"].join("."),
      claims_status: "none",
    });
  }
  const status = url.pathname.match(/^\/v1\/verifications\/([^/]+)\/status$/);
  if (req.method === "GET" && status) {
    return send(res, 200, { object: "verification_status", id: status[1], status: "verified" });
  }
  send(res, 404, { error: { type: "not_found", message: "not found" } });
}).listen(port, () => console.log(`[mock] listening on ${port}`));
