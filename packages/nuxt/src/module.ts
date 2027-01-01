/**
 * @authbound/nuxt
 *
 * Nuxt 4 module for Authbound wallet verification.
 *
 * @example
 * ```ts
 * // nuxt.config.ts
 * export default defineNuxtConfig({
 *   modules: ['@authbound/nuxt'],
 *   authbound: {
 *     publicRoutes: ['/', '/about'],
 *     policyId: 'YOUR_POLICY_ID',
 *   },
 * });
 * ```
 */

import type {
  PolicyId,
  ProviderPreference,
  PublishableKey,
  VerificationProviderOptions,
} from "@authbound/core";
import type { AnyWebhookEvent } from "@authbound/server";
import {
  addComponent,
  addImports,
  addPlugin,
  addServerHandler,
  createResolver,
  defineNuxtModule,
} from "@nuxt/kit";

export type {
  ProviderPreference,
  VerificationProviderOptions,
} from "@authbound/core";
export { asPolicyId } from "@authbound/core";

// ============================================================================
// Module Options
// ============================================================================

export interface ModuleOptions {
  /**
   * Routes that don't require verification.
   * Supports exact paths and wildcards.
   * @default []
   */
  publicRoutes?: string[];

  /**
   * Routes that require verification.
   * If not specified, all non-public routes require verification.
   */
  protectedRoutes?: string[];

  /**
   * Default policy ID for verification.
   */
  policyId?: PolicyId | string;

  /**
   * Publishable key exposed to the browser SDK.
   */
  publishableKey?: PublishableKey | string;

  /**
   * The Authbound API host your keys belong to, used by the server routes
   * and the browser SDK. There is no default: a key works only on the host
   * that issued it.
   * @default process.env.AUTHBOUND_API_URL
   */
  apiUrl?: string;

  /**
   * Verification creation endpoint used by the browser SDK.
   * @default '/api/authbound/verification'
   */
  verificationEndpoint?: string;

  /**
   * Browser session finalization endpoint used by the browser SDK.
   * @default '/api/authbound/session'
   */
  sessionEndpoint?: string;

  /**
   * Whether the SDK should create its own browser session binding.
   * @default 'sdk'
   */
  sessionMode?: "sdk" | "manual";

  /**
   * Authbound secret key used by server routes.
   */
  apiKey?: string;

  /**
   * Application secret used to verify local session cookies.
   */
  sessionSecret?: string;

  /**
   * Public browser origins allowed to finalize SDK-managed sessions.
   */
  allowedOrigins?: string | string[];

  /**
   * Trust Forwarded and X-Forwarded-* headers for public origin detection.
   * Enable only when the app runs behind a trusted reverse proxy.
   */
  trustProxy?: boolean;

  /**
   * Provider to use for verification creation.
   */
  provider?: ProviderPreference;

  /**
   * Provider-specific verification options.
   */
  providerOptions?: VerificationProviderOptions;

  /**
   * Path to redirect for verification.
   * @default '/verify'
   */
  verifyPath?: string;

  /**
   * Cookie name for session storage.
   * @default '__authbound'
   */
  cookieName?: string;

  /**
   * Webhook signing secret.
   */
  webhookSecret?: string;

  /**
   * Webhook timestamp tolerance in seconds.
   * @default 300
   */
  webhookTolerance?: number;

  /**
   * Explicit test/demo escape hatch for unsigned webhooks. Never use in production.
   * @default false
   */
  unsafeSkipWebhookSignatureVerification?: boolean;

  /**
   * Enable server middleware for route protection.
   * @default true
   */
  middleware?: boolean;

  /**
   * Enable debug logging.
   * @default false
   */
  debug?: boolean;
}

declare module "nitropack/types" {
  interface NitroRuntimeHooks {
    /**
     * A webhook event from Authbound with a valid signature. Throw to have the
     * event sent again.
     */
    "authbound:webhook": (event: AnyWebhookEvent) => void | Promise<void>;
  }
}

declare module "@nuxt/schema" {
  interface NuxtConfig {
    authbound?: ModuleOptions;
  }

  interface NuxtOptions {
    authbound?: ModuleOptions;
  }
}

