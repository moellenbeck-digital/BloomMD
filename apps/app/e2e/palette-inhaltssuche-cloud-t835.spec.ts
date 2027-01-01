/**
 * Ticket #835, Rechtegrenze (Testmarke @t835): Die Befehlspalette durchsucht in der Cloud nur Karten, die die angemeldete Person
 * sehen darf. Echte Konten, echte Datenbank, kein Anmelde-Bypass (`playwright.agent-gate-t599.config.ts`, CI-Job `full-e2e`).
 *
 * Aus Sicht des Benutzers prüfbar:
 * - K2: Person A findet ein Wort aus dem Text ihrer Karte. Person B findet es nicht, und die Karte von A bleibt für B auch mit
 *   der Workspace-ID von A verschlossen.
 *
 * Die beiden Konten bleiben bestehen: Die Datenbank dieser Config ist ein Wegwerf-Stand, und Kontolöschungen sind je Stunde
 * begrenzt. Das Kontingent des Laufs bleibt den Fällen, die ihr Aufräumen prüfen.
 */
import { expect, test, type Page } from "@playwright/test";
import { latestLink } from "./fixtures/mail-outbox";
import { clientAddressHeaders } from "./fixtures/client-address";

const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_AGENT_GATE_PORT ?? "3599"}`;
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const WORD = `Fahrkarten${run}`;

async function signIn(page: Page, email: string) {
  const from = clientAddressHeaders();
  const signup = await page.request.post("/api/auth/signup", { headers: { Origin: API_ORIGIN, ...from }, form: { name: "T835", email, password: PASSWORD, acceptTerms: "1", next: "/app", website: "", formStartedAt: String(Date.now() - 2_000) }, maxRedirects: 0 });
  expect(signup.status()).toBe(303);
  await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `Bestätigungsmail an ${email}`, timeout: 15_000 }).not.toBeNull();
  await page.route("**/api/auth/verify-email*", (route) => route.continue({ headers: { ...route.request().headers(), ...from } }));
  await page.goto((await latestLink(email, "/api/auth/verify-email"))!);
  const loggedIn = await page.request.post("/api/auth/login", { headers: { Origin: API_ORIGIN, ...from }, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
  expect(loggedIn.status()).toBe(303);
  await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
  await page.goto("/app", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#mindmap-canvas")).toBeVisible();
}

async function search(page: Page, query: string) {
  // If the palette stays closed, the job log must say why: no key, key not handled, or closed again.
  // The listener runs in the bubble phase, so the app's capture listener has already run.
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { t835Seen: seen });
    window.addEventListener("keydown", (event) => {
      if (event.key.toLowerCase() === "k") seen.push(`key handled=${event.defaultPrevented} target=${(event.target as HTMLElement).tagName}`);
    });
    new MutationObserver(() => {
      if (document.querySelector("[data-testid='command-palette']") && !seen.includes("opened")) seen.push("opened");
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press("Control+K");
  try {
    await expect(page.getByTestId("command-palette")).toBeVisible();
  } catch (error) {
    console.log("t835 palette:", await page.evaluate(() => JSON.stringify((window as unknown as { t835Seen?: string[] }).t835Seen ?? "page replaced")));
    throw error;
  }
  await page.getByTestId("command-palette-input").fill(query);
}

test("@t835 K2: die Befehlspalette findet nur Karteninhalte, die die Person sehen darf", async ({ page, browser }) => {
  const emailA = `e2e-t835-a-${run}@bloommd.local`;
  const emailB = `e2e-t835-b-${run}@bloommd.local`;
  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  try {
    await signIn(page, emailA);
    const markdown = ["---", `title: T835 Reisen ${run}`, "---", "", `# T835 Reisen ${run}`, "", "## Dienstreisen", "", `${WORD} bucht das Sekretariat.`, ""].join("\n");
    const created = await page.request.post("/api/mindmaps", { headers: { Origin: API_ORIGIN }, data: { filename: `e2e-t835-${run}.md`, markdown } });
    expect(created.ok(), await created.text()).toBe(true);
    const listed = (await (await page.request.get("/api/mindmaps")).json()) as { storageMode: string; workspace: { id: string }; files: Array<{ filename: string }> };
    expect(listed.storageMode).toBe("database");

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("#mindmap-canvas")).toBeVisible();
    await search(page, WORD);
    await expect(page.getByTestId("command-palette-item-content").first()).toContainText(`${WORD} bucht das Sekretariat.`);

    await signIn(pageB, emailB);
    await search(pageB, WORD);
    const results = pageB.locator("#command-palette-results");
    await expect(results).toContainText("Keine Treffer gefunden.");
    await expect(pageB.getByTestId("command-palette-content-status")).toHaveCount(0);
    await expect(pageB.getByTestId("command-palette-item-content")).toHaveCount(0);

    const foreign = await pageB.request.get(`/api/mindmaps/${encodeURIComponent(listed.files[0]!.filename)}?workspace=${listed.workspace.id}`);
    expect(foreign.ok()).toBe(false);
    expect(await foreign.text()).not.toContain(WORD);
  } finally {
    await contextB.close();
  }
});
