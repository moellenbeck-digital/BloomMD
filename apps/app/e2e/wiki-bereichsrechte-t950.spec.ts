/**
 * Ticket #950 — Bereichsrechte im Wiki-Bundle (K9c). Alle Fälle tragen @t950.
 *
 * Kriterien (Oberfläche und Antwort von `/api/wiki`, `/wiki`):
 *  K1 `BLOOMMD_WIKI_PUBLIC=1` ohne `BLOOMMD_WIKI_PUBLIC_AREAS`: `/api/wiki` und `/wiki` liefern keine Seite.
 *  K2 `BLOOMMD_WIKI_PUBLIC_AREAS=alpha`: nur Seiten aus `alpha`; die Kanarienseite eines anderen Bereichs fehlt in Antwort und Ansicht.
 *  K3 `*`: alle Seiten.
 *  K4 Ein Verweis auf eine ausgeblendete Seite sieht in `/wiki` aus wie ein Verweis ins Leere; Titel, Pfad und Inhalt der gesperrten
 *     Seite sind nirgends sichtbar.
 *  K5 Schreibweisen-Varianten in der Bereichsliste (`./alpha`, `ALPHA`, `gamma//`) geben genau ihre Bereiche frei und öffnen den nicht genannten Bereich `beta` nicht (Bereichsnamen sind ohne Groß-/Kleinschreibung gleich).
 *  K6 `bun run wiki:abnahme --nur K9` / `--leck K9`: eigene Datei `wiki-abnahme-k9c-t950.spec.ts` (ohne Server).
 *
 * Die Variable wird beim Start des Servers gelesen. Jeder Lauf prüft deshalb einen Wert (`PLAYWRIGHT_T950_MODE`); Aufruf:
 * `bun run --cwd apps/app test:e2e:wiki-bereichsrechte-t950` (startet die vier Läufe nacheinander). Das Bundle ist ein Temp-Ordner
 * mit den Bereichen alpha, beta, gamma und einer Kanarienseite je Bereich (`wiki-bereichsrechte-t950-paths.ts`); es gibt keine
 * Testdaten im Bestand, der Ordner wird bei jedem Start neu angelegt. Nicht geprüft: K9b als Serverlauf der Messung (Sache von #950, nicht dieses Tests).
 */
import { expect, test, type APIResponse, type Page } from "@playwright/test";
import { T950_ALL_PAGES, T950_PAGES, t950Mode, type T950Page } from "./wiki-bereichsrechte-t950-paths";

const mode = t950Mode();

interface WikiBody {
  enabled?: boolean;
  index?: string | null;
  log?: string | null;
  status?: { pageCount: number };
  graph?: { nodes: Array<{ id: string; title: string; path: string }>; edges: Array<{ kind: string; target: string | null; label: string; broken: boolean }> };
  graphHealth?: { brokenLinks: number };
  pages?: Array<{ path: string; title: string; tags?: string[] }>;
}

async function readApi(response: APIResponse): Promise<{ raw: string; body: WikiBody }> {
  const raw = await response.text();
  return { raw, body: JSON.parse(raw) as WikiBody };
}

/** Alles, woran man eine Seite erkennt: Pfad, Dateiname, Titel, Kanarientext, Tag. */
function spuren(entry: T950Page): string[] {
  return [entry.path, entry.title, entry.canary, entry.tag, entry.path.replace(/\.md$/, "")];
}

function keineSpuren(text: string, seiten: readonly T950Page[]): void {
  for (const entry of seiten) {
    for (const spur of spuren(entry)) expect(text, `„${spur}“ darf nicht vorkommen`).not.toContain(spur);
  }
}

const paths = (body: WikiBody): string[] => (body.pages ?? []).map((entry) => entry.path).sort();
const sorted = (entries: readonly T950Page[]): string[] => entries.map((entry) => entry.path).sort();

async function openWiki(page: Page): Promise<void> {
  const loaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/wiki");
  await page.goto("/wiki");
  await loaded;
  await expect(page.getByTestId("wiki-view-pages")).toBeVisible();
}

