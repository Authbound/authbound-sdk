import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { AuthboundClientError, createAuthboundApp } from "@authbound/server/hono";
import { AuthboundClientError as MainError } from "@authbound/server";
console.log("shared-class", AuthboundClientError === MainError);
const app = new Hono();
app.route("/api/authbound", createAuthboundApp({
  apiKey: process.env.AUTHBOUND_SECRET_KEY!,
  apiUrl: process.env.AUTHBOUND_API_URL!,
  publishableKey: process.env.AUTHBOUND_PUBLISHABLE_KEY!,
  secret: process.env.AUTHBOUND_SESSION_SECRET!,
  allowedPolicies: "pol_age_over_18_eudi_v1",
  routes: { protected: [], verify: "/verify" },
  debug: true,
}));
serve({ fetch: app.fetch, port: 3000 }, () => console.log("server up"));
