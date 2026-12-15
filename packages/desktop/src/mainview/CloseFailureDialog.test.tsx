import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { CloseFailureDialog } from "./CloseFailureDialog";

let root: Root | undefined;
afterEach(() => { if (root) flushSync(() => root!.unmount()); root = undefined; });

function render(element: React.ReactElement) {
  const win = new Window();
  globalThis.window = win as unknown as Window & typeof window;
  globalThis.document = win.document as unknown as Document;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root!.render(element));
  return container;
}

test("@t552 shows the error text and the German choices for closing", () => {
  const container = render(<CloseFailureDialog locale="de" intent="close" message="Datei konnte nicht gespeichert werden" onCancel={() => {}} onDiscard={() => {}} />);
  expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="close-failure-message"]')!.textContent).toBe("Datei konnte nicht gespeichert werden");
  expect(container.querySelector('[data-testid="close-failure-cancel"]')!.textContent).toBe("Abbrechen");
  expect(container.querySelector('[data-testid="close-failure-discard"]')!.textContent).toBe("Ohne Speichern schließen");
});

test("@t552 names quitting in the English discard button", () => {
  const container = render(<CloseFailureDialog locale="en" intent="quit" message="x" onCancel={() => {}} onDiscard={() => {}} />);
  expect(container.querySelector('[data-testid="close-failure-cancel"]')!.textContent).toBe("Cancel");
  expect(container.querySelector('[data-testid="close-failure-discard"]')!.textContent).toBe("Quit without saving");
});

test("@t552 cancel and discard call their handlers", () => {
  const calls: string[] = [];
  const container = render(<CloseFailureDialog locale="de" intent="quit" message="x" onCancel={() => calls.push("cancel")} onDiscard={() => calls.push("discard")} />);
  flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="close-failure-cancel"]')!.click());
  flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="close-failure-discard"]')!.click());
  expect(calls).toEqual(["cancel", "discard"]);
});
