import "@authbound/react/styles.css";
import { asPolicyId, AuthboundProvider, VerificationWall } from "@authbound/react";
import { createRoot } from "react-dom/client";
// The callbacks print what the page receives, so the check can look for fields that must not arrive.
const show = (name: string) => (value: unknown) => console.log(`[cb] ${name}`, JSON.stringify(value), String(value), Object.keys(value ?? {}).join(","));
createRoot(document.getElementById("root")!).render(
  <AuthboundProvider publishableKey={import.meta.env.VITE_AUTHBOUND_PK} gatewayUrl={import.meta.env.VITE_AUTHBOUND_API_URL}>
    <VerificationWall policyId={asPolicyId("pol_age_over_18_eudi_v1")} onVerified={show("verified")} onFailed={show("failed")}><h1>You are verified</h1></VerificationWall>
  </AuthboundProvider>
);
