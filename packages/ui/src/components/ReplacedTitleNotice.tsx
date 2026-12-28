import { RotateCcw, X } from "lucide-react";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { useLocale } from "../i18n/LocaleContext";

/**
 * Shown over the map after someone else's concurrent rename replaced this person's title (#1306).
 * Only the newest replacement is shown; it stays until it is restored or closed.
 */
export function ReplacedTitleNotice() {
  const replaced = useMindMapStore((s) => s.replacedTitle);
  const current = useMindMapStore((s) => (s.replacedTitle ? s.document?.nodes.get(s.replacedTitle.nodeId)?.title : undefined));
  const readOnly = useMindMapStore((s) => s.readOnly);
  const restore = useMindMapStore((s) => s.restoreReplacedTitle);
  const dismiss = useMindMapStore((s) => s.dismissReplacedTitle);
  const { t } = useLocale();

  // Gone with its node, and once the title is back.
  if (!replaced || current === undefined || current === replaced.title || readOnly) return null;

  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-44 z-20 flex justify-center xl:bottom-16">
      <div role="status" data-testid="replaced-title-notice" className="pointer-events-auto flex min-w-0 max-w-md items-center gap-2 rounded-md border border-[#FF6B35] bg-[var(--color-surface-raised)] py-1.5 pl-3 pr-1.5 text-xs text-[var(--color-ink)] shadow-md">
        <span className="min-w-0 [overflow-wrap:anywhere]">{t.replacedTitleNotice.replace("%title%", () => replaced.title)}</span>
        <button type="button" data-testid="replaced-title-restore" onClick={restore} className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-semibold hover:bg-[var(--color-surface)] pointer-coarse:min-h-11">
          <RotateCcw size={14} aria-hidden="true" />
          {t.replacedTitleRestore}
        </button>
        <button type="button" data-testid="replaced-title-dismiss" onClick={dismiss} aria-label={t.dismissMessage} className="shrink-0 rounded-md p-1 text-[var(--color-ink-muted)] hover:text-[var(--color-ink)] pointer-coarse:min-h-11 pointer-coarse:min-w-11">
          <X size={14} aria-hidden="true" className="mx-auto" />
        </button>
      </div>
    </div>
  );
}
