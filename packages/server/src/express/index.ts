/**
 * @authbound/server/express
 *
 * Express.js specific exports for the Authbound Server SDK.
 * Provides middleware, API handlers, and utilities for identity/age verification.
 *
 * @example
 * ```ts
 * import express from 'express';
 * import cookieParser from 'cookie-parser';
 * import { authboundMiddleware, createAuthboundRouter } from '@authbound/server/express';
 *
 * const app = express();
 * app.use(express.json({
 *   verify: (req, _res, buf) => {
 *     (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
 *   },
 * }));
 * app.use(cookieParser());
 *
 * // Protect routes with age verification
 * app.use('/adult-content', authboundMiddleware({
 *   apiKey: process.env.AUTHBOUND_SECRET_KEY!,
 *   secret: process.env.AUTHBOUND_SECRET!,
 *   routes: {
 *     protected: [
 *       { path: '/', requirements: { minAge: 18 } },
 *     ],
 *     verify: '/verify',
 *   },
 * }));
 *
 * // Mount API routes
 * app.use('/api/authbound', createAuthboundRouter(config, {
 *   onWebhook: async (event) => {
 *     console.log('Webhook received:', event);
 *   },
 * }));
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
  buildCookieOptions,
  clearVerificationCookie,
  getCookieName,
  getCookieValue,
  getVerificationFromCookie,
  type SetVerificationCookieOptions,
  setVerificationCookie,
} from "./cookies";
// API Router & Handlers
export {
  createAuthboundRouter,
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
  type ExpressMiddlewareOptions,
  withAuthbound,
} from "./middleware";
