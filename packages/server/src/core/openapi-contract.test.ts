import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type OpenApiSchema = Record<string, unknown>;
type OpenApiDocument = {
  paths?: Record<string, Record<string, unknown>>;
  components?: {
    schemas?: Record<string, OpenApiSchema>;
  };
};

const issuerSdkContract = [
  {
    method: "get",
    path: "/v1/issuer/credential-definitions",
    operationId: "listCredentialDefinitions",
  },
  {
    method: "post",
    path: "/v1/issuer/credential-definitions",
    operationId: "createCredentialDefinition",
  },
  {
    method: "get",
    path: "/v1/issuer/credential-definitions/{credentialDefinitionId}",
    operationId: "getCredentialDefinition",
  },
  {
    method: "patch",
    path: "/v1/issuer/credential-definitions/{credentialDefinitionId}",
    operationId: "updateCredentialDefinition",
  },
  {
    method: "post",
    path: "/v1/issuer/credential-definitions/{credentialDefinitionId}/archive",
    operationId: "archiveCredentialDefinition",
  },
  {
    method: "post",
    path: "/v1/issuer/credential-definitions/{credentialDefinitionId}/publish",
    operationId: "publishCredentialDefinition",
  },
  {
    method: "post",
    path: "/v1/openid4vc/issuance/offer",
    operationId: "createOpenId4VcIssuanceOffer",
  },
  {
    method: "get",
    path: "/v1/openid4vc/issuance",
    operationId: "listOpenId4VcIssuance",
  },
  {
    method: "get",
    path: "/v1/openid4vc/issuance/{issuanceId}",
    operationId: "getOpenId4VcIssuance",
  },
  {
    method: "patch",
    path: "/v1/openid4vc/issuance/{issuanceId}",
    operationId: "updateOpenId4VcIssuance",
  },
  {
    method: "post",
    path: "/v1/openid4vc/issuance/{issuanceId}/cancel",
    operationId: "cancelOpenId4VcIssuance",
  },
] as const;

const policySdkContract = [
  {
    method: "post",
    path: "/v1/policies",
    operationId: "createPolicy",
  },
  {
    method: "get",
    path: "/v1/policies",
    operationId: "listPolicies",
  },
  {
    method: "get",
    path: "/v1/policies/{id}",
    operationId: "getPolicy",
  },
  {
    method: "post",
    path: "/v1/policies/{id}/archive",
    operationId: "archivePolicy",
  },
  {
    method: "get",
    path: "/v1/wallet-profiles",
    operationId: "listWalletProfiles",
  },
] as const;

const rootOpenApiPath = resolve(
  process.cwd(),
  "../../../../docs/api/openapi.yaml"
);
const describeWithRootOpenApi = existsSync(rootOpenApiPath)
  ? describe
  : describe.skip;

