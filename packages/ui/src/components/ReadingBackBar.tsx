"use client";

import { ArrowLeft } from "lucide-react";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { useLocale } from "../i18n/LocaleContext";

/** The one control of the reading mode: always visible, at least 44 px high, returns to the previous view. */
export function ReadingBackBar() {
  const { t } = useLocale();
  const exitReadingMode = useMindMapStore((state) => state.exitReadingMode);
  return (
    <div className="relative z-20 mx-3 my-2 w-fit shrink-0" data-testid="reading-toolbar">
      <button
        type="button"
        onClick={exitReadingMode}
        className="flex min-h-11 items-center gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-raised)] px-4 text-sm font-semibold text-[var(--color-ink)] shadow-sm hover:bg-[var(--color-surface-sunken)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-bloom)]"
        title={`${t.backToMap} (Esc)`}
        data-testid="reading-back"
      >
        <ArrowLeft size={16} aria-hidden="true" />
        {t.backToMap}
      </button>
    </div>
  );
}
