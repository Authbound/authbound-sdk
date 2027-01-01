/**
 * @authbound/server
 *
 * Server-side SDK for Authbound identity and age verification.
 *
 * This package provides:
 * - AuthboundClient for API calls (verification creation, status querying)
 * - JWT token management for verification cookies
 * - Webhook signature verification
 * - Framework-agnostic core utilities
 *
 * For framework-specific integrations, import from the appropriate subpath:
 * - `@authbound/server/next` - Next.js middleware and handlers
 * - `@authbound/server/express` - Express.js middleware and handlers
 * - `@authbound/server/hono` - Hono middleware and handlers
 *
 * @example
 * ```ts
 * // API Client (manual orchestration)
 * import { AuthboundClient, PolicyPresets } from '@authbound/server';
 *
 * const client = new AuthboundClient({
 *   apiKey: process.env.AUTHBOUND_SECRET_KEY!,
 *   apiUrl: process.env.AUTHBOUND_API_URL!,
 * });
 *
 * const verification = await client.verifications.create({
 *   policyId: PolicyPresets.IDENTITY_BASIC_EUDI,
 *   customerUserRef: 'user_123',
 * });
 *
 * // Webhook verification
 * import { verifyWebhookSignature } from '@authbound/server';
 *
 * const isValid = verifyWebhookSignature({
 *   payload: rawBody,
 *   signature: req.headers['x-authbound-signature'],
 *   secret: process.env.AUTHBOUND_WEBHOOK_SECRET!,
 * });
 *
 * // Framework-specific
 * import { authboundMiddleware } from '@authbound/server/express';
 * ```
 */

// Error Utilities
export {
  createSafeErrorResponse,
  logError,
  redactSensitiveText,
  type SanitizedError,
  sanitizeError,
} from "./core/error-utils";
// JWT Utilities
export {
  type CreateTokenOptions,
  claimsToVerificationContext,
  createToken,
  getVerificationFromToken,
  isTokenExpired,
  refreshToken,
  verifyToken,
} from "./core/jwt";
export {
  toVerifiedSessionFinalization,
  type VerifiedSessionFinalization,
} from "./core/session-finalization";
// Core Types
export type {
  AnyWebhookEvent,
  AssuranceLevel,
  AuthboundClaims,
  AuthboundConfig,
  AuthboundVerificationContext,
  CookieOptions,
  CreateVerificationResponse,
  IssuanceFailedEventObject,
  IssuanceWebhookEvent,
  LastError,
  MiddlewareResult,
  ParsedWebhookEvent,
  ProtectedRouteConfig,
  RoutesConfig,
  VerificationEventObject,
  VerificationEventStatus,
  VerificationRequirements,
  VerificationStatus,
  VerificationStatusResponse,
  // Webhook types
  WebhookEvent,
  WebhookEventType,
} from "./core/types";
// Core Utilities
export {
  AnyWebhookEventSchema,
  AssuranceLevelSchema,
  AuthboundClaimsSchema,
  AuthboundConfigSchema,
  CookieOptionsSchema,
  checkRequirements,
  getDefaultCookieOptions,
  IssuanceFailedEventObjectSchema,
  IssuanceWebhookEventSchema,
  LastErrorSchema,
  mapVerificationEventStatusToVerificationStatus,
  ProtectedRouteConfigSchema,
  parseConfig,
  parseWebhookEvent,
  RoutesConfigSchema,
  VerificationEventObjectSchema,
  VerificationEventStatusSchema,
  VerificationRequirementsSchema,
  VerificationStatusSchema,
  // Webhook schemas
  WebhookEventSchema,
  WebhookEventTypeSchema,
} from "./core/types";

// ============================================================================
// API Client (Manual Orchestration)
// ============================================================================

