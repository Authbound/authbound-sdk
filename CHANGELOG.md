# Changelog

All customer-visible changes to the Authbound public SDK are recorded here.

## Unreleased

### Additions

- `@authbound/server`: `testHelpers.verifications.simulate(id, { outcome })`
  ends a test verification without a phone. `outcome` is `verified`,
  `declined`, `expired` or `failed`; a declined verification ends as `failed`
  with `user_declined`. It needs a test key and an API that serves
  `/v1/test-helpers`.

## 0.6.1 - 2027-01-01

Upgrade all six packages together. No code change is needed. The packages send
a new API contract revision, so a self-hosted API must serve it.

### Fixes

- `@authbound/nuxt` works after a fresh install with the configuration from its
  README:
  - Without `protectedRoutes`, the module's own routes under `/api/authbound/`
    and Nuxt's assets under `/_nuxt/` are no longer redirected to the verify
    page.
  - Without `allowedOrigins`, the session route checks the request against the
    app's own origin. Before, it refused every session with
    `CROSS_ORIGIN_FORBIDDEN`.
  - `AUTHBOUND_SECRET_KEY`, `AUTHBOUND_SESSION_SECRET` and
    `AUTHBOUND_WEBHOOK_SECRET` are used when the runtime config value is empty.
  - A missing API URL is no longer reported as an invalid publishable key.
- The session routes accept a browser request with a valid `Origin` and
  `Sec-Fetch-Site: same-origin` when `allowedOrigins` is not set. An app served
  over HTTPS behind a proxy, or behind a development proxy that rewrites `Host`,
  no longer answers `CROSS_ORIGIN_FORBIDDEN` after the wallet has succeeded.
  Cross-site requests, requests without `Origin`, and a configured
  `allowedOrigins` are handled as before, and forwarded headers still count only
  with `trustProxy`.
- The browser SDK now polls when something between the browser and the API blocks
  the status stream without an error: nothing within 10 seconds, no data for more
  than 65 seconds, a stream that closes before it sent a status, or an answer
  that is not an event stream. Before, the page waited until the verification
  expired.
- On a phone, the verification page of `@authbound/vue` and `@authbound/nuxt`
  shows a button that opens the wallet app below the QR code. Set
  `:show-deep-link="false"` if your page already has its own button. The Vue
  `DeepLinkButton` no longer appears on desktop unless `showOnDesktop` is set.
- When your server does not answer in time, the verification page says "The
  server took too long to answer. Please try again." instead of the browser's
  own "signal is aborted without reason".
- When the API refuses a request, the server log names the API's own code,
  message and request ID instead of `INTERNAL_ERROR`.
- `core`, `server`: verification, status, result and credential definition
  answers drop fields the SDK does not know instead of refusing the whole
  answer, so fields the API adds later no longer break installed SDKs. Known
  fields, requests, station answers and error details are still checked
  strictly, and the browser SDK and the Next.js status route still refuse
  signed result material in a status answer.
- The error classes of `@authbound/server` are the same in every entry point, so
  `instanceof` works across `@authbound/server`, `/next`, `/express`, `/hono`
  and `/edge`, and `verifyClaimsDigest` accepts a token from `/edge`. `/next`,
  `/express` and `/hono` now export `AuthboundClientError`,
  `ResultTokenVerificationError`, `ClaimsUnavailableError`,
  `BrowserVerificationResponseError` and `BrowserWalletUrlError`.

### Changes

- New option `allowedPolicies` for the handlers of `@authbound/server` (Express,
  Hono, Next.js): one policy ID or a list. The create route refuses another
  policy with `403 POLICY_NOT_ALLOWED`, and the session route sets no session
  for a verification of another policy. Set it to the policies your app uses.
  Without it the page chooses the policy, as before. `@authbound/nuxt` checks
  its configured `policyId` in the session route too.
