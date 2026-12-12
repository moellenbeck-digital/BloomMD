/**
 * Transport-security headers that only make sense over https (#894).
 *
 * `Strict-Transport-Security` is ignored by browsers over http, and `upgrade-insecure-requests` makes
 * the browser fetch every sub-resource over https, which fails on a plain-http IP such as
 * `http://10.0.0.5:3000` (nothing listens for TLS there). Both headers are therefore left out when,
 * and only when, the request provably arrived over http. In doubt they stay set.
 */

export const STRICT_TRANSPORT_SECURITY = "max-age=63072000; includeSubDomains; preload";

/**
 * True only if the request provably arrived over plain http:
 * - `x-forwarded-proto` is present and every entry of it is `http`, or
 * - the header is absent (null/undefined) and the protocol of the request URL is `http:`.
 * A present header with any other value (https, empty, unknown, mixed list) never counts as http.
 */
export function isPlainHttpRequest(forwardedProto: string | null | undefined, requestProtocol: string): boolean {
  if (forwardedProto === null || forwardedProto === undefined) return requestProtocol.trim().toLowerCase() === "http:";
  const entries = forwardedProto.split(",").map((entry) => entry.trim().toLowerCase());
  return entries.every((entry) => entry === "http");
}
