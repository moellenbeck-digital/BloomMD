import type { Metadata } from "next";
import { LegalPage, LegalSection } from "../legal-page";
import { LEGAL_STATUS } from "../../lib/legal";
import { getMarketingLocale, type MarketingLocale } from "../../lib/locale";
import { marketingMetadata } from "../../lib/metadata";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string }> }): Promise<Metadata> {
  const locale = getMarketingLocale((await searchParams).lang);
  return marketingMetadata({
    title: `${locale === "en" ? "License terms" : "Lizenzbedingungen"} | BloomMD`,
    description: locale === "en" ? "BloomMD license terms." : "Lizenzbedingungen von BloomMD.",
    path: locale === "en" ? "/lizenz?lang=en" : "/lizenz",
    locale,
    robots: { index: true, follow: true },
  });
}

export default async function LizenzPage({ searchParams }: { searchParams: Promise<{ lang?: string }> }) {
  const locale: MarketingLocale = getMarketingLocale((await searchParams).lang);
  const en = locale === "en";
  return (
    <LegalPage title={en ? "License terms" : "Lizenzbedingungen"} eyebrow={en ? "License" : "Lizenz"} locale={locale} path="/lizenz">
      <LegalSection title={en ? "Source code license" : "Quellcode-Lizenz"}>
        <p>{en ? "BloomMD source code from Marketing 0.5.1 onward is available under the Elastic License 2.0 (ELv2). Earlier published versions, including Desktop v0.5.14, retain their original MIT license. The Obsidian plugin is licensed under the Elastic License 2.0 (ELv2) from its next release; plugin versions already published remain under the MIT license (MIT through 0.8.2)." : "Der BloomMD-Quellcode steht ab Marketing 0.5.1 unter der Elastic License 2.0 (ELv2). Frühere veröffentlichte Versionen, einschließlich Desktop v0.5.14, behalten ihre ursprüngliche MIT-Lizenz. Das Obsidian-Plugin steht ab seinem nächsten Release unter der Elastic License 2.0 (ELv2); bereits veröffentlichte Plugin-Versionen bleiben MIT-lizenziert (MIT bis einschließlich 0.8.2)."}</p>
        <p><a href="https://www.elastic.co/licensing/elastic-license/">{en ? "Read the Elastic License 2.0" : "Elastic License 2.0 lesen"}</a></p>
      </LegalSection>
      <LegalSection title={en ? "Access to BloomMD Web and Cloud" : "Zugang zu BloomMD Web und Cloud"}>
        <p>{en ? <>Access to BloomMD Web and Cloud is provided through a free trial account. It is valid for 30 days from confirmation of your email address. For existing accounts, including former waitlist participants, the trial period ends on January 14, 2027. After that the account is read-only: you can still read and export your content. The <a href={`/agb?lang=${locale}`}>terms and conditions</a> apply. The source code license above governs use of the source code independently of access to the hosted service.</> : <>Der Zugang zu BloomMD Web und Cloud erfolgt über einen kostenlosen Testaccount. Er gilt 30 Tage ab der Bestätigung deiner E-Mail-Adresse. Für bestehende Konten, auch frühere Wartelisten-Teilnehmer, endet der Testzeitraum am 14.01.2027. Danach ist das Konto nur noch lesbar: Du kannst deine Inhalte weiterhin lesen und exportieren. Es gelten die <a href={`/agb?lang=${locale}`}>AGB</a>. Die oben genannte Quellcode-Lizenz regelt die Nutzung des Quellcodes unabhängig vom Zugang zum gehosteten Dienst.</>}</p>
      </LegalSection>
      <LegalSection title={en ? "Local use" : "Lokale Nutzung"}>
        <p>{en ? "The desktop app, Obsidian compatibility and CLI are intended for local Markdown files. Files remain portable and can be used independently of BloomMD in other Markdown tools." : "Desktop-App, Obsidian-Kompatibilität und CLI sind für lokale Markdown-Dateien gedacht. Dateien bleiben portabel und können unabhängig von BloomMD in anderen Markdown-Werkzeugen genutzt werden."}</p>
      </LegalSection>
      <LegalSection title={en ? "Open-format principle" : "Open-Format-Prinzip"}>
        <p>{en ? "Content remains exportable as Markdown files and can continue to be used independently of BloomMD." : "Inhalte bleiben als Markdown-Dateien exportierbar und können unabhängig von BloomMD weiter genutzt werden."}</p>
      </LegalSection>
      <LegalSection title={en ? "As of" : "Stand"}>
        <p>{LEGAL_STATUS}</p>
      </LegalSection>
    </LegalPage>
  );
}
