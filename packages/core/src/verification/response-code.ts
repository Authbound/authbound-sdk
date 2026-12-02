/**
 * Read the `response_code` a wallet appends to the URL fragment when it returns the user to the
 * browser that started a `same_device` verification (OpenID4VP 1.0 section 8.2). Pass
 * `window.location.hash` or any fragment string; the leading `#` is optional.
 *
 * @returns The code, or `null` when the fragment carries none.
 */
export function readResponseCodeFromFragment(fragment: string): string | null {
  const params = new URLSearchParams(
    fragment.startsWith("#") ? fragment.slice(1) : fragment
  );
  const responseCode = params.get("response_code");
  return responseCode ? responseCode : null;
}
