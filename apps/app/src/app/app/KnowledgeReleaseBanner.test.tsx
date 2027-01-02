import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { Window } from "happy-dom";
import { KnowledgeReleaseBanner } from "./KnowledgeReleaseBanner";
import type { ReleaseStatusView } from "./knowledge-release-banner";

// Ticket #1596: the button on the card calls the same API as /freigabe and then shows the state "freigegeben".

const hadWindow = "window" in globalThis;
if (!hadWindow) Object.assign(globalThis, { window: new Window(), document: new Window().document });
const { createRoot } = await import("react-dom/client");
if (!hadWindow) {
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
}

const GLOBALS = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "fetch", "IS_REACT_ACT_ENVIRONMENT"] as const;
const FILE = "Team › ops – Karte.md";

const waiting: ReleaseStatusView = { filename: FILE, wissens: true, karte: true, freigabe: "zur-freigabe", verifiziert: false, darfFreigeben: true };
const released: ReleaseStatusView = { ...waiting, freigabe: "freigegeben", verifiziert: true };

let window: Window;
let root: Root;
let previous: [string, PropertyDescriptor | undefined][];
let calls: Array<{ method: string; url: string; body?: unknown }>;
let state: ReleaseStatusView;
let postAnswer: { status: number; body: unknown };

beforeEach(async () => {
  previous = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  window = new Window();
  calls = [];
  state = waiting;
  postAnswer = { status: 200, body: { ok: true, freigabe: "freigegeben" } };
  const fetchStub = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
    if (method === "POST") {
      if (postAnswer.status === 200) state = released;
      return { ok: postAnswer.status === 200, status: postAnswer.status, json: async () => postAnswer.body, body: null };
    }
    return { ok: true, status: 200, json: async () => state, body: null };
  };
  const values: Record<(typeof GLOBALS)[number], unknown> = {
    window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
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

const show = (filename: string | null = FILE, withClosedSession?: (send: () => Promise<Response>) => Promise<Response>) =>
  act(async () => root.render(<KnowledgeReleaseBanner filename={filename} workspaceId="w1" revision={1} locale="de" withClosedSession={withClosedSession} />));
const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

describe("KnowledgeReleaseBanner (#1596)", () => {
  test("a card that waits shows the button; the click releases it through the API and the card shows freigegeben", async () => {
    await show();
    expect(calls).toEqual([{ method: "GET", url: "/api/knowledge-release?filename=Team%20%E2%80%BA%20ops%20%E2%80%93%20Karte.md&workspace=w1" }]);
    expect(byId("knowledge-release-text")?.textContent).toContain("wartet auf Freigabe");
    await act(async () => byId("knowledge-release-approve")!.click());
    expect(calls[1]).toEqual({ method: "POST", url: "/api/knowledge-release?workspace=w1", body: { filename: FILE, action: "freigeben" } });
    expect(byId("knowledge-release-approve")).toBeNull();
    expect(byId("knowledge-release-state")?.textContent).toContain("Stand: freigegeben");
  });

  test("the release runs inside the wrapper that leaves the sync session, and the answer of the call is what the banner reads", async () => {
    const order: string[] = [];
    await show(FILE, async (send) => {
      order.push("session closed");
      const response = await send();
      order.push("session joined again");
      return response;
    });
    await act(async () => byId("knowledge-release-approve")!.click());
    expect(order).toEqual(["session closed", "session joined again"]);
    expect(calls[1]?.method).toBe("POST");
    expect(byId("knowledge-release-state")?.textContent).toContain("Stand: freigegeben");
  });

  test("released without a person's sign-off says so and offers the same button", async () => {
    state = { ...waiting, freigabe: "freigegeben" };
    await show();
    expect(byId("knowledge-release-text")?.textContent).toContain("noch nicht von einem Menschen geprüft");
    expect(byId("knowledge-release-approve")).not.toBeNull();
  });

  test("a person who may not release, a plain note and a card that is done show nothing", async () => {
    state = { ...waiting, darfFreigeben: false, grund: "selbstfreigabe" };
    await show();
    expect(document.body.textContent).toBe("");
    state = { ...waiting, wissens: false, karte: false };
    await show("Andere.md");
    expect(document.body.textContent).toBe("");
    state = released;
    await show("Dritte.md");
    expect(document.body.textContent).toBe("");
  });

  test("a refusal of the rule is shown and the card keeps its button", async () => {
    postAnswer = { status: 403, body: { ok: false, code: "kein_pruefer" } };
    await show();
    await act(async () => byId("knowledge-release-approve")!.click());
    expect(byId("knowledge-release-error")?.textContent).toContain("reviewers");
    expect(byId("knowledge-release-approve")).not.toBeNull();
    expect(byId("knowledge-release-state")).toBeNull();
  });

  test("no file name (no cloud map open) asks nothing", async () => {
    await show(null);
    expect(calls).toEqual([]);
  });
});
