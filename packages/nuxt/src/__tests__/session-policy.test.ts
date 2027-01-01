import { createToken, getVerificationFromToken } from "@authbound/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sessionSecret = "session-secret-at-least-32-characters";

const runtimeConfig = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
}));

const result = vi.hoisted(() => ({ resultToken: "" }));

vi.mock("nitropack/runtime", () => ({
  useRuntimeConfig: () => runtimeConfig.current,
}));

vi.mock("@authbound/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@authbound/server")>();
  return {
    ...actual,
    AuthboundClient: vi.fn(function AuthboundClient() {
      return {
        verifications: {
          getResult: vi.fn(async () => ({
            verificationId: "vrf_test123",
            status: "verified",
            resultToken: result.resultToken,
            claimsStatus: "none",
          })),
        },
      };
    }),
  };
});

import sessionHandler from "../runtime/server/api/session";

/** A result token naming `policyId`; the session route reads it without verifying it. */
function resultTokenFor(policyId: string): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "ES256" })}.${encode({
    sub: "vrf_test123",
    status: "verified",
    policy_id: policyId,
  })}.signature`;
}

function createEvent(cookie: string) {
  const responseHeaders = new Map<string, string | string[]>();
  return {
    responseHeaders,
    event: {
      _requestBody: JSON.stringify({
        clientToken: "client_token_123",
        verificationId: "vrf_test123",
      }),
      context: {},
      handled: false,
      method: "POST",
      path: "/api/authbound/session",
      node: {
        req: {
          connection: {},
          headers: {
            "content-type": "application/json",
            cookie,
            host: "app.example.com",
            origin: "http://app.example.com",
            "sec-fetch-site": "same-origin",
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
    },
  };
}

function sessionCookie(headers: Map<string, string | string[]>): string {
  const cookies = [headers.get("set-cookie") ?? []].flat();
  const session = cookies.find((cookie) => cookie.startsWith("__authbound="));
  return session?.slice("__authbound=".length).split(";")[0] ?? "";
}

describe("Nuxt session policy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.stubEnv("AUTHBOUND_API_URL", "https://api.authbound.test");
    runtimeConfig.current = {
      authbound: {
        apiKey: `sk_test_${"x".repeat(32)}`,
        cookieName: "__authbound",
        sessionSecret,
        policyId: "pol_age_v1",
      },
      public: { authbound: {} },
    };
  });

  function pendingToken(verificationId: string): Promise<string> {
    return createToken({
      secret: sessionSecret,
      userRef: "user_123",
      verificationId,
      status: "PENDING",
      assuranceLevel: "NONE",
      expiresIn: 600,
    });
  }

  async function finalize(cookie?: string) {
    const { event, responseHeaders } = createEvent(
      cookie ?? `__authbound_pending=${await pendingToken("vrf_test123")}`
    );
    const body = await sessionHandler(event as never);
    return { body, responseHeaders };
  }

  it("sets a session for a verification of the configured policy and records it", async () => {
    result.resultToken = resultTokenFor("pol_age_v1");

    const { body, responseHeaders } = await finalize();

    expect(body).toMatchObject({ isVerified: true });
    expect(
      await getVerificationFromToken(
        sessionCookie(responseHeaders),
        sessionSecret
      )
    ).toMatchObject({ isVerified: true, policyId: "pol_age_v1" });
  });

  it("finishes the verification of one tab and keeps the other tab's", async () => {
    result.resultToken = resultTokenFor("pol_age_v1");

    const { body, responseHeaders } = await finalize(
      `__authbound_pending_vrf_test123=${await pendingToken("vrf_test123")}; __authbound_pending_vrf_other=${await pendingToken("vrf_other")}`
    );

    expect(body).toMatchObject({ isVerified: true });
    const cookies = [responseHeaders.get("set-cookie") ?? []].flat().join();
    expect(cookies).toContain("__authbound_pending_vrf_test123=;");
    expect(cookies).not.toContain("vrf_other");
  });

  it("sets no session for a verification of another policy", async () => {
    result.resultToken = resultTokenFor("pol_other_v1");

    await expect(finalize()).rejects.toMatchObject({
      statusCode: 403,
      data: { code: "POLICY_NOT_ALLOWED" },
    });
  });
});