- Sessions record the verified policy. `getVerificationFromCookie` and
  `getVerificationFromToken` return it as `policyId`; sessions from earlier
  versions have none.
- Send API contract revision `v1.2026-11-28.1`. In `@authbound/server`, the
  verifications returned by `verifications.create`, `get` and `list` can now
  carry `failureReason` (`failure_reason` in the API), which says which
  check failed (`status: "failed"`) or why the verification expired
  (`request_not_fetched`, `wallet_no_response`). It is a closed list, exported
  from `@authbound/core` as `VerificationFailureReason` and
  `VerificationFailureReasonSchema`, and never carries a claim value, an
  issuer, a URL or a message. It is absent when no reason is known.
  `getStatus`, `getResult` and webhooks do not include it. Earlier contract
  revisions never return it, so older SDK versions keep working unchanged.

### Deprecated

- `issuer.credentialDefinitions.createDraft()` and `publish()`, and `create()`
  or `update()` with `title` and `rendering` instead of `display`. Current API
  deployments refuse them: a definition is published when it is created, and
  there are no drafts. Call `create()` with `display`. All of these will be
  removed in a future minor release.

### Examples and documentation

- The issuer examples create credential definitions in the shape the API
  accepts. The pension example's definition ID is now `pension_credential_v1`.
- The examples check the result token's `aud` when `AUTHBOUND_PROJECT_ID` is
  set. Pass the project's `prj_...` ID, not the UUID from the dashboard's
  Settings page.
- The pension example takes its verification policy from
  `AUTHBOUND_PENSION_POLICY_ID`.
- The AltID example shows when AltID did not confirm the age, and says which API
  address it needs. Its QR code is larger.

## 0.6.0 - 2026-12-24

Upgrade all six packages together. The API contract revision is unchanged, so
0.5.0 clients keep working while you upgrade. There is no default API host any
more. In `@authbound/server`, `AuthboundClient`, `createVerification` and
`getVerificationStatus` need `apiUrl` in the call, for example
`apiUrl: process.env.AUTHBOUND_API_URL!`; they do not read the variable
themselves. The framework handlers and `@authbound/nextjs/server` do.

### Breaking changes

- `createOffer` removes the `vct` option and requires a nonblank
  `credentialDefinitionId`. Pass the ID of the published definition and remove
  `vct` from the offer request.
- `createOffer` requires an `idempotencyKey` and sends it in the
  `Idempotency-Key` header. Reuse the same key when retrying the same offer.
- `CreateOpenId4VcIssuanceOfferOptions` removes `Deferred` from `issuanceMode`
  and `haip://` from `urlScheme`. Use `InTime` when specifying a mode.
  When migrating from `haip://`, use `openid-credential-offer://` on both
  customer-controlled deployments and the legacy hosted gateway. HAIP 1.0
  §4.2 specifies `haip-vci://`, but no Authbound deployment accepts it yet.
  `createOffer` rejects any supplied scheme other than `openid-credential-offer://`
  before sending the request. Existing hosted `Deferred` offers remain readable.
