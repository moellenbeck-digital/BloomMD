import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { WikiExplorer, type WikiExplorerPage } from "./WikiExplorer";

const page = (path: string, title: string, overrides: Partial<WikiExplorerPage> = {}): WikiExplorerPage => ({
  path, title, type: "concept", updated: null, content: "# Text", lifecycle: "stable", trustTier: "verified", ...overrides,
});
const NEW = page("concepts/neu.md", "Neue Seite");
const render = (supersededBy: string | null | undefined, locale: "de" | "en" = "de") =>
  renderToStaticMarkup(<WikiExplorer locale={locale} graph={null} graphHealth={null} log={null} pages={[page("concepts/alt.md", "Alte Seite", { lifecycle: "deprecated", supersededBy }), NEW]} />);
/** The notice in the page view, without the page list. */
const notice = (html: string) => /<p[^>]*data-testid="wiki-superseded-by"[^>]*>.*?<\/p>/.exec(html)?.[0] ?? null;

describe("WikiExplorer: replacement page (#1464)", () => {
  test("names the replacement page by its title and links it", () => {
    expect(notice(render("concepts/neu.md"))).toMatch(/Ersetzt durch <button[^>]*>Neue Seite<\/button>/);
    expect(notice(render("concepts/neu.md", "en"))).toMatch(/Replaced by <button[^>]*>Neue Seite<\/button>/);
  });

  test("a web address is an external link", () => {
    const html = notice(render("https://example.org/neu"))!;
    expect(html).toContain('href="https://example.org/neu"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  test("a page that is not there and any other scheme stay text", () => {
    for (const target of ["concepts/fehlt.md", "javascript:alert(1)", "urn:okf:neu"]) {
      const html = notice(render(target))!;
      expect(html).toContain(target);
      expect(html).not.toMatch(/<a |<button/);
    }
  });

  test("the list marks the replaced page and keeps the order", () => {
    const list = /<nav.*?<\/nav>/s.exec(render("concepts/neu.md"))![0];
    expect(list.match(/data-testid="wiki-superseded-badge"/g)).toHaveLength(1);
    expect(list).toMatch(/Alte Seite.*ersetzt.*Neue Seite/s);
  });

  test("without the field there is no notice and no badge", () => {
    for (const value of [null, undefined]) expect(render(value)).not.toContain("wiki-superseded");
  });
});
