/**
 * Polling-based status updates as SSE fallback.
 *
 * Healthy polls run after 1s, then every 2s, so a finished verification shows
 * up quickly. Failed polls, including rate-limited ones, back off
 * exponentially up to 30s until a poll succeeds again.
 */

import type { ResolvedConfig } from "../client/config";
import { authboundContractHeaders } from "../contract-headers";
import type { ClientToken, VerificationId } from "../types/branded";
import { AuthboundError } from "../types/errors";
import type { StatusEvent } from "../types/verification";
import { isTerminalStatus } from "../types/verification";
import {
  projectVerificationStatusForUi,
  type VerificationUiStatus,
} from "../types/verification-contract";
import { assertBrowserSafeStatusPayload } from "./browser-safe-status";

// ============================================================================
// Status Mapping
// ============================================================================

/**
 * Gateway status values returned by the API.
 * These are mapped to SDK-friendly statuses for consumers.
 */
function mapGatewayStatus(status: string): VerificationUiStatus {
  return projectVerificationStatusForUi(status);
}

// ============================================================================
// Polling Configuration
// ============================================================================

/**
 * Polling interval configuration.
 */
export interface PollingConfig {
  /** Initial polling interval in ms (default: 1000) */
  initialInterval: number;
  /** Maximum polling interval in ms (default: 30000) */
  maxInterval: number;
  /**
   * Growth factor of the interval (default: 2). It applies once while polls
   * succeed, and after every failed poll.
   */
  backoffMultiplier: number;
  /** Maximum total duration in ms (default: 300000 = 5 minutes) */
  maxDuration: number;
}

export const DEFAULT_POLLING_CONFIG: PollingConfig = {
  initialInterval: 1000,
  maxInterval: 30_000,
  backoffMultiplier: 2,
  maxDuration: 5 * 60 * 1000, // 5 minutes
};

// ============================================================================
// Polling Subscription
// ============================================================================

export interface PollingSubscriptionOptions {
  /** Called when an error occurs */
  onError?: (error: AuthboundError) => void;
  /** Absolute verification expiry returned by startVerification */
  expiresAt?: Date;
  /** Custom polling configuration */
  pollingConfig?: Partial<PollingConfig>;
}

/**
 * Create a polling subscription for verification status updates.
 *
 * Polls at a steady interval while the server answers, and backs off
 * exponentially while requests fail.
 *
 * @returns Cleanup function to stop polling
 */
