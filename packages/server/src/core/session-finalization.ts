import { decodeJwt } from "jose";
import { selectAgeClaims } from "./age-claims";
import type { SignedVerificationResult } from "./client";

export interface VerifiedSessionFinalization {
  status: "verified";
  /** The disclosed age claims, kept so routes can check `minAge`. */
  ageClaims?: Record<string, unknown>;
  /** The policy the API ran, when the result names one. */
  policyId?: string;
}

export function toVerifiedSessionFinalization(
  result: SignedVerificationResult
): VerifiedSessionFinalization | null {
  if (result.status !== "verified") {
    return null;
  }

  const ageClaims = selectAgeClaims(result.claims);
  const policyId = resultPolicyId(result);
  return {
    status: result.status,
    ...(ageClaims ? { ageClaims } : {}),
    ...(policyId !== undefined ? { policyId } : {}),
  };
}

/**
 * The `policy_id` of the result token. The token arrives in the same
 * secret-key response as `status` and `claims`, and states the policy the API
 * ran, whichever route created the verification.
 */
function resultPolicyId(result: SignedVerificationResult): string | undefined {
  try {
    const policyId = decodeJwt(result.resultToken).policy_id;
    return typeof policyId === "string" && policyId.length > 0
      ? policyId
      : undefined;
  } catch {
    return;
  }
}
