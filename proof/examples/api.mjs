// Stand-in for the public /v1 credential-definition API. Rules follow
// apps/docs/issue/credential-definitions.mdx; response shape follows edge-api
// PublicCredentialDefinition. State persists in a JSON file so a second
// process run sees the definition created by the first.
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";

const port = Number(process.argv[2] ?? 4757);
const stateFile = process.argv[3];
const logFile = process.argv[4];
const load = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {});
const save = (s) => writeFileSync(stateFile, JSON.stringify(s, null, 2));
const log = (line) => appendFileSync(logFile, `${line}\n`);

const ID = /^[a-z0-9_]{1,64}$/;
const SEG_FIRST = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SEG = /^[A-Za-z0-9_]{1,64}$/;
const RESERVED = new Set(["iss","sub","aud","iat","nbf","exp","jti","vct","cnf","status"]);
const TYPES = new Set(["string","integer","boolean","date","datetime","object","array","image"]);
const TOP = new Set(["credentialDefinitionId","vct","display","claims","validity","uniqueness","aliases","metadata"]);
const CLAIM_KEYS = new Set(["path","type","mandatory","display","maxLength","items","maxItems","maxBytes","svgId"]);
const DISPLAY_KEYS = new Set(["locale","name","description","logo","backgroundColor","textColor","backgroundImage","svgTemplates"]);
const RESERVED_VCT = ["urn:vc:authbound:","urn:eudi:","urn:eu.europa.ec.","eu.europa.ec.","org.iso."];

const policies = new Set(["pol_my_pension", "pol_age_over_18_altid_test_v1"]);
const verifications = new Map();
const token = (policy) => ["e30", Buffer.from(JSON.stringify({ policy_id: policy })).toString("base64url"), "sig"].join(".");
function json(res, status, body) { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); return { status }; }
// Verifications: an unknown policy answers 400 invalid_policy; the AltID check ends as an under-18 answer.
function verification(req, res, path, raw) {
  const expires = new Date(Date.now() + 600_000).toISOString();
  if (req.method === "POST" && path === "/v1/verifications") {
    const policy = JSON.parse(raw).policy_id;
    if (!policies.has(policy)) return err(res, 400, "invalid_policy", "Unknown policy", "policy_id");
    const id = `vrf_standin${String(verifications.size + 1).padStart(8, "0")}`;
    const altid = policy.includes("altid");
    const query = `?client_id=x509_hash%3A${"k7Jq2mZs9Xw4".repeat(4)}&request_uri=https%3A%2F%2Fverifier.example.test%2Fwallet%2Frequest.jwt%2F${"Vb3nT8yLp0Rd".repeat(6)}&request_uri_method=post&state=${"hG5fK1cQ".repeat(6)}`;
    const v = { object: "verification", id, policy_id: policy, provider: "eudi", env_mode: "test", created_at: new Date().toISOString(), expires_at: expires, client_token: "client_token_standin",
      client_action: { kind: "link", data: `${altid ? "https://wallet.example.test/openid4vp" : "openid4vp://authorize"}${query}`, expires_at: expires } };
    verifications.set(id, { v, at: Date.now(), altid });
    return json(res, 201, { ...v, status: "awaiting_user" });
  }
  const [, id, rest] = path.match(/^\/v1\/verifications\/([^/]+)(?:\/(.+))?$/) ?? [];
  const item = verifications.get(id);
  if (!item) return err(res, 404, "verification_not_found", "Not found");
  const done = Date.now() - item.at > 6000;
  const status = done ? (item.altid ? "failed" : "verified") : "awaiting_user";
  if (!rest) { const { client_token, client_action, ...v } = item.v; return json(res, 200, { ...v, status, ...(status === "failed" ? { failure_code: "policy_not_satisfied" } : {}) }); }
  if (rest === "status") return json(res, 200, { object: "verification_status", id, status });
  if (rest === "result" && done) return json(res, 200, { verification_id: id, status, result_token: token(item.v.policy_id), claims_status: "none" });
  return err(res, 404, "not_found", "Route not served");
}

