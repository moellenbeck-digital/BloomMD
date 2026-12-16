import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { MarketingLocale } from "../lib/locale";
import { otherMarketingLocale, withMarketingLocale } from "../lib/locale";

export function LegalPage({
  title,
  eyebrow,
  locale = "de",
  path,
  children,
}: {
  title: string;
  eyebrow: string;
  locale?: MarketingLocale;
  path?: string;
  children: React.ReactNode;
}) {
  return (
    <main className="min-h-screen bg-[#F8F5F0] text-[#1A1A1A]">
      <div className="mx-auto max-w-3xl px-5 py-10">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <Link href={locale === "en" ? "/en" : "/"} className="inline-flex items-center gap-2 text-sm font-semibold text-[#666666] hover:text-[#1A1A1A]">
          <ArrowLeft size={16} aria-hidden="true" />
          {locale === "en" ? "Back to home" : "Zurück zur Startseite"}
        </Link>
        <Link href={withMarketingLocale(path ?? "/", otherMarketingLocale(locale))} className="text-sm font-semibold text-[#B64A1F] hover:underline">
          {locale === "en" ? "DE" : "EN"}
        </Link>
        </div>
        <article className="rounded-xl border border-[#E8E4DF] bg-white p-6 shadow-sm sm:p-8">
          <p className="text-sm font-semibold uppercase tracking-wide text-[#B64A1F]">{eyebrow}</p>
          {/* German compounds are wider than a small phone: hyphenate by `lang`, break anywhere as the fallback (#496). */}
          <h1 className="mt-3 hyphens-auto break-words text-3xl font-semibold sm:text-4xl">{title}</h1>
          <div className="mt-8 space-y-7 text-sm leading-7 text-[#555555]">{children}</div>
        </article>
      </div>
    </main>
  );
}

export function LegalSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-lg font-semibold text-[#1A1A1A]">{title}</h2>
      <div className="mt-2 space-y-2">{children}</div>
    </section>
  );
}
