import { RotateCcw, X } from "lucide-react";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { useLocale } from "../i18n/LocaleContext";

/**
 * Shown below the map after someone else's concurrent rename replaced this person's title (#1306).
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

  // The message with the quotes pulled next to the title, so that a long title can take its own two lines.
  const [before = "", after = ""] = t.replacedTitleNotice.split("%title%");
  // From 25 characters the title takes its own two lines; a shorter one stays inside the sentence.
  const clamp = replaced.title.length > 24 ? "line-clamp-2" : undefined;

  // Its own row below the map, so it can never cover a control. The width of that column decides, not the window:
  // next to a wide editor on a phone the column is only a few pixels, and the row waits there until it has room.
  // In a very flat window the map is already at height 0; then the row scrolls, so both buttons stay reachable.
  return (
    <div className="@container min-h-0 overflow-y-auto">
      <div className="flex justify-center px-3 py-1 @max-[220px]:hidden">
        <div role="status" data-testid="replaced-title-notice" className="flex min-w-0 max-w-md flex-wrap items-center justify-end gap-2 rounded-md border border-[#FF6B35] bg-[var(--color-surface-raised)] py-1 pl-3 pr-1.5 text-xs text-[var(--color-ink)] shadow-sm">
          <span className="min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]">
            {before.slice(0, -1)}
            <span data-testid="replaced-title-name" title={replaced.title} className={clamp}>{before.slice(-1)}{replaced.title}{after.slice(0, 1)}</span>
            {after.slice(1)}
          </span>
          <button type="button" data-testid="replaced-title-restore" onClick={restore} className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-semibold hover:bg-[var(--color-surface)] pointer-coarse:min-h-11">
            <RotateCcw size={14} aria-hidden="true" />
            {t.replacedTitleRestore}
          </button>
          <button type="button" data-testid="replaced-title-dismiss" onClick={dismiss} aria-label={t.dismissMessage} className="shrink-0 rounded-md p-1 text-[var(--color-ink-muted)] hover:text-[var(--color-ink)] pointer-coarse:min-h-11 pointer-coarse:min-w-11">
            <X size={14} aria-hidden="true" className="mx-auto" />
          </button>
        </div>
      </div>
    </div>
  );
}
