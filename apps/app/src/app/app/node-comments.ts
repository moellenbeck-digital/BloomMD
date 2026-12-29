import type { AppLocale } from "../../lib/locale";

/** Same limit as the server (`NODE_COMMENT_MAX_LENGTH` in lib/db.ts); the browser bundle must not import lib/db. */
export const NODE_COMMENT_MAX_LENGTH = 4000;

export interface NodeComment {
  id: string;
  nodeId: string;
  /** The comment this one answers; null on the top level. */
  parentId: string | null;
  body: string;
  authorName: string | null;
  createdAt: string;
}

export interface CommentThread {
  comment: NodeComment;
  replies: NodeComment[];
}

/**
 * Comments as threads: top-level comments in time order, each with its replies in time order. A reply whose parent is not in the
 * list (not loaded, unknown) is shown on the top level rather than lost.
 */
export function threadComments(comments: NodeComment[]): CommentThread[] {
  const byTime = (a: NodeComment, b: NodeComment) => a.createdAt.localeCompare(b.createdAt);
  const topIds = new Set(comments.filter((comment) => !comment.parentId).map((comment) => comment.id));
  const isReply = (comment: NodeComment) => Boolean(comment.parentId && topIds.has(comment.parentId));
  return comments
    .filter((comment) => !isReply(comment))
    .sort(byTime)
    .map((comment) => ({ comment, replies: comments.filter((reply) => isReply(reply) && reply.parentId === comment.id).sort(byTime) }));
}

/** Date and time of a comment in Europe/Berlin, whatever the time zone of the browser. */
export function formatCommentTime(iso: string, locale: AppLocale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "de-DE", {
    timeZone: "Europe/Berlin",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** The text to send, or null when there is nothing to save (empty or only white space, or too long). */
export function commentDraftToSend(draft: string): string | null {
  const text = draft.trim();
  return text.length > 0 && text.length <= NODE_COMMENT_MAX_LENGTH ? text : null;
}

export function nodeCommentsUrl(workspaceId: string, file?: { filename: string; nodeId: string }): string {
  const base = `/api/workspaces/${encodeURIComponent(workspaceId)}/node-comments`;
  return file ? `${base}?file=${encodeURIComponent(file.filename)}&node=${encodeURIComponent(file.nodeId)}` : base;
}

/** Comments in time order; a new one that the list already holds (same id) is not added twice. */
export function appendComment(comments: NodeComment[], added: NodeComment): NodeComment[] {
  if (comments.some((comment) => comment.id === added.id)) return comments;
  return [...comments, added].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export const nodeCommentCopy = {
  de: {
    title: "Kommentare",
    empty: "Noch keine Kommentare zu diesem Knoten.",
    placeholder: "Kommentar schreiben …",
    submit: "Kommentieren",
    reply: "Antworten",
    replySubmit: "Antwort senden",
    replyCancel: "Abbrechen",
    replyPlaceholder: "Antwort schreiben …",
    replyLabel: "Antwort auf diesen Kommentar",
    saving: "Wird gespeichert …",
    loadFailed: "Kommentare konnten nicht geladen werden.",
    saveFailed: "Der Kommentar konnte nicht gespeichert werden.",
    unknownAuthor: "Gelöschtes Konto",
    inputLabel: "Neuer Kommentar zu diesem Knoten",
  },
  en: {
    title: "Comments",
    empty: "No comments on this node yet.",
    placeholder: "Write a comment …",
    submit: "Comment",
    reply: "Reply",
    replySubmit: "Send reply",
    replyCancel: "Cancel",
    replyPlaceholder: "Write a reply …",
    replyLabel: "Reply to this comment",
    saving: "Saving …",
    loadFailed: "Comments could not be loaded.",
    saveFailed: "The comment could not be saved.",
    unknownAuthor: "Deleted account",
    inputLabel: "New comment on this node",
  },
} as const;