// ============================================================================
// Module Definition
// ============================================================================

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name: "@authbound/nuxt",
    configKey: "authbound",
    compatibility: {
      nuxt: "^4.0.0",
    },
  },
  defaults: {
    publicRoutes: [],
    protectedRoutes: undefined,
    policyId: undefined,
    publishableKey: undefined,
    apiUrl: undefined,
    verificationEndpoint: "/api/authbound/verification",
    sessionEndpoint: "/api/authbound/session",
    sessionMode: "sdk",
    apiKey: undefined,
    sessionSecret: undefined,
    allowedOrigins: undefined,
    trustProxy: false,
    provider: undefined,
    providerOptions: undefined,
    verifyPath: "/verify",
    cookieName: "__authbound",
    webhookSecret: undefined,
    webhookTolerance: 300,
    unsafeSkipWebhookSignatureVerification: false,
    middleware: true,
    debug: false,
  },
  setup(options, nuxt) {
    const resolver = createResolver(import.meta.url);
    if (!nuxt.options.vite.optimizeDeps) {
      nuxt.options.vite.optimizeDeps = {};
    }
    const optimizeDeps = nuxt.options.vite.optimizeDeps;
    if (!optimizeDeps.include) {
      optimizeDeps.include = [];
    }
    const optimizedDependencies = optimizeDeps.include;

    const qrCodeOptimizerEntry = "@authbound/vue > qrcode";
    if (!optimizedDependencies.includes(qrCodeOptimizerEntry)) {
      optimizedDependencies.push(qrCodeOptimizerEntry);
    }

    // Provide options to runtime
    nuxt.options.runtimeConfig.public.authbound = {
      policyId: options.policyId,
      publishableKey:
        options.publishableKey ??
        process.env.NUXT_PUBLIC_AUTHBOUND_PK ??
        process.env.VITE_AUTHBOUND_PK,
      // An empty default keeps NUXT_PUBLIC_AUTHBOUND_API_URL overridable at runtime.
      apiUrl: options.apiUrl ?? process.env.AUTHBOUND_API_URL ?? "",
      verifyPath: options.verifyPath,
      verificationEndpoint: options.verificationEndpoint,
      sessionEndpoint: options.sessionEndpoint,
      sessionMode: options.sessionMode,
      debug: options.debug,
    };

    nuxt.options.runtimeConfig.authbound = {
      policyId: options.policyId,
      ...(options.provider ? { provider: options.provider } : {}),
      providerOptions: options.providerOptions,
      apiKey: options.apiKey ?? process.env.AUTHBOUND_SECRET_KEY,
      sessionSecret:
        options.sessionSecret ?? process.env.AUTHBOUND_SESSION_SECRET,
      allowedOrigins: options.allowedOrigins,
      trustProxy: options.trustProxy,
      webhookSecret:
        options.webhookSecret ?? process.env.AUTHBOUND_WEBHOOK_SECRET,
      webhookTolerance: options.webhookTolerance,
      publicRoutes: options.publicRoutes,
      protectedRoutes: options.protectedRoutes,
      cookieName: options.cookieName,
      middleware: options.middleware,
      unsafeSkipWebhookSignatureVerification:
        options.unsafeSkipWebhookSignatureVerification,
    };

    // Add plugin for SDK setup
    addPlugin({
      src: resolver.resolve("./runtime/plugin"),
    });

    // Auto-import composables
    addImports([
      {
        name: "useVerification",
        from: resolver.resolve("./runtime/composables/useVerification"),
      },
      {
        name: "useAuthbound",
        from: resolver.resolve("./runtime/composables/useAuthbound"),
      },
    ]);

    // Auto-import components
    addComponent({
      name: "AuthboundQRCode",
      filePath: resolver.resolve("./runtime/components/QRCode"),
      export: "QRCode",
    });

    addComponent({
      name: "AuthboundVerificationStatus",
      filePath: resolver.resolve("./runtime/components/VerificationStatus"),
      export: "VerificationStatus",
    });

    addComponent({
      name: "AuthboundStatusBadge",
      filePath: resolver.resolve("./runtime/components/VerificationStatus"),
      export: "StatusBadge",
    });

    addComponent({
      name: "AuthboundVerificationWall",
      filePath: resolver.resolve("./runtime/components/VerificationWall"),
      export: "VerificationWall",
    });

    // Add server middleware for route protection
    if (options.middleware) {
      addServerHandler({
        handler: resolver.resolve("./runtime/server/middleware"),
        middleware: true,
      });
    }

    // Add server API routes
    addServerHandler({
      route: "/api/authbound/verification",
      method: "post",
      handler: resolver.resolve("./runtime/server/api/verification"),
    });

    addServerHandler({
      route: "/api/authbound/webhook",
      method: "post",
      handler: resolver.resolve("./runtime/server/api/webhook"),
    });

    addServerHandler({
      route: "/api/authbound/session",
      method: "post",
      handler: resolver.resolve("./runtime/server/api/session"),
    });

    addServerHandler({
      route: "/api/authbound/stations/:stationId/entry",
      method: "post",
      handler: resolver.resolve("./runtime/server/api/station-entry"),
    });

    addServerHandler({
      route: "/api/authbound/stations/:stationId/display",
      method: "get",
      handler: resolver.resolve("./runtime/server/api/station-display"),
    });

    addServerHandler({
      route: "/api/authbound/stations/:stationId/display/events/sse",
      method: "get",
      handler: resolver.resolve("./runtime/server/api/station-display-events"),
    });

    addServerHandler({
      route: "/api/authbound/stations/:stationId/operator",
      method: "get",
      handler: resolver.resolve("./runtime/server/api/station-operator"),
    });

    addServerHandler({
      route: "/api/authbound/stations/:stationId/operator/events/sse",
      method: "get",
      handler: resolver.resolve("./runtime/server/api/station-operator-events"),
    });

    addServerHandler({
      route:
        "/api/authbound/stations/:stationId/verifications/:verificationId/disclosure",
      method: "get",
      handler: resolver.resolve("./runtime/server/api/station-disclosure"),
    });

    // Transpile runtime
    nuxt.options.build.transpile.push(resolver.resolve("./runtime"));
  },
});

declare module "@nuxt/schema" {
  interface PublicRuntimeConfig {
    authbound: {
      policyId?: PolicyId | string;
      publishableKey?: string;
      apiUrl?: string;
      verifyPath?: string;
      verificationEndpoint?: string;
      sessionEndpoint?: string;
      sessionMode?: "sdk" | "manual";
      debug?: boolean;
    };
  }
  interface RuntimeConfig {
    authbound: {
      policyId?: PolicyId | string;
      provider?: ProviderPreference;
      providerOptions?: VerificationProviderOptions;
      apiKey?: string;
      sessionSecret?: string;
      allowedOrigins?: string | string[];
      trustProxy?: boolean;
      webhookSecret?: string;
      webhookTolerance?: number;
      publicRoutes?: string[];
      protectedRoutes?: string[];
      cookieName?: string;
      middleware?: boolean;
      unsafeSkipWebhookSignatureVerification?: boolean;
    };
  }
}
