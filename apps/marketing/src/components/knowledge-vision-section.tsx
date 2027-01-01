import Link from "next/link";
import { ArrowRight } from "lucide-react";

type Locale = "de" | "en";

const content = {
  de: {
    eyebrow: "Wohin BloomMD wächst",
    title: "Aus Dateien wird überprüfbares Wissen.",
    intro: "BloomMD macht Markdown als Map bearbeitbar und liefert erste Funktionen der Wissensschicht bereits aus. Die rechtegefilterte Stichwortsuche startet am 22.12.2026 als Pilot. Was noch nicht verfügbar ist, steht unten ausdrücklich dabei.",
    today: "Heute nutzbar",
    todayText: "Markdown-Dateien als Map bearbeiten; im Web-Workspace Knotenaufträge an lokale OpenClaw-Agenten geben und Vorschläge freigeben. Karteninhalte durchsuchen mit Strg+K. Wissensschicht Teil 1: Pflichtfelder Verantwortliche/r (owner) und Prüfdatum (review_by), Freigabestatus Entwurf → freigegeben, Team-Bereiche, Rechte je Agent, Lesegrenze für Agent-Tokens sowie Prüfung vor und nach der Arbeit (CLI/Agent; braucht bloommd-wiki ab 0.4.6 und ein Agent-Token).",
    pilot: "Pilot (ab 22.12.2026)",
    pilotText: "Rechtegefilterte Stichwortsuche mit Zitat samt Rechteprüfung, Zeitfilter und Veraltet-Hinweis (Teil 2). Der Pilot nutzt nur erfundene Testquellen.",
    notYet: "Noch nicht verfügbar",
    fields: [
      { number: "01 / 09", issues: [259, 267], title: "Öffentliches Wiki", question: "Freigegebenes Wissen öffentlich lesbar machen. Noch nicht verfügbar.", detail: "Wissensmodell und Transparenz" },
      { number: "03 / 06", issues: [261, 264], title: "Verbinden und offline arbeiten", question: "Wie bleiben Dateien und Quellen nutzbar?", detail: "Sync, Offline und Konnektoren" },
      { number: "04 / 02", issues: [262, 260], title: "Semantische und hybride Suche", question: "Gebaut, auf Produktion aber ausgeschaltet. Kommt nach dem Pilot.", detail: "Identität, Zugriff und Suche" },
      { number: "07 / 08", issues: [265, 266], title: "Wiki-Vorschläge und Modellkontext", question: "Vorschläge für Wiki-Einträge und die Aufzeichnung des Modellkontexts sind noch nicht verfügbar.", detail: "Lebenszyklus und Agenten-Workflows" },
    ],
    foundation: "Governance und Betrieb (Themen 05 und 10) sind Voraussetzungen für diese Themen.",
    roadmap: "Roadmap ansehen",
  },
  en: {
    eyebrow: "Where BloomMD is heading",
    title: "From files to verifiable knowledge.",
    intro: "BloomMD makes Markdown editable as a map and already ships first features of the knowledge layer. Permission-filtered keyword search starts as a pilot on Dec 22, 2026. What is not yet available is marked below.",
    today: "Available today",
    todayText: "Edit Markdown files as maps; in a web workspace, assign node tasks to local OpenClaw agents and approve proposals. Search card contents with Ctrl+K. Knowledge layer part 1: required fields owner and review date (review_by), approval status draft → approved, team areas, rights per agent, a read limit for agent tokens, and checks before and after the work (CLI/agent; needs bloommd-wiki 0.4.6 or later and an agent token).",
    pilot: "Pilot (from Dec 22, 2026)",
    pilotText: "Permission-filtered keyword search with citations including the permission check, time filter and a stale notice (part 2). The pilot uses invented test sources only.",
    notYet: "Not yet available",
    fields: [
      { number: "01 / 09", issues: [259, 267], title: "Public wiki", question: "Making approved knowledge publicly readable. Not yet available.", detail: "Knowledge model and transparency" },
      { number: "03 / 06", issues: [261, 264], title: "Connected and offline", question: "How do files and sources stay useful?", detail: "Sync, offline use and connectors" },
      { number: "04 / 02", issues: [262, 260], title: "Semantic and hybrid search", question: "Built, but switched off on production. Comes after the pilot.", detail: "Identity, permissions and search" },
      { number: "07 / 08", issues: [265, 266], title: "Wiki suggestions and model context", question: "Wiki suggestions and recording the model context are not yet available.", detail: "Lifecycle and agent workflows" },
    ],
    foundation: "Governance and operations (topics 05 and 10) are foundations for these topics.",
    roadmap: "Explore the roadmap",
  },
} as const;

