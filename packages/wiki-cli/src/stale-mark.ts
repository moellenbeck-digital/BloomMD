/**
 * The visible mark of a Z2 hit (expired or veraltet/ersetzt/verworfen), e.g. ` [veraltet · abgelaufen seit 2020-01-01]`;
 * empty for a valid file. Takes a hit or the `stale` of a citation: both carry the same fields.
 */
export function staleMarkText(mark: { status?: string; review_by?: string; stale_after?: string; expired?: boolean; replaced_by?: string } | undefined): string {
  if (!mark) return "";
  const retired = mark.status !== undefined && ["veraltet", "ersetzt", "verworfen"].includes(mark.status.toLowerCase());
  if (!retired && mark.expired !== true) return "";
  const parts = [retired ? mark.status!.toLowerCase() : "veraltet"];
  const reviewBy = mark.review_by ?? mark.stale_after;
  if (mark.expired === true && reviewBy) parts.push(`abgelaufen seit ${reviewBy}`);
  if (mark.replaced_by) parts.push(`ersetzt durch ${mark.replaced_by}`);
  return ` [${parts.join(" · ")}]`;
}
