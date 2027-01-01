import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
      expect.objectContaining({ code: "WEBHOOK_SECRET_MISSING" })
    );
  });
});
