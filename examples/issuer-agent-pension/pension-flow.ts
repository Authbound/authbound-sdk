import type {
  AuthboundClient,
  CreateCoreCredentialDefinitionOptions,
} from "@authbound/server";
import { AuthboundClientError } from "@authbound/server";
import type { PensionCredentialFixture } from "./utils.ts";

// No vct: Authbound gives the definition one under the project's issuer URL.
// The fixtures hold birth_date, startDate and endDate as calendar dates and
// provisional as a boolean, so the claims are typed to match.
function pensionCredentialDefinitionPayload(
  credentialDefinitionId: string
): CreateCoreCredentialDefinitionOptions {
  return {
    credentialDefinitionId,
    display: [
      { locale: "en", name: "Pension Credential" },
      { locale: "fi", name: "Eläkeläistodiste" },
    ],
    claims: [
      {
        path: ["Person", "given_name"],
        type: "string",
        mandatory: true,
        display: [
          { locale: "en", name: "Given name" },
          { locale: "fi", name: "Etunimi" },
        ],
      },
      {
        path: ["Person", "family_name"],
        type: "string",
        mandatory: true,
        display: [
          { locale: "en", name: "Family name" },
          { locale: "fi", name: "Sukunimi" },
        ],
      },
      {
        path: ["Person", "birth_date"],
        type: "date",
        mandatory: true,
        display: [
          { locale: "en", name: "Birth date" },
          { locale: "fi", name: "Syntymäaika" },
        ],
      },
      {
        path: ["Person", "personal_administrative_number"],
        type: "string",
        mandatory: true,
        display: [
          { locale: "en", name: "Person identifier" },
          { locale: "fi", name: "Henkilötunnus" },
        ],
      },
      {
        path: ["Pension", "typeCode"],
        type: "string",
        mandatory: true,
        display: [
          { locale: "en", name: "Type code" },
          { locale: "fi", name: "Eläkkeen koodi" },
        ],
      },
      {
        path: ["Pension", "typeName"],
        type: "string",
        mandatory: true,
        display: [
          { locale: "en", name: "Type" },
          { locale: "fi", name: "Eläkelaji" },
        ],
      },
      {
        path: ["Pension", "startDate"],
        type: "date",
        mandatory: true,
        display: [
          { locale: "en", name: "Start date" },
          { locale: "fi", name: "Alkamispäivä" },
        ],
      },
      {
        path: ["Pension", "endDate"],
        type: "date",
        mandatory: false,
        display: [
          { locale: "en", name: "End date" },
          { locale: "fi", name: "Päättymispäivä" },
        ],
      },
      {
        path: ["Pension", "provisional"],
        type: "boolean",
        mandatory: false,
        display: [
          { locale: "en", name: "Provisional" },
          { locale: "fi", name: "Väliaikainen" },
        ],
      },
    ],
  };
}

// The credential definition declares which pension claims Authbound may put in
// wallet offers. The get-or-create wrapper is demo setup convenience; real
// services usually create definitions during onboarding/deployment and issue
// credentials against the stored definition ID.
function isCredentialDefinitionNotFound(error: unknown): boolean {
  return (
    error instanceof AuthboundClientError &&
    error.code === "credential_definition_not_found"
  );
}

export async function createPensionCredentialDefinition(
  authboundClient: AuthboundClient,
  credentialDefinitionId: string
) {
  try {
    const definition = await authboundClient.issuer.credentialDefinitions.get(
      credentialDefinitionId
    );
    if (definition.lifecycleStatus === "published") {
      return definition;
    }
    if (definition.lifecycleStatus === "archived") {
      throw new Error(
        "Credential definition is archived. Create a new credential definition version."
      );
    }
    throw new Error(
      "Credential definition lifecycle status is missing or unsupported. Use compatible SDK and API versions before issuing credentials."
    );
  } catch (error) {
    if (!isCredentialDefinitionNotFound(error)) {
      throw error;
    }
    // Creating a definition with display publishes it.
    return authboundClient.issuer.credentialDefinitions.create(
      pensionCredentialDefinitionPayload(credentialDefinitionId)
    );
  }
}

// The offer payload is just the credential claims. Fixture metadata such as
// JSON-LD context, language tags, and fixture ID stays local to the example.
export function pensionCredentialClaims(
  record: PensionCredentialFixture
): Record<string, unknown> {
  const { Person, Pension } = record.credentialSubject;

  return {
    Person: {
      given_name: Person.given_name,
      family_name: Person.family_name,
      birth_date: Person.birth_date,
      personal_administrative_number: Person.personal_administrative_number,
    },
    Pension: {
      typeCode: Pension.typeCode,
      typeName: Pension.typeName,
      startDate: Pension.startDate,
      ...(Pension.endDate ? { endDate: Pension.endDate } : {}),
      ...(Pension.provisional !== undefined
        ? { provisional: Pension.provisional }
        : {}),
    },
  };
}

export async function createPensionCredentialOffer(
  authboundClient: AuthboundClient,
  options: {
    credentialDefinitionId: string;
    credential: PensionCredentialFixture;
  }
) {
  const definition = await createPensionCredentialDefinition(
    authboundClient,
    options.credentialDefinitionId
  );

  // InTime issuance supplies the credential data when the wallet offer is made.
  return authboundClient.openId4Vc.issuance.createOffer({
    idempotencyKey: crypto.randomUUID(),
    credentialDefinitionId: definition.credentialDefinitionId,
    claims: pensionCredentialClaims(options.credential),
    issuanceMode: "InTime",
  });
}

// The verifier asks an EUDI wallet for a credential matching a policy already
// configured in Authbound.
export async function createPensionVerificationRequest(
  authboundClient: AuthboundClient,
  options: {
    policyId: string;
  }
) {
  return authboundClient.verifications.create({
    policyId: options.policyId,
    provider: "eudi",
  });
}

// The SDK sends status polling without the secret key. Authbound authorizes the
// request with the short-lived client token and the publishable key instead.
export async function getPensionVerificationStatus(
  authboundClient: AuthboundClient,
  options: {
    verificationId: string;
    clientToken: string;
    publishableKey: string;
  }
) {
  return authboundClient.verifications.getStatus(options.verificationId, {
    clientToken: options.clientToken,
    publishableKey: options.publishableKey,
  });
}

// Fetching the signed result is a server-side secret-key operation. The demo
// route only calls this after status polling has observed a verified session.
export async function getPensionVerificationResult(
  authboundClient: AuthboundClient,
  options: {
    verificationId: string;
  }
) {
  return authboundClient.verifications.getResult(options.verificationId);
}
