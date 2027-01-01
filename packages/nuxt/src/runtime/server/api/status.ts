/**
 * Session Status Route for Nuxt
 *
 * Tells the page whether this browser still has a verified session, so that a
 * reload does not ask the person to verify again.
 */

import {
  getStatusHandlerKernel,
  getVerificationFromToken,
} from "@authbound/server";
import { defineEventHandler, getCookie, setHeader } from "h3";
import { useRuntimeConfig } from "nitropack/runtime";
import { returnNuxtKernelResult } from "./server-kernel";

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig();
  const sessionSecret =
    config.authbound?.sessionSecret || process.env.AUTHBOUND_SESSION_SECRET;
  const cookie = getCookie(
    event,
    config.authbound?.cookieName ?? "__authbound"
  );

  setHeader(event, "Cache-Control", "no-store");
  return returnNuxtKernelResult(
    event,
    await getStatusHandlerKernel({
      config: { debug: config.public.authbound?.debug },
      getVerification: () =>
        cookie && sessionSecret
          ? getVerificationFromToken(cookie, sessionSecret)
          : null,
    })
  );
});
