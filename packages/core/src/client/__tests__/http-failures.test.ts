import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveConfig } from "../config";
import {
  createHttpClient,
  createSessionClient,
  createVerificationClient,
} from "../http";

const config = resolveConfig({
  publishableKey: "pk_test_public123" as never,
  gatewayUrl: "https://api.authbound.test",
  timeout: 20,
});

const create = () =>
  createVerificationClient(config).createVerification({
    policyId: "pol_age_v1",
  });
const finish = () =>
  createSessionClient(config).finalizeVerification({
    verificationId: "vrf_1",
    clientToken: "client_token_1",
  });

/** Like the network: aborting the request also breaks the body being read. */
function stubAnswerThatStopsHalfway() {
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"half":'));
        init.signal?.addEventListener("abort", () =>
          controller.error(init.signal?.reason)
        );
      },
    });
    return Promise.resolve(
      new Response(body, { headers: { "Content-Type": "application/json" } })
    );
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser requests that go wrong", () => {
  it("end at the time limit when the answer stops halfway", async () => {
    stubAnswerThatStopsHalfway();
    const tooLong = {
      message: "The server took too long to answer. Please try again.",
      retryable: true,
    };

    await expect(
      createHttpClient(config).get("/v1/status")
    ).rejects.toMatchObject({ message: "Request timed out", retryable: true });
    await expect(create()).rejects.toMatchObject(tooLong);
    await expect(finish()).rejects.toMatchObject(tooLong);
  }, 2000);

  it.each([
    200, 404,
  ])("name the missing route when the app answers %i with a page", async (status) => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("<title>My shop</title>", { status }))
    );

    await expect(create()).rejects.toMatchObject({
      message: "No Authbound route answers at /api/authbound/verification.",
      retryable: false,
    });
    await expect(finish()).rejects.toMatchObject({
      message: "No Authbound route answers at /api/authbound/session.",
      retryable: false,
    });
  });

  it("keep the meaning of a 503 page from a proxy", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("<h1>Busy</h1>", { status: 503 }))
    );

    await expect(finish()).rejects.toMatchObject({
      code: "gateway_unavailable",
      retryable: true,
    });
  });
});
