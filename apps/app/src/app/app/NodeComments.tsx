"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { AppLocale } from "../../lib/locale";
import { appendComment, commentDraftToSend, formatCommentTime, NODE_COMMENT_MAX_LENGTH, nodeCommentCopy, nodeCommentsUrl, type NodeComment } from "./node-comments";

/**
 * Comments on the selected node of a cloud map (#469, step 1: create and show). Any workspace member may read and write,
 * viewers included. The node is addressed by its `bloommd:id`; the Markdown is never touched.
 */
export function NodeComments({ workspaceId, filename, nodeId, locale }: { workspaceId: string; filename: string; nodeId: string; locale: AppLocale }) {
  const text = nodeCommentCopy[locale];
  const [comments, setComments] = useState<NodeComment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setComments([]);
    setLoaded(false);
    setError(null);
    setDraft("");
    fetch(nodeCommentsUrl(workspaceId, { filename, nodeId }))
      .then(async (response) => {
        if (!response.ok) throw new Error(`Loading comments failed with status ${response.status}.`);
        return (await response.json()) as { comments: NodeComment[] };
      })
      .then((data) => {
        if (!current) return;
        setComments(data.comments);
        setLoaded(true);
      })
      .catch((loadError: unknown) => {
        console.error("[BloomMD] Loading node comments failed:", loadError);
        if (!current) return;
        setError(text.loadFailed);
        setLoaded(true);
      });
    return () => {
      current = false;
    };
  }, [workspaceId, filename, nodeId, text.loadFailed]);

  const toSend = commentDraftToSend(draft);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!toSend || saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(nodeCommentsUrl(workspaceId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: filename, node: nodeId, body: toSend }),
      });
      if (!response.ok) throw new Error(`Saving the comment failed with status ${response.status}.`);
      const { comment } = (await response.json()) as { comment: NodeComment };
      setComments((list) => appendComment(list, comment));
      setDraft("");
    } catch (saveError) {
      console.error("[BloomMD] Saving a node comment failed:", saveError);
      setError(text.saveFailed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section data-testid="node-comments" aria-label={text.title} className="border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-faint)]">
        {text.title}
        {comments.length > 0 && <span className="ml-1.5 font-normal normal-case" data-testid="node-comment-count">({comments.length})</span>}
      </h3>
      <ul data-testid="node-comment-list" className="mt-2 max-h-56 space-y-2 overflow-y-auto">
        {comments.map((comment) => (
          <li key={comment.id} data-testid="node-comment-item" className="rounded-md border border-[var(--color-border)] px-3 py-2">
            <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-[var(--color-ink-muted)]">
              <span data-testid="node-comment-author" className="font-semibold text-[var(--color-ink)]">{comment.authorName ?? text.unknownAuthor}</span>
              <time data-testid="node-comment-time" dateTime={comment.createdAt}>{formatCommentTime(comment.createdAt, locale)}</time>
            </p>
            <p data-testid="node-comment-body" className="mt-1 whitespace-pre-wrap break-words text-sm text-[var(--color-ink)]">{comment.body}</p>
          </li>
        ))}
      </ul>
      {loaded && comments.length === 0 && !error && <p data-testid="node-comment-empty" className="mt-2 text-xs text-[var(--color-ink-faint)]">{text.empty}</p>}
      {error && <p role="alert" data-testid="node-comment-error" className="mt-2 text-xs text-red-700">{error}</p>}
      <form onSubmit={submit} className="mt-3 space-y-2">
        <textarea
          data-testid="node-comment-input"
          aria-label={text.inputLabel}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={text.placeholder}
          maxLength={NODE_COMMENT_MAX_LENGTH}
          rows={2}
          disabled={saving}
          className="w-full resize-y rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-sm outline-none focus:border-[#FF6B35]"
        />
        <button
          type="submit"
          data-testid="node-comment-submit"
          disabled={!toSend || saving}
          className="rounded-md bg-[#FF6B35] px-3 py-1.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? text.saving : text.submit}
        </button>
      </form>
    </section>
  );
}
