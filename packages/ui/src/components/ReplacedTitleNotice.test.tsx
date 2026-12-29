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
    useMindMapStore.setState({ canvasMode: "map" });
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

  test("waits during reading and presentation", () => {
    for (const canvasMode of ["reading", "presentation"] as const) {
      useMindMapStore.setState({ canvasMode });
      render("de");
      expect(notice()).toBeNull();
      expect(container.querySelector("[data-replaced-title]")).toBeNull();
    }
    useMindMapStore.setState({ canvasMode: "outline" });
    render("de");
    expect(notice()).not.toBeNull();
  });

  test("keeps one live region and puts only the message into it", () => {
    useMindMapStore.setState({ replacedTitle: null });
    render("de");
    const status = container.querySelector("[role='status']")!;
    expect(status.textContent).toBe("");
    flushSync(() => useMindMapStore.setState({ replacedTitle: { nodeId: child, title: "Mine", newTitle: "Theirs" } }));
    expect(container.querySelector("[role='status']")).toBe(status);
    expect(status.textContent).toBe("Dein Titel „Mine“ wurde ersetzt.");
    expect(status.querySelector("button")).toBeNull();
  });

  test.each(["restore", "dismiss"])("moves a focus in the notice to the current view on %s", (action) => {
    const view = document.body.appendChild(document.createElement("button"));
    view.setAttribute("data-testid", "view-mode-map");
    render("de");
    const button = container.querySelector<HTMLButtonElement>(`[data-testid='replaced-title-${action}']`)!;
    button.focus();
    expect(document.activeElement).toBe(button);
    flushSync(() => button.click());
    expect(document.activeElement).toBe(view);
  });

  test("leaves a focus outside the notice where it is", () => {
    const view = document.body.appendChild(document.createElement("button"));
    view.setAttribute("data-testid", "view-mode-map");
    const other = document.body.appendChild(document.createElement("input"));
    render("de");
    other.focus();
    flushSync(() => useMindMapStore.getState().dismissReplacedTitle());
    expect(document.activeElement).toBe(other);
  });
});
