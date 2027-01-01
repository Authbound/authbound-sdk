"use client";
import "@authbound/nextjs/styles.css";
import { asPolicyId, AuthboundProvider, VerificationWall } from "@authbound/nextjs/client";
// The callbacks print what the page receives, so the check can look for fields that must not arrive.
const show = (name: string) => (value: unknown) => console.log(`[cb] ${name}`, JSON.stringify(value), String(value), Object.keys(value ?? {}).join(","));
export default function VerifyPage() {
  return (
    <AuthboundProvider policyId={asPolicyId("pol_age_over_18_eudi_v1")} publishableKey={process.env.NEXT_PUBLIC_AUTHBOUND_PK!} gatewayUrl={process.env.NEXT_PUBLIC_AUTHBOUND_API_URL!}>
      <VerificationWall onVerified={show("verified")} onFailed={show("failed")}><h1>You are verified</h1></VerificationWall>
    </AuthboundProvider>
  );
}