- `apiUrl` is required. The built-in `https://api.authbound.io` default is
  gone: a key works only on the host that issued it, so the default sent test
  keys to a host that refused them. The server packages report
  `MISSING_API_URL` when no URL is set, `INVALID_API_URL` for a value that is
  not an absolute http(s) URL (such as `sandbox.example.com`), and
  `NETWORK_ERROR` when the host cannot be reached. The exceptions are below.
  - `@authbound/server`: `AuthboundClient`, `createVerification` and
    `getVerificationStatus` throw `AuthboundClientError` with these codes. The
    Express, Hono and `@authbound/server/next` handlers use `apiUrl`, else
    `AUTHBOUND_API_URL`, and throw `MISSING_API_URL` when they are created
    without either. A malformed `apiUrl` in their config is still refused by
    config validation (a `ZodError`), and a malformed `AUTHBOUND_API_URL` with
    `INVALID_API_URL`.
  - `@authbound/nextjs/server`: the route factories (`createVerificationRoute`,
    `createStatusRoute`, `createSessionRoute` and the station routes) read
    `gatewayUrl`, else `AUTHBOUND_API_URL`, on each request, so importing a
    route never throws. They answer `500` with `code` `MISSING_API_URL` or
    `INVALID_API_URL`, and `502` with `NETWORK_ERROR`. The standalone
    `createVerification` throws `AuthboundClientError` with the same codes.
  - `@authbound/nuxt`: new `apiUrl` module option (default
    `AUTHBOUND_API_URL`, runtime override `NUXT_PUBLIC_AUTHBOUND_API_URL`),
    used by the server routes and the browser SDK. The server routes answer an
    h3 `500` with `data.code` `MISSING_API_URL` or `INVALID_API_URL` (was
    `CONFIG_MISSING`), and `502` with `NETWORK_ERROR`.
  - Browser SDK: `gatewayUrl` is required in `@authbound/core` `createClient`,
    the React `AuthboundProvider` and the Vue `AuthboundPlugin`. With a missing
    or malformed URL `createClient` throws `config_invalid`. Before, the browser polled status
    on `https://api.authbound.io` even when the server created the
    verification on another host. `DEFAULT_CONFIG.gatewayUrl` is removed.
  - The framework handlers answer `502` instead of `500` when the API host
    cannot be reached.
- `verifyResultToken` and `client.verifications.verifyResultToken` throw a
  `TypeError` when `verificationId` (or `issuer`, or an empty `audience`) is
  missing, instead of skipping the `sub` check and accepting a token for any
  verification.
- `ResultTokenVerificationError` takes a `reason` as its first constructor
  argument and exposes it: `unknown_key`, `keys_unavailable`,
  `invalid_signature`, `wrong_issuer`, `wrong_audience`, `wrong_subject`,
  `expired` or `malformed`. Each message names the failed check.
- `verifyClaimsDigest` throws `ClaimsUnavailableError` (`claimsStatus`
  `expired` or `none`) when `claims` or `claimsSalt` is absent, instead of a
  JCS `TypeError`. It accepts `undefined` for both, so `result.claims` and
  `result.claimsSalt` can be passed as they are.
- `AuthboundClientError.details` holds only structured details the API
  returned. It no longer falls back to an SDK debug summary
  (`hasClientToken`, `hasResultToken`, `hasWebhookSecret`, `bodyType`). The
  API's `param` and `x-request-id` are on the new `param` and `requestId`
  fields.
- Network failures throw `AuthboundClientError` with code `NETWORK_ERROR`,
  naming the host, with the original error as `cause`, instead of the raw
  `fetch failed` `TypeError`.
- Remove `PolicyPresets.AGE_GATE_18`, `IDENTITY_BASIC` and `KYC_BASIC`
  (`pol_age_over_18_authbound_v1`, `pol_identity_basic_authbound_v1`,
  `pol_kyc_basic_authbound_v1`). No Authbound installation serves them; use
  `AGE_GATE_18_EUDI`, `IDENTITY_BASIC_EUDI` or `KYC_BASIC_EUDI`.
  `PRESET_POLICIES` loses the same keys, and `getPresetPolicyId` no longer
  resolves `age_over_18`, `identity_basic` and `kyc_basic`: add `_eudi`.

### Changes

