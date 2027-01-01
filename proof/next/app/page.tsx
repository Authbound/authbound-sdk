"use client";
import "@authbound/nextjs/styles.css";
import { asPolicyId, AuthboundProvider, VerificationWall } from "@authbound/nextjs/client";
export default function VerifyPage() {
  return (
    <AuthboundProvider policyId={asPolicyId("pol_age_over_18_eudi_v1")} publishableKey={process.env.NEXT_PUBLIC_AUTHBOUND_PK!} gatewayUrl={process.env.NEXT_PUBLIC_AUTHBOUND_API_URL!}>
      <VerificationWall><h1>You are verified</h1></VerificationWall>
    </AuthboundProvider>
  );
}
