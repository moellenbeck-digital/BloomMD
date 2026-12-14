/**
 * Ticket #169 — Spamschutz der offenen Registrierung, Prüfung gegen das Testsystem (`@t169`).
 *
 * Läuft gegen ein laufendes System (`playwright.testsystem.config.ts`, `PLAYWRIGHT_BASE_URL`); nur die Fixture
 * `request`, kein Browser. Das Testsystem läuft mit E2E-Bypass (`BLOOMMD_E2E_AUTH_BYPASS`, `BLOOMMD_E2E_TEST_MODE`,
 * `BLOOMMD_LOCAL_DEPLOYMENT`): Ein Signup legt dort nur eine Sitzung an, kein Konto, keine Mail.
 *
 *  K1  Bypass: am Testsystem aktiv (Signup liefert Sitzung) und von `/api/health/ready` als nicht produktionsreif
 *      gemeldet (alle drei Schalter als Fehler); das Feld `warnings` ist vorhanden (neuer Stand).
 *
 * Am Testsystem NICHT prüfbar (bewusst ohne Fall): Quelladresse (`assertRateLimit` kehrt bei aktivem Bypass sofort
 * zurück, die Limits sind dort aus), globale Mail-Obergrenze (Signup kehrt im Bypass vor `assertAccountMailBudget`
 * zurück, kein Mailversand), Bereinigung unbestätigter Konten nach 7 Tagen und der Fail-closed-Zweig des Bypass im
 * Produktionsbuild ohne `BLOOMMD_LOCAL_DEPLOYMENT`. Diese Fälle stehen in `open-signup.spec.ts` (eigener Server mit
 * Postgres, CI `full-e2e`) und in den Unit-Tests (`request-security.test.ts`, `mail-budget.test.ts`,
 * `unconfirmed-accounts.test.ts`, `api/auth/open-signup.test.ts`).
 *
 * Testdaten: Es entsteht kein Konto und kein Zähler (Bypass: nur eine Sitzung als Cookie, nichts Persistentes).
 */
import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";

const PASSWORD = "Testpass12345";

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let counter = 0;

function uniqueEmail(label: string) {
  counter += 1;
  return `e2e-t169-${label}-${runId}-${counter}@bloommd.local`;
}

/** Eine Quelladresse, die sonst niemand benutzt (Dokumentationsbereich 2001:db8::/32). */
function uniqueAddress() {
  const hextet = () => Math.floor(Math.random() * 0xffff).toString(16);
  return `2001:db8:${hextet()}:${hextet()}::${hextet()}`;
}

function location(response: APIResponse) {
  return decodeURIComponent(response.headers().location ?? "");
}

function signup(request: APIRequestContext, origin: string, headers: Record<string, string>, email = uniqueEmail("src")) {
  return request.post("/api/auth/signup", {
    headers: { Origin: origin, ...headers },
    form: {
      name: "Spamschutz T169",
      email,
      password: PASSWORD,
      next: "/app",
      website: "",
      formStartedAt: String(Date.now() - 2_000),
      acceptTerms: "1",
    },
    maxRedirects: 0,
  });
}

function originOf(baseURL: string | undefined) {
  if (!baseURL) throw new Error("baseURL fehlt (PLAYWRIGHT_BASE_URL)");
  return new URL(baseURL).origin;
}

test.describe("Bypass und Bereitschaft (#169)", () => {
  test("K1 Bypass am Testsystem aktiv und von /api/health/ready als Fehler gemeldet @t169", async ({ request }, testInfo) => {
    const origin = originOf(testInfo.project.use.baseURL);

    // Mit allen drei Schaltern ist der Bypass aktiv: Das Testsystem legt eine Sitzung an.
    const session = await signup(request, origin, { "X-Forwarded-For": uniqueAddress() });
    expect(session.status()).toBe(303);
    expect(location(session)).toContain("/app");
    expect(session.headers()["set-cookie"] ?? "").toContain("bloommd_session=");

    // Die Bereitschaftsprüfung meldet alle drei Schalter und nennt nur Namen, nie Werte.
    const health = await request.get("/api/health/ready");
    expect(health.status()).toBe(503);
    const body = (await health.json()) as { status?: unknown; errors?: unknown; warnings?: unknown };
    expect(body.status).toBe("not-ready");
    expect(Array.isArray(body.errors)).toBe(true);
    const errors = body.errors as string[];
    for (const name of ["BLOOMMD_E2E_AUTH_BYPASS", "BLOOMMD_E2E_TEST_MODE", "BLOOMMD_LOCAL_DEPLOYMENT"]) {
      expect(errors, name).toContain(name);
    }
    // Neues Feld `warnings` (nicht blockierende Hinweise, z. B. BLOOMMD_TRUSTED_PROXY_HEADER); nur Variablennamen.
    expect(Array.isArray(body.warnings)).toBe(true);
    for (const warning of body.warnings as unknown[]) expect(String(warning)).toMatch(/^[A-Z][A-Z0-9_]*$/);
  });
});
