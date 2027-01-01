import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { AuthboundClient, AuthboundClientError } from "@authbound/server";
import { ensureEmployeeCredentialDefinition } from "./credential-definition.mjs";

const apiUrl = "https://api.example.test";

// The create rules of POST /v1/issuer/credential-definitions. Any other field,
// such as title, rendering or lifecycleStatus, is refused with 400.
const ACCEPTED_FIELDS = new Set([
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
const RESERVED_CLAIM_NAMES = new Set([
  "iss",
  "sub",
  "aud",
  "iat",
  "nbf",
  "exp",
  "jti",
  "vct",
  "cnf",
  "status",
]);

function assertAcceptedDefinitionBody(body) {
  assert.match(body.credentialDefinitionId, /^[a-z0-9_]{1,64}$/);
  for (const field of Object.keys(body)) {
    assert.ok(ACCEPTED_FIELDS.has(field), `the API refuses ${field}`);
  }
  if (body.format !== undefined) {
    assert.equal(body.format, "dc+sd-jwt");
  }
  for (const typeIdentifier of [body.vct, ...(body.aliases ?? [])]) {
    if (typeIdentifier === undefined) {
      continue;
    }
    for (const prefix of RESERVED_VCT_PREFIXES) {
      assert.ok(
        !typeIdentifier.startsWith(prefix),
        `${typeIdentifier} uses the reserved prefix ${prefix}`
      );
    }
  }

  assert.ok(Array.isArray(body.display));
  assert.ok(body.display.length >= 1 && body.display.length <= 16);
  const locales = body.display.map(({ locale }) => locale);
  assert.equal(new Set(locales).size, locales.length);
  for (const entry of body.display) {
    assert.equal(typeof entry.locale, "string");
    assert.ok(entry.name.length >= 1 && entry.name.length <= 200);
  }

  assert.ok(body.claims.length >= 1 && body.claims.length <= 64);
  for (const claim of body.claims) {
    assert.ok(claim.path.length >= 1 && claim.path.length <= 3);
    assert.match(claim.path[0], /^[A-Za-z][A-Za-z0-9_]{0,63}$/);
    for (const segment of claim.path.slice(1)) {
      assert.match(segment, /^[A-Za-z0-9_]{1,64}$/);
    }
    assert.ok(!RESERVED_CLAIM_NAMES.has(claim.path[0]));
    if (claim.type !== undefined) {
      assert.ok(
        CLAIM_TYPES.has(claim.type),
        `unknown claim type ${claim.type}`
      );
    }
  }
}

function publishedDefinition(body) {
  return {
    object: "issuer.credential_definition",
    id: body.credentialDefinitionId,
    credentialDefinitionId: body.credentialDefinitionId,
    version: 1,
    format: "dc+sd-jwt",
    vct: `${apiUrl}/issuers/prj_test/types/${body.credentialDefinitionId}`,
    title: body.display[0].name,
    display: body.display,
    claims: body.claims.map((claim) => ({
      name: claim.path.join("."),
      path: claim.path,
      type: claim.type ?? "string",
      mandatory: claim.mandatory ?? false,
      displayName: claim.display?.[0]?.name ?? claim.path.at(-1),
      ...(claim.display ? { display: claim.display } : {}),
    })),
    aliases: body.aliases ?? [],
    ...(body.metadata ? { metadata: body.metadata } : {}),
    lifecycleStatus: "published",
  };
}

function mockFunction(implementation) {
  const calls = [];
  const fn = (...args) => {
    calls.push(args);
    return implementation(...args);
  };
  fn.calls = calls;
  return fn;
}

function clientWithDefinition(definition) {
  const create = mockFunction(async () => {
    throw new Error("create must not be called");
  });
  return {
    create,
    client: {
      issuer: {
        credentialDefinitions: { get: async () => definition, create },
      },
    },
  };
}

describe("issuer-agent-basic credential definition", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it("creates a definition the API accepts when none exists", async () => {
    const requests = [];
    mock.method(globalThis, "fetch", async (input, init) => {
      const request = new Request(input, init);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
        body,
      });
      if (request.method === "GET") {
        return Response.json(
          {
            object: "error",
            code: "credential_definition_not_found",
            message: "Credential definition not found",
          },
          { status: 404 }
        );
      }
      return Response.json(publishedDefinition(body), { status: 201 });
    });
    const authbound = new AuthboundClient({
      apiKey: `sk_test_${"x".repeat(32)}`,
      apiUrl,
    });

    const definition = await ensureEmployeeCredentialDefinition(
      authbound,
      "employee_badge_v1"
    );

    assert.deepEqual(
      requests.map(({ method, path }) => [method, path]),
      [
        ["GET", "/v1/issuer/credential-definitions/employee_badge_v1"],
        ["POST", "/v1/issuer/credential-definitions"],
      ]
    );
    assertAcceptedDefinitionBody(requests[1].body);
    assert.equal(requests[1].body.credentialDefinitionId, "employee_badge_v1");
    assert.equal(definition.lifecycleStatus, "published");
  });

  it("reuses a published definition", async () => {
    const existing = publishedDefinition({
      credentialDefinitionId: "employee_badge_v1",
      display: [{ locale: "en", name: "Employee Badge" }],
      claims: [{ path: ["Employee", "given_name"], mandatory: true }],
    });
    const { client, create } = clientWithDefinition(existing);

    const definition = await ensureEmployeeCredentialDefinition(
      client,
      "employee_badge_v1"
    );

    assert.equal(definition, existing);
    assert.equal(create.calls.length, 0);
  });

  it("stops on an archived definition", async () => {
    const { client, create } = clientWithDefinition({
      credentialDefinitionId: "employee_badge_v1",
      lifecycleStatus: "archived",
    });

    await assert.rejects(
      () => ensureEmployeeCredentialDefinition(client, "employee_badge_v1"),
      /Create a new credential definition version/
    );
    assert.equal(create.calls.length, 0);
  });

  for (const lifecycleStatus of [undefined, "draft", "unexpected"]) {
    it(`stops on lifecycle status ${String(lifecycleStatus)}`, async () => {
      const { client, create } = clientWithDefinition({
        credentialDefinitionId: "employee_badge_v1",
        lifecycleStatus,
      });

      await assert.rejects(
        () => ensureEmployeeCredentialDefinition(client, "employee_badge_v1"),
        /compatible SDK and API versions/
      );
      assert.equal(create.calls.length, 0);
    });
  }

  it("rethrows errors other than the typed not-found error", async () => {
    const forbidden = new AuthboundClientError(
      "Forbidden",
      "insufficient_scope",
      403
    );
    const create = mockFunction(async () => {
      throw new Error("create must not be called");
    });
    const client = {
      issuer: {
        credentialDefinitions: {
          get: async () => {
            throw forbidden;
          },
          create,
        },
      },
    };

    await assert.rejects(
      () => ensureEmployeeCredentialDefinition(client, "employee_badge_v1"),
      (error) => error === forbidden
    );
    assert.equal(create.calls.length, 0);
  });
});
