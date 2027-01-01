import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthboundClientError } from "./client";
import { logError, redactSensitiveText, sanitizeError } from "./error-utils";

describe("error sanitization", () => {
  it.each([
    "haip-vci",
    "haip-vp",
    "haip",
  ])("redacts the entire %s URI in error text", (scheme) => {
    expect(
      redactSensitiveText(
        `Failed to open ${scheme}://wallet/session/abc123 during handoff`
      )
    ).toBe("Failed to open [redacted] during handoff");
  });

  it("redacts secret-bearing object keys from debug error causes", () => {
    const leakedClientToken = "debug_client_token_secret";
    const leakedOfferUri =
      "openid-credential-offer://issuer.example.test/offer?credential_offer_uri=https%3A%2F%2Fissuer.example.test%2Fsecret";
    const error = new Error("API request failed", {
      cause: {
        [`clientToken=${leakedClientToken}`]: "client token metadata",
        [leakedOfferUri]: "credential offer metadata",
        nested: {
          [`preAuthorizedCode=${leakedClientToken}`]: "offer metadata",
        },
      },
    });

    const serialized = JSON.stringify(sanitizeError(error, true));

    expect(serialized).not.toContain(leakedClientToken);
    expect(serialized).not.toContain(leakedOfferUri);
    expect(serialized).toContain("[redacted]");
  });

  it("redacts opaque values stored under sensitive debug keys", () => {
    const leakedClientToken = "alpha.12345";
    const leakedAuthorization = "beta.67890";
    const leakedApiKey = "gamma.54321";
    const error = new Error("API request failed", {
      cause: {
        clientToken: leakedClientToken,
        authorization: leakedAuthorization,
        nested: {
          apiKey: leakedApiKey,
        },
      },
    });

    const serialized = JSON.stringify(sanitizeError(error, true));

    expect(serialized).not.toContain(leakedClientToken);
    expect(serialized).not.toContain(leakedAuthorization);
    expect(serialized).not.toContain(leakedApiKey);
    expect(serialized).not.toContain("clientToken");
    expect(serialized).not.toContain("authorization");
    expect(serialized).not.toContain("apiKey");
    expect(serialized).toContain("[redacted]");
  });

  it("redacts opaque values stored under camelCase token debug keys", () => {
    const leakedAccessToken = "access.12345";
    const leakedRefreshToken = "refresh.67890";
    const leakedIdToken = "id.54321";
    const leakedAuthToken = "auth.09876";
    const error = new Error("API request failed", {
      cause: {
        accessToken: leakedAccessToken,
        refreshToken: leakedRefreshToken,
        nested: {
          idToken: leakedIdToken,
          authToken: leakedAuthToken,
        },
      },
    });

    const serialized = JSON.stringify(sanitizeError(error, true));

    expect(serialized).not.toContain(leakedAccessToken);
    expect(serialized).not.toContain(leakedRefreshToken);
    expect(serialized).not.toContain(leakedIdToken);
    expect(serialized).not.toContain(leakedAuthToken);
    expect(serialized).not.toContain("accessToken");
    expect(serialized).not.toContain("refreshToken");
    expect(serialized).not.toContain("idToken");
    expect(serialized).not.toContain("authToken");
    expect(serialized).toContain("[redacted]");
  });
});

describe("error logging", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function logged(error: unknown, debug: boolean): unknown {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // A second spy on the same method is the first one, with its earlier calls.
    log.mockClear();
    logError(error, "Verification creation", debug);
    return log.mock.calls[0]?.[1];
  }

  it.each([
    "invalid_policy",
    "verification_not_terminal",
    "invalid_token",
  ])("logs the API's own reason for %s", (code) => {
    const error = new AuthboundClientError(
      "The request was refused",
      code,
      400,
      undefined,
      { param: "policy_id", requestId: "req_123" }
    );
    const reason = {
      message: "The request was refused",
      code,
      statusCode: 400,
      param: "policy_id",
      requestId: "req_123",
    };

    expect(logged(error, false)).toEqual(reason);
    expect(logged(error, true)).toMatchObject(reason);
  });

  it("redacts secrets from the message of an API error", () => {
    const error = new AuthboundClientError("Refused sk_test_abc123", "denied");

    expect(JSON.stringify(logged(error, false))).not.toContain("abc123");
    expect(JSON.stringify(logged(error, true))).not.toContain("abc123");
  });

  it("keeps the message of any other error out of the log", () => {
    const error = Object.assign(new Error("row for Jane Doe"), { code: "X1" });

    expect(logged(error, false)).toEqual({
      message: "An error occurred",
      code: "INTERNAL_ERROR",
    });
  });
});
