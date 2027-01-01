import { createAuthboundHandlers } from "@authbound/nextjs/server";
// The README configuration without allowedOrigins: the case behind an HTTPS proxy.
export const { GET, POST, DELETE } = createAuthboundHandlers({
  apiKey: process.env.AUTHBOUND_SECRET_KEY!,
  apiUrl: process.env.AUTHBOUND_API_URL!,
  publishableKey: process.env.NEXT_PUBLIC_AUTHBOUND_PK!,
  secret: process.env.AUTHBOUND_SESSION_SECRET!,
  webhookSecret: process.env.AUTHBOUND_WEBHOOK_SECRET!,
  allowedPolicies: ["pol_age_over_18_eudi_v1"],
  debug: true,
  routes: { protected: [{ path: "/dashboard", requirements: { verified: true } }], verify: "/verify", callback: "/api/authbound/webhook" },
});
