import { describe, expect, test } from "bun:test";
import { autosaveErrorText } from "./autosave-error-text";

describe("autosaveErrorText", () => {
  test("maps internal sync codes to readable text (de/en)", () => {
    expect(autosaveErrorText("SYNC_SAVE_UNCONFIRMED", "de")).toBe("Server hat das Speichern nicht bestätigt");
    expect(autosaveErrorText("SYNC_SAVE_UNCONFIRMED", "en")).toBe("The server did not confirm saving");
    expect(autosaveErrorText("SYNC_OFFLINE", "de")).toBe("Keine Verbindung zum Server");
    expect(autosaveErrorText("SYNC_OFFLINE", "en")).toBe("No connection to the server");
  });

  test("leaves other messages unchanged", () => {
    expect(autosaveErrorText("EACCES: permission denied", "de")).toBe("EACCES: permission denied");
    expect(autosaveErrorText("LOCAL_MIRROR_WRITE_FAILED", "en")).toBe("LOCAL_MIRROR_WRITE_FAILED");
  });
});
