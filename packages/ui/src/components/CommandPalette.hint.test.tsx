import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";
import { buildWorkspaceMindMap, KEYWORD_SEARCH_HINTS } from "@bloommd/core/browser";

/** Ticket #821, test marker @t821: hint under "Keine Treffer gefunden." for an input written as a question (DE and EN). */
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

const DOM_GLOBALS = ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "KeyboardEvent", "localStorage", "Event", "CustomEvent", "requestAnimationFrame"];
const globalsBefore = Object.fromEntries(DOM_GLOBALS.map((key) => [key, (globalThis as Record<string, unknown>)[key]]));
const win = new Window({ url: "https://bloommd.test/app" });
globalThis.window = win as unknown as Window & typeof globalThis.window;
globalThis.document = win.document as unknown as Document;
globalThis.navigator = win.navigator as unknown as Navigator;
globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
globalThis.HTMLInputElement = win.HTMLInputElement as unknown as typeof HTMLInputElement;
globalThis.HTMLTextAreaElement = win.HTMLTextAreaElement as unknown as typeof HTMLTextAreaElement;
globalThis.KeyboardEvent = win.KeyboardEvent as unknown as typeof KeyboardEvent;
globalThis.CustomEvent = win.CustomEvent as unknown as typeof CustomEvent;
globalThis.localStorage = win.localStorage as unknown as Storage;
globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0) as unknown as number) as typeof requestAnimationFrame;

const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { LocaleProvider } = await import("../i18n/LocaleContext");
const { useMindMapStore } = await import("../hooks/useMindMapStore");
const { CommandPalette } = await import("./CommandPalette");
const { translations } = await import("../i18n/translations");

const QUESTION = "Wer bezahlt meine Bahnfahrt zum Kunden?";

describe("command palette: keyword hint @t821", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.fetch = (async () => ({ ok: true, json: async () => ({ files: [] }) })) as unknown as typeof fetch;
    useMindMapStore.getState().setDocument(buildWorkspaceMindMap([{ path: "Team/plan.md", markdown: "# Plan\n## Bahnfahrt\nText" }]));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    globalThis.fetch = originalFetch;
    useMindMapStore.getState().setDocument(null);
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  async function open(locale: "de" | "en") {
    await act(async () => {
      root!.render(
        <LocaleProvider initialLocale={locale}>
          <CommandPalette initialScope="nodes" open onClose={() => undefined} onNew={() => undefined} onSave={() => undefined} onImport={() => undefined} onExport={() => undefined} onReload={() => undefined} />
        </LocaleProvider>,
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }

  async function type(value: string) {
    const input = container.querySelector<HTMLInputElement>("[data-testid='command-palette-input']")!;
    await act(async () => {
      input.dispatchEvent(new window.Event("focusin", { bubbles: true }) as unknown as Event);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      for (const eventType of ["input", "keyup"]) input.dispatchEvent(new window.Event(eventType, { bubbles: true }) as unknown as Event);
    });
  }

  const hint = () => container.querySelector("[data-testid='command-palette-keyword-hint']");
  const results = () => container.querySelector("#command-palette-results")!.textContent ?? "";

  test("the texts of the app are the ones of the core constant", () => {
    expect(translations.de.searchKeywordHint).toBe(KEYWORD_SEARCH_HINTS.de);
    expect(translations.en.searchKeywordHint).toBe(KEYWORD_SEARCH_HINTS.en);
  });

  test("a question with no hit: \"Keine Treffer gefunden.\" and the German hint below", async () => {
    await open("de");
    await type(QUESTION);
    expect(results()).toContain("Keine Treffer gefunden.");
    expect(hint()?.textContent).toBe("Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)");
  });

  test("English interface: the hint is English", async () => {
    await open("en");
    await type(QUESTION);
    expect(results()).toContain("No results found.");
    expect(hint()?.textContent).toBe("Search with keywords (2–3 words, not a full question)");
  });

  test("a keyword with no hit: only \"Keine Treffer gefunden.\", no hint", async () => {
    await open("de");
    await type("xyzqwv");
    expect(results()).toContain("Keine Treffer gefunden.");
    expect(hint()).toBeNull();
  });

  test("a keyword with hits: the list as before, no hint", async () => {
    await open("de");
    await type("Bahnfahrt");
    expect(container.querySelectorAll("[role='option']").length).toBe(1);
    expect(hint()).toBeNull();
  });

  test("@t838 a viewer is offered no action that creates or saves a map", async () => {
    const render = async (canWrite: boolean) => {
      await act(async () => {
        root!.render(
          <LocaleProvider initialLocale="de">
            <CommandPalette open canWrite={canWrite} onClose={() => undefined} onNew={() => undefined} onSave={() => undefined} onImport={() => undefined} onExport={() => undefined} onReload={() => undefined} />
          </LocaleProvider>,
        );
      });
      return container.textContent ?? "";
    };
    const writing = [translations.de.newMindmap, translations.de.importMd, translations.de.researchTemplate];
    const viewer = await render(false);
    for (const label of writing) expect(viewer).not.toContain(label);
    expect(viewer).toContain(translations.de.exportMenu);
    const editor = await render(true);
    for (const label of writing) expect(editor).toContain(label);
  });
});

afterAll(() => {
  for (const key of DOM_GLOBALS) {
    if (globalsBefore[key] === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = globalsBefore[key];
  }
});
