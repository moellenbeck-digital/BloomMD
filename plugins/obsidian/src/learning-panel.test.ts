import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LearningEntry } from "./learning";
import { LearningStatus, RatingButtons, branchProgress } from "./learning-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

function mount(element: ReturnType<typeof createElement>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(element));
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const mastered: LearningEntry = { level: 2, of: 3, due: "2026-10-14", lastReviewed: "2026-10-10T08:00:00Z", streak: 1 };

describe("branch progress", () => {
  test("counts mastered cards in each node's branch", () => {
    const headings = [
      { id: "root", parentId: null },
      { id: "a", parentId: "root" },
      { id: "a1", parentId: "a" },
      { id: "b", parentId: "root" },
    ];
    const progress = branchProgress(headings, ["a", "a1", "b"], { a1: mastered, b: { ...mastered, level: 1 } }, 3);
    expect(progress.get("root")).toEqual({ mastered: 1, total: 3 });
    expect(progress.get("a")).toEqual({ mastered: 1, total: 2 });
    expect(progress.get("b")).toEqual({ mastered: 0, total: 1 });
  });
});

describe("rating buttons", () => {
  test("one button per level, the current level pressed, a tap rates without selecting the node", () => {
    const rated: number[] = [];
    let nodeClicks = 0;
    const element = mount(createElement("div", { onClick: () => { nodeClicks += 1; } },
      createElement(RatingButtons, { title: "Zelle", names: ["New", "Unsure", "Got it"], colors: ["#e5484d", "#f5a524", "#30a46c"], level: 1, onRate: (level: number) => rated.push(level) })));
    const buttons = [...element.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["New", "Unsure", "Got it"]);
    expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    expect(buttons[2]!.getAttribute("style")).toContain("--bloommd-learn: #30a46c");
    act(() => buttons[2]!.click());
    expect(rated).toEqual([2]);
    expect(nodeClicks).toBe(0);
  });
});

describe("study bar progress", () => {
  const status = (overrides: Partial<Parameters<typeof LearningStatus>[0]> = {}) => createElement(LearningStatus, {
    summary: { total: 30, rated: 20, mastered: 12, due: 5, unsure: 8 },
    spaced: true,
    order: "due",
    onOrder: () => undefined,
    onNext: () => undefined,
    examDate: "2026-10-15",
    today: "2026-10-10",
    onExamDate: () => undefined,
    ...overrides,
  });

  test("shows mastered and due counts, the exam countdown and a daily plan", () => {
    const text = mount(status()).textContent ?? "";
    expect(text).toContain("12/30 mastered · 5 due");
    // 18 nodes not mastered over 6 days (exam day included).
    expect(text).toContain("5 d left · 3/day");
  });

  test("without spaced repetition there is no due count and no due-based order", () => {
    const element = mount(status({ spaced: false, order: "map" }));
    expect(element.textContent).toContain("12/30 mastered");
    expect(element.textContent).not.toContain("due");
    const options = [...element.querySelectorAll("option")].map((option) => option.value);
    expect(options).toEqual(["map", "onlyUnsure"]);
  });
});

// A date field with an emptied segment reports "" and validity.badInput (#1407); only a fully emptied one is "no date".
// What Chromium reports for which key is checked by hand, this drives the same values through the panel.
describe("exam date field (#1407)", () => {
  function open(examDate: string | null) {
    const calls: Array<string | null> = [];
    let redraw: () => void = () => undefined;
    let change: (next: string | null) => void = () => undefined;
    function Panel() {
      const [date, setDate] = useState(examDate);
      const [, setDraws] = useState(0);
      redraw = () => setDraws((draws) => draws + 1);
      change = setDate;
      return createElement(LearningStatus, {
        summary: { total: 3, rated: 1, mastered: 1, due: 1, unsure: 0 },
        spaced: true,
        order: "due" as const,
        onOrder: () => undefined,
        onNext: null,
        examDate: date,
        today: "2026-10-10",
        onExamDate: (next: string | null) => { calls.push(next); setDate(next); },
      });
    }
    const element = mount(createElement(Panel));
    if (!examDate) act(() => element.querySelector<HTMLButtonElement>('[aria-label="Set exam date"]')!.click());
    const field = () => element.querySelector<HTMLInputElement>('[aria-label="Exam date"]');
    act(() => field()!.focus());
    let badInput = false;
    Object.defineProperty(field()!, "validity", { configurable: true, get: () => ({ valid: !badInput, badInput }) });
    return {
      calls,
      field,
      /** The map draws again, as it does for many reasons while the field is in use. */
      redraw() { act(() => redraw()); },
      /** The stored date changes from outside, e.g. from another device. */
      arrive(next: string) { act(() => change(next)); },
      /** The browser reports a new value: an input event. */
      edit(value: string, bad = false) {
        badInput = bad;
        const input = field()!;
        act(() => {
          input.value = value;
          input.dispatchEvent(new window.Event("input", { bubbles: true }));
        });
      },
      /** The last segment is emptied: the value was "" already, so no event, only badInput ends. */
      emptyRest() { badInput = false; },
      leave() { act(() => field()?.blur()); },
    };
  }

  test("a partly deleted date is neither stored nor closed, and stays as typed", () => {
    const panel = open("2026-10-15");
    panel.edit("", true);
    expect(panel.calls).toEqual([]);
    expect(panel.field()!.value).toBe("");
    panel.leave();
    expect(panel.calls).toEqual([]);
    expect(panel.field()).not.toBeNull();
  });

  test("a deleted part stays deleted when the map draws again", () => {
    const panel = open("2026-10-15");
    panel.edit("", true);
    panel.redraw();
    expect(panel.field()!.value).toBe("");
    expect(panel.calls).toEqual([]);
  });

  test("a date from outside waits while the field has focus", () => {
    const panel = open("2026-10-15");
    expect(panel.field()!.value).toBe("2026-10-15");
    panel.arrive("2027-01-02");
    expect(panel.field()!.value).toBe("2026-10-15");
    panel.leave();
    expect(panel.field()!.value).toBe("2027-01-02");
    panel.arrive("2027-03-04");
    expect(panel.field()!.value).toBe("2027-03-04");
    expect(panel.calls).toEqual([]);
  });

  test("retyping the deleted part stores the new date", () => {
    const panel = open("2026-10-15");
    panel.edit("", true);
    panel.edit("2026-11-15");
    panel.leave();
    expect(panel.calls).toEqual(["2026-11-15"]);
  });

  test("a half typed new date stays open when the field is left", () => {
    const panel = open(null);
    panel.edit("", true);
    panel.leave();
    expect(panel.calls).toEqual([]);
    expect(panel.field()).not.toBeNull();
  });

  test("clearing in one step removes the date and closes the field", () => {
    const panel = open("2026-10-15");
    panel.edit("");
    panel.leave();
    expect(panel.calls).toEqual([null]);
    expect(panel.field()).toBeNull();
  });

  test("clearing segment by segment removes the date when the field is left", () => {
    const panel = open("2026-10-15");
    panel.edit("", true);
    panel.emptyRest();
    panel.leave();
    expect(panel.calls).toEqual([null]);
    expect(panel.field()).toBeNull();
  });

  test("looking at an empty field and leaving it stores nothing", () => {
    const panel = open(null);
    panel.leave();
    expect(panel.calls).toEqual([]);
    expect(panel.field()).toBeNull();
  });
});
