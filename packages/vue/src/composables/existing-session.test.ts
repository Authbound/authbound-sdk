// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, h } from "vue";
import { VerificationWall } from "../components/VerificationWall";
import { AuthboundPlugin } from "../plugin";

const POLICY = "pol_age_over_18_authbound_v1";

describe("a page that opens again", () => {
  const posts: string[] = [];
  let hasSession = true;
  let userRef: string | undefined;

  beforeEach(() => {
    sessionStorage.clear();
    posts.length = 0;
    userRef = undefined;
    vi.stubGlobal("navigator", {
      locks: { request: (_: string, run: () => unknown) => run() },
    });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(url);
        return Response.json({ error: "Busy" }, { status: 429 });
      }
      return Response.json(
        hasSession
          ? {
              isVerified: true,
              verification: {
                verificationId: "vrf_earlier",
                policyId: POLICY,
                userRef,
              },
            }
          : { isVerified: false, verification: null }
      );
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function openPage(onVerified = vi.fn(), customerUserRef?: string) {
    const host = document.createElement("div");
    const app = createApp({
      render: () =>
        h(
          VerificationWall,
          { onVerified, customerUserRef },
          { default: () => "Welcome" }
        ),
    });
    app.use(AuthboundPlugin, {
      publishableKey: "pk_test_1234567890",
      policyId: POLICY as never,
      gatewayUrl: "https://api.authbound.test",
    });
    app.mount(host);
    return { app, host, onVerified };
  }

  it("lets a verified person in and starts nothing", async () => {
    hasSession = true;
    const { app, host, onVerified } = openPage();

    await vi.waitFor(() => expect(host.textContent).toBe("Welcome"));
    expect(onVerified).toHaveBeenCalledExactlyOnceWith({
      verificationId: "vrf_earlier",
      status: "verified",
    });
    expect(posts).toEqual([]);
    app.unmount();
  });

  it("shows a person's session only to that person", async () => {
    hasSession = true;
    userRef = "user_1";
    const first = openPage(vi.fn(), "user_1");
    await vi.waitFor(() => expect(first.host.textContent).toBe("Welcome"));
    expect(posts).toEqual([]);
    first.app.unmount();

    const second = openPage(vi.fn(), "user_2");
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    expect(second.onVerified).not.toHaveBeenCalled();
    second.app.unmount();
  });

  it("starts by itself when there is no session", async () => {
    hasSession = false;
    const { app, onVerified } = openPage();

    await vi.waitFor(() =>
      expect(posts).toEqual(["/api/authbound/verification"])
    );
    expect(onVerified).not.toHaveBeenCalled();
    app.unmount();
  });
});
