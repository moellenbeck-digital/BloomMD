import { isPlainHttpRequest, STRICT_TRANSPORT_SECURITY } from "@bloommd/core/transport-security";

function configuredOrigin(value: string | undefined) {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * The marketing CSP. `upgrade-insecure-requests` is left out for a request that provably came over
 * plain http (#894): on an http IP the browser would fetch every script over https, which fails.
 */
export function contentSecurityPolicy(plainHttp: boolean) {
  const connectSources = [
    "'self'",
    configuredOrigin(process.env.NEXT_PUBLIC_POSTHOG_HOST),
    configuredOrigin(process.env.NEXT_PUBLIC_SENTRY_DSN),
  ].filter(Boolean);

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    process.env.NODE_ENV === "production" && !plainHttp ? "upgrade-insecure-requests" : "",
  ].filter(Boolean).join("; ");
}

/**
 * Sets CSP and HSTS on a response of the proxy. Both are per request, because the protocol decides:
 * HSTS is ignored by browsers over http, and `upgrade-insecure-requests` breaks a plain-http IP.
 * In doubt (see `isPlainHttpRequest`) both stay set.
 */
export function applyTransportSecurityHeaders(response: Response, forwardedProto: string | null, requestProtocol: string) {
  const plainHttp = isPlainHttpRequest(forwardedProto, requestProtocol);
  response.headers.set("Content-Security-Policy", contentSecurityPolicy(plainHttp));
  if (!plainHttp) response.headers.set("Strict-Transport-Security", STRICT_TRANSPORT_SECURITY);
  return response;
}
