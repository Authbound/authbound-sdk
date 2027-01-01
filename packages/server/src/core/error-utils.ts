/**
 * Error sanitization utilities for production safety.
 * Prevents leaking sensitive information in error messages.
 */

import type { AuthboundClientError } from "./client";

export interface SanitizedError {
  message: string;
  code: string;
  details?: unknown;
}

const TOKEN_FIELD_PATTERN =
  "(?:token|tokens|client[_-]?token|clientToken|result[_-]?token|resultToken|display[_-]?token|displayToken|grant[_-]?token|grantToken|entry[_-]?token|entryToken)";
const SENSITIVE_IDENTIFIER_PATTERN =
  "(?:token|tokens|client[_-]?token|clientToken|result[_-]?token|resultToken|display[_-]?token|displayToken|grant[_-]?token|grantToken|entry[_-]?token|entryToken|credential[_-]?offer(?:[_-]?uri)?|pre[_-]?authorized[_-]?code|tx[_-]?code)";
const SENSITIVE_ASSIGNMENT_VALUE_PATTERN = String.raw`(?:\\?["'][^"'\\]*(?:\\.[^"'\\]*)*\\?["']|[^\s,}&]+)`;
const SENSITIVE_OBJECT_KEY_PATTERN =
  /(?:authorization|bearer|api[_-]?key|secret|password|client[_-]?token|clientToken|result[_-]?token|resultToken|display[_-]?token|displayToken|grant[_-]?token|grantToken|entry[_-]?token|entryToken|credential[_-]?offer(?:[_-]?uri)?|pre[_-]?authorized[_-]?code|tx[_-]?code|tokens?$)/i;

function sensitiveAssignmentPattern(fieldPattern: string): RegExp {
  return new RegExp(
    String.raw`(?:\\?["'])?\b${fieldPattern}(?:\\?["'])?\s*[:=]\s*${SENSITIVE_ASSIGNMENT_VALUE_PATTERN}`,
    "gi"
  );
}

const SENSITIVE_TEXT_PATTERNS = [
  sensitiveAssignmentPattern(TOKEN_FIELD_PATTERN),
  sensitiveAssignmentPattern("credential[_-]?offer(?:[_-]?uri)?"),
  sensitiveAssignmentPattern("pre[_-]?authorized[_-]?code"),
  sensitiveAssignmentPattern("tx[_-]?code"),
  sensitiveAssignmentPattern("password"),
  // The password in an address such as postgres://user:password@host
  /(?<=:\/\/[^\s:/@]*:)[^\s/@]+(?=@)/g,
  new RegExp(
    `\\b[A-Za-z0-9._~-]*${SENSITIVE_IDENTIFIER_PATTERN}[A-Za-z0-9._~-]*\\b`,
    "gi"
  ),
  new RegExp(`\\b${TOKEN_FIELD_PATTERN}[A-Za-z0-9._~+/=-]*`, "gi"),
  /\bsk_(?:test|live)_[A-Za-z0-9._~-]+/gi,
  /\bwhsec_[A-Za-z0-9._~-]+/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\b(?:openid4vp|openid-credential-offer|haip(?:-vci|-vp)?):\/\/\S+/gi,
] as const;

export function redactSensitiveText(value: string): string {
  return SENSITIVE_TEXT_PATTERNS.reduce(
    (redacted, pattern) => redacted.replace(pattern, "[redacted]"),
    value
  );
}

function isSensitiveObjectKey(key: string): boolean {
  return (
    SENSITIVE_OBJECT_KEY_PATTERN.test(key) || redactSensitiveText(key) !== key
  );
}

function sanitizeObjectEntry(
  key: string,
  item: unknown,
  seen: WeakSet<object>,
  depth: number
): [string, unknown] {
  const isSensitiveKey = isSensitiveObjectKey(key);
  return [
    isSensitiveKey ? "[redacted]" : redactSensitiveText(key),
    isSensitiveKey ? "[redacted]" : sanitizeDebugValue(item, seen, depth + 1),
  ];
}

function sanitizeDebugValue(
  value: unknown,
  seen = new WeakSet<object>(),
  depth = 0
): unknown {
  if (typeof value === "string") {
    return redactSensitiveText(value);
  }

  if (typeof value !== "object" || value === null) {
    return value;
  }

  if (seen.has(value)) {
    return "[circular]";
  }
  if (depth >= 4) {
    return "[truncated]";
  }

  seen.add(value);

  if (value instanceof Error) {
    const sanitized: Record<string, unknown> = {
      name: redactSensitiveText(value.name),
      message: redactSensitiveText(value.message),
    };
    if (value.stack) {
      sanitized.stack = redactSensitiveText(value.stack);
    }
    if (value.cause) {
      sanitized.cause = sanitizeDebugValue(value.cause, seen, depth + 1);
    }
    for (const [key, item] of Object.entries(value)) {
      if (key === "cause") {
        continue;
      }
      const [sanitizedKey, sanitizedValue] = sanitizeObjectEntry(
        key,
        item,
        seen,
        depth
      );
      sanitized[sanitizedKey] = sanitizedValue;
    }
    return sanitized;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDebugValue(item, seen, depth + 1));
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const [sanitizedKey, sanitizedValue] = sanitizeObjectEntry(
      key,
      item,
      seen,
      depth
    );
    sanitized[sanitizedKey] = sanitizedValue;
  }
  return sanitized;
}

/**
 * Sanitize an error for client-facing responses.
 * In production, only returns safe error messages.
 * In debug mode, includes more details.
 */
