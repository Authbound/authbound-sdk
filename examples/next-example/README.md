# Authbound Next.js Example

This example demonstrates how to integrate the Authbound Server SDK with a Next.js application to implement identity and age verification with middleware-based route protection.

## Features

- **Middleware-based route protection** - Automatically redirect unauthenticated users
- **Age verification** - Gate content based on verified age
- **Assurance levels** - Different requirements for different routes
- **Encrypted JWT cookies** - Stateless session management
- **Same-origin session finalization** - Browser creates the SDK session after verified status
- **Webhook handling** - Backend reconciliation for verification events

## Getting Started

### 1. Install dependencies

```bash
pnpm install
```

### 2. Configure environment variables

Copy the example environment file:

```bash
cp .env.example .env.local
```

Edit `.env.local` with your Authbound credentials:

```env
AUTHBOUND_SECRET_KEY=sk_test_...
AUTHBOUND_SESSION_SECRET=your-session-secret-at-least-32-characters
AUTHBOUND_WEBHOOK_SECRET=whsec_...
NEXT_PUBLIC_AUTHBOUND_PK=pk_test_...
NEXT_PUBLIC_AUTHBOUND_POLICY_ID=pol_authbound_pension_v1
AUTHBOUND_API_URL=https://...
NEXT_PUBLIC_AUTHBOUND_API_URL=https://...
```

Set both `AUTHBOUND_API_URL` and `NEXT_PUBLIC_AUTHBOUND_API_URL` to the
Authbound API host your keys belong to. The server creates verifications there
and fails with `MISSING_API_URL` without it; the browser connects to the same
host for status updates.

For a customer-controlled EUDI verifier, also set `AUTHBOUND_EUDI_PROFILE=haip`.
That verifier starts a wallet request only for an explicit HAIP request, so the
route handler then sends those provider options with every verification. Set
`AUTHBOUND_RESULT_ISSUER` when the deployment signs result tokens with an `iss`
other than the origin of `AUTHBOUND_API_URL`.

Set `AUTHBOUND_PROJECT_ID` to your project's `prj_...` ID so that the example's
`/dashboard` page also checks that the result token was issued to your project
(`aud`). Use the `prj_...` ID, not the Project ID (a UUID) on the Authbound
dashboard's Settings page: on its Support page, choose the project, and
**Copy support details** lists it as `Control Plane project ID` (test) and
`Live Control Plane project ID` (live).

### 3. Run the development server

```bash
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) to see the app.

## Project Structure

```
src/
├── app/
│   ├── api/
│   │   └── authbound/
│   │       └── [[...authbound]]/
│   │           └── route.ts    # API handlers for session, callback, status
│   ├── dashboard/
│   │   └── page.tsx            # Protected: requires verified identity
│   ├── premium/
│   │   └── page.tsx            # Protected: requires SUBSTANTIAL assurance
│   ├── adult/
│   │   └── page.tsx            # Protected: requires age 18+
│   ├── members/
│   │   └── page.tsx            # Protected: requires LOW assurance
│   ├── verify/
│   │   └── page.tsx            # Verification flow page
│   ├── layout.tsx
│   ├── page.tsx                # Public home page
│   └── globals.css
├── authbound.config.ts         # SDK configuration
└── middleware.ts               # Authbound middleware
```

## Configuration

### Route Protection

Configure protected routes in `authbound.config.ts`:

```typescript
routes: {
  protected: [
    // Basic verification
    { path: '/dashboard', requirements: { verified: true } },
    
    // Higher assurance level
    { path: '/premium', requirements: { verified: true, assuranceLevel: 'SUBSTANTIAL' } },
    
    // Age verification
    { path: '/adult', requirements: { minAge: 18 } },
  ],
  verify: '/verify',
  callback: '/api/authbound/webhook',
}
```

### Middleware Matcher

Update the middleware matcher to include your protected routes:

```typescript
// middleware.ts
export const config = {
  matcher: [
    '/dashboard/:path*',
    '/premium/:path*',
    '/adult/:path*',
  ],
};
```

## API Routes

The SDK provides a catch-all API route handler that manages:

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/authbound/verification` | POST | Create a new verification |
| `/api/authbound/session` | POST | Verify client token/status and set the HttpOnly SDK cookie |
| `/api/authbound/webhook` | POST | Webhook receiver for backend reconciliation |
| `/api/authbound/status` | GET | Get current verification status |
| `/api/authbound` | DELETE | Sign out (clear session cookie) |

## How It Works

1. **User visits protected route** → Middleware checks for valid session cookie
2. **No valid session** → Redirect to `/verify?returnTo=/original-path`
3. **User completes verification** → Browser status flow calls `/api/authbound/session`
4. **User revisits protected route** → Middleware validates cookie and allows access
5. **Dashboard shows claims** → `/dashboard` reads the disclosed claims from the
   secret-key verification result, verifies the result token with
   `verifyResultToken` and checks the claims with `verifyClaimsDigest`.
   Claims are readable for 15 minutes after the verification completes.

`minAge` routes such as `/adult` check the age claims the wallet disclosed
(`age_over_18`, `age_equal_or_over`, or a birth date), kept in the encrypted
session cookie.

## Security

- Session data is stored in an encrypted JWT cookie (AES-256-GCM)
- Cookies are HttpOnly, Secure (in production), and SameSite=Lax
- No server-side session storage required (stateless)
- Webhooks require signature validation by default

## Learn More

- [Authbound Documentation](https://docs.authbound.io)
- [Next.js Middleware](https://nextjs.org/docs/app/building-your-application/routing/middleware)
- [@authbound/server API Reference](../../packages/server/README.md)
