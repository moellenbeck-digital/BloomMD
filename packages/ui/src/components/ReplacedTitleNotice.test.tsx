import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parseFile } from "@bloommd/core/browser";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { LocaleProvider } from "../i18n/LocaleContext";
import type { Locale } from "../i18n/translations";
import { ReplacedTitleNotice } from "./ReplacedTitleNotice";
import { installDom } from "./test-dom";

describe("#1306 the replaced-title notice", () => {
  let root: Root;
  let container: HTMLDivElement;
  let child: string;

  const render = (locale: Locale) => flushSync(() => root.render(<LocaleProvider key={locale} initialLocale={locale}><ReplacedTitleNotice /></LocaleProvider>));
  const notice = () => container.querySelector("[data-testid='replaced-title-notice']");

  beforeEach(() => {
    installDom();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useMindMapStore.getState().setDocument(parseFile("a.md", "# Root\n\n## Theirs\n"));
    child = [...useMindMapStore.getState().document!.nodes.values()].find((node) => node.title === "Theirs")!.id;
    useMindMapStore.setState({ replacedTitle: { nodeId: child, title: "Price $& plan", newTitle: "Theirs" } });
  });

  afterEach(() => {
    root.unmount();
    document.body.innerHTML = "";
    useMindMapStore.getState().setDocument(null);
  });

  test("names my title with a restore button, in German and English", () => {
    render("de");
    expect(notice()!.textContent).toContain("Dein Titel „Price $& plan“ wurde ersetzt.");
    expect(notice()!.textContent).toContain("Wiederherstellen");
    render("en");
    expect(notice()!.textContent).toContain("Your title “Price $& plan” was replaced.");
    expect(notice()!.textContent).toContain("Restore");
  });

  test("cuts only a long title to two lines and keeps the sentence", () => {
    const name = () => container.querySelector("[data-testid='replaced-title-name']")!;
    render("de");
    expect(name().className).toBe("");
    const long = "Donaudampfschifffahrtsgesellschaftskapitaensmuetze";
    useMindMapStore.setState({ replacedTitle: { nodeId: child, title: long, newTitle: "Theirs" } });
    render("de");
    expect(name().className).toContain("line-clamp-2");
    expect(notice()!.textContent).toContain(`Dein Titel „${long}“ wurde ersetzt.`);
    // 39 wide characters already need three lines, also on wider touch screens with their larger buttons.
    useMindMapStore.setState({ replacedTitle: { nodeId: child, title: `A${"W".repeat(38)}`, newTitle: "Theirs" } });
    render("de");
    expect(name().className).toContain("line-clamp-2");
  });

  test("restore renames the node and closes the notice", () => {
    render("de");
    flushSync(() => container.querySelector<HTMLButtonElement>("[data-testid='replaced-title-restore']")!.click());
    expect(useMindMapStore.getState().document!.nodes.get(child)!.title).toBe("Price $& plan");
    expect(notice()).toBeNull();
    // The toolbar only gives way while this marker is there.
    expect(container.querySelector("[data-replaced-title]")).toBeNull();
  });

  test("closing keeps the current title", () => {
    render("de");
    flushSync(() => container.querySelector<HTMLButtonElement>("[data-testid='replaced-title-dismiss']")!.click());
    expect(useMindMapStore.getState().document!.nodes.get(child)!.title).toBe("Theirs");
    expect(notice()).toBeNull();
  });

  test("stays away in read-only maps and for a removed node", () => {
    useMindMapStore.setState({ readOnly: true });
    render("de");
    expect(notice()).toBeNull();
    useMindMapStore.setState({ readOnly: false, replacedTitle: { nodeId: "gone", title: "x", newTitle: "y" } });
    render("de");
    expect(notice()).toBeNull();
  });
});
