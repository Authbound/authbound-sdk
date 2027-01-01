import { AuthboundClientError } from "@authbound/server";

// No vct: Authbound gives the definition one under the project's issuer URL.
function employeeCredentialDefinitionPayload(credentialDefinitionId) {
  return {
    credentialDefinitionId,
    display: [{ locale: "en", name: "Employee Badge" }],
    claims: [
      {
        path: ["Employee", "given_name"],
        mandatory: true,
        display: [{ locale: "en", name: "Given name" }],
      },
      {
        path: ["Employee", "family_name"],
        mandatory: true,
        display: [{ locale: "en", name: "Family name" }],
      },
      {
        path: ["Employee", "employee_number"],
        mandatory: true,
        display: [{ locale: "en", name: "Employee number" }],
      },
      {
        path: ["Employee", "department"],
        mandatory: true,
        display: [{ locale: "en", name: "Department" }],
      },
    ],
    metadata: {
      example: "issuer-agent-basic",
    },
  };
}

export async function ensureEmployeeCredentialDefinition(
  authboundClient,
  credentialDefinitionId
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
    if (
      !(error instanceof AuthboundClientError) ||
      error.code !== "credential_definition_not_found"
    ) {
      throw error;
    }
  }

  // Creating a definition with display publishes it.
  return authboundClient.issuer.credentialDefinitions.create(
    employeeCredentialDefinitionPayload(credentialDefinitionId)
  );
}
