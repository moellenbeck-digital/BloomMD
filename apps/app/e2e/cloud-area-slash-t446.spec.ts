/**
 * Ticket #446 — Cloud-API: `/` im Dateinamen wird auf `Bereich › Unterbereich – Titel` abgebildet (statt still zu `-`).
 *
 * An der API prüfbar (Testmarke @t446):
 * - POST `Team/ops/Übersicht.md` → 201, `filePath` = `Team › ops – Übersicht.md`; `Team/Übersicht.md` → `Team – Übersicht.md`.
 * - Ein Name ohne `/` bleibt wie bisher.
 * - Die Liste zeigt die Karte unter dem umgewandelten Namen (nicht als `Team-ops-Übersicht.md`).
 * - Umbenennen auf `Team/ops/Neu.md` liefert `Team › ops – Neu.md` (nur Cloud, siehe unten).
 *
 * Der Dateimodus (Standard-Testsystem, lokaler Lauf) akzeptiert Schreiben auf `/api/mindmaps`; die Fälle laufen daher immer
 * und brechen nicht mehr ab. Die Umwandlung in `Bereich › Unterbereich – Titel` gilt aber nur im Datenbankmodus
 * (`storageMode` = `database`, Cloud, `apps/app/src/app/api/mindmaps/route.ts`). Im Dateimodus bleibt es bei der Dateinamen-
 * Bereinigung (`/` wird zu `-`, kein Unterordner); der Fall prüft dort genau diese Abbildung. Die Umwandlung selbst und die
 * Rechteprüfung auf dem umgewandelten Namen belegen zusätzlich die Bun-Tests (`agent-ledger.test.ts`, `mindmaps/route.test.ts`,
 * `mindmaps/[filename]/route.test.ts`). Die Fälle legen Testkarten `e2e-t446-*` an und löschen sie wieder.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

const SAME_ORIGIN_HEADERS = { origin: (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "") };

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function login(request: APIRequestContext) {
  const response = await request.post("/api/auth/login", {
    headers: SAME_ORIGIN_HEADERS,
    form: { email: `e2e-t446-${runId}@example.com`, password: "E2E-Bereich-t446-Passwort!", next: "/app" },
    maxRedirects: 0,
  });
  expect(response.status(), "Anmeldung über den E2E-Bypass").toBe(303);
}

/** Dateiname einer Karte: im Dateimodus liefert die API den vollen Pfad, in der Cloud nur den Namen. */
const nameOf = (filePath: string) => filePath.split(/[\\/]/).pop() ?? filePath;

test.describe("Cloud-Bereich über / im Dateinamen (#446)", () => {
  test("@t446 POST und Umbenennen bilden / auf Bereich › Unterbereich – Titel ab @t564", async ({ page }) => {
    const request = page.request;
    await login(request);
    const created: string[] = [];
    const create = (filename: string) => request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown: `# ${filename}\n` } });
    try {
      const modeResponse = await request.get("/api/mindmaps");
      expect(modeResponse.ok()).toBe(true);
      const cloud = ((await modeResponse.json()) as { storageMode?: string }).storageMode === "database";
      // Cloud: `/` ist ein Bereich. Dateimodus: `/` wird beim Bereinigen des Dateinamens zu `-`.
      const area = `e2e-t446-${runId}`;
      const expected = cloud
        ? { nested: `${area} › ops – Übersicht.md`, flat: `${area} – Übersicht.md`, wrongList: `${area}-ops-Übersicht.md` }
        : { nested: `${area}-ops-Übersicht.md`, flat: `${area}-Übersicht.md`, wrongList: `${area} › ops – Übersicht.md` };

      const nested = await create(`${area}/ops/Übersicht.md`);
      expect(nested.status()).toBe(201);
      const nestedBody = (await nested.json()) as { filePath: string };
      expect(nameOf(nestedBody.filePath)).toBe(expected.nested);
      created.push(nameOf(nestedBody.filePath));

      const flat = await create(`${area}/Übersicht.md`);
      expect(flat.status()).toBe(201);
      const flatBody = (await flat.json()) as { filePath: string };
      expect(nameOf(flatBody.filePath)).toBe(expected.flat);
      created.push(nameOf(flatBody.filePath));

      const plain = await create(`${area}-Notiz.md`);
      expect(plain.status()).toBe(201);
      const plainBody = (await plain.json()) as { filePath: string };
      expect(nameOf(plainBody.filePath)).toBe(`${area}-Notiz.md`);
      created.push(nameOf(plainBody.filePath));

      const list = await request.get("/api/mindmaps");
      const names = ((await list.json()) as { files: Array<{ filename: string }> }).files.map((file) => file.filename);
      expect(names).toContain(expected.nested);
      expect(names).not.toContain(expected.wrongList);

      // Umbenennen auf einen Namen mit `/` ist nur in der Cloud ein Bereichswechsel. Im Dateimodus liefert die API dafür
      // heute 500 (kein Unterordner); das ist Produktverhalten und hier nicht Gegenstand (Nebenbefund im Ticket #564).
      if (cloud) {
        const renamed = await request.patch(`/api/mindmaps/${encodeURIComponent(nameOf(plainBody.filePath))}`, {
          headers: SAME_ORIGIN_HEADERS,
          data: { newFilename: `${area}/ops/Neu.md` },
        });
        expect(renamed.status()).toBe(200);
        const renamedBody = (await renamed.json()) as { newFilename: string };
        expect(nameOf(renamedBody.newFilename)).toBe(`${area} › ops – Neu.md`);
        created[created.indexOf(nameOf(plainBody.filePath))] = nameOf(renamedBody.newFilename);
      }
    } finally {
      for (const filename of created) await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
    }
  });
});
