# Pension Credential Example

A small Node example that issues and verifies pension credential fixtures using Authbound. KAEL, TKEL, and KUKI pension type codes are stored directly in `credentials/*.json`.

## Fixture Mapping

| Credential fixture | This example slug | `Pension.typeCode` |
| --- | --- | --- |
| `pensioncredential.json` | `kael` | KAEL |
| `pensioncredential-provisional.json` | `tkel-provisional` | TKEL (provisional) |
| `pensioncredential-disability.json` | `tkel-disability` | TKEL |
| `pensioncredential-rehabilitation.json` | `kuki` | KUKI |
| `pensioncredential-rehabilitation-expired.json` | `kuki-expired` | KUKI (ended) |

All options use one Authbound credential definition, `pension_credential_v1`. It has no `vct`, so Authbound gives it a URL under your project's issuer. Its claims are typed to match the fixtures: `birth_date`, `startDate` and `endDate` are `date` claims and `provisional` is a `boolean`. The selected slug only chooses which JSON fixture is issued.

## Start

From the repository root:

```sh
cd examples/issuer-agent-pension
cp .env.example .env.local
```

Set `AUTHBOUND_SECRET_KEY` and `AUTHBOUND_PUBLISHABLE_KEY` in `.env.local`. Set `AUTHBOUND_API_URL` to target your deployment, then:

```sh
pnpm dev
```

Open `http://127.0.0.1:3333`.

For phone testing, open the same port on your computer's LAN IP, for example `http://192.168.50.143:3333`.

## What The Example Shows

`pension-flow.ts` contains the SDK calls you would copy into your own backend:

- `createPensionCredentialDefinition` reuses the published pension definition, or creates it with localized `display` entries when Authbound returns the typed credential-definition not-found error. Creating a definition publishes it at once.
- `createPensionCredentialOffer` creates an OpenID4VCI wallet offer from a JSON pension credential fixture.
- `createPensionVerificationRequest` creates an EUDI verification request for the pension policy.
- `getPensionVerificationStatus` polls verification status with the client token.
- `getPensionVerificationResult` fetches the signed verification result after verification succeeds. The demo server verifies the result token with `verifyResultToken` and returns the `claims` only after `verifyClaimsDigest` confirms they match its `claims_sha256`. The browser never receives the result token or the claims salt. Set `AUTHBOUND_RESULT_ISSUER` when the deployment's result token `iss` is not the origin of `AUTHBOUND_API_URL`, and `AUTHBOUND_PROJECT_ID` to your project's `prj_...` ID to also check that the token was issued to your project (`aud`). Use the `prj_...` ID, not the Project ID (a UUID) on the dashboard's Settings page: on the dashboard's Support page, choose the project, and **Copy support details** lists it as `Control Plane project ID` (test) and `Live Control Plane project ID` (live).

`server.ts` adds the local demo UI, QR rendering, and short-lived in-memory session storage for client tokens. Result fetching is bound to that in-memory session so the server secret key is not exposed as a generic result lookup endpoint.

## Copying This Into Your Service

For issuance, copy the shape of `createPensionCredentialOffer`: choose a credential definition, map your own database record into the `claims` object, call `authbound.openId4Vc.issuance.createOffer`, then show `offer.offerUri` as a QR code or wallet link.

For verification, configure a policy in Authbound first, then call `authbound.verifications.create` with that policy ID. Status polling uses the returned `clientToken` plus the publishable key; this SDK call does not send the secret API key. This demo stores the `clientToken` server-side, then fetches the signed result from the server only after the verification reaches `verified`.

The JSON fixtures, credential selector, QR rendering, and in-memory `Map` session store are demo-only. A production service would load credential data from its own database, keep policy and credential definition IDs in configuration, and store verification sessions in durable server-side storage.

An archived definition stops the example: create a new credential-definition ID instead. The example reuses a published definition as it is and does not compare it with its own.

Offers take no `metadata`. Definition `metadata` is management data that wallets never see; keep secrets and personal data out of display names, claim labels and metadata.

## Routes

- `GET /` renders the credential selector and issuer/verifier UI.
- `GET /credentials` returns the sample JSON-LD credentials.
- `POST /offer` accepts `{ "slug": "kael" }` and returns a wallet offer plus QR SVG.
- `POST /verify` creates a verification request plus QR SVG.
- `GET /status?id=...` returns the latest verification status.
- `GET /result?id=...` returns the signed verification result after the status reaches `verified`.

## Configuration

See `.env.example`. Verification status polling requires `AUTHBOUND_PUBLISHABLE_KEY`.

Verification needs a policy of your own project, with provider `eudi`. Issue one credential first, which creates the definition. Then create a policy with `credentialDefinitionId: "pension_credential_v1"`, in the dashboard or with `policies.create()`, and set its ID:

```env
AUTHBOUND_PENSION_POLICY_ID=pol_...
```

Without it, issuing works and starting a verification answers with a message that names the setting.

### API environment

Set `AUTHBOUND_API_URL` to your API deployment and use credentials for that
environment. See `.env.example` for the Authbound staging URL. Keep
`AUTHBOUND_SECRET_KEY` in the server's environment or `.env.local`.

### SDK and API versions

Run this example with its workspace SDK dependencies: `package.json` uses
`workspace:*`, so `@authbound/server` resolves to the SDK source in this checkout,
currently ahead of 0.6.0, and not necessarily the version published on npm.
When building outside this workspace, pin an SDK release that includes
credential-definition lifecycle operations.

The workspace SDK sends API contract revision `v1.2026-11-28.1`
(see `packages/server/src/generated/api-contract.ts`), including credential-definition
lifecycle operations. Do not substitute SDK 0.2.2 into this source: older responses
can omit lifecycle status. A missing status indicates incompatible versions, not
an archived definition. Use an API deployment supporting the workspace contract;
this example does not bypass lifecycle validation.

### Findy Wallet Tester

The Python tester's existing Authbound provider calls this demo's `POST /offer`
and `POST /verify`. Configure its Authbound `base_url` with the reachable **demo
URL**, not the raw Gateway URL. The tester does not use the JavaScript SDK or need
the demo's API keys. The demo uses the SDK and server-side keys to obtain the
wallet links consumed by the tester.

Updating this repository does not update a hosted demo automatically. Its operator
must deploy the updated source and configure the keys and API URLs. The routes
remain compatible with the tester; the source and version of a separately hosted
Findynet instance must be confirmed with its operator.
