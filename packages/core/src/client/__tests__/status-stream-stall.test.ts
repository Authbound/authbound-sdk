/**
 * A proxy that blocks event streams without an error: it buffers the stream,
 * closes it at once, or answers with a block page. The client must notice and
 * fall back to polling instead of waiting until the verification expires.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthboundError } from "../../types/errors";
import { createClient } from "../factory";

const streamUrl =
  "https://gateway.authbound.test/v1/verifications/vrf_test123/events/sse";
const statusUrl =
  "https://gateway.authbound.test/v1/verifications/vrf_test123/status";

const OPENING_COMMENT = ": connected\n\n";
const STATUS_EVENT = `id: 1\nevent: status\ndata: ${JSON.stringify({ status: "awaiting_user" })}\n\n`;
const KEEP_ALIVE = ": keep-alive\n\n";

type StreamScript = {
  contentType?: string;
  /** Chunks written as soon as the stream opens. */
  initial?: string[];
  /** Write a keep-alive comment at this interval. */
  keepAliveMs?: number;
  /** Close the stream this long after it opens. */
  closeAfterMs?: number;
};

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

/** A response that behaves like fetch's: aborting the request errors its body. */
function streamResponse(signal: AbortSignal, script: StreamScript): Response {
  const encoder = new TextEncoder();
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let closing: ReturnType<typeof setTimeout> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const stop = () => {
        clearInterval(keepAlive);
        clearTimeout(closing);
      };
      for (const chunk of script.initial ?? []) {
        controller.enqueue(encoder.encode(chunk));
      }
      if (script.keepAliveMs) {
        keepAlive = setInterval(
          () => controller.enqueue(encoder.encode(KEEP_ALIVE)),
          script.keepAliveMs
        );
      }
      if (script.closeAfterMs !== undefined) {
        closing = setTimeout(() => {
          stop();
          controller.close();
        }, script.closeAfterMs);
      }
      signal.addEventListener("abort", () => {
        stop();
        controller.error(abortError());
      });
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": script.contentType ?? "text/event-stream" },
  });
}

/** fetch for a request a proxy holds: it answers only when aborted. */
function heldRequest(signal: AbortSignal): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(abortError()));
  });
}

function stubTransports(
  openStream: (signal: AbortSignal, attempt: number) => Promise<Response>
) {
  let streamAttempts = 0;
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (url.startsWith(streamUrl)) {
      streamAttempts++;
      return openStream(init.signal as AbortSignal, streamAttempts);
    }
    return new Response(JSON.stringify({ status: "awaiting_user" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  // A reconnect adds `?after=<last event id>` to the stream URL.
  return (url: string) =>
    fetchMock.mock.calls.filter(([called]) => called.split("?")[0] === url)
      .length;
}

function subscribe(
  options: {
    onError?: (error: AuthboundError) => void;
    fallbackToPolling?: boolean;
  } = {}
) {
  return createClient({
    publishableKey: "pk_test_public123" as never,
    gatewayUrl: "https://gateway.authbound.test",
  }).subscribeToStatus(
    "vrf_test123" as never,
    "client_token_123" as never,
    () => {},
    options
  );
}

describe("subscribeToStatus behind a proxy that blocks event streams", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("polls when the stream request never answers", async () => {
    const calls = stubTransports(heldRequest);
    const cleanup = subscribe();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(calls(streamUrl)).toBe(2);
    expect(calls(statusUrl)).toBeGreaterThan(0);
    cleanup();
  });

  it("polls when the stream answers 200 and then sends nothing", async () => {
    const calls = stubTransports(async (signal) => streamResponse(signal, {}));
    const cleanup = subscribe();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(calls(streamUrl)).toBe(2);
    expect(calls(statusUrl)).toBeGreaterThan(0);
    cleanup();
  });

  it("reconnects, then polls, when an open stream goes silent", async () => {
    const calls = stubTransports(async (signal, attempt) =>
      streamResponse(
        signal,
        attempt === 1 ? { initial: [OPENING_COMMENT, STATUS_EVENT] } : {}
      )
    );
    const cleanup = subscribe();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls(streamUrl)).toBe(1);
    expect(calls(statusUrl)).toBe(0);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls(streamUrl)).toBe(2);
    expect(calls(statusUrl)).toBeGreaterThan(0);
    cleanup();
  });

  it("polls when the stream closes at once on every connection", async () => {
    const calls = stubTransports(async (signal) =>
      streamResponse(signal, { initial: [OPENING_COMMENT], closeAfterMs: 0 })
    );
    const cleanup = subscribe();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(calls(streamUrl)).toBe(2);
    expect(calls(statusUrl)).toBeGreaterThan(0);
    cleanup();
  });

  it("polls when the proxy answers with an HTML block page", async () => {
    const calls = stubTransports(async (signal) =>
      streamResponse(signal, {
        contentType: "text/html; charset=utf-8",
        initial: ["<html><body>Blocked</body></html>"],
      })
    );
    const cleanup = subscribe();

    await vi.advanceTimersByTimeAsync(5000);

    expect(calls(streamUrl)).toBe(2);
    expect(calls(statusUrl)).toBeGreaterThan(0);
    cleanup();
  });

  it("retries, then reports the error, when polling is disabled", async () => {
    const calls = stubTransports(heldRequest);
    const onError = vi.fn();
    const cleanup = subscribe({ fallbackToPolling: false, onError });

    await vi.advanceTimersByTimeAsync(300_000);

    expect(calls(streamUrl)).toBe(6);
    expect(calls(statusUrl)).toBe(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      code: "network_error",
      retryable: true,
    });
    cleanup();
  });

  it.each([
    ["with", true],
    ["without", false],
  ])("keeps reconnecting a healthy stream that ends now and then, %s polling fallback", async (_label, fallbackToPolling) => {
    const calls = stubTransports(async (signal) =>
      streamResponse(signal, {
        initial: [OPENING_COMMENT, STATUS_EVENT],
        keepAliveMs: 30_000,
        closeAfterMs: 5 * 60_000,
      })
    );
    const onError = vi.fn();
    const cleanup = subscribe({ fallbackToPolling, onError });

    await vi.advanceTimersByTimeAsync(60 * 60_000);

    expect(calls(streamUrl)).toBeGreaterThanOrEqual(11);
    expect(calls(statusUrl)).toBe(0);
    expect(onError).not.toHaveBeenCalled();
    cleanup();
  });

  it("leaves no timer or request behind after cleanup", async () => {
    const calls = stubTransports(heldRequest);
    const cleanup = subscribe();

    await vi.advanceTimersByTimeAsync(5000);
    cleanup();
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls(streamUrl)).toBe(1);
    expect(calls(statusUrl)).toBe(0);
  });
});
