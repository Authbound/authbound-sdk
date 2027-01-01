import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../client/factory";
import { createBrowserVerificationFlow } from "./browser-flow";

const POLICY = "pol_age_over_18_authbound_v1" as never;
const session = {
  isVerified: true,
  verification: {
    isVerified: true,
    status: "VERIFIED",
    verificationId: "vrf_earlier",
    policyId: POLICY,
    // The server uses the verification ID when nobody named the person.
    userRef: "vrf_earlier",
  },
};
const sessionOfUser1 = {
  ...session,
  verification: { ...session.verification, userRef: "user_1" },
};

let answer: () => Response | Promise<Response>;
const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
  if (init?.method === "POST") {
    return Response.json({
      verificationId: "vrf_new",
      authorizationRequestUrl: "openid4vp://authorize?request_uri=x",
      clientToken: "client_token",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
  }
  return input.startsWith("https://api.authbound.test")
    ? new Promise<Response>(() => {})
    : answer();
});

function createFlow(options: { sessionMode?: "sdk" | "manual" } = {}) {
  const config = {
    policyId: POLICY,
    sessionMode: options.sessionMode ?? "sdk",
  };
  const client = createClient({
    ...config,
    publishableKey: "pk_test_1234567890" as never,
    gatewayUrl: "https://api.authbound.test",
  });
  client.subscribeToStatus = () => () => {};
  return createBrowserVerificationFlow({ ...config, client });
}

describe("resume", () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockClear();
    answer = () => Response.json(session);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows the session of an earlier verification and starts nothing", async () => {
    const flow = createFlow();

    expect(await flow.resume()).toBe(true);

    expect(flow.getState()).toEqual({
      status: "verified",
      verificationId: "vrf_earlier",
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/authbound/status",
    ]);
  });

  it.each([
    [
      "no session",
      () => Response.json({ isVerified: false, verification: null }),
    ],
    ["a page instead of an answer", () => new Response("<html>")],
    ["an error", () => Response.json({ error: "Not found" }, { status: 404 })],
    ["no connection", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "a session of another policy",
      () =>
        Response.json({
          ...session,
          verification: { ...session.verification, policyId: "pol_other_v1" },
        }),
    ],
    [
      "a session without a policy",
      () =>
        Response.json({
          ...session,
          verification: { ...session.verification, policyId: undefined },
        }),
    ],
  ])("leaves the page as it is on %s", async (_case, response) => {
    answer = response;
    const flow = createFlow();

    expect(await flow.resume()).toBe(false);
    expect(flow.getState()).toEqual({ status: "idle" });
  });

  it.each([
    ["user_1", true],
    ["user_2", false],
    [undefined, false],
  ])("shows the session of user_1 to %s: %s", async (customerUserRef, shown) => {
    answer = () => Response.json(sessionOfUser1);

    expect(await createFlow().resume({ customerUserRef })).toBe(shown);
  });

  it("does not show a session without a person to a named one", async () => {
    expect(await createFlow().resume({ customerUserRef: "user_1" })).toBe(
      false
    );
  });

  it("shows nothing for a question that the page has withdrawn", async () => {
    const flow = createFlow();
    const question = new AbortController();
    const resumed = flow.resume({ signal: question.signal });
    question.abort();

    expect(await resumed).toBe(false);
    expect(flow.getState()).toEqual({ status: "idle" });
  });

  it("asks nobody when the app keeps its own sessions", async () => {
    expect(await createFlow({ sessionMode: "manual" }).resume()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives way to a start that came first", async () => {
    let answerLate: (response: Response) => void = () => {};
    answer = () =>
      new Promise((resolve) => {
        answerLate = resolve;
      });
    const flow = createFlow();
    const resumed = flow.resume();
    await flow.start();
    answerLate(Response.json(session));

    expect(await resumed).toBe(false);
    expect(flow.getState()).toMatchObject({
      status: "pending",
      verificationId: "vrf_new",
    });
  });

  it("stays out of the way after a reset", async () => {
    const flow = createFlow();
    await flow.resume();
    flow.reset();

    expect(await flow.resume()).toBe(false);
    expect(flow.getState()).toEqual({ status: "idle" });
  });

  it("ends a loop between the page and a route that refuses the session", async () => {
    vi.useFakeTimers();
    for (let visit = 0; visit < 3; visit += 1) {
      expect(await createFlow().resume()).toBe(true);
    }
    expect(await createFlow().resume()).toBe(false);

    vi.advanceTimersByTime(31_000);
    expect(await createFlow().resume()).toBe(true);
  });
});
