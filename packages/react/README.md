# @authbound/react

React components, hooks, and test utilities for Authbound verification flows.

```sh
pnpm add @authbound/react
```

```tsx
import "@authbound/react/styles.css";
import {
  asPolicyId,
  AuthboundProvider,
  VerificationWall,
} from "@authbound/react";

const policyId = asPolicyId("pol_age_over_18_eudi_v1");

export function App() {
  return (
    <AuthboundProvider
      publishableKey="pk_test_..."
      gatewayUrl="https://..." // the Authbound API host your keys belong to
    >
      <VerificationWall policyId={policyId} />
    </AuthboundProvider>
  );
}
```

`gatewayUrl` is required and has no default, because a key works only on the host that issued it. Use the same value as `AUTHBOUND_API_URL` on your server.

Requires React and React DOM 18.3 through 19.x. Mount the standard `@authbound/server` router on the same origin so `/api/authbound/verification` and `/api/authbound/session` are available.

The default `sessionMode="sdk"` requires the Web Locks API. Same-origin tabs serialize browser session mutations under a lock keyed by the resolved endpoint origin. For browsers or embedded webviews without `navigator.locks`, or when several origins share a parent-domain cookie, use `sessionMode="manual"` and coordinate session creation on your server.

When the page opens, it asks your server for the session of an earlier
verification (`GET /api/authbound/status`, beside your session endpoint). A person
who still has one for the same policy sees the verified state at once, and
`onVerified` is called. Nothing new is started. The handlers of `@authbound/server`
for Next.js, Express and Hono have this route.

A session that was created for a named person (`customerUserRef` or `getUserRef`) is
shown only when the page names the same person: pass `customerUserRef` to
`VerificationWall` or `useVerification`, and render it once you know who it is.
When someone else signs in without a page load, call `resetVerification()` from
`useAuthbound()`.

For Next.js applications, prefer `@authbound/nextjs`.
