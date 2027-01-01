/**
 * The cookies that bind a started verification to the browser. Each
 * verification has its own, so a second tab does not disturb the first.
 */

/** More open tabs than a person uses, in under 3 KB of cookies. */
const MAX_PENDING_COOKIES = 5;

export function pendingCookieName(
  cookieName: string,
  verificationId: string
): string {
  return `${cookieName}_pending_${verificationId}`;
}

/** The one cookie that earlier SDK versions set for the whole browser. */
function sharedPendingCookieName(cookieName: string): string {
  return `${cookieName}_pending`;
}

/** The pending cookie of the verification that a session request names. */
export function findPendingCookie(
  cookieName: string,
  requestBody: unknown,
  readCookie: (name: string) => string | undefined
): string | undefined {
  const verificationId = (requestBody as { verificationId?: unknown } | null)
    ?.verificationId;
  return (
    (typeof verificationId === "string"
      ? readCookie(pendingCookieName(cookieName, verificationId))
      : undefined) ?? readCookie(sharedPendingCookieName(cookieName))
  );
}

/** The part of an answer's cookie changes that concerns pending cookies. */
export interface PendingCookieEffects {
  setPendingVerification?: { verificationId: string };
  setVerification?: { verificationId: string };
  clearPendingVerification?: boolean;
}

/**
 * The pending cookies that an answer removes from the browser: the oldest when
 * a new verification starts, its own when one is finished, all on sign-out.
 */
export function pendingCookiesToClear(
  cookieName: string,
  cookieHeader: string | null | undefined,
  effects: PendingCookieEffects
): string[] {
  const shared = sharedPendingCookieName(cookieName);
  const open = (cookieHeader ?? "")
    .split(";")
    .map((cookie) => cookie.split("=")[0]?.trim() ?? "")
    .filter((name) => name === shared || name.startsWith(`${shared}_`));

  if (effects.setPendingVerification) {
    // Browsers send the oldest cookie first.
    return open.slice(0, Math.max(0, open.length + 1 - MAX_PENDING_COOKIES));
  }
  if (!effects.clearPendingVerification) {
    return [];
  }
  if (!effects.setVerification) {
    return open;
  }
  const finished = pendingCookieName(
    cookieName,
    effects.setVerification.verificationId
  );
  return [open.includes(finished) ? finished : shared];
}
