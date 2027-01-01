import { createStatusRoute } from "@authbound/nextjs/server";
// The standalone status route, as an app that polls through its own server would mount it.
export const GET = createStatusRoute({
  gatewayUrl: process.env.AUTHBOUND_API_URL!,
  publishableKey: process.env.NEXT_PUBLIC_AUTHBOUND_PK!,
  debug: true,
});
