import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@nuxt/kit", () => ({
  addComponent: vi.fn(),
  addImports: vi.fn(),
  addPlugin: vi.fn(),
  addServerHandler: vi.fn(),
  createResolver: () => ({ resolve: (path: string) => path }),
  defineNuxtModule: (definition: unknown) => definition,
}));

import authboundModule from "../module";

type ModuleSetup = (
  options: Record<string, unknown>,
  nuxt: {
    options: {
      build: { transpile: string[] };
      runtimeConfig: {
        authbound?: Record<string, unknown>;
        public: { authbound?: Record<string, unknown> };
      };
      vite: { optimizeDeps?: { include?: string[] } };
    };
  }
) => void;

const setup = (authboundModule as unknown as { setup: ModuleSetup }).setup;

function createNuxt(include: string[] = []) {
  return {
    options: {
      build: { transpile: [] as string[] },
      runtimeConfig: {
        authbound: {},
        public: { authbound: {} },
      },
      vite: { optimizeDeps: { include } },
    },
  };
}

describe("Authbound Nuxt module", () => {
  it("pre-bundles qrcode while preserving consumer optimize dependencies", () => {
    const nuxt = createNuxt(["consumer-dependency"]);

    setup({}, nuxt);

    expect(nuxt.options.vite.optimizeDeps.include).toEqual([
      "consumer-dependency",
      "@authbound/vue > qrcode",
    ]);
  });

  it("does not duplicate an existing qrcode optimizer entry", () => {
    const nuxt = createNuxt(["@authbound/vue > qrcode"]);

    setup({}, nuxt);

    expect(nuxt.options.vite.optimizeDeps.include).toEqual([
      "@authbound/vue > qrcode",
    ]);
  });

  it("omits an unset provider from serialized runtime config", () => {
    const nuxt = createNuxt();

    setup({}, nuxt);

    expect(nuxt.options.runtimeConfig.authbound).not.toHaveProperty("provider");
  });

  describe("secrets", () => {
    const secrets = {
      AUTHBOUND_SECRET_KEY: "sk_test_made_up_for_this_test",
      AUTHBOUND_SESSION_SECRET: "made-up-session-secret-for-this-test",
      AUTHBOUND_WEBHOOK_SECRET: "whsec_made_up_for_this_test",
    };

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    function setupWithSecrets(options: Record<string, unknown>) {
      for (const [name, value] of Object.entries(secrets)) {
        vi.stubEnv(name, value);
      }
      const nuxt = createNuxt();
      setup(options, nuxt);
      return nuxt.options.runtimeConfig.authbound;
    }

    // Nuxt writes the runtime config into the built server. An empty string, not
    // a missing key, keeps NUXT_AUTHBOUND_API_KEY and the others working.
    const readAtStart = { apiKey: "", sessionSecret: "", webhookSecret: "" };

    it("leaves the environment's secrets out of the build", () => {
      expect(setupWithSecrets({})).toMatchObject(readAtStart);
    });

    it("leaves them out when nuxt.config passes them on", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      expect(
        setupWithSecrets({
          apiKey: secrets.AUTHBOUND_SECRET_KEY,
          sessionSecret: secrets.AUTHBOUND_SESSION_SECRET,
          webhookSecret: secrets.AUTHBOUND_WEBHOOK_SECRET,
        })
      ).toMatchObject(readAtStart);
      expect(warn).not.toHaveBeenCalled();
    });

    it("keeps a secret it cannot read at start, and says so", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      expect(
        setupWithSecrets({ apiKey: "sk_test_from_another_variable" })
      ).toMatchObject({
        ...readAtStart,
        apiKey: "sk_test_from_another_variable",
      });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/authbound\.apiKey.*AUTHBOUND_SECRET_KEY/)
      );
      expect(warn.mock.calls.join()).not.toContain("sk_test_");
    });
  });
});
