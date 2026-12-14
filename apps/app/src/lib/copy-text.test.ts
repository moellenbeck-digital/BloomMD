import { afterEach, describe, expect, test } from "bun:test";
import { copyText } from "./copy-text";

const globals = globalThis as unknown as Record<string, unknown>;
const saved = { navigator: globals.navigator, document: globals.document, HTMLElement: globals.HTMLElement };

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete globals[key];
    else Object.defineProperty(globals, key, { configurable: true, writable: true, value });
  }
});

function setGlobal(key: string, value: unknown) {
  Object.defineProperty(globals, key, { configurable: true, writable: true, value });
}

function fakeDocument(execResult: boolean | Error) {
  const appended: Array<{ value: string; removed: boolean }> = [];
  const document = {
    activeElement: null,
    body: {
      appendChild(field: { value: string; removed: boolean }) {
        field.removed = false;
        appended.push(field);
      },
    },
    createElement() {
      const field = {
        value: "",
        removed: false,
        style: {} as Record<string, string>,
        setAttribute() {},
        focus() {},
        select() {},
        setSelectionRange() {},
        remove() {
          field.removed = true;
        },
      };
      return field;
    },
    execCommand(command: string) {
      if (command !== "copy") return false;
      if (execResult instanceof Error) throw execResult;
      return execResult;
    },
  };
  return { document, appended };
}

describe("copyText", () => {
  test("nutzt navigator.clipboard, wenn vorhanden", async () => {
    const written: string[] = [];
    setGlobal("navigator", { clipboard: { writeText: async (value: string) => void written.push(value) } });
    expect(await copyText("abc")).toBe(true);
    expect(written).toEqual(["abc"]);
  });

  test("fällt ohne navigator.clipboard auf execCommand zurück", async () => {
    const { document, appended } = fakeDocument(true);
    setGlobal("navigator", {});
    setGlobal("document", document);
    expect(await copyText("geheim")).toBe(true);
    expect(appended[0]?.value).toBe("geheim");
    expect(appended[0]?.removed).toBe(true);
  });

  test("fällt auf execCommand zurück, wenn clipboard.writeText ablehnt", async () => {
    const { document } = fakeDocument(true);
    setGlobal("navigator", { clipboard: { writeText: async () => { throw new Error("denied"); } } });
    setGlobal("document", document);
    expect(await copyText("x")).toBe(true);
  });

  test("meldet false, wenn beides scheitert, ohne zu werfen", async () => {
    const failing = fakeDocument(false);
    setGlobal("navigator", {});
    setGlobal("document", failing.document);
    expect(await copyText("x")).toBe(false);
    expect(failing.appended[0]?.removed).toBe(true);

    const throwing = fakeDocument(new Error("blocked"));
    setGlobal("document", throwing.document);
    expect(await copyText("x")).toBe(false);

    delete globals.document;
    expect(await copyText("x")).toBe(false);
  });
});
