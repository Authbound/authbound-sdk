// sdk-keys.mjs <expect: fixed|published>
// Calls @authbound/server as an app's server code would, against the stand-in API in each mode,
// prints the key paths of every returned object and checks that the marker is in none of them.
import { AuthboundClient } from "@authbound/server";
const expectFixed = process.argv[2] !== "published";
const MARK = /qamark7f3c91/i;
const api = "http://localhost:4610";
const client = new AuthboundClient({ apiKey: process.env.AUTHBOUND_SECRET_KEY, apiUrl: api });
const browser = { clientToken: "client_token_mock", publishableKey: process.env.AUTHBOUND_PUBLISHABLE_KEY };
const setMode = (mode) => fetch(`${api}/__mode`, { method: "POST", body: JSON.stringify({ mode }) });
const paths = (value, prefix = "") => {
  if (Array.isArray(value)) return value.flatMap((v, i) => paths(v, `${prefix}[${i}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => [`${prefix}${prefix ? "." : ""}${k}`, ...paths(v, `${prefix}${prefix ? "." : ""}${k}`)]);
};
let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"} [server] ${name}${detail ? ` (${detail})` : ""}`); };
const attempt = (fn) => fn().then((value) => ({ value }), (error) => ({ error: `${error.name} ${error.code ?? ""} ${String(error.message).slice(0, 160)}` }));

// Detector self-test: the raw answer holds the marker, so a leak would be found.
await setMode("fields");
const raw = await (await fetch(`${api}/v1/verifications`, { method: "POST", headers: { "x-authbound-key": process.env.AUTHBOUND_SECRET_KEY }, body: "{}" })).text();
check("detector self-test: the raw create answer holds the marker", MARK.test(raw));
const sample = JSON.parse(raw);
check("detector self-test: the key-path check finds a planted marker", paths(sample).some((p) => MARK.test(p)));

const created = await attempt(() => client.verifications.create({ policyId: "pol_age_over_18_eudi_v1" }));
await new Promise((r) => setTimeout(r, 2700)); // the stand-in reports the wallet as done after 2.5 s
const id = created.value?.id ?? sample.id;
const calls = {
  create: () => Promise.resolve(created.value ?? Promise.reject(Object.assign(new Error(created.error), { name: "Create" }))),
  get: () => client.verifications.get(id),
  "getStatus (browser credentials)": () => client.verifications.getStatus(id, browser),
  getResult: () => client.verifications.getResult(id),
  list: () => client.verifications.list(),
  "issuer.credentialDefinitions.get": () => client.issuer.credentialDefinitions.get("event_ticket_authbound"),
  "issuer.credentialDefinitions.list": () => client.issuer.credentialDefinitions.list(),
};
for (const [name, call] of Object.entries(calls)) {
  const out = await attempt(call);
  if (out.error) { console.log(`INFO [server] fields ${name}: ERROR ${out.error}`); if (expectFixed) check(`fields ${name}: accepted`, false, out.error); continue; }
  const keys = paths(out.value);
  console.log(`INFO [server] fields ${name} -> ${keys.join(" ")}`);
  check(`fields ${name}: accepted, no marker in the returned key paths or values`, !keys.some((k) => MARK.test(k)) && !MARK.test(JSON.stringify(out.value)), `status=${out.value?.status ?? "-"}`);
}
if (!expectFixed) {
  check("published 0.6.0 refuses the create answer with unknown fields", Boolean(created.error), created.error ?? "accepted");
} else {
  const refused = async (mode, name, call, detail) => {
    await setMode(mode);
    const v = await attempt(() => client.verifications.create({ policyId: "pol_age_over_18_eudi_v1" }));
    if (mode !== "badtype-create") await new Promise((r) => setTimeout(r, 2700));
    const out = await attempt(() => call(v.value?.id ?? "vrf_mock1"));
    check(`${mode} ${name}: refused (${detail})`, Boolean(out.error), out.error ?? `accepted with status ${out.value?.status}`);
    return v;
  };
  await refused("magic-status", "get", (i) => client.verifications.get(i), "unknown status");
  await refused("magic-status", "getStatus", (i) => client.verifications.getStatus(i, browser), "unknown status");
  await refused("magic-result", "get", (i) => client.verifications.get(i), "unknown status");
  await refused("magic-result", "getResult", (i) => client.verifications.getResult(i), "unknown status");
  await refused("badtype-result", "getResult", (i) => client.verifications.getResult(i), "claims_status is a number");
  await setMode("badtype-create");
  const bad = await attempt(() => client.verifications.create({ policyId: "pol_age_over_18_eudi_v1" }));
  check("badtype-create create: refused (created_at is a number)", Boolean(bad.error), bad.error ?? "accepted");
  for (const mode of ["leak-token", "leak-claims"]) {
    await setMode(mode);
    const out = await attempt(() => client.verifications.getStatus(id, browser));
    const text = out.error ?? JSON.stringify(out.value);
    console.log(`INFO [server] ${mode} getStatus (browser credentials): ${out.error ? `refused: ${out.error}` : `accepted, fields dropped: ${text}`}`);
    check(`${mode} getStatus: no signed result material returned`, !/result_?token|claims|e30\./i.test(out.error ? "" : text));
  }
}
await setMode("plain");  // sse stays on
console.log(`RESULT [server] ${fails} failure(s)`);
process.exit(fails ? 1 : 0);
