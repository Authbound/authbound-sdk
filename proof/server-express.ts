import cookieParser from "cookie-parser";
import express from "express";
import { AuthboundClientError, createAuthboundRouter } from "@authbound/server/express";
import { AuthboundClientError as MainError } from "@authbound/server";
console.log("shared-class", AuthboundClientError === MainError);
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/authbound", createAuthboundRouter({
  apiKey: process.env.AUTHBOUND_SECRET_KEY!,
  apiUrl: process.env.AUTHBOUND_API_URL!,
  publishableKey: process.env.AUTHBOUND_PUBLISHABLE_KEY!,
  secret: process.env.AUTHBOUND_SESSION_SECRET!,
  allowedPolicies: "pol_age_over_18_eudi_v1",
  routes: { protected: [], verify: "/verify" },
  debug: true,
}));
app.listen(3000, () => console.log("server up"));
