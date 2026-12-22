import { expect, test, type Locator } from "@playwright/test";

// #1031 (tester): Ergänzung zu vision-landing.spec.ts. Prüft je Kriterium des Tickets, dass die Inhalte in der
// richtigen Stufe stehen („Heute nutzbar“ / „Pilot“ / „Noch nicht verfügbar“), nicht nur irgendwo im Abschnitt.
// Nicht prüfbar per Oberflächentest: der Vergleich der Preis-/Tarifangaben mit main (Diff-Prüfung am PR, siehe Test-PR).

const locales = [
  {
    name: "DE",
    home: "/",
    roadmap: "/roadmap",
    news: ["/news/wissensplattform-roadmap", "/news/wissensplattform-auf-der-startseite"],
    available: "Heute nutzbar",
    pilot: "Pilot (ab 22.12.2026)",
    notYet: "Noch nicht verfügbar",
    today: [/Strg\+K/, /Verantwortliche\/r \(owner\)/, /Prüfdatum \(review_by\)/, /Freigabestatus/, /Team-Bereiche/, /Rechte je Agent/, /Lesegrenze für Agent-Tokens/, /Prüfung vor und nach der Arbeit/],
    pilotItems: [/Stichwortsuche/, /Zitat/, /erfunden\w* Testquellen/],
    notYetTerms: /semantisch|hybrid|öffentliches wiki|wiki-vorschläge/i,
    notYetAnswer: /noch nicht verfügbar|nach dem Pilot|ausgeschaltet/i,
    removed: [/Richtung, keine bereits ausgelieferten Funktionen/, /In Prüfung/],
    priceWords: /preis|tarif|€|kostenlos|\beur\b/i,
  },
  {
    name: "EN",
    home: "/en",
    roadmap: "/en/roadmap",
    news: ["/en/news/wissensplattform-roadmap", "/en/news/knowledge-platform-on-the-homepage"],
    available: "Available today",
    pilot: "Pilot (from Dec 22, 2026)",
    notYet: "Not yet available",
    today: [/Ctrl\+K/, /owner and review date \(review_by\)/, /approval status/, /team areas/, /rights per agent/, /read limit for agent tokens/, /checks before and after the work/],
    pilotItems: [/keyword search/, /citations/, /invented test sources/],
    notYetTerms: /semantic|hybrid|public wiki|wiki suggestions/i,
    notYetAnswer: /not yet available|after the pilot|switched off|off on production/i,
    removed: [/a direction, not features already shipped/, /Exploring/],
    priceWords: /price|pricing|tariff|€|free of charge|\beur\b/i,
  },
] as const;

const flat = async (l: Locator) => (await l.innerText()).replace(/\s+/g, " ").trim();

// Cards are found by their text, not by their position in the tree: the innermost `div` below `scope` that contains
// `inner` (no `div` inside it contains `inner` as well). An extra wrapper around the whole card or between card and
// grid does not matter; only a wrapper around the label alone would. Several matches (e.g. two cards with the
// same label) come back in document order.
const cardsWith = (scope: Locator, inner: Locator) =>
  scope.locator("div").filter({ has: inner }).filter({ hasNot: scope.page().locator("div", { has: inner }) });
const cardOf = (scope: Locator, label: string) => cardsWith(scope, scope.page().getByText(label, { exact: true }));

