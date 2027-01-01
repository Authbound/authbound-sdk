import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";

import type {
  ArchivedCredentialDefinition,
  CreateCoreCredentialDefinitionOptions,
  CreateCredentialDefinitionDraftOptions,
  CreateCredentialDefinitionOptions,
  CreateOpenId4VcIssuanceOfferOptions,
  CredentialDefinition,
  DraftCredentialDefinition,
  PublishedCredentialDefinition,
  UpdateCredentialDefinitionOptions,
} from "../index";

import { AuthboundClient, AuthboundClientError } from "./client";

const apiKey = `sk_test_${"x".repeat(32)}`;
const apiUrl = "https://api.example.com";
const timestamp = "2026-04-20T10:00:00.000Z";

const offerResponse = {
  object: "openid4vc_issuance",
  id: "iss_123",
  status: "offer_created",
  credentialDefinitionId: "pension_credential_v1",
  credentials: [
    {
      credentialDefinitionId: "pension_credential_v1",
      format: "dc+sd-jwt",
      status: "offer_created",
    },
  ],
  offerUri:
    "openid-credential-offer://?credential_offer_uri=https%3A%2F%2Fissuer.example.com",
  offerQrUri:
    "openid-credential-offer://?credential_offer_uri=https%3A%2F%2Fissuer.example.com",
  credentialIssuer: "https://issuer.example.com/api/v1/openid4vci",
  issuanceMode: "InTime",
  txCodeRequired: true,
  createdAt: timestamp,
  updatedAt: timestamp,
  expiresAt: "2026-04-20T11:00:00.000Z",
  metadata: { demo: "tomorrow" },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createClient(): AuthboundClient {
  return new AuthboundClient({ apiKey, apiUrl });
}

function credentialDefinitionResponse(
  lifecycleStatus: "draft" | "published" | "archived" = "published",
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    object: "issuer.credential_definition",
    id: "employee_badge_v1",
    credentialDefinitionId: "employee_badge_v1",
    vct: "urn:vc:authbound:employee-badge:1.0",
    format: "dc+sd-jwt",
    title: "Employee Badge",
    claims: [],
    aliases: [],
    lifecycleStatus,
    ...overrides,
  };
}

const validCredentialDefinitionClaim = {
  name: "employee_id",
  path: ["employee_id"],
  mandatory: false,
  displayName: "Employee ID",
};

function metadataWithDepth(depth: number): Record<string, unknown> {
  let value: unknown = null;
  for (let level = depth; level > 1; level -= 1) {
    value = { value };
  }
  return value as Record<string, unknown>;
}

function metadataWithNodeCount(nodeCount: 1024 | 1025) {
  const leafCount = nodeCount - 9;
  return Object.fromEntries(
    Array.from({ length: 8 }, (_, index) => {
      const groupSize =
        Math.floor(leafCount / 8) + (index < leafCount % 8 ? 1 : 0);
      return [`group${index}`, Array.from({ length: groupSize }, () => null)];
    })
  );
}