- Accept the `issuance.failed` webhook event, which the API sends to endpoints
  subscribed to it when a credential issuance ends `failed`. The webhook
  handlers in `@authbound/server` (Next.js, Express, Hono), Nuxt and
  `@authbound/nextjs/server` answered it with `400` `INVALID_PAYLOAD`, which
  ended its delivery. They now acknowledge it. The `@authbound/server`
  handlers and `createWebhookRoute` also pass it to the new
  `onIssuanceFailed` option. The Nuxt module's webhook route takes no
  callbacks, so it only acknowledges the event. `onWebhook`, `onVerified`, `onFailed` and
  `onEvent` still receive verification events only. Its `data.object` carries
  the issuance `id`, `credentialDefinitionId` and `failureCode`
  (`user_mismatch`, `user_declined`, `sign_in_refused`,
  `sign_in_provider_error`, `sign_in_provider_unavailable`,
  `sign_in_setting_changed`, or `null`); a code this SDK does not list is
  accepted as a string. Export `IssuanceWebhookEvent`,
  `IssuanceFailedEventObject` and their schemas, and `AnyWebhookEvent` with
  `AnyWebhookEventSchema`, which parse every event type this SDK version knows
  and narrow on `type`. `WebhookEvent` and `WebhookEventSchema` remain
  verification events only.
- Acknowledge webhook events of types this SDK version does not know. The
  webhook handlers in `@authbound/server` (Next.js, Express, Hono), Nuxt and
  `@authbound/nextjs/server` answered a signed event of a type added to the
  API later with `400` `INVALID_PAYLOAD`, which ended its delivery. They now
  answer `200` when the event has the standard envelope, and pass it to no
  callback. A missing, invalid or expired signature, invalid JSON, a missing
  or malformed envelope, an empty or non-string `type`, and a known type whose
  payload does not match it are refused as before. New export
  `parseWebhookEvent` classifies a parsed body as `known`, `unknown` or
  `invalid` for code that handles webhook bodies itself.
  `AnyWebhookEventSchema` and `WebhookEventSchema` still accept known event
  types only.
- `createOffer` accepts `expectedSubject`, which binds an `authorization_code`
  offer to one user: the wallet gets its code only after that user signs in at
  the project's sign-in provider and approves. Pass the user's stable ID at
  that provider. It needs a customer-controlled deployment that supports it,
  with user sign-in set up for the project environment; otherwise the API
  answers `400` `validation_error`. The legacy hosted gateway does not accept
  it. The value is never returned.
- `createOffer` accepts `walletAttestation: "required"`, which limits a
  `pre_authorized_code` offer to wallets attested by a provider the
  installation trusts, and `expectedWallet`, which limits it to one wallet
  unit and requires `walletAttestation`. Both need a customer-controlled
  deployment with wallet attestation switched on for the project environment;
  otherwise the API answers `400` `validation_error`.
- Issuances carry `failureCode`, the reason an issuance ended `failed`, and
  `receipt`, the identifiers and hashes recorded when the credential was
  issued. The SDK dropped both. Customer-controlled deployments return them;
  they are `undefined` on the legacy hosted gateway. A code this SDK does not
  list is accepted as a string.
- `policies.create()` accepts `profile` (`haip`, `diip` or `it_wallet`),
  `authorizationRequestScheme` and `trustSourceId` on customer-controlled
  deployments. The legacy hosted gateway ignores all three. The SDK used to
  drop a `profile` passed from JavaScript, so the policy became `haip`.
  Policies return `profile`, which can also be `avp` (EU age verification),
  and `authorizationRequestScheme`; both are `undefined` on the legacy hosted
  gateway.
- Add `client.walletProfiles.list()`, which returns each wallet profile with
  its `status` for the key's project and mode (`available`,
  `not_on_installation` or `not_enabled_for_project`), credential formats and
  URI schemes. Customer-controlled deployments only. Export `WalletProfile`
  and `WalletProfileList`.
- `AuthboundClientError` has `detail`, the API's reason code that narrows an
  error on `param`, such as `profile_not_enabled` or `profile_unavailable`.
- The EUDI provider options accept the profiles `diip` and `it_wallet` on
  customer-controlled deployments. The legacy hosted gateway refuses both.
  Existing calls are unchanged. TypeScript code that lists every value of this
  type, such as an exhaustive `switch` or `Record`, needs the two new ones.
