import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import React, { useEffect } from "react";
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
import { findQueuedNotes } from "../sync/queued-notes";
import { UnsentNotesBanner } from "./UnsentNotesBanner";
import { installDom, waitFor } from "./test-dom";

/** #1307: changes that never reached the server are named without opening their note. */
describe("notice about unsent changes in other notes (#1307)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let listed: MindMapListEntry[];
  const opened: string[] = [];
  let storage: ReturnType<typeof createMemoryOfflineStorage>;
  let listFails = false;
  const adapter = { files: { list: async () => {
    if (listFails) throw new Error("offline");
    return listed;
  } } } as unknown as PlatformAdapter;

  const note = (name: string) => {
    const map = parseFile(`${name}.md`, `---\ntitle: Notiz ${name}\nid: id-${name}\n---\n\n# Wurzel <!-- bloommd:id=root -->\n`);
    map.storage = { mode: "database", workspaceId: "ws", documentId: `doc-${name}` } as typeof map.storage;
    return map;
  };
  const entry = (name: string): MindMapListEntry => ({ filename: `${name}.md`, frontmatter: { id: `id-${name}`, title: `Notiz ${name}` } as MindMapListEntry["frontmatter"] });

  /** A stored queue of `name`; with `queued` it holds a node the agreed state does not. */
  async function store(name: string, queued: boolean, workspaceId = "ws", savedAt = 1) {
    const doc = documentToYDoc(note(name));
    const base = Y.encodeStateAsUpdate(doc);
    if (queued) doc.getMap("nodeContents").set("neu", new Y.Text("nicht gesendet"));
    await storage.save(offlineKey({ workspaceId, documentId: `doc-${name}`, filename: `${name}.md` }), { state: Y.encodeStateAsUpdate(doc), base, savedAt });
  }

  const show = (locale: "de" | "en" = "de", workspaceId = "ws") => flushSync(() => root!.render(
    <LocaleProvider initialLocale={locale}>
      <PlatformProvider adapter={adapter}>
        <UnsentNotesBanner workspaceId={workspaceId} onOpen={(filename) => void opened.push(filename)} />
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
    listFails = false;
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

  test("uses the warning token, which has a light and a dark value", async () => {
    await store("andere", true);
    show();
    await waitFor(() => Boolean(banner()), "notice");
    expect(banner()!.className).toContain("text-[var(--color-warning)]");
    expect(banner()!.className).toContain("border-[var(--color-warning)]");
    expect(banner()!.className).not.toContain("#");
  });

  test("does not name a new note that took the file name of a deleted one", async () => {
    await store("andere", true);
    listed = [entry("offen"), { filename: "andere.md", frontmatter: { id: "id-neu", title: "Neue Notiz" } as MindMapListEntry["frontmatter"] }];
    show();
    await settle();
    expect(banner()).toBeNull();
  });

  test("falls back to the file name when the list entry has no id", async () => {
    await store("andere", true);
    listed = [{ filename: "andere.md" } as MindMapListEntry];
    show();
    await waitFor(() => Boolean(banner()), "notice");
  });

  test("decodes a stored queue only again after it was saved again", async () => {
    await store("andere", true);
    await store("fertig", false);
    let reads = 0;
    for (const record of storage.records.values()) {
      const { state } = record;
      Object.defineProperty(record, "state", { get: () => (reads += 1, state), enumerable: true });
    }
    const scan = () => findQueuedNotes({ storage, workspaceId: "ws", openKey: null, list: async () => listed });
    expect((await scan()).map((found) => found.filename)).toEqual(["andere.md"]);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    expect((await scan()).map((found) => found.filename)).toEqual(["andere.md"]);
    expect(reads).toBe(0);
    await store("andere", false, "ws", 2);
    expect(await scan()).toEqual([]);
  });

  test("one unreadable record does not hide the others", async () => {
    await storage.save("ws:kaputt", { state: new Uint8Array([255, 255, 255]), base: new Uint8Array([255]), savedAt: 1 });
    await storage.save("ws:gesperrt", { state: new Uint8Array(), base: null, savedAt: 1 });
    await store("andere", true);
    const load = storage.load;
    storage.load = async (key) => {
      if (key === "ws:gesperrt") throw new Error("unreadable");
      return load(key);
    };
    show();
    await waitFor(() => Boolean(banner()), "notice");
    expect(banner()!.textContent).toContain("Notiz andere");
  });

  test("says nothing without a cloud workspace (file mode)", async () => {
    await store("andere", true, "local");
    let asked = 0;
    expect(await findQueuedNotes({ storage, workspaceId: null, openKey: null, list: async () => (asked += 1, listed) })).toEqual([]);
    expect(asked).toBe(0);
  });

  test("drops the titles of the previous workspace at once, also when its list cannot be read", async () => {
    await store("andere", true);
    show();
    await waitFor(() => Boolean(banner()), "notice");
    listFails = true;
    show("de", "ws2");
    expect(banner()).toBeNull();
  });

  test("does not keep naming the note that is now open when the list cannot be read", async () => {
    await store("andere", true);
    show();
    await waitFor(() => Boolean(banner()), "notice");
    listFails = true;
    flushSync(() => useMindMapStore.setState({ document: note("andere") }));
    expect(banner()).toBeNull();
  });

  test("asks for the list only after the parent has set the new workspace", async () => {
    await store("andere", true, "ws2");
    let current = "ws";
    const asked: string[] = [];
    const tracking = { files: { list: async () => (asked.push(current), listed) } } as unknown as PlatformAdapter;
    // As in the app page: a parent effect hands the workspace to the adapter, after the effects of its children.
    function Parent() {
      useEffect(() => {
        current = "ws2";
      }, []);
      return <UnsentNotesBanner workspaceId="ws2" onOpen={() => undefined} />;
    }
    flushSync(() => root!.render(
      <LocaleProvider initialLocale="de">
        <PlatformProvider adapter={tracking}><Parent /></PlatformProvider>
      </LocaleProvider>,
    ));
    await waitFor(() => Boolean(banner()), "notice");
    expect(asked[0]).toBe("ws2");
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
