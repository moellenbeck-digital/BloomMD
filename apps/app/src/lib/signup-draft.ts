/**
 * What the signup form keeps after a refused submit (#838): name and consent, never the password.
 * A short-lived httpOnly cookie, so that the name does not travel in the address and its logs.
 */
export const SIGNUP_DRAFT_COOKIE = "bloommd_signup_draft";
export const SIGNUP_DRAFT_MAX_AGE_SECONDS = 5 * 60;
const MAX_NAME_LENGTH = 200;

export interface SignupDraft {
  name: string;
  consent: boolean;
}

export function serializeSignupDraft(draft: SignupDraft): string {
  return JSON.stringify({ name: draft.name.slice(0, MAX_NAME_LENGTH), consent: draft.consent });
}

/** An absent or unreadable value is an empty form. */
export function parseSignupDraft(value: string | undefined): SignupDraft {
  const empty = { name: "", consent: false };
  if (!value) return empty;
  try {
    const parsed = JSON.parse(value) as Partial<SignupDraft> | null;
    return { name: typeof parsed?.name === "string" ? parsed.name.slice(0, MAX_NAME_LENGTH) : "", consent: parsed?.consent === true };
  } catch (error) {
    console.warn("[BloomMD] Signup draft cookie could not be read:", error instanceof Error ? error.name : "unknown");
    return empty;
  }
}
