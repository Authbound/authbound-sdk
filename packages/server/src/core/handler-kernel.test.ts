import { describe, expect, it, vi } from "vitest";
import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "../generated/api-contract";
import { AuthboundClientError } from "./client";
import {
  createVerificationHandlerKernel,
  finalizeSessionHandlerKernel,
  processWebhookHandlerKernel,
} from "./handler-kernel";
import type {
  AuthboundConfig,
  AuthboundVerificationContext,
  IssuanceWebhookEvent,
  WebhookEvent,
} from "./types";
import { generateWebhookSignature } from "./webhooks";

const config: AuthboundConfig = {
  apiKey: `sk_test_${"x".repeat(32)}`,
  publishableKey: `pk_test_${"x".repeat(32)}`,
  secret: "session-secret-at-least-32-characters",
  apiUrl: "https://api.authbound.test",
  webhookSecret: "whsec_test_secret",
  routes: {
    protected: [],
    verify: "/verify",
    callback: "/api/authbound/webhook",
  },
};

/** A result token with the given claims; the session route reads it without verifying it. */
function resultTokenWith(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "ES256", typ: "JWT" })}.${encode({
    iss: "https://api.authbound.test",
    sub: "vrf_test123",
    status: "verified",
    claims_sha256: null,
    ...claims,
  })}.signature`;
}

describe("framework handler kernel", () => {
  it("names the missing field when the create request fails validation", async () => {
    const result = await createVerificationHandlerKernel({
      requestBody: { customerUserRef: "user_123" },
      config,
      client: { verifications: { create: vi.fn() } },
    });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: "Invalid request: policyId is required",
      code: "INVALID_REQUEST",
      details: {
        issues: [{ path: "policyId", message: "is required" }],
      },
    });
  });

  it.each([
    {
      name: "empty policy ID",
      requestBody: { policyId: "" },
      expectedError: "Invalid request: policyId must not be empty",
      expectedIssue: { path: "policyId", message: "must not be empty" },
    },
    {
      name: "non-string policy ID",
      requestBody: { policyId: 42 },
      expectedError: "Invalid request: policyId must be a string",
      expectedIssue: { path: "policyId", message: "must be a string" },
    },
    {
      name: "unsupported provider",
      requestBody: {
        policyId: "pol_test_v1",
        provider: "private-provider-token",
      },
      expectedError: "Invalid request: provider has an unsupported value",
      expectedIssue: { path: "provider", message: "has an unsupported value" },
    },
  ])("returns safe details for an invalid $name", async ({
    requestBody,
    expectedError,
    expectedIssue,
  }) => {
    const result = await createVerificationHandlerKernel({
      requestBody,
      config,
      client: { verifications: { create: vi.fn() } },
    });

    expect(result).toMatchObject({
      status: 400,
      body: {
        error: expectedError,
        code: "INVALID_REQUEST",
        details: { issues: [expectedIssue] },
      },
    });
    expect(JSON.stringify(result.body)).not.toContain("private-provider-token");
  });

  it("creates a browser verification and returns the pending-cookie effect", async () => {
    const onVerificationCreated = vi.fn();
    const client = {
      verifications: {
        create: vi.fn(async () => ({
          id: "vrf_test123",
          clientToken: "client_token_123",
          verificationUrl: "https://app.authbound.test/v/vrf_test123",
          clientAction: {
            kind: "qr",
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2F123",
            expiresAt: "2026-04-21T10:10:00.000Z",
          },
          expiresAt: "2026-04-21T10:10:00.000Z",
        })),
      },
    };

    const result = await createVerificationHandlerKernel({
      requestBody: {
        policyId: "pol_authbound_pension_v1",
        customerUserRef: "user_123",
        metadata: { flow: "age_gate" },
        provider: "eudi",
      },
      config,
      client,
      providerOptions: {
        eudi: {
          responseMode: "dc_api.jwt",
          expectedOrigins: ["https://merchant.example"],
          requestUriMethod: "post",
        },
      },
      idempotencyKey: "idem_123",
      onVerificationCreated,
    });

    expect(result).toMatchObject({
      status: 200,
      body: {
        verificationId: "vrf_test123",
        authorizationRequestUrl:
          "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2F123",
        clientToken: "client_token_123",
        expiresAt: "2026-04-21T10:10:00.000Z",
      },
      cookies: {
        setPendingVerification: {
          userRef: "user_123",
          verificationId: "vrf_test123",
        },
      },
    });
    expect(client.verifications.create).toHaveBeenCalledWith({
      policyId: "pol_authbound_pension_v1",
      customerUserRef: "user_123",
      metadata: { flow: "age_gate" },
      provider: "eudi",
      providerOptions: {
        eudi: {
          responseMode: "dc_api.jwt",
          expectedOrigins: ["https://merchant.example"],
          requestUriMethod: "post",
        },
      },
      idempotencyKey: "idem_123",
    });
    expect(onVerificationCreated).toHaveBeenCalledWith(result.body);
  });

  it("ignores browser-supplied provider options in framework create requests", async () => {
    const client = {
      verifications: {
        create: vi.fn(async () => ({
          id: "vrf_test123",
          clientToken: "client_token_123",
          verificationUrl: "https://app.authbound.test/v/vrf_test123",
          clientAction: {
            kind: "link" as const,
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2F123",
            expiresAt: "2026-04-21T10:10:00.000Z",
          },
          expiresAt: "2026-04-21T10:10:00.000Z",
        })),
      },
    };

    await createVerificationHandlerKernel({
      requestBody: {
        policyId: "pol_authbound_pension_v1",
        provider: "eudi",
        providerOptions: {
          eudi: {
            responseMode: "dc_api.jwt",
            expectedOrigins: ["https://attacker.example"],
          },
        },
      } as never,
      config,
      client,
    });

    expect(client.verifications.create).toHaveBeenCalledTimes(1);
    const [createOptions] =
      (client.verifications.create.mock.calls[0] as unknown as
        | [Record<string, unknown>]
        | undefined) ?? [];
    expect(createOptions).toMatchObject({
      policyId: "pol_authbound_pension_v1",
      provider: "eudi",
    });
    expect(createOptions).not.toHaveProperty("providerOptions");
  });

  it("accepts arbitrary JSON metadata in framework create requests", async () => {
    const client = {
      verifications: {
        create: vi.fn(async () => ({
          id: "vrf_test123",
          clientToken: "client_token_123",
          verificationUrl: "https://app.authbound.test/v/vrf_test123",
          clientAction: {
            kind: "link" as const,
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2F123",
            expiresAt: "2026-04-21T10:10:00.000Z",
          },
          expiresAt: "2026-04-21T10:10:00.000Z",
        })),
      },
    };

    const metadata = {
      cart_total: 42,
      checks: ["age", "identity"],
      nested: { tier: "gold" },
    };

    const result = await createVerificationHandlerKernel({
      requestBody: {
        policyId: "pol_authbound_pension_v1",
        metadata,
      },
      config,
      client,
    });

    expect(result.status).toBe(200);
    expect(client.verifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata })
    );
  });

  it("maps upstream client errors without leaking generic exceptions", async () => {
    const client = {
      verifications: {
        create: vi.fn(async () => {
          throw new AuthboundClientError("Policy not found", "not_found", 404);
        }),
      },
    };

    const result = await createVerificationHandlerKernel({
      requestBody: { policyId: "pol_authbound_pension_v1" },
      config,
      client,
    });

    expect(result).toEqual({
      status: 404,
      body: {
        error: "Policy not found",
        code: "not_found",
      },
    });
  });

  it("redacts secret-bearing generic errors from debug logs and responses", async () => {
    const leakedClientToken = "debug_client_token_secret";
    const leakedPreAuthorizedCode = "debug_pre_authorized_code_secret";
    const leakedApiKey = `sk_test_${"s".repeat(32)}`;
    const leakedErrorName = `sk_test_${"e".repeat(32)}`;
    const leakedBearer = "bearer_token_secret";
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const client = {
      verifications: {
        create: vi.fn(async () => {
          const error = new Error(
            `API failed with {"client_token":"${leakedClientToken}","preAuthorizedCode":"${leakedPreAuthorizedCode}"} and key ${leakedApiKey}`
          );
          error.name = leakedErrorName;
          error.stack = `Error: Authorization Bearer ${leakedBearer}`;
          throw error;
        }),
      },
    };

    const result = await createVerificationHandlerKernel({
      requestBody: { policyId: "pol_authbound_pension_v1" },
      config: { ...config, debug: true },
      client,
    });

    const serializedResponse = JSON.stringify(result.body);
    const serializedLogs = JSON.stringify(
      consoleError.mock.calls,
      (_key, value) =>
        value instanceof Error
          ? { name: value.name, message: value.message, stack: value.stack }
          : value
    );

    for (const serialized of [serializedResponse, serializedLogs]) {
      expect(serialized).not.toContain(leakedClientToken);
      expect(serialized).not.toContain(leakedPreAuthorizedCode);
      expect(serialized).not.toContain(leakedApiKey);
      expect(serialized).not.toContain(leakedErrorName);
      expect(serialized).not.toContain(leakedBearer);
    }
    expect(serializedResponse).toContain("[redacted]");
    expect(serializedLogs).toContain("[redacted]");

    consoleError.mockRestore();
  });

  it("finalizes only a same-origin pending browser verification", async () => {
    const pendingVerification: AuthboundVerificationContext = {
      isVerified: false,
      status: "PENDING",
      assuranceLevel: "NONE",
      verificationId: "vrf_test123",
      userRef: "user_123",
      expiresAt: new Date(Date.now() + 60_000),
    };
    const client = {
      verifications: {
        getResult: vi.fn(async () => ({
          verificationId: "vrf_test123",
          status: "verified" as const,
          resultToken: "signed_result_token",
          claimsStatus: "available" as const,
          claims: { birthdate: "1990-05-15", given_name: "Test" },
          claimsSalt: "claims_salt",
        })),
      },
    };

    const result = await finalizeSessionHandlerKernel({
      request: {
        url: "https://app.example.com/api/authbound/session",
        headers: {
          get: (name) =>
            name.toLowerCase() === "origin"
              ? "https://app.example.com"
              : name.toLowerCase() === "sec-fetch-site"
                ? "same-origin"
                : null,
        },
      },
      requestBody: {
        verificationId: "vrf_test123",
        clientToken: "client_token_123",
      },
      pendingVerification,
      config,
      client,
    });

    expect(result).toMatchObject({
      status: 200,
      body: {
        isVerified: true,
        verificationId: "vrf_test123",
        status: "verified",
      },
      cookies: {
        clearPendingVerification: true,
        setVerification: {
          userRef: "user_123",
          verificationId: "vrf_test123",
          status: "VERIFIED",
          assuranceLevel: "SUBSTANTIAL",
          ageClaims: { birthdate: "1990-05-15" },
        },
      },
    });
    expect(result.cookies?.setVerification?.ageClaims).toEqual({
      birthdate: "1990-05-15",
    });
    expect(client.verifications.getResult).toHaveBeenCalledWith("vrf_test123");
  });

  it.each([
    {},
    null,
  ])("names every missing field when session finalization receives %j", async (requestBody) => {
    const result = await finalizeSessionHandlerKernel({
      request: {
        url: "https://app.example.com/api/authbound/session",
        headers: {
          get: (name) =>
            name.toLowerCase() === "origin"
              ? "https://app.example.com"
              : name.toLowerCase() === "sec-fetch-site"
                ? "same-origin"
                : null,
        },
      },
      requestBody,
      pendingVerification: null,
      config,
      client: { verifications: { getResult: vi.fn() } },
    });

    expect(result).toEqual({
      status: 400,
      body: {
        error:
          "Invalid request: verificationId is required; clientToken is required",
        code: "INVALID_REQUEST",
        details: {
          issues: [
            { path: "verificationId", message: "is required" },
            { path: "clientToken", message: "is required" },
          ],
        },
      },
    });
  });

  describe("allowedPolicies", () => {
    const sameOriginRequest = {
      url: "https://app.example.com/api/authbound/session",
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "origin"
            ? "https://app.example.com"
            : name.toLowerCase() === "sec-fetch-site"
              ? "same-origin"
              : null,
      },
    };
    const pendingVerification: AuthboundVerificationContext = {
      isVerified: false,
      status: "PENDING",
      assuranceLevel: "NONE",
      verificationId: "vrf_test123",
      userRef: "user_123",
      expiresAt: new Date(Date.now() + 60_000),
    };

    function createClient() {
      return {
        verifications: {
          create: vi.fn(async () => ({
            id: "vrf_test123",
            clientToken: "client_token_123",
            clientAction: {
              kind: "qr" as const,
              data: "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2F123",
              expiresAt: "2026-04-21T10:10:00.000Z",
            },
            expiresAt: "2026-04-21T10:10:00.000Z",
          })),
        },
      };
    }

    function resultClient(resultToken: string) {
      return {
        verifications: {
          getResult: vi.fn(async () => ({
            verificationId: "vrf_test123",
            status: "verified" as const,
            resultToken,
            claimsStatus: "none" as const,
          })),
        },
      };
    }

    function finalize(
      client: ReturnType<typeof resultClient>,
      allowedPolicies?: string | string[]
    ) {
      return finalizeSessionHandlerKernel({
        request: sameOriginRequest,
        requestBody: {
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        },
        pendingVerification,
        config: { ...config, allowedPolicies },
        client,
      });
    }

    it.each([
      { allowedPolicies: "pol_age_v1" },
      { allowedPolicies: ["pol_kyc_v1", "pol_age_v1"] },
    ])("creates a verification for a policy in $allowedPolicies", async ({
      allowedPolicies,
    }) => {
      const client = createClient();

      const result = await createVerificationHandlerKernel({
        requestBody: { policyId: "pol_age_v1" },
        config: { ...config, allowedPolicies },
        client,
      });

      expect(result.status).toBe(200);
      expect(client.verifications.create).toHaveBeenCalledWith(
        expect.objectContaining({ policyId: "pol_age_v1" })
      );
    });

    it.each([
      { allowedPolicies: "pol_age_v1" },
      { allowedPolicies: ["pol_kyc_v1", "pol_age_v1"] },
    ])("refuses another policy than $allowedPolicies before calling the API", async ({
      allowedPolicies,
    }) => {
      const client = createClient();

      const result = await createVerificationHandlerKernel({
        requestBody: { policyId: "pol_other_v1" },
        config: { ...config, allowedPolicies },
        client,
      });

      expect(result).toEqual({
        status: 403,
        body: {
          error: "Requested policy is not allowed",
          code: "POLICY_NOT_ALLOWED",
        },
      });
      expect(client.verifications.create).not.toHaveBeenCalled();
    });

    it.each([
      "",
      [],
      [""],
    ])("treats allowedPolicies %j as a configuration error, not as any policy", async (allowedPolicies) => {
      const client = createClient();
      const created = await createVerificationHandlerKernel({
        requestBody: { policyId: "pol_age_v1" },
        config: { ...config, allowedPolicies },
        client,
      });
      const session = resultClient(
        resultTokenWith({ policy_id: "pol_age_v1" })
      );
      const finalized = await finalize(session, allowedPolicies);

      for (const result of [created, finalized]) {
        expect(result).toEqual({
          status: 500,
          body: {
            error: "allowedPolicies must name at least one policy ID",
            code: "CONFIG_INVALID",
          },
        });
      }
      expect(client.verifications.create).not.toHaveBeenCalled();
      expect(session.verifications.getResult).not.toHaveBeenCalled();
    });

    it.each([
      { allowedPolicies: "pol_age_v1" },
      { allowedPolicies: ["pol_kyc_v1", "pol_age_v1"] },
    ])("finalizes a verification of a policy in $allowedPolicies and records it", async ({
      allowedPolicies,
    }) => {
      const result = await finalize(
        resultClient(resultTokenWith({ policy_id: "pol_age_v1" })),
        allowedPolicies
      );

      expect(result.status).toBe(200);
      expect(result.cookies?.setVerification?.policyId).toBe("pol_age_v1");
      expect(result.cookies?.clearPendingVerification).toBe(true);
    });

    it.each([
      {
        name: "another policy",
        token: resultTokenWith({ policy_id: "pol_other_v1" }),
      },
      { name: "no policy", token: resultTokenWith({}) },
      { name: "an empty policy", token: resultTokenWith({ policy_id: "" }) },
      { name: "a non-string policy", token: resultTokenWith({ policy_id: 7 }) },
      { name: "an unreadable token", token: "not-a-jwt" },
    ])("sets no session when the result names $name", async ({ token }) => {
      const result = await finalize(resultClient(token), [
        "pol_kyc_v1",
        "pol_age_v1",
      ]);

      expect(result).toEqual({
        status: 403,
        body: {
          error: "Verification policy is not allowed",
          code: "POLICY_NOT_ALLOWED",
        },
      });
    });

    it("records the verified policy in the session when allowedPolicies is unset", async () => {
      const result = await finalize(
        resultClient(resultTokenWith({ policy_id: "pol_any_v1" }))
      );

      expect(result.status).toBe(200);
      expect(result.cookies?.setVerification?.policyId).toBe("pol_any_v1");
    });

    it("keeps finalizing without a policy when allowedPolicies is unset and the token names none", async () => {
      const result = await finalize(resultClient("signed_result_token"));

      expect(result.status).toBe(200);
      expect(result.cookies?.setVerification).not.toHaveProperty("policyId");
    });
  });

  it("processes signed webhooks and invokes terminal callbacks consistently", async () => {
    const event: WebhookEvent = {
      id: "evt_123",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: "verification.completed",
      data: {
        object: {
          id: "vrf_test123",
          object: "verification",
          status: "verified",
        },
      },
    };
    const rawBody = JSON.stringify(event);
    const { signature } = generateWebhookSignature({
      payload: rawBody,
      secret: config.webhookSecret ?? "",
    });
    const onWebhook = vi.fn();
    const onVerified = vi.fn();
    const onFailed = vi.fn();

    const result = await processWebhookHandlerKernel({
      rawBody,
      signature,
      config,
      onWebhook,
      onVerified,
      onFailed,
    });

    expect(result).toEqual({
      status: 200,
      body: { received: true },
    });
    expect(onWebhook).toHaveBeenCalledWith(event);
    expect(onVerified).toHaveBeenCalledWith(event);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("acknowledges signed issuance.failed webhooks and passes them only to onIssuanceFailed", async () => {
    const event: IssuanceWebhookEvent = {
      id: "evt_123",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: "issuance.failed",
      data: {
        object: {
          id: "iss_test123",
          object: "openid4vc_issuance",
          status: "failed",
          credentialDefinitionId: "event_ticket",
          failureCode: "user_mismatch",
          livemode: false,
        },
      },
    };
    const rawBody = JSON.stringify(event);
    const { signature } = generateWebhookSignature({
      payload: rawBody,
      secret: config.webhookSecret ?? "",
    });
    const onWebhook = vi.fn();
    const onVerified = vi.fn();
    const onFailed = vi.fn();
    const onIssuanceFailed = vi.fn();

    const result = await processWebhookHandlerKernel({
      rawBody,
      signature,
      config,
      onWebhook,
      onVerified,
      onFailed,
      onIssuanceFailed,
    });

    expect(result).toEqual({
      status: 200,
      body: { received: true },
    });
    expect(onIssuanceFailed).toHaveBeenCalledWith(event);
    expect(onWebhook).not.toHaveBeenCalled();
    expect(onVerified).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();

    const withoutCallbacks = await processWebhookHandlerKernel({
      rawBody,
      signature,
      config,
    });

    expect(withoutCallbacks).toEqual({
      status: 200,
      body: { received: true },
    });
  });

  describe("webhook events of a type this SDK does not know", () => {
    const unknownTypeEvent = {
      id: "evt_123",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: "example.created",
      data: { object: { id: "exm_123", object: "example" } },
    };

    function sign(
      rawBody: string,
      secret = config.webhookSecret ?? ""
    ): string {
      return generateWebhookSignature({ payload: rawBody, secret }).signature;
    }

    async function processSigned(body: unknown, signature?: string) {
      const rawBody = JSON.stringify(body);
      const callbacks = {
        onWebhook: vi.fn(),
        onVerified: vi.fn(),
        onFailed: vi.fn(),
        onIssuanceFailed: vi.fn(),
      };
      const result = await processWebhookHandlerKernel({
        rawBody,
        signature: signature ?? sign(rawBody),
        config,
        ...callbacks,
      });
      const called = Object.values(callbacks).some(
        (callback) => callback.mock.calls.length > 0
      );
      return { result, called };
    }

    it("acknowledges a signed, well-formed event and calls no callback", async () => {
      const { result, called } = await processSigned(unknownTypeEvent);

      expect(result).toEqual({ status: 200, body: { received: true } });
      expect(called).toBe(false);
    });

    it("acknowledges it when the handler has no callbacks", async () => {
      const rawBody = JSON.stringify(unknownTypeEvent);

      await expect(
        processWebhookHandlerKernel({
          rawBody,
          signature: sign(rawBody),
          config,
        })
      ).resolves.toEqual({ status: 200, body: { received: true } });
    });

    it("refuses a bad, expired or missing signature before looking at the type", async () => {
      const rawBody = JSON.stringify(unknownTypeEvent);
      const malformedRawBody = JSON.stringify({ type: "example.created" });
      const expired = generateWebhookSignature({
        payload: rawBody,
        secret: config.webhookSecret ?? "",
        timestamp: Math.floor(Date.now() / 1000) - 3600,
      }).signature;

      for (const [body, signature] of [
        [rawBody, sign(rawBody, "whsec_other_secret")],
        [rawBody, expired],
        [rawBody, null],
        [malformedRawBody, sign(malformedRawBody, "whsec_other_secret")],
      ] as const) {
        const onWebhook = vi.fn();
        const result = await processWebhookHandlerKernel({
          rawBody: body,
          signature,
          config,
          onWebhook,
        });

        expect(result.status).toBe(401);
        expect(result.body).toMatchObject({ code: "INVALID_SIGNATURE" });
        expect(onWebhook).not.toHaveBeenCalled();
      }
    });

    it.each([
      ["an empty type", { ...unknownTypeEvent, type: "" }],
      ["a non-string type", { ...unknownTypeEvent, type: ["example.created"] }],
      ["no data.object", { ...unknownTypeEvent, data: {} }],
      ["another API version", { ...unknownTypeEvent, api_version: "v0" }],
      [
        "a fractional created",
        { ...unknownTypeEvent, created: unknownTypeEvent.created + 0.5 },
      ],
      [
        "a known type whose payload does not match it",
        { ...unknownTypeEvent, type: "verification.completed" },
      ],
      [
        "issuance.failed whose payload does not match it",
        { ...unknownTypeEvent, type: "issuance.failed" },
      ],
    ])("answers 400 to a signed event with %s", async (_case, body) => {
      const { result, called } = await processSigned(body);

      expect(result).toEqual({
        status: 400,
        body: { error: "Invalid webhook event", code: "INVALID_PAYLOAD" },
      });
      expect(called).toBe(false);
    });

    it("does not log the event content in debug mode", async () => {
      const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
      const rawBody = JSON.stringify(unknownTypeEvent);

      try {
        await processWebhookHandlerKernel({
          rawBody,
          signature: sign(rawBody),
          config: { ...config, debug: true },
        });

        const logged = JSON.stringify(consoleLog.mock.calls);
        expect(logged).not.toContain("evt_123");
        expect(logged).not.toContain("exm_123");
        expect(logged).not.toContain("example.created");
      } finally {
        consoleLog.mockRestore();
      }
    });
  });

  it("rejects signed webhooks whose event type contradicts the verification status", async () => {
    const event: WebhookEvent = {
      id: "evt_123",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: "verification.completed",
      data: {
        object: {
          id: "vrf_test123",
          object: "verification",
          status: "failed",
          failure_code: "policy_not_satisfied",
        },
      },
    };
    const rawBody = JSON.stringify(event);
    const { signature } = generateWebhookSignature({
      payload: rawBody,
      secret: config.webhookSecret ?? "",
    });
    const onWebhook = vi.fn();
    const onVerified = vi.fn();
    const onFailed = vi.fn();

    const result = await processWebhookHandlerKernel({
      rawBody,
      signature,
      config,
      onWebhook,
      onVerified,
      onFailed,
    });

    expect(result).toEqual({
      status: 400,
      body: {
        error: "Invalid webhook event",
        code: "INVALID_PAYLOAD",
      },
    });
    expect(onWebhook).not.toHaveBeenCalled();
    expect(onVerified).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("rejects signed failed webhooks without a public failure code", async () => {
    const event: WebhookEvent = {
      id: "evt_123",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: "verification.failed",
      data: {
        object: {
          id: "vrf_test123",
          object: "verification",
          status: "failed",
        },
      },
    };
    const rawBody = JSON.stringify(event);
    const { signature } = generateWebhookSignature({
      payload: rawBody,
      secret: config.webhookSecret ?? "",
    });

    const result = await processWebhookHandlerKernel({
      rawBody,
      signature,
      config,
      onWebhook: vi.fn(),
      onFailed: vi.fn(),
    });

    expect(result).toEqual({
      status: 400,
      body: {
        error: "Invalid webhook event",
        code: "INVALID_PAYLOAD",
      },
    });
  });

  it("accepts parsed webhook bodies only when signature verification is explicitly skipped", async () => {
    const event: WebhookEvent = {
      id: "evt_123",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: "verification.completed",
      data: {
        object: {
          id: "vrf_test123",
          object: "verification",
          status: "verified",
        },
      },
    };
    const onWebhook = vi.fn();

    const skippedResult = await processWebhookHandlerKernel({
      rawBody: null,
      parsedBody: event,
      config: {
        ...config,
        webhookSecret: undefined,
        unsafeSkipWebhookSignatureVerification: true,
      },
      onWebhook,
    });

    expect(skippedResult).toEqual({
      status: 200,
      body: { received: true },
    });
    expect(onWebhook).toHaveBeenCalledWith(event);

    const signedResult = await processWebhookHandlerKernel({
      rawBody: null,
      parsedBody: event,
      config,
    });

    expect(signedResult).toEqual({
      status: 400,
      body: {
        error: "Raw request body is required for webhook verification",
        code: "RAW_BODY_REQUIRED",
      },
    });
  });
});
