import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { exportWikiBundle } from "./wiki-export";

const NOW = new Date("2026-03-01T12:00:00Z");

const ALPHA = `---
type: concept
title: Alpha
tags: [core]
generated:
  by: agent-1
  at: "2026-01-01"
verified:
  by: alice
  at: "2026-01-02"
stale_after: "2026-02-01"
sources:
  - resource: https://example.com/doc
    id: src-1
    title: Doc
    contentHash: "sha256:aaa"
---
# Alpha

Intro with **bold**, *italic* and \`code\`.

- first
- second
  - nested

See [[Beta]], [[Missing page]] and ![diagram](assets/diagram.png).
[external](https://example.com/x) ![remote](https://example.com/p.png)

<script>window.__pwned = 1</script>
<img src="x" onerror="window.__pwned = 1">
[js](javascript:window.__pwned=1)
![data](data:text/html;base64,PHNjcmlwdD4=)
[traversal](../../secret.png)
`;

const BETA = `---
type: concept
title: Beta
status: draft
---
# Beta

Back to [Alpha](alpha.md).
`;

let sandbox = "";
let out = "";
const windows: Window[] = [];

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "bloommd-wiki-browser-"));
  const bundle = join(sandbox, "bundle");
  out = join(sandbox, "out");
  await mkdir(join(bundle, "concepts/assets"), { recursive: true });
  await writeFile(join(bundle, "index.md"), `---\ntype: index\ntitle: Test Wiki\nokf_version: "0.2"\n---\n# Test Wiki\n\n- [Alpha](./concepts/alpha.md)\n- [Beta](./concepts/beta.md)\n`);
  await writeFile(join(bundle, "log.md"), `---\ntype: log\n---\n# Wiki log\n\n## 2026-01-01\n- created the wiki\n`);
  await writeFile(join(bundle, "concepts/alpha.md"), ALPHA);
  await writeFile(join(bundle, "concepts/beta.md"), BETA);
  await writeFile(join(bundle, "concepts/assets/diagram.png"), "png-bytes");
  await exportWikiBundle(bundle, out, { now: NOW, sourceHashes: { "src-1": "sha256:bbb" } });
});

afterEach(async () => {
  for (const window of windows.splice(0)) await window.happyDOM.close();
  await rm(sandbox, { recursive: true, force: true });
});

interface OpenOptions {
  url?: string;
  languages?: string[];
  /** Replaces the default `fetch`, which serves wiki.json from the export. */
  fetch?: (url: string) => Promise<Response>;
}

async function openBrowser(options: OpenOptions = {}) {
  const html = await readFile(join(out, "index.html"), "utf8");
  const json = await readFile(join(out, "wiki.json"), "utf8");
  // happy-dom's own script evaluation stays off (its VM context lacks builtins on some Bun versions).
  // The export's app script is run explicitly against this window, so a regression that parsed page
  // content as HTML would show up as elements in the DOM; nothing in the page is ever evaluated.
  const window = new Window({ url: options.url ?? "https://wiki.test/share/index.html" });
  windows.push(window);
  const requests: string[] = [];
  const serve = options.fetch ?? (async () => new Response(json, { headers: { "content-type": "application/json" } }));
  const fetchMock = async (url: string) => {
    requests.push(String(url));
    return serve(String(url));
  };
  if (options.languages) Object.defineProperty(window.navigator, "languages", { value: options.languages, configurable: true });
  window.document.write(html);
  const appScript = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!appScript) throw new Error("index.html has no app script");
  // The client logs when it falls back or fails; keep that out of the test output but inspectable.
  const logs: string[] = [];
  const quietConsole = Object.fromEntries(["log", "warn", "error"].map((level) => [level, (...args: unknown[]) => { logs.push(`${level}: ${args.map(String).join(" ")}`); }]));
  new Function("window", "document", "navigator", "fetch", "console", appScript)(window, window.document, window.navigator, fetchMock, quietConsole);
  await waitFor(window, '[data-testid="wiki-page"], [data-testid="wiki-error"]');
  return { window, document: window.document, requests, logs };
}

