import { type IncomingHttpHeaders, request, type Server } from "node:http";
import express, { type Request } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getVerificationFromToken } from "../../core/jwt";
import type { AuthboundConfig } from "../../core/types";
import { generateWebhookSignature } from "../../core/webhooks";
import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "../../generated/api-contract";
import { createAuthboundRouter } from "../handlers";

const config: AuthboundConfig = {
  apiKey: `sk_test_${"x".repeat(32)}`,
  publishableKey: `pk_test_${"x".repeat(32)}`,
  secret: "session-secret-at-least-32-characters",
  apiUrl: "https://api.authbound.test",
  webhookSecret: "whsec_test_secret",
  routes: {
    protected: [],
    verify: "/verify",
    callback: "/api/authbound/callback",
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function listen(app: express.Express): Promise<Server> {
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve(server));
  });
}

function requestJson(
  url: string,
  options: {
    method: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): Promise<{
  statusCode: number;
  headers: IncomingHttpHeaders;
  body: unknown;
}> {
  return new Promise((resolve, reject) => {
    const body =
      options.body === undefined ? undefined : JSON.stringify(options.body);
    const req = request(
      url,
      {
        method: options.method,
        headers: {
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const rawBody = Buffer.concat(chunks).toString("utf8");
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: rawBody ? JSON.parse(rawBody) : null,
          });
        });
      }
    );
    req.on("error", reject);
    if (body) {
      req.write(body);
    }
    req.end();
  });
}

function getSetCookie(headers: IncomingHttpHeaders): string {
  const value = headers["set-cookie"];
  if (Array.isArray(value)) {
    return value.join(", ");
  }
  return value ?? "";
}