- When the browser SDK falls back from the event stream to polling, it polls
  every 2 seconds while the API answers. The wait used to grow to 30 seconds,
  so a finished verification could show up that late. Failed polls, including
  `429`, still back off up to 30 seconds. `subscribeToStatus` starts polling
  after one failed stream reconnect instead of five; with
  `fallbackToPolling: false` the stream still reconnects five times.
- On customer-controlled deployments, `credentialValiditySeconds` applies only
  to fixed-lifetime definitions. The minimum is 60 seconds and the maximum is
  the definition’s lifetime. The legacy hosted gateway rejects this option.
- `issuance.update()` is available on the hosted gateway. Customer-controlled
  deployments reject updates to existing offers.
- The secret key is a private field of `AuthboundClient`: `console.log`,
  `util.inspect` and `JSON.stringify` of a client no longer show it.
- `@authbound/server` exports `PolicyPresets` and `PolicyId`, so code that
  installs only `@authbound/server` can use them.
- A webhook signature mismatch says to pass the raw request body, and a
  parsed body is refused with its own message.
- List options accept `undefined` for `limit` and cursors, so the previous
  page's `nextCursor` can be passed directly under
  `exactOptionalPropertyTypes`.

## 0.5.0 - 2026-11-16

`0.5.0-rc.0` and `0.5.0-rc.1` were release candidates of these changes.

Always pass `apiUrl` (or set `AUTHBOUND_API_URL`): `https://sandbox.authbound.io`
for test keys and `https://edge.authbound.io` for live keys. The built-in
default, `https://api.authbound.io`, does not serve this API version yet.

### Breaking changes

- Send API contract revision `v1.2026-10-24.1`. Verification results return
  disclosed claims by pull only: `getResult()` now returns `claimsStatus`
  (`available`, `expired`, or `none`), and `claims` with `claimsSalt` while
  they are available, for 15 minutes after the verification completes. The
  `assertions` field is removed. Claims are keyed by their disclosed paths,
  for example `{ age_equal_or_over: { "18": true } }` or
  `{ "eu.europa.ec.av.1": { age_over_18: true } }`.
- Remove `verified_outputs`, `VerifiedOutputs`, and `VerifiedOutputsSchema`
  from webhook types. Webhooks and events never carry claims.
- Remove the `missing_requested_assertions` failure code, which the API no
  longer returns.
- Remove the `vcs` verification provider. `provider` accepts `auto` or `eudi`.
- Replace `age` and `dateOfBirth` in the SDK session cookie and verification
  context with `ageClaims`, the disclosed age claims unchanged. `minAge` route
  requirements are met by `age_over_M: true` or `age_equal_or_over.M: true`
  with M at least `minAge`, or by a birth date at least `minAge` years before
  today in UTC. Sessions created by earlier SDK versions no longer satisfy
  `minAge`; users verify again.
- Remove `calculateAge`, `calculateAgeFromDob`, `Dob`, `DobSchema`, `Sex` and
  `SexSchema`. Use `meetsMinimumAge` on disclosed age claims instead of
  deriving an age.
- `issuer.credentialDefinitions.update()` returns `CredentialDefinition`
  instead of `DraftCredentialDefinition`, because an update on a
  customer-controlled deployment writes a new published version. Narrow on
  `lifecycleStatus` where code relied on a draft.

### Migrating from 0.4

```ts
// 0.4
const result = await client.verifications.getResult(id);
if (result.assertions?.age_over_18 === true) grantAccess();

// 0.5: claims keep their disclosed paths and are readable for 15 minutes.
const result = await client.verifications.getResult(id);
if (result.claimsStatus === "available" && meetsMinimumAge(result.claims, 18)) {
  grantAccess();
}
```

Webhook handlers that read `event.data.object.verified_outputs` call
`getResult()` for the claims instead. Code that read `verification.age` from
the SDK session checks `meetsMinimumAge(verification.ageClaims, minAge)`.

