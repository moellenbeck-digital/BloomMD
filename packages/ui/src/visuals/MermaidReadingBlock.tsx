"use client";

import { useMemo, type ReactNode } from "react";
import { useLocale } from "../i18n/LocaleContext";
import { useMermaidDiagram } from "./MermaidBlockView";
import { standaloneSvg, svgDataUrl } from "./visual-export";

/**
 * A ```mermaid block in the reading mode: the same rendering as in the node editor (`renderMermaid`,
 * strict security level), but read-only — no source field and no switch. When the diagram cannot be
 * drawn (syntax error, empty block, library not loadable) the caller's `fallback` shows the code as text.
 */
export function MermaidReadingBlock({ code, fallback }: { code: string; fallback: ReactNode }) {
  const { t } = useLocale();
  const state = useMermaidDiagram(code, 0);
  const diagramUrl = useMemo(() => (state.status === "ready" ? svgDataUrl(standaloneSvg(state.svg)) : null), [state]);

  if (state.status === "error" || state.status === "empty") return <>{fallback}</>;
  if (state.status === "rendering" || !diagramUrl) {
    return <p className="my-4 text-sm text-[var(--color-ink-muted)]" aria-busy="true" data-testid="reading-mermaid-rendering">{t.visualMermaidRendering}</p>;
  }
  return (
    <figure
      tabIndex={0}
      role="region"
      aria-label={t.visualMermaidTitle}
      className="my-4 max-w-full overflow-x-auto rounded-md border border-[var(--color-border)] bg-white p-3 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-bloom)]"
      data-testid="reading-mermaid"
      data-mermaid-state="ready"
    >
      <img src={diagramUrl} alt={t.visualMermaidTitle} draggable={false} className="mx-auto h-auto max-w-full" />
    </figure>
  );
}
