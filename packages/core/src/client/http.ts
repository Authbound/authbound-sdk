/**
 * HTTP utilities for Gateway API communication.
 *
 * Uses native fetch for Edge runtime compatibility.
 */

import { authboundContractHeaders } from "../contract-headers";
import { AuthboundError } from "../types/errors";
import type { ProviderPreference } from "../types/verification-contract";
import type { ResolvedConfig } from "./config";

// ============================================================================
// Types
// ============================================================================

export interface RequestOptions {
  /** HTTP method */
  method?: "GET" | "POST" | "PUT" | "DELETE";
  /** Request body (will be JSON stringified) */
  body?: unknown;
  /** Additional headers */
  headers?: Record<string, string>;
  /** Override timeout */
  timeout?: number;
  /** Bearer token for authorization */
  token?: string;
}

export interface HttpResponse<T> {
  /** Response data */
  data: T;
  /** HTTP status code */
  status: number;
  /** Response headers */
  headers: Headers;
}

// ============================================================================
// HTTP Client
// ============================================================================

/**
 * Create an HTTP client for Gateway API calls.
 */
export function createHttpClient(config: ResolvedConfig) {
  const baseUrl = config.gatewayUrl;

  // Pre-compute the expected origin for SSRF validation
  const expectedOrigin = new URL(baseUrl).origin;

  /**
   * Make an HTTP request to the Gateway.
   */
  async function request<T>(
    path: string,
    options: RequestOptions = {}
  ): Promise<HttpResponse<T>> {
    const url = new URL(path, baseUrl);

    // SSRF Prevention: Validate that the resolved URL stays on the configured gateway
    // This prevents attacks where path="https://evil.com" overrides baseUrl
    if (url.origin !== expectedOrigin) {
      throw new AuthboundError(
        "config_invalid",
        `Invalid request URL: expected origin ${expectedOrigin}, got ${url.origin}. ` +
          "This may indicate an SSRF attempt or misconfigured path."
      );
    }

    const timeout = options.timeout ?? config.timeout;

    // Build headers
    const headers: Record<string, string> = {
      ...authboundContractHeaders(),
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Authbound-Client": "@authbound/core",
      ...options.headers,
    };

    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }

    // Create abort controller for timeout
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(url.toString(), {
        method: options.method ?? "GET",
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      // Parse response body
      let data: T;
      const contentType = response.headers.get("Content-Type");

      if (contentType?.includes("application/json")) {
        data = await response.json();
      } else {
        data = (await response.text()) as unknown as T;
      }

      // Handle error responses
      if (!response.ok) {
        throw AuthboundError.fromResponse(
          response,
          data as {
            code?: string;
            message?: string;
            details?: Record<string, unknown>;
          }
        );
      }

      return {
        data,
        status: response.status,
        headers: response.headers,
      };
    } catch (error) {
      clearTimeout(timeoutId);

      // Handle abort (timeout)
      if (error instanceof Error && error.name === "AbortError") {
        throw new AuthboundError("network_error", "Request timed out", {
          details: { timeout, path },
        });
      }

      // Re-throw AuthboundErrors
      if (error instanceof AuthboundError) {
        throw error;
      }

      // Wrap other errors
      throw AuthboundError.from(error);
    }
  }

  /**
   * GET request.
   */
  async function get<T>(
    path: string,
    options?: Omit<RequestOptions, "method" | "body">
  ): Promise<HttpResponse<T>> {
    return request<T>(path, { ...options, method: "GET" });
  }

  /**
   * POST request.
   */
  async function post<T>(
    path: string,
    body?: unknown,
    options?: Omit<RequestOptions, "method" | "body">
  ): Promise<HttpResponse<T>> {
    return request<T>(path, { ...options, method: "POST", body });
  }

  return {
    request,
    get,
    post,
    baseUrl,
  };
}

export type HttpClient = ReturnType<typeof createHttpClient>;

/** The page shows this message, so an abort by the time limit gets plain words. */
function endpointErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) {
    return fallback;
  }
  return error.name === "AbortError"
    ? "The server took too long to answer. Please try again."
    : error.message;
}

// ============================================================================
// Verification Endpoint Client
// ============================================================================

/**
 * Create a client for your server's verification endpoint.
 *
 * This is used by browser code to create verifications through your backend,
 * which then uses the secret key to call the Gateway.
 */
export function createVerificationClient(config: ResolvedConfig) {
  const endpoint = config.verificationEndpoint;

  /**
   * Create a verification through your server.
   */
  async function createVerification(options: {
    policyId: string;
    customerUserRef?: string;
    metadata?: Record<string, unknown>;
    provider?: ProviderPreference;
  }): Promise<{
    verificationId: string;
    authorizationRequestUrl: string;
    clientToken: string;
    expiresAt: string;
    deepLink?: string;
    walletHandoffKind?: "qr" | "link" | "request_blob" | "dc_api";
  }> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.timeout);

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(options),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw AuthboundError.fromResponse(response, body);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof AuthboundError) {
        throw error;
      }

      throw new AuthboundError(
        "verification_create_failed",
        endpointErrorMessage(error, "Failed to create verification")
      );
    }
  }

  return {
    createVerification,
  };
}

export type VerificationClient = ReturnType<typeof createVerificationClient>;

// ============================================================================
// Browser Session Endpoint Client
// ============================================================================

/**
 * Create a client for your server's browser session finalization endpoint.
 */
export function createSessionClient(config: ResolvedConfig) {
  const endpoint = config.sessionEndpoint;

  async function finalizeVerification(options: {
    verificationId: string;
    clientToken: string;
  }): Promise<{
    isVerified: boolean;
    verificationId: string;
    status: string;
  }> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.timeout);

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(options),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw AuthboundError.fromResponse(response, body);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof AuthboundError) {
        throw error;
      }

      throw new AuthboundError(
        "verification_invalid_state",
        endpointErrorMessage(error, "Failed to finalize verification")
      );
    }
  }

  return {
    finalizeVerification,
  };
}

export type SessionClient = ReturnType<typeof createSessionClient>;
