/**
 * Webhook API Route for Nuxt
 *
 * Checks webhook events from Authbound and passes them to the app's
 * `authbound:webhook` hook.
 */

import {
  type AnyWebhookEvent,
  processWebhookHandlerKernel,
} from "@authbound/server";
import { createError, defineEventHandler, getHeader, readRawBody } from "h3";
import { useNitroApp, useRuntimeConfig } from "nitropack/runtime";
import { returnNuxtKernelResult } from "./server-kernel";

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig();
  const rawBody = await readRawBody(event);

  let unhandledType: string | undefined;
  const passToApp = (webhook: AnyWebhookEvent) =>
    useNitroApp().hooks.callHookWith(
      async (listeners) => {
        if (listeners.length === 0) {
          unhandledType = webhook.type;
        }
        for (const listener of listeners) {
          await listener(webhook);
        }
      },
      "authbound:webhook",
      webhook
    );

  const result = await processWebhookHandlerKernel({
    rawBody: rawBody ?? null,
    signature: getHeader(event, "x-authbound-signature") ?? null,
    config: {
      webhookSecret:
        config.authbound?.webhookSecret || process.env.AUTHBOUND_WEBHOOK_SECRET,
      webhookTolerance: config.authbound?.webhookTolerance,
      unsafeSkipWebhookSignatureVerification:
        config.authbound?.unsafeSkipWebhookSignatureVerification ?? false,
      debug: config.public.authbound?.debug ?? false,
    },
    onWebhook: passToApp,
    onIssuanceFailed: passToApp,
  });

  if (unhandledType) {
    console.error(
      `[Authbound] Webhook not handled: a ${unhandledType} event arrived, but no server plugin listens to "authbound:webhook". Authbound sends it again later.`
    );
    throw createError({
      statusCode: 503,
      message: "This app does not handle webhooks yet",
      data: { code: "WEBHOOK_NOT_HANDLED" },
    });
  }

  return returnNuxtKernelResult(event, result);
});
