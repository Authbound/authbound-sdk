import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "@authbound/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createVerificationRoute, createWebhookRoute } from "../server";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the log of the single-purpose routes without debug", () => {
  it("leaves a trace when the app's own webhook callback throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await createWebhookRoute({
      unsafeSkipWebhookSignatureVerification: true,
      onVerified: () => {
        throw new TypeError("order.markPaid is not a function");
      },
    })(
      new Request("https://shop.test/api/authbound/webhook", {
        method: "POST",
        body: JSON.stringify({
          id: "evt_123",
          object: "event",
          api_version: AUTHBOUND_API_VERSION,
          contract_revision: AUTHBOUND_CONTRACT_REVISION,
          created: 1_798_761_600,
          livemode: false,
          type: "verification.completed",
          data: {
            object: {
              id: "vrf_test123",
              object: "verification",
              status: "verified",
            },
          },
        }),
      }) as never
    );

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("markPaid");
    expect(log).toHaveBeenCalledWith("[Authbound] Webhook error:", {
      callback: "onVerified",
      name: "TypeError",
      message: "order.markPaid is not a function",
    });
  });

  it("says what the API refused, and passes the request ID on", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        Response.json(
          {
            object: "error",
            code: "invalid_token",
            message: "The key is not valid here.",
            request_id: "req_123",
          },
          { status: 401 }
        )
      )
    );
    const response = await createVerificationRoute({
      gatewayUrl: "https://api.authbound.test",
      publishableKey: "pk_test_configured",
      secret: "sk_test_configured",
      sessionMode: "manual",
    } as never)(
      new Request("https://shop.test/api/authbound/verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ policyId: "pol_age_v1" }),
      }) as never
    );

    expect(await response.json()).toMatchObject({
      code: "invalid_token",
      requestId: "req_123",
    });
    expect(log).toHaveBeenCalledWith(
      "[Authbound] API error:",
      expect.objectContaining({ code: "invalid_token", requestId: "req_123" })
    );
  });
});
