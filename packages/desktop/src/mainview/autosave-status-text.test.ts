import { expect, test } from "bun:test";
import { autosaveStatusText, type AutosaveStatusInput } from "./autosave-status-text";

const labels = { saved: "Gespeichert", unsavedChanges: "Ungespeicherte Änderungen", autosaveEnabled: "Autosave an", autosaveDisabled: "Autosave aus" };
const en = { saved: "Saved", unsavedChanges: "Unsaved changes", autosaveEnabled: "Autosave on", autosaveDisabled: "Autosave off" };
const base: AutosaveStatusInput = { error: false, saving: false, dirty: false, enabled: true, switchable: true, locale: "de", labels };
const text = (over: Partial<AutosaveStatusInput>) => autosaveStatusText({ ...base, ...over });

test("@t556 status names the autosave state next to the save state", () => {
  expect(text({})).toBe("Gespeichert · Autosave an");
  expect(text({ enabled: false })).toBe("Gespeichert · Autosave aus");
  expect(text({ saving: true })).toBe("Speichert … · Autosave an");
  expect(text({ error: true, enabled: false })).toBe("Nicht gespeichert · Autosave aus");
});

test("@t556 open changes: pending with autosave on, visibly unsaved with autosave off", () => {
  expect(text({ dirty: true })).toBe("Änderungen ausstehend · Autosave an");
  expect(text({ dirty: true, enabled: false })).toBe("Ungespeicherte Änderungen · Autosave aus");
  expect(text({ dirty: true, enabled: false, locale: "en", labels: en })).toBe("Unsaved changes · Autosave off");
  expect(text({ dirty: true, locale: "en", labels: en })).toBe("Changes pending · Autosave on");
});

test("@t556 cloud documents show the save state only; live sync is not labelled as autosave", () => {
  expect(text({ switchable: false, enabled: false })).toBe("Gespeichert");
  expect(text({ switchable: false, enabled: false, dirty: true })).toBe("Änderungen ausstehend");
});
