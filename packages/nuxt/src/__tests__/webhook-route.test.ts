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

// The listeners an app registered with `nitroApp.hooks.hook(...)`.
const listeners = vi.hoisted(() => ({
  current: [] as ((event: unknown) => unknown)[],
}));

vi.mock("nitropack/runtime", () => ({
  useRuntimeConfig: () => runtimeConfig.current,
  useNitroApp: () => ({
    hooks: {
      callHookWith: (
        caller: (registered: unknown[]) => unknown,
        name: string
      ) => caller(name === "authbound:webhook" ? [...listeners.current] : []),
    },
  }),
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

const completedEvent = {
  ...unknownTypeEvent,
  type: "verification.completed",
  data: {
    object: {
      id: "vrf_123",
      object: "verification",
      created: unknownTypeEvent.created,
      livemode: false,
      status: "verified",
      metadata: {},
    },
  },
};

const issuanceFailedEvent = {
  ...unknownTypeEvent,
  type: "issuance.failed",
  data: {
    object: {
      id: "iss_123",
      object: "openid4vc_issuance",
      status: "failed",
      credentialDefinitionId: "event_ticket",
      failureCode: "user_mismatch",
      livemode: false,
    },
  },
};

describe("Nuxt webhook route", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    listeners.current = [];
  });

  it.each([
    completedEvent,
    issuanceFailedEvent,
  ])("passes $type to the app before it answers", async (event) => {
    const received: unknown[] = [];
    listeners.current = [
      async (webhook) => {
        await Promise.resolve();
        received.push(webhook);
      },
    ];

    await expect(postWebhook(event)).resolves.toEqual({ received: true });
    expect(received).toEqual([expect.objectContaining({ type: event.type })]);
  });

  it("asks for the event again, and says why, while the app does not handle it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(postWebhook(completedEvent)).rejects.toMatchObject({
      statusCode: 503,
      data: { code: "WEBHOOK_NOT_HANDLED" },
    });
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/verification\.completed.*"authbound:webhook"/)
    );
  });

  it("asks for the event again when the app fails to handle it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    listeners.current = [
      () => {
        throw new Error("database is down");
      },
    ];

    await expect(postWebhook(completedEvent)).rejects.toMatchObject({
      statusCode: 500,
    });
  });

  it("does not pass on an event with a wrong signature", async () => {
    const listener = vi.fn();
    listeners.current = [listener];

    await expect(
      postWebhook(completedEvent, "whsec_other_secret")
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(listener).not.toHaveBeenCalled();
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