### Changes

- Add `client.verifications.verifyResultToken(resultToken, { verificationId })`
  and a standalone `verifyResultToken(resultToken, { keys, issuer,
  verificationId })`. They check the ES256 signature against the deployment's
  `/v1/jwks`, `iss`, `sub`, optionally `aud`, and `exp`, and throw
  `ResultTokenVerificationError` otherwise. `resultIssuer` sets the expected
  `iss` when it is not the origin of `apiUrl`.
- Add `verifyClaimsDigest(claims, claimsSalt, verifiedResultToken)`. It checks
  a verified token's `claims_sha256` against the RFC 8785 canonical JSON of the
  claims and salt, and refuses a token `verifyResultToken` did not return.
- Export `meetsMinimumAge` from `@authbound/server`, and `ClaimsStatus` and
  `ClaimsStatusSchema` from `@authbound/core`.
  `@authbound/nextjs/server` re-exports `verifyResultToken`,
  `verifyClaimsDigest` and `meetsMinimumAge`.
- Accept `returnUrl` on `verifications.create()`, sent as `return_url`. The
  hosted verification page at `verificationUrl` returns the user there with
  `verification_id`, which the server must match to the id in the user's
  session before reading the result. Create responses and status snapshots
  carry `returnUrl`.
- Reject browser status payloads that include `claims` or `claims_salt`.
- Accept server-owned `providerOptions` in the Next.js, Express and Hono
  handlers, sent with every verification they create. Customer-controlled EUDI
  verifiers start a wallet request only for an explicit HAIP request.
- Accept credential definitions from customer-controlled deployments alongside
  the hosted shape. Responses may carry `version`, localized `display`, typed
  claims with their own `display`, `validity`, `uniqueness`, `curated` and
  `updatedAt`, and metadata within those deployments' bounds (8 KiB, eight
  nested levels, no nulls). Display text is bounded in code points as those
  deployments bound it. Unknown members are still rejected.
- Page `issuer.credentialDefinitions.list()` with `limit` and `cursor` on
  customer-controlled deployments. The list returns `nextCursor` when more
  definitions follow. Hosted deployments refuse `limit` and `cursor`, and
  `lifecycleStatus` filters only on hosted deployments. Export
  `ListCredentialDefinitionsOptions`.
- Accept the customer-controlled shape in `create()`: options with `display`
  are sent as given, without `title` or `lifecycleStatus`, and `vct` is
  optional. Options without `display` keep the hosted behaviour. Mixing
  `display` with `title` or `rendering` is a type error and is refused before
  any request, as are an empty `display` and `display` on `createDraft()`.
  Export `CreateCoreCredentialDefinitionOptions` and its display, claim,
  validity and uniqueness input types. Their `metadata` is
  `PublicJsonValue`, which excludes null.
- `update()` also accepts `display`, `validity`, `uniqueness` and typed claims
  (`UpdateCoreCredentialDefinitionOptions`).
- Release all six interdependent packages together at `0.5.0`.

### Fixed

- In `@authbound/nextjs`, a `secret` passed to `createSessionRoute` and a
  `publishableKey` passed to `createStatusRoute` now take precedence over
  `AUTHBOUND_SECRET_KEY`, `NEXT_PUBLIC_AUTHBOUND_PK` and
  `AUTHBOUND_PUBLISHABLE_KEY`. The environment variables are used only when
  the option is not set.

## 0.4.0 - 2026-09-24

### Breaking changes

- Remove `returnAttrs` from `policies.create()`. Every selected claim is now
  requested, required, and returned. Existing saved policies keep their stored
  output selections. Create a new policy to change its requirements.
- The matching API rejects `return_attrs` on policy creation. Upgrade policy
  creation clients together with that API deployment.
- EUDI PID nationality results retain the credential's array shape. Consumers
  of those results must handle an array; Authbound PID scalar nationality is
  unchanged.

