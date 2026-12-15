import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { installDom } from "./test-dom";

/**
 * Ticket #1037: the shortcut list keyed its rows by the key combination, but "Escape" appears twice
 * (back to canvas, leave reading mode). React warned "Encountered two children with the same key, `Escape`"
 * whenever the help dialog was open (also outside the reading-mode test).
 */
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

installDom();
const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { LocaleProvider } = await import("../i18n/LocaleContext");
const { HelpModal } = await import("./HelpModal");
const { translations } = await import("../i18n/translations");

describe("help modal: unique row keys @t1037", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  const originalError = console.error;
  let errors: string[] = [];

  beforeEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    errors = [];
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    console.error = originalError;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  for (const locale of ["de", "en"] as const) {
    for (const workspace of [false, true]) {
      test(`${locale}${workspace ? " with workspace navigation" : ""}: no duplicate-key warning, both Escape rows shown`, async () => {
        await act(async () => {
          root!.render(
            <LocaleProvider initialLocale={locale}>
              <HelpModal open onClose={() => undefined} showWorkspaceNavigationShortcut={workspace} />
            </LocaleProvider>,
          );
        });
        const duplicateKey = errors.filter((message) => /same key/i.test(message));
        expect(duplicateKey).toEqual([]);

        const text = container.textContent ?? "";
        expect(text).toContain(translations[locale].shortcutBackToCanvas);
        expect(text).toContain(translations[locale].shortcutExitReading);
        const escapeRows = Array.from(container.querySelectorAll("kbd")).filter((kbd) => kbd.textContent === "Escape");
        expect(escapeRows.length).toBe(2);
      });
    }
  }
});
