import { redirect } from "next/navigation";
import { appStartPath, getAppLocale } from "../lib/locale";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const { lang } = await searchParams;
  // Only a valid language is carried; anything else (or a repeated parameter) starts on German as before.
  redirect(appStartPath(getAppLocale(typeof lang === "string" ? lang : null)));
}
