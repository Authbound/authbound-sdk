import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthboundError } from "../../types/errors";
import { VerificationProviderOptionsSchema } from "../../types/verification";
import { createClient, runBrowserSessionMutation } from "../factory";

describe("runBrowserSessionMutation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("normalizes lock acquisition failures without running the operation", async () => {
    const operation = vi.fn();
    vi.stubGlobal("location", new URL("https://demo.authbound.test/verify"));
    vi.stubGlobal("navigator", {
      locks: {
        request: vi
          .fn()
          .mockRejectedValue(new DOMException("Denied", "SecurityError")),
      },
    });

    await expect(
      runBrowserSessionMutation("/api/authbound/verification", "sdk", operation)
    ).rejects.toMatchObject({ code: "session_coordination_unsupported" });
    expect(operation).not.toHaveBeenCalled();
  });

  it("preserves errors thrown after lock acquisition", async () => {
    const operationError = new Error("operation failed");
    vi.stubGlobal("location", new URL("https://demo.authbound.test/verify"));
    vi.stubGlobal("navigator", {
      locks: {
        request: vi.fn((_name: string, operation: () => Promise<unknown>) =>
          operation()
        ),
      },
    });

    await expect(
      runBrowserSessionMutation(
        "/api/authbound/verification",
        "sdk",
        async () => {
          throw operationError;
        }
      )
    ).rejects.toBe(operationError);
  });
});

