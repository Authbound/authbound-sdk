import { createToken } from "@authbound/server";
import { createApp, toWebHandler } from "h3";
import { describe, expect, it, vi } from "vitest";

const sessionSecret = "session-secret-at-least-32-characters";

vi.mock("nitropack/runtime", () => ({
  useRuntimeConfig: () => ({
    authbound: { sessionSecret, cookieName: "__authbound" },
    public: { authbound: {} },
  }),
}));

import statusHandler from "../runtime/server/api/status";

const ask = toWebHandler(createApp().use(statusHandler));

async function status(cookie?: string) {
  const response = await ask(
    new Request("https://app.example.com/api/authbound/status", {
      headers: cookie ? { cookie } : {},
    })
  );
  return { response, body: await response.json() };
}

function token(secret: string) {
  return createToken({
    secret,
    userRef: "user_123",
    verificationId: "vrf_123",
    status: "VERIFIED",
    assuranceLevel: "SUBSTANTIAL",
    policyId: "pol_age_v1",
    expiresIn: 600,
  });
}

describe("Nuxt session status route", () => {
  it("names the session of this browser, and is never cached", async () => {
    const { response, body } = await status(
      `__authbound=${await token(sessionSecret)}`
    );

    expect(body).toMatchObject({
      isVerified: true,
      verification: { verificationId: "vrf_123", policyId: "pol_age_v1" },
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("knows no session without a cookie or with a foreign one", async () => {
    const none = { isVerified: false, verification: null };

    expect((await status()).body).toEqual(none);
    expect(
      (await status(`__authbound=${await token("another-secret-".repeat(3))}`))
        .body
    ).toEqual(none);
  });
});
