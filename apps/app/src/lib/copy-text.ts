/**
 * Text in die Zwischenablage kopieren. `navigator.clipboard` gibt es nur in sicheren Kontexten
 * (https, localhost); über http fehlt es. Dann hilft ein Textfeld mit `execCommand("copy")`.
 * Gibt `true` zurück, wenn kopiert wurde. Bei `false` muss der Aufrufer eine sichtbare Meldung zeigen.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Berechtigung verweigert oder nicht verfügbar: Fallback versuchen.
  }
  return copyViaTextarea(text);
}

function copyViaTextarea(text: string): boolean {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  const previouslyFocused = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.setAttribute("aria-hidden", "true");
  field.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  document.body.appendChild(field);
  try {
    field.focus();
    field.select();
    field.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previouslyFocused?.focus?.();
  }
}
