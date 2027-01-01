import {
  isSameOriginSessionRequest,
  type ProviderPreference,
  ProviderPreferenceSchema,
  type VerificationProviderOptions,
} from "@authbound/core";
import { z } from "zod";
import {
  BrowserVerificationResponseError,
  type BrowserVerificationSource,
  BrowserWalletUrlError,
  toBrowserVerificationResponse,
} from "./browser-verification";
import {
  AuthboundClient,
  AuthboundClientError,
  resolveApiUrl,
  type SignedVerificationResult,
} from "./client";
import {
  createSafeErrorResponse,
  logError,
  runAppCallback,
} from "./error-utils";
import { toVerifiedSessionFinalization } from "./session-finalization";
import type {
  AuthboundConfig,
  AuthboundVerificationContext,
  CreateVerificationResponse,
  IssuanceWebhookEvent,
  VerificationStatusResponse,
  WebhookEvent,
  WebhookEventType,
} from "./types";
import { parseWebhookEvent } from "./types";
import { verifyWebhookSignatureDetailed } from "./webhooks";

/**
 * The API client for framework handlers: `config.apiUrl`, else
 * `AUTHBOUND_API_URL`. Throws `MISSING_API_URL` when neither is set.
 */
export function createHandlerClient(
  config: Pick<AuthboundConfig, "apiKey" | "apiUrl" | "debug">
): AuthboundClient {
  return new AuthboundClient({
    apiKey: config.apiKey,
    apiUrl: resolveApiUrl(config.apiUrl),
    debug: config.debug,
  });
}

export type HandlerKernelRequest = {
  url: string;
  headers: {
    get(name: string): string | null;
  };
};

export type HandlerKernelConfig = Pick<
  AuthboundConfig,
  | "allowedOrigins"
  | "allowedPolicies"
  | "debug"
  | "trustProxy"
  | "unsafeSkipWebhookSignatureVerification"
  | "webhookSecret"
  | "webhookTolerance"
>;

export type HandlerKernelErrorBody = {
  error: string;
  code: string;
  details?: HandlerKernelValidationDetails;
  /** The API's request ID, when the API refused the request. */
  requestId?: string;
};

export type HandlerKernelValidationIssue = {
  path: string;
  message: string;
};

export type HandlerKernelValidationDetails = {
  issues: HandlerKernelValidationIssue[];
};

export type HandlerKernelResponse<TBody = unknown> = {
  status: number;
  body: TBody;
  cookies?: HandlerKernelCookieEffects;
};

export type HandlerKernelCookieEffects = {
  setPendingVerification?: {
    userRef: string;
    verificationId: string;
  };
  setVerification?: {
    userRef: string;
    verificationId: string;
    status: "VERIFIED";
    assuranceLevel: "SUBSTANTIAL";
    ageClaims?: Record<string, unknown>;
    policyId?: string;
  };
  clearPendingVerification?: boolean;
  clearVerification?: boolean;
};

type CreateVerificationClient = {
  verifications: {
    create(options: {
      policyId: string;
      customerUserRef?: string;
      metadata?: Record<string, unknown>;
      provider?: ProviderPreference;
      providerOptions?: VerificationProviderOptions;
      idempotencyKey?: string;
    }): Promise<BrowserVerificationSource>;
  };
};

type VerificationResultClient = {
  verifications: {
    getResult(verificationId: string): Promise<SignedVerificationResult>;
  };
};

const CreateVerificationRequestSchema = z.object({
  policyId: z.string().min(1),
  customerUserRef: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  provider: ProviderPreferenceSchema.optional(),
});

const FinalizeVerificationRequestSchema = z.object({
  verificationId: z.string().min(1),
  clientToken: z.string().min(1),
});

export function createHandlerKernelInvalidRequestBody(
  issues: HandlerKernelValidationIssue[]
): HandlerKernelErrorBody {
  return {
    error: `Invalid request: ${issues
      .map(({ path, message }) => `${path} ${message}`)
      .join("; ")}`,
    code: "INVALID_REQUEST",
    details: { issues },
  };
}