function err(res, status, code, message, param) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ object: "error", code, message, ...(param ? { param } : {}), retryable: false }));
  return { status, code, param };
}

function validate(body, headers) {
  // Edge validates the header format but does not refuse it on this route; we only log it.
  for (const k of ["title","rendering","lifecycleStatus"]) if (k in body) return ["body", `Unknown field ${k}`];
  if ("format" in body && body.format !== "dc+sd-jwt") return ["format", "Only dc+sd-jwt"];
  for (const k of Object.keys(body)) if (!TOP.has(k) && k !== "format") return ["body", `Unknown field ${k}`];
  if (typeof body.credentialDefinitionId !== "string" || !ID.test(body.credentialDefinitionId)) return ["credentialDefinitionId", "Must match [a-z0-9_]{1,64}"];
  if (!Array.isArray(body.display) || body.display.length < 1 || body.display.length > 16) return ["display", "1 to 16 display entries"];
  const locales = new Set();
  for (const d of body.display) {
    for (const k of Object.keys(d)) if (!DISPLAY_KEYS.has(k)) return ["display", `Unknown display field ${k}`];
    if (typeof d.locale !== "string" || locales.has(d.locale)) return ["display", "Unique locale required"];
    locales.add(d.locale);
    if (typeof d.name !== "string" || d.name.length < 1 || d.name.length > 200) return ["display", "name 1..200"];
  }
  if (!Array.isArray(body.claims) || body.claims.length < 1 || body.claims.length > 64) return ["claims", "1 to 64 claims"];
  for (const c of body.claims) {
    for (const k of Object.keys(c)) if (!CLAIM_KEYS.has(k)) return ["claims", `Unknown claim field ${k}`];
    if (!Array.isArray(c.path) || c.path.length < 1 || c.path.length > 3) return ["claims", "path 1..3 segments"];
    if (!SEG_FIRST.test(c.path[0]) || c.path.slice(1).some((s) => !SEG.test(s))) return ["claims", `Bad path ${c.path.join(".")}`];
    if (c.path.length === 1 && RESERVED.has(c.path[0])) return ["claims", "Reserved claim"];
    if (c.type !== undefined && !TYPES.has(c.type)) return ["claims", `Bad type ${c.type}`];
    if (c.mandatory !== undefined && typeof c.mandatory !== "boolean") return ["claims", "mandatory boolean"];
    for (const d of c.display ?? []) for (const k of Object.keys(d)) if (!["locale","name","description"].includes(k)) return ["claims", `Unknown claim display field ${k}`];
  }
  for (const v of [body.vct, ...(body.aliases ?? [])].filter((x) => x !== undefined)) {
    if (typeof v !== "string" || v.includes("\\") || RESERVED_VCT.some((p) => v.startsWith(p))) return [v === body.vct ? "vct" : "aliases", "Reserved or invalid type identifier"];
  }
  if (body.metadata !== undefined && JSON.stringify(body.metadata).includes("null")) return ["metadata", "No null"];
  return null;
}

function toPublic(body, projectId = "prj_qa") {
  const name = (list) => (list.find((d) => d.locale === "en") ?? list[0]).name;
  return {
    object: "issuer.credential_definition",
    id: body.credentialDefinitionId,
    credentialDefinitionId: body.credentialDefinitionId,
    version: 1,
    format: "dc+sd-jwt",
    vct: body.vct ?? `http://127.0.0.1:${port}/issuers/${projectId}/types/${body.credentialDefinitionId}`,
    title: name(body.display),
    display: body.display,
    claims: body.claims.map((c) => ({
      name: c.path.join("."),
      path: c.path,
      type: c.type ?? "string",
      mandatory: c.mandatory ?? false,
      displayName: c.display?.length ? name(c.display) : c.path.join("."),
      display: c.display ?? [],
    })),
    validity: body.validity ?? { durationSeconds: 31536000, boundedBySignerCertificate: false },
    aliases: body.aliases ?? [],
    ...(body.metadata ? { metadata: body.metadata } : {}),
    curated: false,
    lifecycleStatus: "published",
    updatedAt: new Date().toISOString(),
  };
}

