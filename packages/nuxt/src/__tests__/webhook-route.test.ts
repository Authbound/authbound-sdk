import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "@authbound/core";
import { generateWebhookSignature } from "@authbound/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtimeConfig = vi.hoisted(() => ({
  current: {
    authbound: { webhookSecret: "whsec_test_secret" },
    public: { authbound: { debug: false } },
  },
}));

vi.mock("nitropack/runtime", () => ({
  useRuntimeConfig: () => runtimeConfig.current,
}));

import webhookHandler from "../runtime/server/api/webhook";

const webhookSecret = "whsec_test_secret";

function createEvent(rawBody: string, signature: string) {
  return {
    _requestBody: rawBody,
    context: {},
    handled: false,
    method: "POST",
    path: "/api/authbound/webhook",
    node: {
      req: {
        connection: {},
        headers: {
          "content-type": "application/json",
          "x-authbound-signature": signature,
        },
        method: "POST",
        originalUrl: "/api/authbound/webhook",
        url: "/api/authbound/webhook",
      },
      res: {},
    },
  };
}

async function postWebhook(body: unknown, secret = webhookSecret) {
  const rawBody = JSON.stringify(body);
  const { signature } = generateWebhookSignature({ payload: rawBody, secret });
  return await webhookHandler(createEvent(rawBody, signature) as never);
}

const unknownTypeEvent = {
  id: "evt_123",
  object: "event",
  api_version: AUTHBOUND_API_VERSION,
  contract_revision: AUTHBOUND_CONTRACT_REVISION,
  created: Math.floor(Date.now() / 1000),
  livemode: false,
  type: "example.created",
  data: { object: { id: "exm_123", object: "example" } },
};

describe("Nuxt webhook route", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    runtimeConfig.current = {
      authbound: { webhookSecret },
      public: { authbound: { debug: false } },
    };
  });

  it("acknowledges a signed, well-formed event of an unknown type", async () => {
    await expect(postWebhook(unknownTypeEvent)).resolves.toEqual({
      received: true,
    });
  });

  it("falls back to AUTHBOUND_WEBHOOK_SECRET when the runtime config value is empty", async () => {
    runtimeConfig.current.authbound = { webhookSecret: "" };
    vi.stubEnv("AUTHBOUND_WEBHOOK_SECRET", webhookSecret);

    await expect(postWebhook(unknownTypeEvent)).resolves.toEqual({
      received: true,
    });
  });

  it("refuses an event of an unknown type signed with another secret", async () => {
    await expect(
      postWebhook(unknownTypeEvent, "whsec_other_secret")
    ).rejects.toMatchObject({
      statusCode: 401,
      data: { code: "INVALID_SIGNATURE" },
    });
  });

  it("answers 400 to an event of an unknown type with a malformed envelope", async () => {
    await expect(
      postWebhook({ ...unknownTypeEvent, data: {} })
    ).rejects.toMatchObject({
      statusCode: 400,
      data: { code: "INVALID_PAYLOAD" },
    });
  });

  it("answers 400 to an event of an unknown type with a fractional created", async () => {
    await expect(
      postWebhook({
        ...unknownTypeEvent,
        created: unknownTypeEvent.created + 0.5,
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      data: { code: "INVALID_PAYLOAD" },
    });
  });

  it("answers 400 to an event of a known type whose payload does not match it", async () => {
    await expect(
      postWebhook({ ...unknownTypeEvent, type: "verification.completed" })
    ).rejects.toMatchObject({
      statusCode: 400,
      data: { code: "INVALID_PAYLOAD" },
    });
  });
});
