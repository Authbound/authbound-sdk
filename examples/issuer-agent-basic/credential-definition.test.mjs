import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { AuthboundClient, AuthboundClientError } from "@authbound/server";
import { ensureEmployeeCredentialDefinition } from "./credential-definition.mjs";

const apiUrl = "https://api.example.test";

// The create rules of POST /v1/issuer/credential-definitions that this
// example could break. Any field not listed, such as title, rendering or
// lifecycleStatus, is refused with 400.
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

function isValidClaimPath(path) {
  return (
    path.length >= 1 &&
    path.length <= 3 &&
    /^[A-Za-z]/.test(path[0]) &&
    path.every((segment) => /^[A-Za-z0-9_]{1,64}$/.test(segment))
  );
}

function contractViolations(body) {
  const violations = [];
  if (!/^[a-z0-9_]{1,64}$/.test(body.credentialDefinitionId)) {
    violations.push(
      `invalid credentialDefinitionId ${body.credentialDefinitionId}`
    );
  }
  for (const field of Object.keys(body)) {
    if (!ACCEPTED_FIELDS.has(field)) {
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
    assert.deepEqual(contractViolations(requests[1].body), []);
    assert.equal(requests[1].body.credentialDefinitionId, "employee_badge_v1");
    assert.equal(definition.lifecycleStatus, "published");
  });

  it("reports the body the API refused before", () => {
    const refusedBody = {
      credentialDefinitionId: "employee_badge_v1",
      vct: "urn:vc:authbound:employee-badge:1.0",
      format: "dc+sd-jwt",
      title: "Employee Badge",
      aliases: ["employee_badge"],
      claims: [{ path: ["Employee", "given_name"], mandatory: true }],
      lifecycleStatus: "published",
    };

    assert.deepEqual(contractViolations(refusedBody), [
      "the API refuses title",
      "the API refuses lifecycleStatus",
      "reserved type identifier urn:vc:authbound:employee-badge:1.0",
      "display is missing",
    ]);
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
