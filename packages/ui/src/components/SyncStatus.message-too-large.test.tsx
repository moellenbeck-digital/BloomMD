import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { LocaleProvider } from "../i18n/LocaleContext";
import type { Locale } from "../i18n/translations";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { SyncStatus } from "./SyncStatus";
import { installDom } from "./test-dom";

/** #1077: a message above the server limit (close 1009) must reach the user as a visible, final status. */
describe("sync status shows the 'message too large' failure (#1077)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;

  function render(locale: Locale) {
    flushSync(() => root!.render(<LocaleProvider key={locale} initialLocale={locale}><SyncStatus /></LocaleProvider>));
  }

  beforeEach(() => {
    installDom();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useMindMapStore.setState({
      syncProvider: null,
      syncStatus: "failed",
      syncFailure: { kind: "message-too-large", code: 1009, reason: "message-too-large" },
      remoteUsers: [],
      offlinePending: false,
      document: null,
    });
  });

  afterEach(() => {
    root?.unmount();
    root = null;
    document.body.innerHTML = "";
    useMindMapStore.setState({ syncProvider: null, syncStatus: "disconnected", syncFailure: null });
  });

  test("German: names the cause and says what to do, not the generic reconnect text", () => {
    render("de");
    const text = container.querySelector("[data-testid='sync-status']")!.textContent ?? "";
    expect(text).toContain("Notiz zu groß für den Abgleich");
    expect(text).toContain("aufteilen");
    expect(text).not.toContain("Verbindung konnte nicht wiederhergestellt werden");
  });

  test("English: names the cause and says what to do, not the generic reconnect text", () => {
    render("en");
    const text = container.querySelector("[data-testid='sync-status']")!.textContent ?? "";
    expect(text).toContain("Note too large to sync");
    expect(text).toContain("split");
    expect(text).not.toContain("Could not restore the connection");
  });

  test("the tooltip carries the same text", () => {
    render("de");
    const status = container.querySelector<HTMLElement>("[data-testid='sync-status']")!;
    expect(status.getAttribute("title")).toContain("Notiz zu groß für den Abgleich");
  });
});
