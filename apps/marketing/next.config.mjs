import { withSentryConfig } from "@sentry/nextjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** @type {import("next").NextConfig} */
const nextConfig = {
  outputFileTracingRoot: join(__dirname, "../.."),
  transpilePackages: ["@bloommd/core", "@bloommd/ui", "@bloommd/ink"],
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
  // Next streams generateMetadata output into <body> for every user agent outside its built-in
  // HTML-limited bot list (e.g. browsers, Googlebot, GPTBot, ClaudeBot). Crawlers that read only the
  // raw HTML head then miss title, canonical and hreflang. Blocking metadata for all agents keeps
  // them in <head>; the marketing pages resolve metadata from local files, so the delay is small.
  htmlLimitedBots: /.*/,
  async headers() {
    // Content-Security-Policy and Strict-Transport-Security are set per request in src/proxy.ts
    // (src/lib/security-headers.ts), because the protocol of the request decides (#894).
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), browsing-topics=()" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store, max-age=0" }],
      },
    ];
  },
};

const shouldUploadSentrySourceMaps = Boolean(process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT);

export default shouldUploadSentrySourceMaps
  ? withSentryConfig(nextConfig, {
      authToken: process.env.SENTRY_AUTH_TOKEN,
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      silent: !process.env.CI,
      widenClientFileUpload: true,
      sourcemaps: {
        // Uploading source maps means generating them, which would otherwise leave them served
        // next to the bundles. Deleting after upload keeps the readable source in Sentry, where
        // access is controlled, and off the public origin.
        deleteSourcemapsAfterUpload: true,
      },
    })
  : nextConfig;
