import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { parseFile } from "@bloommd/core";
import { LocaleProvider } from "../i18n/LocaleContext";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { useKeepCopyStore } from "../sync/keep-as-copy";
import type { SyncProvider } from "../sync/SyncProvider";
import { KeepCopyBanner } from "./KeepCopyBanner";
import { SyncStatus } from "./SyncStatus";
import { installDom } from "./test-dom";

/** #1378: the way out is offered where it helps, and it claims no success before the note is synced. */
describe("keep-copy banner (#1378)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let clicks = 0;
  const provider = { queue: { key: "local:a" } } as unknown as SyncProvider;
  const stuck = { syncProvider: provider, syncStatus: "failed" as const, syncFailure: { kind: "document-conflict" as const, code: 4014, reason: "document-conflict" } };

  const render = () =>
    flushSync(() => root!.render(<LocaleProvider initialLocale="de"><SyncStatus /><KeepCopyBanner onKeep={() => (clicks += 1)} onOpen={() => undefined} /></LocaleProvider>));
  const set = (state: Parameters<typeof useMindMapStore.setState>[0]) => {
    flushSync(() => useMindMapStore.setState(state));
    render();
  };
  const find = <T extends HTMLElement = HTMLElement>(testId: string) => container.querySelector<T>(`[data-testid='${testId}']`);

  beforeEach(() => {
    installDom();
    clicks = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useKeepCopyStore.setState({ running: false, filePath: null, outcome: null, kept: null });
    useMindMapStore.setState({ ...stuck, remoteUsers: [], offlinePending: false, document: parseFile("a.md", "# a\n") });
    render();
  });

  afterEach(() => {
    root?.unmount();
    root = null;
    document.body.innerHTML = "";
    useKeepCopyStore.setState({ running: false, filePath: null, outcome: null, kept: null });
    useMindMapStore.setState({ syncProvider: null, syncStatus: "disconnected", syncFailure: null, document: null, yDoc: null, editRevision: 0, savedRevision: 0 });
  });

  test("offers the button for a document conflict with a queue, and nowhere else", () => {
    expect(find("keep-copy-button")!.textContent).toBe("Meine Fassung als Kopie sichern und neu verbinden");
    set({ syncProvider: { queue: null } as unknown as SyncProvider });
    expect(find("keep-copy-banner")).toBeNull();
    set({ syncProvider: provider, syncFailure: { kind: "message-too-large", code: 1009, reason: "message-too-large" } });
    expect(find("keep-copy-banner")).toBeNull();
  });

  test("says so when another tab's input cannot be put together and this tab's input is stored nowhere (#1580)", () => {
    const yDoc = {};
    set({ syncProvider: { queue: null } as unknown as SyncProvider, syncStatus: "connected", syncFailure: null, yDoc, editRevision: 1, savedRevision: 0 } as never);
    expect(find("keep-copy-banner")).toBeNull();
    flushSync(() => useKeepCopyStore.setState({ kept: { yDoc, copiedRevision: 0 } }));
    render();
    expect(find("keep-copy-banner")!.textContent).toContain("Ein anderer Tab hat diese Notiz geändert.");
    expect(find("keep-copy-unstored")).not.toBeNull();
    // Not a conflict with the server: no way out to press.
    expect(find("keep-copy-button")).toBeNull();
    flushSync(() => useKeepCopyStore.setState({ kept: null }));
    render();
    expect(find("keep-copy-banner")).toBeNull();
  });

  test("while it runs, neither it nor 'reconnect' can be pressed", () => {
    const reconnect = () => find<HTMLButtonElement>("sync-status")!.querySelector<HTMLButtonElement>("button[aria-label='Erneut verbinden']")!;
    expect(reconnect().disabled).toBe(false);
    flushSync(() => useKeepCopyStore.setState({ running: true, filePath: useMindMapStore.getState().document!.filePath }));
    render();
    expect(find<HTMLButtonElement>("keep-copy-button")!.disabled).toBe(true);
    expect(reconnect().disabled).toBe(true);
  });

  test("says 'done' only once the shared note is synced", () => {
    flushSync(() => useKeepCopyStore.setState({ filePath: useMindMapStore.getState().document!.filePath, outcome: { ok: true, copies: ["a-kopie-1.md"] } }));
    set({ syncStatus: "connecting", syncFailure: null });
    const connecting = find("keep-copy-banner")!.textContent!;
    set({ syncStatus: "connected" });
    const done = find("keep-copy-banner")!.textContent!;
    expect(connecting).not.toBe(done);
    expect(connecting).toContain("a-kopie-1.md");
    expect(done).toContain("a-kopie-1.md");
    expect(find("keep-copy-open")).not.toBeNull();
    expect(find("keep-copy-button")).toBeNull();
  });

  test("refused again after a copy: offers the way out again, names the copy, claims neither success nor progress", () => {
    flushSync(() => useKeepCopyStore.setState({ filePath: useMindMapStore.getState().document!.filePath, outcome: { ok: true, copies: ["a-kopie-1.md"] } }));
    render();
    const text = find("keep-copy-banner")!.textContent!;
    expect(text).toContain("Deine Fassung wird eine eigene Notiz.");
    expect(text).toContain("a-kopie-1.md");
    expect(text).not.toContain("Du siehst jetzt");
    expect(find("keep-copy-button")).not.toBeNull();
  });
});
