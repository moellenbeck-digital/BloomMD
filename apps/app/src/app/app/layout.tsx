import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getSession, isAuthRequired } from "../../lib/auth";
import { getAppLocale, loginPathForApp } from "../../lib/locale";
import { Providers } from "../providers";
import { TrialReadonlyNotice } from "../trial-notice";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  // Set per request by proxy.ts from `?lang=`; only "en" is carried, German is the default.
  const initialLocale = getAppLocale(requestHeaders.get("x-bloommd-locale"));
  let userId: string | undefined;
  if (isAuthRequired()) {
    const session = await getSession();
    if (!session) redirect(loginPathForApp(initialLocale));
    userId = session.userId;
  }

  return (
    <Providers initialLocale={initialLocale}>
      {children}
      <TrialReadonlyNotice userId={userId} locale={initialLocale} floating />
    </Providers>
  );
}
