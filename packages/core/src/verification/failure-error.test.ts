import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../client/factory";
import { createBrowserVerificationFlow } from "./browser-flow";

const failed = { status: "failed", failure_code: "user_declined" };

/** The app's route, then the status stream and the status poll of the API. */
function stubNetwork(stream: () => Response) {
  vi.stubGlobal("fetch", (input: string | URL) => {
    const url = String(input);
    if (url.includes("/events")) {
      return Promise.resolve(stream());
    }
    return Promise.resolve(
      Response.json(
        url.includes("/status")
          ? failed
          : {
              verificationId: "vrf_test123",
              authorizationRequestUrl: "openid4vp://authorize?request_uri=x",
              clientToken: "client_token_123",
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            }
      )
    );
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a verification that failed", () => {
  it.each([
    [
      "the status stream",
      () =>
        new Response(`event: status\ndata: ${JSON.stringify(failed)}\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        }),
    ],
    ["polling", () => new Response(null, { status: 404 })],
  ])("tells the page why, over %s", async (_, stream) => {
    stubNetwork(stream);
    const flow = createBrowserVerificationFlow({
      client: createClient({
        publishableKey: "pk_test_public123" as never,
        policyId: "pol_age_v1" as never,
        gatewayUrl: "https://api.authbound.test",
        sessionMode: "manual",
      }),
    });

    await flow.start();
    await vi.waitFor(() => expect(flow.getState().status).toBe("failed"));

    expect(flow.getState().error).toMatchObject({
      code: "verification_invalid_state",
      message: expect.stringContaining("The wallet shared nothing."),
      details: { failureCode: "user_declined" },
    });
    flow.dispose();
  });
});
