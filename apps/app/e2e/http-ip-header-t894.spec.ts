import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * @t894 CSP und HSTS bei Aufruf über http auf einer IP-Adresse.
 *
 * Über http lässt der Proxy (`src/proxy.ts`) HSTS und `upgrade-insecure-requests` weg, wenn die Anfrage
 * nachweislich über http kam; über https (oder mit `x-forwarded-proto: https`) bleiben beide gesetzt.
 *
 * Der Fall „echte http-IP“ braucht `PLAYWRIGHT_BASE_URL=http://<IP, nicht localhost>:<Port>` auf einen
 * Produktionsbuild (`next start`, auch `upgrade-insecure-requests` gibt es nur dort) und läuft ohne
 * Browser-Flag `--unsafely-treat-insecure-origin-as-secure` (der Test setzt `launchOptions.args` zurück,
 * auch wenn die Config das Flag setzt). Ohne solche URL wird dieser Fall mit Begründung übersprungen;
 * die Fälle mit `x-forwarded-proto` laufen gegen jede Adresse.
 */

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };
const HSTS = "max-age=63072000; includeSubDomains; preload";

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

/** Dev servers add `unsafe-eval`; only a production build has `upgrade-insecure-requests` at all. */
function isDevServerCsp(csp: string) {
  return csp.includes("unsafe-eval");
}

/**
 * Systems with a CSP-rewriting proxy in front (the test system: nginx sidecar `csp-proxy` drops the directive on
 * purpose because it is reached over http inside the cluster). Set `PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY=<reason>`;
 * only the `upgrade-insecure-requests` assertion is skipped, HSTS and every other check still run.
 */
const CSP_REWRITTEN_BY_PROXY = process.env.PLAYWRIGHT_CSP_REWRITTEN_BY_PROXY?.trim();

function uniqueEmail(label: string) {
  return `e2e-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
}

async function createAccount(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/signup", {
    headers: SAME_ORIGIN_HEADERS,
    form: { name: "E2E Test", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
}

async function login(page: Page, email: string) {
  await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
  const loginForm = page.locator("form[action=\"/api/auth/login\"]");
  await expect(loginForm).toBeVisible();
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await loginForm.evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

test.describe("CSP und HSTS nach Protokoll @t894", () => {
  test("über http auf einer IP: weder HSTS noch upgrade-insecure-requests, Skripte laden, kein sicherer Kontext", async ({ page, request }) => {
    test.skip(!isHttpIp(API_ORIGIN), "braucht PLAYWRIGHT_BASE_URL=http://<IP, nicht localhost>:<Port> auf einen Produktionsbuild");
    const failures: string[] = [];
    page.on("requestfailed", (failed) => failures.push(`${failed.url()} ${failed.failure()?.errorText ?? ""}`));
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    const response = await page.goto("/login", { waitUntil: "domcontentloaded" });
    const headers = response?.headers() ?? {};
    expect(headers["strict-transport-security"]).toBeUndefined();
    const csp = directives(headers["content-security-policy"] ?? "");
    expect(csp.length).toBeGreaterThan(0);
    expect(csp).not.toContain("upgrade-insecure-requests");
    // Alle anderen Direktiven und Sicherheitsheader bleiben.
    for (const directive of ["default-src self", "frame-ancestors none", "object-src none", "base-uri self", "form-action self", "manifest-src self"]) {
      expect(csp).toContain(directive);
    }
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(headers["permissions-policy"]).toBeTruthy();

    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);

    // Skripte laden: angemeldet erscheint die Karte, die ohne Client-JavaScript nicht entsteht.
    const email = uniqueEmail("t894-http-ip");
    await createAccount(request, email);
    await login(page, email);

    expect(failures.filter((entry) => /_next\//.test(entry))).toEqual([]);
    expect(errors.filter((message) => /ERR_SSL_PROTOCOL_ERROR|upgrade-insecure|Content Security Policy/i.test(message))).toEqual([]);
  });

  test("mit x-forwarded-proto: https bleiben HSTS und upgrade-insecure-requests gesetzt", async ({ request }) => {
    const response = await request.get("/login", { headers: { "x-forwarded-proto": "https" } });
    expect(response.status()).toBe(200);
    expect(response.headers()["strict-transport-security"]).toBe(HSTS);
    const csp = directives(response.headers()["content-security-policy"] ?? "");
    expect(csp).toContain("default-src self");
    // Sichtbar übersprungen statt stillschweigend grün: ein Dev-Server kennt die Direktive nicht, und hinter einem
    // CSP-umschreibenden Proxy sagt der Header nichts über die App. Ein Produktionsbuild prüft immer.
    test.skip(isDevServerCsp(csp.join("; ")), "Dev-Server (unsafe-eval in der CSP): upgrade-insecure-requests gibt es nur im Produktionsbuild (PLAYWRIGHT_SERVER_MODE=production)");
    test.skip(Boolean(CSP_REWRITTEN_BY_PROXY), `CSP wird vor der App umgeschrieben: ${CSP_REWRITTEN_BY_PROXY}`);
    expect(csp).toContain("upgrade-insecure-requests");
  });

  test("mit x-forwarded-proto: http fehlen beide, alle anderen Header bleiben", async ({ request }) => {
    const response = await request.get("/login", { headers: { "x-forwarded-proto": "http" } });
    expect(response.status()).toBe(200);
    expect(response.headers()["strict-transport-security"]).toBeUndefined();
    const csp = directives(response.headers()["content-security-policy"] ?? "");
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(csp).toContain("frame-ancestors none");
    expect(response.headers()["x-frame-options"]).toBe("DENY");
  });
});
