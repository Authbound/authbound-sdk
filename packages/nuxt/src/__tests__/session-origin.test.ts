import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtimeConfig = vi.hoisted(() => ({
  current: {
    authbound: {},
    public: { authbound: {} },
  },
}));

const authboundServer = vi.hoisted(() => ({
  AuthboundClient: vi.fn(function AuthboundClient() {
    return {
      verifications: {
        getResult: vi.fn(async () => ({
          resultToken: "signed_result_token",
          status: "verified",
          verificationId: "vrf_test123",
        })),
      },
    };
  }),
  AuthboundClientError: class AuthboundClientError extends Error {},
  createToken: vi.fn(async () => "verified-session-token"),
  finalizeSessionHandlerKernel: vi.fn(
    async (input: {
      config: { trustProxy?: boolean };
    }): Promise<{
      status: number;
      body: Record<string, unknown>;
      cookies?: Record<string, unknown>;
    }> =>
      input.config.trustProxy
        ? {
            status: 200,
            body: {
              isVerified: true,
              status: "verified",
              verificationId: "vrf_test123",
            },
            cookies: {
              clearPendingVerification: true,
              setVerification: {
                assuranceLevel: "SUBSTANTIAL",
                status: "VERIFIED",
                userRef: "user_123",
                verificationId: "vrf_test123",
              },
            },
          }
        : {
            status: 403,
            body: {
              error: "Cross-origin session finalization is not allowed",
              code: "CROSS_ORIGIN_FORBIDDEN",
            },
          }
  ),
  getVerificationFromToken: vi.fn(async () => ({
    assuranceLevel: "NONE",
    status: "PENDING",
    userRef: "user_123",
    verificationId: "vrf_test123",
  })),
  toVerifiedSessionFinalization: vi.fn(() => ({ status: "verified" })),
}));

vi.mock("nitropack/runtime", () => ({
  useRuntimeConfig: () => runtimeConfig.current,
}));

vi.mock("@authbound/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@authbound/server")>()),
  ...authboundServer,
}));

import sessionHandler from "../runtime/server/api/session";

function createEvent(
  headers: Record<string, string>,
  body: unknown = {
    clientToken: "client_token_123",
    verificationId: "vrf_test123",
  }
) {
  const responseHeaders = new Map<string, string | string[]>();
  return {
    _requestBody: JSON.stringify(body),
    context: {},
    handled: false,
    method: "POST",
    path: "/api/authbound/session",
    node: {
      req: {
        connection: {},
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        method: "POST",
        originalUrl: "/api/authbound/session",
        url: "/api/authbound/session",
      },
      res: {
        appendHeader(name: string, value: string) {
          const key = name.toLowerCase();
          const existing = responseHeaders.get(key);
          responseHeaders.set(
            key,
            existing ? [existing].flat().concat(value) : value
          );
        },
        getHeader(name: string) {
          return responseHeaders.get(name.toLowerCase());
        },
        removeHeader(name: string) {
          responseHeaders.delete(name.toLowerCase());
        },
        setHeader(name: string, value: string | string[]) {
          responseHeaders.set(name.toLowerCase(), value);
        },
      },
    },
  };
}