function getIssueValue(requestBody: unknown, path: PropertyKey[]): unknown {
  let value = requestBody;
  for (const segment of path) {
    if (typeof value !== "object" || value === null) {
      return value;
    }
    value = (value as Record<PropertyKey, unknown>)[segment];
  }
  return value;
}

function safeIssueMessage(
  issue: z.core.$ZodIssue,
  requestBody: unknown
): string {
  if (issue.code === "invalid_type") {
    if (getIssueValue(requestBody, issue.path) === undefined) {
      return "is required";
    }
    return `must be ${issue.expected === "object" ? "an" : "a"} ${issue.expected}`;
  }
  if (issue.code === "too_small" && issue.origin === "string") {
    return "must not be empty";
  }
  if (issue.code === "invalid_value") {
    return "has an unsupported value";
  }
  return "is invalid";
}

function invalidRequestResponse(
  error: z.ZodError,
  requestBody: unknown
): HandlerKernelResponse<HandlerKernelErrorBody> {
  const issues = error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join(".") : "request body",
    message: safeIssueMessage(issue, requestBody),
  }));
  return {
    status: 400,
    body: createHandlerKernelInvalidRequestBody(issues),
  };
}

export type CreateVerificationHandlerKernelOptions = {
  requestBody: unknown;
  config: HandlerKernelConfig;
  client: CreateVerificationClient;
  providerOptions?: VerificationProviderOptions;
  idempotencyKey?: string;
  getUserRef?: () => string | Promise<string>;
  onVerificationCreated?: (
    response: CreateVerificationResponse
  ) => void | Promise<void>;
};

export async function createVerificationHandlerKernel({
  requestBody,
  config,
  client,
  providerOptions,
  idempotencyKey,
  getUserRef,
  onVerificationCreated,
}: CreateVerificationHandlerKernelOptions): Promise<
  HandlerKernelResponse<CreateVerificationResponse | HandlerKernelErrorBody>
> {
  try {
    const body = CreateVerificationRequestSchema.parse(requestBody ?? {});
    const allowedPolicies = resolveAllowedPolicies(config);
    if (allowedPolicies === null) {
      return invalidAllowedPoliciesResponse();
    }
    if (allowedPolicies && !allowedPolicies.includes(body.policyId)) {
      return errorResponse(
        "Requested policy is not allowed",
        403,
        "POLICY_NOT_ALLOWED"
      );
    }

    const userRef =
      body.customerUserRef ?? (await runAppCallback("getUserRef", getUserRef));

    const result = await client.verifications.create({
      policyId: body.policyId,
      customerUserRef: userRef,
      metadata: body.metadata,
      provider: body.provider,
      ...(providerOptions ? { providerOptions } : {}),
      idempotencyKey,
    });

    const verificationResponse = toBrowserVerificationResponse(result);
    await runAppCallback(
      "onVerificationCreated",
      onVerificationCreated,
      verificationResponse
    );

    if (config.debug) {
      console.log(
        "[Authbound] Verification created:",
        verificationResponse.verificationId
      );
    }

    return {
      status: 200,
      body: verificationResponse,
      cookies: {
        setPendingVerification: {
          userRef: userRef ?? result.id,
          verificationId: verificationResponse.verificationId,
        },
      },
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return invalidRequestResponse(error, requestBody ?? {});
    }
    if (error instanceof BrowserWalletUrlError) {
      return errorResponse(error.message, 502, "BROWSER_WALLET_URL_MISSING");
    }
    if (error instanceof BrowserVerificationResponseError) {
      return errorResponse(error.message, 502, "INVALID_GATEWAY_RESPONSE");
    }
    if (error instanceof AuthboundClientError) {
      logError(error, "Verification creation", config.debug);
      return clientErrorResponse(error);
    }
    logError(error, "Verification creation", config.debug);
    const safeError = createSafeErrorResponse(error, 500, config.debug);
    return errorResponse(safeError.message, 500, safeError.code);
  }
}

