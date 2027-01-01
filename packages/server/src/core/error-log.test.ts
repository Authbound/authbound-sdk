import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "../generated/api-contract";
import { AuthboundClientError } from "./client";
import {
  createVerificationHandlerKernel,
  processWebhookHandlerKernel,
} from "./handler-kernel";

const log = vi.spyOn(console, "error");

beforeEach(() => {
  log.mockReset().mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the server log without debug", () => {
  it("says what the API refused, and the request ID reaches both sides", async () => {
    const response = await createVerificationHandlerKernel({
      requestBody: { policyId: "pol_age_v1" },
      config: {},
      client: {
        verifications: {
          create: () => {
            throw new AuthboundClientError(
              "API key is not valid.",
              "invalid_api_key",
              401,
              undefined,
              { requestId: "req_123" }
            );
          },
        },
      },
    });

    expect(log).toHaveBeenCalledWith("[Authbound] Verification creation:", {
      name: "AuthboundClientError",
      message: "API key is not valid.",
      code: "invalid_api_key",
      statusCode: 401,
      requestId: "req_123",
    });
    expect(response.body).toEqual({
      error: "API key is not valid.",
      code: "invalid_api_key",
      requestId: "req_123",
    });
  });

  it("shows a mistake in the app's own webhook callback, not to the caller", async () => {
    const response = await processWebhookHandlerKernel({
      rawBody: JSON.stringify({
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
      parsedBody: undefined,
      signature: null,
      config: { unsafeSkipWebhookSignatureVerification: true },
      onVerified: () => {
        throw new TypeError("order.markPaid is not a function");
      },
    } as never);

    expect(log).toHaveBeenCalledWith("[Authbound] Webhook:", {
      name: "TypeError",
      message: "order.markPaid is not a function",
    });
    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain("markPaid");
  });

  it("names a missing webhook secret", async () => {
    vi.stubEnv("AUTHBOUND_WEBHOOK_SECRET", "");
    await processWebhookHandlerKernel({
      rawBody: "{}",
      parsedBody: undefined,
      signature: "t=1,v1=a",
      config: {},
    } as never);

    expect(log).toHaveBeenCalledWith(
      "[Authbound] Webhook:",
      expect.objectContaining({ message: "Webhook secret is required" })
    );
  });

  it("leaves out the extra fields of a database error", async () => {
    await createVerificationHandlerKernel({
      requestBody: { policyId: "pol_age_v1" },
      config: {},
      client: { verifications: { create: vi.fn() } },
      getUserRef: () => {
        throw Object.assign(new Error("duplicate key value"), {
          code: "23505",
          detail: "Key (email)=(person@example.test) already exists.",
        });
      },
    });

    expect(log).toHaveBeenCalledWith("[Authbound] Verification creation:", {
      name: "Error",
      message: "duplicate key value",
    });
  });

  it("still hides secrets", async () => {
    await createVerificationHandlerKernel({
      requestBody: { policyId: "pol_age_v1" },
      config: {},
      client: {
        verifications: {
          create: () => {
            throw new Error("Bad header: Bearer sk_test_abc123");
          },
        },
      },
    });

    expect(JSON.stringify(log.mock.calls)).toContain("Bad header");
    expect(JSON.stringify(log.mock.calls)).not.toContain("abc123");
  });
});
