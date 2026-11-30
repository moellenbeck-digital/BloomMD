/** Internal sync codes must not reach the user. Other messages stay unchanged. */
const MESSAGES: Record<string, { de: string; en: string }> = {
  SYNC_SAVE_UNCONFIRMED: {
    de: "Server hat das Speichern nicht bestätigt",
    en: "The server did not confirm saving",
  },
  SYNC_OFFLINE: {
    de: "Keine Verbindung zum Server",
    en: "No connection to the server",
  },
};

export function autosaveErrorText(message: string, locale: "de" | "en"): string {
  const mapped = MESSAGES[message.trim()];
  return mapped ? mapped[locale] : message;
}
