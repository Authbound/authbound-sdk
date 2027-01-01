import { describe, expect, it } from "vitest";

import { AuthboundError, ERROR_METADATA } from "../errors";

describe("AuthboundError.fromResponse", () => {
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

describe("documentation links", () => {
  it("point to the one error page that the documentation has", () => {
    const links = Object.values(ERROR_METADATA).map(({ docsPath }) => docsPath);

    expect(new Set(links.filter(Boolean))).toEqual(new Set(["/errors"]));
    expect(new AuthboundError("config_missing").docsUrl).toBe(
      "https://docs.authbound.io/errors"
    );
  });
});
