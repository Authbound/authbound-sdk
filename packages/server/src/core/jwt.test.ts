import { describe, expect, it } from "vitest";
import { createToken, getVerificationFromToken, refreshToken } from "./jwt";

const secret = "session-secret-at-least-32-characters";

const session = {
  secret,
  userRef: "user_123",
  verificationId: "vrf_test123",
  status: "VERIFIED" as const,
  assuranceLevel: "SUBSTANTIAL" as const,
};

describe("session token policy", () => {
  it("returns the recorded policy in the verification context", async () => {
    const token = await createToken({ ...session, policyId: "pol_age_v1" });

    const verification = await getVerificationFromToken(token, secret);

    expect(verification).toMatchObject({
      isVerified: true,
      verificationId: "vrf_test123",
      policyId: "pol_age_v1",
    });
  });

  it("keeps the policy when the session is refreshed", async () => {
    const token = await createToken({ ...session, policyId: "pol_age_v1" });

    const refreshed = await refreshToken(token, secret);

    expect(
      await getVerificationFromToken(refreshed ?? "", secret)
    ).toMatchObject({ policyId: "pol_age_v1" });
  });

  it("reads a session issued without a policy", async () => {
    // Sessions issued by 0.6.0 carry no policy.
    const token = await createToken(session);

    const verification = await getVerificationFromToken(token, secret);

    expect(verification).toMatchObject({
      isVerified: true,
      verificationId: "vrf_test123",
      userRef: "user_123",
    });
    expect(verification).not.toHaveProperty("policyId");
  });
});