for (const l of locales) {
  test(`${l.home} Startseite: jede Aussage steht in der richtigen Stufe (${l.name}) @t1031`, async ({ page }) => {
    await page.goto(l.home);
    const vision = page.locator("#vision");
    const todayCard = cardOf(vision, l.available);
    const pilotCard = cardOf(vision, l.pilot);
    const notYetBlock = cardOf(vision, l.notYet);

    const today = await flat(todayCard);
    for (const item of l.today) expect(today, `Heute nutzbar: ${item}`).toMatch(item);
    expect(today, "Heute nutzbar nennt nichts Nicht-Verfügbares").not.toMatch(l.notYetTerms);

    const pilot = await flat(pilotCard);
    expect(pilot).toContain("22");
    for (const item of l.pilotItems) expect(pilot, `Pilot: ${String(item)}`).toMatch(item);
    expect(pilot, "Pilot nennt nichts Nicht-Verfügbares").not.toMatch(l.notYetTerms);

    const notYet = await flat(notYetBlock);
    expect(notYet).toMatch(/semantic|semantisch/i);
    expect(notYet).toMatch(/hybrid/i);
    expect(notYet).toMatch(/public wiki|öffentliches wiki/i);
    expect(notYet).toMatch(/wiki suggestions|wiki-vorschläge/i);

    // Jedes Vorkommen im ganzen Abschnitt liegt im „Noch nicht verfügbar“-Block.
    const all = await flat(vision);
    const countIn = (s: string) => (s.match(new RegExp(l.notYetTerms.source, "gi")) ?? []).length;
    const intro = await flat(vision.locator("p").nth(1));
    expect(countIn(all)).toBe(countIn(notYet) + countIn(intro));
    // Im Einleitungstext (außerhalb der Karten) stehen die Begriffe nur mit Vorbehalt.
    if (l.notYetTerms.test(intro)) expect(intro).toMatch(l.notYetAnswer);

    for (const gone of l.removed) expect(await flat(page.locator("main")), `entfernt: ${String(gone)}`).not.toMatch(gone);
  });

  test(`${l.roadmap} Roadmap: Stufen, Nicht-Verfügbares nur unter „${l.notYet}“ (${l.name}) @t1031`, async ({ page }) => {
    await page.goto(l.roadmap);
    const vision = page.locator("section", { has: page.locator("#knowledge-vision-title") });
    const cards = cardsWith(vision, page.locator("h3"));
    const count = await cards.count();
    expect(count).toBe(4);
    const headings: string[] = [];
    for (let i = 0; i < count; i++) {
      const card = cards.nth(i);
      const heading = ((await card.locator("h3").textContent()) ?? "").trim();
      headings.push(heading);
      const text = await flat(card);
      if (l.notYetTerms.test(text)) expect(heading, `Karte mit Nicht-Verfügbarem: ${text}`).toBe(l.notYet);
    }
    expect(headings.slice(0, 2)).toEqual([l.available, l.pilot]);
    expect(headings.slice(2)).toEqual([l.notYet, l.notYet]);
    const today = await flat(cards.nth(0));
    expect(today).toMatch(l.today[0]);
    const pilot = await flat(cards.nth(1));
    for (const item of l.pilotItems) expect(pilot).toMatch(item);

    const visionText = await flat(vision);
    for (const gone of l.removed) expect(visionText, `Wissensschicht ohne ${String(gone)}`).not.toMatch(gone);
    expect(visionText).not.toMatch(/Jetzt prüfen|Validate now/);
  });

  for (const path of l.news) {
    test(`${path} News: Nicht-Verfügbares nur mit Vorbehalt (${l.name}) @t1031`, async ({ page }) => {
      await page.goto(path);
      const text = await flat(page.locator("main"));
      const sentences = text.split(/(?<=[.!?])\s+/);
      const hits = sentences.filter((s) => l.notYetTerms.test(s));
      expect(hits.length, "News nennt die nicht verfügbaren Funktionen").toBeGreaterThan(0);
      for (const s of hits) expect(s, `Satz ohne Vorbehalt: ${s}`).toMatch(l.notYetAnswer);
      for (const gone of l.removed) expect(text).not.toMatch(gone);
      expect(text).not.toMatch(l.priceWords);
    });
  }

  test(`${l.home} Preis- und Tarifangaben nicht in der Wissensschicht-Darstellung (${l.name}) @t1031`, async ({ page }) => {
    await page.goto(l.home);
    expect(await flat(page.locator("#vision"))).not.toMatch(l.priceWords);
    // Bestehende Aussage zum Testaccount (sichtbar, keine Preise) bleibt unverändert.
    await expect(page.locator("main")).toContainText(l.name === "DE" ? "30 Tage kostenlos ab E-Mail-Bestätigung" : /30 days/i);
  });
}