describe("createClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("rejects EUDI provider options that the verifier runtime rejects", () => {
    expect(
      VerificationProviderOptionsSchema.safeParse({
        eudi: {
          verifierAttestations: [{ format: "jwt", data: "   " }],
        },
      }).success
    ).toBe(false);
    expect(
      VerificationProviderOptionsSchema.safeParse({
        eudi: {
          authorizationRequestScheme: "not a scheme",
        },
      }).success
    ).toBe(false);
    expect(
      VerificationProviderOptionsSchema.safeParse({
        eudi: {
          authorizationRequestScheme: "javascript",
        },
      }).success
    ).toBe(false);
    expect(
      VerificationProviderOptionsSchema.safeParse({
        eudi: {
          authorizationRequestUri:
            "haip-vp://?request_uri=https%3A%2F%2Fverifier.example%2Frequest.jwt",
        },
      }).success
    ).toBe(false);
    expect(
      VerificationProviderOptionsSchema.safeParse({
        eudi: {
          authorizationRequestUri: "file:///tmp/request",
        },
      }).success
    ).toBe(false);
  });

  it("sends the publishable key when polling verification status", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          object: "verification_status",
          id: "vrf_test123",
          status: "processing",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      gatewayUrl: "https://gateway.authbound.test",
    });

    await expect(
      client.pollStatus("vrf_test123" as never, "client_token_123" as never)
    ).resolves.toEqual({
      status: "processing",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://gateway.authbound.test/v1/verifications/vrf_test123/status",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer client_token_123",
          "x-authbound-publishable-key": "pk_test_public123",
        }),
      })
    );
  });

  it("hands in a same-device response code with the client token and publishable key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          object: "verification_status",
          id: "vrf_test123",
          status: "verified",
          flow: "same_device",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      gatewayUrl: "https://gateway.authbound.test",
    });

    await expect(
      client.redeemResponseCode(
        "vrf_test123" as never,
        "client_token_123" as never,
        "rc_secret_123"
      )
    ).resolves.toEqual({ status: "verified" });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://gateway.authbound.test/v1/verifications/vrf_test123/response_code",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ response_code: "rc_secret_123" }),
        headers: expect.objectContaining({
          Authorization: "Bearer client_token_123",
          "x-authbound-publishable-key": "pk_test_public123",
        }),
      })
    );
  });

  it("surfaces a refused response code as the API error without the code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            object: "error",
            code: "validation_error",
            message: "The response code is not valid for this verification",
            param: "response_code",
          }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          }
        )
      )
    );

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      gatewayUrl: "https://gateway.authbound.test",
    });

    const error = await client
      .redeemResponseCode(
        "vrf_test123" as never,
        "client_token_123" as never,
        "rc_secret_123"
      )
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AuthboundError);
    expect(error).toMatchObject({
      statusCode: 400,
      details: { param: "response_code" },
    });
    expect(JSON.stringify(error)).not.toContain("rc_secret_123");
    expect(String(error)).not.toContain("rc_secret_123");
  });

  it("projects public polling statuses to browser UI statuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            object: "verification_status",
            id: "vrf_test123",
            status: "awaiting_user",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
      )
    );

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      gatewayUrl: "https://gateway.authbound.test",
    });

    await expect(
      client.pollStatus("vrf_test123" as never, "client_token_123" as never)
    ).resolves.toEqual({
      status: "pending",
    });
  });

  it("rejects browser polling responses that contain secret-bearing drift", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            object: "verification_status",
            id: "vrf_test123",
            status: "verified",
            result_token: "result.jwt",
            assertions: { age_over_18: true },
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
      )
    );

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      gatewayUrl: "https://gateway.authbound.test",
    });

    await expect(
      client.pollStatus("vrf_test123" as never, "client_token_123" as never)
    ).rejects.toMatchObject({
      code: "internal_error",
      message: "Invalid verification status response",
    });
  });

  it("rejects terminal browser polling responses that still expose wallet handoff", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            object: "verification_status",
            id: "vrf_test123",
            status: "expired",
            client_action: {
              kind: "link",
              data: "openid4vp://authorize",
              expires_at: "2026-04-21T10:10:00.000Z",
            },
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
      )
    );

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      gatewayUrl: "https://gateway.authbound.test",
    });

    let thrown: unknown;
    try {
      await client.pollStatus(
        "vrf_test123" as never,
        "client_token_123" as never
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AuthboundError);
    expect(thrown).toMatchObject({
      code: "internal_error",
      message: "Invalid verification status response",
    });
  });

  it("falls back to polling immediately when realtime SSE is unavailable", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            object: "error",
            code: "realtime_unavailable",
            message: "Realtime verification events are temporarily unavailable",
          }),
          {
            status: 503,
            headers: { "Content-Type": "application/json" },
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            object: "verification_status",
            id: "vrf_test123",
            status: "verified",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      gatewayUrl: "https://gateway.authbound.test",
    });
    const events: unknown[] = [];

    const cleanup = client.subscribeToStatus(
      "vrf_test123" as never,
      "client_token_123" as never,
      (event) => events.push(event)
    );

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "https://gateway.authbound.test/v1/verifications/vrf_test123/status",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer client_token_123",
            "x-authbound-publishable-key": "pk_test_public123",
          }),
        })
      );
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        status: "verified",
        type: "status",
      })
    );

    cleanup();
  });

  it.each([
    ["invalid", new Date(Number.NaN)],
    ["expired", new Date(Date.now() - 1)],
  ])("does not open a status transport for an %s verification expiry", (_label, expiresAt) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      gatewayUrl: "https://gateway.authbound.test",
    });
    const events: unknown[] = [];

    const cleanup = client.subscribeToStatus(
      "vrf_test123" as never,
      "client_token_123" as never,
      (event) => events.push(event),
      { expiresAt }
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(events).toContainEqual(
      expect.objectContaining({ type: "timeout", status: "timeout" })
    );

    cleanup();
  });

  it("sends provider preference through the configured verification endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          verificationId: "vrf_test123",
          authorizationRequestUrl: "https://gateway.authbound.test/request",
          clientToken: "client_token_123",
          expiresAt: "2026-04-21T10:10:00.000Z",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      policyId: "pol_authbound_pension_v1" as never,
      verificationEndpoint: "/api/authbound/verification",
    });

    await client.startVerification({ provider: "eudi" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/authbound/verification",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          provider: "eudi",
        }),
      })
    );
  });

  it("does not send provider options through the configured browser verification endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          verificationId: "vrf_test123",
          authorizationRequestUrl: "https://gateway.authbound.test/request",
          clientToken: "client_token_123",
          expiresAt: "2026-04-21T10:10:00.000Z",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      policyId: "pol_authbound_pension_v1" as never,
      verificationEndpoint: "/api/authbound/verification",
    });

    await client.startVerification({
      provider: "eudi",
      providerOptions: {
        eudi: {
          responseMode: "dc_api.jwt",
          expectedOrigins: ["https://merchant.example"],
          requestUriMethod: "post",
        },
      },
    } as never);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/authbound/verification",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          provider: "eudi",
        }),
      })
    );
  });

  it("accepts opaque request_blob QR payloads from the configured verification endpoint", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            verificationId: "vrf_test123",
            authorizationRequestUrl: "eyJ0eXAiOiJvcGVuaWQ0dnAifQ",
            clientToken: "client_token_123",
            expiresAt: "2026-04-21T10:10:00.000Z",
            walletHandoffKind: "request_blob",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
      )
    );

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      policyId: "pol_authbound_pension_v1" as never,
      verificationEndpoint: "/api/authbound/verification",
    });

    await expect(client.startVerification()).resolves.toMatchObject({
      verificationId: "vrf_test123",
      authorizationRequestUrl: "eyJ0eXAiOiJvcGVuaWQ0dnAifQ",
      walletHandoffKind: "request_blob",
    });
  });

  it("finalizes a verified browser session through the configured session endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          isVerified: true,
          verificationId: "vrf_test123",
          status: "verified",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      sessionEndpoint: "/api/authbound/session",
    });

    await expect(
      client.finalizeVerification(
        "vrf_test123" as never,
        "client_token_123" as never
      )
    ).resolves.toEqual({
      isVerified: true,
      verificationId: "vrf_test123",
      status: "verified",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/authbound/session",
      expect.objectContaining({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        }),
      })
    );
  });

  it("sends arbitrary JSON metadata through the configured verification endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          verificationId: "vrf_test123",
          authorizationRequestUrl: "https://gateway.authbound.test/request",
          clientToken: "client_token_123",
          expiresAt: "2026-04-21T10:10:00.000Z",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      policyId: "pol_authbound_pension_v1" as never,
      verificationEndpoint: "/api/authbound/verification",
    });

    const metadata = {
      cart_total: 42,
      checks: ["age", "identity"],
      nested: { tier: "gold" },
    };

    await client.startVerification({ metadata });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/authbound/verification",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          metadata,
        }),
      })
    );
  });

  it("rejects reserved verification metadata before creating browser sessions", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient({
      publishableKey: "pk_test_public123" as never,
      policyId: "pol_authbound_pension_v1" as never,
      verificationEndpoint: "/api/authbound/verification",
    });

    await expect(
      client.startVerification({
        metadata: {
          purpose: "age_gate",
          result_token: "result.jwt",
        },
      })
    ).rejects.toMatchObject({
      code: "policy_invalid",
      message: 'metadata must not include reserved key "result_token"',
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
