/**
 * Ticket #1299, K8 — eine einzelne Karte über die REST-API als rohes Markdown lesen: `GET /api/mindmaps/:filename?format=markdown`.
 * Alle Fälle tragen @t1299. Die CLI-Seite (K1–K7, Stände im Vault) prüft `agent-stand-vault-t1299.spec.ts`.
 *
 *  K8a `?format=markdown` → 200, `text/markdown`, das serialisierte Markdown mit Frontmatter und Überschriften, ohne Knoten-IDs.
 *  K8b Ohne Parameter und mit `format=json` bleibt es beim JSON mit Knoten und Frontmatter (unverändert).
 *  K8c Unbekanntes Format → 400 `UNKNOWN_FORMAT`.
 *  K8d Ohne Sitzung → 401 (wie beim JSON-Lesen), mit Sitzung für eine fehlende Karte → 404.
 *
 * Läuft in der Standard-Config (Dateimodus, Konto und Anmeldung wie `blocked-followups-t526.spec.ts`). Die Karte heißt
 * `e2e-stand-t1299-*` und wird am Ende gelöscht.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

const ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { origin: ORIGIN };
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const filename = `e2e-stand-t1299-${runId}.md`;
const TITLE = `Stand E2E ${runId}`;
const markdown = ["---", `title: ${TITLE}`, "tags:", "  - stand", "---", "", `# ${TITLE}`, "", "## Kapitel Eins", "", "Rohtext der Karte", ""].join("\n");

const PASSWORD = "Testpass12345";
const EMAIL = `e2e-stand-t1299-${runId}@bloommd.local`;
let signedUp = false;

/** Konto einmal anlegen, dann anmelden wie `blocked-followups-t526.spec.ts`: Die Sitzung gilt für alle folgenden Aufrufe desselben Kontexts, alle Fälle arbeiten im selben Konto. */
async function login(request: APIRequestContext) {
  if (!signedUp) {
    const signup = await request.post("/api/auth/signup", { headers: SAME_ORIGIN_HEADERS, form: { name: "E2E Test", email: EMAIL, password: PASSWORD, acceptTerms: "1", next: "/app" }, maxRedirects: 0 });
    expect(signup.status(), "Konto anlegen").toBe(303);
    signedUp = true;
  }
  const response = await request.post("/api/auth/login", { headers: SAME_ORIGIN_HEADERS, form: { email: EMAIL, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
  expect(response.status(), "Anmeldung").toBe(303);
}

test.describe("Karte als rohes Markdown über die REST-API (#1299 K8)", () => {
  test.describe.configure({ mode: "serial" });
  let created = false;

  test.afterAll(async ({ playwright }) => {
    // Aufräumen: die Karte löschen (mit eigener Sitzung, falls ein Fall vorher abgebrochen ist).
    const request = await playwright.request.newContext({ baseURL: ORIGIN });
    try {
      await login(request);
      await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
    } finally {
      await request.dispose();
    }
  });

  test("K8a: format=markdown liefert text/markdown mit Frontmatter und Überschriften @t1299", async ({ request }) => {
    await login(request);
    const post = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
    expect(post.status(), `POST /api/mindmaps: ${await post.text()}`).toBeLessThan(300);
    created = true;

    const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}?format=markdown`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/markdown");
    const body = await response.text();
    expect(body.startsWith("---\n"), body).toBe(true);
    expect(body).toContain(`title: ${TITLE}`);
    expect(body).toContain("- stand");
    expect(body).toContain(`# ${TITLE}`);
    expect(body).toContain("## Kapitel Eins");
    expect(body).toContain("Rohtext der Karte");
    expect(body).not.toContain("bloommd:id");
  });

  test("K8b: ohne Parameter und mit format=json bleibt es beim JSON mit Knoten und Frontmatter @t1299", async ({ request }) => {
    test.skip(!created, "K8a hat die Karte nicht angelegt");
    await login(request);
    for (const query of ["", "?format=json"]) {
      const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}${query}`);
      expect(response.status(), query).toBe(200);
      expect(response.headers()["content-type"], query).toContain("application/json");
      const json = (await response.json()) as { frontmatter: Record<string, unknown>; nodes: Record<string, { title: string }>; rootId: string };
      expect(json.frontmatter.title).toBe(TITLE);
      expect(typeof json.rootId).toBe("string");
      expect(Object.values(json.nodes).map((node) => node.title)).toContain("Kapitel Eins");
    }
  });

  test("K8c: ein unbekanntes Format ist ein 400 UNKNOWN_FORMAT @t1299", async ({ request }) => {
    test.skip(!created, "K8a hat die Karte nicht angelegt");
    await login(request);
    const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}?format=pdf`);
    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({ code: "UNKNOWN_FORMAT" });
  });

  test("K8d: ohne Sitzung 401, mit Sitzung für eine fehlende Karte 404 @t1299", async ({ playwright }) => {
    const anonymous = await playwright.request.newContext({ baseURL: ORIGIN });
    try {
      for (const query of ["", "?format=markdown"]) {
        const response = await anonymous.get(`/api/mindmaps/${encodeURIComponent(filename)}${query}`);
        expect(response.status(), `ohne Sitzung ${query}`).toBe(401);
        expect(await response.text()).not.toContain("Rohtext der Karte");
      }
      await login(anonymous);
      const missing = await anonymous.get(`/api/mindmaps/${encodeURIComponent(`fehlt-${filename}`)}?format=markdown`);
      expect(missing.status()).toBe(404);
    } finally {
      await anonymous.dispose();
    }
  });
});
