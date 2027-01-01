import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";

import {
  AuthboundClient,
  AuthboundClientError,
  createVerification,
  getVerificationStatus,
  type SimulateVerificationOptions,
} from "./client";

const apiKey = `sk_test_${"x".repeat(32)}`;
const publishableKey = `pk_test_${"x".repeat(32)}`;
const apiUrl = "https://api.example.com";
const timestamp = "2026-04-21T10:00:00.000Z";

const verificationReadResponse = {
  object: "verification",
  id: "vrf_123",
  status: "awaiting_user",
  policy_id: "pol_authbound_pension_v1",
  provider: "eudi",
  env_mode: "test",
  created_at: timestamp,
  expires_at: "2026-04-21T10:10:00.000Z",
  client_action: {
    kind: "link",
    data: "openid4vp://authorize?request_uri=https%3A%2F%2Fgateway.example.com%2Frequest",
    expires_at: "2026-04-21T10:10:00.000Z",
  },
  customer_user_ref: "demo-user",
  metadata: { demo: "pension" },
};

const verificationResponse = {
  ...verificationReadResponse,
  client_token: "client_token_123",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createClient(): AuthboundClient {
  return new AuthboundClient({ apiKey, apiUrl });
}

describe("AuthboundClient verifications API", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(verificationResponse))
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates a verification with the v1 REST contract and idempotency header", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(verificationResponse, 201)
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await createClient().verifications.create({
      policyId: "pol_authbound_pension_v1",
      customerUserRef: "demo-user",
      metadata: { demo: "pension" },
      provider: "eudi",
      idempotencyKey: "idem_123",
    });

    expect(result).toMatchObject({
      object: "verification",
      id: "vrf_123",
      status: "awaiting_user",
      policyId: "pol_authbound_pension_v1",
      envMode: "test",
      customerUserRef: "demo-user",
      clientToken: "client_token_123",
      metadata: { demo: "pension" },
    });
    expect(result.clientAction).toEqual({
      kind: "link",
      data: verificationResponse.client_action.data,
      expiresAt: "2026-04-21T10:10:00.000Z",
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/v1/verifications`,
      expect.objectContaining({ method: "POST" })
    );
    expect(request.headers).toMatchObject({
      "Content-Type": "application/json",
      "X-Authbound-Key": apiKey,
      "Idempotency-Key": "idem_123",
    });
    expect(JSON.parse(request.body as string)).toEqual({
      policy_id: "pol_authbound_pension_v1",
      customer_user_ref: "demo-user",
      metadata: { demo: "pension" },
      provider: "eudi",
    });
  });

  it("sends return_url only when returnUrl is set and maps it from the create response", async () => {
    const returnUrl = "https://app.example.com/verified";
    const verificationUrl = `https://verify.example.com/v/vrf_123#token=ct_123&pk=${publishableKey}`;
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          ...verificationResponse,
          verification_url: verificationUrl,
          return_url: returnUrl,
        },
        201
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await createClient().verifications.create({
      policyId: "pol_authbound_pension_v1",
      returnUrl,
    });
    await createClient().verifications.create({
      policyId: "pol_authbound_pension_v1",
    });

    expect(result).toMatchObject({ verificationUrl, returnUrl });
    const [[, withReturnUrl], [, withoutReturnUrl]] = fetchMock.mock
      .calls as unknown as [string, RequestInit][];
    expect(JSON.parse(withReturnUrl.body as string)).toEqual({
      policy_id: "pol_authbound_pension_v1",
      return_url: returnUrl,
    });
    expect(JSON.parse(withoutReturnUrl.body as string)).toEqual({
      policy_id: "pol_authbound_pension_v1",
    });
  });

  it("maps return_url from client-token status snapshots", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          object: "verification_status",
          id: "vrf_123",
          status: "verified",
          return_url: "https://app.example.com/verified",
        })
      )
    );

    const status = await createClient().verifications.getStatus("vrf_123", {
      clientToken: "client_token_123",
      publishableKey,
    });

    expect(status.returnUrl).toBe("https://app.example.com/verified");
  });

  it("maps EUDI provider options to the public REST contract", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(verificationResponse, 201)
    );
    vi.stubGlobal("fetch", fetchMock);

    await createClient().verifications.create({
      policyId: "pol_authbound_pension_v1",
      provider: "eudi",
      providerOptions: {
        eudi: {
          responseMode: "dc_api.jwt",
          expectedOrigins: ["https://merchant.example"],
          requestUriMethod: "post",
          verifierAttestations: [
            { format: "jwt", data: "registration-certificate-jwt" },
          ],
        },
      },
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).toEqual({
      policy_id: "pol_authbound_pension_v1",
      provider: "eudi",
      provider_options: {
        eudi: {
          response_mode: "dc_api.jwt",
          expected_origins: ["https://merchant.example"],
          request_uri_method: "post",
          verifier_attestations: [
            { format: "jwt", data: "registration-certificate-jwt" },
          ],
        },
      },
    });
  });

  it("rejects unknown EUDI provider option keys before calling the API", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(verificationResponse, 201)
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().verifications.create({
        policyId: "pol_authbound_pension_v1",
        providerOptions: {
          eudi: {
            responseMode: "direct_post.jwt",
            request_uri_method: "post",
          },
        } as never,
      })
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects invalid EUDI provider option values before calling the API", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(verificationResponse, 201)
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient();

    await expect(
      client.verifications.create({
        policyId: "pol_authbound_pension_v1",
        providerOptions: {
          eudi: {
            verifierAttestations: [{ format: "jwt", data: "   " }],
          },
        },
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      client.verifications.create({
        policyId: "pol_authbound_pension_v1",
        providerOptions: {
          eudi: {
            authorizationRequestScheme: "not a scheme",
          },
        },
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      client.verifications.create({
        policyId: "pol_authbound_pension_v1",
        providerOptions: {
          eudi: {
            authorizationRequestScheme: "javascript",
          },
        },
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      client.verifications.create({
        policyId: "pol_authbound_pension_v1",
        providerOptions: {
          eudi: {
            authorizationRequestUri:
              "haip-vp://?request_uri=https%3A%2F%2Fverifier.example%2Frequest.jwt",
          },
        },
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      client.verifications.create({
        policyId: "pol_authbound_pension_v1",
        providerOptions: {
          eudi: {
            authorizationRequestUri: "data:text/plain,hi",
          },
        },
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves non-JSON API error responses without double-reading the body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("verification service unavailable", {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "text/plain" },
          })
      )
    );

    await expect(
      createClient().verifications.create({
        policyId: "pol_authbound_pension_v1",
      })
    ).rejects.toMatchObject({
      message: "API request failed: 503 Service Unavailable",
      code: "API_ERROR",
      statusCode: 503,
      details: undefined,
    });
  });

  it("rejects create responses without the required client token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...verificationResponse,
          client_token: undefined,
        })
      )
    );

    await expect(
      createClient().verifications.create({
        policyId: "pol_authbound_pension_v1",
      })
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("drops fields a read response adds later, including a client token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...verificationResponse,
          added_later: "top",
          client_action: {
            ...verificationReadResponse.client_action,
            added_later: "nested",
          },
        })
      )
    );

    const verification = await createClient().verifications.get("vrf_123");

    expect(verification.id).toBe("vrf_123");
    expect(verification).not.toHaveProperty("clientToken");
    expect(verification).not.toHaveProperty("client_token");
    expect(verification).not.toHaveProperty("added_later");
    expect(verification.clientAction).not.toHaveProperty("added_later");
  });

  it("refuses a read response whose known field has a wrong value", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ ...verificationReadResponse, env_mode: "staging" })
      )
    );

    await expect(
      createClient().verifications.get("vrf_123")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects read responses that smuggle private material through metadata", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...verificationReadResponse,
          metadata: {
            demo: "pension",
            result_token: "result.jwt",
          },
        })
      )
    );

    await expect(
      createClient().verifications.get("vrf_123")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects terminal read responses that leak wallet handoff", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...verificationReadResponse,
          status: "verified",
          terminal_at: "2026-04-21T10:01:00.000Z",
          client_action: verificationReadResponse.client_action,
        })
      )
    );

    await expect(
      createClient().verifications.get("vrf_123")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects public status snapshots that leak terminal wallet handoff", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          object: "verification_status",
          id: "vrf_123",
          status: "canceled",
          client_action: verificationReadResponse.client_action,
        })
      )
    );

    await expect(
      createClient().verifications.getStatus("vrf_123", {
        clientToken: "client_token_123",
        publishableKey,
      })
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects malformed public failure_code drift from the API", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          ...verificationReadResponse,
          status: "failed",
          terminal_at: "2026-04-21T10:01:00.000Z",
          client_action: null,
          failure_code: null,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          verification_id: "vrf_123",
          status: "verified",
          result_token: "result.jwt",
          claims_status: "none",
          failure_code: "policy_not_satisfied",
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().verifications.get("vrf_123")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
    await expect(
      createClient().verifications.getResult("vrf_123")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects failed signed results that include claims", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          verification_id: "vrf_123",
          status: "failed",
          result_token: "result.jwt",
          claims_status: "available",
          claims: { age_equal_or_over: { "18": true } },
          claims_salt: "claims_salt",
          failure_code: "policy_not_satisfied",
        })
      )
    );

    await expect(
      createClient().verifications.getResult("vrf_123")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("logs only redacted response metadata when debug logging is enabled", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          ...verificationResponse,
          client_token: "client_token_secret",
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          verification_id: "vrf_123",
          status: "verified",
          result_token: "result_token_secret",
          claims_status: "available",
          claims: { age_equal_or_over: { "18": true } },
          claims_salt: "claims_salt_secret",
        })
      );
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("fetch", fetchMock);

    const client = new AuthboundClient({ apiKey, apiUrl, debug: true });
    await client.verifications.create({
      policyId: "pol_authbound_pension_v1",
    });
    await client.verifications.getResult("vrf_123");

    const logged = JSON.stringify(logSpy.mock.calls);
    expect(logged).toContain("hasClientToken");
    expect(logged).toContain("hasResultToken");
    expect(logged).not.toContain("client_token_secret");
    expect(logged).not.toContain("result_token_secret");
    expect(logged).not.toContain("age_equal_or_over");
    expect(logged).not.toContain("claims_salt_secret");

    logSpy.mockRestore();
  });

  it.each([
    [{ outcome: "declined" as const }, { outcome: "declined" }],
    [
      { outcome: "verified" as const, claims: { age_over_18: null } },
      { outcome: "verified", claims: { age_over_18: null } },
    ],
    [
      { outcome: "failed" as const, failureCode: "wallet_error" as const },
      { outcome: "failed", failure_code: "wallet_error" },
    ],
  ])("simulates a wallet on a test verification: %j", async (options, body) => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ...verificationReadResponse,
        status: "expired",
        client_action: null,
        terminal_at: "2026-04-21T10:03:00.000Z",
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const ended = await createClient().testHelpers.verifications.simulate(
      "vrf_123",
      options
    );

    expect(ended.status).toBe("expired");
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(
      `${apiUrl}/v1/test-helpers/verifications/vrf_123/simulate`
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(body);
  });

  it("accepts only the fields that go with a simulated outcome", () => {
    expectTypeOf({
      outcome: "verified" as const,
      claims: { given_name: "Ada" },
    }).toExtend<SimulateVerificationOptions>();
    expectTypeOf({
      outcome: "declined" as const,
      claims: { given_name: "Ada" },
    }).not.toExtend<SimulateVerificationOptions>();
    expectTypeOf({
      outcome: "verified" as const,
      failureCode: "wallet_error" as const,
    }).not.toExtend<SimulateVerificationOptions>();
  });

  it("lists, gets, cancels, and fetches signed results with secret-key endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          object: "list",
          data: [verificationReadResponse],
          has_more: true,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ...verificationReadResponse,
          status: "processing",
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ...verificationReadResponse,
          status: "canceled",
          client_action: null,
          terminal_at: "2026-04-21T10:03:00.000Z",
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          verification_id: "vrf_123",
          status: "verified",
          result_token: "result.jwt",
          claims_status: "available",
          claims: { pension: { typeCode: "KE" } },
          claims_salt: "claims_salt",
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient();

    const list = await client.verifications.list({
      status: "awaiting_user",
      limit: 10,
      startingAfter: "vrf_before",
      endingBefore: "vrf_after",
    });
    const verification = await client.verifications.get("vrf_123");
    const canceled = await client.verifications.cancel("vrf_123", {
      idempotencyKey: "cancel_123",
    });
    const result = await client.verifications.getResult("vrf_123");

    expect(list.data[0]?.id).toBe("vrf_123");
    expect(list.hasMore).toBe(true);
    expect(verification.status).toBe("processing");
    expect(canceled.status).toBe("canceled");
    expect(result).toEqual({
      verificationId: "vrf_123",
      status: "verified",
      resultToken: "result.jwt",
      claimsStatus: "available",
      claims: { pension: { typeCode: "KE" } },
      claimsSalt: "claims_salt",
    });
    expect(
      fetchMock.mock.calls.map(([url, init]) => [
        url,
        (init as RequestInit).method,
      ])
    ).toEqual([
      [
        `${apiUrl}/v1/verifications?status=awaiting_user&limit=10&starting_after=vrf_before&ending_before=vrf_after`,
        "GET",
      ],
      [`${apiUrl}/v1/verifications/vrf_123`, "GET"],
      [`${apiUrl}/v1/verifications/vrf_123/cancel`, "POST"],
      [`${apiUrl}/v1/verifications/vrf_123/result`, "GET"],
    ]);
    expect((fetchMock.mock.calls[2]?.[1] as RequestInit).headers).toMatchObject(
      {
        "Idempotency-Key": "cancel_123",
      }
    );
  });

  it("maps failure_reason from create, get, list and cancel responses", async () => {
    const failed = {
      ...verificationReadResponse,
      status: "failed",
      client_action: null,
      terminal_at: "2026-04-21T10:03:00.000Z",
      failure_code: "presentation_invalid",
      failure_reason: "credential_revoked",
    };
    const expired = {
      ...verificationReadResponse,
      id: "vrf_expired",
      status: "expired",
      client_action: null,
      terminal_at: "2026-04-21T10:10:00.000Z",
      failure_reason: "request_not_fetched",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ ...failed, client_token: "client_token_123" }, 201)
      )
      .mockResolvedValueOnce(jsonResponse(expired))
      .mockResolvedValueOnce(
        jsonResponse({
          object: "list",
          data: [failed, expired, verificationReadResponse],
          has_more: false,
        })
      )
      .mockResolvedValueOnce(jsonResponse(expired));
    vi.stubGlobal("fetch", fetchMock);
    const { verifications } = createClient();

    const created = await verifications.create({
      policyId: "pol_authbound_pension_v1",
      idempotencyKey: "idem_123",
    });
    const retrieved = await verifications.get("vrf_expired");
    const list = await verifications.list();
    const canceled = await verifications.cancel("vrf_expired");

    expect(created).toMatchObject({
      status: "failed",
      failureCode: "presentation_invalid",
      failureReason: "credential_revoked",
    });
    expect(retrieved).toMatchObject({
      status: "expired",
      failureReason: "request_not_fetched",
    });
    expect(retrieved.failureCode).toBeUndefined();
    expect(list.data.map(({ failureReason }) => failureReason)).toEqual([
      "credential_revoked",
      "request_not_fetched",
      undefined,
    ]);
    expect(canceled.failureReason).toBe("request_not_fetched");
  });

  it("leaves failureReason undefined when a failed verification has none", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...verificationReadResponse,
          status: "failed",
          client_action: null,
          failure_code: "user_declined",
        })
      )
    );

    const verification = await createClient().verifications.get("vrf_123");

    expect(verification.failureCode).toBe("user_declined");
    expect(verification.failureReason).toBeUndefined();
  });

  it("normalizes nullable verification fields from the gateway", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...verificationReadResponse,
          policy_hash: null,
          terminal_at: null,
          failure_code: null,
          client_action: null,
          customer_user_ref: null,
          metadata: null,
        })
      )
    );

    const verification = await createClient().verifications.get("vrf_123");

    expect(verification).toMatchObject({
      object: "verification",
      id: "vrf_123",
      status: "awaiting_user",
    });
    expect(verification.policyHash).toBeUndefined();
    expect(verification.terminalAt).toBeUndefined();
    expect(verification.failureCode).toBeUndefined();
    expect(verification.clientAction).toBeUndefined();
    expect(verification.customerUserRef).toBeUndefined();
    expect(verification.metadata).toBeUndefined();
  });

  it("preserves precise public verification progress statuses from the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...verificationReadResponse,
          status: "awaiting_user",
        })
      )
    );

    const verification = await createClient().verifications.get("vrf_123");

    expect(verification.status).toBe("awaiting_user");
  });

  it("rejects stale provider preferences before sending create requests", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(verificationResponse));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().verifications.create({
        policyId: "pol_authbound_pension_v1",
        provider: "reverify" as never,
      })
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gets client-token status with publishable-key scoped headers", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: "verification_status",
        id: "vrf_123",
        status: "verified",
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const status = await createClient().verifications.getStatus("vrf_123", {
      clientToken: "client_token_123",
      publishableKey,
      origin: "https://app.example.com/path?ignored=true",
    });

    expect(status).toEqual({
      object: "verification_status",
      id: "vrf_123",
      status: "verified",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/v1/verifications/vrf_123/status`,
      expect.objectContaining({ method: "GET" })
    );
    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(request.headers).toMatchObject({
      Authorization: "Bearer client_token_123",
      Origin: "https://app.example.com",
      "X-Authbound-Publishable-Key": publishableKey,
    });
    expect(request.headers).not.toHaveProperty("X-Authbound-Key");
  });

  it.each([
    ["clientToken", { clientToken: "", publishableKey }],
    ["publishableKey", { clientToken: "client_token_123", publishableKey: "" }],
  ])("rejects empty browser credential %s before status network requests", async (_field, options) => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: "verification_status",
        id: "vrf_123",
        status: "awaiting_user",
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().verifications.getStatus("vrf_123", options)
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      getVerificationStatus({
        apiUrl,
        verificationId: "vrf_123",
        ...options,
      })
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "not a url",
    "file:///tmp/callback",
    "null",
  ])("rejects invalid browser origin %s before status network requests", async (origin) => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: "verification_status",
        id: "vrf_123",
        status: "awaiting_user",
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().verifications.getStatus("vrf_123", {
        clientToken: "client_token_123",
        publishableKey,
        origin,
      })
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects status responses with an empty wallet handoff payload", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          object: "verification_status",
          id: "vrf_123",
          status: "awaiting_user",
          client_action: {
            kind: "link",
            data: "",
            expires_at: "2026-04-21T10:10:00.000Z",
          },
        })
      )
    );

    await expect(
      createClient().verifications.getStatus("vrf_123", {
        clientToken: "client_token_123",
        publishableKey,
      })
    ).rejects.toMatchObject({
      message: "Invalid response from API",
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects terminal verification resources that still carry wallet handoff data", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...verificationReadResponse,
          status: "expired",
          terminal_at: "2026-04-21T10:10:00.000Z",
          client_action: {
            kind: "link",
            data: "openid4vp://authorize",
            expires_at: "2026-04-21T10:10:00.000Z",
          },
        })
      )
    );

    await expect(
      createClient().verifications.get("vrf_123")
    ).rejects.toMatchObject({
      message: "Invalid response from API",
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects terminal status responses that still carry wallet handoff data", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          object: "verification_status",
          id: "vrf_123",
          status: "expired",
          client_action: {
            kind: "link",
            data: "openid4vp://authorize",
            expires_at: "2026-04-21T10:10:00.000Z",
          },
        })
      )
    );

    await expect(
      createClient().verifications.getStatus("vrf_123", {
        clientToken: "client_token_123",
        publishableKey,
      })
    ).rejects.toMatchObject({
      message: "Invalid response from API",
      code: "INVALID_RESPONSE",
    });
  });

  it("drops signed result material from client-token status responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          object: "verification_status",
          id: "vrf_123",
          status: "verified",
          result_token: "signed-result-token-secret",
          assertions: { age_over_18: true },
        })
      )
    );

    const statuses = [
      await createClient().verifications.getStatus("vrf_123", {
        clientToken: "client_token_123",
        publishableKey,
      }),
      await getVerificationStatus({
        apiUrl,
        verificationId: "vrf_123",
        clientToken: "client_token_123",
        publishableKey,
      }),
    ];

    for (const status of statuses) {
      expect(status).toMatchObject({ id: "vrf_123", status: "verified" });
      for (const field of ["resultToken", "result_token", "assertions"]) {
        expect(status).not.toHaveProperty(field);
      }
    }
  });

  it("provides standalone verification helpers without session naming", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(verificationResponse))
      .mockResolvedValueOnce(
        jsonResponse({
          object: "verification_status",
          id: "vrf_123",
          status: "awaiting_user",
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    await createVerification({
      apiKey,
      apiUrl,
      policyId: "pol_authbound_pension_v1",
    });
    await getVerificationStatus({
      apiUrl,
      verificationId: "vrf_123",
      clientToken: "client_token_123",
      publishableKey,
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${apiUrl}/v1/verifications`);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      `${apiUrl}/v1/verifications/vrf_123/status`
    );
  });

  it("preserves non-JSON errors from the standalone status helper", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("verification status unavailable", {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "text/plain" },
          })
      )
    );

    await expect(
      getVerificationStatus({
        apiUrl,
        verificationId: "vrf_123",
        clientToken: "client_token_123",
        publishableKey,
      })
    ).rejects.toMatchObject({
      message: "API request failed: 503 Service Unavailable",
      code: "API_ERROR",
      statusCode: 503,
      details: undefined,
    });
  });

  it("preserves public API error codes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "invalid_policy",
            message: "Policy not found",
          },
          400
        )
      )
    );

    await expect(
      createClient().verifications.create({
        policyId: "pol_missing",
      })
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "invalid_policy",
      statusCode: 400,
    });
  });

  it.each([
    {
      boundary: "authenticated requests",
      invoke: () =>
        createClient().issuer.credentialDefinitions.publish(
          "employee_badge_v1"
        ),
    },
    {
      boundary: "the standalone status helper",
      invoke: () =>
        getVerificationStatus({
          apiUrl,
          verificationId: "vrf_123",
          clientToken: "client_token_123",
          publishableKey,
        }),
    },
  ])("preserves strict public validation details from $boundary", async ({
    invoke,
  }) => {
    const details = {
      issues: [
        {
          path: "claims",
          message: "At least one claim is required",
        },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "credential_definition_not_publishable",
            message: "Credential definition is not publishable",
            details,
          },
          400
        )
      )
    );

    await expect(invoke()).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "credential_definition_not_publishable",
      statusCode: 400,
      details,
    });
  });

  it("preserves structured public claim-name details", async () => {
    const details = {
      unsupportedClaimNames: ["Person.nickname"],
      missingMandatoryClaims: ["Person.family_name"],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "invalid_request",
            message: "Credential claims are invalid",
            details,
          },
          400
        )
      )
    );

    await expect(
      createClient().issuer.credentialDefinitions.publish("employee_badge_v1")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "invalid_request",
      statusCode: 400,
      details,
    });
  });

  it.each([
    [
      "an extra issue property",
      {
        issues: [
          {
            path: "claims",
            message: "At least one claim is required",
            raw: "sk_live_sensitive_issue_value",
          },
        ],
      },
    ],
    [
      "an extra details property",
      {
        issues: [
          {
            path: "claims",
            message: "At least one claim is required",
          },
        ],
        raw: "sk_live_sensitive_details_value",
      },
    ],
    ["raw details", { raw: "sk_live_sensitive_raw_value" }],
    [
      "an empty issue path",
      {
        issues: [
          {
            path: "",
            message: "sk_live_sensitive_malformed_value",
          },
        ],
      },
    ],
    [
      "an oversized issue path",
      {
        issues: [
          {
            path: "p".repeat(513),
            message: "sk_live_sensitive_path_value",
          },
        ],
      },
    ],
    [
      "an oversized issue message",
      {
        issues: [
          {
            path: "claims",
            message: `sk_live_sensitive_message_value${"x".repeat(257)}`,
          },
        ],
      },
    ],
    [
      "too many issues",
      {
        issues: Array.from({ length: 257 }, () => ({
          path: "claims",
          message: "sk_live_sensitive_oversized_value",
        })),
      },
    ],
  ])("drops malformed API error details: %s", async (_, details) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "credential_definition_not_publishable",
            message: "Credential definition is not publishable",
            details,
          },
          400
        )
      )
    );

    let thrown: unknown;
    try {
      await createClient().issuer.credentialDefinitions.publish(
        "employee_badge_v1"
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AuthboundClientError);
    expect(thrown).toMatchObject({
      code: "credential_definition_not_publishable",
      message: "Credential definition is not publishable",
    });
    expect((thrown as AuthboundClientError).details).toBeUndefined();
    expect(JSON.stringify(thrown)).not.toContain("sk_live_sensitive");
  });

  it("drops malformed details at the standalone status boundary", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "credential_definition_not_publishable",
            message: "Credential definition is not publishable",
            details: {
              raw: "sk_live_sensitive_standalone_value",
            },
          },
          400
        )
      )
    );

    let thrown: unknown;
    try {
      await getVerificationStatus({
        apiUrl,
        verificationId: "vrf_123",
        clientToken: "client_token_123",
        publishableKey,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AuthboundClientError);
    expect(thrown).toMatchObject({
      code: "credential_definition_not_publishable",
    });
    expect((thrown as AuthboundClientError).details).toBeUndefined();
    expect(JSON.stringify(thrown)).not.toContain(
      "sk_live_sensitive_standalone_value"
    );
  });

  it("redacts sensitive fields from API error details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "bad_request",
            message:
              "Bad request for client_token_secret and result_token_secret using whsec_secret",
            id: "sk_live_summary_secret",
            type: "openid4vp://authorize?request=secret-request",
            param: "Authorization: Bearer result_token_summary_secret",
            client_token: "client_token_secret",
            result_token: "result_token_secret",
            assertions: { age_over_18: true },
            secret: "whsec_secret",
          },
          400
        )
      )
    );

    let thrown: unknown;
    try {
      await createClient().verifications.create({
        policyId: "pol_authbound_pension_v1",
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AuthboundClientError);
    expect(thrown).toMatchObject({ code: "bad_request", statusCode: 400 });
    expect((thrown as AuthboundClientError).details).toBeUndefined();
    const serialized = JSON.stringify({
      message: (thrown as AuthboundClientError).message,
      param: (thrown as AuthboundClientError).param,
      details: (thrown as AuthboundClientError).details,
    });
    expect(serialized).not.toContain("client_token_secret");
    expect(serialized).not.toContain("result_token_secret");
    expect(serialized).not.toContain("result_token_summary_secret");
    expect(serialized).not.toContain("age_over_18");
    expect(serialized).not.toContain("whsec_secret");
    expect(serialized).not.toContain("sk_live_summary_secret");
    expect(serialized).not.toContain("secret-request");
  });

  it("redacts quoted token values from API error messages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "bad_request",
            message:
              'Rejected client_token: "client_token_secret_value" and resultToken: "result_token_secret_value"',
          },
          400
        )
      )
    );

    let thrown: unknown;
    try {
      await createClient().verifications.create({
        policyId: "pol_authbound_pension_v1",
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AuthboundClientError);
    const serialized = JSON.stringify({
      message: (thrown as AuthboundClientError).message,
      details: (thrown as AuthboundClientError).details,
    });
    expect(serialized).not.toContain("client_token_secret_value");
    expect(serialized).not.toContain("result_token_secret_value");
    expect(serialized).toContain("[redacted]");
  });

  it("redacts JSON-shaped token values from API error messages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "bad_request",
            message:
              'API rejected {"client_token":"json_client_token_secret","resultToken":"json_result_token_secret","credential_offer_uri":"openid-credential-offer://offer-secret"} and escaped {\\"clientToken\\":\\"escaped_client_token_secret\\"}',
          },
          400
        )
      )
    );

    let thrown: unknown;
    try {
      await createClient().verifications.create({
        policyId: "pol_authbound_pension_v1",
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AuthboundClientError);
    const serialized = JSON.stringify({
      message: (thrown as AuthboundClientError).message,
      details: (thrown as AuthboundClientError).details,
    });
    expect(serialized).not.toContain("json_client_token_secret");
    expect(serialized).not.toContain("json_result_token_secret");
    expect(serialized).not.toContain("escaped_client_token_secret");
    expect(serialized).not.toContain("offer-secret");
    expect(serialized).toContain("[redacted]");
  });
});
