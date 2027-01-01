import {
  AuthboundClient,
  finalizeSessionHandlerKernel,
  findPendingCookie,
  getVerificationFromToken,
} from "@authbound/server";
import {
  createError,
  defineEventHandler,
  getCookie,
  getHeader,
  getRequestURL,
  readBody,
} from "h3";
import { useRuntimeConfig } from "nitropack/runtime";
import { authboundApiUrl, returnNuxtKernelResult } from "./server-kernel";

function sessionOriginRequest(event: Parameters<typeof getRequestURL>[0]) {
  return {
    url: getRequestURL(event, {
      xForwardedHost: false,
      xForwardedProto: false,
    }).toString(),
    headers: {
      get: (name: string) => getHeader(event, name) ?? null,
    },
  };
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig();
  const body = await readBody(event);

  // Nuxt can store an unset runtime config value as "", so an empty value
  // falls back to the environment like a missing one.
  const sessionSecret =
    config.authbound?.sessionSecret || process.env.AUTHBOUND_SESSION_SECRET;

  if (!sessionSecret) {
    throw createError({
      statusCode: 500,
      message: "AUTHBOUND_SESSION_SECRET not configured",
      data: { code: "CONFIG_MISSING" },
    });
  }

  const cookieName = config.authbound?.cookieName ?? "__authbound";
  const pendingCookie = findPendingCookie(cookieName, body, (name) =>
    getCookie(event, name)
  );
  const pendingVerification = pendingCookie
    ? await getVerificationFromToken(pendingCookie, sessionSecret)
    : null;

  const gatewayUrl = authboundApiUrl(config.public.authbound?.apiUrl);
  const apiKey = config.authbound?.apiKey || process.env.AUTHBOUND_SECRET_KEY;

  if (!apiKey) {
    throw createError({
      statusCode: 500,
      message: "AUTHBOUND_SECRET_KEY not configured",
      data: { code: "CONFIG_MISSING" },
    });
  }

  // The create route runs only the configured policy, so a verification of
  // another one did not come from this app. Without one configured the create
  // route refuses, and no pending verification can exist.
  const policyId =
    config.authbound?.policyId || config.public.authbound?.policyId;

  const client = new AuthboundClient({ apiKey, apiUrl: gatewayUrl });
  const result = await finalizeSessionHandlerKernel({
    request: sessionOriginRequest(event),
    requestBody: body,
    pendingVerification,
    config: {
      // An empty value means not set: same-origin checking, not an empty allow-list.
      allowedOrigins: config.authbound?.allowedOrigins || undefined,
      ...(policyId ? { allowedPolicies: policyId } : {}),
      trustProxy: config.authbound?.trustProxy,
      debug: config.public.authbound?.debug,
    },
    client,
  });

  return returnNuxtKernelResult(event, result, {
    sessionSecret,
    cookieName,
    secure: process.env.NODE_ENV === "production",
  });
});
