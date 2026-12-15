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
 * Sets `?lang=` on an in-app URL (path, query and hash). An existing `lang` is replaced, every other
 * parameter and the hash stay as they are. The language of the app is per URL (proxy.ts), so the
 * language switcher writes the choice into the address bar; a reload then renders the same language.
 */
export function setLocaleParam(href: string, locale: AppLocale) {
  const url = new URL(href, "http://bloommd.invalid");
  url.searchParams.set("lang", locale);
  return `${url.pathname}${url.search}${url.hash}`;
}
