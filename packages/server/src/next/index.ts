/**
 * @authbound/server/next
 *
 * Next.js specific exports for the Authbound Server SDK.
 * Provides middleware, API handlers, and utilities for identity/age verification.
 *
 * @example
 * ```ts
 * // middleware.ts
 * import { authboundMiddleware } from '@authbound/server/next';
 *
 * export default authboundMiddleware({
 *   apiKey: process.env.AUTHBOUND_SECRET_KEY!,
 *   secret: process.env.AUTHBOUND_SECRET!,
 *   routes: {
 *     protected: [
 *       { path: '/dashboard', requirements: { verified: true } },
 *       { path: '/adult-content', requirements: { minAge: 18 } },
 *     ],
 *     verify: '/verify',
 *   },
 * });
 * ```
 *
 * @example
 * ```ts
 * // app/api/authbound/[...authbound]/route.ts
 * import { createAuthboundHandlers } from '@authbound/server/next';
 * import { authboundConfig } from '@/authbound.config';
 *
 * export const { GET, POST, DELETE } = createAuthboundHandlers(authboundConfig);
 * ```
 */

// Error classes an application meets through these handlers. They are the
// same classes as in the root entry point, so `instanceof` holds across both.
export {
  BrowserVerificationResponseError,
  BrowserWalletUrlError,
} from "../core/browser-verification";
export { ClaimsUnavailableError } from "../core/claims-digest";
export { AuthboundClientError } from "../core/client";
// Re-export error utilities
export {
  createSafeErrorResponse,
  logError,
  redactSensitiveText,
  type SanitizedError,
  sanitizeError,
} from "../core/error-utils";
// Re-export JWT utilities for advanced use cases
export {
  claimsToVerificationContext,
  createToken,
  getVerificationFromToken,
  isTokenExpired,
  refreshToken,
  verifyToken,
} from "../core/jwt";
export { ResultTokenVerificationError } from "../core/result-token";
// Re-export core types for convenience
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
} from "../core/types";
// Re-export core utilities
export {
  checkRequirements,
  getDefaultCookieOptions,
  parseConfig,
} from "../core/types";
// Cookie Utilities
export {
  clearVerificationCookie,
  createErrorResponse,
  createJsonResponse,
  createRedirectResponse,
  getCookieName,
  getCookieValue,
  getVerificationFromCookie,
  type SetVerificationCookieOptions,
  setVerificationCookie,
} from "./cookies";
// API Handlers
export {
  type AuthboundHandlers,
  createAuthboundHandlers,
  createSessionHandler,
  createSignOutHandler,
  createStatusHandler,
  createVerificationHandler,
  createWebhookHandler,
  type HandlersOptions,
} from "./handlers";
// Middleware
export {
  type AuthboundMiddleware,
  authboundMiddleware,
  chainMiddleware,
  createMatcherConfig,
  type MiddlewareOptions,
} from "./middleware";
