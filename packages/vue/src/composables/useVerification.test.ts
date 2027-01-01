// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, onMounted, ref } from "vue";
import { DeepLinkButton } from "../components/DeepLinkButton";
import { VerificationWall } from "../components/VerificationWall";
import { AuthboundPlugin } from "../plugin";
import { useVerification } from "./useVerification";

function createSseStream(payload: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream({
    start(controller) {
      if (payload) {
        controller.enqueue(encoder.encode(payload));
      }
    },
  });
}

async function waitForExpectation(assertion: () => void): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await nextTick();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  throw lastError;
}

const RequestBlobDeepLink = defineComponent({
  name: "RequestBlobDeepLink",

  setup() {
    const verification = useVerification();
    const didStart = ref(false);

    onMounted(() => {
      if (didStart.value) {
        return;
      }
      didStart.value = true;
      verification.startVerification();
    });

    return () => {
      const walletHandoffKind = verification.walletHandoffKind.value;

      return h("div", [
        h(
          "span",
          { "data-testid": "wallet-handoff-kind" },
          walletHandoffKind ?? "missing"
        ),
        verification.authorizationRequestUrl.value
          ? h(
              DeepLinkButton,
              {
                authorizationRequestUrl:
                  verification.authorizationRequestUrl.value,
                deepLink: verification.deepLink.value ?? undefined,
                showOnDesktop: true,
                walletHandoffKind: walletHandoffKind ?? undefined,
              },
              { default: () => "Open in Wallet" }
            )
          : null,
      ]);
    };
  },
});

const EudiProviderOptionsVerification = defineComponent({
  name: "EudiProviderOptionsVerification",

  setup() {
    const verification = useVerification({
      provider: "eudi",
    });
    const didStart = ref(false);

    onMounted(() => {
      if (didStart.value) {
        return;
      }
      didStart.value = true;
      verification.startVerification();
    });

    return () => h("div");
  },
});

describe("useVerification", () => {
  it("reports a failed start once, and never as an unhandled rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            { code: "rate_limited", error: "Busy" },
            { status: 429 }
          )
        )
      )
    );
    const onFailed = vi.fn();
    const errorHandler = vi.fn();
    const host = document.createElement("div");
    const app = createApp(VerificationWall, { onFailed });
    app.config.errorHandler = errorHandler;
    app.use(AuthboundPlugin, {
      publishableKey: "pk_test_1234567890" as never,
      policyId: "pol_age_over_18_authbound_v1" as never,
      gatewayUrl: "https://api.authbound.test",
      sessionMode: "manual",
    });
    app.mount(host);
    await waitForExpectation(() => expect(onFailed).toHaveBeenCalledTimes(1));

    host.querySelector("button")?.click();
    await waitForExpectation(() => expect(onFailed).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(unhandled).not.toHaveBeenCalled();
    expect(errorHandler).not.toHaveBeenCalled();
    process.off("unhandledRejection", unhandled);
    app.unmount();
    vi.unstubAllGlobals();
  });

  it("preserves request_blob handoff kind for custom deep-link UI", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/authbound/verification") {
        return new Response(
          JSON.stringify({
            verificationId: "vrf_request_blob123",
            authorizationRequestUrl: "eyJ0eXAiOiJvcGVuaWQ0dnAifQ",
            clientToken: "client_token_123",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            walletHandoffKind: "request_blob",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (
        url ===
        "https://api.authbound.test/v1/verifications/vrf_request_blob123/events/sse"
      ) {
        return new Response(createSseStream(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const host = document.createElement("div");
    const app = createApp(RequestBlobDeepLink);
    app.use(AuthboundPlugin, {
      gatewayUrl: "https://api.authbound.test",
      policyId: "pol_authbound_pension_v1" as never,
      publishableKey: "pk_test_public123",
      sessionMode: "manual",
    });
    app.mount(host);

    await waitForExpectation(() => {
      expect(
        host.querySelector('[data-testid="wallet-handoff-kind"]')?.textContent
      ).toBe("request_blob");
    });
    expect(host.querySelector("button")).toBeNull();

    app.unmount();
    vi.unstubAllGlobals();
  });

  it("disposes active status subscription on app unmount", async () => {
    let sseSignal: AbortSignal | undefined;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/authbound/verification") {
          return new Response(
            JSON.stringify({
              verificationId: "vrf_cleanup123",
              authorizationRequestUrl:
                "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2Fcleanup",
              clientToken: "client_token_123",
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (
          url ===
          "https://api.authbound.test/v1/verifications/vrf_cleanup123/events/sse"
        ) {
          sseSignal = init?.signal ?? undefined;
          return new Response(createSseStream(": connected\n\n"), {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }
    );
    vi.stubGlobal("fetch", fetchMock);

    const host = document.createElement("div");
    const app = createApp(RequestBlobDeepLink);
    app.use(AuthboundPlugin, {
      gatewayUrl: "https://api.authbound.test",
      policyId: "pol_authbound_pension_v1" as never,
      publishableKey: "pk_test_public123",
      sessionMode: "manual",
    });

    let mounted = false;
    try {
      app.mount(host);
      mounted = true;

      await waitForExpectation(() => {
        expect(sseSignal).toBeDefined();
        expect(sseSignal?.aborted).toBe(false);
      });

      app.unmount();
      mounted = false;

      await waitForExpectation(() => {
        expect(sseSignal?.aborted).toBe(true);
      });
    } finally {
      if (mounted) {
        app.unmount();
      }
      vi.unstubAllGlobals();
    }
  });

  it("does not forward browser provider options to the verification endpoint", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/authbound/verification") {
          return new Response(
            JSON.stringify({
              verificationId: "vrf_eudi_options123",
              authorizationRequestUrl:
                "openid4vp://authorize?request_uri=https%3A%2F%2Fapi.authbound.test%2Frequest%2F123",
              clientToken: "client_token_123",
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (
          url ===
          "https://api.authbound.test/v1/verifications/vrf_eudi_options123/events/sse"
        ) {
          return new Response(createSseStream(""), {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }
    );
    vi.stubGlobal("fetch", fetchMock);

    const host = document.createElement("div");
    const app = createApp(EudiProviderOptionsVerification);
    app.use(AuthboundPlugin, {
      gatewayUrl: "https://api.authbound.test",
      policyId: "pol_authbound_pension_v1" as never,
      publishableKey: "pk_test_public123",
      sessionMode: "manual",
    });
    app.mount(host);

    await waitForExpectation(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) => String(input) === "/api/authbound/verification"
        )
      ).toBe(true);
    });
    const verificationCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === "/api/authbound/verification"
    );
    const body = JSON.parse(String(verificationCall?.[1]?.body));

    expect(body).toMatchObject({
      provider: "eudi",
    });
    expect(body).not.toHaveProperty("providerOptions");
    await waitForExpectation(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input) ===
            "https://api.authbound.test/v1/verifications/vrf_eudi_options123/events/sse"
        )
      ).toBe(true);
    });

    app.unmount();
    vi.unstubAllGlobals();
  });
});
