import type { AppLocale } from "../../lib/locale";

/** What `GET /api/knowledge-release?filename=` says about the open map (`releaseStatus`). */
export interface ReleaseStatusView {
  filename: string;
  wissens: boolean;
  karte: boolean;
  freigabe: "entwurf" | "zur-freigabe" | "freigegeben" | "abgelehnt";
  verifiziert: boolean;
  darfFreigeben: boolean;
  grund?: string;
}

export type ReleaseBannerMode = "freigeben" | "freigegeben";

export function releaseStatusUrl(filename: string, workspaceId: string | null): string {
  return `/api/knowledge-release?filename=${encodeURIComponent(filename)}${workspaceId ? `&workspace=${encodeURIComponent(workspaceId)}` : ""}`;
}

/** A card that agents cannot load yet: waiting or still a draft, or released before people signed it off (no `verified` for this text). */
export function needsPersonRelease(status: ReleaseStatusView): boolean {
  if (!status.karte) return false;
  return status.freigabe === "zur-freigabe" || status.freigabe === "entwurf" || (status.freigabe === "freigegeben" && !status.verifiziert);
}

/**
 * What the map shows: the button for a person who may release it, or the state "released" right after that person did.
 * Nothing else: most maps are plain notes (no `karte`), and someone who may not release sees nothing to press.
 */
export function releaseBannerMode(status: ReleaseStatusView | null, releasedHere: boolean): ReleaseBannerMode | null {
  if (!status || !status.karte) return null;
  if (needsPersonRelease(status)) return status.darfFreigeben ? "freigeben" : null;
  return releasedHere && status.freigabe === "freigegeben" ? "freigegeben" : null;
}

export const releaseBannerCopy = {
  de: {
    waiting: "Diese Karte wartet auf Freigabe.",
    draft: "Diese Karte ist noch nicht freigegeben. Agenten laden sie erst nach der Freigabe.",
    unverified: "Diese Karte ist freigegeben, aber noch nicht von einem Menschen geprüft. Agenten laden sie erst danach.",
    approve: "Freigeben",
    approving: "Wird gespeichert …",
    released: "Stand: freigegeben",
    releasedHint: "Von dir geprüft und freigegeben. Ändert sich der Text, braucht die Karte eine neue Freigabe.",
    selbstfreigabe: "Du hast diese Karte geschrieben und kannst sie nicht selbst freigeben.",
    kein_pruefer: "Du stehst nicht unter reviewers im index.md dieses Bereichs.",
    nur_menschen: "Hier geben nur Menschen frei.",
    errUnauthorized: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.",
    errConflict: "Die Karte hat sich inzwischen geändert. Der Stand wurde neu geladen.",
    errGeneric: "Die Freigabe ist fehlgeschlagen. Bitte versuche es erneut.",
  },
  en: {
    waiting: "This card is waiting for release.",
    draft: "This card is not released yet. Agents load it only after the release.",
    unverified: "This card is released, but no person has checked it yet. Agents load it only after that.",
    approve: "Release",
    approving: "Saving …",
    released: "State: released",
    releasedHint: "Checked and released by you. If the text changes, the card needs a new release.",
    selbstfreigabe: "You wrote this card and cannot release it yourself.",
    kein_pruefer: "You are not listed under reviewers in the index.md of this area.",
    nur_menschen: "Only people release here.",
    errUnauthorized: "Your session has expired. Please sign in again.",
    errConflict: "The card changed meanwhile. The state was reloaded.",
    errGeneric: "The release failed. Please try again.",
  },
} satisfies Record<AppLocale, Record<string, string>>;

/** The refusal of the rule as text for a person; every other code gets the generic message. */
export function releaseRefusalText(code: string | undefined, locale: AppLocale): string {
  const copy = releaseBannerCopy[locale];
  if (code === "selbstfreigabe" || code === "kein_pruefer" || code === "nur_menschen") return copy[code];
  return copy.errGeneric;
}
