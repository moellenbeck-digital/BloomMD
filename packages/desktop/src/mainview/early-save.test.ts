import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { installEarlySave, type EarlySaveTargets } from "./early-save";

function setup() {
  const win = new Window();
  const targets = { document: win.document, window: win } as unknown as EarlySaveTargets;
  let saves = 0;
  const dispose = installEarlySave(targets, () => { saves += 1; });
  return { win, saves: () => saves, dispose };
}

describe("installEarlySave", () => {
  test("saves when the pointer leaves the document", () => {
    const { win, saves } = setup();
    win.document.documentElement.dispatchEvent(new win.MouseEvent("mouseleave"));
    expect(saves()).toBe(1);
  });

  test("saves when the pointer leaves the page (mouseout without related target)", () => {
    const { win, saves } = setup();
    win.document.dispatchEvent(new win.MouseEvent("mouseout"));
    expect(saves()).toBe(1);
  });

  test("does not save when the pointer only moves between elements", () => {
    const { win, saves } = setup();
    win.document.dispatchEvent(new win.MouseEvent("mouseout", { relatedTarget: win.document.body }));
    expect(saves()).toBe(0);
  });

  test("saves when the window loses focus", () => {
    const { win, saves } = setup();
    win.dispatchEvent(new win.Event("blur"));
    expect(saves()).toBe(1);
  });

  test("stops after dispose", () => {
    const { win, saves, dispose } = setup();
    dispose();
    win.document.documentElement.dispatchEvent(new win.MouseEvent("mouseleave"));
    win.dispatchEvent(new win.Event("blur"));
    expect(saves()).toBe(0);
  });
});
