import crypto from "node:crypto";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  AUTHBOUND_API_VERSION,
  AUTHBOUND_CONTRACT_REVISION,
} from "../generated/api-contract";
import { AuthboundClient } from "./client";
import {
  AnyWebhookEventSchema,
  type IssuanceFailedEventObject,
  parseWebhookEvent,
  type VerificationEventObject,
  VerificationEventObjectSchema,
  WebhookEventSchema,
} from "./types";
import { generateWebhookSignature } from "./webhooks";

const SECRET = "whsec_test_secret_key_12345";
const PAYLOAD = JSON.stringify({ type: "test.event", data: { id: "123" } });
const NOW_SECONDS = 1_718_452_800;

function signatureHeader(timestamp: number): string {
  const signature = crypto
    .createHmac("sha256", SECRET)
    .update(`${timestamp}.${PAYLOAD}`)
    .digest("hex");

  return `t=${timestamp},v1=${signature}`;
}

describe("WebhooksApi signature verification", () => {
  it("rejects future signatures beyond tight clock skew", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_SECONDS * 1000));

    try {
      const client = new AuthboundClient({
        apiKey: "sk_test_123",
        apiUrl: "https://api.authbound.test",
      });

      expect(
        client.webhooks.verifySignature({
          payload: PAYLOAD,
          signature: signatureHeader(NOW_SECONDS + 300),
          secret: SECRET,
        })
      ).toBe(false);
      expect(
        client.webhooks.verifySignature({
          payload: PAYLOAD,
          signature: signatureHeader(NOW_SECONDS + 5),
          secret: SECRET,
        })
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects timestamps with trailing characters", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_SECONDS * 1000));

    try {
      const client = new AuthboundClient({
        apiKey: "sk_test_123",
        apiUrl: "https://api.authbound.test",
      });
      const signature = signatureHeader(NOW_SECONDS).split("v1=")[1];

      expect(
        client.webhooks.verifySignature({
          payload: PAYLOAD,
          signature: `t=${NOW_SECONDS}junk,v1=${signature}`,
          secret: SECRET,
        })
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects duplicate timestamp fields", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_SECONDS * 1000));

    try {
      const client = new AuthboundClient({
        apiKey: "sk_test_123",
        apiUrl: "https://api.authbound.test",
      });
      const signature = signatureHeader(NOW_SECONDS).split("v1=")[1];

      expect(
        client.webhooks.verifySignature({
          payload: PAYLOAD,
          signature: `t=${NOW_SECONDS},t=${NOW_SECONDS + 1},v1=${signature}`,
          secret: SECRET,
        })
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts rotation-style headers when any v1 signature matches", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_SECONDS * 1000));

    try {
      const client = new AuthboundClient({
        apiKey: "sk_test_123",
        apiUrl: "https://api.authbound.test",
      });
      const signature = signatureHeader(NOW_SECONDS).split("v1=")[1];

      expect(
        client.webhooks.verifySignature({
          payload: PAYLOAD,
          signature: `t=${NOW_SECONDS},v1=${"0".repeat(64)},v1=${signature}`,
          secret: SECRET,
        })
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts signature headers with whitespace between parts", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_SECONDS * 1000));

    try {
      const client = new AuthboundClient({
        apiKey: "sk_test_123",
        apiUrl: "https://api.authbound.test",
      });
      const signature = signatureHeader(NOW_SECONDS).split("v1=")[1];

      expect(
        client.webhooks.verifySignature({
          payload: PAYLOAD,
          signature: `t=${NOW_SECONDS}, v1=${signature}`,
          secret: SECRET,
        })
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects empty verifier inputs consistently with the canonical webhook verifier", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_SECONDS * 1000));

    try {
      const client = new AuthboundClient({
        apiKey: "sk_test_123",
        apiUrl: "https://api.authbound.test",
      });
      const emptyPayloadSignature = generateWebhookSignature({
        payload: "",
        secret: SECRET,
        timestamp: NOW_SECONDS,
      }).signature;
      const emptySecretSignature = generateWebhookSignature({
        payload: PAYLOAD,
        secret: "",
        timestamp: NOW_SECONDS,
      }).signature;

      expect(
        client.webhooks.verifySignature({
          payload: "",
          signature: emptyPayloadSignature,
          secret: SECRET,
        })
      ).toBe(false);
      expect(
        client.webhooks.verifySignature({
          payload: PAYLOAD,
          signature: emptySecretSignature,
          secret: "",
        })
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("webhook event schema", () => {
  it("webhook object schema has no verified_outputs", () => {
    expect(Object.keys(VerificationEventObjectSchema.shape)).not.toContain(
      "verified_outputs"
    );

    const parsed = VerificationEventObjectSchema.parse({
      id: "vrf_123",
      object: "verification",
      status: "verified",
      verified_outputs: { first_name: "Test" },
    });
    expect(parsed).not.toHaveProperty("verified_outputs");
  });
});

function issuanceFailedEvent(failureCode: unknown) {
  return {
    id: "evt_123",
    object: "event",
    api_version: AUTHBOUND_API_VERSION,
    contract_revision: AUTHBOUND_CONTRACT_REVISION,
    created: 1_797_096_179,
    livemode: false,
    type: "issuance.failed",
    data: {
      object: {
        id: "iss_0123456789abcdef0123456789abcdef",
        object: "openid4vc_issuance",
        status: "failed",
        credentialDefinitionId: "event_ticket",
        failureCode,
        livemode: false,
      },
    },
  };
}

describe("issuance.failed webhook event schema", () => {
  it("parses an issuance.failed event and narrows its object on type", () => {
    const event = AnyWebhookEventSchema.parse(
      issuanceFailedEvent("user_mismatch")
    );

    expect(event.type).toBe("issuance.failed");
    if (event.type !== "issuance.failed") {
      throw new Error("expected an issuance.failed event");
    }
    expectTypeOf(event.data.object).toEqualTypeOf<IssuanceFailedEventObject>();
    expect(event.data.object).toEqual({
      id: "iss_0123456789abcdef0123456789abcdef",
      object: "openid4vc_issuance",
      status: "failed",
      credentialDefinitionId: "event_ticket",
      failureCode: "user_mismatch",
      livemode: false,
    });
  });

  it("narrows verification events to the verification object", () => {
    const event = AnyWebhookEventSchema.parse({
      ...issuanceFailedEvent(null),
      type: "verification.completed",
      data: {
        object: { id: "vrf_123", object: "verification", status: "verified" },
      },
    });

    if (event.type === "issuance.failed") {
      throw new Error("expected a verification event");
    }
    expectTypeOf(event.data.object).toEqualTypeOf<VerificationEventObject>();
    expect(event.data.object.status).toBe("verified");
  });

  it("accepts a null failureCode", () => {
    const event = AnyWebhookEventSchema.parse(issuanceFailedEvent(null));

    expect(event.data.object).toMatchObject({ failureCode: null });
  });

  it("accepts a failureCode this SDK does not know yet", () => {
    // Webhook object failure codes are open strings, as on verification
    // events: a code added by the platform must not fail delivery.
    const event = AnyWebhookEventSchema.parse(
      issuanceFailedEvent("sign_in_new_reason")
    );

    expect(event.data.object).toMatchObject({
      failureCode: "sign_in_new_reason",
    });
  });

  it("rejects an issuance.failed event without failureCode", () => {
    const event = issuanceFailedEvent(null);
    const { failureCode: _omitted, ...object } = event.data.object;

    expect(
      AnyWebhookEventSchema.safeParse({ ...event, data: { object } }).success
    ).toBe(false);
  });

  it("rejects an issuance.failed event whose issuance is not failed", () => {
    const event = issuanceFailedEvent(null);

    expect(
      AnyWebhookEventSchema.safeParse({
        ...event,
        data: { object: { ...event.data.object, status: "expired" } },
      }).success
    ).toBe(false);
  });

  it("rejects an issuance.failed event that carries a verification", () => {
    expect(
      AnyWebhookEventSchema.safeParse({
        ...issuanceFailedEvent(null),
        data: {
          object: {
            id: "vrf_123",
            object: "verification",
            status: "failed",
            failure_code: "user_declined",
          },
        },
      }).success
    ).toBe(false);
  });

  it("keeps WebhookEventSchema to verification events", () => {
    expect(
      WebhookEventSchema.safeParse(issuanceFailedEvent("user_declined")).success
    ).toBe(false);
  });
});

function unknownTypeEvent() {
  return {
    id: "evt_123",
    object: "event",
    api_version: AUTHBOUND_API_VERSION,
    contract_revision: AUTHBOUND_CONTRACT_REVISION,
    created: 1_797_096_179,
    livemode: false,
    type: "example.created",
    data: { object: { id: "exm_123", object: "example" } },
  };
}

describe("parseWebhookEvent", () => {
  it("returns a known event parsed as AnyWebhookEvent", () => {
    const result = parseWebhookEvent(issuanceFailedEvent("user_declined"));

    expect(result).toEqual({
      kind: "known",
      event: issuanceFailedEvent("user_declined"),
    });
  });

  it("returns the type of a well-formed event of a type this SDK does not know", () => {
    expect(parseWebhookEvent(unknownTypeEvent())).toEqual({
      kind: "unknown",
      type: "example.created",
    });
  });

  it("keeps AnyWebhookEventSchema and WebhookEventSchema to known events", () => {
    expect(AnyWebhookEventSchema.safeParse(unknownTypeEvent()).success).toBe(
      false
    );
    expect(WebhookEventSchema.safeParse(unknownTypeEvent()).success).toBe(
      false
    );
  });

  it.each([
    ["an empty type", { ...unknownTypeEvent(), type: "" }],
    ["a non-string type", { ...unknownTypeEvent(), type: 42 }],
    ["no type", { ...unknownTypeEvent(), type: undefined }],
    ["no data.object", { ...unknownTypeEvent(), data: {} }],
    [
      "a non-object data.object",
      { ...unknownTypeEvent(), data: { object: [] } },
    ],
    ["a null data.object", { ...unknownTypeEvent(), data: { object: null } }],
    ["another object kind", { ...unknownTypeEvent(), object: "list" }],
    ["another API version", { ...unknownTypeEvent(), api_version: "v0" }],
    ["no id", { ...unknownTypeEvent(), id: undefined }],
    [
      "no contract_revision",
      { ...unknownTypeEvent(), contract_revision: undefined },
    ],
    ["a string created", { ...unknownTypeEvent(), created: "1797096179" }],
    [
      "a fractional created",
      { ...unknownTypeEvent(), created: 1_797_096_179.5 },
    ],
    ["no livemode", { ...unknownTypeEvent(), livemode: undefined }],
    ["a non-object body", "example.created"],
    ["a null body", null],
  ])("rejects an event with %s as invalid", (_case, body) => {
    expect(parseWebhookEvent(body).kind).toBe("invalid");
  });

  it.each([
    [
      "verification.completed carrying another object",
      { ...unknownTypeEvent(), type: "verification.completed" },
    ],
    [
      "verification.completed with a status that contradicts it",
      {
        ...unknownTypeEvent(),
        type: "verification.completed",
        data: {
          object: { id: "vrf_123", object: "verification", status: "failed" },
        },
      },
    ],
    [
      "issuance.failed without failureCode",
      {
        ...issuanceFailedEvent(null),
        data: {
          object: {
            id: "iss_123",
            object: "openid4vc_issuance",
            status: "failed",
            credentialDefinitionId: "event_ticket",
            livemode: false,
          },
        },
      },
    ],
  ])("rejects %s as invalid, not unknown", (_case, body) => {
    expect(parseWebhookEvent(body).kind).toBe("invalid");
  });
});