describe("Nuxt session origin handling", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.stubEnv("AUTHBOUND_API_URL", "https://api.authbound.test");
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    runtimeConfig.current = {
      authbound: {
        apiKey: `sk_test_${"x".repeat(32)}`,
        cookieName: "__authbound",
        sessionSecret: "session-secret-at-least-32-characters",
      },
      public: {
        authbound: {
          publishableKey: "pk_test_public",
        },
      },
    };
  });

  it("rejects framework-normalized forwarded https URLs unless proxy trust is enabled", async () => {
    const event = createEvent({
      cookie: "__authbound_pending=pending-token",
      host: "app.example.com",
      origin: "https://app.example.com",
      "sec-fetch-site": "same-origin",
      "x-forwarded-proto": "https",
    });

    await expect(sessionHandler(event as never)).rejects.toMatchObject({
      data: { code: "CROSS_ORIGIN_FORBIDDEN" },
      statusCode: 403,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves handler validation details in the Nuxt error payload", async () => {
    authboundServer.finalizeSessionHandlerKernel.mockResolvedValueOnce({
      status: 400,
      body: {
        error: "Invalid request: clientToken is required",
        code: "INVALID_REQUEST",
        details: {
          issues: [{ path: "clientToken", message: "is required" }],
        },
      },
    });
    const event = createEvent({
      cookie: "__authbound_pending=pending-token",
      host: "app.example.com",
      origin: "https://app.example.com",
      "sec-fetch-site": "same-origin",
    });

    await expect(sessionHandler(event as never)).rejects.toMatchObject({
      data: {
        code: "INVALID_REQUEST",
        details: {
          issues: [{ path: "clientToken", message: "is required" }],
        },
      },
      statusCode: 400,
    });
  });

  it("accepts forwarded https URLs when proxy trust is enabled", async () => {
    runtimeConfig.current.authbound = {
      ...runtimeConfig.current.authbound,
      trustProxy: true,
    };
    const event = createEvent({
      cookie: "__authbound_pending=pending-token",
      host: "internal.example",
      origin: "https://app.example.com",
      "sec-fetch-site": "same-origin",
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
    });

    await expect(sessionHandler(event as never)).resolves.toMatchObject({
      isVerified: true,
      status: "verified",
      verificationId: "vrf_test123",
    });
    expect(authboundServer.AuthboundClient).toHaveBeenCalledWith({
      apiKey: `sk_test_${"x".repeat(32)}`,
      apiUrl: "https://api.authbound.test",
    });
    expect(authboundServer.finalizeSessionHandlerKernel).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ trustProxy: true }),
        pendingVerification: expect.objectContaining({
          verificationId: "vrf_test123",
        }),
      })
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  describe("allowedOrigins", () => {
    const sameOriginRequest = {
      cookie: "__authbound_pending=pending-token",
      host: "app.example.com",
      origin: "http://app.example.com",
      "sec-fetch-site": "same-origin",
    };

    beforeEach(async () => {
      const actual =
        await vi.importActual<typeof import("@authbound/server")>(
          "@authbound/server"
        );
      authboundServer.finalizeSessionHandlerKernel.mockImplementation(
        actual.finalizeSessionHandlerKernel as never
      );
    });

    afterEach(() => {
      authboundServer.finalizeSessionHandlerKernel.mockReset();
    });

    // Nuxt can store an unset runtime config value as "".
    it("treats an empty value as not set and accepts a same-origin request", async () => {
      runtimeConfig.current.authbound = {
        ...runtimeConfig.current.authbound,
        allowedOrigins: "",
      };

      await expect(
        sessionHandler(createEvent(sameOriginRequest) as never)
      ).resolves.toMatchObject({ isVerified: true, status: "verified" });
    });

    it("treats an empty value as not set and refuses a cross-origin request", async () => {
      runtimeConfig.current.authbound = {
        ...runtimeConfig.current.authbound,
        allowedOrigins: "",
      };

      await expect(
        sessionHandler(
          createEvent({
            ...sameOriginRequest,
            origin: "http://evil.example",
            "sec-fetch-site": "cross-site",
          }) as never
        )
      ).rejects.toMatchObject({
        data: { code: "CROSS_ORIGIN_FORBIDDEN" },
        statusCode: 403,
      });
    });

    it.each([
      ["a string", "https://app.example.com"],
      ["an array", ["https://other.example", "https://app.example.com"]],
    ])("accepts only the listed origins when given as %s", async (_label, allowedOrigins) => {
      runtimeConfig.current.authbound = {
        ...runtimeConfig.current.authbound,
        allowedOrigins,
      };

      await expect(
        sessionHandler(
          createEvent({
            ...sameOriginRequest,
            host: "internal.example",
            origin: "https://app.example.com",
          }) as never
        )
      ).resolves.toMatchObject({ isVerified: true });
      await expect(
        sessionHandler(createEvent(sameOriginRequest) as never)
      ).rejects.toMatchObject({
        data: { code: "CROSS_ORIGIN_FORBIDDEN" },
        statusCode: 403,
      });
    });
  });

  it("falls back to the environment when the secrets in the runtime config are empty", async () => {
    runtimeConfig.current.authbound = {
      ...runtimeConfig.current.authbound,
      apiKey: "",
      sessionSecret: "",
      trustProxy: true,
    };
    vi.stubEnv("AUTHBOUND_SECRET_KEY", `sk_test_${"e".repeat(32)}`);
    vi.stubEnv("AUTHBOUND_SESSION_SECRET", "env-session-secret");

    await expect(
      sessionHandler(
        createEvent({
          cookie: "__authbound_pending=pending-token",
          host: "app.example.com",
          origin: "http://app.example.com",
        }) as never
      )
    ).resolves.toMatchObject({ isVerified: true });
    expect(authboundServer.getVerificationFromToken).toHaveBeenCalledWith(
      "pending-token",
      "env-session-secret"
    );
    expect(authboundServer.AuthboundClient).toHaveBeenCalledWith({
      apiKey: `sk_test_${"e".repeat(32)}`,
      apiUrl: "https://api.authbound.test",
    });
  });
});
