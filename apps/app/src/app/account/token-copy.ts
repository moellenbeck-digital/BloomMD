import type { AppLocale } from "../../lib/locale";

/** Shown while the agent token form is open. A new agent token has no rights until someone grants them (#705). */
export function agentTokenHint(locale: AppLocale) {
  return locale === "de"
    ? "Agenten-Tokens gelten nur für Dokumente, nie für Konto, Mitglieder oder Abrechnung. Schreibzugriffe stehen mit dem Agenten-Namen im Audit-Log. Ein neuer Agent hat zunächst keinen Zugriff: Rechte je Bereich vergibst du in der App über „OpenClaw beauftragen“ unter „Agent-Zugriff“."
    : "Agent tokens only work for documents, never for account, members or billing. Writes appear in the audit log with the agent's name. A new agent has no access at first: grant rights per area in the app through “Assign OpenClaw” under “Agent access”.";
}

/** Shown once next to the new token. An agent token belongs to the agent, not into the Desktop app. */
export function createdTokenNotice(locale: AppLocale, agentName: string | null) {
  if (agentName) {
    return locale === "de"
      ? "Jetzt beim Agenten hinterlegen (Umgebungsvariable BLOOMMD_TOKEN). Danach wird dieses Token nicht erneut angezeigt."
      : "Store this with your agent now (environment variable BLOOMMD_TOKEN). The token will not be shown in full again.";
  }
  return locale === "de"
    ? "Jetzt in BloomMD Desktop einfügen. Danach wird dieses Token nicht erneut angezeigt."
    : "Paste this into BloomMD Desktop now. The token will not be shown in full again.";
}
