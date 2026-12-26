/**
 * The line under "Enabled features" while no paid plan is active. During the cloud trial the account
 * is not on the free local entry point, so it must not say so (#838).
 */
export function noPlanText(locale: "de" | "en", trialUntil: string | null): string {
  if (trialUntil) {
    return locale === "de"
      ? `Du nutzt gerade den Cloud-Testzeitraum (bis ${trialUntil}).`
      : `You are currently using the cloud trial (until ${trialUntil}).`;
  }
  return locale === "de" ? "Du nutzt aktuell den kostenlosen lokalen Einstieg." : "You are currently using the free local entry point.";
}
