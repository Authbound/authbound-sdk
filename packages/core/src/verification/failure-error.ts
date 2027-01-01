import { AuthboundError } from "../types/errors";
import type { VerificationFailureCode } from "../types/verification-contract";

/** The page shows these to the person who holds the wallet. */
const FAILURE_MESSAGES: Record<VerificationFailureCode, string> = {
  user_declined:
    "The wallet shared nothing. The request was declined, or the wallet has no credential that fits.",
  wallet_error: "The wallet reported an error. Please try again.",
  credential_expired: "The credential has expired.",
  credential_revoked: "The credential has been revoked.",
  issuer_untrusted: "The issuer of the credential is not accepted here.",
  policy_not_satisfied: "The credential does not meet the requirements.",
  presentation_invalid: "The credential could not be verified.",
  provider_error: "The verification could not be completed. Please try again.",
  processing_timeout: "The verification took too long. Please try again.",
};

export function failureError(
  failureCode: VerificationFailureCode
): AuthboundError {
  return new AuthboundError(
    "verification_invalid_state",
    FAILURE_MESSAGES[failureCode],
    { details: { failureCode } }
  );
}
