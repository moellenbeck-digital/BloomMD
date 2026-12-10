import { describe, expect, test } from "bun:test";
import { authCopy } from "./auth-copy";
import { assertStrongPassword } from "./passwordAuth";

describe("password hint", () => {
  test("names every rule the server enforces", () => {
    expect(() => assertStrongPassword("onlyletters")).toThrow();
    expect(authCopy.de.passwordHint).toBe("Mindestens 10 Zeichen, mit Buchstaben und Zahlen");
    expect(authCopy.en.passwordHint).toBe("At least 10 characters, with letters and numbers");
  });
});
