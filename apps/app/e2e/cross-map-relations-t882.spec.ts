/**
 * Ticket #882 — Relationen über Map-Grenzen, Stufe 3: Anzeige in der App (Testmarke @t882).
 *
 * Kriterien (je ein Fall, je ein `expect` pro Aussage):
 * - K1 Der Knoten „Plan“ zeigt auf der Karte die Verweis-Marke (`node-cross-map-badge`), ein Knoten ohne Relation nicht.
 * - K2 Im Knotenpanel unter „Links & Referenzen“ steht ein Eintrag (`node-cross-map-relation`) mit „Ergebnis“ und
 *   „aus Ziel-Titel“; die gültige Relation löst den Hinweis „Verknüpfung(en) ungeklärt“ nicht aus (K5).
 * - K3 Ein Klick auf den Eintrag öffnet die Map „Ziel-Titel“, der Knoten „Ergebnis“ ist ausgewählt.
 * - K4 Fehlt das Ziel (Knoten-ID gibt es nicht), zeigt der Eintrag „Ziel fehlt“; ein Klick wechselt die Map nicht.
 * - K5 siehe K2 (kein Hinweis „ungeklärt“ bei gültiger Relation).
 * - K8 Titel von „Plan“ in der App ändern und speichern: die gespeicherte Relation (Ziel und Beschriftung) ist unverändert.
 * - K9 Erwartung nach Entscheidung 12.12. (Variante A, Verhalten bleibt): Eine Relation hält das Umbenennen des Ziels nur bei
 *   gespeicherter Knoten-ID. Die App schreibt seit #560 keine `bloommd:id`; ohne gespeicherte ID wird die ID aus Pfad und Titel
 *   abgeleitet und ändert sich beim Umbenennen. Nichts wird nachgezogen (kein Schreiben von ID-Kommentaren).
 *   - K9a Ziel ohne gespeicherte ID umbenannt: der Eintrag zeigt „Ziel fehlt“ (`data-state="missing"`), ein Klick wechselt die Map
 *     nicht, die gespeicherte Relation (Ziel, Beschriftung) ist unverändert.
 *   - K9b Ziel mit gespeicherter `bloommd:id` (Fixture wie aus Obsidian, Umbenennen mit erhaltenem ID-Kommentar) umbenannt: der
 *     Eintrag zeigt den neuen Titel, `data-state="ok"`, kein Hinweis „ungeklärt“; die gespeicherte Relation ist unverändert.
 *   - K9c Ziel-Map verschoben (Dateiname geändert): der Eintrag zeigt „Ziel fehlt“; die Relation wird nicht nachgezogen.
 *
 * Nicht in diesem Spec (Obsidian, kein Obsidian im Testlauf): K6 (`node-cross-map-marker`, „Connections“), K7 (Klick öffnet die
 * Note), die Obsidian-Hälfte von K8. Sie stehen als Unit-Tests in `plugins/obsidian/src/canvas-cross-map-t882.test.ts` und
 * `plugins/obsidian/src/cross-map-target.test.ts`. Ein echter Obsidian-Lauf wäre `obsidian-navigator-t57.spec.ts`-Art
 * (`OBSIDIAN_BIN`) und ist für #882 nicht angelegt.
 * Nicht prüfbar über die API: die Byte-Gleichheit der Relationszeile im Markdown (die App-API liefert das geparste Dokument);
 * geprüft wird deshalb die gespeicherte Relation (Ziel und Beschriftung als Zeichenfolge) gegen den Ausgangswert. Die
 * Byte-Gleichheit belegen `packages/ui/src/components/cross-map-relations.test.ts` und
 * `plugins/obsidian/src/cross-map-target.test.ts`.
 *
 * Die Fälle warten nur auf sichtbare Wirkung. Testdaten (zwei Karten `e2e-t882-*`, ein Testkonto je Fall) legt jeder Fall selbst
 * an; die Karten werden am Ende gelöscht, das Testkonto bleibt (Löschen liefert am Testsystem 401).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = "Testpass12345";
const API_ORIGIN = (process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`).replace(/\/$/, "");
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

const SOURCE_TITLE = "T882 Quelle";
const GOAL_TITLE = "T882 Ziel-Titel";
const PLAN = "Plan";
const OTHER = "Ohne Relation";
const RESULT = "Ergebnis";
const LABEL = "liefert";

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface Maps {
  source: string;
  goal: string;
  /** The relation of "Plan" as it is stored. */
  relation: { target: string; label: string };
  /** A second node whose relation points at a node id that does not exist. */
  missingRelation: { target: string };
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
  const loginForm = page.locator('form[action="/api/auth/login"]');
  await expect(loginForm).toBeVisible();
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await loginForm.evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

