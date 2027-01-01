# @authbound/vue

Vue plugin, composables, components, and styles for Authbound verification flows.

```sh
pnpm add @authbound/vue
```

```ts
import { asPolicyId, AuthboundPlugin } from "@authbound/vue";
import "@authbound/vue/styles.css";
import { createApp } from "vue";
import App from "./App.vue";

createApp(App)
  .use(AuthboundPlugin, {
    publishableKey: "pk_test_...",
    gatewayUrl: "https://...", // the Authbound API host your keys belong to
    policyId: asPolicyId("pol_age_over_18_eudi_v1"),
  })
  .mount("#app");
```

`gatewayUrl` is required and has no default, because a key works only on the host that issued it. Use the same value as `AUTHBOUND_API_URL` on your server.

On a phone, `VerificationWall` also shows a button that opens the wallet app, because a phone cannot scan its own screen. Set `:show-deep-link="false"` to leave it out.

Requires Vue 3.5.34 through 3.x. Mount the standard `@authbound/server` router on the same origin so `/api/authbound/verification` and `/api/authbound/session` are available.

The default `sessionMode: "sdk"` requires the Web Locks API. Same-origin tabs serialize browser session mutations under a lock keyed by the resolved endpoint origin. For browsers or embedded webviews without `navigator.locks`, or when several origins share a parent-domain cookie, use `sessionMode: "manual"` and coordinate session creation on your server.

When the page opens, it asks your server for the session of an earlier
verification (`GET /api/authbound/status`, beside your session endpoint). A person
who still has one for the same policy sees the verified state at once, and
`onVerified` is called. Nothing new is started. The handlers of `@authbound/server`
for Express and Hono and the Nuxt module have this route.

A session that was created for a named person (`customerUserRef` or `getUserRef`) is
shown only when the page names the same person: pass `customerUserRef` to
`VerificationWall` or `useVerification`, and render it once you know who it is.
When someone else signs in without a page load, call `resetVerification()` from
`useAuthbound()`.

For Nuxt applications, prefer `@authbound/nuxt`.
