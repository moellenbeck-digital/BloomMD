/**
 * Ticket #1299, K8 — eine einzelne Karte über die REST-API als rohes Markdown lesen: `GET /api/mindmaps/:filename?format=markdown`.
 * Alle Fälle tragen @t1299. Die CLI-Seite (K1–K7, Stände im Vault) prüft `agent-stand-vault-t1299.spec.ts`.
 *
 *  K8a `?format=markdown` → 200, `text/markdown`, das serialisierte Markdown mit Frontmatter und Überschriften, ohne Knoten-IDs.
 *  K8b Ohne Parameter und mit `format=json` bleibt es beim JSON mit Knoten und Frontmatter (unverändert).
 *  K8c Unbekanntes Format → 400 `UNKNOWN_FORMAT`.
 *  K8d Ohne Sitzung → 401 (wie beim JSON-Lesen), mit Sitzung für eine fehlende Karte → 404.
 *
 * Läuft in der Standard-Config (Dateimodus; Konto wie `cross-map-save-target-t882.spec.ts`, auch gegen den Produktionsserver der CI).
 * Jeder Fall legt sein Konto und seine Karte `e2e-stand-t1299-*` selbst an und löscht die Karte am Ende wieder.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";
import { clientAddressHeaders } from "./fixtures/client-address";

const PASSWORD = "Testpass12345";
const ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const HEADERS = { Origin: ORIGIN, ...clientAddressHeaders() };
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** Konto anlegen (die Sitzung gilt danach für alle Aufrufe dieses Kontexts), wie `prepare` in `cross-map-save-target-t882.spec.ts`. */
async function signup(request: APIRequestContext, caseId: string) {
  const response = await request.post("/api/auth/signup", {
    headers: HEADERS,
    form: { name: "E2E Test", email: `e2e-t1299-${caseId}-${runId}@bloommd.local`, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) },
    maxRedirects: 0,
  });
  expect(response.status(), "Konto anlegen").toBe(303);
}

const caseData = (caseId: string) => {
  const filename = `e2e-stand-t1299-${caseId}-${runId}.md`;
  const title = `Stand E2E ${caseId} ${runId}`;
  const markdown = ["---", `title: ${title}`, "tags:", "  - stand", "---", "", `# ${title}`, "", "## Kapitel Eins", "", "Rohtext der Karte", ""].join("\n");
  return { filename, title, markdown };
};

/** Konto, Karte, Fall, Aufräumen: die Karte wird auch bei einem Fehler im Fall gelöscht. */
async function withMap(request: APIRequestContext, caseId: string, run: (map: ReturnType<typeof caseData>, url: string) => Promise<void>) {
  await signup(request, caseId);
  const map = caseData(caseId);
  const url = `/api/mindmaps/${encodeURIComponent(map.filename)}`;
  const created = await request.post("/api/mindmaps", { headers: HEADERS, data: { filename: map.filename, markdown: map.markdown } });
  expect(created.ok(), `POST /api/mindmaps → ${created.status()} ${await created.text()}`).toBe(true);
  try {
    await run(map, url);
  } finally {
    await request.delete(url, { headers: HEADERS });
  }
}

test.describe("Karte als rohes Markdown über die REST-API (#1299 K8)", () => {
  test("K8a: format=markdown liefert text/markdown mit Frontmatter und Überschriften @t1299", async ({ request }) => {
    await withMap(request, "a", async (map, url) => {
      const response = await request.get(`${url}?format=markdown`);
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("text/markdown");
      const body = await response.text();
      expect(body.startsWith("---\n"), body).toBe(true);
      expect(body).toContain(`title: ${map.title}`);
      expect(body).toContain("- stand");
      expect(body).toContain(`# ${map.title}`);
      expect(body).toContain("## Kapitel Eins");
      expect(body).toContain("Rohtext der Karte");
      expect(body).not.toContain("bloommd:id");
    });
  });

  test("K8b: ohne Parameter und mit format=json bleibt es beim JSON mit Knoten und Frontmatter @t1299", async ({ request }) => {
    await withMap(request, "b", async (map, url) => {
      for (const query of ["", "?format=json"]) {
        const response = await request.get(`${url}${query}`);
        expect(response.status(), query).toBe(200);
        expect(response.headers()["content-type"], query).toContain("application/json");
        const json = (await response.json()) as { frontmatter: Record<string, unknown>; nodes: Record<string, { title: string }>; rootId: string };
        expect(json.frontmatter.title).toBe(map.title);
        expect(typeof json.rootId).toBe("string");
        expect(Object.values(json.nodes).map((node) => node.title)).toContain("Kapitel Eins");
      }
    });
  });

  test("K8c: ein unbekanntes Format ist ein 400 UNKNOWN_FORMAT @t1299", async ({ request }) => {
    await withMap(request, "c", async (_map, url) => {
      const response = await request.get(`${url}?format=pdf`);
      expect(response.status()).toBe(400);
      expect(await response.json()).toMatchObject({ code: "UNKNOWN_FORMAT" });
    });
  });

  test("K8d: ohne Sitzung 401, mit Sitzung für eine fehlende Karte 404 @t1299", async ({ request, playwright }) => {
    await withMap(request, "d", async (map, url) => {
      // Ein Kontext ohne Cookie: weder Markdown noch JSON werden ausgeliefert.
      const anonymous = await playwright.request.newContext({ baseURL: ORIGIN });
      try {
        for (const query of ["", "?format=markdown"]) {
          const response = await anonymous.get(`${url}${query}`);
          expect(response.status(), `ohne Sitzung ${query}`).toBe(401);
          expect(await response.text()).not.toContain("Rohtext der Karte");
        }
      } finally {
        await anonymous.dispose();
      }
      const missing = await request.get(`/api/mindmaps/${encodeURIComponent(`fehlt-${map.filename}`)}?format=markdown`);
      expect(missing.status()).toBe(404);
    });
  });
});
