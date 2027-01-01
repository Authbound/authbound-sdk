import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const mockedVerifyToken = vi.hoisted(() => vi.fn());
const mockedLogError = vi.hoisted(() =>
  vi.fn(() => {
    console.error("[Authbound] [redacted]:", {
      message: "[redacted]",
      name: "[redacted]",
      stack: "[redacted]",
    });
  })
);

const runtimeConfig = vi.hoisted(() => ({
  current: {
    authbound: {},
    public: { authbound: {} },
  },
}));

vi.mock("nitropack/runtime", () => ({
  useRuntimeConfig: () => runtimeConfig.current,
}));

vi.mock("../runtime/server/edge", async () => ({
  logError: mockedLogError,
  verifyToken: mockedVerifyToken,
}));

const { default: middleware } = await import("../runtime/server/middleware");

const leakedValues = {
  apiKey: `sk_test_${"a".repeat(32)}`,
  bearer: "nuxt_middleware_bearer_token_secret",
  clientToken: "nuxt_middleware_client_token_secret",
  errorName: "nuxt_middleware_result_token_secret_name",
  offer:
    "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Fsecret.jwt",
};

function createSecretBearingError(): Error {
  const error = new Error(
    `JWT verification failed with clientToken=${leakedValues.clientToken}, ${leakedValues.apiKey}, and ${leakedValues.offer}`
  );
  error.name = leakedValues.errorName;
  error.stack = `Error: Authorization Bearer ${leakedValues.bearer}`;
  return error;
}

function createEvent(path: string, cookie?: string, method = "GET") {
  const headers: Record<string, string> = {
    host: "example.test",
  };
  if (cookie) {
    headers.cookie = cookie;
  }

  const responseHeaders = new Map<string, string>();

  return {
    context: {},
    handled: false,
    method,
    path,
    node: {
      req: {
        connection: {},
        headers,
        method,
        originalUrl: path,
        url: path,
      },
      res: {
        body: undefined as string | undefined,
        statusCode: 200,
        getHeader(name: string) {
          return responseHeaders.get(name.toLowerCase());
        },
        setHeader(name: string, value: string) {
          responseHeaders.set(name.toLowerCase(), value);
        },
        end(body: string) {
          this.body = body;
        },
      },
    },
  };
}

describe("authbound Nuxt middleware", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not allow a protected route when a cookie is present but no session secret is configured", async () => {
    runtimeConfig.current = {
      authbound: {
        cookieName: "authbound_session",
        middleware: true,
        protectedRoutes: ["/dashboard"],
        publicRoutes: [],
      },
      public: {
        authbound: {
          debug: false,
          verifyPath: "/verify",
        },
      },
    };

    const event = createEvent("/dashboard", "authbound_session=forged");

    await middleware(event as never);

    expect(event.node.res.statusCode).toBe(302);
    expect(event.node.res.getHeader("location")).toBe(
      "http://example.test/verify?returnTo=%2Fdashboard"
    );
  });

  it("redacts secret-bearing session verification errors from debug logs", async () => {
    runtimeConfig.current = {
      authbound: {
        cookieName: "authbound_session",
        middleware: true,
        protectedRoutes: ["/dashboard"],
        publicRoutes: [],
        sessionSecret: "session-secret-at-least-32-characters",
      },
      public: {
        authbound: {
          debug: true,
          verifyPath: "/verify",
        },
      },
    };
    mockedVerifyToken.mockRejectedValue(createSecretBearingError());
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    const event = createEvent("/dashboard", "authbound_session=forged");

    await middleware(event as never);

    const serializedLogs = JSON.stringify(consoleError.mock.calls);
    expect(event.node.res.statusCode).toBe(302);
    expect(consoleError).toHaveBeenCalled();
    for (const leakedValue of Object.values(leakedValues)) {
      expect(serializedLogs).not.toContain(leakedValue);
    }
    expect(serializedLogs).toContain("[redacted]");
  });

  describe("without protectedRoutes", () => {
    const protectAll = () => {
      runtimeConfig.current = {
        authbound: {
          cookieName: "__authbound",
          middleware: true,
          publicRoutes: [],
        },
        public: {
          authbound: {
            debug: false,
            verifyPath: "/verify",
          },
        },
      };
    };

    const moduleSource = readFileSync(
      new URL("../module.ts", import.meta.url),
      "utf8"
    );
    const moduleRoutes = [
      ...moduleSource.matchAll(/route:\s*"([^"]+)",\s*method:\s*"(\w+)"/g),
    ].map(([, route, method]) => ({
      method: method.toUpperCase(),
      path: route.replace(/:\w+/g, "id_1"),
    }));

    it("knows the routes the module registers", () => {
      expect(moduleRoutes).toHaveLength(10);
      expect(moduleRoutes).toContainEqual({
        method: "POST",
        path: "/api/authbound/session",
      });
    });

    it.each([
      ...moduleRoutes,
      { method: "GET", path: "/_nuxt/@vite/client" },
      { method: "GET", path: "/_nuxt/pages/index.vue" },
      { method: "GET", path: "/_nuxt/builds/meta/dev" },
    ])("lets $method $path through", async ({ method, path }) => {
      protectAll();
      const event = createEvent(path, undefined, method);

      await middleware(event as never);

      expect(event.node.res.statusCode).toBe(200);
      expect(event.node.res.getHeader("location")).toBeUndefined();
    });

    it.each([
      "/",
      "/api/authboundX",
      "/api/authbound/admin",
      "/api/authbound/session",
      "/api/authbound/session/admin",
      "/api/authbound/stations/id_1/admin",
      "/api/authbound-admin/users",
      "/api/other",
      "/_nuxtX",
    ])("redirects %s to the verify page", async (path) => {
      protectAll();
      const event = createEvent(path);

      await middleware(event as never);

      expect(event.node.res.statusCode).toBe(302);
      expect(event.node.res.getHeader("location")).toBe(
        `http://example.test/verify?returnTo=${encodeURIComponent(path)}`
      );
    });
  });

  it("falls back to AUTHBOUND_SESSION_SECRET when the runtime config value is empty", async () => {
    runtimeConfig.current = {
      authbound: {
        cookieName: "__authbound",
        middleware: true,
        publicRoutes: [],
        sessionSecret: "",
      },
      public: {
        authbound: {
          debug: false,
          verifyPath: "/verify",
        },
      },
    };
    vi.stubEnv("AUTHBOUND_SESSION_SECRET", "env-session-secret");
    mockedVerifyToken.mockResolvedValue({
      exp: Math.floor(Date.now() / 1000) + 60,
      status: "VERIFIED",
    });

    const event = createEvent("/", "__authbound=valid");

    try {
      await middleware(event as never);
    } finally {
      vi.unstubAllEnvs();
    }

    expect(mockedVerifyToken).toHaveBeenCalledWith(
      "valid",
      "env-session-secret"
    );
    expect(event.node.res.statusCode).toBe(200);
  });
});
