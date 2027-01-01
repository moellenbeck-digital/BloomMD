---
title: OKF und LLM-Wiki
description: Wissensseiten mit nachprüfbarer Herkunft.
order: 5
---

# OKF und LLM-Wiki

Ein Wiki Bundle ist ein Ordner mit Markdown-Dateien im **Open Knowledge Format** (OKF v0.2). Kein
Datenbankformat, kein Export — dieselben Dateien lassen sich in Obsidian öffnen und nach git
committen.

## Wozu das gut ist

Von einer KI geschriebene Dokumentation liest sich autoritativ und lässt sich meist nicht
überprüfen. OKF hängt an jede Seite, woher sie stammt:

- **Vertrauensstufe:** von einem Menschen geprüft, KI-generiert und ungeprüft, oder ohne Angabe.
- **Quellen** mit Inhalts-Hash. Ändert sich die Quelle, wird die Seite als *Quelle hat sich
  geändert* markiert — genau der Moment, in dem eine Aussage ihre Grundlage verliert.
- **Lebenszyklus:** Entwurf, stabil, veraltet, samt Ablaufdatum.

## Vorschauen sind freiwillig

Eine Wiki-Seite lädt **keine** externen Bilder von selbst. Eine Vorschau braucht einen Klick, und
die Schaltfläche nennt vorher den Server, der kontaktiert wird. Vorher verlässt keine Anfrage die
Seite — sonst würde allein das Lesen einer Seite verraten, wer gerade was liest.

Defekte Verweise und fehlende Dateien bleiben sichtbar. Ein Wiki, dessen tote Verweise unsichtbar
sind, wirkt gesünder als es ist.

## KI-Vorschläge

Ein Agent kann Seiten **vorschlagen**, nicht schreiben. Jeder Vorschlag braucht eine ausdrückliche
Freigabe, und beim Anwenden werden die Inhalts-Hashes erneut geprüft: Hat sich die Seite seit dem
Vorschlag geändert, wird er abgelehnt statt fremde Arbeit zu überschreiben.

**Quellenpflicht:** Der vorgeschlagene Inhalt jeder geänderten oder neuen Seite muss mindestens eine
Quelle tragen: `sources:` im Kopf der Seite oder, bei Learnings, `source:`. Fehlt sie, wird der Vorschlag
mit dem Seitenpfad abgelehnt, beim Anlegen (`bloommd-wiki propose`, `knowledge_wiki_propose`) wie beim
Anwenden (`apply`, `knowledge_wiki_apply`, „Freigeben“ in der App). Unter Wiki → Vorschläge steht dann
die Fehlermeldung mit Pfad, und „Freigeben“ ist nicht möglich. Gibt ein Vorschlag zusätzlich `sourceIds`
an, muss jede id zu einer Quelle der Seite passen (`id` oder `resource`), sonst ist das ein Fehler. Ob
die Quelldatei existiert und ihr Hash stimmt, prüft `lint`. Eine Ausnahme gibt es nicht.

Das gilt unabhängig vom Anbieter — OpenAI, Anthropic, lokale Modelle oder MCP-Clients laufen alle
durch dieselbe Prüfung.
