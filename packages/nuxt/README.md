# @authbound/nuxt

Nuxt 4 module for Authbound verification flows with runtime components, composables, and server routes.

```sh
pnpm add @authbound/nuxt
```

```ts
import { asPolicyId } from "@authbound/nuxt";

export default defineNuxtConfig({
  modules: ["@authbound/nuxt"],
  authbound: {
    policyId: asPolicyId("pol_age_over_18_eudi_v1"),
    publishableKey: process.env.NUXT_PUBLIC_AUTHBOUND_PK,
    apiUrl: process.env.AUTHBOUND_API_URL,
    apiKey: process.env.AUTHBOUND_SECRET_KEY,
    sessionSecret: process.env.AUTHBOUND_SESSION_SECRET,
  },
});
```

Requires Nuxt 4 and Vue 3.5.34 through 3.x.

`apiUrl` is the Authbound API host your keys belong to. The server routes and
the browser SDK both use it, and `NUXT_PUBLIC_AUTHBOUND_API_URL` overrides it at
runtime. There is no default host: a key works only on the host that issued it.
Without one the server routes answer `500` with `data.code: "MISSING_API_URL"`
(`INVALID_API_URL` for a value that is not an absolute http(s) URL), and `502`
with `data.code: "NETWORK_ERROR"` when the host cannot be reached.

By default the module's server middleware protects every page and server route
of your app: a request without a verified session is redirected to `verifyPath`
(default `/verify`) with a `returnTo` query parameter. Your app provides that
page, for example with the auto-imported `<AuthboundVerificationWall />` or
`useVerification()`. List pages that stay open in `publicRoutes`, or set
`protectedRoutes` to protect only those. The module's own routes under `/api/authbound/` and Nuxt's build assets
under `/_nuxt/` are always open. Set `middleware: false` to protect pages
yourself.

The module exposes the SDK verification and session routes under
`/api/authbound`. After the browser observes a verified status, the session route
validates the pending same-origin binding and fetches the signed result with your
secret key before setting the SDK cookie. Both routes accept only the
configured `policyId`: the session route sets no cookie for a verification of
another policy, and records the policy ID in the session.

When the page opens, it asks your server for the session of an earlier
verification (`GET /api/authbound/status`, beside your session endpoint). A person
who still has one for the same policy sees the verified state at once, and
`onVerified` is called. Nothing new is started. The module has this route.

A session that was created for a named person (`customerUserRef`) is
shown only when the page names the same person: pass `customerUserRef` to
`VerificationWall` or `useVerification`, and render it once you know who it is.
When someone else signs in, load the page again, or call `reset()` from
`useVerification()`.

Without `allowedOrigins` the session route accepts only requests from the app's
own origin. In current browsers this also works behind a proxy that changes the
host. For older browsers, set `allowedOrigins` to the app's public origin, or use
`trustProxy` when your infrastructure sets the forwarded headers. Cross-site
requests are always refused.

SDK-managed sessions require the Web Locks API. Same-origin tabs serialize browser session mutations under a lock keyed by the resolved endpoint origin. For browsers or embedded webviews without `navigator.locks`, or when several origins share a parent-domain cookie, set `sessionMode: "manual"` and coordinate session creation on your server.

Use `@authbound/vue` directly only when you are building a non-Nuxt Vue app.
