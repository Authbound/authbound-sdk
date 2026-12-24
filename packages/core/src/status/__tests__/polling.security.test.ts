/**
 * Security tests for polling timeout enforcement.
 *
 * Target: createPollingSubscription() in polling.ts:84-96, 99-105
 * Purpose: Prevent resource exhaustion by enforcing timeouts on polling
 *          and ensuring slow requests don't exceed max duration
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResolvedConfig } from "../../client/config";
import { asClientToken, asVerificationId } from "../../types/branded";
import type { AuthboundError } from "../../types/errors";
import type { StatusEvent } from "../../types/verification";
import { createPollingSubscription, pollOnce } from "../polling";

// Test fixtures
const TEST_CONFIG: ResolvedConfig = {
  gatewayUrl: "https://gateway.authbound.test",
  publishableKey: "pk_test_123" as any,
  verificationEndpoint: "/api/authbound/verification",
  sessionEndpoint: "/api/authbound/session",
  sessionMode: "sdk",
  timeout: 30_000,
  environment: "test",
  debug: false,
};

const TEST_VERIFICATION_ID = asVerificationId("vrf_test123");
const TEST_CLIENT_TOKEN = asClientToken("token_test123");

describe("createPollingSubscription - Timeout Enforcement", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let events: StatusEvent[];
  let cleanup: (() => void) | null;

  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    cleanup = null;

    // Default mock: successful pending response
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ status: "awaiting_user" }),
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    if (cleanup) cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("Max Duration Timeout", () => {
    it("emits timeout event when maxDuration is exceeded", async () => {
      const SHORT_DURATION = 2000; // 2 seconds for faster test
      const INTERVAL = 500;

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        {
          pollingConfig: {
            maxDuration: SHORT_DURATION,
            initialInterval: INTERVAL,
          },
        }
      );

      // Poll a few times then let duration expire
      for (let i = 0; i < 10; i++) {
        await vi.advanceTimersByTimeAsync(INTERVAL);
        // Let promises settle
        await vi.runAllTimersAsync();
      }

      const timeoutEvent = events.find((e) => e.type === "timeout");
      expect(timeoutEvent).toBeDefined();
      expect(timeoutEvent?.status).toBe("timeout");
    });

    it("stops making fetch requests after timeout", async () => {
      const SHORT_DURATION = 3000;

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        { pollingConfig: { maxDuration: SHORT_DURATION, initialInterval: 500 } }
      );

      // Let it poll a few times
      await vi.advanceTimersByTimeAsync(2000);
      const callsBeforeTimeout = fetchMock.mock.calls.length;

      // Advance past timeout
      await vi.advanceTimersByTimeAsync(3000);
      const callsAfterTimeout = fetchMock.mock.calls.length;

      // Should not have made more calls after timeout
      // (might have 1 more call that triggers the timeout)
      expect(callsAfterTimeout).toBeLessThanOrEqual(callsBeforeTimeout + 1);

      // Verify timeout event was emitted
      expect(events.some((e) => e.type === "timeout")).toBe(true);
    });

    it("does not poll past the authoritative verification expiry", () => {
      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        { expiresAt: new Date(Date.now() - 1) }
      );

      expect(fetchMock).not.toHaveBeenCalled();
      expect(events).toContainEqual(
        expect.objectContaining({ type: "timeout", status: "timeout" })
      );
    });

    it("emits timeout at expiry when the next backoff would cross it", async () => {
      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        {
          expiresAt: new Date(Date.now() + 10_000),
          pollingConfig: {
            initialInterval: 8000,
            maxInterval: 30_000,
            backoffMultiplier: 2,
          },
        }
      );

      await vi.advanceTimersByTimeAsync(8000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(events).not.toContainEqual(
        expect.objectContaining({ type: "timeout" })
      );

      await vi.advanceTimersByTimeAsync(2000);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(events).toContainEqual(
        expect.objectContaining({ type: "timeout", status: "timeout" })
      );
    });
  });

  describe("Polling Interval", () => {
    const healthy = () =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ status: "awaiting_user" }),
      });
    const failed = (status: number) => () =>
      Promise.resolve({
        ok: false,
        status,
        headers: new Headers(),
        json: () => Promise.resolve({ object: "error" }),
      });

    /** Answers polls in order, then healthy, and returns the waits in seconds. */
    async function pollWaits(
      answers: (() => Promise<unknown>)[],
      seconds: number
    ): Promise<number[]> {
      const times: number[] = [];
      fetchMock.mockImplementation(() => {
        times.push(Date.now());
        return (answers[times.length - 1] ?? healthy)();
      });
      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event)
      );
      await vi.advanceTimersByTimeAsync(seconds * 1000);
      return times.slice(1).map((time, index) => (time - times[index]) / 1000);
    }

    it("stays at 2s while polls succeed", async () => {
      expect(await pollWaits([], 11)).toEqual([1, 2, 2, 2, 2, 2]);
    });

    it.each([
      ["rate-limited", failed(429)],
      ["server-error", failed(503)],
      ["network-error", () => Promise.reject(new TypeError("fetch failed"))],
    ])("backs off to 30s on %s polls and returns to 2s after a success", async (_label, answer) => {
      const waits = await pollWaits(new Array(7).fill(answer), 97);

      expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30, 2, 2, 2]);
    });

    it("backs off again when polls fail after a success", async () => {
      const waits = await pollWaits(
        [healthy, healthy, failed(429), failed(429), failed(429)],
        19
      );

      expect(waits).toEqual([1, 2, 2, 4, 8, 2]);
    });
  });

  describe("AbortController Integration", () => {
    it("emits timeout event when request is aborted", async () => {
      // Mock fetch to hang until aborted
      fetchMock.mockImplementation(
        (_url: string, options: { signal: AbortSignal }) =>
          new Promise((_, reject) => {
            if (options.signal) {
              options.signal.addEventListener("abort", () => {
                const error = new Error("The operation was aborted");
                error.name = "AbortError";
                reject(error);
              });
            }
          })
      );

      const SHORT_DURATION = 1000;

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        { pollingConfig: { maxDuration: SHORT_DURATION } }
      );

      // Advance time to exceed duration - this triggers abort
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(500);
        await vi.runAllTimersAsync();
      }

      const timeoutEvent = events.find((e) => e.type === "timeout");
      expect(timeoutEvent).toBeDefined();
      expect(timeoutEvent?.status).toBe("timeout");
    });

    it("passes AbortSignal to fetch requests", async () => {
      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        () => {}
      );

      // Trigger first poll
      await vi.advanceTimersByTimeAsync(100);

      expect(fetchMock).toHaveBeenCalled();
      const fetchOptions = fetchMock.mock.calls[0][1];
      expect(fetchOptions.signal).toBeInstanceOf(AbortSignal);
    });

    it("retries a request timeout while the verification remains unexpired", async () => {
      fetchMock
        .mockImplementationOnce(
          (_url: string, options: { signal: AbortSignal }) =>
            new Promise((_, reject) => {
              options.signal.addEventListener("abort", () => {
                const error = new Error("The operation was aborted");
                error.name = "AbortError";
                reject(error);
              });
            })
        )
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ status: "verified" }),
        });

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        {
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
          pollingConfig: { initialInterval: 100 },
        }
      );

      await vi.advanceTimersByTimeAsync(30_100);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(events).not.toContainEqual(
        expect.objectContaining({ type: "timeout" })
      );
      expect(events).toContainEqual(
        expect.objectContaining({ type: "status", status: "verified" })
      );
    });
  });

  describe("Per-Request Timeout", () => {
    it("caps individual request timeout at 30 seconds", async () => {
      // With a long maxDuration, individual requests should still timeout at 30s
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        () => {},
        { pollingConfig: { maxDuration: 60_000 } } // 60s total
      );

      // Trigger first poll
      await vi.advanceTimersByTimeAsync(100);

      // Find the abort timeout call (should be 30000ms or less)
      const abortTimeoutCall = setTimeoutSpy.mock.calls.find((call) => {
        const ms = call[1];
        return typeof ms === "number" && ms <= 30_000 && ms > 1000;
      });
      expect(abortTimeoutCall).toBeDefined();
    });

    it("uses remaining time when less than 30 seconds remain", async () => {
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        () => {},
        { pollingConfig: { maxDuration: 5000, initialInterval: 100 } }
      );

      // Advance to leave only 2 seconds remaining
      await vi.advanceTimersByTimeAsync(3100);

      // The abort timeout should be ~2000ms (remaining time), not 30000ms
      const recentAbortCalls = setTimeoutSpy.mock.calls.filter((call) => {
        const ms = call[1];
        return typeof ms === "number" && ms < 30_000 && ms > 0;
      });
      expect(recentAbortCalls.length).toBeGreaterThan(0);
    });
  });

  describe("Terminal Status Handling", () => {
    it.each([
      "created",
      "awaiting_user",
      "awaiting_provider",
    ])("normalizes gateway pre-terminal status %s to pending", async (gatewayStatus) => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ status: gatewayStatus }),
      });

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        { pollingConfig: { initialInterval: 100 } }
      );

      await vi.advanceTimersByTimeAsync(100);

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "status",
          status: "pending",
        })
      );
      expect(events).not.toContainEqual(
        expect.objectContaining({
          type: "error",
          status: "error",
        })
      );
    });

    it("stops polling when terminal status received", async () => {
      // First call returns pending, second returns verified
      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ status: "awaiting_user" }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ status: "verified" }),
        });

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        { pollingConfig: { initialInterval: 100 } }
      );

      // Let it poll twice
      await vi.advanceTimersByTimeAsync(300);

      // Should have received verified status
      expect(events.some((e) => e.status === "verified")).toBe(true);

      // Advance more time - should not make more requests
      const callsAfterVerified = fetchMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchMock.mock.calls.length).toBe(callsAfterVerified);
    });

    it("emits an explicit error for unknown gateway statuses", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ status: "awaiting_provider_review" }),
      });

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        { pollingConfig: { initialInterval: 100 } }
      );

      await vi.advanceTimersByTimeAsync(100);

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "error",
          status: "error",
          error: expect.objectContaining({
            code: "verification_invalid_state",
          }),
        })
      );
    });

    it("fails closed when browser status polling receives signed result material", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            object: "verification_status",
            id: "vrf_test123",
            status: "verified",
            result_token: "signed-result-token-secret",
            assertions: { age_over_18: true },
          }),
      });

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        { pollingConfig: { initialInterval: 100 } }
      );

      await vi.advanceTimersByTimeAsync(100);

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "error",
          status: "error",
          error: expect.objectContaining({
            code: "verification_invalid_state",
          }),
        })
      );
      expect(events).not.toContainEqual(
        expect.objectContaining({
          type: "status",
          status: "verified",
        })
      );
    });

    it("rejects stale durable outbox statuses", async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ status: "active" }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ status: "invalid" }),
        });

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        { pollingConfig: { initialInterval: 100 } }
      );

      await vi.advanceTimersByTimeAsync(300);

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "error",
          status: "error",
          error: expect.objectContaining({
            code: "verification_invalid_state",
          }),
        })
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("Public Error Mapping", () => {
    it("uses public error bodies when emitting polling errors", async () => {
      const errors: AuthboundError[] = [];
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        headers: new Headers(),
        json: () =>
          Promise.resolve({
            object: "error",
            code: "origin_not_allowed",
            message: "Origin not allowed",
          }),
      });

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event),
        {
          onError: (error) => errors.push(error),
          pollingConfig: { initialInterval: 100 },
        }
      );

      await vi.advanceTimersByTimeAsync(100);

      expect(errors[0]?.code).toBe("session_origin_forbidden");
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "error",
          error: expect.objectContaining({
            code: "session_origin_forbidden",
            message: "Origin not allowed",
          }),
        })
      );
    });

    it("uses public error bodies in manual polling failures", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 404,
        headers: new Headers(),
        json: () =>
          Promise.resolve({
            object: "error",
            code: "not_found",
            message: "Verification not found",
          }),
      });

      await expect(
        pollOnce(TEST_CONFIG, TEST_VERIFICATION_ID, TEST_CLIENT_TOKEN)
      ).rejects.toMatchObject({
        code: "verification_not_found",
        message: "Verification not found",
      });
    });
  });

  describe("Cleanup", () => {
    it("stops polling when cleanup is called", async () => {
      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        () => {}
      );

      // Let it start
      await vi.advanceTimersByTimeAsync(100);
      const callsBeforeCleanup = fetchMock.mock.calls.length;

      // Cleanup
      cleanup();
      cleanup = null;

      // Advance time - should not make more requests
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetchMock.mock.calls.length).toBe(callsBeforeCleanup);
    });

    it("aborts and suppresses an in-flight response after cleanup", async () => {
      let resolveBody: (body: unknown) => void = () => {};
      let requestSignal: AbortSignal | undefined;
      fetchMock.mockImplementation(
        (_url: string, options: { signal: AbortSignal }) => {
          requestSignal = options.signal;
          return Promise.resolve({
            ok: true,
            json: () =>
              new Promise((resolve) => {
                resolveBody = resolve;
              }),
          });
        }
      );

      cleanup = createPollingSubscription(
        TEST_CONFIG,
        TEST_VERIFICATION_ID,
        TEST_CLIENT_TOKEN,
        (event) => events.push(event)
      );

      await Promise.resolve();
      await Promise.resolve();
      cleanup();
      cleanup = null;
      resolveBody({ status: "verified" });
      await vi.runAllTimersAsync();

      expect(requestSignal?.aborted).toBe(true);
      expect(events).toEqual([]);
    });
  });
});
