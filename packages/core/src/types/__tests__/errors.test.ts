import { describe, expect, it } from "vitest";

import { AuthboundError } from "../errors";

describe("AuthboundError.fromResponse", () => {
  it.each([
    [403, "POLICY_NOT_ALLOWED", "policy_not_found", /allowedPolicies/],
    [
      403,
      "VERIFICATION_BINDING_REQUIRED",
      "token_signature_invalid",
      /another tab/,
    ],
    [500, "MISSING_API_URL", "internal_error", /MISSING_API_URL/],
    [401, "invalid_api_key", "token_invalid", /invalid_api_key/],
  ])("keeps the server's code of a %i %s answer", (status, serverCode, code, hint) => {
    const error = AuthboundError.fromResponse(new Response(null, { status }), {
      code: serverCode,
      error: "Message from the server",
    });

    expect(error.serverCode).toBe(serverCode);
    expect(error.toJSON().serverCode).toBe(serverCode);
    expect(error.code).toBe(code);
    expect(error.hint).toMatch(hint);
  });

  it("finds the code in the answer of a Nuxt route", () => {
    const error = AuthboundError.fromResponse(
      new Response(null, { status: 403 }),
      {
        message: "Requested policy is not allowed",
        data: { code: "POLICY_NOT_ALLOWED" },
      }
    );

    expect(error.serverCode).toBe("POLICY_NOT_ALLOWED");
    expect(error.code).toBe("policy_not_found");
  });

  it("keeps the hint of a code that the SDK knows", () => {
    const error = AuthboundError.fromResponse(
      new Response(null, { status: 429 }),
      { code: "rate_limited" }
    );

    expect(error.serverCode).toBe("rate_limited");
    expect(error.hint).toMatch(/Retry-After/);
  });

  it("uses the error field as a message fallback", () => {
    const response = new Response(null, {
      status: 401,
      headers: {
        "Content-Type": "application/json",
      },
    });

    const error = AuthboundError.fromResponse(response, {
      code: "auth_required",
      error: "Authentication required",
    });

    expect(error.code).toBe("token_invalid");
    expect(error.message).toBe("Authentication required");
  });

  it("preserves extra response fields in details", () => {
    const response = new Response(null, {
      status: 403,
      headers: {
        "Content-Type": "application/json",
      },
    });

    const error = AuthboundError.fromResponse(response, {
      code: "organization_unauthorized",
      error: "Authbound organization access is required",
      details: {
        reason: "org_mismatch",
      },
      signInPath: "/sign-in?returnTo=%2Fverify",
    });

    expect(error.code).toBe("token_signature_invalid");
    expect(error.details).toEqual({
      reason: "org_mismatch",
      signInPath: "/sign-in?returnTo=%2Fverify",
    });
  });

  it("preserves framework validation issues as structured details", () => {
    const response = new Response(null, { status: 400 });
    const details = {
      issues: [{ path: "policyId", message: "is required" }],
    };

    const error = AuthboundError.fromResponse(response, {
      code: "INVALID_REQUEST",
      error: "Invalid request: policyId is required",
      details,
    });

    expect(error.message).toBe("Invalid request: policyId is required");
    expect(error.details).toEqual(details);
  });

  it("maps SDK session origin rejections to a dedicated error code", () => {
    const response = new Response(null, {
      status: 403,
      headers: {
        "Content-Type": "application/json",
      },
    });

    const error = AuthboundError.fromResponse(response, {
      code: "CROSS_ORIGIN_FORBIDDEN",
      error: "Cross-origin session finalization is not allowed",
    });

    expect(error.code).toBe("session_origin_forbidden");
    expect(error.message).toBe(
      "Cross-origin session finalization is not allowed"
    );
    expect(error.hint).toBe(
      "Check your SDK session route origin/proxy configuration and allowed origins."
    );
  });
});
