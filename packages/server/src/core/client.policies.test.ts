import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthboundClient, type CreatePolicyOptions } from "./client";

const apiKey = `sk_test_${"x".repeat(32)}`;
const apiUrl = "https://api.example.com";

const policyResponse = {
  object: "policy",
  id: "pol_pension_a1b2c3d4_v1",
  name: "Pension policy",
  description: null,
  purpose: "Check pension eligibility",
  target_type: "credential_definition",
  attestation_type: null,
  credential_definition_id: "pension_credential_v1",
  vct: "urn:vc:authbound:pension:1.0",
  ecosystem: null,
  format: "dc+sd-jwt",
  requested_claims: ["Person.given_name", "Pension.startDate"],
  return_attrs: ["Pension.startDate"],
  status: "active",
  verification_config_id: "00000000-0000-4000-8000-000000000456",
  created_at: "2026-06-15T10:00:00.000Z",
  updated_at: "2026-06-15T10:00:00.000Z",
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

describe("AuthboundClient policies API", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(policyResponse))
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates policies with the v1 REST contract and idempotency header", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(policyResponse, 201));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createClient().policies.create({
      name: "Pension policy",
      purpose: "Check pension eligibility",
      requestedClaims: ["Person.given_name", "Pension.startDate"],
      credentialDefinitionId: "pension_credential_v1",
      idempotencyKey: "idem_123",
    });

    expect(result).toMatchObject({
      object: "policy",
      id: "pol_pension_a1b2c3d4_v1",
      credentialDefinitionId: "pension_credential_v1",
      requestedClaims: ["Person.given_name", "Pension.startDate"],
      returnAttrs: ["Pension.startDate"],
      verificationConfigId: "00000000-0000-4000-8000-000000000456",
    });
    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/v1/policies`,
      expect.objectContaining({ method: "POST" })
    );
    expect(request.headers).toMatchObject({
      "Content-Type": "application/json",
      "X-Authbound-Key": apiKey,
      "Idempotency-Key": "idem_123",
    });
    expect(JSON.parse(request.body as string)).toEqual({
      name: "Pension policy",
      purpose: "Check pension eligibility",
      requested_claims: ["Person.given_name", "Pension.startDate"],
      credential_definition_id: "pension_credential_v1",
    });
  });

  it("lists, gets, and archives policies", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ object: "list", data: [policyResponse] })
      )
      .mockResolvedValueOnce(jsonResponse(policyResponse))
      .mockResolvedValueOnce(
        jsonResponse({ ...policyResponse, status: "archived" })
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = createClient();
    const list = await client.policies.list();
    const policy = await client.policies.get("pol_pension_a1b2c3d4_v1");
    const archived = await client.policies.archive("pol_pension_a1b2c3d4_v1");

    expect(list.data).toHaveLength(1);
    expect(policy.id).toBe("pol_pension_a1b2c3d4_v1");
    expect(archived.status).toBe("archived");
    expect(
      fetchMock.mock.calls.map(([url, init]) => [
        url,
        (init as RequestInit).method,
      ])
    ).toEqual([
      [`${apiUrl}/v1/policies`, "GET"],
      [`${apiUrl}/v1/policies/pol_pension_a1b2c3d4_v1`, "GET"],
      [`${apiUrl}/v1/policies/pol_pension_a1b2c3d4_v1/archive`, "POST"],
    ]);
  });

  it("creates a policy with a wallet profile, URI scheme and trust source", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          ...policyResponse,
          profile: "it_wallet",
          authorization_request_scheme: "haip-vp",
        },
        201
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const policy = await createClient().policies.create({
      name: "Italian driving licence",
      requestedClaims: ["driving_privileges"],
      attestationType: "mdl",
      ecosystem: "it_wallet",
      format: "dc+sd-jwt",
      profile: "it_wallet",
      authorizationRequestScheme: "haip-vp",
      trustSourceId: "prj_1_trust_1",
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).toEqual({
      name: "Italian driving licence",
      requested_claims: ["driving_privileges"],
      attestation_type: "mdl",
      ecosystem: "it_wallet",
      format: "dc+sd-jwt",
      profile: "it_wallet",
      authorization_request_scheme: "haip-vp",
      trust_source_id: "prj_1_trust_1",
    });
    expect(policy).toMatchObject({
      profile: "it_wallet",
      authorizationRequestScheme: "haip-vp",
    });
  });

  it("keeps the profile when reading policies, with or without one", async () => {
    const avpPolicy = {
      ...policyResponse,
      profile: "avp",
      authorization_request_scheme: "av",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          object: "list",
          data: [
            avpPolicy,
            { ...policyResponse, profile: "profile_added_later" },
            policyResponse,
          ],
        })
      )
      .mockResolvedValueOnce(jsonResponse(avpPolicy));
    vi.stubGlobal("fetch", fetchMock);

    const { policies } = createClient();
    const list = await policies.list();

    expect(list.data.map((policy) => policy.profile)).toEqual([
      "avp",
      "profile_added_later",
      undefined,
    ]);
    expect(await policies.get("pol_age")).toMatchObject({
      profile: "avp",
      authorizationRequestScheme: "av",
    });
  });

  it("reports why the API refused a profile", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "validation_error",
            message: "The profile is not enabled for this project",
            param: "profile",
            detail: "profile_not_enabled",
          },
          400
        )
      )
    );

    await expect(
      createClient().policies.create({
        name: "Italian identity",
        requestedClaims: ["tax_id_code"],
        vct: "urn:it-wallet:eid:1",
        profile: "it_wallet",
      })
    ).rejects.toMatchObject({
      code: "validation_error",
      statusCode: 400,
      param: "profile",
      detail: "profile_not_enabled",
    });
  });

  it("ignores an error detail that is not a reason code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            object: "error",
            code: "validation_error",
            message: "Invalid request",
            detail: "Free text about client_token=secret",
          },
          400
        )
      )
    );

    const error = await createClient()
      .policies.list()
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: "validation_error" });
    expect(error).not.toHaveProperty("detail", expect.anything());
  });

  it("lists wallet profiles with their status", async () => {
    const statuses = [
      "available",
      "not_on_installation",
      "not_enabled_for_project",
    ];
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        object: "list",
        data: ["haip", "diip", "it_wallet"].map((id, index) => ({
          object: "wallet_profile",
          id,
          status: statuses[index],
          formats: ["dc+sd-jwt"],
          authorization_request_schemes: ["openid4vp"],
        })),
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const profiles = await createClient().walletProfiles.list();

    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/v1/wallet-profiles`,
      expect.objectContaining({ method: "GET" })
    );
    expect(profiles.data.map(({ id, status }) => [id, status])).toEqual([
      ["haip", "available"],
      ["diip", "not_on_installation"],
      ["it_wallet", "not_enabled_for_project"],
    ]);
    expect(profiles.data[0]).toEqual({
      object: "wallet_profile",
      id: "haip",
      status: "available",
      formats: ["dc+sd-jwt"],
      authorizationRequestSchemes: ["openid4vp"],
    });
  });

  it("requires exactly one policy target before sending create requests", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(policyResponse));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().policies.create({
        name: "Ambiguous",
        requestedClaims: ["age_over_18"],
        attestationType: "pid",
        credentialDefinitionId: "pid_v1",
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects legacy returnAttrs input with an actionable error", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(policyResponse));
    vi.stubGlobal("fetch", fetchMock);

    const staleOptions = {
      name: "Pension policy",
      requestedClaims: ["Person.given_name"],
      returnAttrs: [],
      credentialDefinitionId: "pension_credential_v1",
    };

    await expect(
      createClient().policies.create(staleOptions)
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: expect.stringContaining("returnAttrs is no longer accepted"),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends claim objects with typed values", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(policyResponse, 201));
    vi.stubGlobal("fetch", fetchMock);

    await createClient().policies.create({
      name: "Age gate",
      requestedClaims: [{ claim: "age_over_18", values: [true] }],
      attestationType: "pid",
      ecosystem: "authbound",
      format: "dc+sd-jwt",
    });

    const [, request] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(request.body as string)).toEqual({
      name: "Age gate",
      requested_claims: [{ claim: "age_over_18", values: [true] }],
      attestation_type: "pid",
      ecosystem: "authbound",
      format: "dc+sd-jwt",
    });
  });

  it("rejects non-SD-JWT formats for custom credential policies", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(policyResponse));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createClient().policies.create({
        name: "Custom mdoc",
        requestedClaims: ["Document.number"],
        vct: "urn:vc:authbound:custom:1.0",
        format: "mso_mdoc",
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(
    [
      null,
      [],
      [""],
      ["   "],
      ["x".repeat(257)],
      Array.from({ length: 257 }, (_, i) => `field${i}`),
      [null],
      [{}],
      [{ claim: "x", values: [] }],
      [{ claim: "x", values: new Array(101).fill(true) }],
      ...[
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        1.5,
        Number.MAX_SAFE_INTEGER + 1,
        null,
        undefined,
        {},
        [],
        1n,
        new Date(),
        "x".repeat(2049),
      ].map((value) => [{ claim: "x", values: [value] }]),
      ["birthdate", "birth_date"],
      ["x", { claim: " x " }],
      [{ claim: "age_over_18", values: [true, false] }],
      [{ claim: "ticket_valid", values: [false] }],
    ].map((requestedClaims) => ({ requestedClaims }))
  )("rejects malformed or ambiguous requestedClaims before HTTP, case %#", async ({
    requestedClaims,
  }) => {
    const options = {
      name: "Example",
      vct: "urn:example:custom",
      requestedClaims,
    } as unknown as CreatePolicyOptions;
    await expect(createClient().policies.create(options)).rejects.toMatchObject(
      { code: "VALIDATION_ERROR", statusCode: 400 }
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves primitive values and strips unsupported object keys like the API", async () => {
    const options = {
      name: "Example",
      vct: "urn:example:custom",
      requestedClaims: [
        {
          claim: "custom",
          values: ["", " FI ", true, false, 0, Number.MAX_SAFE_INTEGER],
          ignored: "unused",
        },
      ],
    };
    await createClient().policies.create(options);
    const request = vi.mocked(fetch).mock.calls[0]?.[1];
    expect(JSON.parse(request?.body as string).requested_claims).toEqual([
      {
        claim: "custom",
        values: ["", " FI ", true, false, 0, Number.MAX_SAFE_INTEGER],
      },
    ]);
  });
});
