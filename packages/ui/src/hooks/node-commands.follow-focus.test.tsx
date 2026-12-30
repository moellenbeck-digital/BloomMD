import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { parseFile } from "@bloommd/core/browser";
import { useMindMapStore } from "./useMindMapStore";
import { moveNodeByCommand } from "./node-commands";

/** Ticket #1267, marker @t1267: following a moved node must not take the focus out of a field. */
const store = () => useMindMapStore.getState();
const id = (title: string) => [...store().document!.nodes.values()].find((node) => node.title === title)!.id;

describe("follow a moved node @t1267", () => {
  let frames: FrameRequestCallback[];
  let requests: string[];

  beforeEach(() => {
    const win = new Window({ url: "https://bloommd.test/app" });
    globalThis.window = win as unknown as Window & typeof globalThis.window;
    globalThis.document = win.document as unknown as Document;
    globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
    frames = [];
    requests = [];
    window.requestAnimationFrame = (callback: FrameRequestCallback) => frames.push(callback);
    window.addEventListener("bloommd:focus-node", ((event: CustomEvent<{ nodeId: string }>) => requests.push(event.detail.nodeId)) as EventListener);
    store().setDocument(parseFile("test.md", "# Root\n\n## A\n\n## B\n"));
    store().setSelectedNodeId(id("B"));
  });

  afterEach(() => store().setDocument(null));

  const flush = () => frames.splice(0).forEach((callback) => callback(0));

  test("asks for focus when no field is active", () => {
    moveNodeByCommand(id("B"), "up");
    flush();
    expect(requests).toEqual([id("B")]);
  });

  for (const html of ["<input>", "<textarea></textarea>", "<select></select>", "<div contenteditable='true' tabindex='0'></div>"]) {
    test(`leaves the focus in ${html}`, () => {
      moveNodeByCommand(id("B"), "up");
      document.body.innerHTML = html;
      const field = document.body.firstElementChild as HTMLElement;
      field.focus();
      flush();
      expect(requests).toEqual([]);
      expect(document.activeElement).toBe(field);
    });
  }
});
