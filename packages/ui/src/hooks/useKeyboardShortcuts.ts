"use client";

import { useEffect, useCallback } from "react";
import { useMindMapStore } from "./useMindMapStore";
import type { RootRenameEvent } from "./useMindMapLayout";
import { useLocale } from "../i18n/LocaleContext";
import { cancelPendingNodeFocus, requestNodeFocus } from "../utils/nodeFocus";
import { dropPendingNodeInput, getPendingNodeInput } from "../utils/pendingNodeInput";
import { moveNodeByCommand, toggleTasksDone, type NodeMove } from "./node-commands";

const MOVE_KEYS: Record<string, NodeMove> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "outdent", ArrowRight: "indent" };

interface ShortcutActions {
  onNew: () => void;
  onImport: () => void;
  onExport: () => void;
  onSave: () => void;
  onReload: () => void;
  onToggleFileBrowser: () => void;
  onToggleCommandPalette: () => void;
  onToggleHelp: () => void;
  onBackToWorkspace?: () => boolean | void;
  onForwardToFile?: () => boolean | void;
  /** Same handler the canvas uses for the root's name field: the host renames the file as well. */
  onRootRename?: (event: RootRenameEvent) => void | Promise<void>;
}

/** Move focus back to the React Flow canvas so subsequent keyboard shortcuts work. */
function focusCanvas() {
  // Try multiple times — Electrobun webview and React re-renders may delay element availability
  const tryFocus = () => {
    const el =
      window.document.getElementById("mindmap-canvas") ??
      (window.document.querySelector(".react-flow") as HTMLElement | null);
    if (el) {
      el.focus();
      return true;
    }
    return false;
  };

  requestAnimationFrame(() => {
    if (!tryFocus()) {
      setTimeout(tryFocus, 50);
    }
  });
}

/** The rich editor is lazy-loaded, so one fixed timeout is not enough in the desktop webview. */
export function focusRichEditorWhenReady(nodeId: string) {
  let attempts = 0;
  const tryFocus = () => {
    const state = useMindMapStore.getState();
    if (!state.editorVisible || state.selectedNodeId !== nodeId) return;
    const editor = window.document.querySelector<HTMLElement>(".mdxeditor [contenteditable]");
    if (editor) {
      editor.focus();
      return;
    }
    if (++attempts < 100) window.setTimeout(tryFocus, 50);
  };
  window.setTimeout(tryFocus, 0);
}

function isInteractiveControl(target: HTMLElement): boolean {
  return Boolean(target.closest("button, a, input, textarea, select, [role='button'], [role='menuitem']"));
}

/** Ends the wait for the name field, keeping (Enter, Tab, click) or discarding (Escape) the typed text. */
function finishPendingNodeInput(keep: boolean, onRootRename: ShortcutActions["onRootRename"], restoreFocus = true) {
  const pending = getPendingNodeInput();
  if (!pending) return;
  pending.finished = true;
  dropPendingNodeInput();
  const store = useMindMapStore.getState();
  // Also cancels the delayed request to open the field.
  store.setAutoEditNodeId(null);
  const { nodeId } = pending;
  const newTitle = pending.text?.trim();
  const previousTitle = store.document?.nodes.get(nodeId)?.title;
  if (keep && newTitle && previousTitle !== undefined && newTitle !== previousTitle) {
    if (nodeId === store.document?.rootId && onRootRename) {
      // As in the open field: the host saves the title and moves the file in one step.
      void Promise.resolve(onRootRename({ nodeId, previousTitle, newTitle }))
        .catch((error: unknown) => {
          console.error("[BloomMD] Root rename failed:", error);
        })
        .finally(() => {
          const current = useMindMapStore.getState();
          if (restoreFocus && current.selectedNodeId === nodeId && !current.editorVisible && !current.autoEditNodeId) requestNodeFocus(nodeId);
        });
      return;
    }
    store.renameNode(nodeId, newTitle);
  }
  if (restoreFocus) requestNodeFocus(nodeId);
}

