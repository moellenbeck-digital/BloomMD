import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { LocaleProvider } from "../i18n/LocaleContext";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { SyncStatus } from "./SyncStatus";
import { UnsentChangeBanner } from "./UnsentChangeBanner";
import { installDom } from "./test-dom";
import { parseFile } from "@bloommd/core/browser";

/** #1274: a change that may not get through is never shown as synced. */
describe("sync status with an unsent large change (#1274)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  const map = parseFile("gross.md", "# Wurzel <!-- bloommd:id=root -->\n");

  function render() {
    flushSync(() => root!.render(<LocaleProvider initialLocale="de"><SyncStatus /><UnsentChangeBanner /></LocaleProvider>));
  }

  /** True when leaving the page would be held back by the browser's warning. */
  function leaveWarns() {
    const event = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  const banner = () => container.querySelector("[data-testid='unsent-change-banner']");
  const status = () => container.querySelector("[data-testid='sync-status']")!.textContent ?? "";

  beforeEach(() => {
    installDom();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useMindMapStore.setState({ syncProvider: null, syncStatus: "connected", syncFailure: null, unsentLargeChange: true, remoteUsers: [], offlinePending: false, document: map });
    // Only a session with a provider or a status other than "disconnected" is shown.
  });

  afterEach(async () => {
    flushSync(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    useMindMapStore.setState({ syncStatus: "disconnected", syncFailure: null, unsentLargeChange: false, document: null });
  });

  test("an open connection is not shown as synced, and leaving the page warns", async () => {
    render();
    await Bun.sleep(10);
    expect(status()).toContain("Noch nicht gespeichert");
    expect(status()).not.toContain("Synchronisiert");
    expect(leaveWarns()).toBe(true);
    expect(banner()).toBeNull();
  });

  test("after the refusal the banner offers the note as a file", () => {
    useMindMapStore.setState({ syncStatus: "failed", syncFailure: { kind: "message-too-large", code: 1009, reason: "message-too-large" } });
    render();
    expect(status()).toContain("Notiz zu groß für den Abgleich");
    expect(banner()?.querySelector("[data-testid='unsent-change-download']")?.textContent).toBe("Notiz herunterladen");
    expect(banner()!.className).toContain("text-[var(--color-warning)]");
  });

  test("without such a change nothing is added", async () => {
    useMindMapStore.setState({ unsentLargeChange: false });
    render();
    await Bun.sleep(10);
    expect(status()).toContain("Synchronisiert");
    expect(leaveWarns()).toBe(false);
    expect(banner()).toBeNull();
  });
});
