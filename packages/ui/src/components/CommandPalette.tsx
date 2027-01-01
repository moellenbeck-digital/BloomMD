"use client";

import { shortId } from "@bloommd/core/ids";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Command, FileText, Search, CornerDownLeft, Plus, Save, Upload, Download, RefreshCw, LocateFixed, Link2, History, Quote, BookOpen, X, Check, Circle, CircleDot, CirclePause, CircleCheck, SquareCheck, ArrowUp, ArrowDown, IndentIncrease, IndentDecrease, CalendarDays } from "lucide-react";
import { buildPdfCitationNode, isQuestionLike, parseFile, serializeToMarkdown, type MindMapListEntry, type WorkspaceFileInput } from "@bloommd/core/browser";
import { useMindMapStore } from "../hooks/useMindMapStore";
import { editTaskFields, moveNodeByCommand, planNodeMove, type NodeMove } from "../hooks/node-commands";
import { useLocale } from "../i18n/LocaleContext";
import { findHitNode, useContentSearch } from "../hooks/useContentSearch";
import { usePlatform } from "../platform/PlatformContext";
import { bibliographyFilename, bibliographyForDocument, bibliographyForWorkspace, downloadTextFile } from "../utils/bibliography";
import { extractLinksFromMarkdown } from "../utils/links";
import { requestNodeFocus } from "../utils/nodeFocus";
import { ConflictCopyBadge } from "./ConflictCopyBadge";

interface CommandPaletteProps {
  nodesOnly?: boolean;
  initialScope?: "all" | "nodes";
  open: boolean;
  onClose: () => void;
  onNew: () => void;
  /** Given, the host creates the map of a template and switches to it, as for the toolbar. */
  onNewFile?: (doc: ReturnType<typeof parseFile>) => boolean | Promise<boolean>;
  onSave: () => void;
  onImport: () => void;
  /** False for a member who may only read the workspace: nothing here creates or saves a map (#838). */
  canWrite?: boolean;
  onExport: () => void;
  onReload: () => void;
  /** Opens the version history of the open note; the action is only listed when it is given. */
  onOpenHistory?: () => void;
  onOpenMindmap?: (filename: string) => void | Promise<void>;
  /** Also search the text of all maps the host lists (#835). For hosts whose `read` is cheap enough for every map. */
  searchContents?: boolean;
  /**
   * Reads the Markdown files of a folder opened from disk. Given, the literature list follows the
   * links of the open map inside that folder instead of the maps of the account.
   */
  loadLocalMaps?: () => Promise<WorkspaceFileInput[]>;
}

type PaletteItem =
  | { id: string; category: string; title: string; subtitle: string; kind: "action"; icon: typeof Plus; run: () => void | Promise<void>; keepOpen?: boolean; checked?: boolean }
  | { id: string; category: string; title: string; subtitle: string; kind: "mindmap"; filename: string }
  | { id: string; category: string; title: string; subtitle: string; kind: "node"; nodeId: string; linkCount: number }
  | { id: string; category: string; title: string; subtitle: string; kind: "content"; filename: string | null; nodeTitle: string; occurrence: number };

