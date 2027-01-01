# @authbound/server

> Server-side SDK for Authbound identity and age verification with Next.js middleware support.

[![npm version](https://img.shields.io/npm/v/@authbound/server)](https://www.npmjs.com/package/@authbound/server)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## Overview

`@authbound/server` provides server-side primitives for verification, issuance, webhooks, and framework adapters. It includes:

- **Middleware-based route protection** - Automatically redirect unverified users
- **Encrypted verification context cookies** - Stateless, secure route access state
- **Flexible verification requirements** - Support for identity verification, age gating, and assurance levels
- **Webhook handling** - Backend reconciliation for verification events and failed issuances
- **TypeScript-first** - Full type safety with Zod validation

## Installation

```bash
npm install @authbound/server
# or
pnpm add @authbound/server
# or
yarn add @authbound/server
```

Requires Node.js 18 or newer. Framework adapters use optional peer dependencies, so install only the one your server uses:

- Express 4.18 or newer
- Hono 4 or newer
- Next.js 14, 15, or 16

`jose` is installed with the package and does not need to be added separately.

Every API call needs the Authbound API host your key belongs to. Pass it as
`apiUrl` to `AuthboundClient`, `createVerification` and `getVerificationStatus`;
the framework handlers also read the `AUTHBOUND_API_URL` environment variable. A
key works only on the host that issued it, so there is no default host: the
client throws `MISSING_API_URL` without one, and `INVALID_API_URL` for a value
such as `sandbox.example.com` that is not an absolute http(s) URL.

### Errors

API calls throw `AuthboundClientError` with:

- `code`: the API error code, or an SDK code such as `MISSING_API_URL`,
  `INVALID_API_URL`, `NETWORK_ERROR` (the host could not be reached; `cause`
  holds the underlying error) or `TIMEOUT`
- `statusCode`, `param` (the request field the error is about), `detail` (a
  reason code that narrows the error on `param`, such as
  `profile_not_enabled`) and `requestId` (the API's `x-request-id`; quote it
  when you contact support)
- `details`: structured details the API returned, such as validation issues

Import an error class from the entry point you already use. `/next`,
`/express` and `/hono` export `AuthboundClientError`,
`ResultTokenVerificationError`, `ClaimsUnavailableError`,
`BrowserVerificationResponseError` and `BrowserWalletUrlError`; `/edge`
exports `ResultTokenVerificationError` and `ClaimsUnavailableError`. Every
entry point shares the same classes, so `instanceof` works across them:

```typescript
import { AuthboundClientError } from "@authbound/server/express";

try {
  await authbound.verifications.create({ policyId, customerUserRef });
} catch (error) {
  if (error instanceof AuthboundClientError) {
    console.error("Authbound request failed:", error.code, error.requestId);
  }
  throw error;
}
```

## OpenID4VC Issuance

Use `AuthboundClient` on your server to create credential definitions and OpenID4VCI wallet offers. See the runnable example in [`examples/issuer-agent-basic`](https://github.com/Authbound/authbound-sdk/tree/main/examples/issuer-agent-basic).

```typescript
import { AuthboundClient } from "@authbound/server";

const authbound = new AuthboundClient({
  apiKey: process.env.AUTHBOUND_SECRET_KEY!, // sk_test_* or sk_live_*
  apiUrl: process.env.AUTHBOUND_API_URL!, // the API host the key belongs to
});

const definition = await authbound.issuer.credentialDefinitions.create({
  credentialDefinitionId: "employee_badge_v1",
  display: [{ locale: "en", name: "Employee Badge" }],
  claims: [
    { path: ["Employee", "given_name"], mandatory: true },
    { path: ["Employee", "family_name"], mandatory: true },
    { path: ["Employee", "employee_number"], mandatory: true },
  ],
});

const offer = await authbound.openId4Vc.issuance.createOffer({
  credentialDefinitionId: definition.credentialDefinitionId,
  claims: {
    Employee: {
      given_name: "Sergio",
      family_name: "Jack",
      employee_number: "E-1001",
    },
  },
  idempotencyKey: "employee-badge:E-1001",
});

console.log(offer.offerUri);
```

`create()` publishes the definition at once; pass its `credentialDefinitionId` (1 to 64 lowercase letters, digits and underscores) to `createOffer`. Without a `vct`, the definition gets a URL under your project's issuer; a `vct` can't start with a reserved prefix such as `urn:vc:authbound:`. Claims are `string` unless you give a `type`, and `validity` and `uniqueness` are optional:

```typescript
const ticket = await authbound.issuer.credentialDefinitions.create({
  credentialDefinitionId: "event_ticket",
  display: [{ locale: "en", name: "Event Ticket" }],
  claims: [
    { path: ["ticket_id"], type: "string", mandatory: true, maxLength: 128 },
    { path: ["valid_from"], type: "datetime", mandatory: true },
    { path: ["valid_until"], type: "datetime", mandatory: true },
  ],
  validity: {
    notBeforeClaim: "valid_from",
    expiresClaim: "valid_until",
    maxSeconds: 2_592_000,
  },
  uniqueness: { claims: [["ticket_id"]] },
});
```

Definitions are `published` or `archived`; there are no drafts. `update()` writes a new published version. `list()` returns one page at a time: pass `limit` (1 to 100) and the previous page's `nextCursor` as `cursor`, and filter the returned `data` by `lifecycleStatus`.

`createDraft()`, `publish()`, and `create()` or `update()` with `title` and `rendering` instead of `display` are deprecated: the API refuses them. They will be removed in a future minor release.

`metadata` is authenticated management metadata: wallets never see it and credentials never embed it. Keep secrets and personal data out of display names, claim labels, aliases and metadata.

## Verification Policies

`PolicyPresets` (exported by `@authbound/server`) holds the IDs of the policy
presets Authbound ships; `GET /v1/presets` lists the ones enabled on your
installation.

Use `AuthboundClient` on your server to create immutable project-scoped verification policies. The same policy ID works with test and live keys for the project, and can be passed to `verifications.create`.

```typescript
const policy = await authbound.policies.create({
  name: "Employee badge check",
  description: "Verify an issued employee badge before granting workspace access.",
  purpose: "Workspace access",
  credentialDefinitionId: "employee_badge_v1",
  requestedClaims: ["Employee.employee_number", "Employee.department"],
  idempotencyKey: "policy:employee-badge-check:v1",
});

const verification = await authbound.verifications.create({
  policyId: policy.id,
  customerUserRef: "employee_1001",
  idempotencyKey: "verification:employee_1001:badge",
});
```

Each selected claim is requested, required, and returned after verification. To require an exact value, use an object such as `{ claim: "Employee.department", values: ["Finance"] }` in `requestedClaims`. Values can be strings, safe integers, or booleans. The returned `policy.returnAttrs` is read-only metadata; passing it to `policies.create` is rejected. Existing saved policies retain their stored output selection.

On customer-controlled deployments, `profile` sets the wallet profile of a policy: `haip` (the default), `diip` or `it_wallet`. `authbound.walletProfiles.list()` returns the `status` of each profile for your key's project and mode; create policies with the ones that are `available`.

## Quick Start

These steps are for Next.js. For the others, see [Express](#express) and
[Hono](#hono).

### 1. Configure Authbound

Create `authbound.config.ts`:

```typescript
import type { AuthboundConfig } from "@authbound/server/next";

export const authboundConfig: AuthboundConfig = {
  apiKey: process.env.AUTHBOUND_SECRET_KEY!,
  publishableKey: process.env.NEXT_PUBLIC_AUTHBOUND_PK!,
  secret: process.env.AUTHBOUND_SESSION_SECRET!, // Min 32 characters
  allowedOrigins: [process.env.NEXT_PUBLIC_APP_URL!],
  allowedPolicies: ["pol_age_over_18_eudi_v1"], // The policies your app verifies with
  webhookSecret: process.env.AUTHBOUND_WEBHOOK_SECRET!,
  routes: {
    protected: [
      { path: "/dashboard", requirements: { verified: true } },
      { path: "/adult-content", requirements: { minAge: 18 } },
    ],
    verify: "/verify",
    callback: "/api/authbound/webhook",
  },
};
```

### 2. Set Up Middleware

Create `middleware.ts`:

```typescript
import { authboundMiddleware } from "@authbound/server/next";
import { authboundConfig } from "./authbound.config";

export default authboundMiddleware(authboundConfig);

export const config = {
  matcher: ["/dashboard/:path*", "/adult-content/:path*"],
};
```

### 3. Create API Routes

Create `app/api/authbound/[...authbound]/route.ts`:

```typescript
import { createAuthboundHandlers } from "@authbound/server/next";
import { authboundConfig } from "@/authbound.config";

export const { GET, POST, DELETE } = createAuthboundHandlers(authboundConfig);
```

### 4. Use in Server Components

```typescript
import { cookies } from "next/headers";
import { getVerificationFromToken } from "@authbound/server/next";
import { authboundConfig } from "@/authbound.config";

export default async function DashboardPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get("__authbound")?.value;

  const verification = token
    ? await getVerificationFromToken(token, authboundConfig.secret)
    : null;

  return (
    <div>
      {verification?.isVerified ? (
        <h1>Welcome, {verification.userRef}!</h1>
      ) : (
        <p>Please verify your identity</p>
      )}
    </div>
  );
}
```

### Express

```typescript
import { createAuthboundRouter } from "@authbound/server/express";
import express from "express";

const app = express();

// Keep the raw body, so the router can check webhook signatures.
app.use(
  express.json({
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: Buffer }).rawBody =
        Buffer.from(buf);
    },
  })
);

app.use(
  "/api/authbound",
  createAuthboundRouter(
    {
      apiKey: process.env.AUTHBOUND_SECRET_KEY!,
      apiUrl: process.env.AUTHBOUND_API_URL!,
      publishableKey: process.env.AUTHBOUND_PUBLISHABLE_KEY!,
      secret: process.env.AUTHBOUND_SESSION_SECRET!, // Min 32 characters
      allowedPolicies: ["pol_age_over_18_eudi_v1"], // The policies your app verifies with
      webhookSecret: process.env.AUTHBOUND_WEBHOOK_SECRET!,
      routes: {
        protected: [],
        verify: "/verify",
        callback: "/api/authbound/webhook",
      },
    },
    {
      onWebhook: async (event) => {
        await updateDatabase(event.data.object);
      },
    }
  )
);

app.listen(3000);
```

### Hono

```typescript
import { createAuthboundApp } from "@authbound/server/hono";
import { Hono } from "hono";

const app = new Hono();

app.route(
  "/api/authbound",
  createAuthboundApp(
    {
      apiKey: process.env.AUTHBOUND_SECRET_KEY!,
      apiUrl: process.env.AUTHBOUND_API_URL!,
      publishableKey: process.env.AUTHBOUND_PUBLISHABLE_KEY!,
      secret: process.env.AUTHBOUND_SESSION_SECRET!, // Min 32 characters
      allowedPolicies: ["pol_age_over_18_eudi_v1"], // The policies your app verifies with
      webhookSecret: process.env.AUTHBOUND_WEBHOOK_SECRET!,
      routes: {
        protected: [],
        verify: "/verify",
        callback: "/api/authbound/webhook",
      },
    },
    {
      onWebhook: async (event) => {
        await updateDatabase(event.data.object);
      },
    }
  )
);

export default app; // On Node.js: serve(app) from @hono/node-server
```

Both answer on `/api/authbound/verification` and `/api/authbound/session`, where
`@authbound/react` and `@authbound/vue` look for them on the same origin.

Send webhooks to `/api/authbound/webhook`. The router takes them there when you
pass `onWebhook`, `onVerified`, `onFailed` or `onIssuanceFailed`. The older path
`/api/authbound/callback` keeps working.

## Features

### Route Protection

Protect routes with flexible requirements:

```typescript
routes: {
  protected: [
    // Basic identity verification
    { path: "/dashboard", requirements: { verified: true } },
    
    // Age gating
    { path: "/adult-content", requirements: { minAge: 18 } },
    
    // Assurance level requirements
    { path: "/premium", requirements: { 
      verified: true, 
      assuranceLevel: "SUBSTANTIAL" 
    }},
    
    // Combined requirements
    { path: "/restricted", requirements: {
      verified: true,
      minAge: 21,
      assuranceLevel: "HIGH"
    }},
  ],
}
```

### Verification Requirements

- **`verified: true`** - Requires identity verification
- **`minAge: number`** - Requires disclosed age claims that prove the minimum
  age: `age_over_M: true` (EU age verification attestation or mdoc),
  `age_equal_or_over: { "M": true }` (SD-JWT VC PID), with M at least
  `minAge`, or a birth date at least `minAge` years before today (UTC)
- **`assuranceLevel: "LOW" | "SUBSTANTIAL" | "HIGH"`** - Requires minimum assurance level

### Verification Context Cookies

Verification context is stored in encrypted JWT cookies:

- **Stateless** - No server-side verification context storage required
- **Encrypted** - AES-256-GCM encryption using `jose`
- **Secure defaults** - HttpOnly, Secure (in production), SameSite=Lax
- **Configurable expiry** - Default 7 days, customizable

### Webhook Integration

Use webhooks to reconcile backend state. Browser sessions are finalized by the
same-origin `POST /api/authbound/session` route after the browser observes a
verified status. That route validates the pending same-origin browser binding,
fetches the signed verification result with your secret key, and only then sets
the SDK session cookie.

The browser names the policy when it creates a verification. Set
`allowedPolicies` to the policy ID, or the list of IDs, your app verifies
with. The create route then refuses any other policy with `403` and
`POLICY_NOT_ALLOWED` before it calls the API, and the session route sets no
session cookie for a verification whose result token names another policy or
none. An empty string or list is a configuration error. Without the setting,
the create route accepts any policy the API accepts for your key, so apps
should set it.

The session records the policy ID from the result token:
`getVerificationFromCookie` and `getVerificationFromToken` return it as
`policyId`. Sessions set before this version have none.

The session route accepts a browser request that carries a valid `Origin` and
`Sec-Fetch-Site: same-origin`, so an app served over HTTPS behind a proxy or
container URL needs no extra setting in current browsers. A request without
`Sec-Fetch-Site` is checked against the origin the route sees: older browsers do
not send it, and browsers leave it out on plain HTTP pages other than localhost.
For those, set `allowedOrigins` to your public app origin; when it is set, only
the listed origins are accepted. If you want the SDK to derive the public origin
from `Forwarded` or `X-Forwarded-*` headers instead, set `trustProxy: true` only
when those headers are supplied by infrastructure you control.

Express apps must preserve the raw JSON body before mounting the Authbound
router so webhook signatures are verified against the exact payload bytes:

```typescript
app.use(
  express.json({
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: Buffer }).rawBody =
        Buffer.from(buf);
    },
  })
);
```

```typescript
export const { GET, POST, DELETE } = createAuthboundHandlers(authboundConfig, {
  onWebhook: async (event) => {
    const verification = event.data.object;
    if (!verification.customer_user_ref) return;

    // Update your database
    await db.users.update({
      where: { id: verification.customer_user_ref },
      data: { verified: event.type === "verification.completed" },
    });

    // Send notifications
    await sendEmail(verification.customer_user_ref, "Verification complete");
  },
});
```

The handlers verify the `X-Authbound-Signature` header against the raw body
with `webhookSecret`. To verify it yourself, pass `validateWebhookSignature`
(see Webhook Security below).

An endpoint subscribed to `issuance.failed` receives it when a credential
issuance ends `failed`. The handlers acknowledge it and pass it to
`onIssuanceFailed`, never to `onWebhook`, `onVerified` or `onFailed`. Its
`data.object` carries the issuance `id`, `credentialDefinitionId` and
`failureCode` (or `null`):

```typescript
export const { GET, POST, DELETE } = createAuthboundHandlers(authboundConfig, {
  onIssuanceFailed: async (event) => {
    const { id, failureCode } = event.data.object;
    if (failureCode === "user_mismatch") {
      // Someone other than the offer's expected user signed in.
    }
    await db.issuances.update({ where: { id }, data: { failed: true } });
  },
});
```

The API may add event types after your SDK version. The handlers answer `200`
to a signed, well-formed event of a type they do not know and pass it to no
callback, so the delivery does not fail. They still refuse a missing, invalid
or expired signature, invalid JSON, an event without the standard envelope
(`id`, `object: "event"`, `api_version: "v1"`, `contract_revision`,
`created` in whole Unix seconds, `livemode`, a non-empty string `type`, and an
object in `data.object`), and an event of a known type whose payload does not
match that type.

To parse event bodies yourself, verify the signature first, then call
`parseWebhookEvent`. It returns `known` with the event typed as
`AnyWebhookEvent`, `unknown` with the `type` of a well-formed event this SDK
version does not know, or `invalid`. Answer invalid JSON and `invalid` with a
`4xx` status, and `unknown` with a `2xx` status without acting on it:

```typescript
import { parseWebhookEvent, verifyWebhookSignature } from "@authbound/server";

const rawBody = await request.text();
const isValid = verifyWebhookSignature({
  payload: rawBody,
  signature: request.headers.get("x-authbound-signature") ?? "",
  secret: process.env.AUTHBOUND_WEBHOOK_SECRET!,
});
if (!isValid) {
  return new Response(null, { status: 401 });
}

let body: unknown;
try {
  body = JSON.parse(rawBody);
} catch {
  return new Response(null, { status: 400 });
}

const parsed = parseWebhookEvent(body);
if (parsed.kind === "invalid") {
  return new Response(null, { status: 400 });
}
if (parsed.kind === "known") {
  await handleEvent(parsed.event);
}
return new Response(null, { status: 200 });
```

`AnyWebhookEventSchema` accepts every event type this SDK version knows, and
`event.type === "issuance.failed"` narrows `event.data.object` to the issuance.
`WebhookEventSchema` accepts verification events only. Both reject event types
this SDK version does not know.

Webhooks and events never carry claims.

### Verification Results and Claims

Read the claims a wallet disclosed from the secret-key verification result.
They are returned together with `claimsSalt` while `claimsStatus` is
`available`, for 15 minutes after the verification completes. Afterwards
`claimsStatus` is `expired` and only the result token's `claims_sha256` digest
remains. `none` means the policy returned no claims.

```typescript
import { AuthboundClient, verifyClaimsDigest } from "@authbound/server";

const client = new AuthboundClient({
  apiKey: process.env.AUTHBOUND_SECRET_KEY!,
  apiUrl: process.env.AUTHBOUND_API_URL!,
});
const result = await client.verifications.getResult(verificationId);

if (result.claimsStatus === "available") {
  // Throws ResultTokenVerificationError for a forged, expired or foreign token.
  const resultToken = await client.verifications.verifyResultToken(
    result.resultToken,
    { verificationId }
  );
  const signedForThese = await verifyClaimsDigest(
    result.claims,
    result.claimsSalt,
    resultToken
  );
}
```

`verifyClaimsDigest` throws `ClaimsUnavailableError` when there are no claims
to check; its `claimsStatus` is `expired` or `none`.

Claims are keyed by their disclosed paths, for example
`{ age_equal_or_over: { "18": true } }` from an SD-JWT VC PID or
`{ "eu.europa.ec.av.1": { age_over_18: true } }` from an age verification
attestation.

`verifyResultToken` checks the ES256 signature against the deployment's
`/v1/jwks`, the issuer, that `sub` is this verification, and `exp`.
`verificationId` is required: without it a valid token for any verification
would pass. Pass `audience` to check `aud` as well; Authbound signs a result
token only for the project that owns the verification, so the `sub` check
already pins it to your project. `aud` is the `prj_...` ID of the project in the
key's mode, not the Project ID (a UUID) on the dashboard's Settings page:
on the dashboard's Support page, choose the project, and
**Copy support details** lists it as `Control Plane project ID` (test) and
`Live Control Plane project ID` (live).
Result tokens are valid for one hour from each read. Set `resultIssuer` on the
client when your deployment's `iss` is not the origin of `apiUrl`.

A failed check throws `ResultTokenVerificationError` whose `reason` names it:
`unknown_key` (the token was most likely issued by another Authbound host than
`apiUrl`), `keys_unavailable`, `invalid_signature`, `wrong_issuer`,
`wrong_audience`, `wrong_subject`, `expired` or `malformed`. `verifyClaimsDigest`
then checks the claims against the verified token's `claims_sha256` (RFC 8785
JSON of claims and salt). Together they matter when claims are stored, or come
to you from someone other than the API: within one TLS response from the API
they add no further assurance. To verify with keys you manage yourself, use
the standalone `verifyResultToken(token, { keys, issuer, verificationId })`.

### Hosted Verification Page

When your deployment serves the hosted verification page, `create()` returns
`verificationUrl`. It is absent when the response mode is `dc_api.jwt` or the
verification has already finished. Pass `returnUrl` on an origin registered for the project
(https on a live key) and the page sends the user back there with
`?verification_id=` once the verification finishes.

```typescript
import { PolicyPresets } from "@authbound/server";

// Start: create, remember the id server-side, redirect.
const verification = await client.verifications.create({
  policyId: PolicyPresets.AGE_GATE_18_EUDI,
  returnUrl: "https://app.example.com/verified",
});
if (!verification.verificationUrl) {
  throw new Error("No hosted verification page for this verification");
}
session.verificationId = verification.id;
return Response.redirect(verification.verificationUrl, 303);

// Return: accept only the id this session started, then read the result.
const verificationId = new URL(request.url).searchParams.get("verification_id");
if (!verificationId || verificationId !== session.verificationId) {
  return new Response("Verification does not match this session", { status: 400 });
}
const result = await client.verifications.getResult(verificationId);
```

The session check stops an attacker from sending a user back with the
attacker's own completed verification. `verificationUrl` is a bearer link:
use it only to redirect the user's browser, and never put it in a QR code,
email, log line or analytics event.

## API Reference

### `authboundMiddleware(config, options?)`

Creates a Next.js middleware function for route protection.

**Parameters:**

- `config: AuthboundConfig` - Configuration object
- `options?: MiddlewareOptions` - Optional middleware customization

**MiddlewareOptions:**

```typescript
interface MiddlewareOptions {
  // Custom handler when verification is required
  onVerificationRequired?: (request, result) => Response | undefined;
  
  // Hook after verification context validation
  onVerificationValidated?: (request, result) => void | Promise<void>;
  
  // Skip middleware for certain paths
  skip?: (request) => boolean | Promise<boolean>;
}
```

**Example:**

```typescript
export default authboundMiddleware(config, {
  skip: (request) => {
    // Skip for API routes
    return request.nextUrl.pathname.startsWith("/api/");
  },
  
  onVerificationRequired: async (request, result) => {
    // Custom redirect logic
    if (request.nextUrl.pathname.startsWith("/admin")) {
      return NextResponse.redirect("/admin-login");
    }
  },
});
```

### `createAuthboundHandlers(config, options?)`

Creates API route handlers for verification management.

**Returns:**

```typescript
{
  GET: (request) => Promise<NextResponse>;   // Get verification status
  POST: (request) => Promise<NextResponse>;  // Create, finalize session, or handle webhook
  DELETE: (request) => Promise<NextResponse>; // Sign out
}
```

**HandlersOptions:**

```typescript
interface HandlersOptions {
  onWebhook?: (event: WebhookEvent) => void | Promise<void>;
  onVerified?: (event: WebhookEvent) => void | Promise<void>;
  onFailed?: (event: WebhookEvent) => void | Promise<void>;
  onIssuanceFailed?: (event: IssuanceWebhookEvent) => void | Promise<void>;
  onVerificationCreated?: (response: CreateVerificationResponse) => void | Promise<void>;
  validateWebhookSignature?: (request, rawBody: string) => boolean | Promise<boolean>;
  getUserRef?: (request) => string | Promise<string>;
}
```

### `getVerificationFromCookie(request, config)`

Get verification context from request cookies (for middleware).

```typescript
const verification = await getVerificationFromCookie(request, config);
if (verification?.isVerified) {
  // User is verified
}
```

### `getVerificationFromToken(token, secret)`

Get verification context from JWT token (for server components).

```typescript
const token = cookieStore.get("__authbound")?.value;
const verification = token
  ? await getVerificationFromToken(token, secret)
  : null;
```

### `setVerificationCookie(response, config, verificationData)`

Set a verification cookie on a response.

```typescript
await setVerificationCookie(response, config, {
  userRef: "user_123",
  verificationId: "vrf_456",
  status: "VERIFIED",
  assuranceLevel: "SUBSTANTIAL",
  ageClaims: { age_equal_or_over: { "18": true } },
});
```

### `clearVerificationCookie(response, config)`

Clear the verification cookie.

```typescript
const response = NextResponse.json({ success: true });
clearVerificationCookie(response, config);
return response;
```

## Configuration

### AuthboundConfig

```typescript
interface AuthboundConfig {
  // Required
  apiKey: string;              // Your Authbound API key
  secret: string;              // Secret for JWT encryption (min 32 chars)
  routes: RoutesConfig;        // Route protection configuration
  
  // Optional
  apiUrl?: string;             // Authbound API host; falls back to AUTHBOUND_API_URL, one is required
  allowedPolicies?: string | string[]; // Policy IDs the handlers accept; set it
  cookie?: CookieOptions;       // Cookie configuration
  debug?: boolean;             // Enable debug logging
}
```

### CookieOptions

```typescript
interface CookieOptions {
  name?: string;               // Cookie name (default: "__authbound")
  maxAge?: number;             // Max age in seconds (default: 604800 = 7 days)
  path?: string;                // Cookie path (default: "/")
  domain?: string;              // Cookie domain
  secure?: boolean;             // Secure flag (default: true in production)
  sameSite?: "strict" | "lax" | "none"; // SameSite (default: "lax")
  httpOnly?: boolean;           // HttpOnly flag (default: true)
}
```

### RoutesConfig

```typescript
interface RoutesConfig {
  protected: ProtectedRouteConfig[];  // Protected routes
  verify: string;                      // Verification page path
  callback?: string;                   // Webhook callback path
}
```

## Security Best Practices

### 1. Secret Management

**✅ DO:**
- Use environment variables for secrets
- Generate strong secrets (min 32 characters)
- Use different secrets per environment

Do not fall back to a random secret when the variable is missing. Every restart
and every server instance would then refuse the sessions of the others.

**❌ DON'T:**
- Commit secrets to version control
- Use weak or predictable secrets
- Share secrets between environments

### 2. Webhook Security

**✅ DO:**
- Set `AUTHBOUND_WEBHOOK_SECRET`; webhook handlers fail closed by default
- Verify the signature against the raw request body, before parsing it
- Use HTTPS for webhook endpoints

**Webhook Signature Validation Example:**

```typescript
import { verifyWebhookSignatureDetailed } from "@authbound/server";

export const { GET, POST, DELETE } = createAuthboundHandlers(config, {
  validateWebhookSignature: async (request, rawBody) => {
    const signature = request.headers.get("x-authbound-signature");
    if (!signature) return false;
    const result = verifyWebhookSignatureDetailed({
      payload: rawBody,
      signature,
      secret: process.env.AUTHBOUND_WEBHOOK_SECRET!,
    });
    if (!result.valid) console.warn("[Authbound] Webhook rejected:", result.error);
    return result.valid;
  },
});
```

`payload` must be the raw body exactly as received: a parsed and
re-serialized body fails with `Signature mismatch`.

### 3. Cookie Security

The SDK uses secure defaults, but ensure:

- **Secure flag** is enabled in production
- **HttpOnly** prevents XSS attacks
- **SameSite=Lax** prevents CSRF attacks
- **Domain** remains host-only for SDK-managed browser sessions. Web Locks
  coordinate only among same-origin browser contexts, with the lock keyed by
  the resolved endpoint origin. If sibling origins intentionally
  share a parent-domain cookie, use `sessionMode: "manual"` and coordinate
  session mutations on your server.

### 4. Rate Limiting

Consider adding rate limiting for:

- Verification creation endpoints
- Webhook endpoints
- Status check endpoints

**Rate Limiting with `@upstash/ratelimit` Example:**

```bash
npm install @upstash/ratelimit @upstash/redis
```

```typescript
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { NextRequest, NextResponse } from "next/server";
import { createAuthboundHandlers } from "@authbound/server/next";
import { authboundConfig } from "@/authbound.config";

// Create rate limiter
const ratelimit = new Ratelimit({
  redis: Redis.fromEnv(),
  limiter: Ratelimit.slidingWindow(10, "10 s"), // 10 requests per 10 seconds
  analytics: true,
});

// Create handlers
const handlers = createAuthboundHandlers(authboundConfig);

// Wrap handlers with rate limiting
export async function POST(request: NextRequest) {
  // Get identifier (IP address or user ID)
  const identifier =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "anonymous";
  
  const { success, limit, reset, remaining } = await ratelimit.limit(
    `authbound:${identifier}`
  );

  if (!success) {
    return NextResponse.json(
      {
        error: "Too many requests",
        limit,
        reset,
        remaining,
      },
      { status: 429 }
    );
  }

  return handlers.POST(request);
}

export const GET = handlers.GET;
export const DELETE = handlers.DELETE;
```

**Rate Limiting with In-Memory Store (Simple Example):**

```typescript
// lib/rate-limit.ts
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(
  identifier: string,
  limit: number = 10,
  windowMs: number = 10000
): boolean {
  const now = Date.now();
  const record = rateLimitMap.get(identifier);

  if (!record || now > record.resetAt) {
    rateLimitMap.set(identifier, {
      count: 1,
      resetAt: now + windowMs,
    });
    return true;
  }

  if (record.count >= limit) {
    return false;
  }

  record.count++;
  return true;
}

// Usage in route handler
export async function POST(request: NextRequest) {
  const identifier =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "anonymous";
  
  if (!rateLimit(identifier, 10, 10000)) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429 }
    );
  }

  return handlers.POST(request);
}
```

**Recommended Rate Limits:**

- **Verification Creation:** 5-10 requests per minute per IP
- **Status Checks:** 30-60 requests per minute per IP
- **Webhooks:** No limit (validated by signature/IP)
- **Sign Out:** 10-20 requests per minute per IP

### 5. Error Handling

**✅ DO:**
- Log errors securely (don't expose secrets)
- Return generic error messages to clients
- Monitor failed verification attempts

```typescript
onWebhook: async (event) => {
  await updateDatabase(event.data.object);
},
```

Let a webhook callback throw when it could not store the event. The handler then
answers `500` without the details, and Authbound sends the event again. If you
catch the error and return, the handler answers `200` and the event is lost.

## Advanced Usage

### Custom Route Matching

Use RegExp for complex route patterns:

```typescript
routes: {
  protected: [
    {
      path: /^\/admin\/.*$/,
      requirements: { verified: true, assuranceLevel: "HIGH" },
    },
  ],
}
```

**Note:** RegExp routes require manual `matcher` configuration in middleware.

### Chaining Middleware

Combine with other middleware:

```typescript
import { chainMiddleware } from "@authbound/server/next";
import { authboundMiddleware } from "@authbound/server/next";
import { myOtherMiddleware } from "@/middleware";

export default chainMiddleware(
  myOtherMiddleware,
  authboundMiddleware(config)
);
```

### Server Component Helpers

Create reusable server component utilities:

```typescript
// lib/authbound.ts
import { cookies } from "next/headers";
import { getVerificationFromToken } from "@authbound/server/next";
import { authboundConfig } from "@/authbound.config";

export async function getAuthboundVerification() {
  const cookieStore = await cookies();
  const token = cookieStore.get("__authbound")?.value;
  
  if (!token) return null;
  
  return getVerificationFromToken(token, authboundConfig.secret);
}

export async function requireVerification() {
  const verification = await getAuthboundVerification();
  
  if (!verification?.isVerified) {
    redirect("/verify");
  }
  
  return verification;
}
```

### Integration with Existing Auth

Link verification to your user system:

```typescript
export const { GET, POST, DELETE } = createAuthboundHandlers(config, {
  getUserRef: async (request) => {
    // Get user from your auth system
    const session = await getServerSession();
    return session?.user?.id;
  },

  onWebhook: async (event) => {
    const verification = event.data.object;
    if (!verification.customer_user_ref) return;

    // Update user record
    await db.user.update({
      where: { id: verification.customer_user_ref },
      data: {
        verified: event.type === "verification.completed",
        verificationDate: new Date(),
      },
    });
  },
});
```

## Troubleshooting

### Middleware Not Running

**Problem:** Middleware doesn't execute on protected routes.

**Solution:**
1. Check `matcher` config matches your protected routes
2. Ensure middleware file is in the project root
3. Verify route patterns match exactly

```typescript
export const config = {
  matcher: [
    "/dashboard/:path*",  // Matches /dashboard and /dashboard/*
    "/premium/:path*",
  ],
};
```

### Verification Context Not Persisting

**Problem:** Verification cookie isn't being set or read.

**Solution:**
1. Check cookie name matches in config and reading code
2. Verify cookie domain/path settings
3. Ensure HTTPS in production (required for Secure cookies)
4. Check browser console for cookie errors

### Webhook Not Received

**Problem:** Webhook callback isn't being called.

**Solution:**
1. Verify callback URL is publicly accessible
2. Check webhook URL in Authbound dashboard
3. Ensure route handler is correctly set up
4. Check server logs for incoming requests

### Type Errors

**Problem:** TypeScript errors with configuration.

**Solution:**
1. Ensure `AuthboundConfig` type is imported correctly
2. Use `parseConfig()` to validate at runtime
3. Check Zod schema validation errors

```typescript
import { parseConfig } from "@authbound/server/next";

const config = parseConfig({
  // ... config
});
```

## Examples

See the [Next.js example app](https://github.com/Authbound/authbound-sdk/tree/main/examples/next-example) for a complete implementation.

## API Compatibility

- **Next.js:** 14.0.0+ (15+ recommended)
- **Node.js:** 18.0.0+
- **Edge Runtime:** Only the `/edge` JWT/session utilities are edge-compatible today. The API client and webhook signature helpers require Node.js because they use `node:crypto`.

## Contributing

Contributions are welcome! Please read our [contributing guidelines](https://github.com/Authbound/authbound-sdk/blob/main/CONTRIBUTING.md) first.

## License

[MIT](https://github.com/Authbound/authbound-sdk/blob/main/packages/server/LICENSE) © Authbound

## Support

- [Documentation](https://docs.authbound.io)
- [GitHub Issues](https://github.com/Authbound/authbound-sdk/issues)
