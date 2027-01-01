import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { LocaleProvider } from "../i18n/LocaleContext";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { SyncStatus } from "./SyncStatus";
import { installDom } from "./test-dom";
import { documentToYDoc, parseFile, yCreateConflictCopy, yDeleteNode, yDocToDocument } from "@bloommd/core/browser";

/** #1418: a copy whose original was deleted says so instead of naming an empty title. */
describe("conflict list for a deleted node (#1418)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement;

  beforeEach(() => {
    installDom();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    useMindMapStore.setState({ syncStatus: "disconnected", document: null });
  });

  function open(deleted: boolean): string {
    const yDoc = documentToYDoc(parseFile("m.md", "# Wurzel <!-- bloommd:id=root -->\n\n## Alpha <!-- bloommd:id=alpha -->\n"));
    yCreateConflictCopy(yDoc, { nodeId: "alpha", server: { title: "Alpha neu", content: "" } }, { device: "Mac", at: Date.UTC(2027, 0, 1, 10, 0) });
    if (deleted) yDeleteNode(yDoc, "alpha");
    useMindMapStore.setState({ syncProvider: null, syncStatus: "connected", syncFailure: null, unsentLargeChange: false, remoteUsers: [], offlinePending: false, document: yDocToDocument(yDoc) });
    flushSync(() => root!.render(<LocaleProvider initialLocale="de"><SyncStatus /></LocaleProvider>));
    flushSync(() => (container.querySelector("[data-testid='sync-conflicts-toggle']") as HTMLButtonElement).click());
    return container.querySelector("[data-testid='sync-conflict']")!.textContent ?? "";
  }

  test("names the deletion when the original is gone", () => {
    expect(open(true)).toContain("Der Knoten wurde gelöscht");
  });

  test("keeps the usual wording while the original exists", () => {
    const text = open(false);
    expect(text).toContain("Alpha");
    expect(text).not.toContain("Der Knoten wurde gelöscht");
  });
});
