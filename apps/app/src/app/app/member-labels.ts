import type { AppLocale } from "../../lib/locale";

/** Accessible name of the "remove member" button. Not the error message: it names the action. */
export function removeMemberLabel(email: string, locale: AppLocale) {
  return locale === "de" ? `${email} ausladen` : `Remove ${email}`;
}
