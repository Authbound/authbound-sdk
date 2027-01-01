/**
 * AuthboundClient - Framework-agnostic API client for Authbound verification.
 *
 * This is the single source of truth for all Authbound API calls.
 * Framework adapters (Express, Hono, Next.js) use this client internally.
 *
 * @example
 * ```ts
 * import { AuthboundClient } from '@authbound/server';
 *
 * const client = new AuthboundClient({
 *   apiKey: process.env.AUTHBOUND_SECRET_KEY!,
 *   apiUrl: process.env.AUTHBOUND_API_URL!,
 * });
 *
 * // Create a verification
 * const verification = await client.verifications.create({
 *   policyId: 'pol_identity_basic_eudi_v1',
 *   customerUserRef: 'user_123',
 * });
 *
 * // Get verification status
 * const status = await client.verifications.get(verification.id);
 * ```
 */

import {
  type ClaimsStatus,
  PublicCreateVerificationResponseSchema as CreateVerificationResponseSchema,
  OperatorDeviceGrantSchema,
  type ProviderPreference,
  ProviderPreferenceSchema,
  type SelectedVerificationProvider,
  STATION_OPERATOR_GRANT_TOKEN_HEADER,
  StationDisplaySchema,
  type StationDisplayStationSchema,
  StationEventListSchema,
  StationListSchema,
  StationSchema,
  StationVerificationDisclosureSchema,
  StationVerificationListSchema,
  StationVerificationSchema,
  TERMINAL_VERIFICATION_PROGRESS_STATUSES,
  type VerificationFailureReason,
  PublicVerificationListSchema as VerificationListSchema,
  type VerificationProgressStatus,
  VerificationProgressStatusSchema,
  type VerificationProviderOptions,
  VerificationProviderOptionsSchema,
  SignedVerificationResultSchema as VerificationResultSchema,
  PublicVerificationSchema as VerificationSchema,
  PublicVerificationStatusSnapshotSchema as VerificationStatusSchema,
} from "@authbound/core";
import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_API_VERSION_HEADER,
  AUTHBOUND_CONTRACT_REVISION,
  AUTHBOUND_CONTRACT_REVISION_HEADER,
} from "../generated/api-contract";
import { redactSensitiveText } from "./error-utils";
import { type VerifiedResultToken, verifyResultToken } from "./result-token";
import { verifyWebhookSignature } from "./webhooks";

// ============================================================================
// Configuration
// ============================================================================

export interface AuthboundClientConfig {
  /**
   * Your Authbound API key.
   * Get this from the Authbound dashboard.
   * Must start with "sk_test_" or "sk_live_".
   */
  apiKey: string;

  /**
   * The Authbound API host your key belongs to, for example the value of
   * `AUTHBOUND_API_URL`. A key works only on the host that issued it, so
   * there is no default.
   */
  apiUrl: string;

  /**
   * Request timeout in milliseconds.
   * Defaults to 30000 (30 seconds).
   */
  timeout?: number;

  /**
   * Enable debug logging.
   * Defaults to false.
   */
  debug?: boolean;

  /**
   * The `iss` your Authbound deployment signs result tokens with, checked by
   * `verifications.verifyResultToken`. Defaults to the origin of `apiUrl`.
   */
  resultIssuer?: string;
}

const DEFAULT_TIMEOUT = 30_000; // 30 seconds

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasStringProperty(
  value: Record<string, unknown>,
  key: string
): boolean {
  return typeof value[key] === "string" && value[key].length > 0;
}

function summarizeForDebug(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    return { bodyType: typeof value };
  }

  const summary: Record<string, unknown> = {};
  for (const key of ["object", "id", "status", "type", "code", "param"]) {
    if (typeof value[key] === "string") {
      summary[key] = redactSensitiveText(value[key]);
    }
  }

  if (typeof value.message === "string") {
    summary.message = redactSensitiveText(value.message);
  }
  if (typeof value.livemode === "boolean") {
    summary.livemode = value.livemode;
  }
  if (typeof value.env_mode === "string") {
    summary.envMode = redactSensitiveText(value.env_mode);
  }
  if (Array.isArray(value.data)) {
    summary.dataCount = value.data.length;
  }
  if (typeof value.has_more === "boolean") {
    summary.hasMore = value.has_more;
  }

  summary.hasClientToken =
    hasStringProperty(value, "client_token") ||
    hasStringProperty(value, "clientToken");
  summary.hasResultToken =
    hasStringProperty(value, "result_token") ||
    hasStringProperty(value, "resultToken");
  summary.hasWebhookSecret =
    hasStringProperty(value, "secret") ||
    hasStringProperty(value, "webhook_secret") ||
    hasStringProperty(value, "webhookSecret");

  return summary;
}

const REDACTED_URL_QUERY_KEYS = new Set([
  "token",
  "display_token",
  "displayToken",
  "grant_token",
  "grantToken",
  "entry_token",
  "entryToken",
  "client_token",
  "clientToken",
  "result_token",
  "resultToken",
]);

function redactRequestUrl(value: string): string {
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) {
      if (REDACTED_URL_QUERY_KEYS.has(key)) {
        url.searchParams.set(key, "[redacted]");
      }
    }
    return url.toString();
  } catch {
    return redactSensitiveText(value);
  }
}

/**
 * Validate API key format.
 * API keys must start with "sk_test_" or "sk_live_".
 */
function validateApiKeyFormat(apiKey: string): boolean {
  return apiKey.startsWith("sk_test_") || apiKey.startsWith("sk_live_");
}

function normalizeBrowserOrigin(value: string | undefined): string | undefined {
  if (!value) {
    return;
  }

  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Unsupported browser origin protocol");
    }
    const origin = parsed.origin;
    if (origin === "null") {
      throw new Error("Invalid browser origin");
    }
    return origin;
  } catch {
    throw new AuthboundClientError(
      "origin must be a valid HTTP(S) browser origin",
      "VALIDATION_ERROR",
      400
    );
  }
}

// ============================================================================
// Request/Response Schemas
// ============================================================================

const PublicCredentialFormatSchema = z.enum([
  "dc+sd-jwt",
  "mso_mdoc",
  "jwt_vc_json",
]);

const CredentialDefinitionAuthoringFormatSchema = z.enum([
  "dc+sd-jwt",
  "jwt_vc_json",
]);

const PublicValidationDetailsSchema = z
  .object({
    issues: z
      .array(
        z
          .object({
            path: z.string().min(1).max(512),
            message: z.string().min(1).max(256),
          })
          .strict()
      )
      .max(256),
  })
  .strict();

const PublicClaimNamesSchema = z.array(z.string().max(256)).max(256);

const PublicClaimNameDetailsSchema = z
  .object({
    unsupportedClaimNames: PublicClaimNamesSchema.optional(),
    missingMandatoryClaims: PublicClaimNamesSchema.optional(),
  })
  .strict();

const PublicErrorDetailsSchema = z.union([
  PublicValidationDetailsSchema,
  PublicClaimNameDetailsSchema,
]);

function codePointCount(value: string): number {
  let count = 0;
  for (const _codePoint of value) {
    count += 1;
  }
  return count;
}

// Customer-controlled deployments bound display text in Unicode code points,
// which Zod's max() would count as UTF-16 units. A code point is at most two
// units, so the max() check only cuts off the scan early.
function displayTextSchema(maxCodePoints: number) {
  return z
    .string()
    .min(1)
    .max(maxCodePoints * 2)
    .refine((value) => codePointCount(value) <= maxCodePoints, {
      message: `Must be at most ${maxCodePoints} code points`,
    });
}

// title and a claim's displayName come from either deployment: hosted ones
// bound them at 256 UTF-16 units, customer-controlled ones derive them from a
// display name of at most 200 code points.
const DerivedDisplayNameSchema = z
  .string()
  .max(400)
  .refine((value) => value.length <= 256 || codePointCount(value) <= 200, {
    message: "Must be at most 256 characters or 200 code points",
  });

const CredentialDefinitionClaimTypeSchema = z.enum([
  "string",
  "integer",
  "boolean",
  "date",
  "datetime",
  "object",
  "array",
  "image",
]);

const CredentialDefinitionClaimItemTypeSchema = z.enum([
  "string",
  "integer",
  "boolean",
  "date",
  "datetime",
]);

const CredentialDefinitionClaimDisplaySchema = z
  .object({
    locale: z.string().min(1).max(256),
    name: displayTextSchema(200),
    description: displayTextSchema(500).optional(),
  })
  .strict();

const CredentialDefinitionClaimSchema = z
  .object({
    name: z.string().max(256),
    path: z.array(z.string().max(256)).min(1).max(16),
    type: CredentialDefinitionClaimTypeSchema.optional(),
    mandatory: z.boolean(),
    displayName: DerivedDisplayNameSchema,
    display: z
      .array(CredentialDefinitionClaimDisplaySchema)
      .max(256)
      .optional(),
    maxLength: z.number().int().optional(),
    items: CredentialDefinitionClaimItemTypeSchema.optional(),
    maxItems: z.number().int().optional(),
    maxBytes: z.number().int().optional(),
    svgId: z.string().max(64).optional(),
  })
  .strict();

export type PublicJson =
  | null
  | boolean
  | number
  | string
  | PublicJson[]
  | { [key: string]: PublicJson };

/** PublicJson without null, which customer-controlled deployments refuse in metadata. */
export type PublicJsonValue =
  | boolean
  | number
  | string
  | PublicJsonValue[]
  | { [key: string]: PublicJsonValue };

const MAX_PUBLIC_JSON_DEPTH = 8;
const MAX_PUBLIC_JSON_NODES = 1024;
const MAX_PUBLIC_JSON_ENTRIES = 128;
const MAX_PUBLIC_JSON_STRING_LENGTH = 2048;
const UNSAFE_PUBLIC_JSON_KEYS = new Set([
  "__proto__",
  "prototype",
  "constructor",
]);

function isBoundedPublicJson(value: unknown): value is PublicJson {
  const pending: Array<{ value: unknown; depth: number }> = [
    { value, depth: 1 },
  ];
  let nodeCount = 0;

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) {
      continue;
    }

    nodeCount += 1;
    if (
      current.depth > MAX_PUBLIC_JSON_DEPTH ||
      nodeCount > MAX_PUBLIC_JSON_NODES
    ) {
      return false;
    }

    if (current.value === null || typeof current.value === "boolean") {
      continue;
    }
    if (typeof current.value === "number") {
      if (!Number.isFinite(current.value)) {
        return false;
      }
      continue;
    }
    if (typeof current.value === "string") {
      if (current.value.length > MAX_PUBLIC_JSON_STRING_LENGTH) {
        return false;
      }
      continue;
    }
    if (Array.isArray(current.value)) {
      if (current.value.length > MAX_PUBLIC_JSON_ENTRIES) {
        return false;
      }
      for (let index = current.value.length - 1; index >= 0; index -= 1) {
        pending.push({
          value: current.value[index],
          depth: current.depth + 1,
        });
      }
      continue;
    }
    if (typeof current.value !== "object") {
      return false;
    }

    const prototype = Object.getPrototypeOf(current.value);
    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }

    const keys = Object.keys(current.value);
    if (keys.length > MAX_PUBLIC_JSON_ENTRIES) {
      return false;
    }
    for (let index = keys.length - 1; index >= 0; index -= 1) {
      const key = keys[index];
      if (UNSAFE_PUBLIC_JSON_KEYS.has(key)) {
        return false;
      }
      const property = Object.getOwnPropertyDescriptor(current.value, key);
      if (!(property && "value" in property)) {
        return false;
      }
      pending.push({
        value: property.value,
        depth: current.depth + 1,
      });
    }
  }

  return true;
}

// Customer-controlled deployments bound definition metadata by its serialized
// size instead, so they store values the PublicJson bounds refuse. This mirrors
// their rule: at most 8 KiB of UTF-8 JSON, at most 8 nested objects or arrays,
// and no nulls. Keys such as "__proto__" and numbers beyond double range
// (parsed as Infinity) are stored too, so they are accepted here; parsed
// metadata is returned as is and never merged into another object.
const MAX_CUSTOMER_CONTROLLED_METADATA_BYTES = 8 * 1024;
const MAX_CUSTOMER_CONTROLLED_METADATA_DEPTH = 8;