export function createPollingSubscription(
  config: ResolvedConfig,
  verificationId: VerificationId,
  clientToken: ClientToken,
  onEvent: (event: StatusEvent) => void,
  options: PollingSubscriptionOptions = {}
): () => void {
  const { onError } = options;
  const pollingConfig = {
    ...DEFAULT_POLLING_CONFIG,
    ...options.pollingConfig,
  };

  let isCleanedUp = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let activeAbortController: AbortController | null = null;
  const steadyInterval = nextInterval(pollingConfig.initialInterval);
  let currentInterval = pollingConfig.initialInterval;
  let lastStatus: VerificationUiStatus = "idle";
  const startTime = Date.now();
  const pollingDeadline = options.expiresAt
    ? options.expiresAt.getTime()
    : startTime + pollingConfig.maxDuration;

  const url = new URL(
    `/v1/verifications/${verificationId}/status`,
    config.gatewayUrl
  );

  function nextInterval(interval: number): number {
    return Math.min(
      interval * pollingConfig.backoffMultiplier,
      pollingConfig.maxInterval
    );
  }

  function hasReachedPollingDeadline(): boolean {
    return !Number.isFinite(pollingDeadline) || Date.now() >= pollingDeadline;
  }

  function emitTimeout(): void {
    const timeoutEvent: StatusEvent = {
      type: "timeout",
      status: "timeout",
      timestamp: new Date().toISOString(),
    };
    onEvent(timeoutEvent);
    cleanup();
  }

  async function poll(): Promise<void> {
    if (isCleanedUp) return;

    const remainingTime = pollingDeadline - Date.now();

    if (hasReachedPollingDeadline()) {
      emitTimeout();
      return;
    }

    // Bound each request without replacing the verification's lifecycle deadline.
    const abortController = new AbortController();
    activeAbortController = abortController;
    const requestTimeoutId = setTimeout(
      () => abortController.abort(),
      Math.min(remainingTime, 30_000) // Cap individual request at 30s
    );

    try {
      const response = await fetch(url.toString(), {
        headers: {
          ...authboundContractHeaders(),
          Authorization: `Bearer ${clientToken}`,
          Accept: "application/json",
          "x-authbound-publishable-key": config.publishableKey,
        },
        signal: abortController.signal,
      });

      if (!response.ok) {
        throw await createPollingResponseError(response);
      }

      const data = (await response.json()) as {
        status: string;
        error?: { code: string; message: string };
        timeRemaining?: number;
      } & Record<string, unknown>;

      if (isCleanedUp) return;
      if (hasReachedPollingDeadline()) {
        emitTimeout();
        return;
      }

      const failureCode = assertBrowserSafeStatusPayload(data);

      // Map gateway status to SDK-friendly status
      const mappedStatus = mapGatewayStatus(data.status);

      // Create event based on response
      const event: StatusEvent = {
        type: data.error ? "error" : "status",
        status: mappedStatus,
        error: data.error,
        failureCode,
        timestamp: new Date().toISOString(),
      };

      // Emit event if status changed or if it's a terminal state
      if (mappedStatus !== lastStatus || isTerminalStatus(mappedStatus)) {
        lastStatus = mappedStatus;
        onEvent(event);
      }

      // Stop polling if terminal state
      if (isTerminalStatus(mappedStatus)) {
        cleanup();
        return;
      }

      // A healthy answer ends any backoff
      currentInterval = Math.min(currentInterval, steadyInterval);
      scheduleNextPoll(steadyInterval);
    } catch (error) {
      if (isCleanedUp) return;

      if (hasReachedPollingDeadline()) {
        emitTimeout();
        return;
      }

      // A per-request timeout is retryable until the verification expires.
      if (error instanceof Error && error.name === "AbortError") {
        scheduleNextPoll(nextInterval(currentInterval));
        return;
      }

      const authboundError = AuthboundError.from(error);

      if (config.debug) {
        console.error("[Authbound] Polling error:", authboundError.message);
      }

      // For retryable errors, continue polling with backoff
      if (authboundError.retryable) {
        scheduleNextPoll(nextInterval(currentInterval));
        return;
      }

      // For non-retryable errors, notify and stop
      if (onError) {
        onError(authboundError);
      }

      const errorEvent: StatusEvent = {
        type: "error",
        status: "error",
        error: {
          code: authboundError.code,
          message: authboundError.message,
        },
        timestamp: new Date().toISOString(),
      };
      onEvent(errorEvent);
      cleanup();
    } finally {
      clearTimeout(requestTimeoutId);
      if (activeAbortController === abortController) {
        activeAbortController = null;
      }
    }
  }

  function scheduleNextPoll(followingInterval: number): void {
    if (isCleanedUp) return;

    const remainingTime = pollingDeadline - Date.now();
    if (remainingTime <= 0 || !Number.isFinite(remainingTime)) {
      emitTimeout();
      return;
    }
    const delay = Math.min(currentInterval, remainingTime);

    if (config.debug) {
      console.log(`[Authbound] Next poll in ${delay}ms`);
    }

    currentInterval = followingInterval;
    timeoutId = setTimeout(poll, delay);
  }

  function cleanup(): void {
    isCleanedUp = true;
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (config.debug) {
      console.log("[Authbound] Polling subscription cleaned up");
    }
  }

  // Start polling immediately
  poll();

  // Return cleanup function
  return cleanup;
}

// ============================================================================
// Manual Poll Function
// ============================================================================

/**
 * Perform a single poll request.
 *
 * Use this for manual polling when automatic subscription isn't needed.
 */
export async function pollOnce(
  config: ResolvedConfig,
  verificationId: VerificationId,
  clientToken: ClientToken
): Promise<{
  status: VerificationUiStatus;
  error?: { code: string; message: string };
  timeRemaining?: number;
}> {
  const url = new URL(
    `/v1/verifications/${verificationId}/status`,
    config.gatewayUrl
  );

  const response = await fetch(url.toString(), {
    headers: {
      ...authboundContractHeaders(),
      Authorization: `Bearer ${clientToken}`,
      Accept: "application/json",
      "x-authbound-publishable-key": config.publishableKey,
    },
  });

  if (!response.ok) {
    throw await createPollingResponseError(response);
  }

  const data = (await response.json()) as {
    status: string;
    error?: { code: string; message: string };
    timeRemaining?: number;
  } & Record<string, unknown>;
  assertBrowserSafeStatusPayload(data);

  return {
    status: mapGatewayStatus(data.status),
    ...(data.error ? { error: data.error } : {}),
    ...(typeof data.timeRemaining === "number"
      ? { timeRemaining: data.timeRemaining }
      : {}),
  };
}

async function createPollingResponseError(
  response: Response
): Promise<AuthboundError> {
  return AuthboundError.fromResponse(response, await readErrorBody(response));
}

async function readErrorBody(response: Response): Promise<
  | {
      code?: string;
      message?: string;
      error?: string;
      details?: Record<string, unknown>;
      [key: string]: unknown;
    }
  | undefined
> {
  try {
    const body = (await response.json()) as unknown;
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as {
          code?: string;
          message?: string;
          error?: string;
          details?: Record<string, unknown>;
          [key: string]: unknown;
        })
      : undefined;
  } catch {
    return;
  }
}
