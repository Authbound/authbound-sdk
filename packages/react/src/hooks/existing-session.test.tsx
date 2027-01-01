// @vitest-environment happy-dom

import { cleanup, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VerificationWall } from "../components/verification-wall";
import { AuthboundProvider } from "../context/authbound-context";
import { useVerification } from "./useVerification";

const POLICY = "pol_age_over_18_authbound_v1" as never;

function AutoStart() {
  return <p>{useVerification({ autoStart: true }).status}</p>;
}

describe("a page that opens again", () => {
  const posts: string[] = [];
  let hasSession = true;

  beforeEach(() => {
    sessionStorage.clear();
    posts.length = 0;
    vi.stubGlobal("navigator", {
      locks: { request: (_: string, run: () => unknown) => run() },
    });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(url);
        return new Promise(() => {});
      }
      return Response.json(
        hasSession
          ? {
              isVerified: true,
              verification: { verificationId: "vrf_earlier", policyId: POLICY },
            }
          : { isVerified: false, verification: null }
      );
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  // Strict mode runs every effect twice, as a development build does.
  function openPage(page: React.ReactNode) {
    return render(
      <StrictMode>
        <AuthboundProvider
          gatewayUrl="https://api.authbound.test"
          policyId={POLICY}
          publishableKey="pk_test_1234567890"
        >
          {page}
        </AuthboundProvider>
      </StrictMode>
    );
  }

  it("lets a verified person in without a click", async () => {
    hasSession = true;
    const onVerified = vi.fn();
    const { container } = openPage(
      <VerificationWall onVerified={onVerified}>Welcome</VerificationWall>
    );

    await waitFor(() => expect(container.textContent).toContain("Welcome"));
    expect(container.querySelector("button")).toBeNull();
    expect(onVerified).toHaveBeenCalledExactlyOnceWith({
      verificationId: "vrf_earlier",
      status: "verified",
    });
  });

  it.each([
    [true, []],
    [false, ["/api/authbound/verification"]],
  ])("auto-starts only without a session (%s)", async (session, expected) => {
    hasSession = session;
    const { container } = openPage(<AutoStart />);

    await waitFor(() =>
      session
        ? expect(container.textContent).toContain("verified")
        : expect(posts).not.toEqual([])
    );
    expect(posts).toEqual(expected);
  });
});