function frontmatter(title: string, filename: string) {
  const now = new Date().toISOString();
  return ["---", `title: ${title}`, `id: ${filename.replace(/[^a-z0-9]/gi, "-")}`, `created: "${now}"`, `updated: "${now}"`, "---", ""];
}

async function post(request: APIRequestContext, filename: string, markdown: string) {
  const response = await request.post("/api/mindmaps", { headers: SAME_ORIGIN_HEADERS, data: { filename, markdown } });
  expect(response.ok(), `create ${filename}: ${response.status()}`).toBe(true);
}

type StoredNode = { id: string; title: string; metadata?: { relations?: Array<{ target: string; label?: string }> } };

/**
 * Die App speichert keine Knoten-ID-Kommentare (#560): beim Lesen leitet sie die IDs ab (`text-…`). Eine Relation muss deshalb
 * auf die ID zeigen, die die API für den Knoten liefert; die ID des Ziels wird nach dem Anlegen der Ziel-Karte gelesen.
 */
async function nodesOf(request: APIRequestContext, filename: string): Promise<StoredNode[]> {
  const response = await request.get(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
  expect(response.ok(), `read ${filename}: ${response.status()}`).toBe(true);
  const doc = (await response.json()) as { nodes: Record<string, StoredNode> };
  return Object.values(doc.nodes);
}

async function nodeIdOf(request: APIRequestContext, filename: string, title: string): Promise<string> {
  const found = (await nodesOf(request, filename)).filter((node) => node.title === title);
  expect(found, `Knoten „${title}“ in ${filename}`).toHaveLength(1);
  return found[0]!.id;
}

/** Die Ziel-Karte; `title` ist der Titel des Knotens „Ergebnis“, mit `storedId` samt ID-Kommentar. */
function goalMarkdown(goal: string, title: string, storedId?: string) {
  const comment = storedId ? ` <!-- bloommd:id=${storedId} -->` : "";
  return [...frontmatter(GOAL_TITLE, goal), `# ${GOAL_TITLE}`, "", `## ${title}${comment}`, ""].join("\n");
}

/** Gespeicherte Knoten-ID von „Ergebnis“ in der Fixture „wie aus Obsidian“ (K9b). */
const STORED_ID = "t882-ergebnis";

/**
 * Zwei Karten: „Quelle“ (Knoten „Plan“ mit Relation, „Fehlt“ mit Relation ins Leere, „Ohne Relation“) und „Ziel“ (Knoten „Ergebnis“).
 * Mit `storedId` trägt „Ergebnis“ einen `bloommd:id`-Kommentar (wie eine Obsidian-Notiz); ohne bleibt die ID abgeleitet.
 */
async function createMaps(request: APIRequestContext, caseId: string, storedId?: string): Promise<Maps> {
  const source = `e2e-t882-${caseId}-quelle-${runId}.md`;
  const goal = `e2e-t882-${caseId}-ziel-${runId}.md`;
  const meta = (relations: unknown[]) => `<!-- bloommd:meta=${JSON.stringify({ kind: "topic", relations })} -->`;
  await post(request, goal, goalMarkdown(goal, RESULT, storedId));
  const goalNodeId = await nodeIdOf(request, goal, RESULT);
  if (storedId) expect(goalNodeId, "die API liefert die gespeicherte bloommd:id des Ziels").toBe(storedId);
  const relation = { target: `${goal}#${goalNodeId}`, label: LABEL };
  const missingRelation = { target: `${goal}#t882-gibt-es-nicht` };
  await post(
    request,
    source,
    [
      ...frontmatter(SOURCE_TITLE, source),
      `# ${SOURCE_TITLE}`,
      "",
      `## ${PLAN} ${meta([relation])}`,
      "",
      `## Fehlt ${meta([missingRelation])}`,
      "",
      `## ${OTHER}`,
      "",
    ].join("\n"),
  );
  return { source, goal, relation, missingRelation };
}

async function removeMaps(request: APIRequestContext, maps: string[]) {
  for (const filename of maps) await request.delete(`/api/mindmaps/${encodeURIComponent(filename)}`, { headers: SAME_ORIGIN_HEADERS });
}

const nodeOf = (page: Page, title: string) => page.locator(`[data-node-label="${title}"]`).first();

async function openMap(page: Page, filename: string) {
  await page.getByTitle(/Open file browser|Datei-Browser/).click();
  await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`).press("Enter");
  await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${filename}"]`)).toBeVisible();
}

