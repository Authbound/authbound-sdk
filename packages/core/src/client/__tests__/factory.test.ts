import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  it("requires gatewayUrl, because a key works only on the host that issued it", () => {
    const create = (gatewayUrl: unknown) => () =>
      createClient({
        publishableKey: "pk_test_public123" as never,
        gatewayUrl: gatewayUrl as string,
      });

    expect(create(undefined)).toThrow(/gatewayUrl: is required/);
    expect(create("sandbox.example.com")).toThrow(
      /gatewayUrl: must be an absolute URL/
    );
    expect(create("https://api.example.com/")().config.gatewayUrl).toBe(
      "https://api.example.com"
    );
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

  it.each([
    "openid4vp",
    "haip",
    "diip",
    "it_wallet",
  ])("accepts the EUDI provider option profile %s", (profile) => {
    expect(
      VerificationProviderOptionsSchema.safeParse({ eudi: { profile } }).success
    ).toBe(true);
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

  it("accepts browser polling responses with fields it does not know", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            object: "verification_status",
            id: "vrf_test123",
            status: "processing",
            added_later: { nested: true },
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
    ).resolves.toEqual({ status: "processing" });
  });

  it("accepts a terminal browser polling response with an empty client action", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            object: "verification_status",
            id: "vrf_test123",
            status: "verified",
            client_action: null,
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
    ).resolves.toEqual({ status: "verified" });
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

  describe("status stream failures", () => {
    const streamUrl =
      "https://gateway.authbound.test/v1/verifications/vrf_test123/events/sse";
    const statusUrl =
      "https://gateway.authbound.test/v1/verifications/vrf_test123/status";

    function stubStatusTransports(openStream: () => unknown) {
      const fetchMock = vi.fn(async (url: string) =>
        url === streamUrl
          ? openStream()
          : { ok: true, json: async () => ({ status: "awaiting_user" }) }
      );
      vi.stubGlobal("fetch", fetchMock);
      return (url: string) =>
        fetchMock.mock.calls.filter(([called]) => called === url).length;
    }

    function subscribe(options: {
      onError?: (error: AuthboundError) => void;
      fallbackToPolling?: boolean;
    }) {
      return createClient({
        publishableKey: "pk_test_public123" as never,
        gatewayUrl: "https://gateway.authbound.test",
      }).subscribeToStatus(
        "vrf_test123" as never,
        "client_token_123" as never,
        () => {},
        options
      );
    }

    const refuseStream = () => ({
      ok: false,
      status: 500,
      headers: new Headers(),
      json: async () => ({ object: "error" }),
    });

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("start polling after two refused connections", async () => {
      const calls = stubStatusTransports(refuseStream);
      const cleanup = subscribe({});

      await vi.advanceTimersByTimeAsync(2000);

      expect(calls(streamUrl)).toBe(2);
      expect(calls(statusUrl)).toBeGreaterThan(0);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls(streamUrl)).toBe(2);
      cleanup();
    });

    it("keep five reconnects when polling is disabled", async () => {
      const calls = stubStatusTransports(refuseStream);
      const onError = vi.fn();
      const cleanup = subscribe({ fallbackToPolling: false, onError });

      await vi.advanceTimersByTimeAsync(60_000);

      expect(calls(streamUrl)).toBe(6);
      expect(calls(statusUrl)).toBe(0);
      expect(onError).toHaveBeenCalledTimes(1);
      cleanup();
    });

    it("do not include a healthy open stream, which never polls", async () => {
      const encoder = new TextEncoder();
      const calls = stubStatusTransports(() => ({
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(": connected\n\n"));
            setInterval(
              () => controller.enqueue(encoder.encode(": keep-alive\n\n")),
              30_000
            );
          },
        }),
      }));
      const cleanup = subscribe({});

      await vi.advanceTimersByTimeAsync(60_000);

      expect(calls(streamUrl)).toBe(1);
      expect(calls(statusUrl)).toBe(0);
      cleanup();
    });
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
      gatewayUrl: "https://gateway.authbound.test",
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
      gatewayUrl: "https://gateway.authbound.test",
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
      gatewayUrl: "https://gateway.authbound.test",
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
      gatewayUrl: "https://gateway.authbound.test",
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
      gatewayUrl: "https://gateway.authbound.test",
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
      gatewayUrl: "https://gateway.authbound.test",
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
