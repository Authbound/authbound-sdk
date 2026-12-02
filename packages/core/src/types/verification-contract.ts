import { z } from "zod";
import { AuthboundError } from "./errors";

export const ProviderPreferenceSchema = z.enum(["auto", "eudi"]);
export type ProviderPreference = z.infer<typeof ProviderPreferenceSchema>;

export const SelectedVerificationProviderSchema = z.enum(["eudi"]);
export type SelectedVerificationProvider = z.infer<
  typeof SelectedVerificationProviderSchema
>;

export const VerificationFailureCodeSchema = z.enum([
  "presentation_invalid",
  "credential_expired",
  "credential_revoked",
  "issuer_untrusted",
  "policy_not_satisfied",
  "processing_timeout",
  "provider_error",
  "user_declined",
  "wallet_error",
]);
export type VerificationFailureCode = z.infer<
  typeof VerificationFailureCodeSchema
>;

/**
 * Which check failed (`failed`), or why the verification expired (`expired`), on contract revision
 * `v1.2026-11-28.1`. A closed list of check names; it never carries a claim value, an issuer, a URL
 * or a message.
 */
export const VerificationFailureReasonSchema = z.enum([
  "issuer_not_trusted",
  "issuer_not_matched",
  "credential_invalid",
  "key_binding_invalid",
  "holder_key_unsupported",
  "disclosures_invalid",
  "credential_type_not_accepted",
  "credential_revoked",
  "status_list_invalid",
  "status_missing",
  "response_malformed",
  "claims_too_large",
  "other",
  "claims_not_disclosed",
  "status_list_blocked",
  "verifier_error",
  "invalid_request",
  "invalid_client",
  "invalid_scope",
  "unauthorized_client",
  "unsupported_response_type",
  "server_error",
  "temporarily_unavailable",
  "vp_formats_not_supported",
  "invalid_request_uri_method",
  "invalid_transaction_data",
  "wallet_unavailable",
  "unregistered_error",
  "request_not_fetched",
  "wallet_no_response",
  "return_not_completed",
]);
export type VerificationFailureReason = z.infer<
  typeof VerificationFailureReasonSchema
>;

/**
 * `same_device` binds a verification to the browser that starts it (HAIP 1.0 section 5.1, OpenID4VP
 * 1.0 sections 8.2 and 14.2): the wallet returns the user with `#response_code=...`, and the
 * verification stays `processing` until that code is handed in. Contract revision `v1.2026-12-02.1`.
 */
export const VerificationFlowSchema = z.enum(["same_device"]);
export type VerificationFlow = z.infer<typeof VerificationFlowSchema>;

export const VerificationProgressStatusSchema = z.enum([
  "created",
  "awaiting_user",
  "awaiting_provider",
  "processing",
  "verified",
  "failed",
  "canceled",
  "expired",
]);
export type VerificationProgressStatus = z.infer<
  typeof VerificationProgressStatusSchema
>;

export const VerificationUiStatusSchema = z.enum([
  "idle",
  "pending",
  "processing",
  "verified",
  "failed",
  "canceled",
  "expired",
  "timeout",
  "error",
]);
export type VerificationUiStatus = z.infer<typeof VerificationUiStatusSchema>;

export const TERMINAL_VERIFICATION_PROGRESS_STATUSES = [
  "verified",
  "failed",
  "canceled",
  "expired",
] as const satisfies readonly VerificationProgressStatus[];

export const TERMINAL_VERIFICATION_UI_STATUSES = [
  "verified",
  "failed",
  "canceled",
  "expired",
  "timeout",
  "error",
] as const satisfies readonly VerificationUiStatus[];

export function parseProviderPreference(value: unknown): ProviderPreference {
  const parsed = ProviderPreferenceSchema.safeParse(value);
  if (!parsed.success) {
    throw new AuthboundError(
      "policy_invalid",
      'provider must be "auto" or "eudi"'
    );
  }
  return parsed.data;
}

export function parseVerificationProgressStatus(
  value: unknown
): VerificationProgressStatus {
  const parsed = VerificationProgressStatusSchema.safeParse(value);
  if (!parsed.success) {
    throw new AuthboundError(
      "verification_invalid_state",
      `Unknown verification status from API: ${String(value)}`
    );
  }
  return parsed.data;
}

export function projectVerificationStatusForUi(
  status: VerificationProgressStatus | string
): VerificationUiStatus {
  switch (status) {
    case "created":
    case "awaiting_user":
    case "awaiting_provider":
      return "pending";
    case "processing":
      return "processing";
    case "verified":
    case "failed":
    case "canceled":
    case "expired":
      return status;
    default:
      throw new AuthboundError(
        "verification_invalid_state",
        `Unknown verification status from API: ${status}`
      );
  }
}

export function isTerminalVerificationProgressStatus(
  status: VerificationProgressStatus
): boolean {
  return TERMINAL_VERIFICATION_PROGRESS_STATUSES.some(
    (terminalStatus) => terminalStatus === status
  );
}

export function isTerminalVerificationUiStatus(
  status: VerificationUiStatus
): boolean {
  return TERMINAL_VERIFICATION_UI_STATUSES.some(
    (terminalStatus) => terminalStatus === status
  );
}

function isTerminalVerificationProgressStatusValue(
  status: VerificationProgressStatus
): boolean {
  return isTerminalVerificationProgressStatus(status);
}

