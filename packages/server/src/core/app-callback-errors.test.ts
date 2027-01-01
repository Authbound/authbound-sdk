import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "../generated/api-contract";
import { AuthboundClientError } from "./client";
import {
  createVerificationHandlerKernel,
  finalizeSessionHandlerKernel,
  processWebhookHandlerKernel,
} from "./handler-kernel";

const log = vi.spyOn(console, "error");

beforeEach(() => {
  log.mockReset().mockImplementation(() => undefined);
});

const appError = new TypeError("orders.markPaid is not a function");
const fail = () => {
  throw appError;
};

function webhook(type: string, callbacks: object) {
  return processWebhookHandlerKernel({
    rawBody: JSON.stringify({
      id: "evt_123",
      object: "event",
      api_version: AUTHBOUND_API_VERSION,
      contract_revision: AUTHBOUND_CONTRACT_REVISION,
      created: 1_798_761_600,
      livemode: false,
      type,
      data: {
        object: {
          id: "vrf_test123",
          object: "verification",
          status: type.replace("verification.", ""),
        },
      },
    }),
    parsedBody: undefined,
    signature: null,
    config: { unsafeSkipWebhookSignatureVerification: true },
    ...callbacks,
  } as never);
}

function create(getUserRef: () => string, debug = false) {
  return createVerificationHandlerKernel({
    requestBody: { policyId: "pol_age_v1" },
    config: { debug },
    client: { verifications: { create: vi.fn() } },
    getUserRef,
  });
}

function finalize(getUserRef: () => string) {
  return finalizeSessionHandlerKernel({
    request: {
      url: "https://shop.test/api/authbound/session",
      headers: new Headers({
        origin: "https://shop.test",
        "sec-fetch-site": "same-origin",
      }),
    },
    requestBody: {
      verificationId: "vrf_test123",
      clientToken: "client_token_123",
    },
    pendingVerification: {
      status: "PENDING",
      verificationId: "vrf_test123",
      userRef: "user_1",
    } as never,
    config: {},
    client: { verifications: { getResult: vi.fn() } },
    getUserRef,
  });
}

describe("an error in a callback of the app", () => {
  it.each([
    ["onWebhook", () => webhook("verification.expired", { onWebhook: fail })],
    ["onFailed", () => webhook("verification.expired", { onFailed: fail })],
    [
      "validateWebhookSignature",
      () => webhook("verification.expired", { validateWebhookSignature: fail }),
    ],
    ["getUserRef", () => create(fail)],
    ["getUserRef", () => finalize(fail)],
  ])("is named in the log and not in the answer: %s", async (callback, run) => {
    const response = await run();

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      error: "An error occurred",
      code: "INTERNAL_ERROR",
    });
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      callback,
      name: "TypeError",
      message: "orders.markPaid is not a function",
    });
  });

  it.each([
    ["with debug", appError],
    [
      "when it looks like a wrong request",
      new z.ZodError([
        { code: "custom", path: ["employee"], message: "no such row" },
      ]),
    ],
  ])("stays out of the answer %s", async (_case, error) => {
    const response = await create(() => {
      throw error;
    }, true);

    expect(response).toEqual({
      status: 500,
      body: { error: "An error occurred", code: "INTERNAL_ERROR" },
    });
    expect(JSON.stringify(log.mock.calls)).toMatch(/markPaid|no such row/);
  });

  it.each([
    "refused: sk_live_abc123",
    "refused: Bearer abc123.def",
    "refused: postgres://shop:abc123@db.test:5432/orders",
    "refused: host=db.test password=abc123 user=shop",
  ])("keeps secrets out of the log: %s", async (message) => {
    await create(() => {
      throw new Error(message);
    });

    expect(JSON.stringify(log.mock.calls)).toContain("refused");
    expect(JSON.stringify(log.mock.calls)).not.toContain("abc123");
  });

  it("lets the app refuse a request with an error of the SDK", async () => {
    const response = await create(() => {
      throw new AuthboundClientError("Sign in first", "signed_out", 401);
    });

    expect(response).toMatchObject({
      status: 401,
      body: { error: "Sign in first", code: "signed_out" },
    });
  });
});