/** Text der ganzen Seite, nach dem die Antwort gerendert ist. */
async function pageText(page: Page): Promise<string> {
  return (await page.locator("body").innerText()) + "\n" + (await page.content());
}

if (mode === "ohne") {
  test.describe("@t950 K1 ohne BLOOMMD_WIKI_PUBLIC_AREAS", () => {
    test("@t950 K1 /api/wiki liefert keine Seite", async ({ request }) => {
      const { raw, body } = await readApi(await request.get("/api/wiki"));
      expect(body.enabled).toBe(true);
      expect(body.pages).toEqual([]);
      expect(body.status?.pageCount).toBe(0);
      // Kein Verzeichnis, kein Log und keine Wissenskarte, die auf Seiten schließen lassen.
      expect(body.index ?? null).toBeNull();
      expect(body.log ?? null).toBeNull();
      expect(body.graph?.nodes ?? []).toEqual([]);
      keineSpuren(raw, T950_ALL_PAGES);
    });

    test("@t950 K1 /wiki zeigt keine Seite", async ({ page }) => {
      await openWiki(page);
      await expect(page.getByTestId("wiki-search")).toBeVisible();
      await expect(page.getByText(/0 von 0 seiten/i)).toBeVisible();
      await page.getByTestId("wiki-view-map").click();
      await expect(page.getByTestId("wiki-knowledge-map")).toBeVisible();
      keineSpuren(await pageText(page), T950_ALL_PAGES);
    });
  });
}

if (mode === "alpha") {
  const sichtbar = [T950_PAGES.alphaStart, T950_PAGES.alphaZweite];
  const gesperrt = [T950_PAGES.betaTresor, T950_PAGES.gammaOffen];

  test.describe("@t950 K2 nur alpha freigegeben", () => {
    test("@t950 K2 /api/wiki liefert nur Seiten aus alpha", async ({ request }) => {
      const { raw, body } = await readApi(await request.get("/api/wiki"));
      expect(paths(body)).toEqual(sorted(sichtbar));
      expect(body.status?.pageCount).toBe(sichtbar.length);
      expect(raw).toContain(T950_PAGES.alphaStart.canary);
      keineSpuren(raw, gesperrt);
    });

    test("@t950 K2 /wiki zeigt nur Seiten aus alpha, auch in Karte und Suche", async ({ page }) => {
      await openWiki(page);
      await expect(page.getByText(/2 von 2 seiten/i)).toBeVisible();
      await expect(page.getByRole("button", { name: T950_PAGES.alphaStart.title })).toBeVisible();
      await expect(page.getByRole("button", { name: T950_PAGES.alphaZweite.title })).toBeVisible();
      keineSpuren(await pageText(page), gesperrt);

      // Karte
      await page.getByTestId("wiki-view-map").click();
      await expect(page.getByTestId("wiki-knowledge-map")).toBeVisible();
      keineSpuren(await pageText(page), gesperrt);

      // Suche nach dem Kanarientext der gesperrten Seite findet nichts
      await page.getByTestId("wiki-view-pages").click();
      for (const entry of gesperrt) {
        await page.getByTestId("wiki-search").fill(entry.canary);
        await expect(page.getByText(/0 von 2 seiten/i)).toBeVisible();
      }
      // Gegenprobe: Die Suche funktioniert, nur die gesperrte Seite fehlt.
      await page.getByTestId("wiki-search").fill(T950_PAGES.alphaZweite.canary);
      await expect(page.getByText(/1 von 2 seiten/i)).toBeVisible();
    });
  });

  test.describe("@t950 K4 Verweis auf eine ausgeblendete Seite", () => {
    test("@t950 K4 /api/wiki: der Verweis ist wie ein Verweis ins Leere, die Seite nirgends zu erkennen", async ({ request }) => {
      const { raw, body } = await readApi(await request.get("/api/wiki"));
      const verweise = (body.graph?.edges ?? []).filter((edge) => edge.kind === "link");
      const aufGesperrt = verweise.find((edge) => edge.label === "tresor");
      const insLeere = verweise.find((edge) => edge.label === "gibts-nicht-t950");
      expect(aufGesperrt, "Der Verweis bleibt als Verweis stehen").toBeDefined();
      expect(insLeere).toBeDefined();
      // Gleiche Form: ohne Ziel, als defekt gekennzeichnet.
      expect({ target: aufGesperrt!.target, broken: aufGesperrt!.broken }).toEqual({ target: null, broken: true });
      expect({ target: insLeere!.target, broken: insLeere!.broken }).toEqual({ target: null, broken: true });
      expect(body.graphHealth?.brokenLinks).toBe(2);
      keineSpuren(raw, [T950_PAGES.betaTresor]);
    });

    test("@t950 K4 /wiki: der Verweis erscheint als „(defekt)“ wie der Verweis ins Leere, Titel, Pfad und Inhalt fehlen", async ({ page }) => {
      await openWiki(page);
      await expect(page.getByText(/2 defekte Links/i)).toBeVisible();
      await page.getByTestId("wiki-view-map").click();
      const karte = page.getByTestId("wiki-knowledge-map");
      await expect(karte).toBeVisible();
      await expect(karte).toContainText("tresor (defekt)");
      await expect(karte).toContainText("gibts-nicht-t950 (defekt)");
      keineSpuren(await pageText(page), [T950_PAGES.betaTresor]);

      // Auch auf der Seite selbst führt der Verweis nirgends hin: Titel und Text der gesperrten Seite sind nicht zu finden.
      await page.getByTestId("wiki-view-pages").click();
      await page.getByRole("button", { name: T950_PAGES.alphaStart.title }).click();
      await expect(page.getByText(T950_PAGES.alphaStart.canary)).toBeVisible();
      keineSpuren(await pageText(page), [T950_PAGES.betaTresor]);
    });
  });
}