/** The pending request, as long as it still belongs to the open map and the selected new node. */
function currentPendingNodeInput() {
  const pending = getPendingNodeInput();
  if (!pending) return null;
  const state = useMindMapStore.getState();
  if (
    state.readOnly || state.yDoc !== pending.owner ||
    state.selectedNodeId !== pending.nodeId || !state.document?.nodes.has(pending.nodeId)
  ) return null;
  return pending;
}

/**
 * While a new node waits for its name field, keys belong to that field and must not run commands (#1262).
 * Returns true if the key was taken over.
 */
function takeOverPendingNodeInput(e: KeyboardEvent, target: HTMLElement, onRootRename: ShortcutActions["onRootRename"]): boolean {
  const pending = currentPendingNodeInput();
  if (!pending || Date.now() >= pending.deadline) return false;
  // The user is already typing somewhere else: nothing belongs to the new node any more.
  if (target.isContentEditable || target.closest("input, textarea, select, [contenteditable], .mdxeditor")) {
    dropPendingNodeInput();
    return false;
  }

  const isCharacter = Array.from(e.key).length === 1;
  // Windows reports AltGr as Ctrl+Alt; it types characters such as @ or €.
  const altGraph = isCharacter && !e.metaKey &&
    (e.getModifierState?.("AltGraph") || (e.ctrlKey && e.altKey && !/[a-z0-9]/i.test(e.key)));
  if ((e.metaKey || e.ctrlKey) && !altGraph) {
    // Shortcuts stay shortcuts. Cmd/Ctrl+Enter leaves for the editor, so the text is stored first.
    if (e.key === "Enter") finishPendingNodeInput(true, onRootRename);
    return false;
  }
  if (e.altKey && e.key === "Enter") {
    finishPendingNodeInput(true, onRootRename);
    return false;
  }

  if (e.key === "Enter" || e.key === "Tab" || e.key === "Escape") {
    if (!e.repeat) finishPendingNodeInput(e.key !== "Escape", onRootRename);
  } else if (e.key === "Backspace") {
    // With nothing typed it removes the selected default title, as in the open field.
    pending.text = Array.from(pending.text ?? "").slice(0, -1).join("");
  } else if (isCharacter) {
    pending.text = (pending.text ?? "") + e.key;
  } else if (!/^(Dead|Delete|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right))$/.test(e.key)) {
    return false;
  }
  e.preventDefault();
  e.stopPropagation();
  return true;
}

