"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { AppLocale } from "../../lib/locale";

export interface ReleaseQueueMap {
  filename: string;
  title: string;
  area: string;
  autor: string | null;
  darfFreigeben: boolean;
  grund?: string;
}

export interface ReleaseQueueData {
  area: string;
  reviewer: string;
  total: number;
  maps: ReleaseQueueMap[];
}

export function releaseCopy(locale: AppLocale) {
  return locale === "en" ? {
    title: "Waiting for release",
    intro: "Only released knowledge maps count as reliable. Agents put their new or changed learnings here; a reviewer of the area releases or rejects them. Nobody releases a map they wrote themselves.",
    areaLabel: "Area", areaHint: "Empty shows every area. Sub-areas are included.", show: "Show", loading: "Loading …",
    none: "No map is waiting for a release in this area.", count: "waiting", author: "Author", noAuthor: "unknown",
    approve: "Release", reject: "Reject", approving: "Releasing …",
    approved: "Released. The map is no longer in this list.", rejected: "Rejected. The map stays out of the reliable knowledge.",
    signedAs: "Releasing as %name%.",
    selbstfreigabe: "You wrote this map and cannot release it yourself.",
    kein_pruefer: "You are not listed under reviewers in the index.md of this area.",
    nur_menschen: "Only people release here.",
    errUnauthorized: "Your session has expired. Please sign in again.", errGeneric: "The action failed. Please try again.", errConflict: "The map changed meanwhile. The list was reloaded.",
    errLoad: "The list could not be loaded.",
  } : {
    title: "Wartet auf Freigabe",
    intro: "Nur freigegebene Wissens-Maps gelten als verlässlich. Agenten legen ihre neuen oder geänderten Learnings hier ab; ein Prüfer des Bereichs gibt sie frei oder lehnt sie ab. Niemand gibt eine Map frei, die er selbst geschrieben hat.",
    areaLabel: "Bereich", areaHint: "Leer zeigt alle Bereiche. Unterbereiche sind eingeschlossen.", show: "Anzeigen", loading: "Wird geladen …",
    none: "In diesem Bereich wartet keine Map auf Freigabe.", count: "wartend", author: "Autor", noAuthor: "unbekannt",
    approve: "Freigeben", reject: "Ablehnen", approving: "Wird gespeichert …",
    approved: "Freigegeben. Die Map steht nicht mehr in dieser Liste.", rejected: "Abgelehnt. Die Map bleibt außerhalb des verlässlichen Wissens.",
    signedAs: "Freigabe unter dem Namen %name%.",
    selbstfreigabe: "Du hast diese Map geschrieben und kannst sie nicht selbst freigeben.",
    kein_pruefer: "Du stehst nicht unter reviewers im index.md dieses Bereichs.",
    nur_menschen: "Hier geben nur Menschen frei.",
    errUnauthorized: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.", errGeneric: "Die Aktion ist fehlgeschlagen. Bitte versuche es erneut.", errConflict: "Die Map hat sich inzwischen geändert. Die Liste wurde neu geladen.",
    errLoad: "Die Liste konnte nicht geladen werden.",
  };
}

type Copy = ReturnType<typeof releaseCopy>;

function reasonText(grund: string | undefined, copy: Copy): string {
  const known = copy as unknown as Record<string, string>;
  return (grund && known[grund]) || copy.kein_pruefer;
}

