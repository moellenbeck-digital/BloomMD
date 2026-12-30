import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { Window } from "happy-dom";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { parseFile } from "@bloommd/core/browser";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";
import { useMindMapStore } from "./useMindMapStore";

mock.module("@xyflow/react", () => ({
  Handle: (props: { type?: string }) => React.createElement("div", { "data-handle-type": props.type }),
  Position: { Left: "left", Right: "right" },
}));

const { MindMapNode } = await import("../components/MindMapNode");

const actions = {
  onNew: mock(() => undefined),
  onImport: () => undefined,
  onExport: () => undefined,
  onSave: mock(() => undefined),
  onReload: () => undefined,
  onToggleFileBrowser: () => undefined,
  onToggleCommandPalette: () => undefined,
  onToggleHelp: mock(() => undefined),
  onRootRename: mock((_event: { nodeId: string; previousTitle: string; newTitle: string }) => undefined),
};

/** Frames are held back: this is the slow machine on which the name field opens late. */
let frames: FrameRequestCallback[] = [];
let root: Root | null = null;

function installDom() {
  const win = new Window({ url: "https://bloommd.test/app" });
  globalThis.window = win as unknown as Window & typeof globalThis.window;
  globalThis.document = win.document as unknown as Document;
  globalThis.navigator = win.navigator as unknown as Navigator;
  globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
  globalThis.KeyboardEvent = win.KeyboardEvent as unknown as typeof KeyboardEvent;
  globalThis.MouseEvent = win.MouseEvent as unknown as typeof MouseEvent;
  frames = [];
  const hold = (callback: FrameRequestCallback) => frames.push(callback);
  globalThis.requestAnimationFrame = hold;
  globalThis.cancelAnimationFrame = () => undefined;
  window.requestAnimationFrame = hold as typeof window.requestAnimationFrame;
}

function Harness() {
  const doc = useMindMapStore((state) => state.document);
  const selected = useMindMapStore((state) => state.selectedNodeId);
  useKeyboardShortcuts(actions);
  if (!doc) return null;
  return (
    <>
      <div id="mindmap-canvas" tabIndex={-1} />
      <input data-testid="search" />
      {[...doc.nodes.entries()].map(([id, node]) => (
        <MindMapNode
          key={id}
          id={id}
          selected={id === selected}
          data={{ metadata: node.metadata, label: node.title, level: node.level, content: node.content, childCount: node.children.length, collapsed: false, linkCount: 0 }}
        />
      ))}
    </>
  );
}

const store = () => useMindMapStore.getState();
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const renameInput = () => document.querySelector<HTMLInputElement>("[data-testid='node-rename-input']");
const titles = () => [...store().document!.nodes.values()].map((node) => node.title);
const selectedTitle = () => store().document!.nodes.get(store().selectedNodeId!)!.title;
const nodeCount = () => store().document!.nodes.size;

function render() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const childId = store().document!.nodes.get(store().document!.rootId)!.children[0]!;
  store().setSelectedNodeId(childId);
  flushSync(() => root!.render(<Harness />));
  document.querySelector<HTMLElement>(`[data-node-id="${childId}"]`)!.focus();
}

/** One hardware key press: the keydown, then what the browser would type into a focused text field. */
function press(key: string, init: KeyboardEventInit = {}) {
  const target = (document.activeElement ?? document.body) as HTMLElement;
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  flushSync(() => { target.dispatchEvent(event); });
  if (event.defaultPrevented || init.metaKey || init.ctrlKey || target.tagName !== "INPUT") return event;
  const input = target as HTMLInputElement;
  if (key !== "Backspace" && Array.from(key).length !== 1) return event;
  const end = input.selectionEnd ?? input.value.length;
  let start = input.selectionStart ?? end;
  if (key === "Backspace" && start === end) start = Math.max(0, start - 1);
  const insert = key === "Backspace" ? "" : key;
  const next = input.value.slice(0, start) + insert + input.value.slice(end);
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, next);
  input.setSelectionRange(start + insert.length, start + insert.length);
  flushSync(() => { input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event); });
  return event;
}

const type = (text: string) => { for (const char of text) press(char); };

/** Lets the delayed creation finish: frames, renders and focus retries. */
async function openField() {
  for (let round = 0; round < 8; round += 1) {
    const due = frames;
    frames = [];
    flushSync(() => { for (const frame of due) frame(0); });
    await wait();
  }
}

/** A node React Flow still keeps hidden: the name field is mounted but ignores focus(). */
function blockFieldFocus() {
  const proto = window.HTMLInputElement.prototype;
  const focus = proto.focus;
  proto.focus = function (this: InstanceType<typeof window.HTMLInputElement>, ...args) {
    if (this.getAttribute("data-testid") !== "node-rename-input") focus.apply(this, args);
  };
  return () => { proto.focus = focus; };
}

async function doubleClick(id: string) {
  const node = document.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
  flushSync(() => { node.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }) as unknown as Event); });
  await openField();
}

