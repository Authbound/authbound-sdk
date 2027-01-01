import type { AddressInfo } from "node:net";
import express from "express";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createAuthboundRouter } from "../express/handlers";
import { createAuthboundApp } from "../hono/handlers";
import { createAuthboundHandlers } from "../next/handlers";
import { createToken } from "./jwt";
import type { AuthboundConfig } from "./types";

const config: AuthboundConfig = {
  apiKey: `sk_test_${"x".repeat(32)}`,
  publishableKey: `pk_test_${"x".repeat(32)}`,
  secret: "session-secret-at-least-32-characters",
  apiUrl: "https://api.authbound.test",
  routes: { protected: [], verify: "/verify" },
};

interface Adapter {
  origin: () => string;
  handle: (request: Request) => Promise<Response>;
}

const realFetch = globalThis.fetch;
const next = createAuthboundHandlers(config);
const hono = createAuthboundApp(config);
const expressServer = express()
  .use(express.json(), createAuthboundRouter(config))
  .listen(0, "127.0.0.1");

const adapters: Record<string, Adapter> = {
  "Next.js": {
    origin: () => "https://app.example.com",
    handle: (request) => next[request.method as "POST" | "DELETE"](request),
  },
  Hono: {
    origin: () => "https://app.example.com",
    handle: async (request) => hono.fetch(request),
  },
  Express: {
    origin: () =>
      `http://127.0.0.1:${(expressServer.address() as AddressInfo).port}`,
    handle: (request) => realFetch(request),
  },
};

/** One browser: its tabs share the cookies, which it sends oldest first. */
function createBrowser({ origin, handle }: Adapter) {
  const cookies = new Map<string, string>();

  async function send(method: string, path: string, body?: unknown) {
    const response = await handle(
      new Request(`${origin()}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
          origin: origin(),
          "sec-fetch-site": "same-origin",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    );
    for (const line of response.headers.getSetCookie()) {
      const [, name = "", value] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (value) {
        cookies.set(name, value);
      } else {
        cookies.delete(name);
      }
    }
    return response;
  }

  return {
    cookies,
    async start(): Promise<string> {
      const response = await send("POST", "/verification", {
        policyId: "pol_authbound_pension_v1",
      });
      const body = (await response.json()) as { verificationId: string };
      return body.verificationId;
    },
    async finish(verificationId: string): Promise<number> {
      const response = await send("POST", "/session", {
        verificationId,
        clientToken: "client_token",
      });
      return response.status;
    },
    signOut: () => send("DELETE", "/"),
  };
}

function stubAuthboundApi(): void {
  let created = 0;
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const result = /\/verifications\/([^/]+)\/result$/.exec(`${input}`);
    if (result) {
      return Response.json({
        verification_id: result[1],
        status: "verified",
        result_token: "signed_result_token",
        claims_status: "none",
      });
    }
    created += 1;
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    return Response.json({
      object: "verification",
      id: `vrf_tab${created}`,
      status: "awaiting_user",
      policy_id: "pol_authbound_pension_v1",
      env_mode: "test",
      created_at: new Date().toISOString(),
      client_token: "client_token",
      client_action: {
        kind: "link",
        data: "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2F1",
        expires_at: expiresAt,
      },
      expires_at: expiresAt,
    });
  });
}

describe.each(
  Object.entries(adapters)
)("pending verifications with %s", (_name, adapter) => {
  beforeEach(stubAuthboundApi);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("finishes the verification of each tab", async () => {
    const browser = createBrowser(adapter);
    const first = await browser.start();
    const second = await browser.start();

    expect(await browser.finish(first)).toBe(200);
    expect(await browser.finish(first)).toBe(403);
    expect(await browser.finish(second)).toBe(200);
    expect([...browser.cookies.keys()]).toEqual(["__authbound"]);
  });

  it("forgets every open verification on sign-out", async () => {
    const browser = createBrowser(adapter);
    const first = await browser.start();
    const second = await browser.start();

    await browser.signOut();

    expect(await browser.finish(first)).toBe(403);
    expect(await browser.finish(second)).toBe(403);
  });

  it("keeps the newest five, so that the cookie header stays small", async () => {
    const browser = createBrowser(adapter);
    const started: string[] = [];
    for (let tab = 0; tab < 7; tab += 1) {
      started.push(await browser.start());
    }

    expect(browser.cookies.size).toBe(5);
    expect(await browser.finish(started[1] ?? "")).toBe(403);
    expect(await browser.finish(started[2] ?? "")).toBe(200);
    expect(await browser.finish(started[6] ?? "")).toBe(200);
  });

  it("finishes a verification that an earlier SDK version started", async () => {
    const browser = createBrowser(adapter);
    browser.cookies.set(
      "__authbound_pending",
      await createToken({
        secret: config.secret,
        userRef: "user_123",
        verificationId: "vrf_before_update",
        status: "PENDING",
        assuranceLevel: "NONE",
        expiresIn: 600,
      })
    );

    expect(await browser.finish("vrf_before_update")).toBe(200);
    expect([...browser.cookies.keys()]).toEqual(["__authbound"]);
  });
});

afterAll(() => {
  expressServer.close();
});