describe("AuthboundClient issuer APIs", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(offerResponse))
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accepts API secret keys and rejects publishable keys", () => {
    expect(
      () =>
        new AuthboundClient({
          apiKey: `sk_test_${"x".repeat(32)}`,
          apiUrl: "https://api.authbound.test",
        })
    ).not.toThrow();
    expect(
      () =>
        new AuthboundClient({
          apiKey: `sk_live_${"x".repeat(32)}`,
          apiUrl: "https://api.authbound.test",
        })
    ).not.toThrow();
    expect(
      () =>
        new AuthboundClient({
          apiKey: `pk_test_${"x".repeat(32)}`,
          apiUrl: "https://api.authbound.test",
        })
    ).toThrow(/sk_test_|sk_live_/);
  });

  it("lists credential definitions with lifecycleStatus mapped to lifecycle_status", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: "list",
        data: [credentialDefinitionResponse("draft")],
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await createClient().issuer.credentialDefinitions.list({
      lifecycleStatus: "draft",
    });

    expect(result.data[0]?.credentialDefinitionId).toBe("employee_badge_v1");
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/v1/issuer/credential-definitions?lifecycle_status=draft`,
      expect.objectContaining({ method: "GET" })
    );
  });

  it("parses read-only mso_mdoc credential definitions", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        credentialDefinitionResponse("published", {
          id: "mobile_driving_license_v1",
          credentialDefinitionId: "mobile_driving_license_v1",
          format: "mso_mdoc",
          vct: "org.iso.18013.5.1.mDL",
          title: "Mobile Driving Licence",
        })
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await createClient().issuer.credentialDefinitions.get(
      "mobile_driving_license_v1"
    );

    expect(result.format).toBe("mso_mdoc");
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/v1/issuer/credential-definitions/mobile_driving_license_v1`,
      expect.objectContaining({ method: "GET" })
    );
  });

  it("sends explicit lifecycle intent for published and draft creation", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(credentialDefinitionResponse("published"), 201)
      )
      .mockResolvedValueOnce(
        jsonResponse(
          credentialDefinitionResponse("draft", {
            id: "employee_badge_v2",
            credentialDefinitionId: "employee_badge_v2",
            vct: "urn:vc:authbound:employee-badge:2.0",
            title: "Employee Badge v2",
          }),
          201
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient();
    await client.issuer.credentialDefinitions.create({
      credentialDefinitionId: "employee_badge_v1",
      vct: "urn:vc:authbound:employee-badge:1.0",
      format: "dc+sd-jwt",
      title: "Employee Badge",
      claims: [
        {
          path: ["employee_id"],
          displayName: "Employee ID",
        },
      ],
    });
    await client.issuer.credentialDefinitions.createDraft({
      credentialDefinitionId: "employee_badge_v2",
      vct: "urn:vc:authbound:employee-badge:2.0",
      format: "dc+sd-jwt",
      title: "Employee Badge v2",
    });

    const sentJsonBodies = fetchMock.mock.calls.map(([, request]) =>
      JSON.parse((request as RequestInit).body as string)
    );
    expect(sentJsonBodies).toEqual([
      expect.objectContaining({ lifecycleStatus: "published" }),
      expect.objectContaining({ lifecycleStatus: "draft" }),
    ]);
  });

  it("creates credential definitions with idempotency as a header", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(credentialDefinitionResponse("published"), 201)
    );
    vi.stubGlobal("fetch", fetchMock);

    await createClient().issuer.credentialDefinitions.create({
      credentialDefinitionId: "pension_credential_v1",
      vct: "urn:vc:authbound:pension:1.0",
      format: "dc+sd-jwt",
      title: "Pension Credential",
      claims: [],
      idempotencyKey: "idem_123",
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/v1/issuer/credential-definitions`,
      expect.objectContaining({ method: "POST" })
    );
    expect(request.headers).toMatchObject({
      "Content-Type": "application/json",
      "X-Authbound-Key": apiKey,
      "Idempotency-Key": "idem_123",
    });
    expect(JSON.parse(request.body as string)).toEqual({
      credentialDefinitionId: "pension_credential_v1",
      vct: "urn:vc:authbound:pension:1.0",
      format: "dc+sd-jwt",
      title: "Pension Credential",
      claims: [],
      lifecycleStatus: "published",
    });
  });

  it("publishes through the resource route with idempotency only in the header", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        credentialDefinitionResponse("published", {
          id: "employee_badge_v2",
          credentialDefinitionId: "employee_badge_v2",
          vct: "urn:vc:authbound:employee-badge:2.0",
        })
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await createClient().issuer.credentialDefinitions.publish(
      "employee_badge_v2",
      { idempotencyKey: "publish:employee_badge_v2:v1" }
    );

    const [url, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect({
      url,
      method: request.method,
      headers: request.headers,
    }).toMatchObject({
      url: `${apiUrl}/v1/issuer/credential-definitions/employee_badge_v2/publish`,
      method: "POST",
      headers: expect.objectContaining({
        "Idempotency-Key": "publish:employee_badge_v2:v1",
      }),
    });
    expect(request.body).toBeUndefined();
  });

  it.each([
    "lifecycleStatus",
    "vct",
    "aliases",
    "claims",
  ])("fails closed when a credential definition response omits %s", async (missingField) => {
    const response = credentialDefinitionResponse();
    delete response[missingField];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(response))
    );

    await expect(
      createClient().issuer.credentialDefinitions.get("employee_badge_v1")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
  });

  it("fails closed when credential-definition ID aliases disagree", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          credentialDefinitionResponse("published", {
            id: "cd_employee_badge_v1",
          })
        )
      )
    );

    await expect(
      createClient().issuer.credentialDefinitions.get("employee_badge_v1")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
  });

  it("drops fields a credential definition response adds later", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          credentialDefinitionResponse("published", {
            addedLater: true,
            claims: [{ ...validCredentialDefinitionClaim, addedLater: true }],
            rendering: {
              simple: { text_color: "#112233", addedLater: true },
              addedLater: true,
            },
          })
        )
      )
    );

    const definition =
      await createClient().issuer.credentialDefinitions.get(
        "employee_badge_v1"
      );

    expect(definition).not.toHaveProperty("addedLater");
    expect(definition.claims[0]).toEqual(validCredentialDefinitionClaim);
    expect(definition.rendering).toEqual({
      simple: { text_color: "#112233" },
    });
  });

  it.each([
    [
      "an empty claim path",
      { claims: [{ ...validCredentialDefinitionClaim, path: [] }] },
    ],
    [
      "an invalid rendering color",
      { rendering: { simple: { text_color: "navy" } } },
    ],
  ])("fails closed when a credential definition response contains %s", async (_, overrides) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(credentialDefinitionResponse("published", overrides))
      )
    );

    await expect(
      createClient().issuer.credentialDefinitions.get("employee_badge_v1")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
  });

  it.each([
    ["id length", { id: "x".repeat(257) }],
    [
      "credentialDefinitionId length",
      { credentialDefinitionId: "x".repeat(257) },
    ],
    ["vct length", { vct: "x".repeat(2049) }],
    ["title length", { title: "x".repeat(257) }],
    [
      "claim count",
      {
        claims: Array.from(
          { length: 257 },
          () => validCredentialDefinitionClaim
        ),
      },
    ],
    [
      "claim name length",
      {
        claims: [{ ...validCredentialDefinitionClaim, name: "x".repeat(257) }],
      },
    ],
    [
      "claim path count",
      {
        claims: [
          {
            ...validCredentialDefinitionClaim,
            path: Array.from({ length: 17 }, () => "segment"),
          },
        ],
      },
    ],
    [
      "claim path segment length",
      {
        claims: [
          { ...validCredentialDefinitionClaim, path: ["x".repeat(257)] },
        ],
      },
    ],
    [
      "claim display name length",
      {
        claims: [
          { ...validCredentialDefinitionClaim, displayName: "x".repeat(257) },
        ],
      },
    ],
    ["alias count", { aliases: Array.from({ length: 257 }, () => "alias") }],
    ["alias length", { aliases: ["x".repeat(2049)] }],
    ["PublicJson string length", { metadata: { value: "x".repeat(8 * 1024) } }],
    [
      "PublicJson array count",
      { metadata: { value: Array.from({ length: 129 }, () => null) } },
    ],
    [
      "PublicJson object property count",
      {
        metadata: {
          value: Object.fromEntries(
            Array.from({ length: 129 }, (_, index) => [`key${index}`, null])
          ),
        },
      },
    ],
  ])("fails closed when a credential definition response exceeds the %s bound", async (_, overrides) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(credentialDefinitionResponse("published", overrides))
      )
    );

    await expect(
      createClient().issuer.credentialDefinitions.get("employee_badge_v1")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
  });

  it("accepts PublicJson at depth 8, counting the top-level metadata object as level 1", async () => {
    const metadata = metadataWithDepth(8);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(credentialDefinitionResponse("published", { metadata }))
      )
    );

    await expect(
      createClient().issuer.credentialDefinitions.get("employee_badge_v1")
    ).resolves.toMatchObject({ metadata });
  });

  it("rejects PublicJson at depth 9, counting the top-level metadata object as level 1", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          credentialDefinitionResponse("published", {
            metadata: metadataWithDepth(9),
          })
        )
      )
    );

    await expect(
      createClient().issuer.credentialDefinitions.get("employee_badge_v1")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
  });

  it("accepts PublicJson with exactly 1,024 total nodes", async () => {
    const metadata = metadataWithNodeCount(1024);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(credentialDefinitionResponse("published", { metadata }))
      )
    );

    await expect(
      createClient().issuer.credentialDefinitions.get("employee_badge_v1")
    ).resolves.toMatchObject({ metadata });
  });

  it("rejects PublicJson with 1,025 total nodes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          credentialDefinitionResponse("published", {
            metadata: metadataWithNodeCount(1025),
          })
        )
      )
    );

    await expect(
      createClient().issuer.credentialDefinitions.get("employee_badge_v1")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
  });

  it("turns a stable 1,500-level PublicJson response into INVALID_RESPONSE", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          credentialDefinitionResponse("published", {
            metadata: metadataWithDepth(1500),
          })
        )
      )
    );

    await expect(
      createClient().issuer.credentialDefinitions.get("employee_badge_v1")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
  });

  it.each([
    "__proto__",
    "prototype",
    "constructor",
  ])("keeps nested metadata key %s as an own key without polluting prototypes", async (unsafeKey) => {
    const metadata = JSON.parse(`{"safe":{"${unsafeKey}":{"secret":"kept"}}}`);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(credentialDefinitionResponse("published", { metadata }))
      )
    );

    const result =
      await createClient().issuer.credentialDefinitions.get(
        "employee_badge_v1"
      );

    const safe = result.metadata?.safe as Record<string, unknown>;
    expect(Object.hasOwn(safe, unsafeKey)).toBe(true);
    expect(Object.getPrototypeOf(safe)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).secret).toBeUndefined();
  });

  it("rejects a wrong lifecycle response from archive", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(credentialDefinitionResponse("draft"))
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().issuer.credentialDefinitions.archive("employee_badge_v2")
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("sends only approved draft fields when updating", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        credentialDefinitionResponse("draft", {
          title: "Updated Employee Badge",
        })
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await createClient().issuer.credentialDefinitions.update(
      "employee_badge_v2",
      {
        title: "Updated Employee Badge",
        lifecycleStatus: "published",
        idempotencyKey: "not-allowed-on-update",
        arbitrary: "not-allowed",
      } as unknown as UpdateCredentialDefinitionOptions
    );

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).toEqual({
      title: "Updated Employee Badge",
    });
  });

  it("rejects update input containing only disallowed fields", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(credentialDefinitionResponse("draft"))
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().issuer.credentialDefinitions.update("employee_badge_v2", {
        lifecycleStatus: "draft",
        idempotencyKey: "not-allowed-on-update",
      } as unknown as UpdateCredentialDefinitionOptions)
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "VALIDATION_ERROR",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exposes exact lifecycle-specific option and return types", () => {
    const credentialDefinitions = createClient().issuer.credentialDefinitions;

    expectTypeOf(credentialDefinitions.create)
      .parameter(0)
      .toEqualTypeOf<
        | CreateCredentialDefinitionOptions
        | CreateCoreCredentialDefinitionOptions
      >();
    expectTypeOf(
      credentialDefinitions.create
    ).returns.resolves.toEqualTypeOf<PublishedCredentialDefinition>();
    expectTypeOf(credentialDefinitions.createDraft)
      .parameter(0)
      .toEqualTypeOf<CreateCredentialDefinitionDraftOptions>();
    expectTypeOf(
      credentialDefinitions.createDraft
    ).returns.resolves.toEqualTypeOf<DraftCredentialDefinition>();
    expectTypeOf(
      credentialDefinitions.publish
    ).returns.resolves.toEqualTypeOf<PublishedCredentialDefinition>();
    expectTypeOf(credentialDefinitions.update)
      .parameter(1)
      .toEqualTypeOf<UpdateCredentialDefinitionOptions>();
    expectTypeOf(
      credentialDefinitions.update
    ).returns.resolves.toEqualTypeOf<CredentialDefinition>();
    expectTypeOf(
      credentialDefinitions.archive
    ).returns.resolves.toEqualTypeOf<ArchivedCredentialDefinition>();
  });

  it("rejects unsupported mDoc credential definition authoring before sending a request", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(offerResponse));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().issuer.credentialDefinitions.create({
        credentialDefinitionId: "mobile_driving_license_v1",
        vct: "org.iso.18013.5.1.mDL",
        format: "mso_mdoc" as never,
        title: "Mobile Driving Licence",
        claims: [],
      })
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "VALIDATION_ERROR",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "haip://",
    "haip-vci://",
    "",
  ] as const)("rejects unsupported offer scheme %j before fetching", async (urlScheme) => {
    await expect(
      createClient().openId4Vc.issuance.createOffer({
        credentialDefinitionId: "pension_credential_v1",
        claims: {},
        idempotencyKey: "idem_123",
        // @ts-expect-error JavaScript callers can supply unsupported schemes.
        urlScheme,
      })
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends the definition ID with the supported offer scheme", async () => {
    const fetchMock = vi.fn(async (_url: string, _request: RequestInit) =>
      jsonResponse(offerResponse)
    );
    vi.stubGlobal("fetch", fetchMock);
    const options = {
      credentialDefinitionId: "pension_credential_v1",
      claims: {},
      issuanceMode: "InTime",
      urlScheme: "openid-credential-offer://",
      credentialValiditySeconds: 3600,
    } as const;

    const result = await createClient().openId4Vc.issuance.createOffer({
      ...options,
      idempotencyKey: "idem_123",
    });

    const request = fetchMock.mock.calls[0]?.[1];
    expect(JSON.parse(request?.body as string)).toEqual(options);
    expect(result.issuanceMode).toBe("InTime");
  });

  it.each([
    undefined,
    null,
    "",
    "  ",
    42,
  ])("requires a nonblank definition ID", async (credentialDefinitionId) => {
    await expect(
      createClient().openId4Vc.issuance.createOffer({
        // @ts-expect-error Untyped callers can omit or supply an invalid ID.
        credentialDefinitionId,
        claims: {},
        idempotencyKey: "idem_123",
      })
    ).rejects.toMatchObject({
      message: "credentialDefinitionId is required",
      name: "AuthboundClientError",
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { credentialDefinitionId: "pension_credential_v1" },
  ])("rejects the removed VCT option before fetching", async (identifier) => {
    await expect(
      createClient().openId4Vc.issuance.createOffer({
        ...identifier,
        // @ts-expect-error The public createOffer API no longer accepts vct.
        vct: "urn:vc:authbound:pension:1.0",
        claims: {},
        idempotencyKey: "idem_123",
      })
    ).rejects.toMatchObject({
      message: "createOffer no longer accepts vct. Use credentialDefinitionId.",
      name: "AuthboundClientError",
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  const invalidKeys: Pick<
    CreateOpenId4VcIssuanceOfferOptions,
    "idempotencyKey"
  >[] = [
    // @ts-expect-error Offer creation requires an idempotency key.
    {},
    { idempotencyKey: "" },
    { idempotencyKey: "  " },
    // @ts-expect-error A JavaScript caller may supply a numeric record ID.
    { idempotencyKey: 42 },
    // @ts-expect-error Object keys must be rejected before sending a request.
    { idempotencyKey: {} },
    // @ts-expect-error A key cannot be null.
    { idempotencyKey: null },
  ];

  it.each(
    invalidKeys
  )("requires a nonblank idempotency key before creating an offer", async (key) => {
    await expect(
      createClient().openId4Vc.issuance.createOffer({
        ...key,
        credentialDefinitionId: "pension_credential_v1",
        claims: {},
      })
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "VALIDATION_ERROR",
      statusCode: 400,
      message: "idempotencyKey is required",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("excludes the legacy HAIP scheme from createOffer options", () => {
    const options = {
      credentialDefinitionId: "pension_credential_v1",
      urlScheme: "haip://",
      claims: {},
      idempotencyKey: "idem_123",
    } as const;
    // @ts-expect-error Only the shared OpenID credential offer scheme is supported.
    expectTypeOf(options).toExtend<CreateOpenId4VcIssuanceOfferOptions>();
  });

  it("reads legacy hosted deferred issuances", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ ...offerResponse, issuanceMode: "Deferred" })
      )
    );

    await expect(
      createClient().openId4Vc.issuance.get("iss_123")
    ).resolves.toMatchObject({ issuanceMode: "Deferred" });
  });

  it("creates an OpenID4VC issuance offer and sends idempotency as a header", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(offerResponse));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createClient().openId4Vc.issuance.createOffer({
      credentialDefinitionId: "pension_credential_v1",
      claims: {
        Person: { given_name: "Sergio", family_name: "Jack" },
        Pension: { startDate: "2025-01-01" },
      },
      issuanceMode: "InTime",
      txCode: "123456",
      idempotencyKey: "idem_123",
    });

    expect(result.id).toBe("iss_123");

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/v1/openid4vc/issuance/offer`,
      expect.objectContaining({ method: "POST" })
    );
    expect(request.headers).toMatchObject({
      "Content-Type": "application/json",
      "X-Authbound-Key": apiKey,
      "Idempotency-Key": "idem_123",
    });
    expect(JSON.parse(request.body as string)).toEqual({
      credentialDefinitionId: "pension_credential_v1",
      claims: {
        Person: { given_name: "Sergio", family_name: "Jack" },
        Pension: { startDate: "2025-01-01" },
      },
      issuanceMode: "InTime",
      txCode: "123456",
    });
  });

  it.each([
    "pre_authorized_code",
    "authorization_code",
  ] as const)("sends OpenID4VC issuance grant type %s", async (grantType) => {
    const fetchMock = vi.fn(async () => jsonResponse(offerResponse));
    vi.stubGlobal("fetch", fetchMock);

    await createClient().openId4Vc.issuance.createOffer({
      idempotencyKey: "idem_123",
      credentialDefinitionId: "event-ticket-admission-v1",
      claims: { event_id: "event_123", ticket_id: "ticket_123" },
      grantType,
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(request.headers).toMatchObject({
      "Authbound-Contract-Revision": "v1.2026-11-28.1",
    });
    expect(JSON.parse(request.body as string)).toMatchObject({
      grantType,
    });
  });

  it("sends expectedSubject with an authorization_code offer", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(offerResponse));
    vi.stubGlobal("fetch", fetchMock);

    await createClient().openId4Vc.issuance.createOffer({
      idempotencyKey: "idem_123",
      credentialDefinitionId: "employee_badge_v1",
      claims: { employee_number: "E-1001" },
      grantType: "authorization_code",
      expectedSubject: "user-123",
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).toEqual({
      credentialDefinitionId: "employee_badge_v1",
      claims: { employee_number: "E-1001" },
      grantType: "authorization_code",
      expectedSubject: "user-123",
    });
  });

  it("omits expectedSubject from the request body when it is not set", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(offerResponse));
    vi.stubGlobal("fetch", fetchMock);

    await createClient().openId4Vc.issuance.createOffer({
      idempotencyKey: "idem_123",
      credentialDefinitionId: "employee_badge_v1",
      claims: { employee_number: "E-1001" },
      grantType: "authorization_code",
      expectedSubject: undefined,
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).not.toHaveProperty(
      "expectedSubject"
    );
  });

  it("sends walletAttestation and expectedWallet with a pre-authorized offer", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(offerResponse));
    vi.stubGlobal("fetch", fetchMock);

    await createClient().openId4Vc.issuance.createOffer({
      idempotencyKey: "idem_123",
      credentialDefinitionId: "employee_badge_v1",
      claims: { employee_number: "E-1001" },
      grantType: "pre_authorized_code",
      walletAttestation: "required",
      expectedWallet: {
        providerIssuer: "https://wallet.example.com",
        statusListUri: "https://wallet.example.com/status/1",
        statusListIndex: 42,
      },
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).toEqual({
      credentialDefinitionId: "employee_badge_v1",
      claims: { employee_number: "E-1001" },
      grantType: "pre_authorized_code",
      walletAttestation: "required",
      expectedWallet: {
        providerIssuer: "https://wallet.example.com",
        statusListUri: "https://wallet.example.com/status/1",
        statusListIndex: 42,
      },
    });
  });

  it.each([
    "user_mismatch",
    "code_added_later",
  ])("keeps failureCode %s on a failed issuance", async (failureCode) => {
    const failed = {
      ...offerResponse,
      status: "failed",
      failureCode,
      receipt: null,
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(failed))
        .mockResolvedValueOnce(jsonResponse({ object: "list", data: [failed] }))
    );

    const { issuance } = createClient().openId4Vc;

    expect(await issuance.get("iss_failed")).toMatchObject({
      status: "failed",
      failureCode,
      receipt: null,
    });
    expect((await issuance.list()).data[0]).toMatchObject({ failureCode });
  });

  it.each([
    { restriction: "no wallet attestation", walletAttestation: null },
    {
      restriction: "a wallet attestation",
      walletAttestation: {
        providerIssuer: "https://wallet.example.com",
        walletUnit: {
          statusListUri: "https://wallet.example.com/status/1",
          statusListIndex: 42,
        },
        keyAttestationSha256: "c".repeat(64),
      },
    },
  ])("keeps the receipt of a credential issued with $restriction", async ({
    walletAttestation,
  }) => {
    const receipt = {
      object: "issuance_receipt",
      credentialSha256: "a".repeat(64),
      holderJkt: "h".repeat(43),
      issuedAt: timestamp,
      validUntil: timestamp,
      credentialIssuer: "https://issuer.example.com",
      vct: "urn:example:employee-badge:1",
      credentialDefinitionId: "employee_badge_v1",
      credentialDefinitionVersion: 1,
      proofSha256: "b".repeat(64),
      walletAttestation,
    };
    const issued = {
      ...offerResponse,
      status: "credential_issued",
      failureCode: null,
      receipt,
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(issued))
        .mockResolvedValueOnce(jsonResponse({ object: "list", data: [issued] }))
    );

    const { issuance } = createClient().openId4Vc;

    expect((await issuance.get("iss_issued")).receipt).toEqual(receipt);
    expect((await issuance.list()).data[0]?.receipt).toEqual(receipt);
  });

  it.each([
    { credentialStatus: null, revokedAt: null },
    { credentialStatus: "valid" as const, revokedAt: null },
    { credentialStatus: "revoked" as const, revokedAt: timestamp },
  ])("parses nullable customer-controlled issuance status $credentialStatus", async ({
    credentialStatus,
    revokedAt,
  }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...offerResponse,
          credentialDefinitionId: "event-ticket-admission-v1",
          offerUri: null,
          offerQrUri: null,
          credentialStatus,
          revokedAt,
        })
      )
    );

    const result = await createClient().openId4Vc.issuance.get(
      "iss_customer_controlled"
    );

    expect(result).toMatchObject({
      offerUri: null,
      offerQrUri: null,
      credentialStatus,
      revokedAt,
    });
  });

  it("preserves hosted issuance responses without credential status, failure code or receipt", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(offerResponse))
    );

    const result = await createClient().openId4Vc.issuance.get("iss_hosted");

    expect(result.credentialStatus).toBeUndefined();
    expect(result.revokedAt).toBeUndefined();
    expect(result.failureCode).toBeUndefined();
    expect(result.receipt).toBeUndefined();
  });

  it("rejects invalid issuance credential status and omitted offer links", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ ...offerResponse, credentialStatus: "suspended" })
      )
      .mockResolvedValueOnce(
        jsonResponse({ ...offerResponse, offerUri: undefined })
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient();
    await expect(
      client.openId4Vc.issuance.get("iss_bad_status")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
    await expect(
      client.openId4Vc.issuance.get("iss_missing_offer")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
  });

  it("lists, gets, updates, and cancels issuance sessions with the public paths", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ object: "list", data: [offerResponse] })
      )
      .mockResolvedValueOnce(jsonResponse(offerResponse))
      .mockResolvedValueOnce(
        jsonResponse({ ...offerResponse, status: "ready_to_issue" })
      )
      .mockResolvedValueOnce(
        jsonResponse({ ...offerResponse, status: "canceled" })
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient();

    await client.openId4Vc.issuance.list({ limit: 10, cursor: "cur_123" });
    await client.openId4Vc.issuance.get("iss_123");
    await client.openId4Vc.issuance.update("iss_123", {
      claims: { Pension: { startDate: "2025-02-01" } },
    });
    await client.openId4Vc.issuance.cancel("iss_123");

    expect(
      fetchMock.mock.calls.map(([url, init]) => [
        url,
        (init as RequestInit).method,
      ])
    ).toEqual([
      [`${apiUrl}/v1/openid4vc/issuance?limit=10&cursor=cur_123`, "GET"],
      [`${apiUrl}/v1/openid4vc/issuance/iss_123`, "GET"],
      [`${apiUrl}/v1/openid4vc/issuance/iss_123`, "PATCH"],
      [`${apiUrl}/v1/openid4vc/issuance/iss_123/cancel`, "POST"],
    ]);
  });

  it("revokes an issuance through the encoded public path and parses the updated resource", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        ...offerResponse,
        status: "credential_issued",
        offerUri: null,
        offerQrUri: null,
        credentialStatus: "revoked",
        revokedAt: timestamp,
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await createClient().openId4Vc.issuance.revoke("iss_1/2");

    expect(result).toMatchObject({
      status: "credential_issued",
      credentialStatus: "revoked",
      revokedAt: timestamp,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/v1/openid4vc/issuance/iss_1%2F2/revoke`,
      expect.objectContaining({ method: "POST" })
    );
  });

  it("validates revoke IDs and preserves public error mapping", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          object: "error",
          code: "issuance_not_revocable",
          message: "Issuance request conflicts with the current state",
        },
        409
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().openId4Vc.issuance.revoke("")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      createClient().openId4Vc.issuance.revoke("iss_123")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "issuance_not_revocable",
      statusCode: 409,
    });
  });

  it("preserves unsupported issuance option errors and their public parameter", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "unsupported_issuance_option",
            message: "Issuance option is not supported",
            param: "issuance_mode",
          },
          400
        )
      )
    );

    await expect(
      createClient().openId4Vc.issuance.createOffer({
        idempotencyKey: "idem_123",
        credentialDefinitionId: "event-ticket-admission-v1",
        claims: { event_id: "event_123", ticket_id: "ticket_123" },
        // @ts-expect-error JavaScript callers can still send unsupported modes.
        issuanceMode: "Deferred",
      })
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "unsupported_issuance_option",
      statusCode: 400,
      param: "issuance_mode",
    });
  });

  it("fails closed when the API response does not match the public schema", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ object: "credential_issuance" }))
    );

    await expect(
      createClient().openId4Vc.issuance.createOffer({
        idempotencyKey: "idem_123",
        credentialDefinitionId: "pension_credential_v1",
        claims: { Pension: { startDate: "2025-01-01" } },
      })
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "INVALID_RESPONSE",
    });
  });

  it("converts public API errors to AuthboundClientError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "credential_definition_not_found",
            message: "Credential definition not found",
          },
          404
        )
      )
    );

    await expect(
      createClient().openId4Vc.issuance.get("missing")
    ).rejects.toMatchObject({
      name: "AuthboundClientError",
      code: "credential_definition_not_found",
      statusCode: 404,
    });
  });

  it("redacts OpenID4VCI offer material from API errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "bad_request",
            message:
              "Offer rejected for credential_offer_uri=https://issuer.example.com/offers/credential-offer.jwt?pre-authorized_code=pre_auth_secret&tx_code=123456",
            param:
              'credential_offer={"grants":{"urn:ietf:params:oauth:grant-type:pre-authorized_code":{"pre-authorized_code":"pre_auth_secret"}}}',
          },
          400
        )
      )
    );

    let thrown: unknown;
    try {
      await createClient().openId4Vc.issuance.createOffer({
        idempotencyKey: "idem_123",
        credentialDefinitionId: "pension_credential_v1",
        claims: { Pension: { startDate: "2025-01-01" } },
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AuthboundClientError);
    const serialized = JSON.stringify({
      message: (thrown as AuthboundClientError).message,
      details: (thrown as AuthboundClientError).details,
    });
    expect(serialized).not.toContain("credential-offer.jwt");
    expect(serialized).not.toContain("pre_auth_secret");
    expect(serialized).not.toContain("123456");
  });
});
