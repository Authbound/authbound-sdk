import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../config";
import { createSessionClient, createVerificationClient } from "../http";

describe("the app's own endpoints", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const config = resolveConfig({
    publishableKey: "pk_test_public123" as never,
    gatewayUrl: "https://api.authbound.test",
    timeout: 10,
  });

  function stubFetchThatNeverAnswers() {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(init.signal?.reason)
            );
          })
      )
    );
  }

  it("says in plain words that creating a verification took too long", async () => {
    stubFetchThatNeverAnswers();

    await expect(
      createVerificationClient(config).createVerification({
        policyId: "pol_age_v1",
      })
    ).rejects.toMatchObject({
      code: "verification_create_failed",
      message: "The server took too long to answer. Please try again.",
    });
  });

  it("says in plain words that finishing the session took too long", async () => {
    stubFetchThatNeverAnswers();

    await expect(
      createSessionClient(config).finalizeVerification({
        verificationId: "vrf_1",
        clientToken: "client_token_1",
      })
    ).rejects.toMatchObject({
      code: "verification_invalid_state",
      message: "The server took too long to answer. Please try again.",
    });
  });

  it("keeps the message of any other failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch"))
    );

    await expect(
      createVerificationClient(config).createVerification({
        policyId: "pol_age_v1",
      })
    ).rejects.toMatchObject({ message: "Failed to fetch" });
  });
});
