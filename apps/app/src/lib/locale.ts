export type AppLocale = "de" | "en";

export function getAppLocale(value: string | null | undefined): AppLocale {
  return value?.toLowerCase() === "en" ? "en" : "de";
}

export function otherAppLocale(locale: AppLocale): AppLocale {
  return locale === "de" ? "en" : "de";
}

export function withAppLocale(path: string, locale: AppLocale) {
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}lang=${locale}`;
}

/**
 * Start page of the app for a locale. German is the default of the app, so it needs no `?lang=`;
 * English has to travel in the URL (proxy.ts reads it per request; there is no cookie, #1026).
 */
export function appStartPath(locale: AppLocale) {
  return locale === "en" ? withAppLocale("/app", "en") : "/app";
}

/** Where the app sends a visitor without a session: the login page, keeping the language and returning to the same language. */
export function loginPathForApp(locale: AppLocale) {
  if (locale !== "en") return "/login?next=/app";
  return `/login?next=${encodeURIComponent(appStartPath(locale))}&lang=en`;
}

/**
 * Sets `?lang=` on an in-app URL (path, query and hash). An existing `lang` is replaced, every other
 * parameter and the hash stay as they are. The language of the app is per URL (proxy.ts), so the
 * language switcher writes the choice into the address bar; a reload then renders the same language.
 */
export function setLocaleParam(href: string, locale: AppLocale) {
  const url = new URL(href, "http://bloommd.invalid");
  url.searchParams.set("lang", locale);
  return `${url.pathname}${url.search}${url.hash}`;
}