export {
  type EudiVerificationOptions,
  EudiVerificationOptionsSchema,
  type EudiVerifierAttestation,
  EudiVerifierAttestationSchema,
  type PolicyId,
  PolicyPresets,
  type ProviderPreference,
  type SelectedVerificationProvider,
  type VerificationProviderOptions,
  VerificationProviderOptionsSchema,
} from "@authbound/core";
export { meetsMinimumAge } from "./core/age-claims";
export {
  BrowserVerificationResponseError,
  type BrowserVerificationSource,
  BrowserWalletUrlError,
  toBrowserVerificationResponse,
} from "./core/browser-verification";
export {
  ClaimsUnavailableError,
  verifyClaimsDigest,
} from "./core/claims-digest";
export {
  type ArchivedCredentialDefinition,
  // Client class
  AuthboundClient,
  // Types
  type AuthboundClientConfig,
  AuthboundClientError,
  type CancelVerificationOptions,
  type CoreCredentialDefinitionClaimInput,
  type CreateCoreCredentialDefinitionOptions,
  type CreateCredentialDefinitionDraftOptions,
  type CreateCredentialDefinitionOptions,
  type CreateOpenId4VcIssuanceOfferOptions,
  type CreatePolicyOptions,
  type CreateVerificationOptions,
  type CredentialDefinition,
  type CredentialDefinitionClaim,
  type CredentialDefinitionClaimDisplayInput,
  type CredentialDefinitionClaimInput,
  type CredentialDefinitionClaimItemType,
  type CredentialDefinitionClaimType,
  type CredentialDefinitionDisplayImageInput,
  type CredentialDefinitionDisplayInput,
  type CredentialDefinitionLifecycleStatus,
  type CredentialDefinitionList,
  type CredentialDefinitionRendering,
  type CredentialDefinitionSvgTemplateInput,
  type CredentialDefinitionUniquenessInput,
  type CredentialDefinitionValidityInput,
  // Standalone functions
  createVerification,
  type DraftCredentialDefinition,
  fetchAuthboundApi,
  type GetVerificationStatusOptions,
  getVerificationStatus,
  type ListCredentialDefinitionsOptions,
  type ListOpenId4VcIssuanceOptions,
  type ListVerificationsOptions,
  type OpenId4VcIssuanceCredential,
  type OpenId4VcIssuanceList,
  type OpenId4VcIssuanceOffer,
  type OpenId4VcIssuanceStatus,
  type Policy,
  type PolicyList,
  type PublicCredentialFormat,
  type PublicJson,
  type PublicJsonValue,
  type PublicVerificationStatus,
  type PublishedCredentialDefinition,
  resolveApiUrl,
  type SignedVerificationResult,
  type UpdateCoreCredentialDefinitionOptions,
  type UpdateCredentialDefinitionOptions,
  type UpdateOpenId4VcIssuanceOptions,
  type Verification,
  type VerificationList,
  type VerificationStatus as ApiVerificationStatus,
  type VerifySignatureOptions,
  type WalletProfile,
  type WalletProfileList,
} from "./core/client";
export {
  createHandlerClient,
  createHandlerKernelInvalidRequestBody,
  createVerificationHandlerKernel,
  finalizeSessionHandlerKernel,
  getStatusHandlerKernel,
  type HandlerKernelConfig,
  type HandlerKernelCookieEffects,
  type HandlerKernelErrorBody,
  type HandlerKernelRequest,
  type HandlerKernelResponse,
  type HandlerKernelValidationDetails,
  type HandlerKernelValidationIssue,
  mapHandlerKernelException,
  processWebhookHandlerKernel,
  signOutHandlerKernel,
} from "./core/handler-kernel";
export {
  findPendingCookie,
  type PendingCookieEffects,
  pendingCookieName,
  pendingCookiesToClear,
} from "./core/pending-cookies";
export {
  type ResultTokenFailureReason,
  type ResultTokenPayload,
  ResultTokenVerificationError,
  type VerifiedResultToken,
  type VerifyResultTokenOptions,
  verifyResultToken,
} from "./core/result-token";

// ============================================================================
// Webhook Verification
// ============================================================================

export {
  generateWebhookSignature,
  verifyWebhookSignature,
  verifyWebhookSignatureDetailed,
  type WebhookSignatureOptions,
  type WebhookSignatureResult,
} from "./core/webhooks";
