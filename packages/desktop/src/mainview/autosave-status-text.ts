export interface AutosaveStatusInput {
  error: boolean;
  /** A shared note in conflict: its file is not written until a version is chosen. */
  conflict?: boolean;
  saving: boolean;
  dirty: boolean;
  /** Preference of the autosave switch. */
  enabled: boolean;
  /** False for cloud documents: live sync is not a local autosave and is never labelled as one. */
  switchable: boolean;
  locale: "de" | "en";
  labels: { saved: string; unsavedChanges: string; autosaveEnabled: string; autosaveDisabled: string };
}

/** Status line next to the title: the save state plus, for local files, whether autosave is on. */
export function autosaveStatusText(input: AutosaveStatusInput): string {
  const { conflict, error, saving, dirty, enabled, switchable, locale, labels } = input;
  const de = locale === "de";
  const off = switchable && !enabled;
  const state = conflict
    ? (de ? "Konflikt, Datei nicht gespeichert" : "Conflict, file not saved")
    : error
    ? (de ? "Nicht gespeichert" : "Not saved")
    : saving
      ? (de ? "Speichert …" : "Saving …")
      : dirty
        // With autosave off nothing will save this by itself: say "unsaved" instead of "pending".
        ? (off ? labels.unsavedChanges : (de ? "Änderungen ausstehend" : "Changes pending"))
        : labels.saved;
  if (!switchable) return state;
  return `${state} · ${enabled ? labels.autosaveEnabled : labels.autosaveDisabled}`;
}