export function CommandPalette({
  nodesOnly = false,
  initialScope = "all",
  open,
  onClose,
  onNew,
  onNewFile,
  onSave,
  onImport,
  canWrite = true,
  onExport,
  onReload,
  onOpenHistory,
  onOpenMindmap,
  searchContents = false,
  loadLocalMaps,
}: CommandPaletteProps) {
  const { t } = useLocale();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"all" | "nodes">(initialScope);
  const [files, setFiles] = useState<MindMapListEntry[]>([]);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const setDocument = useMindMapStore((s) => s.setDocument);
  const setSelectedNodeId = useMindMapStore((s) => s.setSelectedNodeId);
  const setEditorVisible = useMindMapStore((s) => s.setEditorVisible);
  const platform = usePlatform();
  const document = useMindMapStore((s) => s.document);
  const readOnly = useMindMapStore((s) => s.readOnly);
  const enterReadingMode = useMindMapStore((s) => s.enterReadingMode);
  const selectedNodeId = useMindMapStore((s) => s.selectedNodeId);
  const addChildNode = useMindMapStore((s) => s.addChildNode);
  const updateNodeContent = useMindMapStore((s) => s.updateNodeContent);
  const selectedNodeIds = useMindMapStore((s) => s.selectedNodeIds);
  const canvasMode = useMindMapStore((s) => s.canvasMode);
  const focusNodeId = useMindMapStore((s) => s.focusNodeId);
  const setTaskStatus = useMindMapStore((s) => s.setTaskStatus);
  const [pdfForm, setPdfForm] = useState<{ file: string; page: string; quote: string; error: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setScope(initialScope);
    setFocusedIndex(0);
    setPdfForm(null);
    setNotice(null);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 0);
    if (!nodesOnly) platform.files.list()
      .then(setFiles)
      .catch((error: unknown) => {
        console.error("[BloomMD] File list could not be loaded:", error);
        setFiles([]);
      });
    return () => {
      window.clearTimeout(focusTimer);
      // Otherwise the next opening starts with the old search word and reads all maps unasked.
      setQuery("");
    };
  }, [open, platform, initialScope, nodesOnly]);

  const openMindmap = useCallback(
    async (filename: string) => {
      if (onOpenMindmap) {
        await onOpenMindmap(filename);
        return;
      }
      setDocument(await platform.files.read(filename));
    },
    [onOpenMindmap, platform, setDocument],
  );

  const createTemplateMindmap = useCallback(
    async (template: "research" | "project") => {
      const now = new Date().toISOString();
      const id = shortId();
      const title = template === "research" ? t.researchPlan : t.projectPlan;
      const filename = `${template}-${Date.now()}.md`;
      const sections = template === "research"
        ? [
            `# ${t.researchPlan}`,
            "",
            t.researchIntro,
            "",
            `## ${t.sources}`,
            "",
            t.addSources,
            "",
            `## ${t.claims}`,
            "",
            t.breakFindings,
            "",
            `## ${t.nextSteps}`,
            "",
            `- ${t.reviewSources}`,
            `- ${t.summarizeFindings}`,
          ]
        : [
            `# ${t.projectPlan}`,
            "",
            t.projectIntro,
            "",
            `## ${t.milestones}`,
            "",
            `- ${t.defineMvp}`,
            `- ${t.validateWorkflow}`,
            "",
            `## ${t.risks}`,
            "",
            t.trackRisks,
            "",
            `## ${t.tasks}`,
            "",
            `- ${t.firstTask}`,
          ];
      const markdown = [
        "---",
        `title: ${title}`,
        `id: ${id}`,
        `created: "${now}"`,
        `updated: "${now}"`,
        "tags:",
        `  - ${template}`,
        "layout:",
        "  direction: LR",
        "---",
        "",
        ...sections,
      ].join("\n");
      const doc = parseFile(filename, markdown);
      if (onNewFile) {
        await onNewFile(doc);
        return;
      }
      const serialized = serializeToMarkdown(doc);
      await platform.files.create(filename, serialized);
      setDocument(doc);
    },
    [onNewFile, platform, setDocument, t],
  );

  const exportBibliography = useCallback(
    async (format: "bib" | "md") => {
      if (!document) return false;
      try {
        const result = loadLocalMaps
          ? bibliographyForWorkspace(document, await loadLocalMaps())
          : bibliographyForDocument(document, files);
        if (result.entries.length === 0) {
          setNotice(t.bibliographyEmpty);
          return false;
        }
        downloadTextFile(
          bibliographyFilename(document, format),
          format === "bib" ? result.bibtex : result.markdown,
          format === "bib" ? "application/x-bibtex" : "text/markdown",
        );
        return true;
      } catch (error) {
        console.error("[BloomMD] Bibliography export failed:", error);
        setNotice(t.bibliographyFailed);
        return false;
      }
    },
    [document, files, loadLocalMaps, t.bibliographyEmpty, t.bibliographyFailed],
  );

  const submitPdfForm = useCallback(() => {
    if (!pdfForm) return;
    const fail = (error: string) => setPdfForm({ ...pdfForm, error });
    if (!document) return fail(t.pdfCitationNoMap);
    const built = buildPdfCitationNode({ file: pdfForm.file, page: pdfForm.page, quote: pdfForm.quote });
    if (!built.ok) return fail(built.error === "page-invalid" ? t.pdfCitationErrorPage : t.pdfCitationErrorFile);
    const parentId = selectedNodeId && document.nodes.has(selectedNodeId) ? selectedNodeId : document.rootId;
    const nodeId = addChildNode(parentId, built.title);
    if (!nodeId) return fail(t.pdfCitationFailed);
    updateNodeContent(nodeId, built.content);
    setSelectedNodeId(nodeId);
    setEditorVisible(true);
    onClose();
  }, [addChildNode, document, onClose, pdfForm, selectedNodeId, setEditorVisible, setSelectedNodeId, t, updateNodeContent]);

  const items = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      ...(canWrite ? [
        { id: "action-new", category: t.categoryCommands, title: t.newMindmap, subtitle: "Cmd/Ctrl+N", kind: "action" as const, icon: Plus, run: onNew },
        { id: "action-save", category: t.categoryCommands, title: t.save, subtitle: "Cmd/Ctrl+S", kind: "action" as const, icon: Save, run: onSave },
        { id: "action-import", category: t.categoryCommands, title: t.importMd, subtitle: "Cmd/Ctrl+I", kind: "action" as const, icon: Upload, run: onImport },
      ] : []),
      { id: "action-export", category: t.categoryCommands, title: t.exportMenu, subtitle: "Cmd/Ctrl+E", kind: "action", icon: Download, run: onExport },
      { id: "action-reload", category: t.categoryCommands, title: t.reload, subtitle: "Cmd/Ctrl+R", kind: "action", icon: RefreshCw, run: onReload },
      ...(document
        ? [{ id: "action-reading-mode", category: t.categoryCommands, title: t.readingMode, subtitle: `${t.readingModeHint} · Alt+L`, kind: "action" as const, icon: BookOpen, run: enterReadingMode }]
        : []),
      ...(onOpenHistory && document
        ? [{ id: "action-history", category: t.categoryCommands, title: t.historyAction, subtitle: document.frontmatter.title, kind: "action" as const, icon: History, run: onOpenHistory }]
        : []),
      ...(document && !readOnly
        ? [{ id: "action-pdf-citation", category: t.categoryCommands, title: t.insertPdfCitation, subtitle: t.pdfCitationHint, kind: "action" as const, icon: Quote, keepOpen: true, run: () => setPdfForm({ file: "", page: "1", quote: "", error: null }) }]
        : []),
      ...(document && !document.derived
        ? [
            { id: "action-bibliography-bibtex", category: t.categoryCommands, title: t.exportBibtex, subtitle: t.bibliographyHint, kind: "action" as const, icon: BookOpen, keepOpen: true, run: async () => { if (await exportBibliography("bib")) onClose(); } },
            { id: "action-bibliography-markdown", category: t.categoryCommands, title: t.exportBibliographyMd, subtitle: t.bibliographyHint, kind: "action" as const, icon: BookOpen, keepOpen: true, run: async () => { if (await exportBibliography("md")) onClose(); } },
          ]
        : []),
      ...(canWrite ? [
        { id: "action-template-research", category: t.categoryCommands, title: t.researchTemplate, subtitle: t.template, kind: "action" as const, icon: FileText, run: () => createTemplateMindmap("research") },
        { id: "action-template-project", category: t.categoryCommands, title: t.projectTemplate, subtitle: t.template, kind: "action" as const, icon: FileText, run: () => createTemplateMindmap("project") },
      ] : []),
    ];

    const mindmaps: PaletteItem[] = files.map((file) => ({
      id: `mindmap-${file.filename}`,
      category: t.mindmaps,
      title: file.frontmatter.title,
      subtitle: file.filename,
      kind: "mindmap",
      filename: file.filename,
    }));

    const nodes: PaletteItem[] = document
      ? [...document.nodes.values()].map((node) => {
          const linkCount = extractLinksFromMarkdown(node.content).length;
          let source = node;
          const visited = new Set<string>();
          while (!source.metadata?.file && source.parentId && !visited.has(source.id)) {
            visited.add(source.id);
            const parent = document.nodes.get(source.parentId);
            if (!parent) break;
            source = parent;
          }
          const sourcePath = source.metadata?.kind === "workspace" ? undefined : source.metadata?.file;
          return {
            id: `node-${node.id}`,
            category: t.categoryNodes,
            title: node.title,
            subtitle: [sourcePath, node.parentId ? document.nodes.get(node.parentId)?.title : undefined, linkCount > 0 ? `${linkCount} ${linkCount === 1 ? t.resourceSingular : t.resourcesPlural}` : `${t.level} ${node.level}`].filter(Boolean).join(" · "),
            kind: "node",
            nodeId: node.id,
            linkCount,
          };
        })
      : [];

    return [...actions, ...mindmaps, ...nodes];
  }, [canWrite, createTemplateMindmap, document, enterReadingMode, exportBibliography, files, onClose, onExport, onImport, onNew, onOpenHistory, onReload, onSave, readOnly, t]);

  // Commands for the selected nodes (#1267): only where they can be seen to work.
  const nodeCommands = useMemo<PaletteItem[]>(() => {
    if (!document || readOnly || canvasMode !== "map" || !selectedNodeId) return [];
    const ids = (selectedNodeIds.length ? selectedNodeIds : [selectedNodeId]).filter((id) => document.nodes.has(id));
    if (ids.length === 0) return [];
    const metadata = ids.map((id) => document.nodes.get(id)!.metadata);
    const tasks = metadata.filter((entry) => entry?.kind === "task");
    const command = (name: string, title: string, icon: typeof Plus, run: () => void, subtitle = "", checked = false): PaletteItem => ({
      id: `node-cmd-${name}`, category: t.categoryNodes, title, subtitle, kind: "action", icon, checked, keepOpen: true,
      // Close first, so the command can put the focus on the node or into the panel.
      run: () => { onClose(); run(); },
    });
    const status = (value: "open" | "in_progress" | "blocked" | "done", title: string, icon: typeof Plus, shortcut = "") =>
      command(`status-${value}`, title, icon, () => { setTaskStatus(ids, value); requestNodeFocus(selectedNodeId); }, shortcut,
        tasks.every((entry) => (entry!.status ?? "open") === value));
    const single = ids.length === 1 ? ids[0]! : null;
    const move = (name: string, direction: NodeMove, title: string, icon: typeof Plus, shortcut: string) =>
      single && planNodeMove(document, single, direction, focusNodeId)
        ? [command(name, title, icon, () => moveNodeByCommand(single, direction), shortcut)]
        : [];
    return [
      ...(metadata.some((entry) => (entry?.kind ?? "topic") === "topic")
        ? [command("make-task", t.commandMakeTask, SquareCheck, () => { setTaskStatus(ids, "make-task"); requestNodeFocus(selectedNodeId); }, "T")]
        : []),
      ...(tasks.length
        ? [
            status("open", t.openStatus, Circle),
            status("in_progress", t.inProgressStatus, CircleDot),
            status("blocked", t.blockedStatus, CirclePause),
            status("done", t.doneStatus, CircleCheck, "X"),
          ]
        : []),
      ...move("move-up", "up", t.commandMoveUp, ArrowUp, "Alt+Shift+↑"),
      ...move("move-down", "down", t.commandMoveDown, ArrowDown, "Alt+Shift+↓"),
      ...move("move-indent", "indent", t.commandIndent, IndentIncrease, "Alt+Shift+→"),
      ...move("move-outdent", "outdent", t.commandOutdent, IndentDecrease, "Alt+Shift+←"),
      ...(single && tasks.length ? [command("edit-task", t.commandEditTask, CalendarDays, () => editTaskFields(single))] : []),
    ];
  }, [canvasMode, document, focusNodeId, onClose, readOnly, selectedNodeId, selectedNodeIds, setTaskStatus, t]);

  // "Nodes only" hides the contents without dropping what was already read for this opening.
  const content = useContentSearch({ enabled: open && searchContents && !nodesOnly, query: scope === "all" ? query : "", files: platform.files, openDocument: document });

  const filteredItems = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const nodesScope = nodesOnly || scope === "nodes";
    const scoped = nodesScope ? items.filter((item) => item.kind === "node") : items;
    // With a search word the hits come first. Without one the commands must not sit behind hundreds of nodes.
    if (!normalized) {
      if (nodesOnly) return [...nodeCommands, ...scoped];
      return nodesScope ? scoped : [...scoped.filter((item) => item.kind === "action"), ...nodeCommands, ...scoped.filter((item) => item.kind !== "action")];
    }
    const named = [...scoped, ...(nodesScope && !nodesOnly ? [] : nodeCommands)].filter((item) => {
      return [item.title, item.subtitle, item.category]
        .join(" ")
        .toLowerCase()
        .includes(normalized);
    });
    const found: PaletteItem[] = content.hits
      // Already listed above: a node of the open map by its title, or a map by its name when only that matched.
      .filter((hit) => (hit.filename !== null && hit.nodeTitle !== "") || !(hit.nodeTitle || hit.mapTitle).toLowerCase().includes(normalized))
      .map((hit, index) => ({
        id: `content-${index}`,
        category: t.categoryContent,
        title: hit.nodeTitle || hit.mapTitle,
        subtitle: [hit.mapTitle, hit.snippet].filter(Boolean).join(" · "),
        kind: "content",
        filename: hit.filename,
        nodeTitle: hit.nodeTitle,
        occurrence: hit.occurrence,
      }));
    const commands = named.filter((item) => item.id.startsWith("node-cmd-"));
    return [...named.filter((item) => !item.id.startsWith("node-cmd-")), ...found, ...commands];
  }, [content.hits, items, nodeCommands, query, scope, nodesOnly, t]);
  // A workspace may contain thousands of headings; keep opening/searching the palette responsive.
  const visibleItems = filteredItems.slice(0, 100);

  useEffect(() => {
    setFocusedIndex(0);
  }, [query, scope]);

  useEffect(() => {
    if (!open) return;
    globalThis.document.querySelector<HTMLElement>(`[data-palette-index="${focusedIndex}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [focusedIndex, open]);

  const runItem = useCallback(
    async (item: PaletteItem) => {
      if (item.kind === "action") {
        setNotice(null);
        await item.run();
        if (item.keepOpen) return;
      } else if (item.kind === "mindmap") {
        await openMindmap(item.filename);
      } else if (item.kind === "content") {
        const before = useMindMapStore.getState().document;
        if (item.filename !== null) await openMindmap(item.filename);
        onClose();
        const opened = useMindMapStore.getState().document;
        // The host may refuse to leave the open map (unsaved changes): then nothing is selected in it.
        if (!opened || (item.filename !== null && opened === before)) return;
        const nodeId = findHitNode(opened, item.nodeTitle, item.occurrence, query);
        if (nodeId) useMindMapStore.getState().revealNode(nodeId);
        return;
      } else {
        onClose();
        useMindMapStore.getState().revealNode(item.nodeId);
        return;
      }
      onClose();
    },
    [onClose, openMindmap, query, setEditorVisible, setSelectedNodeId],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Tab") {
        const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), textarea:not([disabled])'))
          .filter((element) => !element.closest(".hidden"));
        const active = globalThis.document.activeElement;
        if (e.shiftKey && active === controls[0]) { e.preventDefault(); controls.at(-1)?.focus(); }
        else if (!e.shiftKey && active === controls.at(-1)) { e.preventDefault(); controls[0]?.focus(); }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (pdfForm) setPdfForm(null);
        else onClose();
        return;
      }
      // Inside the PDF form Enter and the arrows belong to the fields, not to the command list.
      if (pdfForm) return;
      if (visibleItems.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusedIndex((index) => Math.min(index + 1, visibleItems.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedIndex((index) => Math.max(index - 1, 0));
      } else if (e.key === "Enter") {
        e.preventDefault();
        void runItem(visibleItems[focusedIndex] ?? visibleItems[0]!);
      }
    },
    [visibleItems, focusedIndex, onClose, pdfForm, runItem],
  );

  if (!open) return null;

  return (
    <>
      <div className="fixed inset-0 z-50 bg-[#1A1A1A]/25 backdrop-blur-sm" onClick={onClose} />
      <div className="fixed inset-x-0 top-20 z-50 mx-auto w-[min(680px,calc(100vw-24px))]">
        <section
          data-testid="command-palette"
          role="dialog"
          aria-modal="true"
          aria-label={scope === "nodes" ? t.searchNodes : t.commandPlaceholder}
          className="overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-raised)] shadow-2xl"
          onKeyDown={onKeyDown}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex h-14 items-center gap-3 border-b border-[var(--color-border)] px-4">
            <Search size={18} className="text-[#FF6B35]" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={scope === "nodes" ? t.searchNodes : t.commandPlaceholder}
              aria-label={scope === "nodes" ? t.searchNodes : t.commandPlaceholder}
              role="combobox"
              aria-expanded="true"
              aria-controls="command-palette-results"
              aria-activedescendant={filteredItems[focusedIndex] ? `palette-result-${focusedIndex}` : undefined}
              disabled={Boolean(pdfForm)}
              className="min-w-0 flex-1 pointer-coarse:min-h-11 bg-transparent text-sm text-[var(--color-ink)] outline-none placeholder:text-[var(--color-ink-faint)]"
              data-testid="command-palette-input"
            />
            <div className="hidden items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[10px] font-semibold text-[var(--color-ink-faint)] sm:flex">
              <Command size={12} />
              <span>K</span>
            </div>
            <button type="button" onClick={onClose} aria-label={t.dismissMessage} className="p-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11"><X size={16} /></button>
          </div>

          {!pdfForm && <div className="flex gap-2 px-4 py-2 text-xs">
            {!nodesOnly && <button type="button" aria-pressed={scope === "all"} className={`rounded px-3 py-1.5 pointer-coarse:min-h-11 ${scope === "all" ? "bg-[var(--color-bloom-light)]" : "border border-[var(--color-border)]"}`} onClick={() => setScope("all")}>{t.searchEverything}</button>}
            <button type="button" aria-pressed={scope === "nodes"} className={`rounded px-3 py-1.5 pointer-coarse:min-h-11 ${scope === "nodes" ? "bg-[var(--color-bloom-light)]" : "border border-[var(--color-border)]"}`} onClick={() => setScope("nodes")}>{t.categoryNodes}</button>
            <span className="ml-auto self-center text-[var(--color-ink-muted)]">{filteredItems.length} {t.searchResults}</span>
          </div>}

          {notice && (
            <p role="status" className="border-b border-[var(--color-border)] px-4 py-2 text-xs text-[var(--color-ink-muted)]" data-testid="command-palette-notice">
              {notice}
            </p>
          )}

          {pdfForm && (
            <form
              className="grid gap-3 p-4"
              data-testid="pdf-citation-form"
              onSubmit={(event) => {
                event.preventDefault();
                submitPdfForm();
              }}
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--color-ink)]">
                <Quote size={16} className="text-[#FF6B35]" />
                {t.insertPdfCitation}
              </div>
              <label className="grid gap-1 text-xs font-semibold text-[var(--color-ink-muted)]">
                {t.pdfCitationFile}
                <input
                  autoFocus
                  value={pdfForm.file}
                  onChange={(event) => setPdfForm({ ...pdfForm, file: event.target.value, error: null })}
                  placeholder={t.pdfCitationFilePlaceholder}
                  className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-normal text-[var(--color-ink)] outline-none focus:border-[#FF6B35]"
                  data-testid="pdf-citation-file"
                />
              </label>
              <label className="grid gap-1 text-xs font-semibold text-[var(--color-ink-muted)]">
                {t.pdfCitationPage}
                <input
                  value={pdfForm.page}
                  onChange={(event) => setPdfForm({ ...pdfForm, page: event.target.value, error: null })}
                  inputMode="numeric"
                  className="w-28 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-normal text-[var(--color-ink)] outline-none focus:border-[#FF6B35]"
                  data-testid="pdf-citation-page"
                />
              </label>
              <label className="grid gap-1 text-xs font-semibold text-[var(--color-ink-muted)]">
                {t.pdfCitationQuote}
                <textarea
                  value={pdfForm.quote}
                  onChange={(event) => setPdfForm({ ...pdfForm, quote: event.target.value, error: null })}
                  rows={4}
                  className="resize-y rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-normal text-[var(--color-ink)] outline-none focus:border-[#FF6B35]"
                  data-testid="pdf-citation-quote"
                />
              </label>
              {pdfForm.error && (
                <p role="alert" className="text-xs text-red-600" data-testid="pdf-citation-error">
                  {pdfForm.error}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPdfForm(null)}
                  className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-sunken)]"
                >
                  {t.pdfCitationCancel}
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-[#FF6B35] px-3 py-1.5 text-sm font-semibold text-white hover:brightness-110"
                  data-testid="pdf-citation-submit"
                >
                  {t.pdfCitationInsert}
                </button>
              </div>
            </form>
          )}

          {!pdfForm && (content.pending || content.incomplete) && (
            <p role="status" className="px-4 pb-2 text-xs text-[var(--color-ink-muted)]" data-testid="command-palette-content-status">
              {content.pending ? t.searchContentsPending : t.searchContentsIncomplete}
            </p>
          )}

          <div id="command-palette-results" role="listbox" className={pdfForm ? "hidden" : "max-h-[min(420px,55vh)] overflow-y-auto p-2"}>
            {filteredItems.length === 0 && !content.pending && (
              <div className="px-3 py-8 text-center text-sm text-[var(--color-ink-faint)]">
                {t.noSearchResults}
                {isQuestionLike(query) && (
                  <p className="mt-1 text-xs text-[var(--color-ink-muted)]" data-testid="command-palette-keyword-hint">
                    {t.searchKeywordHint}
                  </p>
                )}
              </div>
            )}

            {filteredItems.length > visibleItems.length && <p className="px-3 py-2 text-xs text-[var(--color-ink-muted)]">{t.searchRefine}</p>}
            {visibleItems.map((item, index) => {
              const selected = index === focusedIndex;
              const Icon =
                item.kind === "action"
                  ? item.icon
                  : item.kind === "mindmap" || item.kind === "content"
                    ? FileText
                    : item.linkCount > 0
                      ? Link2
                      : LocateFixed;

              return (
                <button
                  key={item.id}
                  id={`palette-result-${index}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected}
                  data-palette-index={index}
                  type="button"
                  onClick={() => void runItem(item)}
                  className={`flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left pointer-coarse:min-h-11 ${
                    selected ? "bg-[var(--color-bloom-light)]" : "hover:bg-[var(--color-surface-sunken)]"
                  }`}
                  data-testid={`command-palette-item-${item.kind}`}
                  data-command-id={item.id}
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[var(--color-border)] bg-[var(--color-surface-raised)] text-[#FF6B35]">
                    <Icon size={17} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="block min-w-0 truncate text-sm font-semibold text-[var(--color-ink)]">{item.title}</span>
                      {item.kind === "mindmap" && <ConflictCopyBadge filename={item.filename} />}
                    </span>
                    <span className="block truncate text-xs text-[var(--color-ink-faint)]">
                      {item.subtitle ? `${item.category} · ${item.subtitle}` : item.category}
                    </span>
                  </span>
                  {item.kind === "action" && item.checked && <span data-testid="command-current" title={t.currentValue}><Check size={16} aria-hidden="true" className="text-[#FF6B35]" /><span className="sr-only">{t.currentValue}</span></span>}
                  {selected && <CornerDownLeft size={16} className="text-[var(--color-ink-faint)]" />}
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </>
  );
}