async function openEditor(page: Page, title: string) {
  await nodeOf(page, title).click();
  await page.getByTestId("node-action-open-editor").click();
  await expect(page.getByTestId("node-editor")).toBeVisible();
}

/** Karten und Konto anlegen, Quelle öffnen, `body` ausführen, Karten wieder löschen. */
async function withMaps(page: Page, request: APIRequestContext, caseId: string, body: (maps: Maps) => Promise<void>, storedId?: string) {
  const email = `e2e-t882-${caseId}-${runId}@bloommd.local`;
  await createAccount(request, email);
  const maps = await createMaps(request, caseId, storedId);
  // PATCH (Verschieben) ändert den Dateinamen der Ziel-Karte; beide Namen werden am Ende gelöscht.
  const cleanup = [maps.source, maps.goal];
  try {
    await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
    await login(page, email);
    await openMap(page, maps.source);
    await expect(nodeOf(page, PLAN)).toBeVisible();
    await body(maps);
  } finally {
    await removeMaps(request, cleanup);
  }
}

const entry = (page: Page) => page.getByTestId("node-cross-map-relation");

async function storedPlan(request: APIRequestContext, filename: string, title = PLAN) {
  const found = (await nodesOf(request, filename)).filter((node) => node.title === title);
  return found[0] ?? { id: "", title: "(nicht gefunden)" };
}

/** Seite neu laden (die Ziel-Karte wurde außerhalb der Sitzung geändert) und zur Quell-Karte zurückkehren. */
async function backToSource(page: Page, source: string) {
  await page.reload();
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
  const sourceTab = page.locator(`[data-testid="mindmap-tab"][data-filename="${source}"]`);
  if ((await sourceTab.count()) === 0) await openMap(page, source);
  else await sourceTab.click();
  await expect(nodeOf(page, PLAN)).toBeVisible();
}

