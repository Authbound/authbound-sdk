import "@authbound/vue/styles.css";
import { asPolicyId, AuthboundPlugin } from "@authbound/vue";
import { createApp } from "vue";
import App from "./App.vue";
createApp(App).use(AuthboundPlugin, {
  publishableKey: import.meta.env.VITE_AUTHBOUND_PK,
  policyId: asPolicyId("pol_age_over_18_eudi_v1"),
  gatewayUrl: import.meta.env.VITE_AUTHBOUND_API_URL,
}).mount("#app");
