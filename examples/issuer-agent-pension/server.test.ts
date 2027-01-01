import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type {
  ApiVerificationStatus,
  AuthboundClient,
  CreateCoreCredentialDefinitionOptions,
  CredentialDefinition,
  OpenId4VcIssuanceOffer,
  SignedVerificationResult,
  Verification,
} from "@authbound/server";
import { AuthboundClientError, verifyResultToken } from "@authbound/server";
import {
  createPensionCredentialDefinition,
  pensionCredentialClaims,
} from "./pension-flow.ts";
import { createApp, listCredentials } from "./server.ts";
import { parsePensionCredential } from "./utils.ts";

type MockFunction<Args extends unknown[], Return> = ((
  ...args: Args
) => Return) & {
  calls: Args[];
};

function mockFunction<Args extends unknown[], Return>(
  implementation: (...args: Args) => Return
): MockFunction<Args, Return> {
  const calls: Args[] = [];
  const fn = ((...args: Args) => {
    calls.push(args);
    return implementation(...args);
  }) as MockFunction<Args, Return>;
  fn.calls = calls;
  return fn;
}

interface DefinitionClaimBody {
  path: string[];
  type?: string;
  mandatory?: boolean;
}

interface DefinitionBody {
  credentialDefinitionId: string;
  vct?: string;
  aliases?: string[];
  format?: string;
  display?: { locale: string; name: string }[];
  claims: DefinitionClaimBody[];
  [field: string]: unknown;
}

// The create rules of POST /v1/issuer/credential-definitions that this
// example could break. Any field not listed, such as title, rendering or
// lifecycleStatus, is refused with 400.
const ACCEPTED_DEFINITION_FIELDS = new Set([
  "credentialDefinitionId",
  "vct",
  "format",
  "display",
  "claims",
  "validity",
  "uniqueness",
  "aliases",
  "metadata",
]);
const RESERVED_VCT_PREFIXES = [
  "urn:vc:authbound:",
  "urn:eudi:",
  "urn:eu.europa.ec.",
  "eu.europa.ec.",
  "org.iso.",
];
const CLAIM_TYPES = new Set([
  "string",
  "integer",
  "boolean",
  "date",
  "datetime",
  "object",
  "array",
  "image",
]);

function isValidClaimPath(path: string[]) {
  return (
    path.length >= 1 &&
    path.length <= 3 &&
    /^[A-Za-z]/.test(path[0]) &&
    path.every((segment) => /^[A-Za-z0-9_]{1,64}$/.test(segment))
  );
}

function contractViolations(body: DefinitionBody): string[] {
  const violations: string[] = [];
  if (!/^[a-z0-9_]{1,64}$/.test(body.credentialDefinitionId)) {
    violations.push(
      `invalid credentialDefinitionId ${body.credentialDefinitionId}`
    );
  }
  for (const field of Object.keys(body)) {
    if (!ACCEPTED_DEFINITION_FIELDS.has(field)) {
      violations.push(`the API refuses ${field}`);
    }
  }
  for (const typeIdentifier of [body.vct, ...(body.aliases ?? [])]) {
    if (
      typeof typeIdentifier === "string" &&
      RESERVED_VCT_PREFIXES.some((prefix) => typeIdentifier.startsWith(prefix))
    ) {
      violations.push(`reserved type identifier ${typeIdentifier}`);
    }
  }
  const locales = (body.display ?? []).map(({ locale }) => locale);
  if (locales.length === 0) {
    violations.push("display is missing");
  } else if (new Set(locales).size !== locales.length) {
    violations.push("display locales repeat");
  }
  for (const claim of body.claims ?? []) {
    const name = claim.path.join(".");
    if (!isValidClaimPath(claim.path)) {
      violations.push(`invalid claim path ${name}`);
    }
    if (claim.type !== undefined && !CLAIM_TYPES.has(claim.type)) {
      violations.push(`unknown type ${claim.type} of claim ${name}`);
    }
  }
  return violations;
}

function isCalendarDate(value: unknown) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)
  );
}

