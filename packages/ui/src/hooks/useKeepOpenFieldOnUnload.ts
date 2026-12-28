import { useEffect } from "react";
import { useMindMapStore } from "./useMindMapStore";

/** Marks an input of a node that commits its value when it loses focus. */
export const COMMIT_ON_LEAVE = { "data-commit-on-leave": "" };
/** The same for a field whose value is a stored fact of the node: a reload must never remove or damage it. */
export const COMMIT_METADATA_ON_LEAVE = { "data-commit-on-leave": "metadata" };

/**
 * A metadata field that was emptied or is only half edited. A date field reports 0002, 0020 and 0202 as
 * complete dates while the year is typed.
 */
function unfinished(field: HTMLInputElement, opened: string): boolean {
  if (field.getAttribute("data-commit-on-leave") !== "metadata") return false;
  if (field.validity?.valid === false) return true;
  const typed = field.value.trim();
  if (typed === opened.trim()) return false;
  return !typed || (field.type === "date" && typed.startsWith("0"));
}

/**
 * Keeps what is typed into an open node field when the page is closed or reloaded (#1305): the field is
 * left, which commits it. The browser asks first where the committed text cannot reach the server. An emptied
 * or half edited metadata field is not left: the stored value stays, and the browser only asks.
 */
export function useKeepOpenFieldOnUnload(): void {
  useEffect(() => {
    let opened: { field: EventTarget; value: string } | null = null;
    const remember = (event: Event) => {
      const field = event.target;
      if (field instanceof HTMLInputElement && field.hasAttribute("data-commit-on-leave")) opened = { field, value: field.value };
    };
    const keep = (event: BeforeUnloadEvent) => {
      const field = document.activeElement;
      if (!(field instanceof HTMLInputElement) || opened?.field !== field) return;
      const typed = field.value.trim();
      if (unfinished(field, opened.value)) {
        event.preventDefault();
        event.returnValue = "";
        return;
      }
      if (typed === opened.value.trim()) return;
      const before = useMindMapStore.getState().editRevision;
      field.blur();
      const { editRevision, syncStatus, syncProvider } = useMindMapStore.getState();
      const taken = editRevision > before;
      // An emptied title is dropped on leaving the field anyway.
      if (taken ? syncStatus === "connected" && syncProvider : !typed) return;
      event.preventDefault();
      event.returnValue = "";
    };
    document.addEventListener("focusin", remember);
    window.addEventListener("beforeunload", keep);
    return () => {
      document.removeEventListener("focusin", remember);
      window.removeEventListener("beforeunload", keep);
    };
  }, []);
}
