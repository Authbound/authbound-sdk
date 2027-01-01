import { afterEach, describe, expect, it, vi } from "vitest";

const runtimeConfig = vi.hoisted(() => ({
  current: { public: { authbound: {} as Record<string, unknown> } },
}));

vi.mock("nuxt/app", () => ({
  defineNuxtPlugin: (definition: unknown) => definition,
  useRuntimeConfig: () => runtimeConfig.current,
}));

vi.mock("@authbound/vue", () => ({
  AuthboundPlugin: { install: vi.fn() },
}));

import plugin from "../runtime/plugin";

const setup = (
  plugin as unknown as {
    setup: (nuxtApp: { vueApp: unknown }) => {
      provide: { authbound: { client: unknown } };
    };
  }
).setup;

const publishableKey = `pk_test_${"x".repeat(32)}`;

describe("Authbound Nuxt plugin", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names the missing API URL, not the key, when only the API URL is missing", () => {
    runtimeConfig.current = {
      public: { authbound: { publishableKey, apiUrl: "" } },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = setup({ vueApp: {} });

    expect(result.provide.authbound.client).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Missing API URL")
    );
    expect(error).not.toHaveBeenCalled();
  });

  it("names the variable that sets the publishable key at start", () => {
    runtimeConfig.current = {
      public: { authbound: { apiUrl: "https://api.authbound.test" } },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    setup({ vueApp: {} });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("NUXT_PUBLIC_AUTHBOUND_PUBLISHABLE_KEY")
    );
  });

  it("reports a malformed publishable key", () => {
    runtimeConfig.current = {
      public: {
        authbound: {
          publishableKey: "not-a-key",
          apiUrl: "https://api.authbound.test",
        },
      },
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    setup({ vueApp: {} });

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("Invalid publishable key format")
    );
  });
});
