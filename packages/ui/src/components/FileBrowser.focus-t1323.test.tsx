import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { MindMapListEntry } from "@bloommd/core/browser";
import { LocaleProvider } from "../i18n/LocaleContext";
import { PlatformProvider } from "../platform/PlatformContext";
import type { PlatformAdapter } from "../platform/platform-adapter";
import { FileBrowser } from "./FileBrowser";
import { installDom, waitFor } from "./test-dom";

/** #1323: the list that arrives late must not pull the keyboard focus off the entry the user is on. */
describe("file browser focus while the list reloads (#1323)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let answers: Array<(files: MindMapListEntry[]) => void>;
  const opened: string[] = [];
  const entry = (filename: string): MindMapListEntry => ({ filename, frontmatter: { title: filename } as MindMapListEntry["frontmatter"] });
  const adapter = { files: { list: () => new Promise<MindMapListEntry[]>((resolve) => answers.push(resolve)) } } as unknown as PlatformAdapter;

  const show = (open: boolean) => flushSync(() => root!.render(
    <LocaleProvider initialLocale="de">
      <PlatformProvider adapter={adapter}>
        <FileBrowser open={open} onClose={() => {}} onOpen={(filename) => void opened.push(filename)} />
      </PlatformProvider>
    </LocaleProvider>,
  ));
  const button = (filename: string) => container.querySelector<HTMLButtonElement>(`[data-testid="file-drawer-open-file"][data-filename="${filename}"]`);
  const list = () => container.querySelector<HTMLElement>('[data-testid="file-drawer-list"]')!;

  beforeEach(() => {
    installDom();
    answers = [];
    opened.length = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  /** Opens once, closes, opens again: the old list is shown at once while the new one is still on its way. */
  async function reopen() {
    show(true);
    await waitFor(() => answers.length === 1, "first list request");
    answers[0]!([entry("a.md"), entry("b.md")]);
    await waitFor(() => Boolean(button("b.md")), "first list");
    show(false);
    show(true);
    await waitFor(() => answers.length === 2, "second list request");
  }

  for (const [name, files] of [["the same list", ["a.md", "b.md"]], ["a longer list", ["a.md", "b.md", "c.md"]]] as const) {
    test(`focus stays on the entry and Enter opens it when ${name} arrives`, async () => {
      await reopen();
      const target = button("b.md")!;
      target.focus();
      answers[1]!(files.map(entry));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(document.activeElement?.getAttribute("data-filename")).toBe("b.md");
      document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event);
      expect(opened).toEqual(["b.md"]);
    });
  }

  test("focus outside the file browser still moves to the list", async () => {
    show(true);
    await waitFor(() => answers.length === 1, "list request");
    answers[0]!([entry("a.md")]);
    await waitFor(() => document.activeElement === list(), "list focus");
  });
});
