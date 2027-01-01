/**
 * Which knowledge map is released and valid: what belongs into a "Lesestand" (#1474), the folder of all such cards of one
 * identity, and what the search keeps with `onlyReleased`.
 * A pure rule on the Markdown string; whether the caller may read the map is decided by the store before this is asked.
 * Gate start, context, stand and the search without `onlyReleased` keep their own rules (#1476).
 */
import { parseFrontmatter } from "./frontmatter";
import { isRealDate, KNOWLEDGE_STATUSES } from "./knowledge";
import { readKnowledgeRelease } from "./knowledge-release";
import { hashWikiBody } from "./wiki-verification";

export type LesestandExclusion =
  | "nicht_freigegeben"
  | "freigabe_ohne_hash"
  | "text_geaendert"
  | "abgeloest"
  | "status_ausgeschlossen"
  | "status_unbekannt"
  | "datum_unlesbar"
  | "abgelaufen";

const EXCLUDED_STATUSES = new Set(["draft", "deprecated", "veraltet", "ersetzt", "verworfen"]);
/** The words of the learning lifecycle and of a wiki page (`active` = `stable`); everything else is unknown. */
const KNOWN_STATUSES = new Set<string>([...KNOWLEDGE_STATUSES, "stable", "active", ...EXCLUDED_STATUSES]);

const DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(\.\d+)?)?[ \t]*(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i;

const isMissing = (value: unknown) => value === undefined || value === null || (typeof value === "string" && !value.trim());

/**
 * The first moment (ms) at which a review date is over, or null when it cannot be read. A plain date holds until the end
 * of that day (UTC); a time expires exactly then, without a zone it is UTC.
 */
function expiresAt(value: unknown): number | null {
  const match = typeof value === "string" ? DATE_TIME_RE.exec(value.trim()) : null;
  if (!match || !isRealDate(match[1]!)) return null;
  const [, day, hour, minute, second = "00", fraction = "", zone = "Z"] = match;
  if (hour === undefined) return Date.parse(`${day}T00:00:00Z`) + 86_400_000;
  const millis = fraction.slice(1, 4).padEnd(3, "0");
  return Date.parse(`${day}T${hour}:${minute}:${second}.${millis}${zone.toUpperCase()}`);
}

/** The review dates of a frontmatter that are set but cannot be read; such a map is not valid and no date makes it due. */
export function unreadableReviewDates(data: Record<string, unknown>): Array<{ field: "review_by" | "stale_after"; value: unknown }> {
  return (["review_by", "stale_after"] as const).flatMap((field) => {
    const value = data[field];
    return isMissing(value) || expiresAt(value) !== null ? [] : [{ field, value }];
  });
}

/** The first reason why this map is not part of a Lesestand at `now`, or null when it is. */
export function lesestandExclusion(markdown: string, now: Date): LesestandExclusion | null {
  let data: Record<string, unknown>;
  try {
    data = parseFrontmatter(markdown).data;
  } catch {
    return "nicht_freigegeben";
  }
  const release = readKnowledgeRelease(markdown);
  if (release.freigabe !== "freigegeben") return "nicht_freigegeben";
  if (!release.freigegeben_hash) return "freigabe_ohne_hash";
  if (release.freigegeben_hash !== hashWikiBody(markdown)) return "text_geaendert";
  if (!isMissing(data.superseded_by)) return "abgeloest";
  if (!isMissing(data.status)) {
    const status = typeof data.status === "string" ? data.status.trim().normalize("NFC").toLowerCase() : "";
    if (!KNOWN_STATUSES.has(status)) return "status_unbekannt";
    if (EXCLUDED_STATUSES.has(status)) return "status_ausgeschlossen";
  }
  // Both fields must be readable; `review_by` wins over its old name `stale_after`.
  const [reviewBy, staleAfter] = [data.review_by, data.stale_after].map((value) => (isMissing(value) ? undefined : expiresAt(value)));
  if (reviewBy === null || staleAfter === null) return "datum_unlesbar";
  const end = reviewBy ?? staleAfter;
  return end !== undefined && now.getTime() >= end ? "abgelaufen" : null;
}