/** A result token naming `policyId`; the session route reads it without verifying it. */
function resultTokenFor(policyId: string): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "ES256" })}.${encode({ sub: "vrf_test123", status: "verified", policy_id: policyId })}.signature`;
}

describe("Express Authbound router contract", () => {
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

    const app = express();
    app.use(express.json());
    app.use(
      "/api/authbound",
      createAuthboundRouter(config, {
        providerOptions: {
          eudi: {
            responseMode: "direct_post.jwt",
            profile: "haip",
            jarMode: "by_reference",
            requestUriMethod: "get",
          },
        },
      })
    );
    const server = await listen(app);
    const address = server.address();
    if (!(address && typeof address === "object")) {
      throw new Error("Expected Express to listen on an ephemeral port");
    }

    try {
      const response = await requestJson(
        `http://127.0.0.1:${address.port}/api/authbound/verification`,
        {
          method: "POST",
          body: {
            policyId: "pol_authbound_pension_v1",
            provider: "eudi",
            providerOptions: { eudi: { profile: "openid4vp" } },
          },
        }
      );

      expect(response.statusCode).toBe(200);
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
    } finally {
      server.close();
    }
  });

  it("binds session finalization to the pending verification cookie", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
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
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            verification_id: "vrf_test123",
            status: "verified",
            result_token: "signed_result_token",
            claims_status: "none",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const app = express();
    app.use(express.json());
    app.use("/api/authbound", createAuthboundRouter(config));

    const server = await listen(app);
    const address = server.address();
    if (!(address && typeof address === "object")) {
      throw new Error("Expected Express to listen on an ephemeral port");
    }
    const origin = `http://127.0.0.1:${address.port}`;

    try {
      const createResponse = await requestJson(
        `${origin}/api/authbound/verification`,
        {
          method: "POST",
          body: {
            policyId: "pol_authbound_pension_v1",
            customerUserRef: "user_123",
          },
        }
      );
      const pendingCookie = getSetCookie(createResponse.headers);

      expect(createResponse.statusCode).toBe(200);
      expect(createResponse.body).toEqual({
        verificationId: "vrf_test123",
        authorizationRequestUrl:
          "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.test&request_uri=https%3A%2F%2Feudi-verifier.authbound.test%2Fwallet%2Frequest.jwt%2Fabc",
        clientToken: "client_token_123",
        expiresAt: "2026-04-21T10:10:00.000Z",
        deepLink:
          "eudi-openid4vp://?client_id=https%3A%2F%2Feudi-verifier.authbound.test&request_uri=https%3A%2F%2Feudi-verifier.authbound.test%2Fwallet%2Frequest.jwt%2Fabc",
      });
      expect(pendingCookie).toContain("__authbound_pending=");

      const sessionResponse = await requestJson(
        `${origin}/api/authbound/session`,
        {
          method: "POST",
          headers: {
            cookie: pendingCookie.split(";")[0] ?? "",
            origin,
            "sec-fetch-site": "same-origin",
          },
          body: {
            verificationId: "vrf_test123",
            clientToken: "client_token_123",
          },
        }
      );

      expect(sessionResponse.statusCode).toBe(200);
      expect(sessionResponse.body).toEqual({
        isVerified: true,
        verificationId: "vrf_test123",
        status: "verified",
      });
      const sessionCookie = getSetCookie(sessionResponse.headers);
      expect(sessionCookie).toContain("__authbound=");
      expect(sessionCookie).toContain("__authbound_pending=;");
      expect(fetchMock.mock.calls[1]?.[1]).toEqual(
        expect.objectContaining({
          headers: expect.objectContaining({
            "X-Authbound-Key": config.apiKey,
          }),
        })
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });

  it("keeps verifications and sessions to allowedPolicies", async () => {
    expect(() =>
      createAuthboundRouter({ ...config, allowedPolicies: [""] })
    ).toThrow("allowedPolicies must not contain an empty ID");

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

    const app = express();
    app.use(express.json());
    app.use(
      "/api/authbound",
      createAuthboundRouter({
        ...config,
        allowedPolicies: ["pol_kyc_v1", "pol_age_v1"],
      })
    );
    const server = await listen(app);
    const address = server.address();
    if (!(address && typeof address === "object")) {
      throw new Error("Expected Express to listen on an ephemeral port");
    }
    const origin = `http://127.0.0.1:${address.port}`;
    const create = (policyId: string) =>
      requestJson(`${origin}/api/authbound/verification`, {
        method: "POST",
        body: { policyId, customerUserRef: "user_123" },
      });

    try {
      const refused = await create("pol_other_v1");
      expect(refused.statusCode).toBe(403);
      expect(refused.body).toEqual({
        error: "Requested policy is not allowed",
        code: "POLICY_NOT_ALLOWED",
      });
      expect(fetchMock).not.toHaveBeenCalled();

      const pendingCookie = getSetCookie((await create("pol_age_v1")).headers);
      const sessionResponse = await requestJson(
        `${origin}/api/authbound/session`,
        {
          method: "POST",
          headers: {
            cookie: pendingCookie.split(";")[0] ?? "",
            origin,
            "sec-fetch-site": "same-origin",
          },
          body: {
            verificationId: "vrf_test123",
            clientToken: "client_token_123",
          },
        }
      );

      expect(sessionResponse.statusCode).toBe(200);
      const sessionCookie =
        /(?:^|, )__authbound=([^;]+)/.exec(
          getSetCookie(sessionResponse.headers)
        )?.[1] ?? "";
      expect(
        await getVerificationFromToken(sessionCookie, config.secret)
      ).toMatchObject({ isVerified: true, policyId: "pol_age_v1" });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it("does not inherit Express global proxy trust unless SDK proxy trust is enabled", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const app = express();
    app.set("trust proxy", true);
    app.use(express.json());
    app.use("/api/authbound", createAuthboundRouter(config));

    const server = await listen(app);
    const address = server.address();
    if (!(address && typeof address === "object")) {
      throw new Error("Expected Express to listen on an ephemeral port");
    }
    const origin = `https://127.0.0.1:${address.port}`;

    try {
      const response = await requestJson(
        `${origin.replace("https", "http")}/api/authbound/session`,
        {
          method: "POST",
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "x-forwarded-proto": "https",
          },
          body: {
            verificationId: "vrf_test123",
            clientToken: "client_token_123",
          },
        }
      );

      expect(response.statusCode).toBe(403);
      expect(response.body).toMatchObject({
        code: "CROSS_ORIGIN_FORBIDDEN",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });

  it("accepts forwarded origins when SDK proxy trust is enabled", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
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
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            verification_id: "vrf_test123",
            status: "verified",
            result_token: "signed_result_token",
            claims_status: "none",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const app = express();
    app.use(express.json());
    app.use(
      "/api/authbound",
      createAuthboundRouter({
        ...config,
        trustProxy: true,
      })
    );

    const server = await listen(app);
    const address = server.address();
    if (!(address && typeof address === "object")) {
      throw new Error("Expected Express to listen on an ephemeral port");
    }
    const publicHost = `127.0.0.1:${address.port}`;
    const publicOrigin = `https://${publicHost}`;
    const internalOrigin = `http://${publicHost}`;

    try {
      const createResponse = await requestJson(
        `${internalOrigin}/api/authbound/verification`,
        {
          method: "POST",
          body: {
            policyId: "pol_authbound_pension_v1",
            customerUserRef: "user_123",
          },
        }
      );
      const pendingCookie = getSetCookie(createResponse.headers);

      const sessionResponse = await requestJson(
        `${internalOrigin}/api/authbound/session`,
        {
          method: "POST",
          headers: {
            cookie: pendingCookie.split(";")[0] ?? "",
            origin: publicOrigin,
            "sec-fetch-site": "same-origin",
            "x-forwarded-host": publicHost,
            "x-forwarded-proto": "https",
          },
          body: {
            verificationId: "vrf_test123",
            clientToken: "client_token_123",
          },
        }
      );

      expect(sessionResponse.statusCode).toBe(200);
      expect(fetchMock.mock.calls[1]?.[1]).toEqual(
        expect.objectContaining({
          headers: expect.objectContaining({
            "X-Authbound-Key": config.apiKey,
          }),
        })
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });

  it("accepts signed webhooks with the documented express.json raw-body capture", async () => {
    const onWebhook = vi.fn();
    const app = express();
    app.use(
      express.json({
        verify: (req: Request & { rawBody?: Buffer }, _res, buf) => {
          req.rawBody = Buffer.from(buf);
        },
      })
    );
    app.use("/api/authbound", createAuthboundRouter(config, { onWebhook }));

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
    const webhookSecret = config.webhookSecret;
    if (!webhookSecret) {
      throw new Error("Expected webhook secret in test config");
    }
    const { signature } = generateWebhookSignature({
      payload,
      secret: webhookSecret,
    });

    const server = await listen(app);
    const address = server.address();
    if (!(address && typeof address === "object")) {
      throw new Error("Expected Express to listen on an ephemeral port");
    }

    try {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/authbound/callback`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-authbound-signature": signature,
          },
          body: payload,
        }
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ received: true });
      expect(onWebhook).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });

  it("acknowledges signed issuance.failed webhooks and passes them to onIssuanceFailed", async () => {
    const onWebhook = vi.fn();
    const onIssuanceFailed = vi.fn();
    const app = express();
    app.use(
      express.json({
        verify: (req: Request & { rawBody?: Buffer }, _res, buf) => {
          req.rawBody = Buffer.from(buf);
        },
      })
    );
    app.use(
      "/api/authbound",
      createAuthboundRouter(config, { onWebhook, onIssuanceFailed })
    );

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
          failureCode: null,
          livemode: false,
        },
      },
    };
    const payload = JSON.stringify(event);
    const { signature } = generateWebhookSignature({
      payload,
      secret: config.webhookSecret ?? "",
    });

    const server = await listen(app);
    const address = server.address();
    if (!(address && typeof address === "object")) {
      throw new Error("Expected Express to listen on an ephemeral port");
    }

    try {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/authbound/callback`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-authbound-signature": signature,
          },
          body: payload,
        }
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ received: true });
      expect(onIssuanceFailed).toHaveBeenCalledWith(event);
      expect(onWebhook).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });

  it("accepts parsed JSON webhooks when signature verification is explicitly skipped", async () => {
    const onWebhook = vi.fn();
    const app = express();
    app.use(express.json());
    app.use(
      "/api/authbound",
      createAuthboundRouter(
        {
          ...config,
          webhookSecret: undefined,
          unsafeSkipWebhookSignatureVerification: true,
        },
        { onWebhook }
      )
    );

    const payload = {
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
    };

    const server = await listen(app);
    const address = server.address();
    if (!(address && typeof address === "object")) {
      throw new Error("Expected Express to listen on an ephemeral port");
    }

    try {
      const response = await requestJson(
        `http://127.0.0.1:${address.port}/api/authbound/callback`,
        {
          method: "POST",
          body: payload,
        }
      );

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ received: true });
      expect(onWebhook).toHaveBeenCalledTimes(1);
      expect(onWebhook).toHaveBeenCalledWith(payload);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });

  it("acknowledges well-formed webhooks of unknown types without calling a callback", async () => {
    const webhookSecret = config.webhookSecret ?? "";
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

    const onWebhook = vi.fn();
    const onVerified = vi.fn();
    const onFailed = vi.fn();
    const onIssuanceFailed = vi.fn();
    const app = express();
    app.use(
      express.json({
        verify: (req: Request & { rawBody?: Buffer }, _res, buf) => {
          req.rawBody = Buffer.from(buf);
        },
      })
    );
    app.use(
      "/api/authbound",
      createAuthboundRouter(config, {
        onWebhook,
        onVerified,
        onFailed,
        onIssuanceFailed,
      })
    );

    const server = await listen(app);
    const address = server.address();
    if (!(address && typeof address === "object")) {
      throw new Error("Expected Express to listen on an ephemeral port");
    }

    try {
      for (const testCase of cases) {
        const payload = JSON.stringify(testCase.body);
        const { signature } = generateWebhookSignature({
          payload,
          secret: testCase.secret,
        });

        const response = await fetch(
          `http://127.0.0.1:${address.port}/api/authbound/callback`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-authbound-signature": signature,
            },
            body: payload,
          }
        );

        expect(response.status, testCase.name).toBe(testCase.status);
        if (testCase.status === 200) {
          expect(await response.json()).toEqual({ received: true });
        }
      }
      for (const callback of [
        onWebhook,
        onVerified,
        onFailed,
        onIssuanceFailed,
      ]) {
        expect(callback).not.toHaveBeenCalled();
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });
});
