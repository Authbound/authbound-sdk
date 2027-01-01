import "@authbound/react/styles.css";
import { asPolicyId, AuthboundProvider, VerificationWall } from "@authbound/react";
import { createRoot } from "react-dom/client";
createRoot(document.getElementById("root")!).render(
  <AuthboundProvider publishableKey={import.meta.env.VITE_AUTHBOUND_PK} gatewayUrl={import.meta.env.VITE_AUTHBOUND_API_URL}>
    <VerificationWall policyId={asPolicyId("pol_age_over_18_eudi_v1")}><h1>You are verified</h1></VerificationWall>
  </AuthboundProvider>
);
