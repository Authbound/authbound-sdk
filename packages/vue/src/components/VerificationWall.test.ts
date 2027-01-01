// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, ref } from "vue";

const DEEP_LINK =
  "openid4vp://authorize?request_uri=https%3A%2F%2Fexample.test";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";
const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";

vi.mock("../composables/useVerification", () => ({
  useVerification: () => ({
    status: ref("pending"),
    isVerified: ref(false),
    isFailed: ref(false),
    authorizationRequestUrl: ref(DEEP_LINK),
    deepLink: ref(DEEP_LINK),
    walletHandoffKind: ref("link"),
    error: ref(null),
    timeRemaining: ref(null),
    startVerification: vi.fn(),
    retry: vi.fn(),
  }),
}));

const { VerificationWall } = await import("./VerificationWall");

async function walletButton(
  userAgent: string,
  props: Record<string, unknown> = {}
): Promise<Element | null> {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  const host = document.createElement("div");
  const app = createApp(VerificationWall, props);
  app.mount(host);
  await nextTick();
  await nextTick();
  const button = host.querySelector("[data-authbound-deep-link]");
  app.unmount();
  return button;
}

describe("VerificationWall", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("offers to open the wallet on a phone", async () => {
    expect((await walletButton(IPHONE))?.textContent).toBe("Open Wallet");
  });

  it("shows only the QR code on a desktop", async () => {
    expect(await walletButton(DESKTOP)).toBeNull();
  });

  it("leaves the button out when showDeepLink is false", async () => {
    expect(await walletButton(IPHONE, { showDeepLink: false })).toBeNull();
  });
});