function isCustomerControlledMetadata(value: unknown): value is PublicJson {
  const pending: Array<{ value: unknown; depth: number }> = [
    { value, depth: 1 },
  ];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) {
      continue;
    }

    if (current.value === null) {
      return false;
    }
    if (
      typeof current.value === "boolean" ||
      typeof current.value === "number" ||
      typeof current.value === "string"
    ) {
      continue;
    }
    if (current.depth > MAX_CUSTOMER_CONTROLLED_METADATA_DEPTH) {
      return false;
    }
    if (Array.isArray(current.value)) {
      for (const entry of current.value) {
        pending.push({ value: entry, depth: current.depth + 1 });
      }
      continue;
    }
    if (typeof current.value !== "object") {
      return false;
    }

    const prototype = Object.getPrototypeOf(current.value);
    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }
    for (const key of Object.keys(current.value)) {
      const property = Object.getOwnPropertyDescriptor(current.value, key);
      if (!(property && "value" in property)) {
        return false;
      }
      pending.push({ value: property.value, depth: current.depth + 1 });
    }
  }

  return (
    new TextEncoder().encode(JSON.stringify(value)).length <=
    MAX_CUSTOMER_CONTROLLED_METADATA_BYTES
  );
}

// Hosted and customer-controlled deployments bound metadata differently, and
// a definition response may come from either.
const CredentialDefinitionMetadataSchema: z.ZodType<
  Record<string, PublicJson>
> = z.custom<Record<string, PublicJson>>(
  (value) =>
    isRecord(value) &&
    (isBoundedPublicJson(value) || isCustomerControlledMetadata(value)),
  { message: "Invalid credential definition metadata" }
);

const CredentialDefinitionColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

const CredentialDefinitionRenderingSchema = z
  .object({
    simple: z
      .object({
        text_color: CredentialDefinitionColorSchema.optional(),
        background_color: CredentialDefinitionColorSchema.optional(),
      })
      .strict()
      .optional(),
    authbound_svg_template_preset: z.string().optional(),
  })
  .strict();

const CredentialDefinitionDisplayImageSchema = z
  .object({
    uri: z.string().min(1).max(2048),
    altText: displayTextSchema(200).optional(),
  })
  .strict();