export type FinalizeSessionHandlerKernelOptions = {
  request: HandlerKernelRequest;
  requestBody: unknown;
  pendingVerification: AuthboundVerificationContext | null;
  config: HandlerKernelConfig;
  client: VerificationResultClient;
  getUserRef?: () => string | Promise<string>;
};

export async function finalizeSessionHandlerKernel({
  request,
  requestBody,
  pendingVerification,
  config,
  client,
  getUserRef,
}: FinalizeSessionHandlerKernelOptions): Promise<
  HandlerKernelResponse<
    | {
        isVerified: true;
        verificationId: string;
        status: "verified";
      }
    | HandlerKernelErrorBody
  >
> {
  try {
    if (
      !isSameOriginSessionRequest(request, {
        allowedOrigins: config.allowedOrigins,
        trustProxy: config.trustProxy,
      })
    ) {
      return errorResponse(
        "Cross-origin session finalization is not allowed",
        403,
        "CROSS_ORIGIN_FORBIDDEN"
      );
    }

    const normalizedRequestBody = requestBody ?? {};
    const parsed = FinalizeVerificationRequestSchema.safeParse(
      normalizedRequestBody
    );
    if (!parsed.success) {
      return invalidRequestResponse(parsed.error, normalizedRequestBody);
    }

    const { verificationId } = parsed.data;
    if (
      !pendingVerification ||
      pendingVerification.status !== "PENDING" ||
      pendingVerification.verificationId !== verificationId
    ) {
      return errorResponse(
        "Verification finalization is not bound to this browser session",
        403,
        "VERIFICATION_BINDING_REQUIRED"
      );
    }

    const userRef = getUserRef
      ? await runAppCallback("getUserRef", getUserRef)
      : pendingVerification.userRef;
    if (userRef !== pendingVerification.userRef) {
      return errorResponse(
        "Verification finalization is not bound to the current user",
        403,
        "VERIFICATION_BINDING_REQUIRED"
      );
    }

    const allowedPolicies = resolveAllowedPolicies(config);
    if (allowedPolicies === null) {
      return invalidAllowedPoliciesResponse();
    }

    const result = await client.verifications.getResult(verificationId);
    const verifiedSession = toVerifiedSessionFinalization(result);
    if (!verifiedSession) {
      return errorResponse(
        "Verification is not verified",
        409,
        "VERIFICATION_NOT_VERIFIED"
      );
    }

    const { policyId } = verifiedSession;
    if (
      allowedPolicies &&
      !(policyId !== undefined && allowedPolicies.includes(policyId))
    ) {
      return errorResponse(
        "Verification policy is not allowed",
        403,
        "POLICY_NOT_ALLOWED"
      );
    }

    return {
      status: 200,
      body: {
        isVerified: true,
        verificationId,
        status: verifiedSession.status,
      },
      cookies: {
        setVerification: {
          userRef,
          verificationId,
          status: "VERIFIED",
          assuranceLevel: "SUBSTANTIAL",
          ageClaims: verifiedSession.ageClaims,
          ...(policyId !== undefined ? { policyId } : {}),
        },
        clearPendingVerification: true,
      },
    };
  } catch (error) {
    if (error instanceof AuthboundClientError) {
      logError(error, "Session finalization", config.debug);
      return clientErrorResponse(error);
    }
    logError(error, "Session finalization", config.debug);
    const safeError = createSafeErrorResponse(error, 500, config.debug);
    return errorResponse(safeError.message, 500, safeError.code);
  }
}

export type GetStatusHandlerKernelOptions = {
  config: HandlerKernelConfig;
  getVerification: () =>
    | AuthboundVerificationContext
    | null
    | Promise<AuthboundVerificationContext | null>;
};

export async function getStatusHandlerKernel({
  config,
  getVerification,
}: GetStatusHandlerKernelOptions): Promise<
  HandlerKernelResponse<VerificationStatusResponse | HandlerKernelErrorBody>