export function ReleaseQueue({ locale }: { locale: AppLocale }) {
  const copy = releaseCopy(locale);
  const [area, setArea] = useState("");
  const [shown, setShown] = useState("");
  const [data, setData] = useState<ReleaseQueueData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (wanted: string) => {
    try {
      const response = await fetch(`/api/knowledge-release?area=${encodeURIComponent(wanted)}`, { cache: "no-store" });
      if (!response.ok) {
        await response.body?.cancel();
        setError(response.status === 401 ? copy.errUnauthorized : copy.errLoad);
        setData(null);
        return;
      }
      setData((await response.json()) as ReleaseQueueData);
      setError(null);
    } catch (loadError) {
      console.error("[BloomMD] Release queue could not be loaded:", loadError instanceof Error ? loadError.message : "unknown");
      setError(copy.errLoad);
    }
  }, [copy.errLoad, copy.errUnauthorized]);

  useEffect(() => {
    void load(shown);
  }, [load, shown]);

  const decide = async (map: ReleaseQueueMap, action: "freigeben" | "ablehnen") => {
    setBusy(map.filename);
    setNotice(null);
    setError(null);
    try {
      const response = await fetch("/api/knowledge-release", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: map.filename, action }),
      });
      const body = (await response.json().catch(() => ({}))) as { code?: string; error?: string };
      if (response.ok) setNotice(action === "freigeben" ? copy.approved : copy.rejected);
      else if (response.status === 401) setError(copy.errUnauthorized);
      else if (response.status === 409) setError(copy.errConflict);
      else if (response.status === 403 && body.code) setError(reasonText(body.code, copy));
      else setError(copy.errGeneric);
    } catch (decideError) {
      console.error("[BloomMD] Release failed:", decideError instanceof Error ? decideError.message : "unknown");
      setError(copy.errGeneric);
    } finally {
      setBusy(null);
      await load(shown);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setNotice(null);
    setShown(area.trim());
  };

  return (
    <main className="min-h-screen bg-[#FAFAFA] px-4 py-8 text-[#1A1A1A] sm:px-8" data-testid="release-queue">
      <div className="mx-auto max-w-4xl">
        <header className="border-b border-neutral-200 pb-6">
          <p className="font-mono text-xs uppercase tracking-[0.12em] text-[#C94D20]">BloomMD · {locale === "en" ? "Knowledge" : "Wissen"}</p>
          <h1 className="mt-2 text-3xl font-semibold">{copy.title}</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600">{copy.intro}</p>
        </header>

        <form onSubmit={submit} className="mt-6 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm font-semibold">
            {copy.areaLabel}
            <input
              value={area}
              onChange={(event) => setArea(event.target.value)}
              placeholder="Learnings/dev-team"
              data-testid="release-area"
              className="h-10 w-72 rounded-md border border-[#D4CFC8] bg-white px-3 text-sm font-normal"
            />
          </label>
          <button type="submit" data-testid="release-show" className="h-10 rounded-md border border-[#D4CFC8] bg-white px-4 text-sm font-semibold hover:bg-[#F2F0ED]">{copy.show}</button>
          <p className="basis-full text-xs text-neutral-500">{copy.areaHint}</p>
        </form>

        {error && <p role="alert" data-testid="release-error" className="mt-4 border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</p>}
        {notice && <p role="status" data-testid="release-notice" className="mt-4 border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

        {!data && !error && <p className="mt-6 text-sm text-neutral-600">{copy.loading}</p>}
        {data && (
          <section className="mt-6" aria-label={copy.title}>
            <p className="text-sm text-neutral-600" data-testid="release-count">{data.total} {copy.count} · {copy.signedAs.replace("%name%", data.reviewer)}</p>
            {data.maps.length === 0 ? (
              <p className="mt-4 border border-neutral-200 bg-white px-4 py-6 text-sm text-neutral-600" data-testid="release-empty">{copy.none}</p>
            ) : (
              <ul className="mt-4 divide-y divide-neutral-200 border border-neutral-200 bg-white">
                {data.maps.map((map) => (
                  <li key={map.filename} data-testid="release-item" data-filename={map.filename} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{map.title}</p>
                      <p className="mt-1 text-xs text-neutral-500">{map.area || "–"} · {copy.author}: {map.autor ?? copy.noAuthor}</p>
                      {!map.darfFreigeben && <p className="mt-2 text-xs text-amber-800" data-testid="release-reason">{reasonText(map.grund, copy)}</p>}
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        disabled={!map.darfFreigeben || busy === map.filename}
                        onClick={() => void decide(map, "freigeben")}
                        data-testid="release-approve"
                        className="h-9 rounded-md bg-[#1A1A1A] px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {busy === map.filename ? copy.approving : copy.approve}
                      </button>
                      <button
                        type="button"
                        disabled={!map.darfFreigeben || busy === map.filename}
                        onClick={() => void decide(map, "ablehnen")}
                        data-testid="release-reject"
                        className="h-9 rounded-md border border-[#D4CFC8] bg-white px-4 text-sm font-semibold hover:bg-[#F2F0ED] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {copy.reject}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