const pointerDown = (target: Element) => {
  flushSync(() => { target.dispatchEvent(new window.Event("pointerdown", { bubbles: true }) as unknown as Event); });
};

describe("typing between Tab/Enter and the open name field (#1262)", () => {
  beforeEach(() => {
    installDom();
    store().setDocument(parseFile("test.md", "# Root\n\n## Existing\n"));
    store().setEditorVisible(false);
    actions.onSave.mockClear();
    actions.onNew.mockClear();
    actions.onToggleHelp.mockClear();
  });

  afterEach(async () => {
    setSystemTime();
    await wait(80);
    root?.unmount();
    root = null;
    store().setDocument(null);
  });

  for (const key of ["Tab", "Enter"]) {
    test(`„Anruf" typed right after ${key} arrives completely`, async () => {
      render();
      press(key);
      expect(renameInput()).toBeNull();
      type("Anruf");
      await openField();
      expect(renameInput()?.value).toBe("Anruf");
      expect(document.activeElement).toBe(renameInput()!);
      type(" Meier");
      press("Enter");
      expect(selectedTitle()).toBe("Anruf Meier");
      expect(nodeCount()).toBe(3);
    });
  }

  test("command keys are text while waiting and neither move, delete nor open help", async () => {
    render();
    press("Tab");
    const id = store().selectedNodeId;
    type("r?R r");
    for (const key of ["ArrowLeft", "ArrowUp", "Delete"]) expect(press(key).defaultPrevented).toBe(true);
    expect(store().selectedNodeId).toBe(id);
    expect(renameInput()).toBeNull();
    expect(actions.onToggleHelp).not.toHaveBeenCalled();
    await openField();
    expect(renameInput()?.value).toBe("r?R r");
    expect(nodeCount()).toBe(3);
  });

  test("Backspace edits the typed text and alone clears the default title without deleting the node", async () => {
    render();
    press("Tab");
    type("Ax");
    press("Backspace");
    type("b");
    await openField();
    expect(renameInput()?.value).toBe("Ab");
    press("Enter");
    press("Tab");
    press("Backspace");
    await openField();
    expect(renameInput()?.value).toBe("");
    expect(nodeCount()).toBe(4);
  });

  test("without typing the field opens with the default title selected", async () => {
    render();
    press("Tab");
    await openField();
    const input = renameInput()!;
    expect(input.value).toBe(selectedTitle());
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
  });

  for (const key of ["Enter", "Tab"]) {
    test(`${key} while waiting stores the name and opens no field`, async () => {
      render();
      press("Tab");
      type("Anruf");
      press(key);
      expect(selectedTitle()).toBe("Anruf");
      await openField();
      expect(renameInput()).toBeNull();
      expect(nodeCount()).toBe(3);
      expect(press("r").defaultPrevented).toBe(true);
    });
  }

  test("Escape while waiting discards the text and opens no field", async () => {
    render();
    press("Tab");
    const title = selectedTitle();
    type("Anruf");
    press("Escape");
    await openField();
    expect(renameInput()).toBeNull();
    expect(selectedTitle()).toBe(title);
    expect(nodeCount()).toBe(3);
  });

  test("a held Tab or Enter key neither ends the wait nor creates further nodes", async () => {
    render();
    press("Tab");
    press("Tab", { repeat: true });
    press("Enter", { repeat: true });
    type("A");
    await openField();
    expect(renameInput()?.value).toBe("A");
    expect(nodeCount()).toBe(3);
  });

  test("several nodes typed in one go keep every name", async () => {
    render();
    press("Tab");
    type("eins");
    press("Enter");
    press("Enter");
    type("zwei");
    press("Enter");
    press("Tab");
    type("drei");
    await openField();
    expect(renameInput()?.value).toBe("drei");
    press("Enter");
    expect(titles()).toEqual(["Root", "Existing", "eins", "zwei", "drei"]);
  });

  test("Cmd/Ctrl shortcuts stay shortcuts and do not become text", async () => {
    render();
    press("Tab");
    type("a");
    press("s", { metaKey: true });
    press("n", { ctrlKey: true });
    expect(actions.onSave).toHaveBeenCalledTimes(1);
    expect(actions.onNew).toHaveBeenCalledTimes(1);
    await openField();
    expect(renameInput()?.value).toBe("a");
  });

  test("Cmd+Enter stores the typed name before it opens the editor", async () => {
    render();
    press("Tab");
    type("Anruf");
    press("Enter", { metaKey: true });
    expect(selectedTitle()).toBe("Anruf");
    expect(store().editorVisible).toBe(true);
    await openField();
    expect(renameInput()).toBeNull();
  });

  test("umlauts, AltGr and Option characters arrive; a dead key keeps only its base letter", async () => {
    render();
    press("Tab");
    type("Üöäß");
    press("@", { ctrlKey: true, altKey: true });
    press("@", { altKey: true, code: "KeyL" });
    // Without a focused field the browser composes nothing: the accent of a dead key is lost.
    press("Dead");
    press("e");
    expect(press("Process", { isComposing: true }).defaultPrevented).toBe(false);
    await openField();
    expect(renameInput()?.value).toBe("Üöäß@@e");
  });

  for (const key of ["Enter", "Escape"]) {
    test(`${key} while the mounted field cannot take the focus: double click still opens it`, async () => {
      render();
      press("Tab");
      const id = store().selectedNodeId!;
      const unblock = blockFieldFocus();
      await openField();
      expect(renameInput()).not.toBeNull();
      type("abc");
      press(key);
      await openField();
      unblock();
      expect(renameInput()).toBeNull();
      const title = selectedTitle();
      await doubleClick(id);
      expect(renameInput()?.value).toBe(title);
      expect(document.activeElement).toBe(renameInput()!);
    });
  }

  test("text discarded by another selection never comes back on a later double click", async () => {
    render();
    press("Tab");
    const id = store().selectedNodeId!;
    const title = selectedTitle();
    const unblock = blockFieldFocus();
    await openField();
    type("abc");
    flushSync(() => store().setSelectedNodeId(store().document!.rootId));
    await openField();
    unblock();
    flushSync(() => store().setSelectedNodeId(id));
    await doubleClick(id);
    expect(renameInput()?.value).toBe(title);
    press("Enter");
    expect(selectedTitle()).toBe(title);
  });

  for (const key of ["Enter", "Tab"]) {
    test(`${key} on the waiting root of a new file renames through the host, not only the title`, () => {
      render();
      const rootId = store().document!.rootId;
      flushSync(() => store().setSelectedNodeId(rootId));
      actions.onRootRename.mockClear();
      flushSync(() => store().requestAutoEditNode(rootId));
      type("Projekt");
      press(key);
      expect(actions.onRootRename.mock.calls).toEqual([[{ nodeId: rootId, previousTitle: "Root", newTitle: "Projekt" }]]);
      expect(selectedTitle()).toBe("Root");
    });
  }

  for (const target of ["elsewhere", "the new node itself"]) {
    test(`a click ${target} stores the typed name like leaving the open field`, async () => {
      render();
      press("Tab");
      const id = store().selectedNodeId!;
      type("abc");
      pointerDown(target === "elsewhere" ? document.body : document.querySelector(`[data-node-id="${id}"]`)!);
      expect(selectedTitle()).toBe("abc");
      expect(press("x").defaultPrevented).toBe(false);
      await openField();
      expect(renameInput()).toBeNull();
      expect(titles()).toEqual(["Root", "Existing", "abc"]);
    });
  }

  test("a click stores the name even after the time limit, as long as the field never had the focus", () => {
    render();
    setSystemTime(new Date("2026-01-01T00:00:00Z"));
    press("Tab");
    type("abc");
    setSystemTime(new Date("2026-01-01T00:00:05Z"));
    pointerDown(document.body);
    expect(selectedTitle()).toBe("abc");
  });

  test("a click without typed text still lets the field open", async () => {
    render();
    press("Tab");
    pointerDown(document.body);
    expect(press("x").defaultPrevented).toBe(false);
    const title = selectedTitle();
    await openField();
    expect(renameInput()?.value).toBe(title);
  });

  test("a click after a map switch writes nothing", () => {
    render();
    press("Tab");
    type("abc");
    store().setDocument(parseFile("other.md", "# Other\n\n## Child\n"));
    pointerDown(document.body);
    expect(titles()).toEqual(["Other", "Child"]);
  });

  test("typing into another field is left alone", () => {
    render();
    press("Tab");
    document.querySelector<HTMLInputElement>("[data-testid='search']")!.focus();
    expect(press("a").defaultPrevented).toBe(false);
  });

  test("another selection or another map discards the typed text", async () => {
    render();
    press("Tab");
    type("abc");
    const newId = store().selectedNodeId!;
    store().setSelectedNodeId(store().document!.rootId);
    store().setSelectedNodeId(newId);
    expect(press("x").defaultPrevented).toBe(false);
    press("Tab");
    type("abc");
    store().setDocument(parseFile("other.md", "# Other\n\n## Child\n"));
    expect(press("x").defaultPrevented).toBe(false);
    await openField();
    expect(renameInput()).toBeNull();
    expect(titles()).toEqual(["Other", "Child"]);
  });

  test("after the time limit no key is swallowed any more", () => {
    render();
    setSystemTime(new Date("2026-01-01T00:00:00Z"));
    press("Tab");
    expect(press("a").defaultPrevented).toBe(true);
    setSystemTime(new Date("2026-01-01T00:00:03Z"));
    expect(press("b").defaultPrevented).toBe(false);
    expect(press("Backspace").defaultPrevented).toBe(true); // back to the canvas command: delete node
    expect(nodeCount()).toBe(2);
  });

  test("a read-only map creates nothing and takes over no keys", () => {
    render();
    useMindMapStore.setState({ readOnly: true });
    press("Tab");
    expect(press("a").defaultPrevented).toBe(false);
    expect(nodeCount()).toBe(2);
    useMindMapStore.setState({ readOnly: false });
  });
});
