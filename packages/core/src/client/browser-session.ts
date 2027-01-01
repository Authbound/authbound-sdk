/**
 * Reads the verified session that the app's server keeps for this browser.
 */

import { z } from "zod";
import { isVerificationId, type VerificationId } from "../types/branded";

const BrowserSessionSchema = z.object({
  verificationId: z
    .string()
    .refine(isVerificationId)
    .transform((id) => id as VerificationId),
  policyId: z.string().optional(),
  userRef: z.string().optional(),
});

export type BrowserSession = z.infer<typeof BrowserSessionSchema>;

const StatusAnswerSchema = z.object({
  isVerified: z.literal(true),
  verification: BrowserSessionSchema,
});

/** The page waits for this answer, so a slow one counts as no session. */
const TIME_LIMIT_MS = 5000;

/**
 * Ask the status route, which the Authbound handlers serve beside the session
 * route. Any other answer than a verified session is `null`.
 */
export async function readBrowserSession(
  sessionEndpoint: string
): Promise<BrowserSession | null> {
  if (!sessionEndpoint.endsWith("/session")) {
    return null;
  }
  try {
    const response = await fetch(
      sessionEndpoint.replace(/session$/, "status"),
      { cache: "no-store", signal: AbortSignal.timeout(TIME_LIMIT_MS) }
    );
    return StatusAnswerSchema.parse(await response.json()).verification;
  } catch {
    return null;
  }
}

const RESUMED_KEY = "authbound:resumed";

/**
 * A page that moves on when the person is verified can be sent straight back,
 * for example by a route that also needs a minimum age. Without a limit, the
 * two would send the person back and forth for ever.
 */
export function mayResumeSession(verificationId: string): boolean {
  try {
    const now = Date.now();
    const stored = JSON.parse(sessionStorage.getItem(RESUMED_KEY) ?? "[]");
    const recent = (stored as [string, number][]).filter(
      ([id, at]) => id === verificationId && now - at < 30_000
    );
    if (recent.length >= 3) {
      return false;
    }
    sessionStorage.setItem(
      RESUMED_KEY,
      JSON.stringify([...recent, [verificationId, now]])
    );
    return true;
  } catch {
    return false;
  }
}
