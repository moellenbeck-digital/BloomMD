/**
 * Ticket #556 — Desktop: Autosave unter „Hilfe und Einstellungen“ ein- und ausschalten. Alle Fälle tragen @t556.
 *
 * Die native Desktop-App (Electrobun) läuft nicht im Browser des Testsystems. Der Desktop-Teil führt deshalb die echte
 * Desktop-`App` (Toolbar, Yjs-Store, `useDesktopAutosave`) in den Bun-Tests mit @t556 aus
 * (`packages/desktop/src/mainview/create-file-flow.test.ts`, happy-dom; nur Leinwand und native RPC sind ersetzt, die
 * Datei liegt in einem Temp-Ordner) und liest das Ergebnis ab. Der Web-Teil klickt die echte Web-App im Browser.
 *
 * Fälle:
 *  K1 Desktop: Schalter „Automatisch speichern“ (`menuitemcheckbox`, standardmäßig an), Status „Autosave an“; aus: nach der
 *     Schreibpause bleibt die Datei unverändert, Status „Ungespeicherte Änderungen · Autosave aus“, manuelles Speichern
 *     schreibt; Sichern vor Datei-/Kontextwechsel und beim Fensterwechsel bleibt; Wahl überlebt einen Neustart; wieder an
 *     speichert nach der Schreibpause; Cloud-Verbindung hat weder Schalter noch Autosave-Beschriftung.
 *  K2 Web-App: Menü „Hilfe und Einstellungen“ ohne Autosave-Schalter, keine Autosave-Statusanzeige.
 *  K3 Web und Obsidian: Die Toolbar zeigt den Schalter nur, wenn der Host die optionale Prop `autosave` übergibt; nur die
 *     Desktop-App tut das (Quellprüfung der Toolbar-Verwender in diesem Repo plus Toolbar-Test ohne Prop). Das Obsidian-Plugin
 *     liegt nicht in diesem Repo und bleibt unverändert.
 *
 * Nicht prüfbar ohne native Umgebung (nicht als bestanden gewertet): das Verhalten im laufenden nativen Fenster
 * (Neustart der echten App, echtes Schließen). Ersatz: Remount der App mit demselben localStorage, Fenster-Blur.
 * Lauf: `--grep @t556`, Testsystem-Config mit beliebiger `PLAYWRIGHT_BASE_URL`.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../..");
const PASSWORD = "Testpass12345";
const API_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_PORT ?? "3211"}`;
const SAME_ORIGIN_HEADERS = { Origin: API_ORIGIN };

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".next") continue;
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) walk(file, out);
    else if (/\.(tsx?|jsx?)$/.test(name) && !/\.test\./.test(name)) out.push(file);
  }
  return out;
}

test("K1 Desktop-App: Autosave-Schalter, Status, Sicherungen und Neustart @t556", () => {
  const result = spawnSync("bun", ["test", "src/mainview/create-file-flow.test.ts", "src/mainview/autosave-status-text.test.ts", "-t", "@t556"], {
    cwd: path.join(REPO_ROOT, "packages/desktop"),
    encoding: "utf8",
    timeout: 240_000,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  if (result.error) throw result.error;
  // eslint-disable-next-line no-control-regex
  const output = `${result.stdout}\n${result.stderr}`.replace(/\u001b\[[0-9;]*m/g, "");
  expect(result.status, output.slice(-3000)).toBe(0);
  const passed = [...output.matchAll(/^\(pass\) @t556 (.+?) \[/gm)].map((match) => match[1]);
  for (const expected of [
    "Autosave is on by default",
    "Autosave off: no timed save",
    "Autosave preference survives an App remount",
    "Autosave off still saves before the document is left",
    "Autosave off cannot bypass the save guard",
    "Autosave off retains the early safety save",
    "Autosave off does not switch off cloud saving",
  ]) {
    expect(passed.some((name) => name.startsWith(expected)), `Fall fehlt oder rot: ${expected}`).toBe(true);
  }
  expect(output).not.toMatch(/^\(fail\)/m);
});

test("K2 Web-App: kein Autosave-Schalter im Menü „Hilfe und Einstellungen“ @t556", async ({ page, request }) => {
  const email = `e2e-t556-${Date.now()}-${Math.random().toString(36).slice(2)}@bloommd.local`;
  const signup = await request.post("/api/auth/signup", {
    headers: SAME_ORIGIN_HEADERS,
    form: { name: "Autosave E2E", email, password: PASSWORD, acceptTerms: "1", next: "/app" },
    maxRedirects: 0,
  });
  expect(signup.status()).toBe(303);
  await page.addInitScript(() => window.localStorage.setItem("bloommd_onboarding_seen", "1"));
  await page.goto("/login?next=/app", { waitUntil: "domcontentloaded" });
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.locator('form[action="/api/auth/login"]').evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page).toHaveURL((url) => url.pathname === "/app");
  await expect(page.locator("#mindmap-canvas")).toBeVisible();

  await page.getByTestId("toolbar-help-menu").click();
  await expect(page.getByTestId("toolbar-about")).toBeVisible();
  await expect(page.getByTestId("toolbar-autosave")).toHaveCount(0);
  await expect(page.getByRole("menuitemcheckbox", { name: /Automatisch speichern|Save automatically/ })).toHaveCount(0);
  await expect(page.getByTestId("autosave-status")).toHaveCount(0);
});

test("K3 nur die Desktop-App übergibt die Prop autosave (Web und Obsidian nicht) @t556", () => {
  const users = [
    ...walk(path.join(REPO_ROOT, "apps")),
    ...walk(path.join(REPO_ROOT, "packages")),
  ].filter((file) => /<Toolbar[\s>]/.test(readFileSync(file, "utf8")) && !file.endsWith("Toolbar.tsx"));
  expect(users.map((file) => path.relative(REPO_ROOT, file)).sort()).toEqual(["apps/app/src/app/app/page.tsx", "packages/desktop/src/mainview/App.tsx"]);
  const withAutosave = users.filter((file) => /<Toolbar[^]{0,1500}?\bautosave=\{/.test(readFileSync(file, "utf8")));
  expect(withAutosave.map((file) => path.relative(REPO_ROOT, file))).toEqual(["packages/desktop/src/mainview/App.tsx"]);
});
