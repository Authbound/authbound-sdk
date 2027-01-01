import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
  type PolicyId,
  STATION_OPERATOR_GRANT_TOKEN_HEADER,
} from "@authbound/core";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  createSessionRoute,
  createStationOperatorRoute,
  createStatusRoute,
  createVerification,
  createVerificationRoute,
  createWebhookRoute,
  getVerificationFromToken,
} from "../server";

const SESSION_SECRET = "session-secret-at-least-32-characters";

describe("Next.js server debug logging", () => {
  it("names missing session fields without exposing submitted values", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as typeof fetch;
    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
      sessionSecret: SESSION_SECRET,
    });
    const response = await handler(
      new Request("https://playground.authbound.io/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://playground.authbound.io",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ verificationId: "private-verification-id" }),
      }) as never
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body).toEqual({
      error: "Invalid request: clientToken is required",
      code: "INVALID_REQUEST",
      details: {
        issues: [{ path: "clientToken", message: "is required" }],
      },
    });
    expect(JSON.stringify(body)).not.toContain("private-verification-id");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("types createVerification responses with wallet handoff fields", () => {
    type CreatedVerification = Awaited<ReturnType<typeof createVerification>>;

    expectTypeOf<CreatedVerification>()
      .toHaveProperty("deepLink")
      .toEqualTypeOf<string | undefined>();
    expectTypeOf<CreatedVerification>()
      .toHaveProperty("walletHandoffKind")
      .toEqualTypeOf<"qr" | "link" | "request_blob" | "dc_api" | undefined>();
  });

  it("returns deep links from createVerification gateway responses", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "vrf_1234567890abcdef",
        client_token: "client_token_secret_value",
        client_action: {
          kind: "link",
          data: "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.io%2Fverify%2Fsecret",
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    }) as typeof fetch;

    await expect(
      createVerification({
        gatewayUrl: "https://api.authbound.io",
        policyId: "pol_age_over_18_authbound_v1" as PolicyId,
        secret: "sk_test_secret",
      })
    ).resolves.toMatchObject({
      verificationId: "vrf_1234567890abcdef",
      authorizationRequestUrl:
        "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.io%2Fverify%2Fsecret",
      clientToken: "client_token_secret_value",
      expiresAt: "2026-03-09T12:00:00.000Z",
      deepLink:
        "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.io%2Fverify%2Fsecret",
    });
  });

  it("sends provider options from createVerification to the Gateway", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "vrf_1234567890abcdef",
        client_token: "client_token_secret_value",
        client_action: {
          kind: "dc_api",
          data: JSON.stringify({
            client_id: "x509_hash:Verifier",
            request_uri: "https://api.authbound.io/request.jwt/req_123",
            request_uri_method: "post",
          }),
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    });
    global.fetch = fetchMock as typeof fetch;

    await createVerification({
      gatewayUrl: "https://api.authbound.io",
      policyId: "pol_age_over_18_authbound_v1" as PolicyId,
      secret: "sk_test_secret",
      provider: "eudi",
      providerOptions: {
        eudi: {
          responseMode: "dc_api.jwt",
          expectedOrigins: ["https://merchant.example"],
          requestUriMethod: "post",
        },
      },
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).toEqual({
      policy_id: "pol_age_over_18_authbound_v1",
      provider: "eudi",
      provider_options: {
        eudi: {
          response_mode: "dc_api.jwt",
          expected_origins: ["https://merchant.example"],
          request_uri_method: "post",
        },
      },
    });
  });

  it("sends only server-owned provider options from createVerificationRoute to the Gateway", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "vrf_1234567890abcdef",
        client_token: "client_token_secret_value",
        client_action: {
          kind: "dc_api",
          data: '{"request_uri":"https://api.authbound.io/request.jwt/req_123"}',
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    });
    global.fetch = fetchMock as typeof fetch;

    const handler = createVerificationRoute({
      policyId: "pol_age_over_18_authbound_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
      providerOptions: {
        eudi: {
          responseMode: "dc_api.jwt",
          expectedOrigins: ["https://merchant.example"],
        },
      },
    });

    await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "eudi",
            providerOptions: {
              eudi: {
                responseMode: "direct_post.jwt",
              },
            },
          }),
        }
      ) as never
    );

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).toEqual({
      policy_id: "pol_age_over_18_authbound_v1",
      provider: "eudi",
      provider_options: {
        eudi: {
          response_mode: "dc_api.jwt",
          expected_origins: ["https://merchant.example"],
        },
      },
    });
  });

  it("rejects invalid createVerificationRoute provider values before Gateway proxying", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as typeof fetch;

    const handler = createVerificationRoute({
      policyId: "pol_age_over_18_authbound_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
    });

    const response = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ provider: "reverify" }),
        }
      ) as never
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Invalid provider",
      code: "VALIDATION_ERROR",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns request-blob handoff kind from createVerification gateway responses", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "vrf_1234567890abcdef",
        client_token: "client_token_secret_value",
        client_action: {
          kind: "request_blob",
          data: "eyJ0eXAiOiJvYXV0aC1hdXRoei1yZXErand0In0.request.jwt",
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    }) as typeof fetch;

    await expect(
      createVerification({
        gatewayUrl: "https://api.authbound.io",
        policyId: "pol_age_over_18_authbound_v1" as PolicyId,
        secret: "sk_test_secret",
      })
    ).resolves.toMatchObject({
      verificationId: "vrf_1234567890abcdef",
      authorizationRequestUrl:
        "eyJ0eXAiOiJvYXV0aC1hdXRoei1yZXErand0In0.request.jwt",
      clientToken: "client_token_secret_value",
      expiresAt: "2026-03-09T12:00:00.000Z",
      walletHandoffKind: "request_blob",
    });
  });

  async function createPendingVerificationCookie(): Promise<string> {
    const createHandler = createVerificationRoute({
      policyId: "pol_authbound_pension_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
      sessionSecret: SESSION_SECRET,
    });

    const createResponse = await createHandler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ customerUserRef: "demo-user" }),
        }
      ) as never
    );
    const pendingCookie = createResponse.headers.get("set-cookie");

    if (!pendingCookie?.includes("__authbound_pending_")) {
      throw new Error("Pending verification cookie was not set");
    }

    return pendingCookie.split(";")[0] ?? "";
  }

  it("redacts sensitive verification request and response fields", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "vrf_1234567890abcdef",
        client_token: "client_token_secret_value",
        client_action: {
          kind: "link",
          data: "openid4vp://?request_uri=https%3A%2F%2Fapi.authbound.io%2Fverify%2Fsecret",
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    }) as typeof fetch;

    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});

    const handler = createVerificationRoute({
      policyId: "pol_age_over_18_authbound_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
      debug: true,
    });

    const request = new Request(
      "https://playground.authbound.io/api/authbound/verification",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          customerUserRef: "user_12345",
          metadata: {
            customer_email: "user@example.test",
          },
        }),
      }
    );

    await handler(request as never);

    expect(consoleLog).toHaveBeenCalledTimes(2);
    expect(consoleLog).toHaveBeenNthCalledWith(
      1,
      "[Authbound] Creating verification:",
      {
        policyId: "pol_age_over_18_authbound_v1",
        bodyKeys: ["customerUserRef", "metadata", "policyId"],
        hasCustomerUserRef: true,
        metadataKeys: ["customer_email"],
      }
    );
    expect(consoleLog).toHaveBeenNthCalledWith(
      2,
      "[Authbound] Verification created:",
      {
        verificationId: "vrf_...cdef",
        expiresAt: "2026-03-09T12:00:00.000Z",
        hasAuthorizationRequestUrl: true,
        hasClientToken: true,
        hasDeepLink: true,
      }
    );
  });

  it("redacts sensitive API error material from debug logs and browser responses", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        object: "error",
        code: "bad_request",
        message:
          'Rejected client_token: "client_token_secret_value" with result_token=result_token_secret_value, sk_live_gateway_secret, whsec_gateway_secret, and openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com%2Frequest.jwt%2Fsecret',
      }),
    }) as typeof fetch;

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const handler = createVerificationRoute({
      policyId: "pol_age_over_18_authbound_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
      debug: true,
    });

    const response = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ customerUserRef: "user_12345" }),
        }
      ) as never
    );

    const serializedLog = JSON.stringify(consoleError.mock.calls);
    const serializedResponse = JSON.stringify(await response.json());

    for (const serialized of [serializedLog, serializedResponse]) {
      expect(serialized).not.toContain("client_token_secret_value");
      expect(serialized).not.toContain("result_token_secret_value");
      expect(serialized).not.toContain("sk_live_gateway_secret");
      expect(serialized).not.toContain("whsec_gateway_secret");
      expect(serialized).not.toContain("request.jwt/secret");
    }
    expect(serializedResponse).toContain("[redacted]");
  });

  it("redacts JSON-shaped API error material from debug logs and browser responses", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        object: "error",
        code: "bad_request",
        message:
          'API rejected {"client_token":"json_client_token_secret","resultToken":"json_result_token_secret","credential_offer_uri":"openid-credential-offer://offer-secret"} and escaped {\\"clientToken\\":\\"escaped_client_token_secret\\"}',
      }),
    }) as typeof fetch;

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const handler = createVerificationRoute({
      policyId: "pol_age_over_18_authbound_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
      debug: true,
    });

    const response = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ customerUserRef: "user_12345" }),
        }
      ) as never
    );

    const serializedLog = JSON.stringify(consoleError.mock.calls);
    const serializedResponse = JSON.stringify(await response.json());

    for (const serialized of [serializedLog, serializedResponse]) {
      expect(serialized).not.toContain("json_client_token_secret");
      expect(serialized).not.toContain("json_result_token_secret");
      expect(serialized).not.toContain("escaped_client_token_secret");
      expect(serialized).not.toContain("offer-secret");
    }
    expect(serializedResponse).toContain("[redacted]");
  });

  it("redacts secret-bearing generic verification errors from debug logs", async () => {
    const leakedClientToken = "next_debug_client_token_secret";
    const leakedPreAuthorizedCode = "next_debug_pre_authorized_code_secret";
    const leakedApiKey = `sk_test_${"n".repeat(32)}`;
    const leakedErrorName = `sk_test_${"e".repeat(32)}`;
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const handler = createVerificationRoute({
      policyId: "pol_age_over_18_authbound_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
      debug: true,
      transformRequest: () => {
        const error = new Error(
          `API failed with {"client_token":"${leakedClientToken}","preAuthorizedCode":"${leakedPreAuthorizedCode}"} and key ${leakedApiKey}`
        );
        error.name = leakedErrorName;
        throw error;
      },
    });

    const response = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ customerUserRef: "user_12345" }),
        }
      ) as never
    );

    const serializedLog = JSON.stringify(consoleError.mock.calls);
    const serializedResponse = JSON.stringify(await response.json());

    expect(serializedResponse).not.toContain(leakedClientToken);
    expect(serializedResponse).not.toContain(leakedPreAuthorizedCode);
    expect(serializedResponse).not.toContain(leakedApiKey);
    expect(serializedLog).not.toContain(leakedClientToken);
    expect(serializedLog).not.toContain(leakedPreAuthorizedCode);
    expect(serializedLog).not.toContain(leakedApiKey);
    expect(serializedLog).not.toContain(leakedErrorName);
    expect(serializedLog).toContain("[redacted]");
  });

  it("maps API verification responses without legacy ses_ prefixes", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "00000000-0000-4000-8000-000000000123",
        policy_id: "pol_authbound_pension_v1",
        status: "pending",
        client_token: "client_token_secret_value",
        client_action: {
          kind: "link",
          data: "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    }) as typeof fetch;

    const handler = createVerificationRoute({
      policyId: "pol_authbound_pension_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
    });

    const response = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ customerUserRef: "demo-user" }),
        }
      ) as never
    );

    expect(await response.json()).toEqual({
      verificationId: "00000000-0000-4000-8000-000000000123",
      authorizationRequestUrl:
        "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
      clientToken: "client_token_secret_value",
      expiresAt: "2026-03-09T12:00:00.000Z",
      deepLink:
        "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
    });
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.authbound.io/v1/verifications",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          customer_user_ref: "demo-user",
          policy_id: "pol_authbound_pension_v1",
        }),
      })
    );
  });

  it("prefers QR client_action data over the browser verification_url", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "00000000-0000-4000-8000-000000000123",
        policy_id: "pol_authbound_pension_v1",
        status: "awaiting_user",
        client_token: "client_token_secret_value",
        verification_url:
          "https://ab-1k2rbz6f9ab5p6xj.authbound.io/v/00000000-0000-4000-8000-000000000123",
        client_action: {
          kind: "qr",
          data: "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.io&request_uri=https%3A%2F%2Feudi-verifier.authbound.io%2Fwallet%2Frequest.jwt%2Fabc",
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    }) as typeof fetch;

    const handler = createVerificationRoute({
      policyId: "pol_authbound_pension_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
    });

    const response = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ customerUserRef: "demo-user" }),
        }
      ) as never
    );

    expect(await response.json()).toEqual({
      verificationId: "00000000-0000-4000-8000-000000000123",
      authorizationRequestUrl:
        "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.io&request_uri=https%3A%2F%2Feudi-verifier.authbound.io%2Fwallet%2Frequest.jwt%2Fabc",
      clientToken: "client_token_secret_value",
      expiresAt: "2026-03-09T12:00:00.000Z",
      deepLink:
        "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.io&request_uri=https%3A%2F%2Feudi-verifier.authbound.io%2Fwallet%2Frequest.jwt%2Fabc",
    });
  });

  it("maps first-class wallet URLs from API responses", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "00000000-0000-4000-8000-000000000123",
        policy_id: "pol_authbound_pension_v1",
        status: "awaiting_user",
        client_token: "client_token_secret_value",
        verification_url:
          "https://ab-1k2rbz6f9ab5p6xj.authbound.io/v/00000000-0000-4000-8000-000000000123",
        authorizationRequestUrl:
          "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
        deepLink:
          "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    }) as typeof fetch;

    const handler = createVerificationRoute({
      policyId: "pol_authbound_pension_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
    });

    const response = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ customerUserRef: "demo-user" }),
        }
      ) as never
    );

    expect(await response.json()).toEqual({
      verificationId: "00000000-0000-4000-8000-000000000123",
      authorizationRequestUrl:
        "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
      clientToken: "client_token_secret_value",
      expiresAt: "2026-03-09T12:00:00.000Z",
      deepLink:
        "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
    });
  });

  it("returns a clear server error when the API response has no browser URL", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "vrf_123",
        policy_id: "pol_authbound_pension_v1",
        env_mode: "test",
        status: "pending",
        created_at: "2026-03-09T11:50:00.000Z",
        client_token: "client_token_secret_value",
        client_action: {
          kind: "link",
          data: "https://app.authbound.test/v/vrf_123",
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    }) as typeof fetch;

    const handler = createVerificationRoute({
      policyId: "pol_authbound_pension_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
    });

    const response = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        }
      ) as never
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error:
        "Authbound did not return a wallet invocation URL for this verification.",
      code: "BROWSER_WALLET_URL_MISSING",
    });
  });

  it("does not let browser request bodies override the route policy", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "vrf_123",
        client_token: "client_token_secret_value",
        client_action: {
          kind: "link",
          data: "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    }) as typeof fetch;

    const handler = createVerificationRoute({
      policyId: "pol_authbound_pension_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
    });

    await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ policyId: "pol_other_policy_v1" }),
        }
      ) as never
    );

    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.authbound.io/v1/verifications",
      expect.objectContaining({
        body: JSON.stringify({
          policy_id: "pol_authbound_pension_v1",
        }),
      })
    );
  });

  it("forwards idempotency headers when proxying verification creates", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification",
        id: "vrf_123",
        client_token: "client_token_secret_value",
        client_action: {
          kind: "link",
          data: "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
          expires_at: "2026-03-09T12:00:00.000Z",
        },
        expires_at: "2026-03-09T12:00:00.000Z",
      }),
    }) as typeof fetch;

    const handler = createVerificationRoute({
      policyId: "pol_authbound_pension_v1" as PolicyId,
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
    });

    await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/verification",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": "idem_123",
          },
          body: JSON.stringify({}),
        }
      ) as never
    );

    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.authbound.io/v1/verifications",
      expect.objectContaining({
        headers: expect.objectContaining({
          "Idempotency-Key": "idem_123",
        }),
      })
    );
  });

  it("uses the configured publishable key when proxying status requests", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification_status",
        id: "vrf_123",
        status: "processing",
        result: {
          verified: true,
          attributes: { birth_date: "1990-05-15" },
        },
      }),
    }) as typeof fetch;

    const handler = createStatusRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
    });

    const statusResponse = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/status/vrf_123",
        {
          headers: {
            Authorization: "Bearer client_token_123",
            "X-Authbound-Publishable-Key": "pk_test_browser_supplied",
          },
        }
      ) as never,
      { params: Promise.resolve({ verificationId: "vrf_123" }) }
    );
    await expect(statusResponse.json()).resolves.not.toHaveProperty("result");

    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.authbound.io/v1/verifications/vrf_123/status",
      {
        headers: {
          "Authbound-Api-Version": "v1",
          "Authbound-Contract-Revision": AUTHBOUND_CONTRACT_REVISION,
          Authorization: "Bearer client_token_123",
          Origin: "https://playground.authbound.io",
          "X-Authbound-Publishable-Key": "pk_test_configured",
        },
      }
    );
  });

  it("rejects secret-bearing gateway status responses before proxying to the browser", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification_status",
        id: "vrf_123",
        status: "verified",
        result_token: "signed_result_token_secret",
        claims_status: "available",
        claims: { birthdate: "1990-05-15" },
        claims_salt: "claims_salt",
      }),
    }) as typeof fetch;

    const handler = createStatusRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
    });

    const statusResponse = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/status/vrf_123",
        {
          headers: {
            Authorization: "Bearer client_token_123",
          },
        }
      ) as never,
      { params: Promise.resolve({ verificationId: "vrf_123" }) }
    );

    expect(statusResponse.status).toBe(502);
    await expect(statusResponse.json()).resolves.toEqual({
      error: "Invalid status response",
    });
  });

  it("answers 502 when the status answer is empty", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => null,
    }) as typeof fetch;

    const handler = createStatusRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
    });

    const statusResponse = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/status/vrf_123",
        { headers: { Authorization: "Bearer client_token_123" } }
      ) as never,
      { params: Promise.resolve({ verificationId: "vrf_123" }) }
    );

    expect(statusResponse.status).toBe(502);
  });

  it("drops status fields it does not know before answering the browser", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification_status",
        id: "vrf_123",
        status: "processing",
        client_token: "client_token_secret",
        added_later: { nested: true },
      }),
    }) as typeof fetch;

    const handler = createStatusRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
    });

    const statusResponse = await handler(
      new Request(
        "https://playground.authbound.io/api/authbound/status/vrf_123",
        {
          headers: {
            Authorization: "Bearer client_token_123",
          },
        }
      ) as never,
      { params: Promise.resolve({ verificationId: "vrf_123" }) }
    );

    expect(statusResponse.status).toBe(200);
    await expect(statusResponse.json()).resolves.toEqual({
      object: "verification_status",
      id: "vrf_123",
      status: "processing",
    });
  });

  it("uses the configured publishable key over environment variables", async () => {
    const originalNextPublicPk = process.env.NEXT_PUBLIC_AUTHBOUND_PK;
    process.env.NEXT_PUBLIC_AUTHBOUND_PK = "pk_test_from_env";

    try {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          object: "verification_status",
          id: "vrf_123",
          status: "processing",
        }),
      }) as typeof fetch;

      const handler = createStatusRoute({
        gatewayUrl: "https://api.authbound.io",
        publishableKey: "pk_test_configured",
      });

      await handler(
        new Request(
          "https://playground.authbound.io/api/authbound/status/vrf_123",
          { headers: { Authorization: "Bearer client_token_123" } }
        ) as never,
        { params: Promise.resolve({ verificationId: "vrf_123" }) }
      );

      expect(global.fetch).toHaveBeenCalledWith(
        "https://api.authbound.io/v1/verifications/vrf_123/status",
        expect.objectContaining({
          headers: expect.objectContaining({
            "X-Authbound-Publishable-Key": "pk_test_configured",
          }),
        })
      );
    } finally {
      if (originalNextPublicPk === undefined) {
        delete process.env.NEXT_PUBLIC_AUTHBOUND_PK;
      } else {
        process.env.NEXT_PUBLIC_AUTHBOUND_PK = originalNextPublicPk;
      }
    }
  });

  it("resolves status route publishable key at request time", async () => {
    const originalNextPublicPk = process.env.NEXT_PUBLIC_AUTHBOUND_PK;
    const originalPublishableKey = process.env.AUTHBOUND_PUBLISHABLE_KEY;
    delete process.env.NEXT_PUBLIC_AUTHBOUND_PK;
    delete process.env.AUTHBOUND_PUBLISHABLE_KEY;

    try {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          object: "verification_status",
          id: "vrf_123",
          status: "processing",
        }),
      }) as typeof fetch;

      const handler = createStatusRoute({
        gatewayUrl: "https://api.authbound.io",
      });

      process.env.AUTHBOUND_PUBLISHABLE_KEY = "pk_test_runtime";

      await handler(
        new Request(
          "https://playground.authbound.io/api/authbound/status/vrf_123",
          {
            headers: {
              Authorization: "Bearer client_token_123",
            },
          }
        ) as never,
        { params: Promise.resolve({ verificationId: "vrf_123" }) }
      );

      expect(global.fetch).toHaveBeenCalledWith(
        "https://api.authbound.io/v1/verifications/vrf_123/status",
        {
          headers: {
            "Authbound-Api-Version": "v1",
            "Authbound-Contract-Revision": AUTHBOUND_CONTRACT_REVISION,
            Authorization: "Bearer client_token_123",
            Origin: "https://playground.authbound.io",
            "X-Authbound-Publishable-Key": "pk_test_runtime",
          },
        }
      );
    } finally {
      if (originalNextPublicPk === undefined) {
        delete process.env.NEXT_PUBLIC_AUTHBOUND_PK;
      } else {
        process.env.NEXT_PUBLIC_AUTHBOUND_PK = originalNextPublicPk;
      }
      if (originalPublishableKey === undefined) {
        delete process.env.AUTHBOUND_PUBLISHABLE_KEY;
      } else {
        process.env.AUTHBOUND_PUBLISHABLE_KEY = originalPublishableKey;
      }
    }
  });

  it("creates a verified session cookie through the session route", async () => {
    const originalSessionSecret = process.env.AUTHBOUND_SESSION_SECRET;
    process.env.AUTHBOUND_SESSION_SECRET = SESSION_SECRET;

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          object: "verification",
          id: "vrf_123",
          client_token: "client_token_123",
          client_action: {
            kind: "link",
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
            expires_at: "2026-03-09T12:00:00.000Z",
          },
          expires_at: "2026-03-09T12:00:00.000Z",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          verification_id: "vrf_123",
          status: "verified",
          result_token: "signed_result_token",
          claims_status: "available",
          claims: { birthdate: "1990-05-15" },
          claims_salt: "claims_salt",
        }),
      }) as typeof fetch;

    try {
      const createHandler = createVerificationRoute({
        policyId: "pol_authbound_pension_v1" as PolicyId,
        gatewayUrl: "https://api.authbound.io",
        secret: "sk_test_secret",
      });

      const createResponse = await createHandler(
        new Request(
          "https://playground.authbound.io/api/authbound/verification",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ customerUserRef: "demo-user" }),
          }
        ) as never
      );
      const pendingCookie = createResponse.headers.get("set-cookie");

      expect(pendingCookie).toContain("__authbound_pending_vrf_123=");

      const handler = createSessionRoute({
        gatewayUrl: "https://api.authbound.io",
        secret: "sk_test_secret",
        sessionSecret: SESSION_SECRET,
      });

      const response = await handler(
        new Request("https://playground.authbound.io/api/authbound/session", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: pendingCookie?.split(";")[0] ?? "",
            origin: "https://playground.authbound.io",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({
            verificationId: "vrf_123",
            clientToken: "client_token_123",
          }),
        }) as never
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        isVerified: true,
        verificationId: "vrf_123",
        status: "verified",
      });
      expect(response.headers.get("set-cookie")).toContain("__authbound=");
      expect(response.headers.get("set-cookie")).toContain(
        "__authbound_pending_vrf_123=;"
      );
      expect(global.fetch).toHaveBeenCalledWith(
        "https://api.authbound.io/v1/verifications/vrf_123/result",
        expect.objectContaining({
          headers: expect.objectContaining({
            "X-Authbound-Key": "sk_test_secret",
          }),
        })
      );
    } finally {
      if (originalSessionSecret === undefined) {
        delete process.env.AUTHBOUND_SESSION_SECRET;
      } else {
        process.env.AUTHBOUND_SESSION_SECRET = originalSessionSecret;
      }
    }
  });

  it("uses the configured secret over AUTHBOUND_SECRET_KEY in the session route", async () => {
    const originalSecretKey = process.env.AUTHBOUND_SECRET_KEY;
    process.env.AUTHBOUND_SECRET_KEY = "sk_test_from_env";

    try {
      global.fetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            object: "verification",
            id: "vrf_123",
            client_token: "client_token_123",
            client_action: {
              kind: "link",
              data: "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
              expires_at: "2026-03-09T12:00:00.000Z",
            },
            expires_at: "2026-03-09T12:00:00.000Z",
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            verification_id: "vrf_123",
            status: "verified",
            result_token: "signed_result_token",
            claims_status: "none",
          }),
        }) as typeof fetch;

      const pendingCookie = await createPendingVerificationCookie();
      const handler = createSessionRoute({
        gatewayUrl: "https://api.authbound.io",
        secret: "sk_test_configured",
        sessionSecret: SESSION_SECRET,
      });

      const response = await handler(
        new Request("https://playground.authbound.io/api/authbound/session", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: pendingCookie,
            origin: "https://playground.authbound.io",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({
            verificationId: "vrf_123",
            clientToken: "client_token_123",
          }),
        }) as never
      );

      expect(response.status).toBe(200);
      expect(global.fetch).toHaveBeenCalledWith(
        "https://api.authbound.io/v1/verifications/vrf_123/result",
        expect.objectContaining({
          headers: expect.objectContaining({
            "X-Authbound-Key": "sk_test_configured",
          }),
        })
      );
    } finally {
      if (originalSecretKey === undefined) {
        delete process.env.AUTHBOUND_SECRET_KEY;
      } else {
        process.env.AUTHBOUND_SECRET_KEY = originalSecretKey;
      }
    }
  });

  it("does not use AUTHBOUND_SECRET as a session secret fallback", async () => {
    const originalSessionSecret = process.env.AUTHBOUND_SESSION_SECRET;
    const originalAuthboundSecret = process.env.AUTHBOUND_SECRET;
    delete process.env.AUTHBOUND_SESSION_SECRET;
    process.env.AUTHBOUND_SECRET = "sk_test_not_a_cookie_signing_secret";
    global.fetch = vi.fn() as typeof fetch;

    try {
      const handler = createSessionRoute({
        gatewayUrl: "https://api.authbound.io",
        publishableKey: "pk_test_configured",
      });

      const response = await handler(
        new Request("https://playground.authbound.io/api/authbound/session", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://playground.authbound.io",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({
            verificationId: "vrf_123",
            clientToken: "client_token_123",
          }),
        }) as never
      );

      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({
        code: "INTERNAL_ERROR",
      });
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      if (originalSessionSecret === undefined) {
        delete process.env.AUTHBOUND_SESSION_SECRET;
      } else {
        process.env.AUTHBOUND_SESSION_SECRET = originalSessionSecret;
      }
      if (originalAuthboundSecret === undefined) {
        delete process.env.AUTHBOUND_SECRET;
      } else {
        process.env.AUTHBOUND_SECRET = originalAuthboundSecret;
      }
    }
  });

  it("rejects forwarded production origin unless proxy trust is enabled", async () => {
    global.fetch = vi.fn() as typeof fetch;

    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
      sessionSecret: SESSION_SECRET,
    });

    const response = await handler(
      new Request("http://sdk-playground:3100/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://playground.authbound.io",
          "x-forwarded-host": "playground.authbound.io",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({
          verificationId: "vrf_123",
          clientToken: "client_token_123",
        }),
      }) as never
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "CROSS_ORIGIN_FORBIDDEN",
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("rejects framework-normalized forwarded https URLs unless proxy trust is enabled", async () => {
    global.fetch = vi.fn() as typeof fetch;

    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
      sessionSecret: SESSION_SECRET,
    });

    const response = await handler(
      new Request("https://playground.authbound.io/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "playground.authbound.io",
          origin: "https://playground.authbound.io",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({
          verificationId: "vrf_123",
          clientToken: "client_token_123",
        }),
      }) as never
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "CROSS_ORIGIN_FORBIDDEN",
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("accepts session finalization behind forwarded production origin when proxy trust is enabled", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          object: "verification",
          id: "vrf_123",
          client_token: "client_token_123",
          client_action: {
            kind: "link",
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
            expires_at: "2026-03-09T12:00:00.000Z",
          },
          expires_at: "2026-03-09T12:00:00.000Z",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          verification_id: "vrf_123",
          status: "verified",
          result_token: "signed_result_token",
          claims_status: "none",
        }),
      }) as typeof fetch;

    const pendingCookie = await createPendingVerificationCookie();
    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
      sessionSecret: SESSION_SECRET,
      trustProxy: true,
    });

    const response = await handler(
      new Request("http://sdk-playground:3100/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: pendingCookie,
          origin: "https://playground.authbound.io",
          "sec-fetch-site": "same-origin",
          "x-forwarded-host": "playground.authbound.io",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({
          verificationId: "vrf_123",
          clientToken: "client_token_123",
        }),
      }) as never
    );

    expect(response.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.authbound.io/v1/verifications/vrf_123/result",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Authbound-Key": "sk_test_secret",
        }),
      })
    );
  });

  it("accepts session finalization from an explicit allowed origin", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          object: "verification",
          id: "vrf_123",
          client_token: "client_token_123",
          client_action: {
            kind: "link",
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
            expires_at: "2026-03-09T12:00:00.000Z",
          },
          expires_at: "2026-03-09T12:00:00.000Z",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          verification_id: "vrf_123",
          status: "verified",
          result_token: "signed_result_token",
          claims_status: "none",
        }),
      }) as typeof fetch;

    const pendingCookie = await createPendingVerificationCookie();
    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
      sessionSecret: SESSION_SECRET,
      allowedOrigins: ["https://playground.authbound.io"],
    });

    const response = await handler(
      new Request("http://sdk-playground:3100/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: pendingCookie,
          origin: "https://playground.authbound.io",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          verificationId: "vrf_123",
          clientToken: "client_token_123",
        }),
      }) as never
    );

    expect(response.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.authbound.io/v1/verifications/vrf_123/result",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Authbound-Key": "sk_test_secret",
        }),
      })
    );
  });

  it("records the policy of the result token in the session", async () => {
    const payload = Buffer.from(
      JSON.stringify({ policy_id: "pol_age_v1" })
    ).toString("base64url");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          object: "verification",
          id: "vrf_123",
          client_token: "client_token_123",
          client_action: {
            kind: "link",
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com",
            expires_at: expiresAt,
          },
          expires_at: expiresAt,
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          verification_id: "vrf_123",
          status: "verified",
          result_token: `e30.${payload}.signature`,
          claims_status: "none",
        })
      ) as typeof fetch;

    const pendingCookie = await createPendingVerificationCookie();
    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      secret: "sk_test_secret",
      sessionSecret: SESSION_SECRET,
      allowedOrigins: ["https://playground.authbound.io"],
    });

    const response = await handler(
      new Request("http://sdk-playground:3100/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: pendingCookie,
          origin: "https://playground.authbound.io",
        },
        body: JSON.stringify({
          verificationId: "vrf_123",
          clientToken: "client_token_123",
        }),
      }) as never
    );

    expect(response.status).toBe(200);
    const token = /__authbound=([^;]+)/.exec(
      response.headers.get("set-cookie") ?? ""
    )?.[1];
    await expect(
      getVerificationFromToken(token ?? "", SESSION_SECRET)
    ).resolves.toMatchObject({ policyId: "pol_age_v1" });
  });

  it("rejects session finalization from outside the explicit allowed origins", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification_status",
        id: "vrf_123",
        status: "verified",
        result: { verified: true },
      }),
    }) as typeof fetch;

    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
      sessionSecret: SESSION_SECRET,
      allowedOrigins: ["https://playground.authbound.io"],
    });

    const response = await handler(
      new Request("https://attacker.example/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://attacker.example",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          verificationId: "vrf_123",
          clientToken: "client_token_123",
        }),
      }) as never
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "CROSS_ORIGIN_FORBIDDEN",
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("rejects cross-site session finalization even when forwarded headers match", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification_status",
        id: "vrf_123",
        status: "verified",
        result: { verified: true },
      }),
    }) as typeof fetch;

    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
      sessionSecret: SESSION_SECRET,
      allowedOrigins: ["https://playground.authbound.io"],
    });

    const response = await handler(
      new Request("http://sdk-playground:3100/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://playground.authbound.io",
          "sec-fetch-site": "cross-site",
          "x-forwarded-host": "playground.authbound.io",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({
          verificationId: "vrf_123",
          clientToken: "client_token_123",
        }),
      }) as never
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "CROSS_ORIGIN_FORBIDDEN",
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("rejects cross-origin session finalization requests before contacting the gateway", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification_status",
        id: "vrf_123",
        status: "verified",
        result: { verified: true },
      }),
    }) as typeof fetch;

    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
      sessionSecret: SESSION_SECRET,
    });

    const response = await handler(
      new Request("https://playground.authbound.io/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({
          verificationId: "vrf_123",
          clientToken: "client_token_123",
        }),
      }) as never
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "CROSS_ORIGIN_FORBIDDEN",
    });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects session finalization without the pending verification cookie", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        object: "verification_status",
        id: "vrf_123",
        status: "verified",
        result: { verified: true },
      }),
    }) as typeof fetch;

    const handler = createSessionRoute({
      gatewayUrl: "https://api.authbound.io",
      publishableKey: "pk_test_configured",
      sessionSecret: SESSION_SECRET,
    });

    const response = await handler(
      new Request("https://playground.authbound.io/api/authbound/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://playground.authbound.io",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          verificationId: "vrf_123",
          clientToken: "client_token_123",
        }),
      }) as never
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "VERIFICATION_BINDING_REQUIRED",
    });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("fails closed when the webhook route has no signing secret", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = createWebhookRoute({});

    const response = await handler(
      new Request("https://playground.authbound.io/api/authbound/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "evt_123", type: "test.event" }),
      }) as never
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Webhook secret is required",
      code: "WEBHOOK_SECRET_MISSING",
    });
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it("logs only webhook metadata when debug logging is enabled", async () => {
    const eventPayload = JSON.stringify({
      id: "evt_1234567890abcdef",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      type: "verification.completed",
      created: 1_741_510_400,
      livemode: false,
      data: {
        object: {
          id: "ver_1234567890abcdef",
          object: "verification",
          status: "verified",
          verified_outputs: {},
        },
      },
    });

    const { generateWebhookSignature } = await import("../server");
    const { signature } = generateWebhookSignature({
      payload: eventPayload,
      secret: "whsec_test_secret",
    });

    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});

    const handler = createWebhookRoute({
      webhookSecret: "whsec_test_secret",
      debug: true,
    });

    const request = new Request(
      "https://playground.authbound.io/api/authbound/webhook",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-authbound-signature": signature,
        },
        body: eventPayload,
      }
    );

    await handler(request as never);

    expect(consoleLog).toHaveBeenCalledWith("[Authbound] Webhook event:", {
      eventId: "evt_...cdef",
      type: "verification.completed",
      created: 1_741_510_400,
      verificationId: "ver_...cdef",
      status: "verified",
      errorCode: undefined,
    });
  });

  it("rejects signed malformed webhook events before calling handlers", async () => {
    const eventPayload = JSON.stringify({
      id: "evt_malformed",
      type: "verification.completed",
      data: {
        object: {
          id: "ver_123",
          status: "verified",
        },
      },
    });

    const { generateWebhookSignature } = await import("../server");
    const { signature } = generateWebhookSignature({
      payload: eventPayload,
      secret: "whsec_test_secret",
    });

    const onEvent = vi.fn();
    const onVerified = vi.fn();
    const handler = createWebhookRoute({
      webhookSecret: "whsec_test_secret",
      onEvent,
      onVerified,
    });

    const response = await handler(
      new Request("https://playground.authbound.io/api/authbound/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-authbound-signature": signature,
        },
        body: eventPayload,
      }) as never
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Invalid webhook event",
      code: "INVALID_PAYLOAD",
    });
    expect(onEvent).not.toHaveBeenCalled();
    expect(onVerified).not.toHaveBeenCalled();
  });

  it("acknowledges issuance.failed events and passes them only to onIssuanceFailed", async () => {
    const event = {
      id: "evt_1234567890abcdef",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      type: "issuance.failed",
      created: 1_741_510_400,
      livemode: false,
      data: {
        object: {
          id: "iss_1234567890abcdef",
          object: "openid4vc_issuance",
          status: "failed",
          credentialDefinitionId: "event_ticket",
          failureCode: "user_mismatch",
          livemode: false,
        },
      },
    };
    const eventPayload = JSON.stringify(event);

    const { generateWebhookSignature } = await import("../server");
    const { signature } = generateWebhookSignature({
      payload: eventPayload,
      secret: "whsec_test_secret",
    });

    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
    const onEvent = vi.fn();
    const onFailed = vi.fn();
    const onIssuanceFailed = vi.fn();
    const handler = createWebhookRoute({
      webhookSecret: "whsec_test_secret",
      debug: true,
      onEvent,
      onFailed,
      onIssuanceFailed,
    });

    const response = await handler(
      new Request("https://playground.authbound.io/api/authbound/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-authbound-signature": signature,
        },
        body: eventPayload,
      }) as never
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(onIssuanceFailed).toHaveBeenCalledWith(event);
    expect(onEvent).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
    expect(consoleLog).toHaveBeenCalledWith("[Authbound] Webhook event:", {
      eventId: "evt_...cdef",
      type: "issuance.failed",
      created: 1_741_510_400,
      issuanceId: "iss_...cdef",
      failureCode: "user_mismatch",
    });
  });

  it("acknowledges well-formed webhooks of unknown types without calling a handler or logging the event", async () => {
    const webhookSecret = "whsec_test_secret";
    const unknownTypeEvent = {
      id: "evt_1234567890abcdef",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: "example.created",
      data: { object: { id: "exm_1234567890abcdef", object: "example" } },
    };
    const cases = [
      {
        name: "well-formed, signed",
        body: unknownTypeEvent,
        secret: webhookSecret,
        status: 200,
      },
      {
        name: "signed with another secret",
        body: unknownTypeEvent,
        secret: "whsec_other_secret",
        status: 401,
      },
      {
        name: "malformed envelope",
        body: { ...unknownTypeEvent, data: {} },
        secret: webhookSecret,
        status: 400,
      },
      {
        name: "fractional created",
        body: { ...unknownTypeEvent, created: unknownTypeEvent.created + 0.5 },
        secret: webhookSecret,
        status: 400,
      },
      {
        name: "known type with a payload that does not match it",
        body: { ...unknownTypeEvent, type: "verification.completed" },
        secret: webhookSecret,
        status: 400,
      },
    ];
    const { generateWebhookSignature } = await import("../server");
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onEvent = vi.fn();
    const onVerified = vi.fn();
    const onFailed = vi.fn();
    const onIssuanceFailed = vi.fn();
    const handler = createWebhookRoute({
      webhookSecret,
      debug: true,
      onEvent,
      onVerified,
      onFailed,
      onIssuanceFailed,
    });

    for (const testCase of cases) {
      const payload = JSON.stringify(testCase.body);
      const { signature } = generateWebhookSignature({
        payload,
        secret: testCase.secret,
      });

      const response = await handler(
        new Request("https://playground.authbound.io/api/authbound/webhook", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-authbound-signature": signature,
          },
          body: payload,
        }) as never
      );

      expect(response.status, testCase.name).toBe(testCase.status);
      if (testCase.status === 200) {
        expect(await response.json()).toEqual({ received: true });
      } else if (testCase.status === 400) {
        expect(await response.json()).toEqual({
          error: "Invalid webhook event",
          code: "INVALID_PAYLOAD",
        });
      }
    }

    for (const callback of [onEvent, onVerified, onFailed, onIssuanceFailed]) {
      expect(callback).not.toHaveBeenCalled();
    }
    const logged = JSON.stringify(consoleLog.mock.calls);
    expect(logged).not.toContain("example.created");
    expect(logged).not.toContain("1234567890abcdef");
  });
});

