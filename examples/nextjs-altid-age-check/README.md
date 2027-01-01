# Authbound AltID age check example

Next.js App Router example that asks Denmark's AltID app to prove a person is 18 or older. It is the runnable copy of the code in the [AltID guide](https://docs.authbound.io/verify/altid).

Everything that talks to Authbound runs on the server. The browser gets the AltID link and a one-word state, never claims, tokens or verification IDs. Each check is tied to the browser that started it by an HttpOnly cookie, and a passed check sets a signed cookie that 18+ pages gate on.

| File | What it does |
| --- | --- |
| `lib/altid.ts` | Starts, reads and cancels a check, and verifies the signed result |
| `lib/age-session.ts` | The check cookie and the signed "over 18" cookie |
| `app/api/age-check/route.ts` | `POST` starts this browser's check, `GET` reads its state, `DELETE` cancels it |
| `app/page.tsx` | Shows a QR code on desktop or a link on a phone, and polls until AltID answers |
| `app/adult/page.tsx` | 18+ content, shown only with a valid signed cookie |

## Setup

From the repository root, install and build the SDK packages:

```bash
pnpm install
pnpm build
```

Then copy `.env.example` to `.env.local` in this folder and fill it in:

```env
AUTHBOUND_SECRET_KEY=sk_test_...
AUTHBOUND_API_URL=https://YOUR_ALTID_API_URL
# Optional, see below:
# AUTHBOUND_PROJECT_ID=prj_...
AUTHBOUND_ALTID_POLICY_ID=pol_age_over_18_altid_test_v1
AGE_CHECK_COOKIE_SECRET=replace-with-32-random-bytes
```

You need a secret key and the API address of an AltID-enabled project; copy **API address** from the project's **API Keys** page. The shared test API has no AltID policies and answers `400 invalid_policy` for them. To request AltID access, write to info@authbound.io.

`pol_age_over_18_altid_test_v1` accepts the AltID app and the AltID test app. For real visitors use `pol_age_over_18_altid_v1`, which accepts the AltID app only. `AUTHBOUND_PROJECT_ID` is optional: with it, the app also checks that each result token was issued to your project (`aud`). Use the `prj_...` ID, not the Project ID (a UUID) on the dashboard's Settings page: on the dashboard's Support page, choose the project, and **Copy support details** lists it as `Control Plane project ID` (test) and `Live Control Plane project ID` (live). Generate the cookie secret with `openssl rand -base64 32`.

## Run

```bash
pnpm --filter nextjs-altid-age-check dev
```

Open `http://localhost:3120` and scan the QR code with AltID.

The policy requires `age_over_18` to be true. A visitor under 18 therefore ends as `failed` with the failure code `policy_not_satisfied`, which the app shows as "AltID did not confirm that you are 18 or older". Access is granted only on the signed claim of a `verified` result.

## Use the code in your own app

Outside this repository, install the SDK from npm and copy the files above:

```bash
npm install @authbound/server qrcode
npm install --save-dev @types/qrcode
```

## Checks

```bash
pnpm --filter nextjs-altid-age-check typecheck
pnpm --filter nextjs-altid-age-check build
```
