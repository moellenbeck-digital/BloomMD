import { parseCrossMapRelationTarget, referenceLabel, type CrossMapRelationTarget } from "./markdown-document";
import type { CrossMapView } from "./cross-map-target";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUpRight, FileText, Link2, Plus, Unlink, X } from "lucide-react";
import type { NodeRelation } from "./concept-map";

export interface LinkedNoteHandlers {
  onOpenNote: (note: string) => void;
  /** Mouse or Apple Pencil hover shows Obsidian's page preview; touch has no hover. */
  onHoverNote: (event: MouseEvent, note: string, targetEl: HTMLElement) => void;
}

/** Page preview only for hovering pointers; a finger tap opens the note instead. */
export function hoverNoteHandler(note: string, handlers: LinkedNoteHandlers) {
  return (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    handlers.onHoverNote(event.nativeEvent, note, event.currentTarget);
  };
}

export function LinkedNoteSection({
  note,
  handlers,
  onLink,
  onUnlink,
}: {
  note: string | undefined;
  handlers: LinkedNoteHandlers;
  onLink: () => void;
  onUnlink: () => void;
}) {
  return (
    <section className="bloommd-inspector-section bloommd-linked-note">
      <h4>Linked note</h4>
      {note ? (
        <div className="bloommd-linked-note-row">
          <button type="button" className="bloommd-linked-note-open" title={`Open ${note}`} onClick={() => handlers.onOpenNote(note)} onPointerEnter={hoverNoteHandler(note, handlers)}>
            <FileText size={15} /><span>{note}</span>
          </button>
          <button type="button" className="bloommd-icon-control" title="Link a different note" aria-label="Link a different note" onClick={onLink}><Link2 size={16} /></button>
          <button type="button" className="bloommd-icon-control" title="Remove the link" aria-label="Remove linked note" onClick={onUnlink}><Unlink size={16} /></button>
        </div>
      ) : (
        <button type="button" className="bloommd-link-note-button" aria-label="Link a note" onClick={onLink}>
          <Link2 size={15} /><span>Link a note</span>
        </button>
      )}
      <p className="bloommd-inspector-note">Keep details in the note; the map shows how topics connect.</p>
    </section>
  );
}

export interface CrossMapHandlers {
  resolve: (target: CrossMapRelationTarget) => Promise<CrossMapView>;
  /** Opens the note of the target map with that node focused (the same map: focuses the node). */
  open: (path: string, nodeId: string) => void;
}

/** The words of an entry; the plugin UI is English except where the canvas knows the language. */
export function crossMapCopy(locale: string | undefined) {
  return locale?.startsWith("de")
    ? { from: (map: string) => `aus ${map}`, missing: "Ziel fehlt", unavailable: "nicht verfügbar", loading: "…", open: (title: string) => `Zum Zielknoten „${title}“` }
    : { from: (map: string) => `from ${map}`, missing: "Target missing", unavailable: "Not available", loading: "…", open: (title: string) => `Go to target node “${title}”` };
}

