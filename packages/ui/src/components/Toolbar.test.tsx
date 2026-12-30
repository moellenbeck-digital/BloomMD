import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import React, { act, createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { buildWorkspaceMindMap, parseFile } from "@bloommd/core/browser";
import { Toolbar, type ToolbarHandle } from "./Toolbar";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { translations } from "../i18n/translations";

let root: Root | null = null;

afterEach(() => {
  if (root) flushSync(() => root?.unmount());
  root = null;
  useMindMapStore.getState().setDocument(null);
});

test("@t19 saving a workspace neither writes nor shows a success check", async () => {
  const win = new Window({ url: "https://bloommd.test/desktop" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const ref = createRef<ToolbarHandle>();
  let saves = 0;
  useMindMapStore.getState().setDocument(buildWorkspaceMindMap([
    { path: "digitaler-avatar.md", markdown: "# Digitaler Avatar\n" },
  ], { source: "/temporary-vault" }));
  root = createRoot(container);
  flushSync(() => root!.render(<Toolbar ref={ref} onSaveFile={() => { saves += 1; }} />));
  await ref.current!.triggerSave();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync(() => {});
  expect(saves).toBe(0);
  expect(container.querySelector(".lucide-check")).toBeNull();
  expect(useMindMapStore.getState().statusMessage).toBe(translations.de.derivedWorkspaceSave);

  flushSync(() => useMindMapStore.getState().setDocument(parseFile("digitaler-avatar.md", "# Digitaler Avatar\n")));
  await ref.current!.triggerSave();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync(() => {});
  expect(saves).toBe(1);
  expect(container.querySelector(".lucide-check")).not.toBeNull();
});

test("@t19 workspace save hint disappears when a file is opened and the file stays saveable", async () => {
  const win = new Window({ url: "https://bloommd.test/desktop" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const ref = createRef<ToolbarHandle>();
  let saves = 0;
  useMindMapStore.getState().setDocument(buildWorkspaceMindMap([
    { path: "digitaler-avatar.md", markdown: "# Digitaler Avatar\n" },
  ], { source: "/temporary-vault" }));
  root = createRoot(container);
  flushSync(() => root!.render(<Toolbar ref={ref} onSaveFile={() => { saves += 1; }} />));
  await ref.current!.triggerSave();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(useMindMapStore.getState().statusMessage).toBe(translations.de.derivedWorkspaceSave);

  flushSync(() => useMindMapStore.getState().setDocument(parseFile("digitaler-avatar.md", "# Digitaler Avatar\n")));
  expect(useMindMapStore.getState().statusMessage).toBeNull();
  await ref.current!.triggerSave();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync(() => {});
  expect(saves).toBe(1);
  expect(useMindMapStore.getState().statusMessage).toBeNull();
  expect(container.querySelector(".lucide-check")).not.toBeNull();
});

test("#3 the history button is offered only when the host supports it, and needs an open note", () => {
  const win = new Window({ url: "https://bloommd.test/desktop" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  let opened = 0;

  flushSync(() => root!.render(<Toolbar />));
  expect(container.querySelector("[data-testid='toolbar-history']")).toBeNull();

  flushSync(() => root!.render(<Toolbar onOpenHistory={() => { opened += 1; }} />));
  const button = container.querySelector<HTMLButtonElement>("[data-testid='toolbar-history']")!;
  expect(button.disabled).toBe(true);

  flushSync(() => useMindMapStore.getState().setDocument(parseFile("note.md", "# Note\n")));
  expect(button.disabled).toBe(false);
  button.click();
  expect(opened).toBe(1);
});

function mountToolbar(props: React.ComponentProps<typeof Toolbar> = {}) {
  const win = new Window({ url: "https://bloommd.test/app" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  globalThis.FileReader = win.FileReader as unknown as typeof FileReader;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const ref = createRef<ToolbarHandle>();
  root = createRoot(container);
  flushSync(() => root!.render(<Toolbar ref={ref} {...props} />));
  return { win, container, ref };
}

const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

// Runs `action` inside act(): React renders and runs the effects (e.g. the Escape listener of the export menu)
// before this resolves, so the tests need no timer to synchronise with them. `action` may return a promise to await.
async function inAct(action: () => void | Promise<unknown>) {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => { await action(); });
  } finally {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  }
}

// Resolves on the next change of the status message; subscribe before the action that causes it.
function nextStatusMessage() {
  return new Promise<void>((resolve) => {
    const unsubscribe = useMindMapStore.subscribe((state, previous) => {
      if (state.statusMessage !== previous.statusMessage) { unsubscribe(); resolve(); }
    });
  });
}

const exportMenu = (container: HTMLElement) => container.querySelector("[data-testid='export-menu']");
const clickExportButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>("[data-testid='toolbar-export']")!.click();

test("@t6 the export button opens a menu with all five formats in a fixed order, none locked", async () => {
  const { container } = mountToolbar();
  flushSync(() => useMindMapStore.getState().setDocument(parseFile("reise.md", "# Reise\n")));
  expect(exportMenu(container) === null).toBe(true);
  await inAct(() => clickExportButton(container));
  const menu = exportMenu(container)!;
  expect(menu !== null).toBe(true);
  const items = Array.from(menu.querySelectorAll<HTMLElement>("[role='menuitem']"));
  expect(items.map((item) => item.getAttribute("data-testid"))).toEqual(["export-markdown", "export-opml", "export-pdf", "export-png", "export-svg"]);
  expect(items.map((item) => item.textContent)).toEqual(["Markdown (.md)", "OPML (.opml)", "PDF (.pdf)", "PNG (.png)", "SVG (.svg)"]);
  for (const item of items) {
    expect(item.hasAttribute("disabled")).toBe(false);
    expect(item.getAttribute("aria-disabled")).toBeNull();
  }
  expect(menu.textContent).not.toMatch(/\b(Pro|Abo|Upgrade|Premium)\b/i);
});

test("@t6 @t525 Cmd+E (triggerExport) toggles the export menu and Escape closes it", async () => {
  const { container, ref } = mountToolbar();
  flushSync(() => useMindMapStore.getState().setDocument(parseFile("reise.md", "# Reise\n")));
  await inAct(() => ref.current!.triggerExport());
  expect(exportMenu(container) !== null).toBe(true);
  await inAct(() => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })); });
  expect(exportMenu(container) !== null).toBe(false);
});

test("@t6 Markdown and OPML entries hand <Title>.md / <Title>.opml to the platform", async () => {
  const delivered: Array<{ filename: string; mimeType: string; text: string }> = [];
  let onDelivered: () => void = () => {};
  const { container } = mountToolbar({ onDeliverExport: (file) => { delivered.push({ filename: file.filename, mimeType: file.mimeType, text: new TextDecoder().decode(file.data) }); onDelivered(); } });
  flushSync(() => useMindMapStore.getState().setDocument(parseFile("reise.md", "---\ntitle: Reise\n---\n# Reise\n\n## Hotel\n")));
  for (const format of ["markdown", "opml"]) {
    await inAct(() => clickExportButton(container));
    expect(exportMenu(container) !== null).toBe(true);
    // The delivery runs asynchronously after the click; wait for the platform call itself, not for a time.
    const handedOver = new Promise<void>((resolve) => { onDelivered = resolve; });
    await inAct(async () => {
      container.querySelector<HTMLButtonElement>(`[data-testid='export-${format}']`)!.click();
      await handedOver;
    });
    expect(exportMenu(container) !== null).toBe(false);
  }
  expect(delivered.map((file) => file.filename)).toEqual(["Reise.md", "Reise.opml"]);
  expect(delivered[0]!.text).toContain("## Hotel");
  expect(delivered[1]!.text).toContain('<outline text="Hotel"/>');
});

test("@t6 the workspace map hides export and protects the keyboard entry point", async () => {
  const delivered: string[] = [];
  const { container, ref } = mountToolbar({ onDeliverExport: (file) => { delivered.push(file.filename); } });
  flushSync(() => useMindMapStore.getState().setDocument(buildWorkspaceMindMap([{ path: "a.md", markdown: "# A\n" }], { source: "/vault" })));
  expect(container.querySelector("[data-testid='toolbar-export']")).toBeNull();
  await inAct(() => ref.current!.triggerExport());
  expect(exportMenu(container) === null).toBe(true);
  expect(delivered).toEqual([]);
  expect(useMindMapStore.getState().statusMessage).toBe(translations.de.derivedWorkspaceExport);
});

test("@t6 a map export without a mounted map reports it instead of failing silently", async () => {
  const delivered: string[] = [];
  const { container } = mountToolbar({ onDeliverExport: (file) => { delivered.push(file.filename); } });
  flushSync(() => useMindMapStore.getState().setDocument(parseFile("reise.md", "# Reise\n")));
  await inAct(() => clickExportButton(container));
  // The failure is reported asynchronously through the store; wait for that change, not for a time.
  const reported = nextStatusMessage();
  await inAct(async () => {
    container.querySelector<HTMLButtonElement>("[data-testid='export-png']")!.click();
    await reported;
  });
  expect(delivered).toEqual([]);
  expect(useMindMapStore.getState().statusMessage).toBe(translations.de.exportNoMap);
});

test("@t6 import accepts .opml and opens a new map titled by the file name", async () => {
  const created: Parameters<NonNullable<React.ComponentProps<typeof Toolbar>["onNewFile"]>>[0][] = [];
  let onCreated: () => void = () => {};
  const { win, container } = mountToolbar({ onNewFile: (doc) => { created.push(doc); onCreated(); return true; } });
  const input = container.querySelector<HTMLInputElement>("input[type='file']")!;
  expect(input.getAttribute("accept")).toContain(".opml");
  const file = new win.File([`<opml version="2.0"><head><title>Plan</title></head><body><outline text="Root"><outline text="Kind" _note="Notiz"/></outline></body></opml>`], "Wechsel.opml");
  Object.defineProperty(input, "files", { value: [file] });
  const imported = new Promise<void>((resolve) => { onCreated = resolve; });
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
  await imported;
  const doc = created[0]!;
  expect(doc.frontmatter.title).toBe("Wechsel");
  expect([...doc.nodes.values()].map((node) => node.title)).toEqual(["Root", "Kind"]);
  expect(created.map((entry) => entry.filePath)).toEqual(["Wechsel.md"]);
});

test("@t1311 the import dialog takes several files; each becomes its own map, one after the other, with the file text as written", async () => {
  const created: Array<{ path: string; verified: unknown }> = [];
  const running: string[] = [];
  let onDone: () => void = () => {};
  const { win, container } = mountToolbar({
    onNewFile: async (doc) => {
      running.push(`start ${doc.filePath}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running.push(`end ${doc.filePath}`);
      created.push({ path: doc.filePath, verified: doc.frontmatter.verified });
      if (created.length === 3) onDone();
      return true;
    },
  });
  const input = container.querySelector<HTMLInputElement>("input[type='file']")!;
  expect(input.multiple).toBe(true);
  const sign = "verified:\n  - by: Max\n    at: \"2026-12-01\"\n    content_hash: \"sha256:abc\"\n";
  const files = [
    new win.File([`---\n${sign}---\n# Eins\n\nText\n`], "Eins.md"),
    new win.File(["# Zwei\n\nOhne Vermerk\n"], "Zwei.md"),
    new win.File([`---\n${sign}---\n# Drei\n`], "Drei.md"),
  ];
  Object.defineProperty(input, "files", { value: files });
  const done = new Promise<void>((resolve) => { onDone = resolve; });
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
  await done;
  expect(created.map((entry) => entry.path)).toEqual(["Eins.md", "Zwei.md", "Drei.md"]);
  // Strictly one after the other: the host saves and opens a map before the next one starts.
  expect(running).toEqual(["start Eins.md", "end Eins.md", "start Zwei.md", "end Zwei.md", "start Drei.md", "end Drei.md"]);
  const entry = (created[0]!.verified as Array<Record<string, string>>)[0]!;
  expect(entry).toMatchObject({ by: "Max", content_hash: "sha256:abc" });
  expect(String(entry.at)).toContain("2026-12-01");
  expect(created[1]!.verified).toBeUndefined();
});

test("@t1311 a file that cannot be read is reported and skipped; the other files are still imported", async () => {
  const created: string[] = [];
  let onDone: () => void = () => {};
  const { win, container } = mountToolbar({ onNewFile: (doc) => { created.push(doc.filePath); if (created.length === 2) onDone(); return true; } });
  const input = container.querySelector<HTMLInputElement>("input[type='file']")!;
  Object.defineProperty(input, "files", {
    value: [new win.File(["# A\n"], "A.md"), new win.File(["<opml><body><outline text='x'>"], "kaputt.opml"), new win.File(["# B\n"], "B.md")],
  });
  const done = new Promise<void>((resolve) => { onDone = resolve; });
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
  await done;
  expect(created).toEqual(["A.md", "B.md"]);
  expect(useMindMapStore.getState().statusMessage).toContain(translations.de.importOpmlFailed);
});

test("@t6 a broken OPML file shows a clear message and opens nothing", async () => {
  const created: string[] = [];
  const { win, container } = mountToolbar({ onNewFile: (doc) => { created.push(doc.filePath); return true; } });
  flushSync(() => useMindMapStore.getState().setDocument(parseFile("alt.md", "# Alt\n")));
  const input = container.querySelector<HTMLInputElement>("input[type='file']")!;
  Object.defineProperty(input, "files", { value: [new win.File(["<opml><body><outline text='x'>"], "kaputt.opml")] });
  const reported = nextStatusMessage();
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
  await reported;
  expect(created).toEqual([]);
  expect(useMindMapStore.getState().document!.frontmatter.title).toBe("alt");
  expect(useMindMapStore.getState().statusMessage).toContain(translations.de.importOpmlFailed);
});

test("@t556 the autosave switch exists only when the host passes it: optional prop, no switch for Web and Obsidian", () => {
  const win = new Window({ url: "https://bloommd.test/desktop" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const open = () => {
    flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="toolbar-help-menu"]')!.click());
  };
  flushSync(() => root!.render(<Toolbar onToggleHelp={() => {}} />));
  open();
  expect(container.querySelector('[data-testid="toolbar-autosave"]')).toBeNull();
  expect(container.querySelector("#autosave-setting-hint")).toBeNull();
  open();

  const changes: boolean[] = [];
  flushSync(() => root!.render(<Toolbar onToggleHelp={() => {}} autosave={{ enabled: true, onChange: (enabled) => changes.push(enabled) }} />));
  open();
  const toggle = container.querySelector<HTMLButtonElement>('[data-testid="toolbar-autosave"]')!;
  expect(toggle.getAttribute("role")).toBe("menuitemcheckbox");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(toggle.getAttribute("aria-describedby")).toBe("autosave-setting-hint");
  expect(toggle.textContent).toContain(translations.de.automaticSaving);
  expect(container.querySelector("#autosave-setting-hint")?.textContent).toBe(translations.de.autosaveSafetyHint);
  flushSync(() => toggle.click());
  expect(changes).toEqual([false]);
});

test("@t556 every autosave text exists in German and English", () => {
  for (const locale of ["de", "en"] as const) {
    for (const key of ["automaticSaving", "autosaveEnabled", "autosaveDisabled", "autosaveSafetyHint", "unsavedChanges"] as const) {
      expect(translations[locale][key].length).toBeGreaterThan(3);
    }
  }
  expect(translations.de.autosaveDisabled).toBe("Autosave aus");
  expect(translations.en.autosaveDisabled).toBe("Autosave off");
});

test("@t19 saving in the derived graph view shows the hint and writes nothing, even with a file document in the store", async () => {
  const win = new Window({ url: "https://bloommd.test/desktop" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const ref = createRef<ToolbarHandle>();
  let saves = 0;
  useMindMapStore.getState().setDocument(parseFile("digitaler-avatar.md", "# Digitaler Avatar\n"));
  root = createRoot(container);
  flushSync(() => root!.render(<Toolbar ref={ref} derivedViewActive onSaveFile={() => { saves += 1; }} />));
  await ref.current!.triggerSave();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(useMindMapStore.getState().statusMessage).toBe(translations.de.derivedWorkspaceSave);
  expect(saves).toBe(0);
  expect(container.querySelector(".lucide-check")).toBeNull();
});

async function renderToolbar(props: React.ComponentProps<typeof Toolbar>) {
  const win = new Window({ url: "https://bloommd.test/app" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const ref = createRef<ToolbarHandle>();
  useMindMapStore.getState().setDocument(parseFile("plan.md", "# Plan\n"));
  root = createRoot(container);
  flushSync(() => root!.render(<Toolbar ref={ref} {...props} />));
  const button = (testId: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  return { ref, container, button };
}

test("@t838 a viewer gets no active New, Save or Import, also not by shortcut", async () => {
  let writes = 0;
  const { ref, button } = await renderToolbar({ canWrite: false, onSaveFile: () => { writes += 1; }, onCreateNew: async () => { writes += 1; }, onImportFile: async () => { writes += 1; } });
  for (const testId of ["toolbar-new", "toolbar-save", "toolbar-import"]) expect(button(testId)?.disabled).toBe(true);
  ref.current!.triggerNew();
  await ref.current!.triggerSave();
  ref.current!.triggerImport();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(writes).toBe(0);
});

test("@t838 an editor keeps the buttons and can create a map in an area", async () => {
  const created: string[] = [];
  const { button, container } = await renderToolbar({
    onNewFile: (doc) => { created.push(doc.filePath); },
    newMapAreas: [{ label: "Team/ops", filenameFor: (filename) => `Team › ops – ${filename}` }],
  });
  for (const testId of ["toolbar-new", "toolbar-save", "toolbar-import"]) expect(button(testId)?.disabled).toBe(false);
  flushSync(() => button("toolbar-new-in-area")!.click());
  const item = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((entry) => entry.textContent === "Team/ops")!;
  flushSync(() => item.click());
  expect(created).toHaveLength(1);
  expect(created[0]).toStartWith("Team › ops – mindmap-");
});

test("#882 a host that creates new maps gets the draft; the open document is left to the host", async () => {
  const win = new Window({ url: "https://bloommd.test/app" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const ref = createRef<ToolbarHandle>();
  const drafts: string[] = [];
  useMindMapStore.getState().setDocument(parseFile("alpha.md", "# Alpha\n"));
  root = createRoot(container);
  flushSync(() => root!.render(<Toolbar ref={ref} onNewFile={(doc) => { drafts.push(doc.filePath); return false; }} />));
  ref.current!.triggerNew();
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(drafts).toHaveLength(1);
  expect(useMindMapStore.getState().document?.filePath).toBe("alpha.md");
});

test("importing a note with invalid YAML names the file and the reason (#1261)", async () => {
  const win = new Window({ url: "https://bloommd.test/app" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  globalThis.FileReader = win.FileReader as unknown as typeof FileReader;
  const container = document.createElement("div");
  document.body.appendChild(container);
  let created = 0;
  root = createRoot(container);
  flushSync(() => root!.render(<Toolbar onNewFile={() => { created += 1; return true; }} />));

  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new win.File(["---\ntitle: Synthetic: broken\n---\n# Broken\n"], "broken.md", { type: "text/markdown" });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  flushSync(() => { input.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event); });
  for (let i = 0; i < 50 && !useMindMapStore.getState().statusMessage; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));

  expect(useMindMapStore.getState().statusMessage).toStartWith("broken.md: ");
  expect(useMindMapStore.getState().statusMessage).toContain("YAML");
  expect(created).toBe(0);
});

test("a save reported as not done shows no success check", async () => {
  const win = new Window({ url: "https://bloommd.test/desktop" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.localStorage = win.localStorage;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const ref = createRef<ToolbarHandle>();
  useMindMapStore.getState().setDocument(parseFile("digitaler-avatar.md", "# Digitaler Avatar\n"));
  root = createRoot(container);
  flushSync(() => root!.render(<Toolbar ref={ref} onSaveFile={async () => false} />));
  await ref.current!.triggerSave();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync(() => {});
  expect(container.querySelector(".lucide-check")).toBeNull();
});