describeWithRootOpenApi("public issuer SDK/OpenAPI contract", () => {
  function readRootOpenApiText(): string {
    return readFileSync(rootOpenApiPath, "utf8");
  }

  function readRootOpenApi(): OpenApiDocument {
    return parse(readRootOpenApiText()) as OpenApiDocument;
  }

  function getSchema(document: OpenApiDocument, name: string): OpenApiSchema {
    const schema = document.components?.schemas?.[name];
    if (!schema) {
      throw new Error(`Missing OpenAPI schema: ${name}`);
    }
    return schema;
  }

  it("keeps documented issuer paths aligned with SDK method paths", () => {
    const openApi = readRootOpenApiText();

    for (const route of [...issuerSdkContract, ...policySdkContract]) {
      expect(openApi).toContain(`  ${route.path}:`);
      expect(openApi).toContain(`      operationId: ${route.operationId}`);
      expect(openApi).toContain(`    ${route.method}:`);
    }
  });

  it("documents lifecycle-discriminated credential definition contracts", () => {
    const openApi = readRootOpenApi();
    const lifecycleStatus = getSchema(
      openApi,
      "CredentialDefinitionLifecycleStatus"
    );
    const createRequest = getSchema(
      openApi,
      "CreateCredentialDefinitionRequest"
    );
    const definitionBase = getSchema(openApi, "CredentialDefinitionBase");
    const publicMetadata = getSchema(openApi, "PublicMetadata");
    const definitionBaseProperties = definitionBase.properties as
      | Record<string, OpenApiSchema>
      | undefined;

    expect(lifecycleStatus).toMatchObject({
      type: "string",
      enum: ["draft", "published", "archived"],
    });
    expect(createRequest.oneOf).toEqual([
      {
        $ref: "#/components/schemas/CreatePublishedCredentialDefinitionRequest",
      },
      { $ref: "#/components/schemas/CreateDraftCredentialDefinitionRequest" },
    ]);
    expect(definitionBase.required).toEqual(
      expect.arrayContaining(["vct", "claims", "aliases", "lifecycleStatus"])
    );
    expect(definitionBaseProperties?.rendering).toEqual({
      $ref: "#/components/schemas/CredentialDefinitionRendering",
    });
    expect(definitionBaseProperties?.metadata).toEqual({
      $ref: "#/components/schemas/PublicMetadata",
    });
    expect(publicMetadata).toMatchObject({
      type: "object",
      maxProperties: 128,
      propertyNames: {
        not: { enum: ["__proto__", "prototype", "constructor"] },
      },
      additionalProperties: { $ref: "#/components/schemas/PublicJson" },
      "x-authbound-max-depth": 8,
      "x-authbound-max-nodes": 1024,
    });
  });

  it("documents verification policy authoring shapes used by the SDK", () => {
    const openApi = readRootOpenApi();
    const createPolicyRequest = getSchema(openApi, "CreatePolicyRequest");
    const policy = getSchema(openApi, "Policy");
    const createPolicyProperties = createPolicyRequest.properties as
      | Record<string, OpenApiSchema>
      | undefined;
    const policyProperties = policy.properties as
      | Record<string, OpenApiSchema>
      | undefined;

    expect(createPolicyRequest.required).toEqual(["name", "requested_claims"]);
    expect(createPolicyRequest.not).toEqual({ required: ["return_attrs"] });
    expect(createPolicyProperties?.return_attrs).toBeUndefined();
    expect(createPolicyProperties?.credential_definition_id).toMatchObject({
      type: "string",
    });
    expect(createPolicyProperties?.requested_claims).toMatchObject({
      type: "array",
      items: {
        oneOf: [{ type: "string" }, { type: "object", required: ["claim"] }],
      },
    });
    expect(createPolicyProperties?.profile).toMatchObject({
      enum: ["haip", "diip", "it_wallet"],
    });
    expect(createPolicyProperties?.authorization_request_scheme).toMatchObject({
      enum: ["openid4vp", "haip-vp", "mdoc-openid4vp"],
    });
    expect(createPolicyProperties?.trust_source_id).toMatchObject({
      type: "string",
    });
    expect(policyProperties?.profile).toMatchObject({ type: "string" });
    expect(policyProperties?.authorization_request_scheme).toMatchObject({
      type: "string",
    });
    expect(getSchema(openApi, "WalletProfile").required).toEqual([
      "object",
      "id",
      "status",
      "formats",
      "authorization_request_schemes",
    ]);
    expect(policy.required).toContain("verification_config_id");
    expect(policyProperties?.object).toMatchObject({
      enum: ["policy"],
      type: "string",
    });
    expect(policyProperties?.target_type).toMatchObject({
      oneOf: [
        { $ref: "#/components/schemas/PolicyTargetType" },
        { type: "null" },
      ],
    });
    expect(policyProperties?.format).toMatchObject({
      oneOf: [
        { $ref: "#/components/schemas/PolicyCredentialFormat" },
        { type: "null" },
      ],
    });
  });

  it("documents nullable public verification fields accepted by the SDK parser", () => {
    const openApi = readRootOpenApi();
    const verificationStatus = getSchema(openApi, "VerificationStatus");
    const verificationStatusProperties = verificationStatus.properties as
      | Record<string, OpenApiSchema>
      | undefined;
    const verification = getSchema(openApi, "Verification");
    const verificationProperties = verification.properties as
      | Record<string, OpenApiSchema>
      | undefined;

    expect(verificationStatus.type).toBe("object");
    expect(verificationStatus.description).toBe(
      "Lightweight status for client-side polling"
    );
    expect(verificationStatus.required).toEqual(["object", "id", "status"]);
    expect(verificationStatusProperties?.object).toMatchObject({
      enum: ["verification_status"],
      type: "string",
    });
    expect(verificationStatusProperties?.failure_code).toMatchObject({
      type: ["string", "null"],
    });
    expect(verificationProperties?.terminal_at).toMatchObject({
      type: ["string", "null"],
    });
  });

  it("documents public verification provider vocabulary and cancel response shape", () => {
    const openApi = readRootOpenApi();
    const verification = getSchema(openApi, "Verification");
    const verificationProperties = verification.properties as
      | Record<string, OpenApiSchema>
      | undefined;
    const cancelRoute = openApi.paths?.["/v1/verifications/{id}/cancel"]
      ?.post as
      | {
          responses: Record<
            string,
            { content: { "application/json": { schema: { $ref: string } } } }
          >;
        }
      | undefined;

    expect(verificationProperties?.provider).toMatchObject({
      enum: ["eudi"],
      type: "string",
    });
    expect(verificationProperties?.failure_code).toMatchObject({
      enum: [
        "presentation_invalid",
        "credential_expired",
        "credential_revoked",
        "issuer_untrusted",
        "policy_not_satisfied",
        "processing_timeout",
        "provider_error",
        "user_declined",
        "wallet_error",
        null,
      ],
      type: ["string", "null"],
    });
    expect(
      cancelRoute?.responses["200"].content["application/json"].schema.$ref
    ).toBe("#/components/schemas/Verification");
  });
});
