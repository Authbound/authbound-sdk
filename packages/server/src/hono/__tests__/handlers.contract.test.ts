import { afterEach, describe, expect, it, vi } from "vitest";
import { getVerificationFromToken } from "../../core/jwt";
import type { AuthboundConfig } from "../../core/types";
import { generateWebhookSignature } from "../../core/webhooks";
import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "../../generated/api-contract";
import { createAuthboundApp } from "../handlers";

const config: AuthboundConfig = {
  apiKey: `sk_test_${"x".repeat(32)}`,
  publishableKey: `pk_test_${"x".repeat(32)}`,
  secret: "session-secret-at-least-32-characters",
  apiUrl: "https://api.authbound.test",
  routes: {
    protected: [],
    verify: "/verify",
    callback: "/api/authbound/webhook",
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A result token naming `policyId`; the session route reads it without verifying it. */
function resultTokenFor(policyId: string): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "ES256" })}.${encode({ sub: "vrf_test123", status: "verified", policy_id: policyId })}.signature`;
}

function sessionCookieValue(setCookie: string): string {
  return /(?:^|, )__authbound=([^;]+)/.exec(setCookie)?.[1] ?? "";
}

describe("Hono Authbound app contract", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends server-owned provider options with every created verification", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: "verification",
        id: "vrf_test123",
        status: "awaiting_user",
        policy_id: "pol_authbound_pension_v1",
        env_mode: "test",
        created_at: "2026-04-21T10:00:00.000Z",
        client_token: "client_token_123",
        client_action: {
          kind: "qr",
          data: "mdoc-openid4vp://?client_id=x509_hash%3Aabc&request_uri=https%3A%2F%2Fverifier.authbound.test%2Frequest.jwt%2Fabc",
          expires_at: "2026-04-21T10:10:00.000Z",
        },
        expires_at: "2026-04-21T10:10:00.000Z",
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const app = createAuthboundApp(config, {
      providerOptions: {
        eudi: {
          responseMode: "direct_post.jwt",
          profile: "haip",
          jarMode: "by_reference",
          requestUriMethod: "get",
        },
      },
    });
    const response = await app.request("http://app.example.com/verification", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        policyId: "pol_authbound_pension_v1",
        provider: "eudi",
        providerOptions: { eudi: { profile: "openid4vp" } },
      }),
    });

    expect(response.status).toBe(200);
    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).toMatchObject({
      provider: "eudi",
      provider_options: {
        eudi: {
          response_mode: "direct_post.jwt",
          profile: "haip",
          jar_mode: "by_reference",
          request_uri_method: "get",
        },
      },
    });
  });

  it("binds session finalization to the pending verification cookie", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          object: "verification",
          id: "vrf_test123",
          status: "awaiting_user",
          policy_id: "pol_authbound_pension_v1",
          env_mode: "test",
          created_at: "2026-04-21T10:00:00.000Z",
          client_token: "client_token_123",
          verification_url: "https://app.authbound.test/v/vrf_test123",
          client_action: {
            kind: "qr",
            data: "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.test&request_uri=https%3A%2F%2Feudi-verifier.authbound.test%2Fwallet%2Frequest.jwt%2Fabc",
            expires_at: "2026-04-21T10:10:00.000Z",
          },
          expires_at: "2026-04-21T10:10:00.000Z",
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          verification_id: "vrf_test123",
          status: "verified",
          result_token: "signed_result_token",
          claims_status: "none",
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const app = createAuthboundApp(config);
    const createResponse = await app.request(
      "http://app.example.com/verification",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          customerUserRef: "user_123",
        }),
      }
    );
    const pendingCookie = createResponse.headers.get("set-cookie");

    expect(createResponse.status).toBe(200);
    expect(await createResponse.clone().json()).toEqual({
      verificationId: "vrf_test123",
      authorizationRequestUrl:
        "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.test&request_uri=https%3A%2F%2Feudi-verifier.authbound.test%2Fwallet%2Frequest.jwt%2Fabc",
      clientToken: "client_token_123",
      expiresAt: "2026-04-21T10:10:00.000Z",
      deepLink:
        "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.test&request_uri=https%3A%2F%2Feudi-verifier.authbound.test%2Fwallet%2Frequest.jwt%2Fabc",
    });
    expect(pendingCookie).toContain("__authbound_pending=");

    const sessionResponse = await app.request(
      "http://app.example.com/session",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: pendingCookie?.split(";")[0] ?? "",
          origin: "http://app.example.com",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        }),
      }
    );

    expect(sessionResponse.status).toBe(200);
    expect(await sessionResponse.json()).toEqual({
      isVerified: true,
      verificationId: "vrf_test123",
      status: "verified",
    });
    expect(sessionResponse.headers.get("set-cookie")).toContain("__authbound=");
    expect(sessionResponse.headers.get("set-cookie")).toContain(
      "__authbound_pending=;"
    );
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Authbound-Key": config.apiKey,
        }),
      })
    );
  });

  it("keeps verifications and sessions to allowedPolicies", async () => {
    expect(() =>
      createAuthboundApp({ ...config, allowedPolicies: "" })
    ).toThrow("allowedPolicies must not be empty");

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          object: "verification",
          id: "vrf_test123",
          status: "awaiting_user",
          policy_id: "pol_age_v1",
          env_mode: "test",
          created_at: "2026-04-21T10:00:00.000Z",
          client_token: "client_token_123",
          client_action: {
            kind: "link",
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2F123",
            expires_at: "2026-04-21T10:10:00.000Z",
          },
          expires_at: "2026-04-21T10:10:00.000Z",
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          verification_id: "vrf_test123",
          status: "verified",
          result_token: resultTokenFor("pol_other_v1"),
          claims_status: "none",
        })
      );
    vi.stubGlobal("fetch", fetchMock);
    const app = createAuthboundApp({
      ...config,
      allowedPolicies: "pol_age_v1",
    });
    const create = (policyId: string) =>
      app.request("http://app.example.com/verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ policyId, customerUserRef: "user_123" }),
      });

    const refused = await create("pol_other_v1");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: "Requested policy is not allowed",
      code: "POLICY_NOT_ALLOWED",
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // The API reports another policy than the one created: no session.
    const pendingCookie = (await create("pol_age_v1")).headers.get(
      "set-cookie"
    );
    const response = await app.request("http://app.example.com/session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: pendingCookie?.split(";")[0] ?? "",
        origin: "http://app.example.com",
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({
        verificationId: "vrf_test123",
        clientToken: "client_token_123",
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Verification policy is not allowed",
      code: "POLICY_NOT_ALLOWED",
    });
    expect(response.headers.get("set-cookie") ?? "").not.toMatch(
      /(?:^|, )__authbound=/
    );
  });

  it("records the verified policy in the session cookie", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          object: "verification",
          id: "vrf_test123",
          status: "awaiting_user",
          policy_id: "pol_age_v1",
          env_mode: "test",
          created_at: "2026-04-21T10:00:00.000Z",
          client_token: "client_token_123",
          client_action: {
            kind: "link",
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2F123",
            expires_at: "2026-04-21T10:10:00.000Z",
          },
          expires_at: "2026-04-21T10:10:00.000Z",
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          verification_id: "vrf_test123",
          status: "verified",
          result_token: resultTokenFor("pol_age_v1"),
          claims_status: "none",
        })
      );
    vi.stubGlobal("fetch", fetchMock);
    const app = createAuthboundApp(config);
    const createResponse = await app.request(
      "http://app.example.com/verification",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policyId: "pol_age_v1",
          customerUserRef: "user_123",
        }),
      }
    );
    const response = await app.request("http://app.example.com/session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: createResponse.headers.get("set-cookie")?.split(";")[0] ?? "",
        origin: "http://app.example.com",
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({
        verificationId: "vrf_test123",
        clientToken: "client_token_123",
      }),
    });

    expect(response.status).toBe(200);
    const session = await getVerificationFromToken(
      sessionCookieValue(response.headers.get("set-cookie") ?? ""),
      config.secret
    );
    expect(session).toMatchObject({ isVerified: true, policyId: "pol_age_v1" });
  });

  it("rejects framework-normalized forwarded https URLs unless proxy trust is enabled", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const app = createAuthboundApp(config);
    const response = await app.request("https://app.example.com/session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        host: "app.example.com",
        origin: "https://app.example.com",
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({
        verificationId: "vrf_test123",
        clientToken: "client_token_123",
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "CROSS_ORIGIN_FORBIDDEN",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts forwarded https URLs when proxy trust is enabled", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          object: "verification",
          id: "vrf_test123",
          status: "awaiting_user",
          policy_id: "pol_authbound_pension_v1",
          env_mode: "test",
          created_at: "2026-04-21T10:00:00.000Z",
          client_token: "client_token_123",
          client_action: {
            kind: "link",
            data: "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2F123",
            expires_at: "2026-04-21T10:10:00.000Z",
          },
          expires_at: "2026-04-21T10:10:00.000Z",
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          verification_id: "vrf_test123",
          status: "verified",
          result_token: "signed_result_token",
          claims_status: "none",
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const app = createAuthboundApp({ ...config, trustProxy: true });
    const createResponse = await app.request(
      "http://internal.example/verification",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          customerUserRef: "user_123",
        }),
      }
    );
    const pendingCookie = createResponse.headers.get("set-cookie");

    const response = await app.request("https://app.example.com/session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: pendingCookie?.split(";")[0] ?? "",
        host: "app.example.com",
        origin: "https://app.example.com",
        "sec-fetch-site": "same-origin",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({
        verificationId: "vrf_test123",
        clientToken: "client_token_123",
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      isVerified: true,
      verificationId: "vrf_test123",
    });
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Authbound-Key": config.apiKey,
        }),
      })
    );
  });

  it("acknowledges signed issuance.failed webhooks and passes them to onIssuanceFailed", async () => {
    const webhookSecret = "whsec_test_secret";
    const event = {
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
          failureCode: "sign_in_provider_unavailable",
          livemode: false,
        },
      },
    };
    const payload = JSON.stringify(event);
    const { signature } = generateWebhookSignature({
      payload,
      secret: webhookSecret,
    });
    const onWebhook = vi.fn();
    const onIssuanceFailed = vi.fn();
    const app = createAuthboundApp(
      { ...config, webhookSecret },
      { onWebhook, onIssuanceFailed }
    );

    const response = await app.request("https://app.example.com/callback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-authbound-signature": signature,
      },
      body: payload,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(onIssuanceFailed).toHaveBeenCalledWith(event);
    expect(onWebhook).not.toHaveBeenCalled();
  });

  it("acknowledges well-formed webhooks of unknown types without calling a callback", async () => {
    const webhookSecret = "whsec_test_secret";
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

    for (const testCase of cases) {
      const payload = JSON.stringify(testCase.body);
      const { signature } = generateWebhookSignature({
        payload,
        secret: testCase.secret,
      });
      const onWebhook = vi.fn();
      const onVerified = vi.fn();
      const onFailed = vi.fn();
      const onIssuanceFailed = vi.fn();
      const app = createAuthboundApp(
        { ...config, webhookSecret },
        { onWebhook, onVerified, onFailed, onIssuanceFailed }
      );

      const response = await app.request("https://app.example.com/callback", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-authbound-signature": signature,
        },
        body: payload,
      });

      expect(response.status, testCase.name).toBe(testCase.status);
      if (testCase.status === 200) {
        expect(await response.json()).toEqual({ received: true });
      }
      for (const callback of [
        onWebhook,
        onVerified,
        onFailed,
        onIssuanceFailed,
      ]) {
        expect(callback, testCase.name).not.toHaveBeenCalled();
      }
    }
  });
});