> {
  try {
    const verification = await getVerification();
    return {
      status: 200,
      body: {
        verification,
        isVerified: verification?.isVerified ?? false,
      },
    };
  } catch (error) {
    logError(error, "Status check", config.debug);
    const safeError = createSafeErrorResponse(error, 500, config.debug);
    return errorResponse(safeError.message, 500, safeError.code);
  }
}

export type SignOutHandlerKernelOptions = {
  config: HandlerKernelConfig;
};

export async function signOutHandlerKernel({
  config,
}: SignOutHandlerKernelOptions): Promise<
  HandlerKernelResponse<{ success: true } | HandlerKernelErrorBody>
> {
  try {
    if (config.debug) {
      console.log("[Authbound] Session cleared");
    }
    return {
      status: 200,
      body: { success: true },
      cookies: {
        clearVerification: true,
        clearPendingVerification: true,
      },
    };
  } catch (error) {
    logError(error, "Sign out", config.debug);
    const safeError = createSafeErrorResponse(error, 500, config.debug);
    return errorResponse(safeError.message, 500, safeError.code);
  }
}

export type ProcessWebhookHandlerKernelOptions = {
  rawBody: string | null;
  parsedBody?: unknown;
  signature?: string | null;
  config: HandlerKernelConfig;
  validateWebhookSignature?: (rawBody: string) => boolean | Promise<boolean>;
  onWebhook?: (event: WebhookEvent) => void | Promise<void>;
  onVerified?: (event: WebhookEvent) => void | Promise<void>;
  onFailed?: (event: WebhookEvent) => void | Promise<void>;
  onIssuanceFailed?: (event: IssuanceWebhookEvent) => void | Promise<void>;
};

export async function processWebhookHandlerKernel({
  rawBody,
  parsedBody,
  signature,
  config,
  validateWebhookSignature,
  onWebhook,
  onVerified,
  onFailed,
  onIssuanceFailed,
}: ProcessWebhookHandlerKernelOptions): Promise<
  HandlerKernelResponse<{ received: true } | HandlerKernelErrorBody>
> {
  try {
    if (rawBody === null) {
      if (
        validateWebhookSignature ||
        !config.unsafeSkipWebhookSignatureVerification
      ) {
        return errorResponse(
          "Raw request body is required for webhook verification",
          400,
          "RAW_BODY_REQUIRED"
        );
      }
    } else if (validateWebhookSignature) {
      const isValid = await runAppCallback(
        "validateWebhookSignature",
        validateWebhookSignature,
        rawBody
      );
      if (!isValid) {
        logError(
          new Error("Invalid webhook signature"),
          "Webhook",
          config.debug
        );
        return errorResponse("Invalid signature", 401, "INVALID_SIGNATURE");
      }
    } else if (!config.unsafeSkipWebhookSignatureVerification) {
      const webhookSecret = getWebhookSecret(config);
      if (!webhookSecret) {
        logError(
          new AuthboundClientError(
            "Webhook secret is required",
            "WEBHOOK_SECRET_MISSING",
            500
          ),
          "Webhook",
          config.debug
        );
        return errorResponse(
          "Webhook secret is required",
          500,
          "WEBHOOK_SECRET_MISSING"
        );
      }
      if (!signature) {
        return errorResponse(
          "Missing webhook signature",
          401,
          "INVALID_SIGNATURE"
        );
      }
      const verification = verifyWebhookSignatureDetailed({
        payload: rawBody,
        signature,
        secret: webhookSecret,
        tolerance: config.webhookTolerance,
      });
      if (!verification.valid) {
        return errorResponse(
          verification.error ?? "Invalid signature",
          401,
          "INVALID_SIGNATURE"
        );
      }
    }

    let eventBody: unknown;
    if (rawBody === null) {
      eventBody = parsedBody;
    } else {
      try {
        eventBody = JSON.parse(rawBody);
      } catch {
        return errorResponse("Invalid JSON payload", 400, "INVALID_PAYLOAD");
      }
    }

    const parsed = parseWebhookEvent(eventBody);
    if (parsed.kind === "invalid") {
      logError(
        new Error(`Invalid webhook event: ${parsed.error.message}`),
        "Webhook",
        config.debug
      );
      return errorResponse("Invalid webhook event", 400, "INVALID_PAYLOAD");
    }

    // An event type added to the API after this SDK version is acknowledged,
    // so the delivery does not fail, and reaches no callback, because every
    // callback's event type describes only known events.
    if (parsed.kind === "unknown") {
      if (config.debug) {
        console.log(
          "[Authbound] Webhook acknowledged: this SDK version does not know its event type"
        );
      }
      return {
        status: 200,
        body: { received: true },
      };
    }

    const event = parsed.event;
    // Verification callbacks keep their verification-only event type, so an
    // issuance event goes to its own callback and never reaches them.
    if (event.type === "issuance.failed") {
      await runAppCallback("onIssuanceFailed", onIssuanceFailed, event);
    } else {
      await runAppCallback("onWebhook", onWebhook, event);
      if (isVerifiedWebhook(event.type)) {
        await runAppCallback("onVerified", onVerified, event);
      }
      if (isFailedWebhook(event.type)) {
        await runAppCallback("onFailed", onFailed, event);
      }
    }

    if (config.debug) {
      console.log("[Authbound] Webhook processed:", {
        eventId: event.id,
        eventType: event.type,
        ...(event.type === "issuance.failed"
          ? { issuanceId: event.data.object.id }
          : { verificationId: event.data.object.id }),
        status: event.data.object.status,
      });
    }

    return {
      status: 200,
      body: { received: true },
    };
  } catch (error) {
    logError(error, "Webhook", config.debug);
    const safeError = createSafeErrorResponse(error, 500, config.debug);
    return errorResponse(safeError.message, 500, safeError.code);
  }
}