export function KnowledgeVisionSection({ locale }: { locale: Locale }) {
  const copy = content[locale];
  const roadmapHref = locale === "de" ? "/roadmap" : "/en/roadmap";
  return (
    <section id="vision" aria-labelledby="vision-title" className="scroll-mt-24 border-y border-[#302B27] bg-[#1A1A1A] text-white">
      <div className="mx-auto max-w-7xl px-5 py-16 lg:py-20">
        <div className="grid gap-8 lg:grid-cols-[1.1fr_0.9fr] lg:gap-16">
          <div>
            <p className="text-sm font-semibold text-[#FFAD88]">{copy.eyebrow}</p>
            <h2 id="vision-title" className="mt-4 max-w-2xl text-4xl font-semibold leading-tight sm:text-5xl">{copy.title}</h2>
            <p className="mt-5 max-w-2xl text-base leading-8 text-[#E4DDD7]">{copy.intro}</p>
            <Link href={roadmapHref} className="mt-7 inline-flex min-h-11 items-center gap-2 border-b-2 border-[#FF9869] text-sm font-semibold text-white hover:text-[#FFB899] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white">
              {copy.roadmap}<ArrowRight size={17} aria-hidden="true" />
            </Link>
          </div>
          <div className="grid gap-3 self-end sm:grid-cols-2 lg:grid-cols-1">
            <div className="border-l-2 border-[#FF9869] bg-white/6 px-5 py-4">
              <p className="text-sm font-bold text-[#FFB899]">{copy.today}</p>
              <p className="mt-2 text-sm leading-6 text-[#E4DDD7]">{copy.todayText}</p>
            </div>
            <div className="border-l-2 border-[#B5A89D] bg-white/6 px-5 py-4">
              <p className="text-sm font-bold text-white">{copy.pilot}</p>
              <p className="mt-2 text-sm leading-6 text-[#E4DDD7]">{copy.pilotText}</p>
            </div>
          </div>
        </div>
        <div className="mt-12 border-t border-white/20 pt-8">
          <p className="text-sm font-semibold text-[#FFB899]">{copy.notYet}</p>
          <div className="mt-4 grid gap-x-8 sm:grid-cols-2">
            {copy.fields.map((field) => (
              <div key={field.number} className="border-t border-white/20 py-5">
                <p className="font-[var(--font-mono)] text-xs text-[#FFB899]">{field.number}</p>
                <h3 className="mt-2 text-xl font-semibold">{field.title}</h3>
                <p className="mt-2 text-sm leading-6 text-[#E4DDD7]">{field.question}</p>
                <p className="mt-2 text-xs text-[#C4B9AF]">{field.detail}</p>
                <div className="mt-3 flex gap-4">
                  {field.issues.map((issue) => (
                    <a key={issue} href={`https://github.com/moellenbeck-digital/BloomMD/issues/${issue}`} aria-label={`${field.title}: Issue ${issue}`} className="inline-flex min-h-11 items-center text-xs font-semibold text-[#FFB899] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white">
                      #{issue}
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-sm leading-6 text-[#D7CDC4]">{copy.foundation}</p>
        </div>
      </div>
    </section>
  );
}
