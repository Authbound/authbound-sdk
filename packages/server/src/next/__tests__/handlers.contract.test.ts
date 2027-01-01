import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getVerificationFromToken } from "../../core/jwt";
import type { AuthboundConfig } from "../../core/types";
import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "../../generated/api-contract";
import { createAuthboundHandlers } from "../handlers";

const apiKey = `sk_test_${"x".repeat(32)}`;
const publishableKey = `pk_test_${"x".repeat(32)}`;
const secret = "session-secret-at-least-32-characters";

const config: AuthboundConfig = {
  apiKey,
  publishableKey,
  secret,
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

function signWebhook(payload: string, webhookSecret: string): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
  return `t=${timestamp},v1=${signature}`;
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

describe("createAuthboundHandlers browser verification contract", () => {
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

    const { POST } = createAuthboundHandlers(config, {
      providerOptions: {
        eudi: {
          responseMode: "direct_post.jwt",
          profile: "haip",
          jarMode: "by_reference",
          requestUriMethod: "get",
        },
      },
    });
    const response = await POST(
      new Request("https://app.example.com/api/authbound/verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          provider: "eudi",
          providerOptions: { eudi: { profile: "openid4vp" } },
        }),
      })
    );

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

  it("accepts camelCase create requests and returns the wallet QR action", async () => {
    const fetchMock = vi.fn(async () =>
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
    );
    vi.stubGlobal("fetch", fetchMock);

    const { POST } = createAuthboundHandlers(config);
    const response = await POST(
      new Request("https://app.example.com/api/authbound/verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          customerUserRef: "user_123",
          metadata: { flow: "age_gate" },
          provider: "eudi",
        }),
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      verificationId: "vrf_test123",
      authorizationRequestUrl:
        "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.test&request_uri=https%3A%2F%2Feudi-verifier.authbound.test%2Fwallet%2Frequest.jwt%2Fabc",
      clientToken: "client_token_123",
      expiresAt: "2026-04-21T10:10:00.000Z",
      deepLink:
        "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.test&request_uri=https%3A%2F%2Feudi-verifier.authbound.test%2Fwallet%2Frequest.jwt%2Fabc",
    });
    expect(response.headers.get("set-cookie")).toContain(
      "__authbound_pending_vrf_test123="
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.authbound.test/v1/verifications",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          policy_id: "pol_authbound_pension_v1",
          customer_user_ref: "user_123",
          metadata: { flow: "age_gate" },
          provider: "eudi",
        }),
      })
    );
  });

  it("finalizes a verified browser session and sets the session cookie", async () => {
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
          claims_status: "available",
          claims: { birthdate: "1990-05-15" },
          claims_salt: "claims_salt",
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const { POST } = createAuthboundHandlers(config);
    const createResponse = await POST(
      new Request("https://app.example.com/api/authbound/verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          customerUserRef: "user_123",
        }),
      })
    );
    const pendingCookie = createResponse.headers.get("set-cookie");

    expect(pendingCookie).toContain("__authbound_pending_vrf_test123=");

    const response = await POST(
      new Request("https://app.example.com/api/authbound/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: pendingCookie?.split(";")[0] ?? "",
          origin: "https://app.example.com",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        }),
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      isVerified: true,
      verificationId: "vrf_test123",
      status: "verified",
    });
    expect(response.headers.get("set-cookie")).toContain("__authbound=");
    expect(response.headers.get("set-cookie")).toContain(
      "__authbound_pending_vrf_test123=;"
    );
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Authbound-Key": apiKey,
        }),
      })
    );
  });

  it("finalizes a same-origin browser session behind a TLS-terminating proxy without proxy settings", async () => {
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

    const { POST } = createAuthboundHandlers(config);
    const createResponse = await POST(
      new Request("https://app.example.com/api/authbound/verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          customerUserRef: "user_123",
        }),
      })
    );
    const pendingCookie = createResponse.headers.get("set-cookie");

    // Next.js adds the X-Forwarded-* headers itself, so they are present even
    // when the proxy in front of it sends none.
    const sessionRequest = (fetchMetadata: Record<string, string>) =>
      new Request("https://app.example.com/api/authbound/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: pendingCookie?.split(";")[0] ?? "",
          host: "app.example.com",
          origin: "https://app.example.com",
          "x-forwarded-for": "203.0.113.10",
          "x-forwarded-host": "app.example.com",
          "x-forwarded-port": "443",
          "x-forwarded-proto": "https",
          ...fetchMetadata,
        },
        body: JSON.stringify({
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        }),
      });

    const withoutFetchMetadata = await POST(sessionRequest({}));
    expect(withoutFetchMetadata.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const response = await POST(
      sessionRequest({
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      isVerified: true,
      verificationId: "vrf_test123",
      status: "verified",
    });
    expect(response.headers.get("set-cookie")).toContain("__authbound=");
  });

  it("keeps verifications and sessions to allowedPolicies", async () => {
    expect(() =>
      createAuthboundHandlers({ ...config, allowedPolicies: [] })
    ).toThrow("allowedPolicies must name at least one policy");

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
    const { POST } = createAuthboundHandlers({
      ...config,
      allowedPolicies: ["pol_age_v1"],
    });
    const create = (policyId: string) =>
      POST(
        new Request("https://app.example.com/api/authbound/verification", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ policyId, customerUserRef: "user_123" }),
        })
      );

    const refused = await create("pol_other_v1");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: "Requested policy is not allowed",
      code: "POLICY_NOT_ALLOWED",
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const pendingCookie = (await create("pol_age_v1")).headers.get(
      "set-cookie"
    );
    const response = await POST(
      new Request("https://app.example.com/api/authbound/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: pendingCookie?.split(";")[0] ?? "",
          origin: "https://app.example.com",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        }),
      })
    );

    expect(response.status).toBe(200);
    const session = await getVerificationFromToken(
      sessionCookieValue(response.headers.get("set-cookie") ?? ""),
      secret
    );
    expect(session).toMatchObject({ isVerified: true, policyId: "pol_age_v1" });
  });

  it("accepts explicit allowed origins when the route runs behind an internal URL", async () => {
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

    const { POST } = createAuthboundHandlers({
      ...config,
      allowedOrigins: ["https://playground.authbound.io"],
    } as AuthboundConfig);
    const createResponse = await POST(
      new Request("http://internal:3000/api/authbound/verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          customerUserRef: "user_123",
        }),
      })
    );
    const pendingCookie = createResponse.headers.get("set-cookie");

    const response = await POST(
      new Request("http://internal:3000/api/authbound/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: pendingCookie?.split(";")[0] ?? "",
          origin: "https://playground.authbound.io",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        }),
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      isVerified: true,
      verificationId: "vrf_test123",
    });
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Authbound-Key": apiKey,
        }),
      })
    );
  });

  it("rejects session finalization without the pending verification cookie", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: "verification_status",
        id: "vrf_test123",
        status: "verified",
        result: { verified: true },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const { POST } = createAuthboundHandlers(config);
    const response = await POST(
      new Request("https://app.example.com/api/authbound/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://app.example.com",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        }),
      })
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "VERIFICATION_BINDING_REQUIRED",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects cross-origin session finalization before checking gateway result", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: "verification_status",
        id: "vrf_test123",
        status: "verified",
        result: { verified: true },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const { POST } = createAuthboundHandlers(config);
    const response = await POST(
      new Request("https://app.example.com/api/authbound/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        }),
      })
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "CROSS_ORIGIN_FORBIDDEN",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects session finalization when the signed result is not verified", async () => {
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
          status: "failed",
          result_token: "signed_result_token",
          claims_status: "none",
          failure_code: "policy_not_satisfied",
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const { POST } = createAuthboundHandlers(config);
    const createResponse = await POST(
      new Request("https://app.example.com/api/authbound/verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          policyId: "pol_authbound_pension_v1",
          customerUserRef: "user_123",
        }),
      })
    );
    const pendingCookie = createResponse.headers.get("set-cookie");

    const response = await POST(
      new Request("https://app.example.com/api/authbound/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: pendingCookie?.split(";")[0] ?? "",
          origin: "https://app.example.com",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          verificationId: "vrf_test123",
          clientToken: "client_token_123",
        }),
      })
    );

    expect(response.status).toBe(409);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("fails closed when webhook secret verification is not configured", async () => {
    const { POST } = createAuthboundHandlers(config);

    const response = await POST(
      new Request("https://app.example.com/api/authbound/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "evt_123", object: "event" }),
      })
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      code: "WEBHOOK_SECRET_MISSING",
    });
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("processes signed webhooks without setting browser cookies", async () => {
    const webhookSecret = "whsec_test_secret";
    const payload = JSON.stringify({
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
          customer_user_ref: "user_123",
        },
      },
    });
    const onWebhook = vi.fn();
    const { POST } = createAuthboundHandlers(
      {
        ...config,
        webhookSecret,
      },
      { onWebhook }
    );

    const response = await POST(
      new Request("https://app.example.com/api/authbound/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-authbound-signature": signWebhook(payload, webhookSecret),
        },
        body: payload,
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(onWebhook).toHaveBeenCalledTimes(1);
    expect(response.headers.get("set-cookie")).toBeNull();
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
          failureCode: "user_declined",
          livemode: false,
        },
      },
    };
    const payload = JSON.stringify(event);
    const onWebhook = vi.fn();
    const onFailed = vi.fn();
    const onIssuanceFailed = vi.fn();
    const { POST } = createAuthboundHandlers(
      {
        ...config,
        webhookSecret,
      },
      { onWebhook, onFailed, onIssuanceFailed }
    );

    const response = await POST(
      new Request("https://app.example.com/api/authbound/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-authbound-signature": signWebhook(payload, webhookSecret),
        },
        body: payload,
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(onIssuanceFailed).toHaveBeenCalledWith(event);
    expect(onWebhook).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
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
      const onWebhook = vi.fn();
      const onVerified = vi.fn();
      const onFailed = vi.fn();
      const onIssuanceFailed = vi.fn();
      const { POST } = createAuthboundHandlers(
        { ...config, webhookSecret },
        { onWebhook, onVerified, onFailed, onIssuanceFailed }
      );

      const response = await POST(
        new Request("https://app.example.com/api/authbound/webhook", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-authbound-signature": signWebhook(payload, testCase.secret),
          },
          body: payload,
        })
      );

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
