import { expect, test } from "@playwright/test";

/**
 * @t894 Marketing: CSP und HSTS bei Aufruf über http auf einer IP-Adresse.
 *
 * Der Proxy (`src/proxy.ts`) lässt HSTS und `upgrade-insecure-requests` weg, wenn die Anfrage nachweislich
 * über http kam; über https (oder mit `x-forwarded-proto: https`) bleiben beide gesetzt.
 *
 * Der Fall „echte http-IP“ braucht `PLAYWRIGHT_BASE_URL=http://<IP, nicht localhost>:<Port>` auf einen
 * Produktionsbuild und läuft ohne Browser-Flag `--unsafely-treat-insecure-origin-as-secure` (der Test setzt
 * `launchOptions.args` zurück, auch wenn die Config das Flag setzt). Ohne solche URL wird dieser Fall mit
 * Begründung übersprungen; die Fälle mit `x-forwarded-proto` laufen gegen jede Adresse.
 */

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;
const HSTS = "max-age=63072000; includeSubDomains; preload";

/** Test system: nginx sidecar `csp-proxy` drops the directive on purpose. Set `PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY=<reason>`; only that assertion is skipped. */
const CSP_REWRITTEN_BY_PROXY = process.env.PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY?.trim();

test.use({ launchOptions: { args: [] } });

function isHttpIp(url: string) {
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const loopback = host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./.test(host);
  return parsed.protocol === "http:" && !loopback;
}

/** Quotes (`'self'`) are dropped so the directives read `default-src self`. */
function directives(csp: string) {
  return csp.split(";").map((part) => part.trim().replace(/'/g, "")).filter(Boolean);
}

test.describe("Marketing: CSP und HSTS nach Protokoll @t894", () => {
  test("über http auf einer IP: weder HSTS noch upgrade-insecure-requests, Skripte laden, kein sicherer Kontext", async ({ page }) => {
    test.skip(!isHttpIp(BASE_URL), "braucht PLAYWRIGHT_BASE_URL=http://<IP, nicht localhost>:<Port> auf einen Produktionsbuild");
    const failures: string[] = [];
    page.on("requestfailed", (failed) => failures.push(`${failed.url()} ${failed.failure()?.errorText ?? ""}`));
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    const response = await page.goto("/en");
    const headers = response?.headers() ?? {};
    expect(headers["strict-transport-security"]).toBeUndefined();
    const csp = directives(headers["content-security-policy"] ?? "");
    expect(csp.length).toBeGreaterThan(0);
    expect(csp).not.toContain("upgrade-insecure-requests");
    for (const directive of ["default-src self", "frame-ancestors none", "object-src none", "base-uri self", "form-action self", "manifest-src self"]) {
      expect(csp).toContain(directive);
    }
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(headers["permissions-policy"]).toBeTruthy();

    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);

    // Skripte laden: die isolierte Demo zeichnet ihre Karte nur mit Client-JavaScript.
    await page.goto("/demo?lang=en");
    await expect(page.locator("#mindmap-canvas")).toBeVisible();

    expect(failures.filter((entry) => /_next\//.test(entry))).toEqual([]);
    expect(errors.filter((message) => /ERR_SSL_PROTOCOL_ERROR|upgrade-insecure|Content Security Policy/i.test(message))).toEqual([]);
  });

  test("mit x-forwarded-proto: https bleiben HSTS und upgrade-insecure-requests gesetzt", async ({ request }) => {
    const response = await request.get("/en", { headers: { "x-forwarded-proto": "https" } });
    expect(response.status()).toBe(200);
    expect(response.headers()["strict-transport-security"]).toBe(HSTS);
    const csp = directives(response.headers()["content-security-policy"] ?? "");
    expect(csp).toContain("default-src self");
    // Skipped visibly instead of silently green: a dev server has no such directive (unsafe-eval instead), and behind a
    // CSP-rewriting proxy the header says nothing about the app. A production build always asserts it.
    test.skip(csp.join("; ").includes("unsafe-eval"), "dev server (unsafe-eval in the CSP): upgrade-insecure-requests only exists in a production build");
    test.skip(Boolean(CSP_REWRITTEN_BY_PROXY), `CSP is rewritten in front of the app: ${CSP_REWRITTEN_BY_PROXY}`);
    expect(csp).toContain("upgrade-insecure-requests");
  });

  test("mit x-forwarded-proto: http fehlen beide, alle anderen Header bleiben", async ({ request }) => {
    const response = await request.get("/en", { headers: { "x-forwarded-proto": "http" } });
    expect(response.status()).toBe(200);
    expect(response.headers()["strict-transport-security"]).toBeUndefined();
    const csp = directives(response.headers()["content-security-policy"] ?? "");
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(csp).toContain("frame-ancestors none");
    expect(response.headers()["x-frame-options"]).toBe("DENY");
  });
});