export function RelationsSection({
  relations,
  candidates,
  onChange,
  crossMap,
  locale,
}: {
  relations: NodeRelation[];
  /** Other nodes of this map that can be connected. */
  candidates: Array<{ id: string; title: string }>;
  onChange: (relations: NodeRelation[]) => void;
  /** Without it a connection into another map is shown by its stored target only. */
  crossMap?: CrossMapHandlers;
  locale?: string;
}) {
  const [target, setTarget] = useState("");
  const [label, setLabel] = useState("");
  const [views, setViews] = useState<Map<string, CrossMapView>>(new Map());
  const titles = new Map(candidates.map((candidate) => [candidate.id, candidate.title]));
  const available = candidates.filter((candidate) => !relations.some((relation) => relation.target === candidate.id));
  const copy = crossMapCopy(locale);
  const crossTargets = relations.filter((relation) => parseCrossMapRelationTarget(relation.target));
  const crossKey = crossTargets.map((relation) => relation.target).join("\n");

  // The handlers change identity with every render of the map; only a change of the stored targets reads the notes again.
  const handlers = useRef(crossMap);
  handlers.current = crossMap;
  const resolvable = Boolean(crossMap);
  useEffect(() => {
    const current = handlers.current;
    if (!current || !crossKey) { setViews(new Map()); return; }
    let cancelled = false;
    void Promise.all(crossKey.split("\n").map(async (stored): Promise<[string, CrossMapView]> => {
      try { return [stored, await current.resolve(parseCrossMapRelationTarget(stored)!)]; }
      catch { return [stored, { resolution: { state: "unavailable" } }]; }
    })).then((entries) => { if (!cancelled) setViews(new Map(entries)); });
    return () => { cancelled = true; };
  }, [crossKey, resolvable]);

  return (
    <section className="bloommd-inspector-section bloommd-relations">
      <h4>Connections</h4>
      {relations.length > 0 && (
        <ul className="bloommd-relation-list">
          {relations.map((relation) => parseCrossMapRelationTarget(relation.target) ? (
            // Shown, not edited: a connection into another map is stored as written and only displayed here.
            <li key={relation.target} className="bloommd-cross-map-relation" data-state={views.get(relation.target)?.resolution.state ?? "loading"}>
              <CrossMapEntry relation={relation} view={views.get(relation.target)} open={(path, nodeId) => handlers.current?.open(path, nodeId)} copy={copy} />
            </li>
          ) : (
            <li key={relation.target}>
              <span className="bloommd-relation-target">{titles.get(relation.target) ?? `Unresolved: ${referenceLabel(relation.target)}`}</span>
              <input
                aria-label={`Label for the connection to ${titles.get(relation.target) ?? "unresolved target"}`}
                placeholder="Label"
                defaultValue={relation.label ?? ""}
                onBlur={(event) => {
                  const next = event.target.value.trim();
                  if (next === (relation.label ?? "")) return;
                  onChange(relations.map((entry) => (entry.target === relation.target ? { target: entry.target, ...(next ? { label: next } : {}) } : entry)));
                }}
              />
              <button type="button" className="bloommd-icon-control" title="Remove connection" aria-label={`Remove connection to ${titles.get(relation.target) ?? "unresolved target"}`} onClick={() => onChange(relations.filter((entry) => entry.target !== relation.target))}><X size={15} /></button>
            </li>
          ))}
        </ul>
      )}
      {available.length > 0 && (
        <div className="bloommd-relation-add">
          <select aria-label="Connect to node" value={target} onChange={(event) => setTarget(event.target.value)}>
            <option value="">Connect to…</option>
            {available.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.title}</option>)}
          </select>
          <input aria-label="Connection label" placeholder="Label (optional)" value={label} onChange={(event) => setLabel(event.target.value)} />
          <button
            type="button"
            className="bloommd-icon-control"
            title="Add connection"
            aria-label="Add connection"
            disabled={!target}
            onClick={() => {
              onChange([...relations, { target, ...(label.trim() ? { label: label.trim() } : {}) }]);
              setTarget("");
              setLabel("");
            }}
          >
            <Plus size={16} />
          </button>
        </div>
      )}
      <p className="bloommd-inspector-note">Connections link any two nodes of this map, next to the heading structure.</p>
    </section>
  );
}

function CrossMapEntry({ relation, view, open, copy }: { relation: NodeRelation; view: CrossMapView | undefined; open: (path: string, nodeId: string) => void; copy: ReturnType<typeof crossMapCopy> }) {
  const target = parseCrossMapRelationTarget(relation.target)!;
  const resolution = view?.resolution;
  const note = relation.label ? <small className="bloommd-relation-label">{relation.label}</small> : null;
  if (resolution?.state === "ok") {
    return (
      <button type="button" className="bloommd-cross-map-open" title={copy.open(resolution.title)} onClick={() => open(resolution.path, resolution.nodeId)}>
        <Link2 size={15} />
        <span className="bloommd-relation-target">{resolution.title}</span>
        <small>{copy.from(view?.mapTitle ?? resolution.path)}</small>
        {note}
      </button>
    );
  }
  // Nothing to open: a missing target is named with what is stored, a map the reader may not open has no title at all.
  return (
    <span className="bloommd-cross-map-closed">
      <ArrowUpRight size={15} />
      <span className="bloommd-relation-target">{resolution?.state === "missing" ? copy.missing : resolution?.state === "unavailable" ? copy.unavailable : copy.loading}</span>
      {resolution?.state === "missing" && <small>{`${target.path}#${target.nodeId}`}</small>}
      {note}
    </span>
  );
}