// Offer claims must match the definition: mandatory claims present, typed
// values of the declared type, and no claim the definition does not declare.
function checkOfferClaims(def, claims) {
  const at = (path) => path.reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), claims);
  for (const c of def.claims) {
    const v = at(c.path);
    if (v === undefined) { if (c.mandatory) return `Missing mandatory claim ${c.name}`; continue; }
    const ok = { string: typeof v === "string", boolean: typeof v === "boolean", integer: Number.isInteger(v),
      date: typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v), datetime: typeof v === "string" && !Number.isNaN(Date.parse(v)) }[c.type];
    if (ok === false) return `Claim ${c.name} is not a ${c.type}: ${JSON.stringify(v)}`;
  }
  const declared = new Set(def.claims.map((c) => c.name));
  const walk = (o, pre) => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" && !Array.isArray(v) && !declared.has([...pre, k].join(".")) ? walk(v, [...pre, k]) : [[...pre, k].join(".")]));
  const extra = walk(claims, []).filter((n) => !declared.has(n));
  return extra.length ? `Undeclared claims ${extra.join(", ")}` : null;
}

createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, "http://x");
  const tag = `${req.method} ${url.pathname}`;
  const state = load();
  let outcome;
  const m = url.pathname.match(/^\/v1\/issuer\/credential-definitions(?:\/([^/]+))?(\/.*)?$/);
  if (url.pathname.startsWith("/v1/verifications")) {
    outcome = verification(req, res, url.pathname, raw);
  } else if (m && !m[2] && req.method === "GET" && m[1]) {
    const def = state[decodeURIComponent(m[1])];
    if (!def) outcome = err(res, 404, "credential_definition_not_found", "Credential definition not found");
    else { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(def)); outcome = { status: 200 }; }
  } else if (m && !m[1] && req.method === "POST") {
    const body = JSON.parse(raw || "{}");
    const bad = validate(body, req.headers);
    if (bad) outcome = err(res, 400, "validation_error", bad[1], bad[0]);
    else if (state[body.credentialDefinitionId]) outcome = err(res, 409, "credential_definition_conflict", "Credential definition already exists");
    else {
      state[body.credentialDefinitionId] = toPublic(body);
      save(state);
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify(state[body.credentialDefinitionId]));
      outcome = { status: 201, body };
    }
  } else if (req.method === "POST" && url.pathname === "/v1/openid4vc/issuance/offer") {
    const body = JSON.parse(raw || "{}");
    const def = state[body.credentialDefinitionId];
    const claimError = def && checkOfferClaims(def, body.claims ?? {});
    if (!def) outcome = err(res, 404, "credential_definition_not_found", "Credential definition not found");
    else if (claimError) outcome = err(res, 400, "validation_error", claimError, "claims");
    else {
      const now = new Date().toISOString();
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "openid4vc_issuance", id: "iss_qa_1", status: "offer_created", credentialDefinitionId: body.credentialDefinitionId, credentials: [], offerUri: "openid-credential-offer://?credential_offer_uri=qa", offerQrUri: null, credentialIssuer: `http://127.0.0.1:${port}`, issuanceMode: body.issuanceMode ?? "InTime", txCodeRequired: false, createdAt: now, updatedAt: now }));
      outcome = { status: 201, offerKeys: Object.keys(body) };
    }
  } else {
    outcome = err(res, 404, "not_found", "Route not served");
  }
  log(JSON.stringify({ tag, idem: req.headers["idempotency-key"] ?? null, ...outcome }));
}).listen(port, "127.0.0.1", () => log(`listening ${port}`));
