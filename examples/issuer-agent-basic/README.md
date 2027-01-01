# Basic Issuer Agent Example

Small Node server that creates an Authbound credential definition, maps app data into claims, and returns an OpenID4VCI wallet offer URI.

## Run

```sh
pnpm install
cp .env.example .env
# now set AUTHBOUND_SECRET_KEY in .env
pnpm dev
```

`pnpm dev` loads `.env` from this folder when it exists (Node's `--env-file-if-exists=.env`), so you do not need to export environment variables in your shell.

Open `http://localhost:3000`, click **Create wallet offer**, then encode the returned `offerUri` as a QR code or open it with a compatible wallet.

If port 3000 is already in use (for example by the Authbound dashboard), set `PORT=3334` in `.env` and open `http://localhost:3334` instead. `PORT` must be a whole number between 1 and 65535; any other value stops startup with a clear error.

## Configuration

`.env` is local configuration for this example only and is git-ignored:

- `AUTHBOUND_SECRET_KEY` (required): server-side secret key for the Authbound environment you are calling. Keep it on the server.
- `AUTHBOUND_API_URL` (required): the Authbound API host your key belongs to. A key works only on the host that issued it, so the SDK has no default.
- `PORT` (optional): the port for this example's own local web server. Defaults to 3000.

## What It Shows

1. Initialize `AuthboundClient` with a server-side secret key.
2. Reuse its published `employee_badge_v1` definition, or create it when Authbound returns the typed not-found error. Creating a definition with localized `display` entries publishes it at once.
3. Map business data into credential claims.
4. Call `authbound.openId4Vc.issuance.createOffer`.
5. Return `offer.offerUri` to your website.

The definition has no `vct`, so Authbound gives it a URL under your project's issuer. An archived definition stops the example: create a new credential-definition ID instead. The example reuses a published definition as it is and does not compare it with its own.

Offers take no `metadata`. Definition `metadata` is management data that wallets never see; keep secrets and personal data out of display names, claim labels and metadata.
