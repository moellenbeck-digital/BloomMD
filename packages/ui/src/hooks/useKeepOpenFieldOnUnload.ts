import { useEffect } from "react";
import { useMindMapStore } from "./useMindMapStore";

/** Marks an input of a node that commits its value when it loses focus. */
export const COMMIT_ON_LEAVE = { "data-commit-on-leave": "" };

/**
 * Keeps what is typed into an open node field when the page is closed or reloaded (#1305): the field is
 * left, which commits it. The browser asks first where the committed text cannot reach the server.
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
