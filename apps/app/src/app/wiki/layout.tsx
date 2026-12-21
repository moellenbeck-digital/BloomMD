import { headers } from "next/headers";
import { getAppLocale } from "../../lib/locale";
import { Providers } from "../providers";

/** `/wiki` lives outside `app/app/layout.tsx` and needs its own `LocaleProvider` (#709). */
export default async function WikiLayout({ children }: { children: React.ReactNode }) {
  // Set per request by proxy.ts from `?lang=`; only "en" is carried, German is the default.
  const initialLocale = getAppLocale((await headers()).get("x-bloommd-locale"));
  return <Providers initialLocale={initialLocale}>{children}</Providers>;
}