export function sanitizeError(error: unknown, debug = false): SanitizedError {
  // Default error
  const defaultError: SanitizedError = {
    message: "An error occurred",
    code: "INTERNAL_ERROR",
  };

  if (!(error instanceof Error) || error instanceof AppCallbackError) {
    return defaultError;
  }

  const errorMessage = error.message;
  const errorName = error.name;

  // In debug mode, include more details
  if (debug) {
    return {
      message: redactSensitiveText(errorMessage),
      code: redactSensitiveText(errorName || "ERROR"),
      details: {
        stack:
          typeof error.stack === "string"
            ? redactSensitiveText(error.stack)
            : undefined,
        cause: sanitizeDebugValue(error.cause),
      },
    };
  }

  // In production, sanitize error messages
  // Check for common error patterns that might leak sensitive info
  const sensitivePatterns = [
    /secret/i,
    /key/i,
    /password/i,
    /token/i,
    /api[_-]?key/i,
    /auth/i,
    /credential/i,
  ];

  const hasSensitiveInfo = sensitivePatterns.some((pattern) =>
    pattern.test(errorMessage)
  );

  if (hasSensitiveInfo) {
    // Don't expose error messages that might contain sensitive info
    return defaultError;
  }

  // For known error types, return safe messages
  if (errorName === "TypeError" || errorName === "ReferenceError") {
    return {
      message: "Invalid request",
      code: "INVALID_REQUEST",
    };
  }

  if (errorName === "SyntaxError") {
    return {
      message: "Invalid request format",
      code: "INVALID_FORMAT",
    };
  }

  // For network/upstream errors, return generic message
  if (
    errorMessage.includes("fetch") ||
    errorMessage.includes("network") ||
    errorMessage.includes("ECONNREFUSED") ||
    errorMessage.includes("ETIMEDOUT")
  ) {
    return {
      message: "Service temporarily unavailable",
      code: "SERVICE_UNAVAILABLE",
    };
  }

  // For validation errors, return safe message
  if (errorMessage.includes("validation") || errorMessage.includes("parse")) {
    return {
      message: "Invalid request data",
      code: "VALIDATION_ERROR",
    };
  }

  // For other errors, return generic message
  return defaultError;
}

/**
 * What an `AuthboundClientError` says about the failed request. Its message and
 * code are meant for developers, and the handlers already return both, so the
 * log names them too. Matched by name because `client.ts` imports this module.
 */
function describeClientError(
  error: unknown
): Record<string, unknown> | undefined {
  if (!(error instanceof Error && error.name === "AuthboundClientError")) {
    return;
  }
  const { code, statusCode, param, detail, requestId } =
    error as AuthboundClientError;
  return {
    message: redactSensitiveText(error.message),
    code,
    ...(statusCode === undefined ? {} : { statusCode }),
    ...(param === undefined ? {} : { param }),
    ...(detail === undefined ? {} : { detail }),
    ...(requestId === undefined ? {} : { requestId }),
  };
}

/** An error in a callback of the app. Only the log says what it was. */
class AppCallbackError extends Error {
  readonly callback: string;

  constructor(callback: string, cause: unknown) {
    super("An error occurred", { cause });
    this.name = "AppCallbackError";
    this.callback = callback;
  }
}

/**
 * Calls a callback of the app, when there is one. Its error belongs in the
 * app's own log and never in an answer. An `AuthboundClientError` passes as it
 * is: with it a callback can refuse a request.
 */
export function runAppCallback<Args extends unknown[], T>(
  name: string,
  callback: (...args: Args) => T | Promise<T>,
  ...args: Args
): Promise<T>;
export function runAppCallback<Args extends unknown[], T>(
  name: string,
  callback: ((...args: Args) => T | Promise<T>) | undefined,
  ...args: Args
): Promise<T | undefined>;
export async function runAppCallback<Args extends unknown[], T>(
  name: string,
  callback: ((...args: Args) => T | Promise<T>) | undefined,
  ...args: Args
): Promise<T | undefined> {
  try {
    return await callback?.(...args);
  } catch (error) {
    if (error instanceof Error && error.name === "AuthboundClientError") {
      throw error;
    }
    throw new AppCallbackError(name, error);
  }
}

function describeAppError(error: unknown): Record<string, unknown> | undefined {
  if (!(error instanceof AppCallbackError)) {
    return;
  }
  const { callback, cause } = error;
  return {
    callback,
    ...(cause instanceof Error
      ? {
          name: redactSensitiveText(cause.name),
          message: redactSensitiveText(cause.message),
        }
      : { message: redactSensitiveText(String(cause)) }),
  };
}

/**
 * Log error with appropriate detail level.
 * In production, logs minimal info. In debug mode, logs full details.
 */
export function logError(error: unknown, context: string, debug = false): void {
  const described = describeAppError(error) ?? describeClientError(error);
  if (debug) {
    const source = error instanceof AppCallbackError ? error.cause : error;
    const sanitized = { ...sanitizeError(source, true), ...described };
    console.error(`[Authbound] ${context}:`, sanitized);
    const stack =
      sanitized.details &&
      typeof sanitized.details === "object" &&
      "stack" in sanitized.details &&
      typeof sanitized.details.stack === "string"
        ? sanitized.details.stack
        : undefined;
    if (stack) {
      console.error(`[Authbound] ${context} stack:`, stack);
    }
  } else {
    // In production, log minimal info
    const sanitized = sanitizeError(error, false);
    console.error(
      `[Authbound] ${context}:`,
      described ?? { message: sanitized.message, code: sanitized.code }
    );
  }
}

/**
 * Create a safe error response for clients.
 * Never exposes sensitive information.
 */
export function createSafeErrorResponse(
  error: unknown,
  _status = 500,
  debug = false
): { message: string; code: string } {
  const sanitized = sanitizeError(error, debug);
  return {
    message: sanitized.message,
    code: sanitized.code,
  };
}
