import { afterEach, describe, expect, test } from "bun:test";
import { randomUuid, shortId } from "./ids";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const original = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");

afterEach(() => {
  // randomUUID liegt auf dem Prototyp; die Instanz-Eigenschaft nur entfernen, nie fest verdrahten.
  delete (globalThis.crypto as { randomUUID?: unknown }).randomUUID;
  if (original) Object.defineProperty(globalThis.crypto, "randomUUID", original);
});

describe("ids", () => {
  test("randomUuid nutzt crypto.randomUUID, wenn vorhanden", () => {
    Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: () => "11111111-2222-4333-8444-555555555555" });
    expect(randomUuid()).toBe("11111111-2222-4333-8444-555555555555");
  });

  test("randomUuid liefert ohne crypto.randomUUID eine gültige, eindeutige v4-UUID", () => {
    Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: undefined });
    const ids = new Set(Array.from({ length: 200 }, () => randomUuid()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });

  test("shortId hat 8 Zeichen, mit und ohne crypto.randomUUID", () => {
    expect(shortId()).toMatch(/^[0-9a-f]{8}$/);
    Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: undefined });
    expect(shortId()).toMatch(/^[0-9a-f]{8}$/);
  });
});