### Changes

- Accept typed policy requirements such as
  `{ claim: "age_over_18", values: [true] }` in `requestedClaims`.
- Validate requested claims and primitive constraints before sending a request,
  including duplicate output names and unsafe numeric values.
- Release all six interdependent packages together at `0.4.0`.

## 0.3.0

### Breaking changes

- Make credential-definition `create()` publish by default and enforce
  publication readiness more strictly. Credential-definition APIs now require
  lifecycle-discriminated complete responses, while default listing follows the
  backend active view and can include owned drafts. Use
  `list({ lifecycleStatus: "published" })` for published-only results, and use
  `createDraft()`, `update()`, and `publish()` for explicit draft workflows.

### Changes

- Release core, server, React, Vue, Next.js, and Nuxt together at `0.3.0` so
  every framework adapter resolves the updated runtime contracts.
- Preserve structured unsupported and missing claim names from public API
  errors so issuer integrations can correct rejected credential payloads.
- Document credential-definition lifecycle recovery for issuer examples: a
  known owned draft can be published with an idempotency key, and concurrent
  first-use creation reuses a deterministic key. Published definitions are
  immutable and archived definitions require a new ID and VCT version.
- Pass verification `expiresAt` through status subscriptions so SSE fallback
  polling can continue beyond five minutes when valid, stops at the
  authoritative verification expiry, and preserves request abort and cleanup
  behavior on reset or unmount.

## 0.2.2 - 2026-08-26

### Changes

- Restore verification startup under React Strict Mode so effect replay no
  longer disposes and reuses a terminal browser flow before the request is
  sent.
- Reuse identical in-flight verification starts and reject conflicting
  concurrent identity options before sending a second create request.
- Serialize SDK-managed browser session creation and finalization across tabs,
  clients, controllers, and framework adapters on the same browser origin.
  Browsers without a usable Web Locks API now fail closed before the request;
  app-owned manual sessions remain available.
- Apply the same session coordination to the Nuxt fallback client. Shared
  parent-domain cookies spanning multiple browser origins require
  `sessionMode: "manual"` with app-owned server-side coordination.

## 0.2.1 - 2026-08-26

### Changes

- Make `@authbound/nextjs/styles.css` self-contained so Tailwind CSS v4 and
  other PostCSS pipelines do not need to resolve a nested package import.

## 0.2.0 - 2026-08-26

### Breaking changes

- Remove the legacy `eudiplo` provider identifier. Applications that still
  send or compare that value must migrate to `eudi` before upgrading.
- Require webhook events to use `api_version: "v1"` and include a string
  `contract_revision`. Update custom webhook fixtures, producers, and parsers
  to provide both fields; the SDK now rejects older event shapes.

### Changes

- Add verification policy management APIs for creating, listing, reading, and
  archiving project policies.
- Add EUDI verifier provider options and `dc_api` wallet handoff support across
  the core, server, and framework packages.
- Expand and harden station runtime support, including portrait data URIs,
  operator grants, public display flows, and verification disclosures.
- Send versioned API contract headers from clients and status helpers, and
  publish the corresponding contract metadata.
- Return field-specific, value-safe validation errors consistently from the
  Next.js, Nuxt, Express, and Hono framework handlers.
- Keep `@authbound/nextjs` middleware helpers available from the root entry for
  `0.1.x` compatibility, while documenting `@authbound/nextjs/middleware` as
  the preferred import for Next.js middleware and proxy files.
- Harden Next.js, Nuxt, React, and server package artifact validation for
  client directives, Edge-safe entrypoints, webhook exports, and package
  contents, and make clean-checkout release typechecks deterministic.
- Correct the pension issuer example's language claim, document staging API
  overrides for release testing, and add the manual `sdk-v*` release process.

## 0.1.5

- Current aligned public SDK package set.
- Baseline SDK version for the first official platform release planning cycle.