export function useKeyboardShortcuts(actions: ShortcutActions) {
  const { t } = useLocale();
  const document = useMindMapStore((s) => s.document);
  const selectedNodeId = useMindMapStore((s) => s.selectedNodeId);
  const setSelectedNodeId = useMindMapStore((s) => s.setSelectedNodeId);
  const setAutoEditNodeId = useMindMapStore((s) => s.setAutoEditNodeId);
  const requestAutoEditNode = useMindMapStore((s) => s.requestAutoEditNode);
  const editorVisible = useMindMapStore((s) => s.editorVisible);
  const toggleEditor = useMindMapStore((s) => s.toggleEditor);
  const setEditorVisible = useMindMapStore((s) => s.setEditorVisible);
  const undo = useMindMapStore((s) => s.undo);
  const redo = useMindMapStore((s) => s.redo);
  const addChildNode = useMindMapStore((s) => s.addChildNode);
  const addSiblingNode = useMindMapStore((s) => s.addSiblingNode);
  const deleteNodeAction = useMindMapStore((s) => s.deleteNodeAction);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.isComposing || e.defaultPrevented) return;
      // Modal surfaces own their keyboard interaction, including Escape.
      if (target.closest("[role=dialog], [role=alertdialog], dialog, [role=menu], [role=listbox]")) return;
      if (takeOverPendingNodeInput(e, target, actions.onRootRename)) return;
      const key = e.key.toLowerCase();
      // isEditing: any text input (inline rename, MDXEditor, etc.)
      const isEditing =
        target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.closest("[contenteditable]") ||
        target.closest(".mdxeditor");

      const isInlineRename = target.matches("[data-testid='node-rename-input']");
      const readingMode = useMindMapStore.getState().canvasMode === "reading";

      // isInRichEditor: only the MDXEditor (has its own undo/redo)
      const isInRichEditor =
        target.isContentEditable ||
        target.closest("[contenteditable]") ||
        target.closest(".mdxeditor");

      // ── Global shortcuts (work even when editing text) ──
      const primaryKey = e.metaKey || e.ctrlKey;

      // Inline rename owns Return/Escape and native text-field undo. The window capture listener
      // must not intercept those events before the input's own handler can process them.
      if (isInlineRename && (
        e.key === "Escape" ||
        (!primaryKey && !e.altKey && e.key === "Enter") ||
        (primaryKey && (key === "z" || key === "y"))
      )) {
        return;
      }

      // Reading mode: Esc leaves it (unless a text field has the focus or the help dialog is open), and
      // Alt+L enters or leaves it. Every node shortcut below stays off so nothing changes behind the text.
      const isTextField =
        isEditing || target.tagName === "SELECT" || Boolean(target.closest("select"));
      if (!isTextField && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
        const helpOpen = Boolean(window.document.querySelector("[data-testid='shortcut-help']"));
        if (readingMode && e.key === "Escape" && !e.altKey && !helpOpen) {
          e.preventDefault();
          useMindMapStore.getState().exitReadingMode();
          focusCanvas();
          return;
        }
        if (e.altKey && e.code === "KeyL" && !helpOpen) {
          e.preventDefault();
          const store = useMindMapStore.getState();
          if (readingMode) {
            store.exitReadingMode();
            focusCanvas();
          } else if (store.document) {
            store.enterReadingMode();
          }
          return;
        }
      }

      // Cmd/Ctrl+ArrowLeft/ArrowRight → Navigate between the workspace overview and the
      // previously opened file. Leave the browser shortcut alone when the app has no matching
      // navigation state, and never interrupt text editing or focused controls.
      if (primaryKey && !e.altKey && !e.shiftKey && !isEditing && !isInteractiveControl(target)) {
        const navigationAction = e.key === "ArrowLeft"
          ? actions.onBackToWorkspace
          : e.key === "ArrowRight"
            ? actions.onForwardToFile
            : undefined;
        if (navigationAction) {
          const handled = navigationAction();
          if (handled !== false) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
        }
      }

      // F1 → Toggle help
      if (e.key === "F1") {
        e.preventDefault();
        actions.onToggleHelp();
        return;
      }

      // ? / Cmd/Ctrl+/ → Toggle help when focus is on the canvas or app chrome.
      if (!isEditing && (e.key === "?" || (primaryKey && e.key === "/"))) {
        e.preventDefault();
        actions.onToggleHelp();
        return;
      }

      // Cmd/Ctrl+Z → Undo. Text inputs and the MDXEditor retain native/editor undo behavior.
      if (primaryKey && !e.shiftKey && key === "z" && !isEditing && !isInRichEditor && !readingMode) {
        e.preventDefault();
        undo();
        return;
      }

      // Cmd/Ctrl+Shift+Z → Redo. Text inputs and the MDXEditor retain native/editor redo behavior.
      if (primaryKey && e.shiftKey && key === "z" && !isEditing && !isInRichEditor && !readingMode) {
        e.preventDefault();
        redo();
        return;
      }

      // Cmd/Ctrl+S → Save (ALWAYS intercept, even in editor)
      if (primaryKey && key === "s") {
        e.preventDefault();
        actions.onSave();
        return;
      }

      // Cmd/Ctrl+N → New (ALWAYS intercept to prevent browser new-window)
      if (primaryKey && key === "n") {
        e.preventDefault();
        actions.onNew();
        return;
      }

      // Cmd/Ctrl+I → Import
      if (primaryKey && !isEditing && key === "i") {
        e.preventDefault();
        actions.onImport();
        return;
      }

      // Cmd/Ctrl+E → Export (ALWAYS intercept to prevent browser address-bar focus)
      if (primaryKey && key === "e") {
        e.preventDefault();
        actions.onExport();
        return;
      }

      // Cmd/Ctrl+R → Reload from disk
      if (primaryKey && key === "r") {
        e.preventDefault();
        actions.onReload();
        return;
      }

      // Cmd/Ctrl+O → Toggle file browser
      if (primaryKey && key === "o") {
        e.preventDefault();
        actions.onToggleFileBrowser();
        return;
      }

      // Cmd/Ctrl+K → Toggle command palette
      if (primaryKey && !isEditing && key === "k") {
        e.preventDefault();
        actions.onToggleCommandPalette();
        return;
      }

      // Cmd/Ctrl+Enter or Alt+Enter -> Toggle editor/panel everywhere, including inside MDXEditor.
      if (!readingMode && (primaryKey || e.altKey) && e.key === "Enter") {
        e.preventDefault();
        if (editorVisible) {
          setEditorVisible(false);
          if (selectedNodeId) requestNodeFocus(selectedNodeId);
        } else if (selectedNodeId) {
          // A pending auto-rename/focus request from node creation must not steal the editor focus.
          setAutoEditNodeId(null);
          cancelPendingNodeFocus();
          toggleEditor();
          focusRichEditorWhenReady(selectedNodeId);
        }
        return;
      }

      // Escape → If editor open: close editor, keep node selected.
      //          If on canvas with selection: deselect node.
      if (e.key === "Escape" && !isEditing && !isInteractiveControl(target)) {
        e.preventDefault();
        if (editorVisible) {
          setEditorVisible(false);
          if (selectedNodeId) requestNodeFocus(selectedNodeId);
        } else {
          setSelectedNodeId(null);
          focusCanvas();
        }
        return;
      }

      // ── Canvas-only shortcuts (only when NOT editing text) ──
      // The reading mode is read-only: arrows scroll the text, and no node shortcut may act in the background.
      if (readingMode) return;
      if (isEditing || isInteractiveControl(target)) return;
      const currentState = useMindMapStore.getState();
      const activeDocument = currentState.document;
      const activeSelectedNodeId = currentState.selectedNodeId;
      if (!activeDocument || !activeSelectedNodeId) return;

      if (primaryKey && key === "c") {
        e.preventDefault();
        currentState.copyBranches();
        return;
      }

      if (primaryKey && key === "v") {
        e.preventDefault();
        currentState.pasteBranches(activeSelectedNodeId);
        focusCanvas();
        return;
      }

      const selectedNode = activeDocument.nodes.get(activeSelectedNodeId);
      if (!selectedNode) return;

      const selection = currentState.selectedNodeIds.length ? currentState.selectedNodeIds : [activeSelectedNodeId];

      // Alt+Shift+Arrow -> Move the node (#1267). Alt+Arrow alone stays with the browser (back/forward).
      // Moving and task keys change the map, so they act in the map view only, like the palette commands.
      const mapView = currentState.canvasMode === "map";
      const move = MOVE_KEYS[e.key];
      if (mapView && move && e.altKey && e.shiftKey && !primaryKey) {
        e.preventDefault();
        e.stopPropagation();
        if (selection.length === 1) moveNodeByCommand(activeSelectedNodeId, move);
        return;
      }

      // Unmodified canvas keys must not swallow OS navigation or Shift+Tab.
      if (primaryKey || e.altKey || e.shiftKey) return;

      // R -> Rename selected node.
      if (key === "r" && !currentState.readOnly) {
        e.preventDefault();
        setAutoEditNodeId(activeSelectedNodeId);
        return;
      }

      // T -> make a task, X -> check off or reopen (#1267). Where there is nothing to do, the key stays free.
      const applies = (id: string) => {
        const kind = activeDocument.nodes.get(id)?.metadata?.kind;
        return key === "t" ? !kind || kind === "topic" : kind === "task";
      };
      if (mapView && (key === "t" || key === "x") && !currentState.readOnly && selection.some(applies)) {
        e.preventDefault();
        if (e.repeat) return;
        if (key === "t") currentState.setTaskStatus(selection, "make-task");
        else toggleTasksDone(selection);
        return;
      }

      // ── Arrow key navigation between nodes ──
      // stopPropagation prevents React Flow from using arrows for panning

      // ArrowRight → Select first child
      if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        if (selectedNode.children.length > 0) {
          // Compact workspaces hide children until their parent is expanded.
          // The canvas retains the focus request until the worker layout arrives.
          if (currentState.collapsedIds.has(activeSelectedNodeId)) {
            currentState.toggleCollapse(activeSelectedNodeId);
          }
          const targetId = selectedNode.children[0]!;
          setSelectedNodeId(targetId);
          requestNodeFocus(targetId);
        }
        return;
      }

      // ArrowLeft → Select parent
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        if (selectedNode.parentId) {
          setSelectedNodeId(selectedNode.parentId);
          requestNodeFocus(selectedNode.parentId);
        }
        return;
      }

      // ArrowDown → Select next sibling
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        if (selectedNode.parentId) {
          const parent = activeDocument.nodes.get(selectedNode.parentId);
          if (parent) {
            const idx = parent.children.indexOf(activeSelectedNodeId);
            if (idx >= 0 && idx < parent.children.length - 1) {
              const targetId = parent.children[idx + 1]!;
              setSelectedNodeId(targetId);
              requestNodeFocus(targetId);
            }
          }
        }
        return;
      }

      // ArrowUp → Select previous sibling
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        if (selectedNode.parentId) {
          const parent = activeDocument.nodes.get(selectedNode.parentId);
          if (parent) {
            const idx = parent.children.indexOf(activeSelectedNodeId);
            if (idx > 0) {
              const targetId = parent.children[idx - 1]!;
              setSelectedNodeId(targetId);
              requestNodeFocus(targetId);
            }
          }
        }
        return;
      }

      // Tab → Add child node
      if (e.key === "Tab" && !currentState.readOnly) {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        const newId = addChildNode(activeSelectedNodeId, t.newNodeTitle);
        if (newId) {
          setSelectedNodeId(newId);
          requestAutoEditNode(newId);
        }
        return;
      }

      // Enter → Add sibling node
      if (e.key === "Enter" && !currentState.readOnly) {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        const newId = addSiblingNode(activeSelectedNodeId, t.newNodeTitle);
        if (newId) {
          setSelectedNodeId(newId);
          requestAutoEditNode(newId);
        }
        return;
      }

      // Delete/Backspace → Delete selected node
      if (!currentState.readOnly && (e.key === "Delete" || e.key === "Backspace")) {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        if (activeSelectedNodeId === activeDocument.rootId) return;
        if (!selectedNode.parentId) return;
        deleteNodeAction(activeSelectedNodeId);
        return;
      }
    },
    [document, selectedNodeId, setSelectedNodeId, setAutoEditNodeId, requestAutoEditNode, editorVisible, toggleEditor, setEditorVisible, actions, undo, redo, addChildNode, addSiblingNode, deleteNodeAction, t.newNodeTitle],
  );

  useEffect(() => {
    // Use capture phase so we fire BEFORE CodeMirror/MDXEditor can stopPropagation
    window.addEventListener("keydown", handleKeyDown, true);
    // A click says the user has moved on: keys are commands again. Typed text is stored, as when
    // the open field loses the focus; with nothing typed the field may still open.
    const onPointerDown = () => {
      const pending = currentPendingNodeInput();
      if (pending && pending.text !== null) finishPendingNodeInput(true, actions.onRootRename, false);
      else dropPendingNodeInput();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [handleKeyDown, actions.onRootRename]);
}