const CredentialDefinitionSvgTemplateSchema = z
  .object({
    uri: z.string().min(1).max(2048),
    properties: z
      .object({
        orientation: z.enum(["portrait", "landscape"]).optional(),
        colorScheme: z.enum(["light", "dark"]).optional(),
        contrast: z.enum(["normal", "high"]).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const CredentialDefinitionDisplaySchema = z
  .object({
    locale: z.string().min(1).max(256),
    name: displayTextSchema(200),
    description: displayTextSchema(500).optional(),
    logo: CredentialDefinitionDisplayImageSchema.optional(),
    backgroundColor: CredentialDefinitionColorSchema.optional(),
    textColor: CredentialDefinitionColorSchema.optional(),
    backgroundImage: CredentialDefinitionDisplayImageSchema.optional(),
    svgTemplates: z
      .array(CredentialDefinitionSvgTemplateSchema)
      .max(4)
      .optional(),
  })
  .strict();

const CredentialDefinitionValiditySchema = z
  .object({
    durationSeconds: z.number().int().min(60).optional(),
    notBeforeClaim: z.string().max(256).optional(),
    expiresClaim: z.string().max(256).optional(),
    maxSeconds: z.number().int().min(1).optional(),
    boundedBySignerCertificate: z.boolean().optional(),
  })
  .strict();

const CredentialDefinitionUniquenessSchema = z
  .object({
    claims: z
      .array(z.array(z.string().max(256)).min(1).max(16))
      .min(1)
      .max(4),
  })
  .strict();

const CredentialDefinitionLifecycleStatusSchema = z.enum([
  "draft",
  "published",
  "archived",
]);

// One schema for both deployments: hosted responses omit the
// customer-controlled members (version, display, validity, ...), and only
// hosted responses carry rendering.
const CredentialDefinitionBaseSchema = z
  .object({
    object: z.literal("issuer.credential_definition"),
    id: z.string().min(1).max(256),
    credentialDefinitionId: z.string().min(1).max(256),
    version: z.number().int().min(1).optional(),
    format: PublicCredentialFormatSchema,
    vct: z.string().min(1).max(2048),
    title: DerivedDisplayNameSchema.min(1),
    display: z.array(CredentialDefinitionDisplaySchema).max(256).optional(),
    claims: z.array(CredentialDefinitionClaimSchema).max(256),
    validity: CredentialDefinitionValiditySchema.optional(),
    uniqueness: CredentialDefinitionUniquenessSchema.optional(),
    aliases: z.array(z.string().max(2048)).max(256),
    rendering: CredentialDefinitionRenderingSchema.optional(),
    metadata: CredentialDefinitionMetadataSchema.optional(),
    curated: z.boolean().optional(),
    updatedAt: z.string().max(64).optional(),
  })
  .strict()
  .refine((value) => value.id === value.credentialDefinitionId, {
    message: "Credential definition ID aliases must match",
    path: ["id"],
  });

const DraftCredentialDefinitionSchema =
  CredentialDefinitionBaseSchema.safeExtend({
    lifecycleStatus: z.literal("draft"),
  });

const PublishedCredentialDefinitionSchema =
  CredentialDefinitionBaseSchema.safeExtend({
    lifecycleStatus: z.literal("published"),
  });

const ArchivedCredentialDefinitionSchema =
  CredentialDefinitionBaseSchema.safeExtend({
    lifecycleStatus: z.literal("archived"),
  });

const CredentialDefinitionSchema = z.discriminatedUnion("lifecycleStatus", [
  DraftCredentialDefinitionSchema,
  PublishedCredentialDefinitionSchema,
  ArchivedCredentialDefinitionSchema,
]);

const CredentialDefinitionListSchema = z.object({
  object: z.literal("list"),
  data: z.array(CredentialDefinitionSchema),
  nextCursor: z.string().optional(),
});

const PolicyTargetTypeSchema = z.enum([
  "attestation",
  "credential_definition",
  "vct",
]);

const PolicyStatusSchema = z.enum(["active", "archived"]);

const PolicySchema = z.object({
  object: z.literal("policy"),
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  purpose: z.string().nullable(),
  target_type: PolicyTargetTypeSchema.nullable(),
  attestation_type: z.string().nullable(),
  credential_definition_id: z.string().nullable(),
  vct: z.string().nullable(),
  ecosystem: z.string().nullable(),
  format: z.enum(["dc+sd-jwt", "mso_mdoc"]).nullable(),
  // The hosted gateway sends neither field. Both stay open strings so that one
  // policy with a value added later does not fail the whole list.
  profile: z.string().optional(),
  authorization_request_scheme: z.string().optional(),
  requested_claims: z.array(z.string()),
  return_attrs: z.array(z.string()),
  status: PolicyStatusSchema,
  verification_config_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const PolicyListSchema = z.object({
  object: z.literal("list"),
  data: z.array(PolicySchema),
});

const WalletProfileSchema = z.object({
  object: z.literal("wallet_profile"),
  id: z.string(),
  status: z.string(),
  formats: z.array(z.string()),
  authorization_request_schemes: z.array(z.string()),
});

const WalletProfileListSchema = z.object({
  object: z.literal("list"),
  data: z.array(WalletProfileSchema),
});

const OpenId4VcIssuanceStatusSchema = z.enum([
  "offer_created",
  "ready_to_issue",
  "token_issued",
  "credential_issued",
  "canceled",
  "expired",
  "failed",
]);

const OpenId4VcIssuanceCredentialSchema = z.object({
  credentialDefinitionId: z.string(),
  format: PublicCredentialFormatSchema,
  status: z.string(),
});

const OpenId4VcIssuanceReceiptSchema = z.object({
  object: z.literal("issuance_receipt"),
  credentialSha256: z.string(),
  holderJkt: z.string(),
  issuedAt: z.string(),
  validUntil: z.string(),
  credentialIssuer: z.string(),
  vct: z.string(),
  credentialDefinitionId: z.string(),
  credentialDefinitionVersion: z.number().int(),
  proofSha256: z.string(),
  walletAttestation: z
    .object({
      providerIssuer: z.string(),
      walletUnit: z.object({
        statusListUri: z.string(),
        statusListIndex: z.number().int(),
      }),
      keyAttestationSha256: z.string(),
    })
    .nullable(),
});

const OpenId4VcIssuanceOfferSchema = z.object({
  object: z.literal("openid4vc_issuance"),
  id: z.string(),
  status: OpenId4VcIssuanceStatusSchema,
  credentialDefinitionId: z.string(),
  credentials: z.array(OpenId4VcIssuanceCredentialSchema),
  offerUri: z.string().nullable(),
  offerQrUri: z.string().nullable(),
  credentialStatus: z.enum(["valid", "revoked"]).nullable().optional(),
  revokedAt: z.string().nullable().optional(),
  credentialIssuer: z.string(),
  issuanceMode: z.enum(["InTime", "Deferred"]),
  txCodeRequired: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  expiresAt: z.string().optional(),
  // The hosted gateway sends neither field. failureCode stays an open string
  // so that a code added later does not fail parsing.
  failureCode: z.string().nullable().optional(),
  receipt: OpenId4VcIssuanceReceiptSchema.nullable().optional(),
});

const OpenId4VcIssuanceListSchema = z.object({
  object: z.literal("list"),
  data: z.array(OpenId4VcIssuanceOfferSchema),
  nextCursor: z.string().optional(),
});

// ============================================================================
// Public Types
// ============================================================================

export interface CreateVerificationOptions {
  /**
   * Policy to use for this verification.
   */
  policyId: string;

  /**
   * Your reference for the end user.
   */
  customerUserRef?: string;

  /**
   * Metadata stored with the verification.
   */
  metadata?: Record<string, unknown>;

  /**
   * Where the hosted verification page sends the user once the verification
   * finishes, with `verification_id` set in the query. It must be on an origin
   * registered for the project; a live key needs https and a public host.
   *
   * Before reading the result, check that the returned `verification_id` equals
   * the id stored in the user's server-side session, and reject it otherwise.
   */
  returnUrl?: string;

  /**
   * Optional provider override.
   */
  provider?: ProviderPreference;

  /**
   * Provider-specific protocol options.
   */
  providerOptions?: VerificationProviderOptions;

  /**
   * Idempotency key for safe retries.
   */
  idempotencyKey?: string;
}

export interface ListVerificationsOptions {
  status?: PublicVerificationStatus | undefined;
  limit?: number | undefined;
  /** The previous page's `nextCursor`, for the next (older) page. */
  startingAfter?: string | undefined;
  /** A verification ID, for the newer page before it. */
  endingBefore?: string | undefined;
}

export type PolicyRequestedClaim =
  | string
  | { claim: string; values?: (string | number | boolean)[] };

export interface CreatePolicyOptions {
  name: string;
  description?: string;
  purpose?: string;
  requestedClaims: PolicyRequestedClaim[];
  attestationType?: string;
  credentialDefinitionId?: string;
  vct?: string;
  ecosystem?: string;
  format?: "dc+sd-jwt" | "mso_mdoc";
  /**
   * Customer-controlled deployments only; the hosted gateway ignores it. The
   * wallet profile the policy uses, `haip` when omitted.
   * `walletProfiles.list()` tells which profiles work for the key's project
   * and mode.
   */
  profile?: "haip" | "diip" | "it_wallet";
  /**
   * Customer-controlled deployments only; the hosted gateway ignores it. The
   * URI scheme of the wallet link, `openid4vp` when omitted. It decides which
   * wallet app opens the link. The profile limits which schemes are allowed.
   */
  authorizationRequestScheme?: "openid4vp" | "haip-vp" | "mdoc-openid4vp";
  /**
   * Customer-controlled test installations only; the hosted gateway ignores
   * it. The ID of one of the project's own trusted issuers, which replaces the
   * installation's trust for the credential type in this policy.
   */
  trustSourceId?: string;
  idempotencyKey?: string;
}

export interface Policy {
  object: "policy";
  id: string;
  name: string;
  description?: string;
  purpose?: string;
  targetType?: "attestation" | "credential_definition" | "vct";
  attestationType?: string;
  credentialDefinitionId?: string;
  vct?: string;
  ecosystem?: string;
  format?: "dc+sd-jwt" | "mso_mdoc";
  /**
   * `haip`, `diip`, `it_wallet`, or `avp` (EU age verification), which
   * `create` does not accept. Absent on the hosted gateway.
   */
  profile?: string;
  /** The URI scheme of the wallet link. Absent on the hosted gateway. */
  authorizationRequestScheme?: string;
  requestedClaims: string[];
  returnAttrs: string[];
  status: "active" | "archived";
  verificationConfigId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PolicyList {
  object: "list";
  data: Policy[];
}

/** Whether the key's project and mode can use one wallet profile. */
export interface WalletProfile {
  object: "wallet_profile";
  /** The value to pass as a policy's `profile`: `haip`, `diip` or `it_wallet`. */
  id: string;
  /**
   * `available`, `not_on_installation` (the installation does not serve the
   * profile) or `not_enabled_for_project` (an installation admin must switch
   * it on for this project and mode).
   */
  status: string;
  /** The credential formats a policy with this profile can request. */
  formats: string[];
  /** The `authorizationRequestScheme` values a policy with this profile accepts. */
  authorizationRequestSchemes: string[];
}

export interface WalletProfileList {
  object: "list";
  data: WalletProfile[];
}

export interface CancelVerificationOptions {
  idempotencyKey?: string;
}

/**
 * How a simulated wallet ends a test verification. `declined` ends it as
 * `failed` with `user_declined`.
 */
export type SimulateVerificationOptions =
  | {
      outcome: "verified";
      /**
       * Claims the wallet shares, in the shape of a result's `claims`. Claims
       * you leave out get a made-up value; `null` withholds one.
       */
      claims?: Record<string, unknown>;
      failureCode?: never;
    }
  | { outcome: "declined" | "expired"; claims?: never; failureCode?: never }
  | {
      outcome: "failed";
      claims?: never;
      /** `presentation_invalid` when absent. */
      failureCode?:
        | "presentation_invalid"
        | "policy_not_satisfied"
        | "provider_error"
        | "user_declined"
        | "wallet_error";
    };

export interface GetVerificationStatusOptions {
  clientToken: string;
  publishableKey: string;
  origin?: string;
}

export type PublicVerificationStatus = VerificationProgressStatus;

export interface VerificationClientAction {
  kind: "qr" | "link" | "request_blob" | "dc_api";
  data: string;
  expiresAt?: string;
}

export interface Verification {
  object: "verification";
  id: string;
  status: PublicVerificationStatus;
  policyId?: string;
  policyHash?: string;
  provider?: SelectedVerificationProvider;
  envMode?: "test" | "live";
  createdAt?: string;
  expiresAt?: string;
  terminalAt?: string;
  failureCode?: string;
  /**
   * Which check failed, or why the verification expired. Absent when the API
   * knows no specific reason. `getStatus`, `getResult` and webhooks never carry
   * it.
   */
  failureReason?: VerificationFailureReason;
  clientToken?: string;
  clientAction?: VerificationClientAction;
  /**
   * Hosted verification page, returned on create when the deployment has one.
   * Absent when the response mode is `dc_api.jwt` or the verification has
   * already finished. It is a bearer link: use it only to redirect the user's browser, and never
   * put it in a QR code, email, log line or analytics event.
   */
  verificationUrl?: string;
  /** The `returnUrl` given on create. Returned on create only. */
  returnUrl?: string;
  customerUserRef?: string;
  metadata?: Record<string, unknown>;
}

export interface VerificationList {
  object: "list";
  data: Verification[];
  hasMore: boolean;
  nextCursor?: string;
}

export interface VerificationStatus {
  object: "verification_status";
  id: string;
  status: PublicVerificationStatus;
  failureCode?: string;
  clientAction?: VerificationClientAction;
  returnUrl?: string;
}

export interface SignedVerificationResult {
  verificationId: string;
  status: "verified" | "failed";
  resultToken: string;
  failureCode?: string;
  /**
   * `available` while `claims` and `claimsSalt` can be read, `expired` after
   * the retention window ends, `none` when the verification returned no claims.
   */
  claimsStatus: ClaimsStatus;
  /** The disclosed requested claims, keyed by their claim paths. */
  claims?: Record<string, unknown>;
  /** Salt of the result token's `claims_sha256`; see `verifyClaimsDigest`. */
  claimsSalt?: string;
}

export type StationDisclosureProfile = "physical_id";

export interface CreateStationOptions {
  policyRef: string;
  label?: string;
  ttlSeconds?: number | null;
  ticketEventId?: string | null;
  ticketEventName?: string | null;
  ticketValidFrom?: string | null;
  ticketValidUntil?: string | null;
  idempotencyKey?: string;
}

export interface ListStationsOptions {
  limit?: number | undefined;
  /** The previous page's `nextCursor`. */
  cursor?: string | undefined;
}

export interface Station {
  object: "station";
  id: string;
  projectId: string;
  envMode: "test" | "live";
  status: "created" | "active" | "paused" | "closed" | "expired";
  policyRef: string;
  policyHash: string | undefined;
  label: string | undefined;
  createdAt: string;
  expiresAt: string | undefined;
  closedAt: string | undefined;
  entry: {
    entryUrl: string | undefined;
    qrPayload: string | undefined;
    nfcPayload: string | undefined;
    tokenExpiresAt: string;
  };
  display: {
    entryDisplayUrl: string | undefined;
    operatorConsoleUrl: string | undefined;
    tokenRotatedAt: string;
  };
  ticket:
    | {
        eventId: string;
        eventName: string | undefined;
        validFrom: string | undefined;
        validUntil: string | undefined;
      }
    | undefined;
  dashboardUrl: string;
  settings: {
    allowConcurrent: boolean;
    ttlSeconds: number | undefined;
  };
}

export interface StationList {
  object: "list";
  data: Station[];
  hasMore: boolean;
  nextCursor?: string;
}

export interface StationDisplayStation {
  object: "station";
  id: string;
  status: "created" | "active" | "paused" | "closed" | "expired";
  label: string | undefined;
  entry: {
    entryUrl: string | undefined;
    qrPayload: string | undefined;
    nfcPayload: string | undefined;
    tokenExpiresAt: string;
  };
  ticket:
    | {
        eventId: string;
        eventName: string | undefined;
        validFrom: string | undefined;
        validUntil: string | undefined;
      }
    | undefined;
}

export interface StationVerification {
  object: "station_verification";
  stationId: string;
  verificationId: string;
  envMode?: "test" | "live";
  status: PublicVerificationStatus;
  createdAt: string;
  terminalAt: string | undefined;
  transport: "qr" | "nfc" | "link";
  clientRef: string | undefined;
  failureCode: string | undefined;
  outcomeReason: string | undefined;
  assertions?: Record<string, unknown>;
}

export interface StationVerificationList {
  object: "list";
  data: StationVerification[];
  hasMore: boolean;
  nextCursor?: string;
}

export interface StationEvent {
  id: string;
  type: string;
  cursor: number;
  createdAt: string;
  data: Record<string, unknown>;
}

export interface StationEventList {
  object: "list";
  data: StationEvent[];
  hasMore: boolean;
  nextCursor?: number;
}

export interface StationDisplay {
  object: "station_display";
  station: StationDisplayStation;
  verifications: StationVerification[];
}

export interface OperatorDeviceGrant {
  object: "station_operator_grant";
  id: string;
  stationId: string;
  profile: StationDisclosureProfile;
  token?: string;
  expiresAt: string;
  createdAt: string;
  revokedAt: string | undefined;
}

export interface CreateOperatorDeviceGrantOptions {
  profile: StationDisclosureProfile;
  deviceRef?: string;
  operatorRef?: string;
  ttlSeconds?: number;
  idempotencyKey?: string;
}

export interface ListStationVerificationsOptions {
  /** The previous page's `nextCursor`. */
  after?: string | undefined;
  limit?: number | undefined;
  status?: PublicVerificationStatus | undefined;
}

export interface GetStationDisplayOptions {
  stationId: string;
  displayToken: string;
}

export interface GetStationVerificationDisclosureOptions {
  stationId: string;
  verificationId: string;
  grantToken: string;
}

export interface StationVerificationDisclosure {
  object: "station_verification_disclosure";
  stationId: string;
  verificationId: string;
  profile: StationDisclosureProfile;
  fields: {
    portrait?: string;
    givenName?: string;
    familyName?: string;
    birthDate?: string;
    ageOver18?: boolean;
    ticketValid?: boolean;
  };
  grantedAt: string;
  expiresAt: string;
}

export type PublicCredentialFormat = z.infer<
  typeof PublicCredentialFormatSchema
>;

export type CredentialDefinitionAuthoringFormat = z.infer<
  typeof CredentialDefinitionAuthoringFormatSchema
>;

export type CredentialDefinitionClaim = z.infer<
  typeof CredentialDefinitionClaimSchema
>;

export type CredentialDefinitionClaimType = z.infer<
  typeof CredentialDefinitionClaimTypeSchema
>;

export type CredentialDefinitionClaimItemType = z.infer<
  typeof CredentialDefinitionClaimItemTypeSchema
>;

export type CredentialDefinitionRendering = z.infer<
  typeof CredentialDefinitionRenderingSchema
>;

export type CredentialDefinitionLifecycleStatus = z.infer<
  typeof CredentialDefinitionLifecycleStatusSchema
>;

export type DraftCredentialDefinition = z.infer<
  typeof DraftCredentialDefinitionSchema
>;

export type PublishedCredentialDefinition = z.infer<
  typeof PublishedCredentialDefinitionSchema
>;

export type ArchivedCredentialDefinition = z.infer<
  typeof ArchivedCredentialDefinitionSchema
>;

export type CredentialDefinition = z.infer<typeof CredentialDefinitionSchema>;

export type CredentialDefinitionList = z.infer<
  typeof CredentialDefinitionListSchema
>;

export type OpenId4VcIssuanceStatus = z.infer<
  typeof OpenId4VcIssuanceStatusSchema
>;

export type OpenId4VcIssuanceCredential = z.infer<
  typeof OpenId4VcIssuanceCredentialSchema
>;

export type OpenId4VcIssuanceOffer = z.infer<
  typeof OpenId4VcIssuanceOfferSchema
>;

export type OpenId4VcIssuanceList = z.infer<typeof OpenId4VcIssuanceListSchema>;

export interface CreateOpenId4VcIssuanceOfferOptions {
  credentialDefinitionId: string;
  claims: Record<string, unknown>;
  grantType?: "pre_authorized_code" | "authorization_code";
  issuanceMode?: "InTime";
  credentialValiditySeconds?: number;
  txCode?: string;
  /** Use the offer scheme supported by both customer-controlled and hosted deployments. */
  urlScheme?: "openid-credential-offer://";
  /** Hosted gateway only. Customer-controlled deployments reject offer metadata. */
  metadata?: Record<string, unknown>;
  /**
   * Customer-controlled deployments only. Binds the offer to one user: the
   * wallet gets its code only after that user signs in at the project's
   * sign-in provider and approves. Pass the user's stable ID there (such as
   * the ID token's `sub`). Requires `grantType: "authorization_code"` and
   * user sign-in set up for the project environment. It is never returned.
   */
  expectedSubject?: string;
  /**
   * Customer-controlled deployments only, with the `pre_authorized_code`
   * grant. Only a wallet with a valid attestation from a wallet provider the
   * installation trusts can redeem the offer. Wallet attestation must be
   * switched on for the project environment.
   */
  walletAttestation?: "required";
  /**
   * Customer-controlled deployments only, with the `pre_authorized_code`
   * grant. Restricts the offer to one wallet unit, named by its wallet
   * provider and its entry in that provider's Token Status List. Requires
   * `walletAttestation: "required"`.
   */
  expectedWallet?: {
    providerIssuer: string;
    statusListUri: string;
    statusListIndex: number;
  };
  idempotencyKey: string;
}

export interface CredentialDefinitionClaimInput {
  path: string[];
  mandatory?: boolean;
  displayName?: string;
}

export interface CreateCredentialDefinitionOptions {
  credentialDefinitionId: string;
  vct: string;
  format: CredentialDefinitionAuthoringFormat;
  title: string;
  claims: CredentialDefinitionClaimInput[];
  aliases?: string[];
  rendering?: CredentialDefinitionRendering;
  metadata?: Record<string, PublicJson>;
  idempotencyKey?: string;
  display?: never;
}

export interface CreateCredentialDefinitionDraftOptions {
  credentialDefinitionId: string;
  vct: string;
  format: CredentialDefinitionAuthoringFormat;
  title: string;
  claims?: CredentialDefinitionClaimInput[];
  aliases?: string[];
  rendering?: CredentialDefinitionRendering;
  metadata?: Record<string, PublicJson>;
  idempotencyKey?: string;
  display?: never;
}

export interface CredentialDefinitionDisplayImageInput {
  uri: string;
  altText?: string;
}

export interface CredentialDefinitionSvgTemplateInput {
  uri: string;
  properties?: {
    orientation?: "portrait" | "landscape";
    colorScheme?: "light" | "dark";
    contrast?: "normal" | "high";
  };
}

export interface CredentialDefinitionDisplayInput {
  locale: string;
  name: string;
  description?: string;
  logo?: CredentialDefinitionDisplayImageInput;
  backgroundColor?: string;
  textColor?: string;
  backgroundImage?: CredentialDefinitionDisplayImageInput;
  svgTemplates?: CredentialDefinitionSvgTemplateInput[];
}

export interface CredentialDefinitionClaimDisplayInput {
  locale: string;
  name: string;
  description?: string;
}

export interface CoreCredentialDefinitionClaimInput {
  path: string[];
  type?: CredentialDefinitionClaimType;
  mandatory?: boolean;
  display?: CredentialDefinitionClaimDisplayInput[];
  maxLength?: number;
  items?: CredentialDefinitionClaimItemType;
  maxItems?: number;
  maxBytes?: number;
  svgId?: string;
}

export interface CredentialDefinitionValidityInput {
  durationSeconds?: number;
  notBeforeClaim?: string;
  expiresClaim?: string;
  maxSeconds?: number;
  boundedBySignerCertificate?: boolean;
}

export interface CredentialDefinitionUniquenessInput {
  claims: string[][];
}

/**
 * The customer-controlled create shape. Those deployments publish the
 * definition at once and give it a vct under the project's issuer when none
 * is given.
 */
export interface CreateCoreCredentialDefinitionOptions {
  credentialDefinitionId: string;
  vct?: string;
  format?: "dc+sd-jwt";
  display: CredentialDefinitionDisplayInput[];
  claims: CoreCredentialDefinitionClaimInput[];
  validity?: CredentialDefinitionValidityInput;
  uniqueness?: CredentialDefinitionUniquenessInput;
  aliases?: string[];
  metadata?: Record<string, PublicJsonValue>;
  idempotencyKey?: string;
  title?: never;
  rendering?: never;
}

/** The customer-controlled update shape; omitted members keep their value. */
export interface UpdateCoreCredentialDefinitionOptions {
  vct?: string;
  display?: CredentialDefinitionDisplayInput[];
  claims?: CoreCredentialDefinitionClaimInput[];
  validity?: CredentialDefinitionValidityInput;
  uniqueness?: CredentialDefinitionUniquenessInput;
  aliases?: string[];
  metadata?: Record<string, PublicJsonValue>;
  format?: never;
  title?: never;
  rendering?: never;
}

export type UpdateCredentialDefinitionOptions =
  | (Partial<
      Omit<
        CreateCredentialDefinitionDraftOptions,
        "credentialDefinitionId" | "idempotencyKey"
      >
    > & {
      validity?: never;
      uniqueness?: never;
    })
  | UpdateCoreCredentialDefinitionOptions;

export interface ListCredentialDefinitionsOptions {
  /**
   * Hosted deployments only. Customer-controlled deployments ignore it and
   * list published and archived definitions together; filter `data` instead.
   */
  lifecycleStatus?: CredentialDefinitionLifecycleStatus;
  /**
   * Customer-controlled deployments only: definitions per page, 1 to 100.
   * Hosted deployments refuse it.
   */
  limit?: number | undefined;
  /**
   * Customer-controlled deployments only: the previous page's `nextCursor`.
   * Hosted deployments refuse it.
   */
  cursor?: string | undefined;
}

export interface ListOpenId4VcIssuanceOptions {
  limit?: number | undefined;
  /** The previous page's `nextCursor`. */
  cursor?: string | undefined;
}

export interface UpdateOpenId4VcIssuanceOptions {
  claims?: Record<string, unknown>;
  credentialSubject?: Record<string, unknown>;
}

export class AuthboundClientError extends Error {
  readonly code: string;
  readonly statusCode?: number;
  readonly details?: unknown;
  /** The request field the API error is about, when it names one. */
  readonly param?: string;
  /**
   * A stable reason code that narrows the error on `param`, such as
   * `profile_not_enabled`. Absent when the API gives no narrower reason.
   */
  readonly detail?: string;
  /** The API's `x-request-id` for the failed request. Quote it to support. */
  readonly requestId?: string;

  constructor(
    message: string,
    code: string,
    statusCode?: number,
    details?: unknown,
    options?: {
      cause?: unknown;
      param?: string;
      detail?: string;
      requestId?: string;
    }
  ) {
    super(
      message,
      options?.cause === undefined ? undefined : { cause: options.cause }
    );
    this.name = "AuthboundClientError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    if (options?.param !== undefined) {
      this.param = options.param;
    }
    if (options?.detail !== undefined) {
      this.detail = options.detail;
    }
    if (options?.requestId !== undefined) {
      this.requestId = options.requestId;
    }
  }
}

function normalizeVerificationStatus(status: string): PublicVerificationStatus {
  const parsed = VerificationProgressStatusSchema.safeParse(status);
  if (!parsed.success) {
    throw new AuthboundClientError(
      `Invalid verification status from API: ${status}`,
      "INVALID_RESPONSE"
    );
  }
  return parsed.data;
}

function mapClientAction(
  action: z.infer<typeof VerificationSchema>["client_action"]
): VerificationClientAction | undefined {
  if (!action) {
    return;
  }

  return {
    kind: action.kind,
    data: action.data,
    ...(action.expires_at ? { expiresAt: action.expires_at } : {}),
  };
}

function rejectTerminalWalletHandoff(
  status: PublicVerificationStatus,
  action: unknown
): void {
  if (
    action &&
    TERMINAL_VERIFICATION_PROGRESS_STATUSES.some(
      (terminalStatus) => terminalStatus === status
    )
  ) {
    throw new AuthboundClientError(
      "Invalid response from API",
      "INVALID_RESPONSE",
      undefined,
      {
        message:
          "Verification client_action is not allowed for terminal verification status",
      }
    );
  }
}

function mapVerification(
  raw: z.infer<typeof VerificationSchema>
): Verification {
  const status = normalizeVerificationStatus(raw.status);
  rejectTerminalWalletHandoff(status, raw.client_action);

  return {
    object: raw.object,
    id: raw.id,
    status,
    policyId: raw.policy_id ?? undefined,
    policyHash: raw.policy_hash ?? undefined,
    provider: raw.provider ?? undefined,
    envMode: raw.env_mode ?? undefined,
    createdAt: raw.created_at ?? undefined,
    expiresAt: raw.expires_at ?? undefined,
    terminalAt: raw.terminal_at ?? undefined,
    failureCode: raw.failure_code ?? undefined,
    failureReason: raw.failure_reason ?? undefined,
    clientAction: mapClientAction(raw.client_action),
    verificationUrl: raw.verification_url ?? undefined,
    customerUserRef: raw.customer_user_ref ?? undefined,
    metadata: raw.metadata ?? undefined,
  };
}

function mapCreateVerification(
  raw: z.infer<typeof CreateVerificationResponseSchema>
): Verification {
  return {
    ...mapVerification(raw),
    clientToken: raw.client_token,
    returnUrl: raw.return_url ?? undefined,
  };
}

function mapPolicy(raw: z.infer<typeof PolicySchema>): Policy {
  return {
    object: raw.object,
    id: raw.id,
    name: raw.name,
    description: raw.description ?? undefined,
    purpose: raw.purpose ?? undefined,
    targetType: raw.target_type ?? undefined,
    attestationType: raw.attestation_type ?? undefined,
    credentialDefinitionId: raw.credential_definition_id ?? undefined,
    vct: raw.vct ?? undefined,
    ecosystem: raw.ecosystem ?? undefined,
    format: raw.format ?? undefined,
    profile: raw.profile,
    authorizationRequestScheme: raw.authorization_request_scheme,
    requestedClaims: raw.requested_claims,
    returnAttrs: raw.return_attrs,
    status: raw.status,
    verificationConfigId: raw.verification_config_id ?? undefined,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

function mapWalletProfile(
  raw: z.infer<typeof WalletProfileSchema>
): WalletProfile {
  return {
    object: raw.object,
    id: raw.id,
    status: raw.status,
    formats: raw.formats,
    authorizationRequestSchemes: raw.authorization_request_schemes,
  };
}

function mapVerificationStatus(
  raw: z.infer<typeof VerificationStatusSchema>
): VerificationStatus {
  const status = normalizeVerificationStatus(raw.status);
  rejectTerminalWalletHandoff(status, raw.client_action);

  return {
    object: raw.object,
    id: raw.id,
    status,
    failureCode: raw.failure_code ?? undefined,
    clientAction: mapClientAction(raw.client_action),
    returnUrl: raw.return_url ?? undefined,
  };
}

function mapSignedVerificationResult(
  raw: z.infer<typeof VerificationResultSchema>
): SignedVerificationResult {
  return {
    verificationId: raw.verification_id,
    status: raw.status,
    resultToken: raw.result_token,
    failureCode: raw.failure_code ?? undefined,
    claimsStatus: raw.claims_status,
    claims: raw.claims,
    claimsSalt: raw.claims_salt,
  };
}

function mapStation(raw: z.infer<typeof StationSchema>): Station {
  return {
    object: raw.object,
    id: raw.id,
    projectId: raw.project_id,
    envMode: raw.env_mode,
    status: raw.status,
    policyRef: raw.policy_ref,
    policyHash: raw.policy_hash ?? undefined,
    label: raw.label ?? undefined,
    createdAt: raw.created_at,
    expiresAt: raw.expires_at ?? undefined,
    closedAt: raw.closed_at ?? undefined,
    entry: {
      entryUrl: raw.entry.entry_url ?? undefined,
      qrPayload: raw.entry.qr_payload ?? undefined,
      nfcPayload: raw.entry.nfc_payload ?? undefined,
      tokenExpiresAt: raw.entry.token_expires_at,
    },
    display: {
      entryDisplayUrl: raw.display.entry_display_url ?? undefined,
      operatorConsoleUrl: raw.display.operator_console_url ?? undefined,
      tokenRotatedAt: raw.display.token_rotated_at,
    },
    ticket: raw.ticket
      ? {
          eventId: raw.ticket.event_id,
          eventName: raw.ticket.event_name ?? undefined,
          validFrom: raw.ticket.valid_from ?? undefined,
          validUntil: raw.ticket.valid_until ?? undefined,
        }
      : undefined,
    dashboardUrl: raw.dashboard_url,
    settings: {
      allowConcurrent: raw.settings.allow_concurrent,
      ttlSeconds: raw.settings.ttl_seconds ?? undefined,
    },
  };
}

function mapStationVerification(
  raw: z.infer<typeof StationVerificationSchema>
): StationVerification {
  return {
    object: raw.object,
    stationId: raw.station_id,
    verificationId: raw.verification_id,
    envMode: raw.env_mode,
    status: normalizeVerificationStatus(raw.status),
    createdAt: raw.created_at,
    terminalAt: raw.terminal_at ?? undefined,
    transport: raw.transport,
    clientRef: raw.client_ref ?? undefined,
    failureCode: raw.failure_code ?? undefined,
    outcomeReason: raw.outcome_reason ?? undefined,
    assertions: raw.assertions,
  };
}

function mapStationDisplayStation(
  raw: z.infer<typeof StationDisplayStationSchema>
): StationDisplayStation {
  return {
    object: raw.object,
    id: raw.id,
    status: raw.status,
    label: raw.label ?? undefined,
    entry: {
      entryUrl: raw.entry.entry_url ?? undefined,
      qrPayload: raw.entry.qr_payload ?? undefined,
      nfcPayload: raw.entry.nfc_payload ?? undefined,
      tokenExpiresAt: raw.entry.token_expires_at,
    },
    ticket: raw.ticket
      ? {
          eventId: raw.ticket.event_id,
          eventName: raw.ticket.event_name ?? undefined,
          validFrom: raw.ticket.valid_from ?? undefined,
          validUntil: raw.ticket.valid_until ?? undefined,
        }
      : undefined,
  };
}

function mapStationEvent(
  raw: z.infer<typeof StationEventListSchema>["data"][number]
): StationEvent {
  return {
    id: raw.id,
    type: raw.type,
    cursor: raw.cursor,
    createdAt: raw.created_at,
    data: raw.data,
  };
}

function mapOperatorDeviceGrant(
  raw: z.infer<typeof OperatorDeviceGrantSchema>
): OperatorDeviceGrant {
  return {
    object: raw.object,
    id: raw.id,
    stationId: raw.station_id,
    profile: raw.profile,
    token: raw.token,
    expiresAt: raw.expires_at,
    createdAt: raw.created_at,
    revokedAt: raw.revoked_at ?? undefined,
  };
}

function mapStationVerificationDisclosure(
  raw: z.infer<typeof StationVerificationDisclosureSchema>
): StationVerificationDisclosure {
  return {
    object: raw.object,
    stationId: raw.station_id,
    verificationId: raw.verification_id,
    profile: raw.profile,
    fields: {
      portrait: raw.fields.portrait,
      givenName: raw.fields.given_name,
      familyName: raw.fields.family_name,
      birthDate: raw.fields.birth_date,
      ageOver18: raw.fields.age_over_18,
      ticketValid: raw.fields.ticket_valid,
    },
    grantedAt: raw.granted_at,
    expiresAt: raw.expires_at,
  };
}

// ============================================================================
// AuthboundClient Class
// ============================================================================

export class AuthboundClient {
  // A private field keeps the key out of console.log, util.inspect and JSON.
  readonly #apiKey: string;
  private readonly apiUrl: string;
  private readonly timeout: number;
  private readonly debug: boolean;
  private readonly resultIssuer: string;
  private resultKeys: JWTVerifyGetKey | undefined;

  /**
   * Verification APIs.
   */
  readonly verifications: VerificationsApi;

  /**
   * Calls that work with a test key only.
   */
  readonly testHelpers: TestHelpersApi;

  /**
   * Verification Policy APIs.
   */
  readonly policies: PoliciesApi;

  /**
   * Wallet profile APIs. Customer-controlled deployments only.
   */
  readonly walletProfiles: WalletProfilesApi;

  /**
   * Verification Station APIs.
   */
  readonly stations: StationsApi;

  /**
   * Webhooks API for signature verification.
   */
  readonly webhooks: WebhooksApi;

  /**
   * Issuer configuration APIs.
   */
  readonly issuer: IssuerApi;

  /**
   * OpenID4VC issuance APIs.
   */
  readonly openId4Vc: OpenId4VcApi;

  constructor(config: AuthboundClientConfig) {
    if (!config.apiKey) {
      throw new AuthboundClientError("API key is required", "MISSING_API_KEY");
    }

    if (!validateApiKeyFormat(config.apiKey)) {
      throw new AuthboundClientError(
        'Invalid API key format. API key must start with "sk_test_" or "sk_live_".',
        "INVALID_API_KEY_FORMAT"
      );
    }

    this.#apiKey = config.apiKey;
    this.apiUrl = parseApiUrl(config.apiUrl);
    this.timeout = config.timeout ?? DEFAULT_TIMEOUT;
    this.debug = config.debug ?? false;
    this.resultIssuer = config.resultIssuer ?? new URL(this.apiUrl).origin;

    // Initialize sub-APIs
    this.verifications = new VerificationsApi(this);
    this.testHelpers = new TestHelpersApi(this);
    this.policies = new PoliciesApi(this);
    this.walletProfiles = new WalletProfilesApi(this);
    this.stations = new StationsApi(this);
    this.webhooks = new WebhooksApi();
    this.issuer = new IssuerApi(this);
    this.openId4Vc = new OpenId4VcApi(this);
  }

  /**
   * The result signing keys from `/v1/jwks`, fetched on first use and cached
   * by jose, and the expected result token issuer.
   * @internal
   */
  resultTokenTrust(): { keys: JWTVerifyGetKey; issuer: string } {
    this.resultKeys ??= createRemoteJWKSet(new URL(`${this.apiUrl}/v1/jwks`));
    return { keys: this.resultKeys, issuer: this.resultIssuer };
  }

  /**
   * Make an authenticated request to the Authbound API.
   * @internal
   */
  async request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    options?: {
      headers?: Record<string, string>;
      includeApiKey?: boolean;
    }
  ): Promise<T> {
    const url = `${this.apiUrl}${path}`;
    const safeUrl = redactRequestUrl(url);

    if (this.debug) {
      console.log(`[AuthboundClient] ${method} ${safeUrl}`);
    }

    // Create AbortController for timeout
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    const fetchOptions: RequestInit = {
      method,
      headers: {
        "Content-Type": "application/json",
        [AUTHBOUND_API_VERSION_HEADER]: AUTHBOUND_API_VERSION,
        [AUTHBOUND_CONTRACT_REVISION_HEADER]: AUTHBOUND_CONTRACT_REVISION,
        ...(options?.includeApiKey === false
          ? {}
          : { "X-Authbound-Key": this.#apiKey }),
        ...(options?.headers ?? {}),
      },
      signal: controller.signal,
    };

    if (body !== undefined) {
      fetchOptions.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await fetch(url, fetchOptions);
    } catch (error) {
      clearTimeout(timeoutId);
      if (error instanceof Error && error.name === "AbortError") {
        throw new AuthboundClientError(
          `Request timed out after ${this.timeout}ms`,
          "TIMEOUT",
          408
        );
      }
      throw networkError(this.apiUrl, error);
    }

    try {
      if (!response.ok) {
        const errorBody = parseResponseText(await response.text());
        if (this.debug) {
          console.error(
            `[AuthboundClient] Error ${response.status}:`,
            summarizeForDebug(errorBody)
          );
        }
        throw apiErrorFromResponse(response, errorBody);
      }

      const data = await response.json();

      if (this.debug) {
        console.log("[AuthboundClient] Response:", summarizeForDebug(data));
      }

      return data as T;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new AuthboundClientError(
          `Request timed out after ${this.timeout}ms`,
          "TIMEOUT",
          408
        );
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /** Keeps the key out of `JSON.stringify(client)`. */
  toJSON(): { apiUrl: string } {
    return { apiUrl: this.apiUrl };
  }

  /**
   * Get the configured API URL.
   */
  getApiUrl(): string {
    return this.apiUrl;
  }

  /**
   * Get the configured API key.
   */
  getApiKey(): string {
    return this.#apiKey;
  }
}

function parseApiResponse<T>(schema: z.ZodSchema<T>, response: unknown): T;
function parseApiResponse<T, R>(
  schema: z.ZodSchema<T>,
  response: unknown,
  mapper: (parsed: T) => R
): R;
function parseApiResponse<T, R>(
  schema: z.ZodSchema<T>,
  response: unknown,
  mapper?: (parsed: T) => R
): T | R {
  const parsed = schema.safeParse(response);
  if (!parsed.success) {
    throw new AuthboundClientError(
      "Invalid response from API",
      "INVALID_RESPONSE",
      undefined,
      parsed.error.format()
    );
  }
  return mapper ? mapper(parsed.data) : parsed.data;
}

function buildQueryString(
  params: Record<string, string | number | undefined>
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, String(value));
    }
  }
  const queryString = search.toString();
  return queryString ? `?${queryString}` : "";
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value);
}

function assertCreateOfferIdentifier(
  options: CreateOpenId4VcIssuanceOfferOptions
): void {
  if ("vct" in options) {
    throw new AuthboundClientError(
      "createOffer no longer accepts vct. Use credentialDefinitionId.",
      "VALIDATION_ERROR",
      400
    );
  }
  if (
    typeof options.credentialDefinitionId !== "string" ||
    !options.credentialDefinitionId.trim()
  ) {
    throw new AuthboundClientError(
      "credentialDefinitionId is required",
      "VALIDATION_ERROR",
      400
    );
  }
}

function assertNonEmpty(value: string, field: string): void {
  if (!value.trim()) {
    throw new AuthboundClientError(
      `${field} is required`,
      "VALIDATION_ERROR",
      400
    );
  }
}

function assertBrowserStatusCredentials(options: {
  clientToken: string;
  publishableKey: string;
}): void {
  assertNonEmpty(options.clientToken, "clientToken");
  assertNonEmpty(options.publishableKey, "publishableKey");
}

function assertProviderPreference(
  value: ProviderPreference | undefined
): ProviderPreference | undefined {
  if (value === undefined) {
    return;
  }

  const parsed = ProviderPreferenceSchema.safeParse(value);
  if (!parsed.success) {
    throw new AuthboundClientError(
      'provider must be "auto" or "eudi"',
      "VALIDATION_ERROR",
      400,
      parsed.error.format()
    );
  }

  return parsed.data;
}

function assertNoLegacyReturnAttrs(options: CreatePolicyOptions): void {
  if ("returnAttrs" in options) {
    throw new AuthboundClientError(
      "returnAttrs is no longer accepted: selected claims are requested, required, and returned together",
      "VALIDATION_ERROR",
      400
    );
  }
}

const policyClaimAliases = new Map([
  ["birthdate", "birth_date"],
  ["date_of_birth", "birth_date"],
  ["nationalities", "nationality"],
  ["driving_privileges", "driving_license"],
  ["age_equal_or_over.18", "age_over_18"],
]);
const policyClaimNameSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((name) => name.trim().length > 0);
const policyRequestedClaimsSchema = z
  .array(
    z.union([
      policyClaimNameSchema,
      z.object({
        claim: policyClaimNameSchema,
        values: z
          .array(
            z.union([
              z.string().max(2048),
              z
                .number()
                .int()
                .min(Number.MIN_SAFE_INTEGER)
                .max(Number.MAX_SAFE_INTEGER),
              z.boolean(),
            ])
          )
          .min(1)
          .max(100)
          .optional(),
      }),
    ])
  )
  .min(1)
  .max(256)
  .superRefine((claims, context) => {
    const seen = new Set<string>();
    for (const [index, claim] of claims.entries()) {
      const name = (typeof claim === "string" ? claim : claim.claim).trim();
      const key = policyClaimAliases.get(name) ?? name;
      if (seen.has(key)) {
        context.addIssue({
          code: "custom",
          path: [index],
          message: `Duplicate output claim: ${key}`,
        });
      }
      seen.add(key);
      if (
        (key === "age_over_18" || key === "ticket_valid") &&
        typeof claim !== "string" &&
        claim.values?.some((value) => value !== true)
      ) {
        context.addIssue({
          code: "custom",
          path: [index, "values"],
          message: `${key} requires true`,
        });
      }
    }
  });

function parsePolicyRequestedClaims(value: unknown): PolicyRequestedClaim[] {
  const parsed = policyRequestedClaimsSchema.safeParse(value);
  if (!parsed.success) {
    throw new AuthboundClientError(
      "Invalid requestedClaims: select unique claims and use string, safe integer, or boolean values",
      "VALIDATION_ERROR",
      400,
      parsed.error.format()
    );
  }
  return parsed.data;
}

function assertCreatePolicyTarget(options: CreatePolicyOptions): void {
  const targetCount = [
    options.attestationType,
    options.credentialDefinitionId,
    options.vct,
  ].filter(Boolean).length;
  if (targetCount !== 1) {
    throw new AuthboundClientError(
      "Exactly one of attestationType, credentialDefinitionId, or vct is required",
      "VALIDATION_ERROR",
      400
    );
  }

  if (options.attestationType && !(options.ecosystem && options.format)) {
    throw new AuthboundClientError(
      "Built-in attestation policies require ecosystem and format",
      "VALIDATION_ERROR",
      400
    );
  }

  if (
    !options.attestationType &&
    options.format &&
    options.format !== "dc+sd-jwt"
  ) {
    throw new AuthboundClientError(
      "Custom credential policies only support dc+sd-jwt",
      "VALIDATION_ERROR",
      400
    );
  }
}

function assertVerificationProviderOptions(
  value: VerificationProviderOptions | undefined
): VerificationProviderOptions | undefined {
  if (value === undefined) {
    return;
  }

  const parsed = VerificationProviderOptionsSchema.safeParse(value);
  if (!parsed.success) {
    throw new AuthboundClientError(
      "providerOptions is invalid",
      "VALIDATION_ERROR",
      400,
      parsed.error.format()
    );
  }

  return parsed.data;
}

function mapVerificationProviderOptions(
  value: VerificationProviderOptions | undefined
): Record<string, unknown> | undefined {
  const providerOptions = assertVerificationProviderOptions(value);
  if (!providerOptions?.eudi) {
    return;
  }

  const { eudi } = providerOptions;
  const mappedEudi: Record<string, unknown> = {};
  if (eudi.responseMode) mappedEudi.response_mode = eudi.responseMode;
  if (eudi.expectedOrigins) mappedEudi.expected_origins = eudi.expectedOrigins;
  if (eudi.jarMode) mappedEudi.jar_mode = eudi.jarMode;
  if (eudi.requestUriMethod) {
    mappedEudi.request_uri_method = eudi.requestUriMethod;
  }
  if (eudi.authorizationRequestScheme) {
    mappedEudi.authorization_request_scheme = eudi.authorizationRequestScheme;
  }
  if (eudi.authorizationRequestUri) {
    mappedEudi.authorization_request_uri = eudi.authorizationRequestUri;
  }
  if (typeof eudi.stripTrustedAuthoritiesForWallet === "boolean") {
    mappedEudi.strip_trusted_authorities_for_wallet =
      eudi.stripTrustedAuthoritiesForWallet;
  }
  if (eudi.verifierAttestations) {
    mappedEudi.verifier_attestations = eudi.verifierAttestations;
  }
  if (eudi.profile) mappedEudi.profile = eudi.profile;

  return { eudi: mappedEudi };
}

function assertCredentialDefinitionAuthoringFormat(format: string): void {
  if (!CredentialDefinitionAuthoringFormatSchema.safeParse(format).success) {
    throw new AuthboundClientError(
      "Unsupported credential definition format",
      "VALIDATION_ERROR",
      400
    );
  }
}

// display selects the customer-controlled shape, which refuses the hosted-only
// title and rendering, so a mixed body could not succeed on either deployment.
function assertCoreDefinitionDisplay(options: {
  display?: CredentialDefinitionDisplayInput[];
  title?: unknown;
  rendering?: unknown;
}): void {
  if (options.title !== undefined || options.rendering !== undefined) {
    throw new AuthboundClientError(
      "display cannot be combined with title or rendering",
      "VALIDATION_ERROR",
      400
    );
  }
  if (!Array.isArray(options.display) || options.display.length === 0) {
    throw new AuthboundClientError(
      "display must have at least one entry",
      "VALIDATION_ERROR",
      400
    );
  }
}

function parseResponseText(text: string): unknown {
  if (!text) {
    return "";
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// The API's format for `detail`, a reason code. Anything else could be free text.
const ERROR_DETAIL_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

function apiErrorFromResponse(
  response: Response,
  body: unknown
): AuthboundClientError {
  const publicError =
    isRecord(body) && body.object === "error" ? body : undefined;
  const details = PublicErrorDetailsSchema.safeParse(publicError?.details);
  const requestId = response.headers.get("x-request-id");
  return new AuthboundClientError(
    typeof publicError?.message === "string"
      ? redactSensitiveText(publicError.message)
      : `API request failed: ${response.status} ${response.statusText}`,
    typeof publicError?.code === "string" ? publicError.code : "API_ERROR",
    response.status,
    details.success ? details.data : undefined,
    {
      ...(typeof publicError?.param === "string"
        ? { param: redactSensitiveText(publicError.param) }
        : {}),
      ...(typeof publicError?.detail === "string" &&
      ERROR_DETAIL_PATTERN.test(publicError.detail)
        ? { detail: publicError.detail }
        : {}),
      ...(requestId ? { requestId } : {}),
    }
  );
}

function networkError(apiUrl: string, cause: unknown): AuthboundClientError {
  const reason =
    cause instanceof Error && cause.cause instanceof Error
      ? cause.cause.message
      : cause instanceof Error
        ? cause.message
        : String(cause);
  return new AuthboundClientError(
    `Could not reach the Authbound API at ${apiUrl}: ${redactSensitiveText(reason)}. Check apiUrl and your network.`,
    "NETWORK_ERROR",
    undefined,
    undefined,
    { cause }
  );
}

/**
 * The API base URL without a trailing slash. Throws when it is missing or is
 * not an absolute http(s) URL, so a typo fails here and not on the first call.
 */
function parseApiUrl(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new AuthboundClientError(
      "apiUrl is required. Set it to the Authbound API host your key belongs to, for example apiUrl: process.env.AUTHBOUND_API_URL. A key works only on the host that issued it.",
      "MISSING_API_URL"
    );
  }
  let url: URL | undefined;
  try {
    url = new URL(value.trim());
  } catch {
    url = undefined;
  }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new AuthboundClientError(
      `apiUrl must be an absolute http(s) URL such as https://api.example.com, got "${redactSensitiveText(value)}"`,
      "INVALID_API_URL"
    );
  }
  if (url.search || url.hash || url.username || url.password) {
    throw new AuthboundClientError(
      "apiUrl must not contain credentials, a query or a fragment",
      "INVALID_API_URL"
    );
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/**
 * The API base URL for server routes: `configured`, else the
 * `AUTHBOUND_API_URL` environment variable, without a trailing slash.
 *
 * @throws AuthboundClientError `MISSING_API_URL` when neither is set,
 *   `INVALID_API_URL` when the value is not an absolute http(s) URL.
 */
export function resolveApiUrl(configured?: string): string {
  const value = configured ?? process.env.AUTHBOUND_API_URL;
  if (!value) {
    throw new AuthboundClientError(
      "apiUrl is required. Set AUTHBOUND_API_URL, or the API URL in your Authbound config, to the API host your key belongs to. A key works only on the host that issued it.",
      "MISSING_API_URL"
    );
  }
  return parseApiUrl(value);
}

/**
 * `fetch` against the Authbound API. A request that cannot be sent throws
 * `AuthboundClientError` `NETWORK_ERROR` naming the host, not a bare TypeError.
 */
export async function fetchAuthboundApi(
  apiUrl: string,
  path: string,
  init?: RequestInit
): Promise<Response> {
  try {
    return await fetch(`${apiUrl}${path}`, init);
  } catch (error) {
    throw networkError(apiUrl, error);
  }
}

// ============================================================================
// Issuer API
// ============================================================================

class IssuerApi {
  readonly credentialDefinitions: CredentialDefinitionsApi;

  constructor(client: AuthboundClient) {
    this.credentialDefinitions = new CredentialDefinitionsApi(client);
  }
}

class CredentialDefinitionsApi {
  constructor(private readonly client: AuthboundClient) {}

  async list(
    options?: ListCredentialDefinitionsOptions
  ): Promise<CredentialDefinitionList> {
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/issuer/credential-definitions${buildQueryString({
        lifecycle_status: options?.lifecycleStatus,
        limit: options?.limit,
        cursor: options?.cursor,
      })}`
    );
    return parseApiResponse(CredentialDefinitionListSchema, response);
  }

  async get(credentialDefinitionId: string): Promise<CredentialDefinition> {
    assertNonEmpty(credentialDefinitionId, "credentialDefinitionId");
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/issuer/credential-definitions/${encodePathSegment(credentialDefinitionId)}`
    );
    return parseApiResponse(CredentialDefinitionSchema, response);
  }

  /**
   * Creates a published definition. Options with `display` use the
   * customer-controlled shape and are sent as given; options without it use
   * the hosted shape.
   */
  async create(
    options:
      | CreateCredentialDefinitionOptions
      | CreateCoreCredentialDefinitionOptions
  ): Promise<PublishedCredentialDefinition> {
    assertNonEmpty(options.credentialDefinitionId, "credentialDefinitionId");
    let body: unknown;
    if (options.display !== undefined) {
      assertCoreDefinitionDisplay(options);
      if (options.vct !== undefined) {
        assertNonEmpty(options.vct, "vct");
      }
      const { idempotencyKey: _idempotencyKey, ...coreBody } = options;
      body = coreBody;
    } else {
      assertNonEmpty(options.vct, "vct");
      assertNonEmpty(options.title, "title");
      assertCredentialDefinitionAuthoringFormat(options.format);
      const { idempotencyKey: _idempotencyKey, ...hostedBody } = options;
      body = { ...hostedBody, lifecycleStatus: "published" };
    }
    const { idempotencyKey } = options;
    const response = await this.client.request<unknown>(
      "POST",
      "/v1/issuer/credential-definitions",
      body,
      {
        headers: idempotencyKey
          ? { "Idempotency-Key": idempotencyKey }
          : undefined,
      }
    );
    return parseApiResponse(PublishedCredentialDefinitionSchema, response);
  }

  /**
   * @deprecated The API has no drafts and refuses this request. Call
   * `create()` with `display` instead: it publishes the definition at once.
   * `createDraft()` will be removed in a future minor release.
   */
  async createDraft(
    options: CreateCredentialDefinitionDraftOptions
  ): Promise<DraftCredentialDefinition> {
    if (options.display !== undefined) {
      throw new AuthboundClientError(
        "createDraft does not accept display: definitions with display are published by create",
        "VALIDATION_ERROR",
        400
      );
    }
    assertNonEmpty(options.credentialDefinitionId, "credentialDefinitionId");
    assertNonEmpty(options.vct, "vct");
    assertNonEmpty(options.title, "title");
    assertCredentialDefinitionAuthoringFormat(options.format);
    const { idempotencyKey, ...body } = options;
    const response = await this.client.request<unknown>(
      "POST",
      "/v1/issuer/credential-definitions",
      { ...body, lifecycleStatus: "draft" },
      {
        headers: idempotencyKey
          ? { "Idempotency-Key": idempotencyKey }
          : undefined,
      }
    );
    return parseApiResponse(DraftCredentialDefinitionSchema, response);
  }

  /**
   * @deprecated The API publishes a definition when it is created and no
   * longer serves this route. Call `create()` with `display` instead.
   * `publish()` will be removed in a future minor release.
   */
  async publish(
    credentialDefinitionId: string,
    options?: { idempotencyKey?: string }
  ): Promise<PublishedCredentialDefinition> {
    assertNonEmpty(credentialDefinitionId, "credentialDefinitionId");
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/issuer/credential-definitions/${encodePathSegment(credentialDefinitionId)}/publish`,
      undefined,
      {
        headers: options?.idempotencyKey
          ? { "Idempotency-Key": options.idempotencyKey }
          : undefined,
      }
    );
    return parseApiResponse(PublishedCredentialDefinitionSchema, response);
  }

  /**
   * Publishes a new version of the definition. An older API deployment that
   * still has drafts can return a draft.
   */
  async update(
    credentialDefinitionId: string,
    options: UpdateCredentialDefinitionOptions
  ): Promise<CredentialDefinition> {
    assertNonEmpty(credentialDefinitionId, "credentialDefinitionId");
    if (options.display !== undefined) {
      assertCoreDefinitionDisplay(options);
    }
    const body = {
      ...(options.vct !== undefined ? { vct: options.vct } : {}),
      ...(options.format !== undefined ? { format: options.format } : {}),
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.claims !== undefined ? { claims: options.claims } : {}),
      ...(options.aliases !== undefined ? { aliases: options.aliases } : {}),
      ...(options.rendering !== undefined
        ? { rendering: options.rendering }
        : {}),
      ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
      ...(options.display !== undefined ? { display: options.display } : {}),
      ...(options.validity !== undefined ? { validity: options.validity } : {}),
      ...(options.uniqueness !== undefined
        ? { uniqueness: options.uniqueness }
        : {}),
    };
    if (Object.keys(body).length === 0) {
      throw new AuthboundClientError(
        "At least one credential definition field is required",
        "VALIDATION_ERROR",
        400
      );
    }
    if (body.format) {
      assertCredentialDefinitionAuthoringFormat(body.format);
    }
    const response = await this.client.request<unknown>(
      "PATCH",
      `/v1/issuer/credential-definitions/${encodePathSegment(credentialDefinitionId)}`,
      body
    );
    return parseApiResponse(CredentialDefinitionSchema, response);
  }

  async archive(
    credentialDefinitionId: string
  ): Promise<ArchivedCredentialDefinition> {
    assertNonEmpty(credentialDefinitionId, "credentialDefinitionId");
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/issuer/credential-definitions/${encodePathSegment(credentialDefinitionId)}/archive`
    );
    return parseApiResponse(ArchivedCredentialDefinitionSchema, response);
  }
}

// ============================================================================
// OpenID4VC API
// ============================================================================

class OpenId4VcApi {
  readonly issuance: OpenId4VcIssuanceApi;

  constructor(client: AuthboundClient) {
    this.issuance = new OpenId4VcIssuanceApi(client);
  }
}

class OpenId4VcIssuanceApi {
  constructor(private readonly client: AuthboundClient) {}

  async createOffer(
    options: CreateOpenId4VcIssuanceOfferOptions
  ): Promise<OpenId4VcIssuanceOffer> {
    assertCreateOfferIdentifier(options);
    const { idempotencyKey, ...body } = options;
    if (typeof idempotencyKey !== "string" || !idempotencyKey.trim()) {
      throw new AuthboundClientError(
        "idempotencyKey is required",
        "VALIDATION_ERROR",
        400
      );
    }
    if (
      body.urlScheme !== undefined &&
      body.urlScheme !== "openid-credential-offer://"
    ) {
      throw new AuthboundClientError(
        "urlScheme must be openid-credential-offer://",
        "VALIDATION_ERROR",
        400
      );
    }
    const response = await this.client.request<unknown>(
      "POST",
      "/v1/openid4vc/issuance/offer",
      body,
      { headers: { "Idempotency-Key": idempotencyKey } }
    );
    return parseApiResponse(OpenId4VcIssuanceOfferSchema, response);
  }

  async list(
    options?: ListOpenId4VcIssuanceOptions
  ): Promise<OpenId4VcIssuanceList> {
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/openid4vc/issuance${buildQueryString({
        limit: options?.limit,
        cursor: options?.cursor,
      })}`
    );
    return parseApiResponse(OpenId4VcIssuanceListSchema, response);
  }

  async get(issuanceId: string): Promise<OpenId4VcIssuanceOffer> {
    assertNonEmpty(issuanceId, "issuanceId");
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/openid4vc/issuance/${encodePathSegment(issuanceId)}`
    );
    return parseApiResponse(OpenId4VcIssuanceOfferSchema, response);
  }

  /** Hosted gateway only. Customer-controlled deployments reject updates to existing offers. */
  async update(
    issuanceId: string,
    options: UpdateOpenId4VcIssuanceOptions
  ): Promise<OpenId4VcIssuanceOffer> {
    assertNonEmpty(issuanceId, "issuanceId");
    const response = await this.client.request<unknown>(
      "PATCH",
      `/v1/openid4vc/issuance/${encodePathSegment(issuanceId)}`,
      options
    );
    return parseApiResponse(OpenId4VcIssuanceOfferSchema, response);
  }

  async cancel(issuanceId: string): Promise<OpenId4VcIssuanceOffer> {
    assertNonEmpty(issuanceId, "issuanceId");
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/openid4vc/issuance/${encodePathSegment(issuanceId)}/cancel`
    );
    return parseApiResponse(OpenId4VcIssuanceOfferSchema, response);
  }

  async revoke(issuanceId: string): Promise<OpenId4VcIssuanceOffer> {
    assertNonEmpty(issuanceId, "issuanceId");
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/openid4vc/issuance/${encodePathSegment(issuanceId)}/revoke`
    );
    return parseApiResponse(OpenId4VcIssuanceOfferSchema, response);
  }
}

// ============================================================================
// Verifications API
// ============================================================================

class PoliciesApi {
  constructor(private readonly client: AuthboundClient) {}

  async create(options: CreatePolicyOptions): Promise<Policy> {
    assertNoLegacyReturnAttrs(options);
    assertNonEmpty(options.name, "name");
    assertCreatePolicyTarget(options);
    const requestedClaims = parsePolicyRequestedClaims(options.requestedClaims);

    const requestBody = {
      name: options.name,
      ...(options.description ? { description: options.description } : {}),
      ...(options.purpose ? { purpose: options.purpose } : {}),
      requested_claims: requestedClaims,
      ...(options.attestationType
        ? {
            attestation_type: options.attestationType,
            ecosystem: options.ecosystem,
            format: options.format,
          }
        : {}),
      ...(options.credentialDefinitionId
        ? { credential_definition_id: options.credentialDefinitionId }
        : {}),
      ...(options.vct ? { vct: options.vct } : {}),
      profile: options.profile,
      authorization_request_scheme: options.authorizationRequestScheme,
      trust_source_id: options.trustSourceId,
    };

    const response = await this.client.request<unknown>(
      "POST",
      "/v1/policies",
      requestBody,
      {
        headers: options.idempotencyKey
          ? { "Idempotency-Key": options.idempotencyKey }
          : undefined,
      }
    );

    return parseApiResponse(PolicySchema, response, mapPolicy);
  }

  async list(): Promise<PolicyList> {
    const response = await this.client.request<unknown>("GET", "/v1/policies");
    const parsed = parseApiResponse(PolicyListSchema, response);
    return {
      object: "list",
      data: parsed.data.map(mapPolicy),
    };
  }

  async get(policyId: string): Promise<Policy> {
    assertNonEmpty(policyId, "policyId");
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/policies/${encodePathSegment(policyId)}`
    );
    return parseApiResponse(PolicySchema, response, mapPolicy);
  }

  async archive(policyId: string): Promise<Policy> {
    assertNonEmpty(policyId, "policyId");
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/policies/${encodePathSegment(policyId)}/archive`
    );
    return parseApiResponse(PolicySchema, response, mapPolicy);
  }
}

class WalletProfilesApi {
  constructor(private readonly client: AuthboundClient) {}

  /**
   * List the wallet profiles a policy can name in `profile`, and whether each
   * works for the key's project and mode. Requires the `policies:read` scope.
   */
  async list(): Promise<WalletProfileList> {
    const response = await this.client.request<unknown>(
      "GET",
      "/v1/wallet-profiles"
    );
    const parsed = parseApiResponse(WalletProfileListSchema, response);
    return {
      object: "list",
      data: parsed.data.map(mapWalletProfile),
    };
  }
}

class VerificationsApi {
  constructor(private readonly client: AuthboundClient) {}

  /**
   * Create a new verification.
   */
  async create(options: CreateVerificationOptions): Promise<Verification> {
    const provider = assertProviderPreference(options.provider);
    const providerOptions = mapVerificationProviderOptions(
      options.providerOptions
    );
    const requestBody = {
      policy_id: options.policyId,
      ...(options.customerUserRef && {
        customer_user_ref: options.customerUserRef,
      }),
      ...(options.metadata && { metadata: options.metadata }),
      ...(options.returnUrl && { return_url: options.returnUrl }),
      ...(provider && { provider }),
      ...(providerOptions && { provider_options: providerOptions }),
    };

    const response = await this.client.request<unknown>(
      "POST",
      "/v1/verifications",
      requestBody,
      {
        headers: options.idempotencyKey
          ? { "Idempotency-Key": options.idempotencyKey }
          : undefined,
      }
    );

    return parseApiResponse(
      CreateVerificationResponseSchema,
      response,
      mapCreateVerification
    );
  }

  /**
   * List verifications.
   */
  async list(options?: ListVerificationsOptions): Promise<VerificationList> {
    const params = new URLSearchParams();
    if (options?.status) {
      params.set("status", options.status);
    }
    if (options?.limit !== undefined) {
      params.set("limit", String(options.limit));
    }
    if (options?.startingAfter) {
      params.set("starting_after", options.startingAfter);
    }
    if (options?.endingBefore) {
      params.set("ending_before", options.endingBefore);
    }

    const suffix = params.toString() ? `?${params.toString()}` : "";
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/verifications${suffix}`
    );
    const parsed = VerificationListSchema.safeParse(response);
    if (!parsed.success) {
      throw new AuthboundClientError(
        "Invalid response from API",
        "INVALID_RESPONSE",
        undefined,
        parsed.error.format()
      );
    }

    return {
      object: "list",
      data: parsed.data.data.map(mapVerification),
      hasMore: parsed.data.has_more,
      nextCursor: parsed.data.next_cursor ?? undefined,
    };
  }

  /**
   * Retrieve a verification with a secret key.
   */
  async get(verificationId: string): Promise<Verification> {
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/verifications/${encodePathSegment(verificationId)}`
    );
    return parseApiResponse(VerificationSchema, response, mapVerification);
  }

  /**
   * Get client-token status.
   */
  async getStatus(
    verificationId: string,
    options: GetVerificationStatusOptions
  ): Promise<VerificationStatus> {
    assertBrowserStatusCredentials(options);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${options.clientToken}`,
      "X-Authbound-Publishable-Key": options.publishableKey,
    };
    const origin = normalizeBrowserOrigin(options.origin);
    if (origin) {
      headers.Origin = origin;
    }

    const response = await this.client.request<unknown>(
      "GET",
      `/v1/verifications/${encodePathSegment(verificationId)}/status`,
      undefined,
      {
        includeApiKey: false,
        headers,
      }
    );

    return parseApiResponse(
      VerificationStatusSchema,
      response,
      mapVerificationStatus
    );
  }

  /**
   * Cancel a verification with a secret key.
   */
  async cancel(
    verificationId: string,
    options?: CancelVerificationOptions
  ): Promise<Verification> {
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/verifications/${encodePathSegment(verificationId)}/cancel`,
      undefined,
      {
        headers: options?.idempotencyKey
          ? { "Idempotency-Key": options.idempotencyKey }
          : undefined,
      }
    );
    return parseApiResponse(VerificationSchema, response, mapVerification);
  }

  /**
   * Verify a result token from `getResult()` against the deployment's
   * `/v1/jwks`: ES256 signature, `iss`, `sub` equal to `verificationId`
   * (required), `aud` when `audience` is given, and `exp`. Pass the returned
   * token to `verifyClaimsDigest` to check the claims it commits to.
   *
   * @throws TypeError when `verificationId` is missing.
   * @throws ResultTokenVerificationError when any check fails; `reason` names it.
   */
  verifyResultToken(
    resultToken: string,
    options: { verificationId: string; audience?: string | undefined }
  ): Promise<VerifiedResultToken> {
    return verifyResultToken(resultToken, {
      ...this.client.resultTokenTrust(),
      verificationId: options?.verificationId,
      audience: options?.audience,
    });
  }

  /**
   * Get the signed verification result with a secret key.
   */
  async getResult(verificationId: string): Promise<SignedVerificationResult> {
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/verifications/${encodePathSegment(verificationId)}/result`
    );
    return parseApiResponse(
      VerificationResultSchema,
      response,
      mapSignedVerificationResult
    );
  }
}

// ============================================================================
// Test helpers API
// ============================================================================

class TestHelpersApi {
  readonly verifications: TestVerificationsApi;

  constructor(client: AuthboundClient) {
    this.verifications = new TestVerificationsApi(client);
  }
}

class TestVerificationsApi {
  constructor(private readonly client: AuthboundClient) {}

  /**
   * End a waiting test verification as a wallet would, without a phone. Your
   * app gets the result and webhooks of a real check. No credential, signature
   * or issuer is checked, and a live key is refused with `test_mode_only`.
   *
   * The returned verification has no `customerUserRef` or `metadata`; call
   * `verifications.get()` to read them.
   */
  async simulate(
    verificationId: string,
    options: SimulateVerificationOptions
  ): Promise<Verification> {
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/test-helpers/verifications/${encodePathSegment(verificationId)}/simulate`,
      {
        outcome: options.outcome,
        claims: options.claims,
        failure_code: options.failureCode,
      }
    );
    return parseApiResponse(VerificationSchema, response, mapVerification);
  }
}

// ============================================================================
// Stations API
// ============================================================================

class StationsApi {
  constructor(private readonly client: AuthboundClient) {}

  async create(options: CreateStationOptions): Promise<Station> {
    assertNonEmpty(options.policyRef, "policyRef");
    const response = await this.client.request<unknown>(
      "POST",
      "/v1/stations",
      {
        policy_ref: options.policyRef,
        ...(options.label ? { label: options.label } : {}),
        ...(options.ttlSeconds !== undefined
          ? { ttl_seconds: options.ttlSeconds }
          : {}),
        ...(options.ticketEventId !== undefined
          ? { ticket_event_id: options.ticketEventId }
          : {}),
        ...(options.ticketEventName !== undefined
          ? { ticket_event_name: options.ticketEventName }
          : {}),
        ...(options.ticketValidFrom !== undefined
          ? { ticket_valid_from: options.ticketValidFrom }
          : {}),
        ...(options.ticketValidUntil !== undefined
          ? { ticket_valid_until: options.ticketValidUntil }
          : {}),
      },
      {
        headers: options.idempotencyKey
          ? { "Idempotency-Key": options.idempotencyKey }
          : undefined,
      }
    );
    return parseApiResponse(StationSchema, response, mapStation);
  }

  async list(options?: ListStationsOptions): Promise<StationList> {
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/stations${buildQueryString({
        limit: options?.limit,
        cursor: options?.cursor,
      })}`
    );
    const parsed = StationListSchema.safeParse(response);
    if (!parsed.success) {
      throw new AuthboundClientError(
        "Invalid response from API",
        "INVALID_RESPONSE",
        undefined,
        parsed.error.format()
      );
    }
    return {
      object: "list",
      data: parsed.data.data.map(mapStation),
      hasMore: parsed.data.has_more,
      nextCursor: parsed.data.next_cursor ?? undefined,
    };
  }

  async get(stationId: string): Promise<Station> {
    assertNonEmpty(stationId, "stationId");
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/stations/${encodePathSegment(stationId)}`
    );
    return parseApiResponse(StationSchema, response, mapStation);
  }

  async pause(stationId: string): Promise<Station> {
    return this.updateStatus(stationId, "pause");
  }

  async resume(stationId: string): Promise<Station> {
    return this.updateStatus(stationId, "resume");
  }

  async close(stationId: string): Promise<Station> {
    return this.updateStatus(stationId, "close");
  }

  async rotateDisplayToken(stationId: string): Promise<Station> {
    assertNonEmpty(stationId, "stationId");
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/stations/${encodePathSegment(stationId)}/display-token/rotate`
    );
    return parseApiResponse(StationSchema, response, mapStation);
  }

  async createOperatorGrant(
    stationId: string,
    options: CreateOperatorDeviceGrantOptions
  ): Promise<OperatorDeviceGrant> {
    assertNonEmpty(stationId, "stationId");
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/stations/${encodePathSegment(stationId)}/operator-grants`,
      {
        profile: options.profile,
        ...(options.deviceRef ? { device_ref: options.deviceRef } : {}),
        ...(options.operatorRef ? { operator_ref: options.operatorRef } : {}),
        ...(options.ttlSeconds !== undefined
          ? { ttl_seconds: options.ttlSeconds }
          : {}),
      },
      {
        headers: options.idempotencyKey
          ? { "Idempotency-Key": options.idempotencyKey }
          : undefined,
      }
    );
    return parseApiResponse(
      OperatorDeviceGrantSchema,
      response,
      mapOperatorDeviceGrant
    );
  }

  async revokeOperatorGrant(
    stationId: string,
    grantId: string
  ): Promise<OperatorDeviceGrant> {
    assertNonEmpty(stationId, "stationId");
    assertNonEmpty(grantId, "grantId");
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/stations/${encodePathSegment(stationId)}/operator-grants/${encodePathSegment(grantId)}/revoke`
    );
    return parseApiResponse(
      OperatorDeviceGrantSchema,
      response,
      mapOperatorDeviceGrant
    );
  }

  async listVerifications(
    stationId: string,
    options?: ListStationVerificationsOptions
  ): Promise<StationVerificationList> {
    assertNonEmpty(stationId, "stationId");
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/stations/${encodePathSegment(stationId)}/verifications${buildQueryString(
        {
          after: options?.after,
          limit: options?.limit,
          status: options?.status,
        }
      )}`
    );
    const parsed = StationVerificationListSchema.safeParse(response);
    if (!parsed.success) {
      throw new AuthboundClientError(
        "Invalid response from API",
        "INVALID_RESPONSE",
        undefined,
        parsed.error.format()
      );
    }
    return {
      object: "list",
      data: parsed.data.data.map(mapStationVerification),
      hasMore: parsed.data.has_more,
      nextCursor: parsed.data.next_cursor ?? undefined,
    };
  }

  async getVerification(
    stationId: string,
    verificationId: string
  ): Promise<StationVerification> {
    assertNonEmpty(stationId, "stationId");
    assertNonEmpty(verificationId, "verificationId");
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/stations/${encodePathSegment(stationId)}/verifications/${encodePathSegment(verificationId)}`
    );
    return parseApiResponse(
      StationVerificationSchema,
      response,
      mapStationVerification
    );
  }

  async listEvents(
    stationId: string,
    options?: { after?: number | undefined; limit?: number | undefined }
  ): Promise<StationEventList> {
    assertNonEmpty(stationId, "stationId");
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/stations/${encodePathSegment(stationId)}/events${buildQueryString({
        after: options?.after,
        limit: options?.limit,
      })}`
    );
    const parsed = StationEventListSchema.safeParse(response);
    if (!parsed.success) {
      throw new AuthboundClientError(
        "Invalid response from API",
        "INVALID_RESPONSE",
        undefined,
        parsed.error.format()
      );
    }
    return {
      object: "list",
      data: parsed.data.data.map(mapStationEvent),
      hasMore: parsed.data.has_more,
      nextCursor: parsed.data.next_cursor ?? undefined,
    };
  }

  async getDisplay(options: GetStationDisplayOptions): Promise<StationDisplay> {
    assertNonEmpty(options.stationId, "stationId");
    assertNonEmpty(options.displayToken, "displayToken");
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/stations/public/${encodePathSegment(options.stationId)}/display${buildQueryString(
        {
          token: options.displayToken,
        }
      )}`,
      undefined,
      { includeApiKey: false }
    );
    const parsed = parseApiResponse<z.infer<typeof StationDisplaySchema>>(
      StationDisplaySchema,
      response
    );
    return {
      object: parsed.object,
      station: mapStationDisplayStation(parsed.station),
      verifications: parsed.verifications.map(mapStationVerification),
    };
  }

  async getVerificationDisclosure(
    options: GetStationVerificationDisclosureOptions
  ): Promise<StationVerificationDisclosure> {
    assertNonEmpty(options.stationId, "stationId");
    assertNonEmpty(options.verificationId, "verificationId");
    assertNonEmpty(options.grantToken, "grantToken");
    const response = await this.client.request<unknown>(
      "GET",
      `/v1/stations/public/${encodePathSegment(options.stationId)}/verifications/${encodePathSegment(options.verificationId)}/disclosure`,
      undefined,
      {
        includeApiKey: false,
        headers: {
          [STATION_OPERATOR_GRANT_TOKEN_HEADER]: options.grantToken,
        },
      }
    );
    return parseApiResponse(
      StationVerificationDisclosureSchema,
      response,
      mapStationVerificationDisclosure
    );
  }

  private async updateStatus(
    stationId: string,
    action: "pause" | "resume" | "close"
  ): Promise<Station> {
    assertNonEmpty(stationId, "stationId");
    const response = await this.client.request<unknown>(
      "POST",
      `/v1/stations/${encodePathSegment(stationId)}/${action}`
    );
    return parseApiResponse(StationSchema, response, mapStation);
  }
}

// ============================================================================
// Webhooks API
// ============================================================================

export interface VerifySignatureOptions {
  /**
   * Raw request body as string or Buffer.
   */
  payload: string | Buffer;

  /**
   * Value of the X-Authbound-Signature header.
   */
  signature: string;

  /**
   * Your webhook secret from the Authbound dashboard.
   */
  secret: string;

  /**
   * Tolerance in seconds for timestamp validation.
   * Defaults to 300 (5 minutes).
   */
  tolerance?: number;
}

class WebhooksApi {
  /**
   * Verify a webhook signature.
   *
   * @example
   * ```ts
   * const isValid = client.webhooks.verifySignature({
   *   payload: req.body, // raw body
   *   signature: req.headers['x-authbound-signature'],
   *   secret: process.env.AUTHBOUND_WEBHOOK_SECRET!,
   * });
   *
   * if (!isValid) {
   *   return res.status(401).json({ error: 'Invalid signature' });
   * }
   * ```
   */
  verifySignature(options: VerifySignatureOptions): boolean {
    return verifyWebhookSignature(options);
  }
}

// ============================================================================
// Standalone Functions (for convenience)
// ============================================================================

/**
 * Create a verification.
 *
 * This is a convenience wrapper around AuthboundClient.verifications.create().
 * For multiple API calls, prefer creating an AuthboundClient instance.
 *
 * @example
 * ```ts
 * import { createVerification } from '@authbound/server';
 *
 * const verification = await createVerification({
 *   apiKey: process.env.AUTHBOUND_SECRET_KEY!,
 *   apiUrl: process.env.AUTHBOUND_API_URL!,
 *   policyId: 'pol_identity_basic_eudi_v1',
 *   customerUserRef: 'user_123',
 * });
 * ```
 */
export async function createVerification(
  options: CreateVerificationOptions & {
    apiKey: string;
    apiUrl: string;
  }
): Promise<Verification> {
  const { apiKey, apiUrl, ...verificationOptions } = options;
  const client = new AuthboundClient({ apiKey, apiUrl });
  return client.verifications.create(verificationOptions);
}

/**
 * Get verification status with a client token.
 *
 * This is a convenience wrapper around AuthboundClient.verifications.getStatus().
 * For multiple API calls, prefer creating an AuthboundClient instance.
 */
export async function getVerificationStatus(options: {
  apiUrl: string;
  verificationId: string;
  clientToken: string;
  publishableKey: string;
}): Promise<VerificationStatus> {
  const { verificationId, clientToken, publishableKey } = options;
  const apiUrl = parseApiUrl(options.apiUrl);
  assertBrowserStatusCredentials({ clientToken, publishableKey });
  let response: Response;
  try {
    response = await fetch(
      `${apiUrl}/v1/verifications/${encodePathSegment(verificationId)}/status`,
      {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          [AUTHBOUND_API_VERSION_HEADER]: AUTHBOUND_API_VERSION,
          [AUTHBOUND_CONTRACT_REVISION_HEADER]: AUTHBOUND_CONTRACT_REVISION,
          Authorization: `Bearer ${clientToken}`,
          "X-Authbound-Publishable-Key": publishableKey,
        },
      }
    );
  } catch (error) {
    throw networkError(apiUrl, error);
  }

  const body = parseResponseText(await response.text());
  if (!response.ok) {
    throw apiErrorFromResponse(response, body);
  }

  return parseApiResponse(
    VerificationStatusSchema,
    body,
    mapVerificationStatus
  );
}