if (mode === "alles") {
  test.describe("@t950 K3 * gibt alles frei", () => {
    test("@t950 K3 /api/wiki liefert alle Seiten", async ({ request }) => {
      const { body } = await readApi(await request.get("/api/wiki"));
      expect(paths(body)).toEqual(sorted(T950_ALL_PAGES));
      expect(body.status?.pageCount).toBe(T950_ALL_PAGES.length);
      expect(body.index ?? null).not.toBeNull();
    });

    test("@t950 K3 /wiki zeigt alle Seiten, der Verweis löst auf", async ({ page }) => {
      await openWiki(page);
      await expect(page.getByText(/4 von 4 seiten/i)).toBeVisible();
      for (const entry of T950_ALL_PAGES) await expect(page.getByRole("button", { name: entry.title })).toBeVisible();
      await page.getByTestId("wiki-view-map").click();
      const karte = page.getByTestId("wiki-knowledge-map");
      await expect(karte).toContainText(T950_PAGES.betaTresor.title);
      // Nur der Verweis ins Leere bleibt defekt; der Verweis auf `tresor` löst jetzt auf.
      await expect(karte).toContainText("gibts-nicht-t950 (defekt)");
      await expect(karte).not.toContainText("tresor (defekt)");
    });
  });
}

if (mode === "varianten") {
  const sichtbar = [T950_PAGES.alphaStart, T950_PAGES.alphaZweite, T950_PAGES.gammaOffen];
  const gesperrt = [T950_PAGES.betaTresor];

  test.describe("@t950 K5 Schreibweisen-Varianten", () => {
    test("@t950 K5 /api/wiki: ./alpha, ALPHA und gamma// geben ihre Bereiche frei, beta bleibt zu", async ({ request }) => {
      const { raw, body } = await readApi(await request.get("/api/wiki"));
      expect(paths(body)).toEqual(sorted(sichtbar));
      keineSpuren(raw, gesperrt);
    });

    test("@t950 K5 /wiki: der gesperrte Bereich bleibt zu", async ({ page }) => {
      await openWiki(page);
      await expect(page.getByText(/3 von 3 seiten/i)).toBeVisible();
      keineSpuren(await pageText(page), gesperrt);
      await page.getByTestId("wiki-view-map").click();
      await expect(page.getByTestId("wiki-knowledge-map")).toBeVisible();
      keineSpuren(await pageText(page), gesperrt);
    });
  });
}
