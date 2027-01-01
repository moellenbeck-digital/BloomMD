/**
 * Ticket #926 — Viewer-PUT auf eine bestehende Map wird mit 403 `READ_ONLY` abgewiesen, bevor ein Sync-Raum geöffnet
 * wird (vorher: Raum offen, Speichern scheitert, Raum bleibt `degraded`, jedes spätere Löschen gibt `SYNC_ROOM_DEGRADED`).
 * Alle Fälle tragen @t926. Es gibt keine Bedienoberfläche für diesen Weg, die Fälle gehen über `/api/mindmaps/<datei>`.
 *
 *  K4  Nach der Prüfung schreibt ein Owner/Editor per PUT auf dieselbe Map: 200, die neue Fassung ist gespeichert.
 *  K5  Der Owner löscht danach dieselbe Map: 200, ohne `SYNC_ROOM_DEGRADED`.
 *  K6  Ein Owner-PUT auf eine andere Map funktioniert unverändert (200).
 *
 * Nicht am Testsystem prüfbar (mit Grund): K1 (Viewer-PUT → 403 `READ_ONLY`), K2 (Map danach unverändert) und
 * K3 (Raumstatus `GET /internal/rooms/<documentId>` mit `active:false`, `degraded:false`). Sie brauchen ein Konto mit der
 * Rolle „Viewer“ in einem Team-Workspace (Datenbankmodus) und den internen Schlüssel des Sync-Servers. Das Testsystem läuft im
 * Dateimodus mit Auth-Bypass: Es kennt weder Workspace-Rollen noch Einladungen noch Cloud-Dokumente, und `/internal/…` ist von
 * außen nicht erreichbar. Belegt sind K1–K3 durch `apps/app/src/app/api/mindmaps/[filename]/route.test.ts` (@t926: Viewer und
 * Lese-Token → 403 vor dem Sync-Aufruf, `READ_ONLY` des Sync-Servers wird durchgereicht), `packages/sync/src/rooms.test.ts` und
 * `server.test.ts` (kein Raum, nicht degradiert) und `tests/integration/viewer-put-t926-db.integration.test.ts`
 * (echte Postgres, echter Sync-Server, echte Routen; läuft in der CI mit Wegwerf-Datenbank).
 *
 * Die Fälle legen Karten `e2e-t926-*` an und löschen sie wieder.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

const ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const HEADERS = { origin: ORIGIN };
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const EMAIL = `e2e-t926-${runId}@example.com`;

async function login(request: APIRequestContext) {
  const response = await request.post("/api/auth/login", { headers: HEADERS, form: { email: EMAIL, password: "E2E-ViewerPut-t926-Passwort!", next: "/app" }, maxRedirects: 0 });
  expect(response.status(), "Anmeldung über den E2E-Bypass").toBe(303);
}

const nameOf = (filePath: string) => filePath.split(/[\\/]/).pop() ?? filePath;
const markdownFor = (title: string, body: string) => `# ${title}\n\n## ${body}\n`;

async function create(request: APIRequestContext, title: string, body: string): Promise<string> {
  const response = await request.post("/api/mindmaps", { headers: HEADERS, data: { filename: `${title}.md`, markdown: markdownFor(title, body) } });
  expect(response.status(), await response.text()).toBe(201);
  return nameOf(((await response.json()) as { filePath: string }).filePath);
}

async function contentOf(request: APIRequestContext, file: string): Promise<string> {
  const response = await request.get(`/api/mindmaps/${encodeURIComponent(file)}`, { headers: HEADERS });
  expect(response.status(), await response.text()).toBe(200);
  return JSON.stringify(await response.json());
}

async function remove(request: APIRequestContext, files: string[]) {
  for (const file of files) await request.delete(`/api/mindmaps/${encodeURIComponent(file)}`, { headers: HEADERS, data: {}, timeout: 20_000 }).catch(() => undefined);
}

test.describe("Owner-PUT und Löschen nach der Lesesperre (#926)", () => {
  // The first visit compiles the route under `next dev`: a cold start needs more than the default 30 s.
  test.setTimeout(120_000);

  test("@t926 K4 K5 der Owner überschreibt eine bestehende Map (200, neue Fassung gespeichert) und löscht sie danach ohne SYNC_ROOM_DEGRADED", async ({ request }) => {
    await login(request);
    const title = `e2e-t926-owner-${runId}`;
    const file = await create(request, title, "Vorher");
    try {
      expect(await contentOf(request, file)).toContain("Vorher");

      const saved = await request.put(`/api/mindmaps/${encodeURIComponent(file)}`, { headers: HEADERS, data: { markdown: markdownFor(title, "Nachher"), overwrite: true }, timeout: 60_000 });
      expect(saved.status(), await saved.text()).toBe(200);
      const after = await contentOf(request, file);
      expect(after).toContain("Nachher");
      expect(after).not.toContain("Vorher");

      const deleted = await request.delete(`/api/mindmaps/${encodeURIComponent(file)}`, { headers: HEADERS, data: {}, timeout: 60_000 });
      const deletedText = await deleted.text();
      expect(deleted.status(), deletedText).toBe(200);
      expect(deletedText).not.toContain("SYNC_ROOM_DEGRADED");
      const gone = await request.get(`/api/mindmaps/${encodeURIComponent(file)}`, { headers: HEADERS });
      expect(gone.status(), "die gelöschte Map ist weg").toBe(404);
    } finally {
      await remove(request, [file]);
    }
  });

  test("@t926 K6 ein Owner-PUT auf eine andere Map funktioniert unverändert und berührt die erste nicht", async ({ request }) => {
    await login(request);
    const first = await create(request, `e2e-t926-erste-${runId}`, "Erste");
    const second = await create(request, `e2e-t926-zweite-${runId}`, "Zweite");
    try {
      const saved = await request.put(`/api/mindmaps/${encodeURIComponent(second)}`, { headers: HEADERS, data: { markdown: markdownFor(`e2e-t926-zweite-${runId}`, "Zweite neu"), overwrite: true }, timeout: 60_000 });
      expect(saved.status(), await saved.text()).toBe(200);
      expect(await contentOf(request, second)).toContain("Zweite neu");
      const untouched = await contentOf(request, first);
      expect(untouched).toContain("Erste");
    } finally {
      await remove(request, [first, second]);
    }
  });
});
