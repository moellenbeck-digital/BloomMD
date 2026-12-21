/**
 * Ticket #208 — Begrenzung der öffentlichen Link-Vorschau (`GET /api/link-preview?url=…`) gegen den echten Endpunkt.
 * Alle Fälle tragen @t208. Läuft nur mit `bun run test:e2e:link-preview-rate-limit` (eigener Server ohne E2E-Bypass,
 * siehe `playwright.link-preview-rate-limit.config.ts`): Im Standard-Stack schaltet der Bypass die Begrenzung ab.
 *
 * Kein Zugriff nach außen: Jede Anfrage nennt ein privates Ziel (`127.0.0.1`), das die Route mit 422 ablehnt, bevor
 * irgendeine Verbindung entsteht. „Unterhalb der Grenze“ heißt hier also 422 (abgelehnt, aber nicht begrenzt), nie 429.
 * Ein echtes 200 bräuchte ein öffentliches Ziel; das ist in der CI tabu und deckt der Bun-Test
 * `src/app/api/link-preview/route.test.ts` mit ersetztem Transport ab.
 *
 * Clients werden über den letzten `X-Forwarded-For`-Eintrag unterschieden (so zählt `clientAddress`, wenn ein Proxy
 * davorsteht). Jeder Fall nutzt eigene, unbenutzte Adressen aus 198.18.0.0/15 (Benchmark-Bereich, nie ein echter Client).
 * Das Fenster ist eine feste UTC-Minute: Jede Serie beginnt früh im Fenster, damit sie nicht über zwei Fenster läuft.
 *
 * Nicht abgedeckt: ein echter Proxy davor (hier setzt der Test den Header selbst; das beweist die Regel, nicht die
 * Proxy-Kette des Testsystems) und die Variante mit Konto (braucht Datenbank; Bun-Test `route.test.ts`).
 */
import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${process.env.PLAYWRIGHT_LINK_PREVIEW_RATE_LIMIT_PORT ?? "3515"}`;
/** Anonymous allowance per client address and minute (`LINK_PREVIEW_RATE_LIMIT.anonymousPerSource`). */
const ANONYMOUS_LIMIT = 30;
const PRIVATE_TARGET = "http://127.0.0.1:3000/app";

let api: APIRequestContext;

function randomAddress() {
  return `198.${18 + Math.floor(Math.random() * 2)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
}

/** `forwarded` entries come before the client address, the way a proxy chain appends its own entry last. */
function preview(address: string, options: { forwarded?: string; target?: string | null } = {}) {
  const target = options.target === undefined ? PRIVATE_TARGET : options.target;
  const path = target === null ? "/api/link-preview" : `/api/link-preview?url=${encodeURIComponent(target)}`;
  return api.get(path, { headers: { "X-Forwarded-For": options.forwarded ? `${options.forwarded}, ${address}` : address } });
}

/** Start early in a fixed UTC minute so that a whole series counts in one window. */
async function startInFreshWindow() {
  const elapsed = Date.now() % 60_000;
  if (elapsed > 15_000) await new Promise((resolve) => setTimeout(resolve, 60_000 - elapsed + 500));
}

async function burst(address: string, count: number, forwarded?: () => string) {
  const responses: APIResponse[] = [];
  for (let i = 0; i < count; i += 1) responses.push(await preview(address, { forwarded: forwarded?.() }));
  return responses;
}

async function expectServedNotLimited(responses: APIResponse[]) {
  for (const response of responses) expect(response.status(), await response.text()).toBe(422);
}

test.describe("Link-Vorschau Begrenzung @t208", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async ({ playwright }) => {
    api = await playwright.request.newContext({ baseURL: BASE_URL });
  });

  test.afterAll(async () => {
    await api.dispose();
  });

  test("bis zur Grenze: 30 Anfragen eines Clients werden bearbeitet, die 31. ist 429 mit Retry-After, nach dem Fenster wieder angenommen @t208", async () => {
    // Fensterstart (bis 45 s) + Wartezeit bis zum Fensterende (bis 60 s).
    test.setTimeout(150_000);
    await startInFreshWindow();
    const address = randomAddress();
    const responses = await burst(address, ANONYMOUS_LIMIT + 1);

    // Unterhalb der Grenze: abgelehnt wegen des privaten Ziels (422), nicht begrenzt. Es gab keine ausgehende Verbindung.
    await expectServedNotLimited(responses.slice(0, ANONYMOUS_LIMIT));

    const limited = responses[ANONYMOUS_LIMIT]!;
    expect(limited.status()).toBe(429);
    const retryAfter = Number(limited.headers()["retry-after"]);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(limited.headers()["cache-control"]).toContain("no-store");

    // Der Body nennt weder Adresse noch angefragtes Ziel.
    expect(limited.headers()["content-type"]).toContain("application/json");
    const text = await limited.text();
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["error"]);
    expect(typeof body.error).toBe("string");
    expect(text).not.toContain(address);
    expect(text).not.toContain("127.0.0.1");

    // Der Client bleibt bis zum Ende des Fensters begrenzt ...
    expect((await preview(address)).status()).toBe(429);

    // ... und wird nach Ablauf des Fensters (Retry-After) wieder angenommen: 422 = wegen des privaten Ziels abgelehnt, nicht begrenzt.
    await new Promise((resolve) => setTimeout(resolve, (retryAfter + 1) * 1000));
    expect((await preview(address)).status()).toBe(422);
  });

  test("die Begrenzung zählt vor der URL-Prüfung: auch ohne url-Parameter ist die 31. Anfrage 429 @t208", async () => {
    await startInFreshWindow();
    const address = randomAddress();
    // 400 = zu wenig Angaben, aber gezählt.
    for (let i = 0; i < ANONYMOUS_LIMIT; i += 1) expect((await preview(address, { target: null })).status()).toBe(400);
    expect((await preview(address, { target: null })).status()).toBe(429);
    // Ein gültig geformtes Ziel desselben Clients ist ebenfalls begrenzt.
    expect((await preview(address)).status()).toBe(429);
  });

  test("hinter dem Proxy: je Client-Adresse (letzter X-Forwarded-For-Eintrag), ein zweiter Client ist nicht betroffen @t208", async () => {
    await startInFreshWindow();
    const clientA = randomAddress();
    const clientB = randomAddress();

    const responsesA = await burst(clientA, ANONYMOUS_LIMIT + 1);
    expect(responsesA[ANONYMOUS_LIMIT]!.status()).toBe(429);

    // A ist begrenzt, B hat seine volle Menge und wird erst mit der 31. Anfrage begrenzt.
    await expectServedNotLimited(await burst(clientB, ANONYMOUS_LIMIT));
    expect((await preview(clientB)).status()).toBe(429);
    expect((await preview(clientA)).status()).toBe(429);
  });

  test("ein vorangestellter, wechselnder X-Forwarded-For-Eintrag umgeht die Begrenzung nicht @t208", async () => {
    await startInFreshWindow();
    const address = randomAddress();
    let counter = 0;
    const forged = () => `203.0.113.${((counter += 1) % 250) + 1}`;
    const responses = await burst(address, ANONYMOUS_LIMIT + 1, forged);
    expect(responses[ANONYMOUS_LIMIT]!.status()).toBe(429);
    expect((await preview(address, { forwarded: "203.0.113.250" })).status()).toBe(429);

    // Umgekehrt: Wer nur den ersten Eintrag mit einem begrenzten Client teilt, wird nicht mitbegrenzt.
    const other = randomAddress();
    expect((await preview(other, { forwarded: address })).status()).toBe(422);
  });
});