test.describe("Relationen über Map-Grenzen: Anzeige in der App (#882)", () => {
  test("@t882 K1 Der Knoten „Plan“ zeigt die Verweis-Marke, ein Knoten ohne Relation nicht", async ({ page, request }) => {
    await withMaps(page, request, "k1", async () => {
      await expect(nodeOf(page, PLAN).getByTestId("node-cross-map-badge")).toBeVisible();
      await expect(nodeOf(page, OTHER).getByTestId("node-cross-map-badge")).toHaveCount(0);
    });
  });

  test("@t882 K2 K5 Panel: Eintrag mit „Ergebnis“ und „aus Ziel-Titel“, kein Hinweis „ungeklärt“", async ({ page, request }) => {
    await withMaps(page, request, "k2", async () => {
      await openEditor(page, PLAN);
      await expect(entry(page)).toHaveCount(1);
      await expect(entry(page)).toContainText(RESULT);
      await expect(entry(page)).toContainText(`aus ${GOAL_TITLE}`);
      await expect(entry(page)).toContainText(LABEL);
      await expect(entry(page)).toHaveAttribute("data-state", "ok");
      await expect(page.getByTestId("unresolved-node-references")).toHaveCount(0);
      await expect(page.getByTestId("node-editor")).not.toContainText("ungeklärt");
    });
  });

  test("@t882 K3 Klick auf den Eintrag öffnet die Ziel-Map, „Ergebnis“ ist ausgewählt", async ({ page, request }) => {
    await withMaps(page, request, "k3", async (maps) => {
      await openEditor(page, PLAN);
      await entry(page).click();
      await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${maps.goal}"]`)).toHaveAttribute("aria-selected", "true");
      await expect(nodeOf(page, RESULT)).toBeVisible();
      await expect(nodeOf(page, RESULT)).toHaveAttribute("data-selected", "true");
    });
  });

  test("@t882 K4 Fehlendes Ziel: „Ziel fehlt“, Klick wechselt die Map nicht", async ({ page, request }) => {
    await withMaps(page, request, "k4", async (maps) => {
      await openEditor(page, "Fehlt");
      await expect(entry(page)).toHaveCount(1);
      await expect(entry(page)).toHaveAttribute("data-state", "missing");
      await expect(entry(page)).toContainText("Ziel fehlt");
      await entry(page).click();
      await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${maps.source}"]`)).toHaveAttribute("aria-selected", "true");
      await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${maps.goal}"]`)).toHaveCount(0);
      await expect(nodeOf(page, "Fehlt")).toBeVisible();
    });
  });

  test("@t882 K8 Titel von „Plan“ ändern und speichern: die gespeicherte Relation bleibt unverändert", async ({ page, request }) => {
    await withMaps(page, request, "k8", async (maps) => {
      const before = await storedPlan(request, maps.source);
      expect(before.metadata?.relations).toEqual([maps.relation]);
      await nodeOf(page, PLAN).click();
      await nodeOf(page, PLAN).press("r");
      const input = page.getByTestId("node-rename-input");
      await expect(input).toBeVisible();
      await input.fill("Plan neu");
      await input.press("Enter");
      await expect(nodeOf(page, "Plan neu")).toBeVisible();
      await expect
        .poll(async () => (await storedPlan(request, maps.source, "Plan neu")).title, { timeout: 30_000 })
        .toBe("Plan neu");
      const after = await storedPlan(request, maps.source, "Plan neu");
      expect(after.metadata?.relations, "gespeicherte Relation nach dem Umbenennen").toEqual([maps.relation]);
      expect(JSON.stringify(after.metadata?.relations)).toBe(JSON.stringify([maps.relation]));
    });
  });

  test("@t882 K9a Ziel ohne gespeicherte ID umbenannt: „Ziel fehlt“, Klick wechselt die Map nicht, Relation unverändert", async ({ page, request }) => {
    await withMaps(page, request, "k9a", async (maps) => {
      const originalId = maps.relation.target.slice(maps.goal.length + 1);
      // „Ergebnis“ in der Ziel-Map umbenennen (die Karte öffnet über den Eintrag).
      await openEditor(page, PLAN);
      await entry(page).click();
      await expect(nodeOf(page, RESULT)).toHaveAttribute("data-selected", "true");
      await nodeOf(page, RESULT).press("r");
      const input = page.getByTestId("node-rename-input");
      await expect(input).toBeVisible();
      await input.fill("Ergebnis neu");
      await input.press("Enter");
      await expect(nodeOf(page, "Ergebnis neu")).toBeVisible();
      await expect
        .poll(async () => (await nodesOf(request, maps.goal)).some((node) => node.title === "Ergebnis neu"), { timeout: 30_000 })
        .toBe(true);
      // Ursache: ohne gespeicherte ID wird die ID aus Pfad und Titel abgeleitet und ändert sich mit dem Titel.
      expect(await nodeIdOf(request, maps.goal, "Ergebnis neu"), "abgeleitete ID nach dem Umbenennen").not.toBe(originalId);

      await backToSource(page, maps.source);
      await openEditor(page, PLAN);
      await expect(entry(page)).toHaveCount(1);
      await expect(entry(page)).toHaveAttribute("data-state", "missing");
      await expect(entry(page)).toContainText("Ziel fehlt");
      await entry(page).click();
      await expect(page.locator(`[data-testid="mindmap-tab"][data-filename="${maps.source}"]`)).toHaveAttribute("aria-selected", "true");
      expect((await storedPlan(request, maps.source)).metadata?.relations, "Relation nach dem Umbenennen des Ziels").toEqual([maps.relation]);
    });
  });

  test("@t882 K9b Ziel mit gespeicherter bloommd:id umbenannt: neuer Titel, Zustand ok, Relation unverändert", async ({ page, request }) => {
    await withMaps(
      page,
      request,
      "k9b",
      async (maps) => {
        expect(maps.relation.target).toBe(`${maps.goal}#${STORED_ID}`);
        // Umbenennen wie in Obsidian: neuer Titel, der ID-Kommentar bleibt stehen.
        const put = await request.put(`/api/mindmaps/${encodeURIComponent(maps.goal)}`, {
          headers: SAME_ORIGIN_HEADERS,
          data: { markdown: goalMarkdown(maps.goal, "Ergebnis neu", STORED_ID), overwrite: true },
        });
        expect(put.ok(), `rename node in ${maps.goal}: ${put.status()}`).toBe(true);
        expect(await nodeIdOf(request, maps.goal, "Ergebnis neu"), "die gespeicherte ID bleibt beim Umbenennen erhalten").toBe(STORED_ID);

        await backToSource(page, maps.source);
        await openEditor(page, PLAN);
        await expect(entry(page)).toHaveCount(1);
        await expect(entry(page)).toContainText("Ergebnis neu");
        await expect(entry(page)).toHaveAttribute("data-state", "ok");
        await expect(entry(page)).not.toContainText("Ziel fehlt");
        await expect(page.getByTestId("unresolved-node-references")).toHaveCount(0);
        expect((await storedPlan(request, maps.source)).metadata?.relations, "Relation nach dem Umbenennen des Ziels").toEqual([maps.relation]);
      },
      STORED_ID,
    );
  });

  test("@t882 K9c Ziel-Map verschoben: „Ziel fehlt“, Relation nicht nachgezogen", async ({ page, request }) => {
    await withMaps(page, request, "k9c", async (maps) => {
      // Ziel-Map verschieben (Dateiname ändern), danach die Quelle neu laden: die Karte ist unter dem gespeicherten Pfad nicht mehr da.
      const moved = maps.goal.replace(/\.md$/, "-verschoben.md");
      const patch = await request.patch(`/api/mindmaps/${encodeURIComponent(maps.goal)}`, { headers: SAME_ORIGIN_HEADERS, data: { newFilename: moved } });
      expect(patch.ok(), `rename ${maps.goal}: ${patch.status()}`).toBe(true);
      try {
        await backToSource(page, maps.source);
        await openEditor(page, PLAN);
        await expect(entry(page)).toHaveAttribute("data-state", "missing");
        await expect(entry(page)).toContainText("Ziel fehlt");
        expect((await storedPlan(request, maps.source)).metadata?.relations, "Relation nach dem Verschieben des Ziels").toEqual([maps.relation]);
      } finally {
        await removeMaps(request, [moved]);
      }
    });
  });
});