function fitsClaimType(type: string, value: unknown) {
  switch (type) {
    case "string":
      return typeof value === "string" && value.length > 0;
    case "date":
      return isCalendarDate(value);
    case "boolean":
      return typeof value === "boolean";
    default:
      return false;
  }
}

function offerLeaves(
  value: Record<string, unknown>,
  prefix: string[] = []
): [string[], unknown][] {
  return Object.entries(value).flatMap(([key, child]) =>
    typeof child === "object" && child !== null && !Array.isArray(child)
      ? offerLeaves(child as Record<string, unknown>, [...prefix, key])
      : [[[...prefix, key], child] as [string[], unknown]]
  );
}

// Offer claims must be declared by the definition, carry no null, include
// every mandatory claim and match each claim's type.
function offerClaimViolations(
  claims: Record<string, unknown>,
  definitionClaims: DefinitionClaimBody[]
): string[] {
  const violations: string[] = [];
  const leaves = new Map(
    offerLeaves(claims).map(([path, value]) => [path.join("."), value])
  );
  const declared = new Set(definitionClaims.map(({ path }) => path.join(".")));
  for (const [name, value] of leaves) {
    if (!declared.has(name)) {
      violations.push(`${name} is not in the definition`);
    }
    if (value === null) {
      violations.push(`${name} is null`);
    }
  }
  for (const claim of definitionClaims) {
    const name = claim.path.join(".");
    const type = claim.type ?? "string";
    if (!leaves.has(name)) {
      if (claim.mandatory) {
        violations.push(`${name} is missing`);
      }
    } else if (!fitsClaimType(type, leaves.get(name))) {
      violations.push(`${name} is not a ${type}`);
    }
  }
  return violations;
}

