// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref } from "vue";

vi.mock("../composables/useVerification", () => ({
  useVerification: () => ({
    status: ref("verified"),
    isVerified: ref(true),
    isFailed: ref(false),
    authorizationRequestUrl: ref(null),
    deepLink: ref(null),
    walletHandoffKind: ref(null),
    error: ref(null),
    timeRemaining: ref(null),
    startVerification: vi.fn(),
    retry: vi.fn(),
  }),
}));

const { VerificationWall } = await import("./VerificationWall");

async function textOf(slots: Record<string, () => unknown> = {}) {
  const host = document.createElement("div");
  const app = createApp({ render: () => h(VerificationWall, null, slots) });
  app.mount(host);
  await nextTick();
  const text = host.textContent ?? "";
  app.unmount();
  return text;
}

describe("VerificationWall after approval", () => {
  it("says the person is verified when it wraps no content", async () => {
    expect(await textOf()).toContain("Verified");
  });

  it("shows only the wrapped content when there is some", async () => {
    expect(await textOf({ default: () => h("p", "Members area") })).toBe(
      "Members area"
    );
  });
});