describe("Next.js server API host", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.unstubAllEnvs();
  });

  function statusRequest() {
    return new Request(
      "https://shop.example/api/authbound/status/vrf_1234567890abcdef",
      { headers: { Authorization: "Bearer client_token_value" } }
    );
  }
  const statusContext = {
    params: Promise.resolve({ verificationId: "vrf_1234567890abcdef" }),
  };

  // Next.js imports route modules during `next build`, often without runtime
  // env vars, so a missing URL must surface per request, not at import.
  it("creates routes without AUTHBOUND_API_URL and answers MISSING_API_URL per request", async () => {
    vi.stubEnv("AUTHBOUND_API_URL", "");
    vi.stubEnv("AUTHBOUND_SECRET_KEY", "sk_test_configured");
    vi.stubEnv("NEXT_PUBLIC_AUTHBOUND_PK", "pk_test_configured");
    const fetchMock = vi.fn();
    global.fetch = fetchMock as typeof fetch;

    const createRoute = createVerificationRoute({
      policyId: "pol_identity_basic_eudi_v1" as PolicyId,
      sessionSecret: SESSION_SECRET,
    });
    const statusRoute = createStatusRoute();
    const stationRoute = createStationOperatorRoute();

    const created = await createRoute(
      new Request("https://shop.example/api/authbound/verification", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
    );
    expect(created.status).toBe(500);
    expect(await created.json()).toMatchObject({
      code: "MISSING_API_URL",
      error: expect.stringContaining("AUTHBOUND_API_URL"),
    });

    const status = await statusRoute(statusRequest(), statusContext);
    expect(status.status).toBe(500);
    expect(await status.json()).toMatchObject({ code: "MISSING_API_URL" });

    const station = await stationRoute(
      new Request(
        "https://shop.example/api/authbound/stations/stn_1/operator",
        {
          headers: { [STATION_OPERATOR_GRANT_TOKEN_HEADER]: "grant" },
        }
      ),
      { params: Promise.resolve({ stationId: "stn_1" }) }
    );
    expect(station.status).toBe(500);
    expect(await station.json()).toMatchObject({ code: "MISSING_API_URL" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a scheme-less URL and drops a trailing slash", async () => {
    vi.stubEnv("NEXT_PUBLIC_AUTHBOUND_PK", "pk_test_configured");
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    global.fetch = fetchMock as typeof fetch;

    const schemeless = await createStatusRoute({
      gatewayUrl: "sandbox.example.com",
    })(statusRequest(), statusContext);
    expect(schemeless.status).toBe(500);
    expect(await schemeless.json()).toMatchObject({ code: "INVALID_API_URL" });

    await createStatusRoute({ gatewayUrl: "https://api.example.com/" })(
      statusRequest(),
      statusContext
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.example.com/v1/verifications/vrf_1234567890abcdef/status"
    );
  });

  it("answers NETWORK_ERROR naming the host when the API is unreachable", async () => {
    vi.stubEnv("NEXT_PUBLIC_AUTHBOUND_PK", "pk_test_configured");
    global.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError("fetch failed")) as typeof fetch;

    const response = await createStatusRoute({
      gatewayUrl: "https://api.example.com",
    })(statusRequest(), statusContext);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      code: "NETWORK_ERROR",
      error: expect.stringContaining("https://api.example.com"),
    });
  });
});
