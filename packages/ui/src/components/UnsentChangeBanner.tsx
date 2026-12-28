"use client";

import { useEffect } from "react";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { buildTextExport, downloadExportFile } from "../export/export-file";
import { useLocale } from "../i18n/LocaleContext";

/**
 * A change too large for one sync message (#1274): warns before the page is reloaded or closed and,
 * once the connection gave up, says so at every window width and offers the note as a file.
 */
export function UnsentChangeBanner() {
  const unsent = useMindMapStore((s) => s.unsentLargeChange);
  const failed = useMindMapStore((s) => s.syncStatus === "failed");
  const document = useMindMapStore((s) => s.document);
  const { t } = useLocale();

  useEffect(() => {
    if (!unsent) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsent]);

  if (!unsent || !failed || !document) return null;

  return (
    <div role="alert" data-testid="unsent-change-banner" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--color-warning)] px-4 py-1.5 text-xs text-[var(--color-warning)]">
      <span>{t.syncUnsentLargeChangeWarning}</span>
      <button type="button" data-testid="unsent-change-download" className="font-semibold underline underline-offset-2" onClick={() => downloadExportFile(buildTextExport("markdown", document))}>
        {t.syncUnsentLargeChangeDownload}
      </button>
    </div>
  );
}
