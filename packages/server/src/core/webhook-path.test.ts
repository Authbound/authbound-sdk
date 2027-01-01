import type { AddressInfo } from "node:net";
import express from "express";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createAuthboundRouter } from "../express";
import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "../generated/api-contract";
import { createAuthboundApp } from "../hono";
import type { AuthboundConfig } from "./types";
import { generateWebhookSignature } from "./webhooks";

const webhookSecret = "whsec_test_secret";
const config: AuthboundConfig = {
  apiKey: `sk_test_${"x".repeat(32)}`,
  publishableKey: `pk_test_${"x".repeat(32)}`,
  secret: "session-secret-at-least-32-characters",
  apiUrl: "https://api.authbound.test",
  webhookSecret,
  routes: { protected: [], verify: "/verify" },
};

const payload = JSON.stringify({
  id: "evt_123",
  object: "event",
  api_version: AUTHBOUND_API_VERSION,
  contract_revision: AUTHBOUND_CONTRACT_REVISION,
  created: Math.floor(Date.now() / 1000),
  livemode: false,
  type: "example.created",
  data: { object: { id: "exm_123", object: "example" } },
});
const { signature } = generateWebhookSignature({
  payload,
  secret: webhookSecret,
});
const request = {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-authbound-signature": signature,
  },
  body: payload,
};

type Options = { onWebhook?: () => void };

/** The app's own route at the same address, registered after ours. */
const OWN_ROUTE = "the app's own route";

async function postToExpress(path: string, options: Options) {
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buffer) => Object.assign(req, { rawBody: buffer }),
    })
  );
  app.use("/api/authbound", createAuthboundRouter(config, options));
  app.post("/api/authbound/webhook", (_req, res) => {
    res.send(OWN_ROUTE);
  });
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${port}/api/authbound${path}`,
      request
    );
    return [response.status, await response.text()];
  } finally {
    server.close();
  }
}

async function postToHono(path: string, options: Options) {
  const app = new Hono();
  app.route("/api/authbound", createAuthboundApp(config, options));
  app.post("/api/authbound/webhook", (c) => c.text(OWN_ROUTE));
  const response = await app.request(`/api/authbound${path}`, request);
  return [response.status, await response.text()];
}

describe.each([
  ["Express", postToExpress],
  ["Hono", postToHono],
])("webhook path in %s", (_name, post) => {
  it.each(["/webhook", "/callback"])("answers at %s", async (path) => {
    expect(await post(path, { onWebhook: vi.fn() })).toEqual([
      200,
      JSON.stringify({ received: true }),
    ]);
  });

  it("leaves /webhook to the app when it passes no webhook callback", async () => {
    expect(await post("/webhook", {})).toEqual([200, OWN_ROUTE]);
  });
});