function validateFailureCodeSemantics(
  value: {
    status: VerificationProgressStatus;
    failure_code?: VerificationFailureCode | null;
  },
  context: z.RefinementCtx
): void {
  if (value.status === "failed" && !value.failure_code) {
    context.addIssue({
      code: "custom",
      message: "failed verifications must include failure_code",
      path: ["failure_code"],
    });
    return;
  }

  if (value.status !== "failed" && value.failure_code) {
    context.addIssue({
      code: "custom",
      message: "failure_code is only valid for failed verifications",
      path: ["failure_code"],
    });
  }
}

function validateNoTerminalClientAction(
  value: {
    status: VerificationProgressStatus;
    client_action?: VerificationClientActionWire | null;
  },
  context: z.RefinementCtx
): void {
  if (
    isTerminalVerificationProgressStatusValue(value.status) &&
    value.client_action
  ) {
    context.addIssue({
      code: "custom",
      message: "terminal verifications must not include client_action",
      path: ["client_action"],
    });
  }
}

const UNSAFE_PUBLIC_METADATA_KEYS = [
  "client_token",
  "result_token",
  "assertions",
  "result",
  "verification_url",
  "client_action",
  "clientAction",
  "gateway",
  "nonce",
] as const;

function validatePublicMetadata(
  value: { metadata?: Record<string, unknown> | null },
  context: z.RefinementCtx
): void {
  if (!value.metadata) {
    return;
  }

  for (const unsafeKey of UNSAFE_PUBLIC_METADATA_KEYS) {
    if (Object.hasOwn(value.metadata, unsafeKey)) {
      context.addIssue({
        code: "custom",
        message: `metadata must not include ${unsafeKey}`,
        path: ["metadata", unsafeKey],
      });
    }
  }
}

export const VerificationClientActionSchema = z
  .object({
    kind: z.enum(["qr", "link", "request_blob", "dc_api"]),
    data: z.string().min(1),
    expires_at: z.string().min(1),
  })
  .strict();
export type VerificationClientActionWire = z.infer<
  typeof VerificationClientActionSchema
>;

export const PublicVerificationSchema = z
  .object({
    object: z.literal("verification"),
    id: z.string(),
    status: VerificationProgressStatusSchema,
    policy_id: z.string(),
    policy_hash: z.string().nullish(),
    provider: SelectedVerificationProviderSchema.nullish(),
    env_mode: z.enum(["test", "live"]),
    created_at: z.string(),
    expires_at: z.string(),
    terminal_at: z.string().nullish(),
    failure_code: VerificationFailureCodeSchema.nullish(),
    failure_reason: VerificationFailureReasonSchema.nullish(),
    flow: VerificationFlowSchema.optional(),
    client_action: VerificationClientActionSchema.nullish(),
    verification_url: z.string().nullish(),
    customer_user_ref: z.string().nullish(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
  })
  .strict()
  .superRefine((value, context) => {
    validateFailureCodeSemantics(value, context);
    validateNoTerminalClientAction(value, context);
    validatePublicMetadata(value, context);
  });
export const PublicCreateVerificationResponseSchema =
  PublicVerificationSchema.safeExtend({
    client_token: z.string(),
    return_url: z.string().nullish(),
  }).strict();

export const PublicVerificationListSchema = z
  .object({
    object: z.literal("list"),
    data: z.array(PublicVerificationSchema),
    has_more: z.boolean().optional().default(false),
    next_cursor: z.string().nullable().optional(),
  })
  .strict();

export const PublicVerificationStatusSnapshotSchema = z
  .object({
    object: z.literal("verification_status"),
    id: z.string(),
    status: VerificationProgressStatusSchema,
    failure_code: VerificationFailureCodeSchema.nullish(),
    client_action: VerificationClientActionSchema.nullish(),
    return_url: z.string().nullish(),
    flow: VerificationFlowSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    validateFailureCodeSemantics(value, context);
    validateNoTerminalClientAction(value, context);
  });

/**
 * `available`: `claims` and `claims_salt` are in this response. `expired`: the
 * retention window ended and only the result token's `claims_sha256` remains.
 * `none`: the verification returned no claims.
 */
export const ClaimsStatusSchema = z.enum(["available", "expired", "none"]);
export type ClaimsStatus = z.infer<typeof ClaimsStatusSchema>;

export const SignedVerificationResultSchema = z
  .object({
    verification_id: z.string(),
    status: z.enum(["verified", "failed"]),
    result_token: z.string(),
    failure_code: VerificationFailureCodeSchema.nullish(),
    claims_status: ClaimsStatusSchema,
    claims: z.record(z.string(), z.unknown()).optional(),
    claims_salt: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.status === "failed" && !value.failure_code) {
      context.addIssue({
        code: "custom",
        message: "failed verification results must include failure_code",
        path: ["failure_code"],
      });
      return;
    }

    if (value.status === "failed" && value.claims_status !== "none") {
      context.addIssue({
        code: "custom",
        message: "failed verification results must not have claims",
        path: ["claims_status"],
      });
    }

    if (value.status === "verified" && value.failure_code) {
      context.addIssue({
        code: "custom",
        message: "verified verification results must not include failure_code",
        path: ["failure_code"],
      });
    }

    // The digest in the result token covers claims and salt together, so a
    // partial delivery could never be checked.
    const hasClaims =
      value.claims !== undefined && value.claims_salt !== undefined;
    const hasEither =
      value.claims !== undefined || value.claims_salt !== undefined;
    if (value.claims_status === "available" ? !hasClaims : hasEither) {
      context.addIssue({
        code: "custom",
        message:
          "claims and claims_salt are present exactly when claims_status is available",
        path: ["claims"],
      });
    }
  });
