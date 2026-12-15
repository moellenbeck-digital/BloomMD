import { expect, test } from "@playwright/test";

for (const locale of [
  { path: "/", available: "Heute nutzbar", pilot: "Pilot (ab 22.12.2026)", notYet: "Noch nicht verfügbar", roadmap: "/roadmap", desktop: "/download" },
  { path: "/en", available: "Available today", pilot: "Pilot (from Dec 22, 2026)", notYet: "Not yet available", roadmap: "/en/roadmap", desktop: "/download?lang=en" },
] as const) {
  test(`${locale.path} separates shipped product from pilot and not yet available @t1031`, async ({ page }) => {
    await page.goto(locale.path);

    const vision = page.locator("#vision");
    await expect(vision.getByText(locale.available, { exact: true })).toBeVisible();
    await expect(vision.getByText(locale.pilot, { exact: true })).toBeVisible();
    await expect(vision.getByText(locale.notYet, { exact: true })).toBeVisible();
    await expect(vision.getByRole("link", { name: /Roadmap/i })).toHaveAttribute("href", locale.roadmap);

    await expect(page.getByRole("link", { name: /Desktop herunterladen|Download desktop/i }).first()).toHaveAttribute("href", locale.desktop);
    await expect(page.locator("#templates article")).toHaveCount(3);
  });
}

// #1031: the website states honestly what of the knowledge layer is usable on production. Wording follows the three
// tiers; keyword search is a pilot with invented test sources, everything else named is not available.
const tiers = [
  {
    name: "DE",
    homePath: "/",
    roadmapPath: "/roadmap",
    available: "Heute nutzbar",
    pilotDate: "22.12.2026",
    semantic: "Semantische und hybride Suche",
    today: ["Strg+K", "Verantwortliche/r (owner)", "Prüfdatum (review_by)", "Freigabestatus", "Team-Bereiche", "Lesegrenze für Agent-Tokens", "bloommd-wiki ab 0.4.6"],
    pilot: ["Pilot (ab 22.12.2026)", "Stichwortsuche", "erfundene Testquellen"],
    notYet: ["Noch nicht verfügbar", "Semantische und hybride Suche", "Kommt nach dem Pilot", "Öffentliches Wiki", "Wiki-Vorschläge"],
    stale: [/Richtung, keine bereits ausgelieferten Funktionen/, /In Prüfung/, /Interner Pilot/],
  },
  {
    name: "EN",
    homePath: "/en",
    roadmapPath: "/en/roadmap",
    available: "Available today",
    pilotDate: "Dec 22, 2026",
    semantic: "Semantic and hybrid search",
    today: ["Ctrl+K", "owner and review date (review_by)", "approval status", "team areas", "read limit for agent tokens", "bloommd-wiki 0.4.6 or later"],
    pilot: ["Pilot (from Dec 22, 2026)", "keyword search", "invented test sources"],
    notYet: ["Not yet available", "Semantic and hybrid search", "Comes after the pilot", "Public wiki", "Wiki suggestions"],
    stale: [/a direction, not features already shipped/, /Exploring/, /Internal pilot/],
  },
] as const;

for (const tier of tiers) {
  test(`${tier.homePath} names what is usable, pilot and not yet available @t1031`, async ({ page }) => {
    await page.goto(tier.homePath);
    const vision = page.locator("#vision");
    const text = (await vision.innerText()).replace(/\s+/g, " ");
    for (const phrase of [...tier.today, ...tier.pilot, ...tier.notYet]) {
      expect(text.toLowerCase(), phrase).toContain(phrase.toLowerCase());
    }
    for (const stale of tier.stale) expect(text).not.toMatch(stale);
    // Not-yet items must come after the "not yet available" label, i.e. never in the shipped card.
    const labelIndex = text.indexOf(tier.notYet[0]);
    expect(text.indexOf(tier.notYet[1])).toBeGreaterThan(labelIndex);
  });

  test(`${tier.roadmapPath} uses the same three tiers as the homepage @t1031`, async ({ page }) => {
    await page.goto(tier.roadmapPath);
    const vision = page.locator("section", { has: page.locator("#knowledge-vision-title") });
    for (const label of [tier.available, tier.pilot[0], tier.notYet[0]]) {
      await expect(vision.getByRole("heading", { name: label, level: 3 }).first()).toBeVisible();
    }
    const text = (await vision.innerText()).replace(/\s+/g, " ").toLowerCase();
    expect(text).toContain(tier.pilotDate.toLowerCase());
    expect(text).toContain(tier.semantic.toLowerCase());
    expect(text).not.toMatch(/keine bereits verfügbaren funktionen|not features already available|w0 ·/);
  });
}

for (const news of [
  { path: "/news/wissensplattform-roadmap", needle: "Noch nicht verfügbar", pilot: "22.12.2026" },
  { path: "/news/wissensplattform-auf-der-startseite", needle: "noch nicht verfügbar", pilot: "22.12.2026" },
  { path: "/en/news/wissensplattform-roadmap", needle: "Not yet available", pilot: "Dec 22, 2026" },
  { path: "/en/news/knowledge-platform-on-the-homepage", needle: "not yet available", pilot: "Dec 22, 2026" },
]) {
  test(`${news.path} states the pilot date and what is not yet available @t1031`, async ({ page }) => {
    await page.goto(news.path);
    const main = page.locator("main");
    await expect(main).toContainText(news.pilot);
    await expect(main).toContainText(news.needle);
    await expect(main).not.toContainText(/Learnings-Pilot|learnings pilot/);
  });
}
