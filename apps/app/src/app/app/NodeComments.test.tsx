import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { Window } from "happy-dom";
import { NodeComments } from "./NodeComments";
import type { NodeComment } from "./node-comments";

// Ticket #1303: the order of the answers is set by the test, never by timing.

// react-dom looks for a DOM once, when it is loaded; without one here it would never report typing.
const hadWindow = "window" in globalThis;
if (!hadWindow) Object.assign(globalThis, { window: new Window(), document: new Window().document });
const { createRoot } = await import("react-dom/client");
if (!hadWindow) {
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
}

const GLOBALS = ["window", "document", "navigator", "HTMLElement", "HTMLTextAreaElement", "Node", "Event", "fetch", "IS_REACT_ACT_ENVIRONMENT"] as const;

interface PendingRequest {
  method: string;
  url: string;
  answer: (data: unknown) => Promise<void>;
}

const comment = (id: string, nodeId: string, createdAt: string): NodeComment => ({ id, nodeId, parentId: null, body: `Text ${id}`, authorName: "Ada", createdAt });
const OLD = comment("old", "a", "2026-12-22T10:00:00.000Z");
const SENT = comment("sent", "a", "2026-12-22T11:00:00.000Z");
const OTHER = comment("other", "b", "2026-12-22T09:00:00.000Z");

let window: Window;
let root: Root;
let requests: PendingRequest[];
let previous: [string, PropertyDescriptor | undefined][];

beforeEach(async () => {
  previous = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  window = new Window();
  requests = [];
  const fetchStub = (url: string, init?: { method?: string }) =>
    new Promise((resolve) => {
      requests.push({
        method: init?.method ?? "GET",
        url,
        answer: (data) => act(async () => resolve({ ok: true, status: 200, json: async () => data })),
      });
    });
  const values: Record<(typeof GLOBALS)[number], unknown> = {
    window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    Node: window.Node,
    Event: window.Event,
    fetch: fetchStub,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const name of GLOBALS) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[name] });
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  await window.happyDOM.close();
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const show = (nodeId: string) => act(async () => root.render(<NodeComments workspaceId="w" filename="map.md" nodeId={nodeId} locale="de" />));

const bodies = () => [...document.querySelectorAll('[data-testid="node-comment-body"]')].map((element) => element.textContent);

async function send(text: string) {
  const input = document.querySelector('[data-testid="node-comment-input"]') as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  const submit = document.querySelector('[data-testid="node-comment-submit"]') as HTMLButtonElement;
  await act(async () => submit.click());
}

describe("NodeComments, answers arriving late (#1303)", () => {
  test("a comment sent before loading has finished stays when the older list arrives", async () => {
    await show("a");
    await send(SENT.body);
    const [load, save] = requests;
    expect([load?.method, save?.method]).toEqual(["GET", "POST"]);
    await save!.answer({ comment: SENT });
    expect(bodies()).toEqual([SENT.body]);
    await load!.answer({ comments: [OLD] });
    expect(bodies()).toEqual([OLD.body, SENT.body]);
  });

  test("the loaded list that already holds the sent comment shows it once", async () => {
    await show("a");
    await send(SENT.body);
    await requests[1]!.answer({ comment: SENT });
    await requests[0]!.answer({ comments: [OLD, SENT] });
    expect(bodies()).toEqual([OLD.body, SENT.body]);
  });

  test("answers for the node left behind do not show on the next node", async () => {
    await show("a");
    await send(SENT.body);
    await show("b");
    const [loadA, saveA, loadB] = requests;
    expect(loadB?.url).toContain("node=b");
    await saveA!.answer({ comment: SENT });
    expect(bodies()).toEqual([]);
    await loadB!.answer({ comments: [OTHER] });
    await loadA!.answer({ comments: [OLD] });
    expect(bodies()).toEqual([OTHER.body]);
  });
});
