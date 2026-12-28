import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import * as Y from "yjs";
import { parseFile, type MindMapListEntry } from "@bloommd/core/browser";
import { documentToYDoc } from "@bloommd/core";
import { setOfflineStorageForTests, useMindMapStore } from "../hooks/useMindMapStore";
import { LocaleProvider } from "../i18n/LocaleContext";
import { PlatformProvider } from "../platform/PlatformContext";
import type { PlatformAdapter } from "../platform/platform-adapter";
import { createMemoryOfflineStorage, offlineKey } from "../sync/offline-queue";
import { UnsentNotesBanner } from "./UnsentNotesBanner";
import { installDom, waitFor } from "./test-dom";

/** #1307: changes that never reached the server are named without opening their note. */
describe("notice about unsent changes in other notes (#1307)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let listed: MindMapListEntry[];
  const opened: string[] = [];
  let storage: ReturnType<typeof createMemoryOfflineStorage>;
  const adapter = { files: { list: async () => listed } } as unknown as PlatformAdapter;

  const note = (name: string) => {
    const map = parseFile(`${name}.md`, `---\ntitle: Notiz ${name}\nid: id-${name}\n---\n\n# Wurzel <!-- bloommd:id=root -->\n`);
    map.storage = { mode: "database", workspaceId: "ws", documentId: `doc-${name}` } as typeof map.storage;
    return map;
  };
  const entry = (name: string): MindMapListEntry => ({ filename: `${name}.md`, frontmatter: { id: `id-${name}`, title: `Notiz ${name}` } as MindMapListEntry["frontmatter"] });

  /** A stored queue of `name`; with `queued` it holds a node the agreed state does not. */
  async function store(name: string, queued: boolean, workspaceId = "ws") {
    const doc = documentToYDoc(note(name));
    const base = Y.encodeStateAsUpdate(doc);
    if (queued) doc.getMap("nodeContents").set("neu", new Y.Text("nicht gesendet"));
    await storage.save(offlineKey({ workspaceId, documentId: `doc-${name}`, filename: `${name}.md` }), { state: Y.encodeStateAsUpdate(doc), base, savedAt: 1 });
  }

  const show = (locale: "de" | "en" = "de") => flushSync(() => root!.render(
    <LocaleProvider initialLocale={locale}>
      <PlatformProvider adapter={adapter}>
        <UnsentNotesBanner workspaceId="ws" onOpen={(filename) => void opened.push(filename)} />
      </PlatformProvider>
    </LocaleProvider>,
  ));
  const banner = () => container.querySelector("[data-testid='unsent-notes-banner']");
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  beforeEach(() => {
    installDom();
    storage = createMemoryOfflineStorage();
    setOfflineStorageForTests(storage);
    listed = [entry("offen"), entry("andere"), entry("fertig")];
    opened.length = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useMindMapStore.setState({ document: note("offen"), syncStatus: "connected", offlinePending: false, unsentLargeChange: false });
  });

  afterEach(() => {
    flushSync(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    useMindMapStore.setState({ document: null, syncStatus: "disconnected" });
    setOfflineStorageForTests(undefined);
  });

  for (const [locale, text] of [["de", "Ungesendete Änderungen in anderen Notizen"], ["en", "Unsent changes in other notes"]] as const) {
    test(`names the other note and opens it (${locale})`, async () => {
      await store("andere", true);
      await store("fertig", false);
      show(locale);
      await waitFor(() => Boolean(banner()), "notice");
      expect(banner()!.textContent).toContain(text);
      expect(banner()!.parentElement!.getAttribute("role")).toBe("status");
      const buttons = [...banner()!.querySelectorAll("button")];
      expect(buttons.map((button) => button.textContent)).toEqual(["Notiz andere"]);
      buttons[0]!.click();
      expect(opened).toEqual(["andere.md"]);
    });
  }

  test("says nothing about the open note, delivered notes, deleted notes or another workspace", async () => {
    await store("offen", true);
    await store("fertig", false);
    await store("geloescht", true);
    await store("andere", true, "fremd");
    show();
    await settle();
    expect(banner()).toBeNull();
  });

  test("appears for the note that was just left", async () => {
    await store("andere", true);
    useMindMapStore.setState({ document: note("andere") });
    show();
    await settle();
    expect(banner()).toBeNull();
    useMindMapStore.setState({ document: note("offen") });
    await waitFor(() => Boolean(banner()), "notice after switching");
  });
});