async function withAppServer<T>(
  app: ReturnType<typeof createApp>,
  run: (baseUrl: string) => Promise<T>
) {
  const server: Server = app.listen(0);
  try {
    const address = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function credentialDefinition(
  credentialDefinitionId: string,
  lifecycleStatus: CredentialDefinition["lifecycleStatus"] = "published",
  overrides: Partial<CredentialDefinition> = {}
): CredentialDefinition {
  return {
    object: "issuer.credential_definition",
    id: credentialDefinitionId,
    credentialDefinitionId,
    format: "dc+sd-jwt",
    vct: `https://api.example.test/issuers/prj_test/types/${credentialDefinitionId}`,
    title: "Pension Credential",
    claims: [
      {
        name: "Person.given_name",
        path: ["Person", "given_name"],
        mandatory: true,
        displayName: "Given Name",
      },
      {
        name: "Person.family_name",
        path: ["Person", "family_name"],
        mandatory: true,
        displayName: "Family Name",
      },
      {
        name: "Person.birth_date",
        path: ["Person", "birth_date"],
        mandatory: true,
        displayName: "Birth Date",
      },
      {
        name: "Person.personal_administrative_number",
        path: ["Person", "personal_administrative_number"],
        mandatory: true,
        displayName: "Person Identifier",
      },
      {
        name: "Pension.typeCode",
        path: ["Pension", "typeCode"],
        mandatory: true,
        displayName: "Type Code",
      },
      {
        name: "Pension.typeName",
        path: ["Pension", "typeName"],
        mandatory: true,
        displayName: "Type",
      },
      {
        name: "Pension.startDate",
        path: ["Pension", "startDate"],
        mandatory: true,
        displayName: "Start Date",
      },
      {
        name: "Pension.endDate",
        path: ["Pension", "endDate"],
        mandatory: false,
        displayName: "End Date",
      },
      {
        name: "Pension.provisional",
        path: ["Pension", "provisional"],
        mandatory: false,
        displayName: "Provisional",
      },
    ],
    aliases: ["pension"],
    lifecycleStatus,
    ...overrides,
  };
}

function issuanceOffer(): OpenId4VcIssuanceOffer {
  return {
    object: "openid4vc_issuance",
    id: "offer_test",
    status: "offer_created",
    credentialDefinitionId: "pension_credential_v1",
    credentials: [],
    offerUri: "openid-credential-offer://example.test",
    offerQrUri: "https://example.test/offer/qr",
    credentialIssuer: "https://issuer.example.test",
    issuanceMode: "InTime",
    txCodeRequired: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function verification(overrides: Partial<Verification> = {}): Verification {
  return {
    object: "verification",
    id: "vrf_test",
    status: "created",
    ...overrides,
  };
}

function verificationStatus(
  overrides: Partial<ApiVerificationStatus> = {}
): ApiVerificationStatus {
  return {
    object: "verification_status",
    id: "vrf_test",
    status: "created",
    ...overrides,
  };
}

function signedResult(verificationId: string): SignedVerificationResult {
  return {
    verificationId,
    status: "verified",
    resultToken: "result_token",
    claimsStatus: "none",
  };
}

// Single-key objects, so JSON.stringify already produces the RFC 8785 form.
const pensionClaims = { pension: { typeCode: "KE" } };
const pensionClaimsSalt = "pension_claims_salt";
const resultIssuer = "https://api.authbound.test";
const projectId = "project_test";
const resultSigner = generateKeyPairSync("ec", { namedCurve: "P-256" });
const forgingSigner = generateKeyPairSync("ec", { namedCurve: "P-256" });

// An ES256 result token, as Authbound signs it, over the claims digest.
function resultTokenFor(
  claims: Record<string, unknown>,
  overrides: {
    sub?: string;
    aud?: string;
    exp?: number;
    signer?: typeof resultSigner;
  } = {}
) {
  const claimsSha256 = createHash("sha256")
    .update(JSON.stringify({ claims, salt: pensionClaimsSalt }))
    .digest("hex");
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const signingInput = `${encode({ alg: "ES256", kid: "result-1" })}.${encode({
    iss: resultIssuer,
    sub: overrides.sub ?? "vrf_claims",
    aud: overrides.aud ?? projectId,
    iat: now,
    exp: overrides.exp ?? now + 3600,
    status: "verified",
    claims_sha256: claimsSha256,
  })}`;
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: (overrides.signer ?? resultSigner).privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${signingInput}.${signature}`;
}

// The real SDK verifier against this test's published result key.
const verifyResultTokenWithTestKey: AuthboundClient["verifications"]["verifyResultToken"] =
  (resultToken, options) =>
    verifyResultToken(resultToken, {
      ...options,
      keys: async () => resultSigner.publicKey,
      issuer: resultIssuer,
    });

function createMockClient(options: {
  credentialDefinitions?: Partial<
    Pick<AuthboundClient["issuer"]["credentialDefinitions"], "create" | "get">
  >;
  verifications?: Partial<
    Pick<
      AuthboundClient["verifications"],
      "create" | "getStatus" | "getResult" | "verifyResultToken"
    >
  >;
}): AuthboundClient {
  const mockClient = {
    issuer: {
      credentialDefinitions: {
        get: async (credentialDefinitionId) =>
          credentialDefinition(credentialDefinitionId),
        create: async ({ credentialDefinitionId }) =>
          credentialDefinition(credentialDefinitionId),
        ...options.credentialDefinitions,
      },
    },
    openId4Vc: {
      issuance: {
        createOffer: async () => issuanceOffer(),
      },
    },
    verifications: {
      create: async () => verification(),
      getStatus: async () => verificationStatus(),
      getResult: async (verificationId) => signedResult(verificationId),
      verifyResultToken: verifyResultTokenWithTestKey,
      ...options.verifications,
    },
  };
  return mockClient as unknown as AuthboundClient;
}

describe("issuer-agent-pension example", () => {
  beforeEach(() => {
    process.env.AUTHBOUND_PENSION_POLICY_ID = "pol_pension_test_v1";
  });

  afterEach(() => {
    mock.restoreAll();
    delete process.env.AUTHBOUND_PENSION_POLICY_ID;
    delete process.env.AUTHBOUND_API_URL;
    delete process.env.AUTHBOUND_SECRET_KEY;
    delete process.env.AUTHBOUND_PUBLISHABLE_KEY;
    delete process.env.AUTHBOUND_PROJECT_ID;
  });

  it("loads pension type codes from JSON fixtures", async () => {
    const credentials = await listCredentials();

    assert.deepEqual(
      credentials.map(({ slug, credential }) => ({
        slug,
        typeCode: credential.credentialSubject.Pension.typeCode,
        typeName: credential.credentialSubject.Pension.typeName,
        language: credential.credentialSubject.Pension["@language"],
        birthDate: credential.credentialSubject.Person.birth_date,
      })),
      [
        {
          slug: "kael",
          typeCode: "KAEL",
          typeName: "Kansaneläke",
          language: "fi_FI",
          birthDate: "1993-03-03",
        },
        {
          slug: "tkel-provisional",
          typeCode: "TKEL",
          typeName: "Pysyvä työkyvyttömyyseläke",
          language: "fi_FI",
          birthDate: "1983-12-10",
        },
        {
          slug: "tkel-disability",
          typeCode: "TKEL",
          typeName: "Pysyvä työkyvyttömyyseläke",
          language: "fi_FI",
          birthDate: "1973-09-01",
        },
        {
          slug: "kuki",
          typeCode: "KUKI",
          typeName: "Kuntoutustuki",
          language: "fi_FI",
          birthDate: "2005-10-01",
        },
        {
          slug: "kuki-expired",
          typeCode: "KUKI",
          typeName: "Rehabiliteringsstöd",
          language: "sv_FI",
          birthDate: "2003-12-03",
        },
      ]
    );
  });

  it("omits JSON-LD language metadata from new credential definitions", async () => {
    let createOptions: CreateCoreCredentialDefinitionOptions | undefined;
    const client = createMockClient({
      credentialDefinitions: {
        get: async () => {
          throw new AuthboundClientError(
            "Credential definition not found",
            "credential_definition_not_found",
            404
          );
        },
        create: async (options) => {
          createOptions = options as CreateCoreCredentialDefinitionOptions;
          return credentialDefinition(options.credentialDefinitionId);
        },
      },
    });

    await createPensionCredentialDefinition(client, "pension_credential_v1");

    assert.ok(createOptions);
    assert.equal(
      createOptions.claims.some(({ path }) => path.includes("@language")),
      false
    );
  });

  it("creates a definition and offers the API accepts on first use", async () => {
    process.env.AUTHBOUND_SECRET_KEY = "sk_test_demo_placeholder";
    process.env.AUTHBOUND_API_URL = "https://api.example.test";
    const originalFetch = globalThis.fetch;
    let created: Record<string, unknown> | undefined;
    const definitionBodies: DefinitionBody[] = [];
    const offerBodies: Record<string, unknown>[] = [];
    mock.method(
      globalThis,
      "fetch",
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = new Request(input, init);
        if (!request.url.startsWith("https://api.example.test/")) {
          return originalFetch(input, init);
        }
        const path = new URL(request.url).pathname;
        if (request.method === "GET") {
          return created
            ? Response.json(created)
            : Response.json(
                {
                  object: "error",
                  code: "credential_definition_not_found",
                  message: "Credential definition not found",
                },
                { status: 404 }
              );
        }
        if (path === "/v1/issuer/credential-definitions") {
          const body = (await request.json()) as DefinitionBody;
          definitionBodies.push(body);
          created = credentialDefinition(body.credentialDefinitionId);
          return Response.json(created, { status: 201 });
        }
        assert.equal(path, "/v1/openid4vc/issuance/offer");
        offerBodies.push((await request.json()) as Record<string, unknown>);
        return Response.json(issuanceOffer());
      }
    );
    const slugs = (await listCredentials()).map(({ slug }) => slug);

    await withAppServer(createApp(), async (baseUrl) => {
      for (const slug of slugs) {
        const response = await fetch(`${baseUrl}/offer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug }),
        });
        assert.equal(response.status, 201);
      }
    });

    assert.equal(definitionBodies.length, 1);
    const [definitionBody] = definitionBodies;
    assert.deepEqual(contractViolations(definitionBody), []);
    assert.equal(
      definitionBody.credentialDefinitionId,
      "pension_credential_v1"
    );
    assert.equal(offerBodies.length, slugs.length);
    for (const offerBody of offerBodies) {
      assert.equal("metadata" in offerBody, false);
      assert.equal(offerBody.credentialDefinitionId, "pension_credential_v1");
      assert.deepEqual(
        offerClaimViolations(
          offerBody.claims as Record<string, unknown>,
          definitionBody.claims
        ),
        []
      );
    }
  });

  it("reports the body the API refused before", () => {
    const refusedBody: DefinitionBody = {
      credentialDefinitionId: "pension-credential",
      vct: "urn:vc:authbound:pension:1.0",
      format: "dc+sd-jwt",
      title: "Pension Credential",
      aliases: ["pension"],
      claims: [{ path: ["Person", "given_name"], mandatory: true }],
      lifecycleStatus: "published",
    };

    assert.deepEqual(contractViolations(refusedBody), [
      "invalid credentialDefinitionId pension-credential",
      "the API refuses title",
      "the API refuses lifecycleStatus",
      "reserved type identifier urn:vc:authbound:pension:1.0",
      "display is missing",
    ]);
  });

  it("rethrows untyped not-found-shaped errors without creating", async () => {
    const untypedNotFound = Object.assign(new Error("not found"), {
      code: "credential_definition_not_found",
    });
    const create = mockFunction(
      async ({ credentialDefinitionId }: { credentialDefinitionId: string }) =>
        credentialDefinition(credentialDefinitionId, "published")
    );
    const client = createMockClient({
      credentialDefinitions: {
        get: async () => {
          throw untypedNotFound;
        },
        create,
      },
    });

    await assert.rejects(
      () => createPensionCredentialDefinition(client, "pension_credential_v1"),
      (error) => error === untypedNotFound
    );
    assert.equal(create.calls.length, 0);
  });

  it("reuses a published definition", async () => {
    const get = mockFunction(async () =>
      credentialDefinition("pension_credential_v1", "published")
    );
    const create = mockFunction(
      async ({ credentialDefinitionId }: { credentialDefinitionId: string }) =>
        credentialDefinition(credentialDefinitionId, "published")
    );
    const client = createMockClient({
      credentialDefinitions: { get, create },
    });

    const definition = await createPensionCredentialDefinition(
      client,
      "pension_credential_v1"
    );

    assert.equal(definition.lifecycleStatus, "published");
    assert.equal(create.calls.length, 0);
  });

  it("rejects archived definitions with new-version guidance", async () => {
    const client = createMockClient({
      credentialDefinitions: {
        get: async () =>
          credentialDefinition("pension_credential_v1", "archived"),
      },
    });

    await assert.rejects(
      () => createPensionCredentialDefinition(client, "pension_credential_v1"),
      /Create a new credential definition version/
    );
  });

  for (const lifecycleStatus of [undefined, "draft", "unexpected"]) {
    it(`rejects incompatible lifecycle status ${String(lifecycleStatus)} without creating`, async () => {
      const create = mockFunction(async () =>
        credentialDefinition("pension_credential_v1")
      );
      const client = createMockClient({
        credentialDefinitions: {
          get: async () =>
            ({
              ...credentialDefinition("pension_credential_v1"),
              lifecycleStatus,
            }) as unknown as CredentialDefinition,
          create,
        },
      });
      await assert.rejects(
        () =>
          createPensionCredentialDefinition(client, "pension_credential_v1"),
        /compatible SDK and API versions/
      );
      assert.equal(create.calls.length, 0);
    });
  }

  it("uses one configured API and secret key for issuance and verification", async () => {
    process.env.AUTHBOUND_SECRET_KEY = "sk_test_demo_placeholder";
    process.env.AUTHBOUND_API_URL = "https://api.example.test";
    const originalFetch = globalThis.fetch;
    const requests: Request[] = [];
    mock.method(
      globalThis,
      "fetch",
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = new Request(input, init);
        if (request.url.startsWith("https://api.example.test/")) {
          requests.push(request);
          if (request.method === "GET") {
            return Response.json(credentialDefinition("pension_credential_v1"));
          }
          if (
            new URL(request.url).pathname === "/v1/openid4vc/issuance/offer"
          ) {
            return Response.json(issuanceOffer());
          }
          return Response.json({
            object: "verification",
            id: "vrf_test",
            status: "created",
            policy_id: "pol_pension_test_v1",
            env_mode: "test",
            created_at: "2026-01-01T00:00:00.000Z",
            expires_at: "2999-01-01T00:00:00.000Z",
            client_token: "client_token_test",
            client_action: {
              expires_at: "2999-01-01T00:00:00.000Z",
              kind: "qr",
              data: "openid4vp://authorize?request_uri=https%3A%2F%2Fexample.test",
            },
          });
        }
        return originalFetch(input, init);
      }
    );
    await withAppServer(createApp(), async (baseUrl) => {
      const offer = await fetch(`${baseUrl}/offer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: "kael" }),
      });
      const presentation = await fetch(`${baseUrl}/verify`, { method: "POST" });
      assert.equal(offer.status, 201);
      assert.equal(presentation.status, 201);
      assert.deepEqual(
        requests.map((request) => [
          request.method,
          new URL(request.url).pathname,
        ]),
        [
          ["GET", "/v1/issuer/credential-definitions/pension_credential_v1"],
          ["POST", "/v1/openid4vc/issuance/offer"],
          ["POST", "/v1/verifications"],
        ]
      );
      for (const request of requests) {
        assert.equal(
          request.headers.get("X-Authbound-Key"),
          "sk_test_demo_placeholder"
        );
      }
    });
  });

  it("omits JSON-LD language metadata from Authbound issuance claims", async () => {
    const [credential] = await listCredentials();

    assert.deepEqual(pensionCredentialClaims(credential.credential), {
      Person: {
        given_name: "Totti",
        family_name: "Aalto",
        birth_date: "1993-03-03",
        personal_administrative_number: "030393-995E",
      },
      Pension: {
        typeCode: "KAEL",
        typeName: "Kansaneläke",
        startDate: "2024-02-01",
      },
    });
  });

  it("renders the first-commit demo UI shell", async () => {
    const app = createApp({ createClient: () => createMockClient({}) });

    await withAppServer(app, async (baseUrl) => {
      const response = await fetch(baseUrl);
      const html = await response.text();

      assert.equal(response.ok, true);
      assert.match(html, /Eläkeläistodiste — Kela demo/);
      assert.match(html, /class="topbar"/);
      assert.match(html, /class="tabs"/);
      assert.match(html, /class="wallet-link"/);
      assert.match(html, /\* \{ box-sizing: border-box; \}/);
      assert.match(html, /word-break: break-all/);
      assert.match(
        html,
        /<option value="kael" selected>Totti Aalto \(KAEL\)<\/option>/
      );
      assert.doesNotMatch(html, /id="issue-button" disabled/);
    });
  });

  it("requires an explicit credential slug when creating offers", async () => {
    const app = createApp({ createClient: () => createMockClient({}) });

    await withAppServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/offer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      assert.equal(response.status, 400);
    });
  });

  it("returns created status codes for offer and verification creation", async () => {
    process.env.AUTHBOUND_PUBLISHABLE_KEY = "pk_test_123";
    const create = mockFunction(async () =>
      verification({
        id: "vrf_created",
        status: "created",
        clientToken: "client_token_123",
        expiresAt: "2999-01-01T00:00:00.000Z",
        clientAction: {
          kind: "qr",
          data: "openid4vp://authorize?request_uri=https%3A%2F%2Fexample.test",
        },
      })
    );
    const app = createApp({
      createClient: () => createMockClient({ verifications: { create } }),
    });

    await withAppServer(app, async (baseUrl) => {
      const offerResponse = await fetch(`${baseUrl}/offer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: "kael" }),
      });
      const verificationResponse = await fetch(`${baseUrl}/verify`, {
        method: "POST",
      });

      assert.equal(offerResponse.status, 201);
      assert.equal(verificationResponse.status, 201);
    });
    const [request] = create.calls[0] as unknown as [{ policyId: string }];
    assert.equal(request.policyId, "pol_pension_test_v1");
  });

  it("names the missing setting when no verification policy is configured", async () => {
    delete process.env.AUTHBOUND_PENSION_POLICY_ID;
    const create = mockFunction(async () => verification());
    const app = createApp({
      createClient: () => createMockClient({ verifications: { create } }),
    });

    await withAppServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/verify`, { method: "POST" });

      assert.equal(response.status, 500);
      assert.match(
        ((await response.json()) as { error: string }).error,
        /^AUTHBOUND_PENSION_POLICY_ID is required/
      );
    });
    assert.equal(create.calls.length, 0);
  });

  it("does not encode a hosted verification URL as a wallet QR code", async () => {
    process.env.AUTHBOUND_PUBLISHABLE_KEY = "pk_test_123";
    const create = mockFunction(async () =>
      verification({
        id: "vrf_hosted_only",
        status: "created",
        clientToken: "client_token_123",
        expiresAt: "2999-01-01T00:00:00.000Z",
        verificationUrl: "https://app.authbound.io/v/vrf_hosted_only",
      })
    );
    const app = createApp({
      createClient: () => createMockClient({ verifications: { create } }),
    });

    await withAppServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/verify`, { method: "POST" });

      assert.equal(response.status, 500);
      assert.doesNotMatch(await response.text(), /<svg/);
    });
  });

  it("rejects impossible calendar dates in JSON fixtures", () => {
    assert.throws(
      () =>
        parsePensionCredential({
          "@context": ["https://www.w3.org/2018/credentials/v1"],
          id: "urn:authbound:pension-credential:test",
          type: ["VerifiableCredential", "PensionCredential"],
          credentialSubject: {
            Person: {
              given_name: "Test",
              family_name: "Person",
              birth_date: "1973-09-31",
              personal_administrative_number: "010973-999Y",
            },
            Pension: {
              typeCode: "TKEL",
              typeName: "Pysyvä työkyvyttömyyseläke",
              startDate: "2024-02-01",
            },
          },
        }),
      /invalid date field: birth_date/
    );
  });

  it("does not fetch signed results for unknown verification ids", async () => {
    const getResult = mockFunction(async (_verificationId: string) =>
      signedResult("vrf_leaked")
    );
    const app = createApp({
      createClient: () => createMockClient({ verifications: { getResult } }),
    });

    await withAppServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/result?id=vrf_leaked`);

      assert.equal(response.status, 404);
      assert.equal(getResult.calls.length, 0);
    });
  });

  it("does not fetch signed results before verification is verified", async () => {
    process.env.AUTHBOUND_PUBLISHABLE_KEY = "pk_test_123";
    const create = mockFunction(async () =>
      verification({
        id: "vrf_pending",
        status: "created",
        clientToken: "client_token_123",
        expiresAt: "2999-01-01T00:00:00.000Z",
        clientAction: {
          kind: "qr",
          data: "openid4vp://authorize?request_uri=https%3A%2F%2Fexample.test",
        },
      })
    );
    const getStatus = mockFunction(async () =>
      verificationStatus({ id: "vrf_pending", status: "verified" })
    );
    const getResult = mockFunction(async (verificationId: string) =>
      signedResult(verificationId)
    );

    const app = createApp({
      createClient: () =>
        createMockClient({
          verifications: { create, getStatus, getResult },
        }),
    });

    await withAppServer(app, async (baseUrl) => {
      const createResponse = await fetch(`${baseUrl}/verify`, {
        method: "POST",
      });
      assert.equal(createResponse.ok, true);

      const earlyResultResponse = await fetch(
        `${baseUrl}/result?id=vrf_pending`
      );
      assert.equal(earlyResultResponse.status, 409);
      assert.equal(getResult.calls.length, 0);

      const statusResponse = await fetch(`${baseUrl}/status?id=vrf_pending`);
      assert.equal(statusResponse.ok, true);

      const verifiedResultResponse = await fetch(
        `${baseUrl}/result?id=vrf_pending`
      );
      assert.equal(verifiedResultResponse.ok, true);
      assert.equal(getResult.calls.length, 1);
    });
  });

  it("returns claims only when a verified result token commits to them", async () => {
    process.env.AUTHBOUND_PUBLISHABLE_KEY = "pk_test_123";
    process.env.AUTHBOUND_PROJECT_ID = projectId;
    const now = Math.floor(Date.now() / 1000);

    for (const [name, claims, resultToken, expectedStatus] of [
      ["matching", pensionClaims, resultTokenFor(pensionClaims), 200],
      [
        "tampered claims",
        { pension: { typeCode: "TK" } },
        resultTokenFor(pensionClaims),
        502,
      ],
      [
        "forged signature",
        pensionClaims,
        resultTokenFor(pensionClaims, { signer: forgingSigner }),
        502,
      ],
      [
        "another verification",
        pensionClaims,
        resultTokenFor(pensionClaims, { sub: "vrf_other" }),
        502,
      ],
      [
        "another project",
        pensionClaims,
        resultTokenFor(pensionClaims, { aud: "project_other" }),
        502,
      ],
      [
        "expired token",
        pensionClaims,
        resultTokenFor(pensionClaims, { exp: now - 60 }),
        502,
      ],
    ] as const) {
      const create = mockFunction(async () =>
        verification({
          id: "vrf_claims",
          status: "created",
          clientToken: "client_token_123",
          expiresAt: "2999-01-01T00:00:00.000Z",
          clientAction: {
            kind: "qr",
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fexample.test",
          },
        })
      );
      const getStatus = mockFunction(async () =>
        verificationStatus({ id: "vrf_claims", status: "verified" })
      );
      const getResult = mockFunction(
        async (verificationId: string): Promise<SignedVerificationResult> => ({
          verificationId,
          status: "verified",
          resultToken,
          claimsStatus: "available",
          claims,
          claimsSalt: pensionClaimsSalt,
        })
      );
      const app = createApp({
        createClient: () =>
          createMockClient({
            verifications: { create, getStatus, getResult },
          }),
      });

      await withAppServer(app, async (baseUrl) => {
        await fetch(`${baseUrl}/verify`, { method: "POST" });
        await fetch(`${baseUrl}/status?id=vrf_claims`);
        const response = await fetch(`${baseUrl}/result?id=vrf_claims`);

        assert.equal(response.status, expectedStatus, name);
        if (expectedStatus === 200) {
          assert.deepEqual(await response.json(), {
            verificationId: "vrf_claims",
            status: "verified",
            claimsStatus: "available",
            claims: pensionClaims,
          });
        }
      });
    }
  });

  it("expires verification sessions from Authbound's expiresAt value", async () => {
    process.env.AUTHBOUND_PUBLISHABLE_KEY = "pk_test_123";
    const create = mockFunction(async () =>
      verification({
        id: "vrf_expired",
        status: "created",
        clientToken: "client_token_123",
        expiresAt: "2000-01-01T00:00:00.000Z",
        clientAction: {
          kind: "qr",
          data: "openid4vp://authorize?request_uri=https%3A%2F%2Fexample.test",
        },
      })
    );
    const getStatus = mockFunction(async () =>
      verificationStatus({ id: "vrf_expired", status: "created" })
    );

    const app = createApp({
      createClient: () =>
        createMockClient({ verifications: { create, getStatus } }),
    });

    await withAppServer(app, async (baseUrl) => {
      const createResponse = await fetch(`${baseUrl}/verify`, {
        method: "POST",
      });
      assert.equal(createResponse.ok, true);

      const statusResponse = await fetch(`${baseUrl}/status?id=vrf_expired`);

      assert.equal(statusResponse.status, 404);
      assert.equal(getStatus.calls.length, 0);
    });
  });
});
