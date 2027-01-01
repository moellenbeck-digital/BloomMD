"use client";

import { useEffect, useRef } from "react";
import { LocaleProvider, useLocale } from "@bloommd/ui";
import type { Locale } from "@bloommd/ui";
import { setLocaleParam } from "../lib/locale";

/**
 * The language of the app comes from `?lang=` (proxy.ts), the language switcher only knows localStorage.
 * Without this, a reload of `/app` fell back to German (#1026). When the user switches, the choice goes
 * into the address bar (no navigation, no extra request), so the server renders the same language again.
 * `replaceState(null, ...)` on purpose: Next patches `replaceState`, copies its own history state and syncs its router URL.
 * Passing `history.state` (it carries `__NA`) would skip that patch and the router would lose `?lang=` later.
 * The first render is skipped: opening `/app` without `lang` must not rewrite the URL.
 */
function LocaleUrlSync() {
  const { locale } = useLocale();
  const previous = useRef(locale);
  useEffect(() => {
    if (previous.current === locale) return;
    previous.current = locale;
    const { pathname, search, hash } = window.location;
    const next = setLocaleParam(`${pathname}${search}${hash}`, locale);
    if (next !== `${pathname}${search}${hash}`) window.history.replaceState(null, "", next);
  }, [locale]);
  return null;
}

export function Providers({ children, initialLocale }: { children: React.ReactNode; initialLocale?: Locale }) {
  return (
    <LocaleProvider initialLocale={initialLocale}>
      <LocaleUrlSync />
      {children}
    </LocaleProvider>
  );
}