export function mapHandlerKernelException(
  error: unknown,
  context: string,
  config: HandlerKernelConfig
): HandlerKernelResponse<HandlerKernelErrorBody> {
  logError(error, context, config.debug);
  const safeError = createSafeErrorResponse(error, 500, config.debug);
  return errorResponse(safeError.message, 500, safeError.code);
}

/**
 * The IDs `allowedPolicies` names, `undefined` when it is unset, or `null`
 * when it names none: an empty setting is a configuration error, never "any
 * policy".
 */
function resolveAllowedPolicies(
  config: HandlerKernelConfig
): readonly string[] | undefined | null {
  const allowed = config.allowedPolicies;
  if (allowed === undefined) {
    return;
  }
  const ids = typeof allowed === "string" ? [allowed] : allowed;
  if (ids.length === 0 || ids.some((id) => id.length === 0)) {
    return null;
  }
  return ids;
}

function invalidAllowedPoliciesResponse(): HandlerKernelResponse<HandlerKernelErrorBody> {
  return errorResponse(
    "allowedPolicies must name at least one policy ID",
    500,
    "CONFIG_INVALID"
  );
}

/** The API's status for API errors; 502 when the API could not be reached. */
function clientErrorResponse(
  error: AuthboundClientError
): HandlerKernelResponse<HandlerKernelErrorBody> {
  const response = errorResponse(
    error.message,
    error.statusCode ?? (error.code === "NETWORK_ERROR" ? 502 : 500),
    error.code
  );
  if (error.requestId !== undefined) {
    response.body.requestId = error.requestId;
  }
  return response;
}

function errorResponse(
  message: string,
  status: number,
  code: string
): HandlerKernelResponse<HandlerKernelErrorBody> {
  return {
    status,
    body: {
      error: message,
      code,
    },
  };
}

function getWebhookSecret(config: HandlerKernelConfig): string | undefined {
  return config.webhookSecret ?? process.env.AUTHBOUND_WEBHOOK_SECRET;
}

function isVerifiedWebhook(type: WebhookEventType): boolean {
  return type === "verification.completed";
}

function isFailedWebhook(type: WebhookEventType): boolean {
  return (
    type === "verification.failed" ||
    type === "verification.canceled" ||
    type === "verification.expired"
  );
}