async function waitFor(window: Window, selector: string, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!window.document.querySelector(selector)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${selector}. Body: ${window.document.body.textContent?.slice(0, 300)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const text = (document: Window["document"], selector: string): string => document.querySelector(selector)?.textContent ?? "";

async function waitForText(document: Window["document"], selector: string, expected: string, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (text(document, selector) !== expected) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${selector} = ${expected}; got ${text(document, selector)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("page view", () => {
  test("judges stale_after when the page is opened, also with a time or an unreadable value", async () => {
    // Exported before any of the dates, so only the browser can tell.
    for (const [value, expired] of [["2026-02-01T10:00:00Z", true], ["2099-02-01T10:00:00Z", false], ["2026-02-01", true], ["bald", true], ["2099/02/01", false]] as const) {
      await writeFile(join(sandbox, "bundle/concepts/alpha.md"), ALPHA.replace('stale_after: "2026-02-01"', `stale_after: "${value}"`));
      await exportWikiBundle(join(sandbox, "bundle"), out, { now: new Date("2026-01-01T00:00:00Z"), overwrite: true });
      const { document } = await openBrowser();
      expect([value, document.querySelector('[data-testid="wiki-badge-expired"]') !== null]).toEqual([value, expired]);
    }
  });

  test("lists the pages and shows the first one with trust, lifecycle and expiry badges", async () => {
    const { document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    expect(document.querySelectorAll('[data-testid="wiki-list-item"]')).toHaveLength(2);
    expect(text(document, '[data-testid="wiki-page"] h2')).toBe("Alpha");
    expect(text(document, '[data-testid="wiki-badge-trust"]')).toBe("verified");
    expect(text(document, '[data-testid="wiki-badge-lifecycle"]')).toBe("stable");
    expect(text(document, '[data-testid="wiki-badge-expired"]')).toBe("expired");
    expect(text(document, "h1")).toBe("Test Wiki");
  });

  test("shows citations with 'source changed', and 'without source' for an unsourced draft", async () => {
    const { window, document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    expect(text(document, '[data-testid="wiki-citations"]')).toContain("Doc");
    expect(text(document, '[data-testid="wiki-source-changed"]')).toBe("Source changed");

    window.location.hash = "#/page/" + encodeURIComponent("concepts/beta.md");
    await waitFor(window, '[data-testid="wiki-no-source"]');
    expect(text(document, '[data-testid="wiki-badge-trust"]')).toBe("unattributed");
    expect(text(document, '[data-testid="wiki-badge-lifecycle"]')).toBe("draft");
    expect(text(document, '[data-testid="wiki-no-source"]')).toContain("cannot be verified");
  });

  test("a deprecated page shows no trust badge, in the page view and the map; a stable verified one keeps it", async () => {
    const bundle = join(sandbox, "bundle-deprecated");
    await mkdir(bundle, { recursive: true });
    const verified = `verified:\n  - by: alice\n    at: "2026-01-02"\n`;
    await writeFile(join(bundle, "index.md"), `---\ntype: index\ntitle: Dep Wiki\nokf_version: "0.2"\n---\n# Dep Wiki\n`);
    await writeFile(join(bundle, "old.md"), `---\ntype: concept\ntitle: Old\nstatus: deprecated\n${verified}---\n# Old\n\nReplaced.\n`);
    await writeFile(join(bundle, "current.md"), `---\ntype: concept\ntitle: Current\nstatus: stable\n${verified}---\n# Current\n\nValid.\n`);
    out = join(sandbox, "out-deprecated");
    await exportWikiBundle(bundle, out, { now: NOW });

    const { window, document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    window.location.hash = "#/page/" + encodeURIComponent("old.md");
    await waitForText(document, '[data-testid="wiki-page"] h2', "Old");
    expect(text(document, '[data-testid="wiki-badge-lifecycle"]')).toBe("deprecated");
    expect(document.querySelectorAll('[data-testid="wiki-badge-trust"]')).toHaveLength(0);

    window.location.hash = "#/page/" + encodeURIComponent("current.md");
    await waitForText(document, '[data-testid="wiki-page"] h2', "Current");
    expect(text(document, '[data-testid="wiki-badge-trust"]')).toBe("verified");
    expect(text(document, '[data-testid="wiki-badge-lifecycle"]')).toBe("stable");

    (document.querySelector('[data-testid="wiki-view-map"]') as unknown as HTMLElement).click();
    await waitFor(window, '[data-testid="wiki-knowledge-map"]');
    const items = [...document.querySelectorAll('[data-testid="wiki-knowledge-map"] li')].map((li) => li.textContent ?? "");
    expect(items.find((item) => item.startsWith("Old"))).not.toContain("verified");
    expect(items.find((item) => item.startsWith("Current"))).toContain("verified");
  });

  test("a replaced page names its replacement and is marked in the list; other pages show nothing (#1464)", async () => {
    const bundle = join(sandbox, "bundle-superseded");
    await mkdir(join(bundle, "concepts"), { recursive: true });
    const pages: Record<string, string | null> = { "a-alt": "neu.md", "b-web": "https://example.org/neu", "c-fehlt": "fehlt.md", "d-skript": "javascript:alert(1)", "e-aussen": "../../geheim.md", neu: null };
    await writeFile(join(bundle, "index.md"), `---\ntype: index\ntitle: Wiki\nokf_version: "0.3"\n---\n# Wiki\n`);
    for (const [name, target] of Object.entries(pages)) {
      await writeFile(join(bundle, `concepts/${name}.md`), `---\ntype: concept\ntitle: Seite ${name}\n${target ? `status: deprecated\nsuperseded_by: "${target}"\n` : ""}---\n# ${name}\n`);
    }
    out = join(sandbox, "out-superseded");
    await exportWikiBundle(bundle, out, { now: NOW });

    const { window, document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=de" });
    const items = [...document.querySelectorAll('[data-testid="wiki-list-item"]')];
    expect(items.map((item) => item.querySelector("b")!.textContent)).toEqual(Object.keys(pages).map((name) => `Seite ${name}`));
    expect(items.map((item) => item.querySelector('[data-testid="wiki-superseded-badge"]') !== null)).toEqual([true, true, true, true, false, false]);

    const show = async (name: string) => {
      window.location.hash = "#/page/" + encodeURIComponent(`concepts/${name}.md`);
      await waitForText(document, '[data-testid="wiki-page"] h2', `Seite ${name}`);
      return document.querySelector('[data-testid="wiki-superseded-by"]');
    };
    const inside = await show("a-alt");
    expect(inside?.textContent).toBe("Ersetzt durch Seite neu");
    expect(inside?.querySelector("a")?.getAttribute("href")).toBe("#/page/" + encodeURIComponent("concepts/neu.md"));
    const web = (await show("b-web"))?.querySelector("a");
    expect(web?.getAttribute("href")).toBe("https://example.org/neu");
    expect(web?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    for (const [name, target] of [["c-fehlt", "concepts/fehlt.md"], ["d-skript", "javascript:alert(1)"]] as const) {
      const notice = await show(name);
      expect(notice?.textContent).toBe(`Ersetzt durch ${target}`);
      expect(notice?.querySelector("a")).toBeNull();
    }
    expect(await show("e-aussen")).toBeNull();
    expect(await show("neu")).toBeNull();
  });

  test("an outdated verification shows its own badge in the page view and the map, in both languages (#532)", async () => {
    const bundle = join(sandbox, "bundle-outdated");
    await mkdir(bundle, { recursive: true });
    await writeFile(join(bundle, "index.md"), `---\ntype: index\ntitle: Out Wiki\nokf_version: "0.2"\n---\n# Out Wiki\n`);
    await writeFile(join(bundle, "delta.md"), `---\ntype: concept\ntitle: Delta\nupdated: "2026-02-01T00:00:00Z"\nverified:\n  - by: reviewer-a\n    at: "2026-01-01T10:00:00Z"\n---\n# Delta\n\nThe limit is 9999.\n`);
    out = join(sandbox, "out-outdated");
    await exportWikiBundle(bundle, out, { now: NOW });

    const en = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    en.window.location.hash = "#/page/" + encodeURIComponent("delta.md");
    await waitForText(en.document, '[data-testid="wiki-page"] h2', "Delta");
    expect(text(en.document, '[data-testid="wiki-badge-trust"]')).toBe("verification outdated");
    expect(en.document.querySelector('[data-testid="wiki-badge-trust"]')?.className).toContain("b-outdated");

    const de = await openBrowser({ url: "https://wiki.test/share/index.html?lang=de" });
    de.window.location.hash = "#/page/" + encodeURIComponent("delta.md");
    await waitForText(de.document, '[data-testid="wiki-page"] h2', "Delta");
    expect(text(de.document, '[data-testid="wiki-badge-trust"]')).toBe("Prüfung überholt");
    (de.document.querySelector('[data-testid="wiki-view-map"]') as unknown as HTMLElement).click();
    await waitFor(de.window, '[data-testid="wiki-knowledge-map"]');
    expect(de.document.querySelector('[data-testid="wiki-knowledge-map"]')?.textContent).toContain("Prüfung überholt");
  });

  test("renders Markdown, wiki links between pages, and keeps broken ones visible", async () => {
    const { document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    const md = document.querySelector(".md")!;
    expect(md.querySelector("strong")?.textContent).toBe("bold");
    expect(md.querySelector("em")?.textContent).toBe("italic");
    expect(md.querySelector("code")?.textContent).toBe("code");
    expect(md.querySelectorAll("ul ul li")).toHaveLength(1);
    const betaLink = [...md.querySelectorAll("a")].find((anchor) => anchor.textContent === "Beta");
    expect(betaLink?.getAttribute("href")).toBe("#/page/concepts%2Fbeta.md");
    expect(md.querySelector(".broken")?.textContent).toBe("Missing page");
    expect(md.querySelector("img")?.getAttribute("src")).toBe("concepts/assets/diagram.png");
  });

  test("renders a link with a masked pipe in a table cell as one link (#1265)", async () => {
    await writeFile(join(sandbox, "bundle/concepts/gamma.md"), "---\ntype: concept\ntitle: Gamma\n---\n# Gamma\n\n| Link | b |\n| - | - |\n| [[Beta\\|die Beta]] | x \\| y |\n");
    await exportWikiBundle(join(sandbox, "bundle"), out, { now: NOW, sourceHashes: { "src-1": "sha256:bbb" }, overwrite: true });
    const { document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en#/page/concepts%2Fgamma.md" });
    const cells = [...document.querySelectorAll(".md td")].map((cell) => cell.textContent);
    expect(cells).toEqual(["die Beta", "x | y"]);
  });

  test("ships no lookbehind, which older Safari cannot parse (#1265)", async () => {
    const html = await readFile(join(out, "index.html"), "utf8");
    expect(/<script>([\s\S]*?)<\/script>/.exec(html)![1]).not.toMatch(/\(\?<[=!]/);
  });

  test("navigates between pages through the hash", async () => {
    const { window, document } = await openBrowser();
    window.location.hash = "#/page/" + encodeURIComponent("concepts/beta.md");
    await waitFor(window, '[data-testid="wiki-no-source"]');
    expect(text(document, '[data-testid="wiki-page"] h2')).toBe("Beta");
    expect(document.querySelector('[data-testid="wiki-list-item"][aria-current="true"]')?.textContent).toContain("Beta");
  });

  test("an unknown page link says so instead of showing something else", async () => {
    const { window, document } = await openBrowser();
    window.location.hash = "#/page/" + encodeURIComponent("concepts/gone.md");
    await waitFor(window, '[data-testid="wiki-no-page"]');
    expect(text(document, '[data-testid="wiki-no-page"]')).toBe("No page found.");
  });
});

describe("search and views", () => {
  test("search filters the page list, tag and problem filters narrow it further", async () => {
    const { window, document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    const search = document.querySelector('[data-testid="wiki-search"]') as unknown as HTMLInputElement;
    const type = (value: string) => {
      search.value = value;
      (search as unknown as { dispatchEvent(event: unknown): boolean }).dispatchEvent(new window.Event("input", { bubbles: true }));
    };
    type("back to");
    expect(document.querySelectorAll('[data-testid="wiki-list-item"]')).toHaveLength(1);
    expect(text(document, '[data-testid="wiki-page"] h2')).toBe("Beta");

    type("no such text anywhere");
    expect(document.querySelectorAll('[data-testid="wiki-list-item"]')).toHaveLength(0);
    expect(text(document, '[data-testid="wiki-no-page"]')).toBe("No page found.");
    expect(text(document, '[data-testid="wiki-count"]')).toBe("0 of 2 pages");
  });

  test("index and log render from the bundle, index links lead to pages", async () => {
    const { window, document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    (document.querySelector('[data-testid="wiki-view-index"]') as unknown as HTMLElement).click();
    await waitFor(window, '[data-testid="wiki-index"]');
    expect(text(document, '[data-testid="wiki-index"]')).toContain("Wiki index");
    const links = [...document.querySelectorAll('[data-testid="wiki-index"] a')].map((anchor) => anchor.getAttribute("href"));
    expect(links).toEqual(["#/page/concepts%2Falpha.md", "#/page/concepts%2Fbeta.md"]);
    // Frontmatter is for machines; it is not shown.
    expect(text(document, '[data-testid="wiki-index"]')).not.toContain("okf_version");

    (document.querySelector('[data-testid="wiki-view-log"]') as unknown as HTMLElement).click();
    await waitFor(window, '[data-testid="wiki-log"]');
    expect(text(document, '[data-testid="wiki-log"]')).toContain("created the wiki");
  });

  test("the knowledge map lists pages and marks the broken link", async () => {
    const { window, document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    (document.querySelector('[data-testid="wiki-view-map"]') as unknown as HTMLElement).click();
    await waitFor(window, '[data-testid="wiki-knowledge-map"]');
    const map = text(document, '[data-testid="wiki-knowledge-map"]');
    expect(map).toContain("Alpha");
    expect(map).toContain("Missing page (broken)");
  });
});

describe("references and media", () => {
  test("unavailable references stay listed with the reason; external ones are a plain link, not a request", async () => {
    const { document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    const unsafe = [...document.querySelectorAll('[data-testid="wiki-reference-unsafe"]')];
    expect(unsafe.length).toBeGreaterThanOrEqual(3);
    expect(unsafe.map((card) => card.textContent).join(" ")).toContain("Unsupported scheme.");
    expect(document.querySelector('[data-testid="wiki-reference-missing"]')?.textContent).toContain("Missing page");

    const external = [...document.querySelectorAll('[data-testid="wiki-reference"]')].filter((card) => card.textContent?.includes("example.com/x"));
    expect(external).toHaveLength(1);
    expect(external[0]!.querySelector("a")?.getAttribute("rel")).toContain("noopener");
    expect(external[0]!.querySelector("img, video, audio, iframe")).toBeNull();
  });

  test("makes no request except wiki.json, and loads no external media", async () => {
    const { document, requests } = await openBrowser();
    expect(requests).toEqual(["wiki.json"]);
    for (const element of document.querySelectorAll("[src], [href]")) {
      const url = element.getAttribute("src") ?? "";
      expect(url).not.toMatch(/^(https?:)?\/\//i);
    }
  });
});

describe("safe rendering", () => {
  test("raw HTML, javascript: and data: links stay inert text", async () => {
    const { document } = await openBrowser();
    const md = document.querySelector(".md")!;
    expect(md.querySelector("script")).toBeNull();
    expect(md.querySelector("[onerror]")).toBeNull();
    // The markup is shown as text, so a reader sees what the page contains.
    expect(md.textContent).toContain('<img src="x" onerror="window.__pwned = 1">');

    for (const element of document.querySelectorAll("a[href], [src]")) {
      const url = (element.getAttribute("href") ?? element.getAttribute("src") ?? "").trim();
      expect(url).not.toMatch(/^(javascript|data|vbscript|file):/i);
    }
    expect([...md.querySelectorAll("a")].some((anchor) => anchor.textContent === "js")).toBe(false);
    expect(document.querySelector("form, input[type=file], textarea, iframe, object, embed")).toBeNull();
  });
});

describe("language and embedding", () => {
  test("?lang= selects German or English", async () => {
    const de = await openBrowser({ url: "https://wiki.test/share/index.html?lang=de" });
    expect(de.document.documentElement.getAttribute("lang")).toBe("de");
    expect(text(de.document, '[data-testid="wiki-view-pages"]')).toBe("Seiten");
    expect(text(de.document, '[data-testid="wiki-badge-expired"]')).toBe("abgelaufen");
    expect(text(de.document, '[data-testid="wiki-badge-lifecycle"]')).toBe("stabil");

    const en = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    expect(en.document.documentElement.getAttribute("lang")).toBe("en");
    expect(text(en.document, '[data-testid="wiki-view-pages"]')).toBe("Pages");
  });

  test("without ?lang= the browser language decides, English being the fallback", async () => {
    expect((await openBrowser({ languages: ["de-DE", "en"] })).document.documentElement.getAttribute("lang")).toBe("de");
    expect((await openBrowser({ languages: ["fr-FR"] })).document.documentElement.getAttribute("lang")).toBe("en");
  });

  test("the language switch changes the text in place and keeps the URL in step", async () => {
    const { window, document } = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    (document.querySelector('[data-testid="wiki-lang-de"]') as unknown as HTMLElement).click();
    expect(text(document, '[data-testid="wiki-view-pages"]')).toBe("Seiten");
    expect(window.location.search).toBe("?lang=de");
  });

  test("?embed=1 hides the header; navigation stays", async () => {
    const embedded = await openBrowser({ url: "https://wiki.test/share/index.html?embed=1&lang=en" });
    expect(embedded.document.querySelector("header.hdr")?.hasAttribute("hidden")).toBe(true);
    expect(embedded.document.querySelector('[data-testid="wiki-view-pages"]')).not.toBeNull();

    const plain = await openBrowser({ url: "https://wiki.test/share/index.html?lang=en" });
    expect(plain.document.querySelector("header.hdr")?.hasAttribute("hidden")).toBe(false);
  });
});

describe("loading", () => {
  test("falls back to the embedded wiki.json when fetch fails", async () => {
    const { document, requests, logs } = await openBrowser({ fetch: async () => { throw new TypeError("network down"); } });
    expect(requests).toEqual(["wiki.json"]);
    expect(logs.some((line) => line.includes("falling back to the embedded wiki.json"))).toBe(true);
    expect(text(document, '[data-testid="wiki-page"] h2')).toBe("Alpha");
  });

  test("falls back when wiki.json answers with an error status", async () => {
    const { document } = await openBrowser({ fetch: async () => new Response("nope", { status: 404 }) });
    expect(text(document, '[data-testid="wiki-page"] h2')).toBe("Alpha");
  });

  test("from file:// it reads the embedded copy without trying to fetch", async () => {
    const { document, requests } = await openBrowser({ url: "file:///srv/export/index.html" });
    expect(requests).toEqual([]);
    expect(text(document, '[data-testid="wiki-page"] h2')).toBe("Alpha");
  });
});
