import { afterEach, describe, expect, it, vi } from "vitest";

import { createAuthboundHandlers } from "../handlers";

/** What the README's route passes when no variable is set. */
const withoutSettings = {
  apiKey: undefined,
  apiUrl: undefined,
  publishableKey: undefined,
  secret: undefined,
  allowedPolicies: [undefined],
  routes: { protected: [], verify: "/verify", callback: "/callback" },
} as never;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createAuthboundHandlers without settings", () => {
  it("lets next build load the route, and still refuses to handle a request", async () => {
    vi.stubEnv("NEXT_PHASE", "phase-production-build");

    const { GET, POST, DELETE } = createAuthboundHandlers(withoutSettings);

    const request = new Request("https://shop.test/api/authbound/status");
    for (const handler of [GET, POST, DELETE]) {
      await expect(handler(request)).rejects.toThrow(/apiKey/);
    }
  });

  it("fails at once when the server loads the route", () => {
    vi.stubEnv("NEXT_PHASE", "phase-production-server");

    expect(() => createAuthboundHandlers(withoutSettings)).toThrow(/apiKey/);
  });
});
