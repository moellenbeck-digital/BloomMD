# Rollout-Plan v0.8.0 (Migrationen 018–026)

Ticket: #943 (Migration 024: #861, PR #1094). Stand des Plans: 16.12.2026, geprüft gegen `main` `1939c9cf`;
Migration 024 ergänzt am 19.12.2026 (Abschnitt 10), geprüft gegen `main` `07d791a`.

**Freigabe Max steht aus.** Dieser Plan führt nichts aus. Das Wartungsfenster für Migration 024 ist freigegeben (Abschnitt 10). Ohne Freigabe in `FREIGABEN.md` startet kein Schritt an der
Produktion.

## Aktueller Stand und Restplan (24.12.2026)

**Dieser Abschnitt gilt. Weicht er von den Abschnitten 1–10 ab, gilt er.** Die Abschnitte 1–10 beschreiben den Weg von
`v0.7.0` (018–023) und den Rollout von 024. Sie bleiben als Nachweis und für Befehle und Verfahren stehen.
Dieser Plan führt nichts aus. **Die Freigabe von Max für v0.8.0 steht aus.**

### Stand

| Ort | Stand | Beleg |
| --- | --- | --- |
| Produktion | `0.8.0-develop.71` (`156c7d6`), `ready` | `GET /api/version` und `/api/health/ready`, 24.12. |
| Schema Produktion | 018–024 angewendet (21.12.) | Ticket #861 |
| Testsystem | `0.8.0-develop.76` (`b9d1857`) | Ticket #1176 |
| Letztes Stable-Release | `v0.7.0` | Tags |

Release-Kandidat ist `b9d1857`. Der wirkliche Release-Commit wird bei der Freigabe festgelegt.

### Offene Migrationen

| Nr. | Was sie ändert | Sperre und Risiko |
| --- | --- | --- |
| 025 | Neue Tabelle `bloom_node_comments` mit Index (Kommentare an Knoten) | Rein additiv, kein Backfill. Kurze Sperre auf den Tabellen der Fremdschlüssel (Workspaces, Konten). |
| 026 | Neue Spalte `parent_id` mit Teil-Index (Antworten) | Rein additiv, auf der neuen Tabelle. |

Das Sperr-Risiko aus Abschnitt 4 gilt weiter: `db:migrate` führt alle Anweisungen erneut aus. Darum `lock_timeout=5000`.

### Reihenfolge

1. `GET /api/version` notieren (erwartet `156c7d6`). `db:schema-status` lesen: 018–024 `nachher`.
2. `git diff 156c7d6..<Release> -- apps/app/db apps/app/src/lib/db.ts`: an Migrationen nur 025 und 026
   (`db.ts` enthält daneben die neuen Kommentar-Funktionen).
3. Wartungsfenster: Schreibzugriffe anhalten (Abschnitt 3, Schritt 2). Offen bis nach Schritt 7.
4. Sicherung mit Restore-Probe (Verfahren aus 10.4, Name mit Datum, z. B. `bloommd-postgres-vor-v080`).
5. `db:migrate` als Job (10.5) mit dem Image des Releases.
6. 025 und 026 lesend prüfen (`db:schema-status` kennt sie noch nicht):

   ```sql
   select to_regclass('public.bloom_node_comments') is not null,
     exists(select 1 from information_schema.columns
       where table_name = 'bloom_node_comments' and column_name = 'parent_id');
   ```

   Erwartet: vorher `f`, `f`; nachher `t`, `t`.
7. App **und** Sync-Server auf dasselbe Release (Argo CD, `bloommd-cluster`).
8. Wartungsfenster beenden, Prüfliste aus Abschnitt 7.

Erst migrieren, dann ausrollen. In der Produktion legt die App das Schema **nicht** selbst an (`BLOOMMD_AUTO_MIGRATE=1` ist
dort verboten). `GET /api/health/ready` prüft 025 und 026 nicht: `ready` belegt sie nicht, dafür gilt die Abfrage in Schritt 6.

Laut Ticket #861 hat die App in `bloommd-cluster` außerdem einen Init-Container für die Migration. Dann läuft `db:migrate`
auch beim Ausrollen, bei Neustarts und beim Code-Rollback. Vor dem Rollout im Cluster-Repo prüfen, ob er vorhanden ist und
`lock_timeout` setzt (hier nicht geprüft).

### Rückweg

| Lage | Weg | Datenverlust |
| --- | --- | --- |
| Job bricht ab | Neuen Code nicht ausrollen, Ursache beheben, Job wiederholen | keiner |
| Neuer Code zeigt Fehler, Daten korrekt | **Code-Rollback auf `156c7d6`** (develop.71), App und Sync-Server. Tabelle und Spalte bleiben. | keiner; Kommentare bleiben gespeichert, der alte Stand zeigt sie nicht |
| Daten falsch oder fehlend | Restore aus Schritt 4 in eine neue Datenbank (Entscheidung Max), Verfahren aus Abschnitt 6, danach `156c7d6` statt `v0.7.0` ausrollen | alles seit der Sicherung |

Der Rückweg auf `156c7d6` ist aus der Art der Änderung abgeleitet (rein additiv), nicht durchgespielt.

### Verhalten, das sich gegenüber der Produktion ändert

- Kommentare und Antworten an Knoten einer Cloud-Map (#469).
- Public Wiki: In `BLOOMMD_WIKI_PUBLIC_AREAS` gibt nur noch `*` Seiten der obersten Ebene frei, nicht mehr `/`.
  Vor dem Rollout den gesetzten Wert prüfen.
- Alle Einträge im CHANGELOG ab `0.8.0-develop.72`.

### Offene Voraussetzungen

| Punkt | Wer |
| --- | --- |
| Durchlauf am Testsystem: Ausgangsstand `156c7d6`, Migration, Prüfliste im Browser, Live-Sync, Code-Rollback | Betrieb |
| `db:schema-status` um 025 und 026 ergänzen (oder Abfrage oben nutzen) | Dev-Team |
| Abhängigkeiten aus #943: #801, #927, #940 geschlossen; #698, #274 offen: vor dem Release erledigen oder ausnehmen | Max |

### Was Max freigeben muss (`FREIGABEN.md`)

1. Prod-Rollout von v0.8.0 einschließlich Migration 025 und 026.
2. Zeitfenster.
3. Stable-Tag und GitHub-Release v0.8.0.
4. Umgang mit #698 und #274 (erledigen oder aus dem Release ausnehmen).

## 1. Kurzfassung

| Frage | Antwort |
| --- | --- |
| Was ändert sich an der Datenbank? | Sieben Migrationen (018–024). Sie ergänzen Spalten, Tabellen, Trigger und Prüfregeln. Sie löschen keine Daten. |
| Reihenfolge | Sichern → Erweiterung `vector` anlegen → `db:migrate` → prüfen → App und Sync-Server ausrollen |
| Läuft der alte Stand auf dem neuen Schema? | Ja, lokal geprüft ([Nachweis](nachweise/t943.md)). Nicht geprüft: Browser und Live-Sync. |
| Größtes Risiko | Die Migration wartet auf eine Sperre und hält dabei alle neuen Zugriffe auf die Maps auf (Abschnitt 4). |
| Rückweg | Zuerst Code-Rollback (kein Datenverlust). Restore nur bei beschädigten Daten. |

**Ausgangsstand (Annahme):** Die Produktion läuft auf `v0.7.0` (letztes Stable-Release). Dieser Tag enthält die
Migrationen 001–017. Der wirkliche Stand der Produktion ist nicht geprüft. Vorbedingung 1 prüft ihn.

## 2. Vorbedingungen

Alle Punkte sind vor dem Rollout grün. Sonst beginnt er nicht.

1. **Stand bestätigen.** `GET /api/version` notieren. Die Abfragen aus Abschnitt 8 zeigen für jede Zeile den Wert „vorher“.
2. **Release-Commit vergleichen.** `git diff 1939c9cf..<Release> -- apps/app/db apps/app/src/lib/db.ts`. Erwartet ist nur der
   Tausch der Prüfregeln in `db.ts` in je einer Anweisung (mit diesem Plan eingeführt). Bei anderen Änderungen an
   Migrationen gilt dieser Plan nicht ungeprüft.
3. **pgvector vorhanden.** Lesend:
   `select name, default_version, installed_version from pg_available_extensions where name = 'vector';`
   Keine Zeile bedeutet: Die Datenbank kann 021 nicht ausführen.
4. **Erweiterung anlegen.** Ein Datenbank-Administrator führt in der App-Datenbank `create extension if not exists vector;`
   aus. Die Rolle der App darf das in der Regel nicht ([SEMANTISCHE-SUCHE.md](SEMANTISCHE-SUCHE.md), 2.5).
5. **Public Wiki.** Ist `BLOOMMD_WIKI_PUBLIC` in Produktion gesetzt, `BLOOMMD_WIKI_PUBLIC_AREAS` bewusst setzen. Leer
   bedeutet: Das öffentliche Wiki ist leer.
6. **Agent-Zugänge ohne Rechte-Eintrag zählen** (Abschnitt 8). Mit v0.8.0 haben sie `kein` statt `propose`: Sie lesen,
   suchen und schreiben nichts mehr. Max entscheidet: so lassen und die Betroffenen informieren, oder die Rechte danach je
   Agent setzen (`agent setup --cloud <url> --agent <name> --access propose`).
7. **Restore-Probe bestanden** (Abschnitt 5 und [Betrieb, Abschnitt 10](BETRIEB-UND-ADMINISTRATION.md)).
8. **Abhängigkeiten aus #943** geklärt. Stand 16.12.2026: #801, #927, #940 geschlossen; #698, #274 offen.
9. **Zeitfenster** mit wenig Nutzung. Der Stand `v0.7.0` (App und Sync-Server) ist für den Rückweg erneut ausrollbar.

## 3. Reihenfolge

| # | Schritt | Wer | Weiter, wenn |
| --- | --- | --- | --- |
| 1 | Vorbedingungen prüfen (Abschnitt 2) | Betrieb | alles grün |
| 2 | Schreibzugriffe anhalten: App und Sync-Server stoppen oder sperren (Wartungsfenster) | Betrieb | keine offenen Schreibzugriffe |
| 3 | Sicherung ziehen und prüfen (Abschnitt 5) | Betrieb | Restore in leere Datenbank grün |
| 4 | `create extension if not exists vector;` | DB-Administrator | Erweiterung installiert |
| 5 | Migration aus dem v0.8.0-Stand (siehe unten) | Betrieb | Exit 0 |
| 6 | Schema prüfen (Abschnitt 8) | Betrieb | jede Zeile wie „nachher“ |
| 7 | App **und** Sync-Server v0.8.0 aus demselben Stand ausrollen | Betrieb | `GET /api/health/ready` = 200 |
| 8 | Wartungsfenster beenden, Prüfliste (Abschnitt 7) | Betrieb | alles grün |

**Erst migrieren, dann den neuen Code ausrollen.** Der neue Code auf dem alten Schema startet und meldet `ready`, bricht aber
an fehlenden Spalten.

Migration:

```bash
DATABASE_URL="<App-Datenbank>?lock_timeout=5000" bun run --cwd apps/app db:migrate
```

- Enthält die URL schon Parameter, `&lock_timeout=5000` anhängen.
- Erfolg ist die Zeile `BloomMD database schema is up to date.` mit Exit 0. Der Prozess endet etwa 20 Sekunden danach.
  Ein Zeitlimit des Jobs muss deutlich darüber liegen (Vorschlag: 5 Minuten).
- Bei `canceling statement due to lock timeout`: blockierende Transaktion suchen, dann denselben Befehl wiederholen.
- **Nicht** die Dateien `apps/app/db/*.sql` von Hand ausführen. Maßgeblich ist `db:migrate`.
- **Nie** `db:verify` gegen die Produktion ausführen: Es legt Konten und Daten an und löscht sie.

## 4. Die Migrationen

`db:migrate` führt bei jedem Lauf alle Schema-Anweisungen einzeln aus, **ohne gemeinsame Transaktion**. Bricht es ab, bleiben
die fertigen Schritte bestehen. Ein zweiter Lauf holt den Rest nach.

| Nr. | Was sie ändert | Sperre und Laufzeit | Alter Stand läuft damit |
| --- | --- | --- | --- |
| 018 | Prüfregeln zweier Rechte-Tabellen erlauben zusätzlich `kein` | Exklusiv auf kleinen Tabellen, kurz. Risiko gering. | ja |
| 019 | Spalte `details` im Agent-Protokoll; Ereignisse `gate_start`, `gate_denied` | Exklusiv auf dem Protokoll. Die Prüfregel liest jede Zeile: 55 ms bei 300 000 Zeilen, wächst linear. | ja |
| 020 | Ereignis `gate_finish` | Läuft mit 019 als eine Anweisung. | ja |
| 021 | Erweiterung `vector`; Spalte `semantic_search_enabled` (aus); zwei neue Tabellen; Funktion; zwei Trigger auf den Maps | Braucht Vorbedingung 4. Keine Daten werden umgeschrieben. Die Trigger sperren Schreibzugriffe auf Maps kurz. | ja |
| 022 | Spaltenvorgabe neuer Rechte-Zeilen: `kein` statt `propose` | Nur Metadaten, kurz. Gespeicherte Zeilen bleiben. | ja |
| 023 | Spalten `failed_attempts`, `last_error_code` in der neuen Warteschlange | Neue, leere Tabelle. Risiko gering. | ja |
| 024 | Neue Tabelle `bloom_document_lineage` (Raum-Verlauf des Sync-Servers, #861) | `create table if not exists`, kein Backfill, keine bestehende Tabelle wird geändert. Sperre nur kurz auf `bloom_documents` (Fremdschlüssel). Risiko gering. | ja |

„ja“ heißt: Der Code von `v0.7.0` arbeitet mit dem Schema. Belege und Grenzen stehen im [Nachweis](nachweise/t943.md).

**Das eigentliche Sperr-Risiko** betrifft alle Läufe: Auch eine Anweisung ohne Wirkung
(`alter table … add column if not exists`) braucht eine exklusive Sperre. Hält eine lange Transaktion die Tabelle der Maps,
wartet die Migration, und **alle neuen Lesezugriffe warten hinter ihr**. Ohne `lock_timeout` unbegrenzt. Darum: Zeitfenster,
`lock_timeout`, Schritt 2.

Gemessen mit 500 Konten, 50 000 Maps, 300 000 Protokollzeilen (86 MB): Migration unter 1 Sekunde. Die Größe der Produktion
ist nicht bekannt.

Die semantische Suche bleibt nach dem Rollout **aus**. Die Trigger füllen die Warteschlange nur für eingeschaltete Workspaces.

## 5. Sicherung vor dem Lauf

Nach Schritt 2, unmittelbar vor der Migration. Sie ergänzt die reguläre Sicherung, sie ersetzt sie nicht.

```bash
# 1. Marker in der laufenden Datenbank anlegen (schreibt erfundene Prüfdaten), Kennung notieren
bun run --cwd apps/app db:restore-drill-marker seed
# 2. Sichern
pg_dump -Fc -d "<App-Datenbank>" -f bloom-vor-v0.8.0.dump
# 3. In eine neue, leere, getrennte Datenbank zurückspielen
pg_restore -d "<Restore-Datenbank>" --no-owner --role=<App-Rolle> --exit-on-error bloom-vor-v0.8.0.dump
# 4. Prüfen (DATABASE_URL zeigt auf die App-Datenbank)
RESTORE_DATABASE_URL="<Restore-Datenbank>" RESTORE_EXPECT_EVENT_ID="<Kennung>" bun run --cwd apps/app db:verify-restore
# 5. Marker in der App-Datenbank entfernen
RESTORE_DRILL_EVENT_ID="<Kennung>" bun run --cwd apps/app db:restore-drill-marker cleanup
```

- Grün heißt: Exit 0, `markerVerified`, `exportVerified`, `deletionVerified`, `agentRightsVerified` = `true`.
- **Die Skripte aus dem v0.8.0-Stand benutzen**, auch auf dem alten Schema. In `v0.7.0` scheitert
  `db:restore-drill-marker seed` an einem doppelten Adress-Schlüssel. Die Skripte ändern das Schema nicht (geprüft).
- Die Sicherungsdatei enthält alle Nutzerdaten: verschlüsselt und mit engem Zugriff ablegen, Löschdatum festlegen.
- Die Migrationen ändern weder die CMS-Datenbank noch den Learnings-Vault.

## 6. Rückweg

| Lage | Weg | Datenverlust |
| --- | --- | --- |
| Migration bricht ab (Schritt 5) | Neuen Code **nicht** ausrollen. Ursache beheben, `db:migrate` wiederholen, oder alten Stand wieder freigeben. Das Schema nicht zurückbauen. | keiner |
| v0.8.0 zeigt Fehler, Daten sind korrekt | **Code-Rollback** auf `v0.7.0` (App und Sync-Server). Das neue Schema bleibt. | keiner |
| Daten falsch oder fehlend | **Restore** (Entscheidung Max) | alles seit der Sicherung |

**Code-Rollback**

1. **Vorher alle Agent-Zugänge widerrufen.** Nach dem erneuten Rollout neu anlegen. Bis dahin keine neuen Zugänge anlegen.
2. `BLOOMMD_WIKI_PUBLIC` entfernen, falls gesetzt. Nach dem erneuten Rollout neu entscheiden.
3. App und Sync-Server auf `v0.7.0` setzen. Kein `db:migrate` nötig; ein versehentlicher Lauf ändert das Schema nicht.
4. Prüfliste (Abschnitt 7).

Neue Spalten, Tabellen und Trigger bleiben bestehen. Der alte Stand nutzt sie nicht.

**Restore**

- Verlust beginnt mit dem ersten Schreibzugriff **nach** der Sicherung. Bleibt das Wartungsfenster bis nach Schritt 6 offen,
  geht bis dahin nichts verloren. Ab Schritt 8 geht jede Änderung der Nutzer verloren.
- App **und** Sync-Server zuerst stoppen, damit keine Sitzung alten Inhalt zurückschreibt.
- Die Sicherung von vor der Migration hat das alte Schema. Nach dem Restore `v0.7.0` ausrollen (mit Schritt 2 des
  Code-Rollbacks). Soll v0.8.0 laufen, vor der Freigabe erneut `db:migrate` ausführen und Abschnitt 8 prüfen.
- In eine **neue, leere** Datenbank zurückspielen (Befehle aus Abschnitt 5), prüfen, dann die App darauf umstellen. Nicht über
  die migrierte Datenbank spielen.
- Die neue Datenbank braucht die Erweiterung `vector`, sonst scheitert Migration 021 beim erneuten `db:migrate`. Die App-Rolle
  darf sie nicht anlegen (Abschnitt 2, Punkt 4). Reihenfolge: neue Datenbank anlegen → Datenbank-Administrator führt dort
  `create extension if not exists vector;` aus → Restore → bei v0.8.0 `db:migrate` → Abschnitt 8 prüfen.
- Danach neu ausführen: Widerrufe (Tokens, Freigabelinks, Sitzungen) und Löschungen seit der Sicherung. Zahlungs- und
  Mail-Ereignisse seit der Sicherung prüfen.

**Sicherungen nach der Migration** enthalten die Erweiterung `vector`. Ein Restore mit der App-Rolle scheitert daran. So geht
es (lokal geprüft):

```bash
# DB-Administrator in der leeren Zieldatenbank: create extension vector;
pg_restore -l sicherung.dump | grep -vE 'EXTENSION - vector|EXTENSION vector' > liste.txt
pg_restore -d "<Restore-Datenbank>" --no-owner --role=<App-Rolle> --exit-on-error -L liste.txt sicherung.dump
```

## 7. Prüfliste nach dem Rollout (nur lesend)

Mit einem vorhandenen eigenen Konto. Nichts anlegen, ändern oder löschen.

| # | Prüfung | Grün, wenn |
| --- | --- | --- |
| 1 | `GET /api/health/ready` und `GET /api/version` | 200, Version v0.8.0 |
| 2 | Abfragen aus Abschnitt 8 | wie „nachher“ |
| 3 | **Anmeldung** (legt nur eine Sitzung an) | Anmeldung gelingt, Workspaces sichtbar |
| 4 | **Map öffnen** (bestehende Map, nicht bearbeiten) | Inhalt vollständig, Zahl der Maps wie vorher |
| 5 | **Sync:** dieselbe Map in zweitem Fenster oder Gerät öffnen | Status verbunden, gleicher Stand in beiden |
| 6 | **Suche** nach einem bekannten Wort | erwartete Map wird gefunden |
| 7 | **Export** der geöffneten Map | Datei lädt, Inhalt vollständig |
| 8 | Logs von App und Sync-Server | keine Fehler wie `column … does not exist`, `relation … does not exist` |

Grenze: Die lesende Prüfung belegt nicht, dass Schreiben und Synchronisieren funktionieren. Das gehört ins Testsystem.

## 8. Lesende Schema-Abfragen

```sql
select '018', bool_and(pg_get_constraintdef(oid) like '%kein%'), count(*) from pg_constraint
 where conname in ('bloom_agent_token_rights_default_access_check', 'bloom_agent_token_area_rights_access_check');
select '019', exists(select 1 from information_schema.columns
 where table_name = 'bloom_agent_token_changes' and column_name = 'details');
select '020', exists(select 1 from pg_constraint where conname = 'bloom_agent_token_changes_event_check'
 and pg_get_constraintdef(oid) like '%gate_finish%');
select '021', to_regclass('public.bloom_embedding_chunks') is not null and to_regclass('public.bloom_embedding_queue') is not null,
 (select count(*) from pg_trigger where tgname like 'bloom_documents_embedding_%');
select '022', column_default from information_schema.columns
 where table_name = 'bloom_agent_token_rights' and column_name = 'default_access';
select '023', count(*) from information_schema.columns
 where table_name = 'bloom_embedding_queue' and column_name in ('failed_attempts', 'last_error_code');
select '024', to_regclass('public.bloom_document_lineage') is not null,
 (select count(*) from information_schema.columns where table_name = 'bloom_document_lineage');
```

| Nr. | vorher (`v0.7.0`) | nachher |
| --- | --- | --- |
| 018 | `f`, 2 | `t`, 2 |
| 019 | `f` | `t` |
| 020 | `f` | `t` |
| 021 | `f`, 0 | `t`, 2 |
| 022 | `'propose'::text` | `'kein'::text` |
| 023 | 0 | 2 |
| 024 | `f`, 0 | `t`, 8 |

Agent-Zugänge ohne Rechte-Eintrag (Vorbedingung 6):

```sql
select count(*) from bloom_access_tokens t
join bloom_workspace_members m on m.user_id = t.user_id
left join bloom_agent_token_rights r on r.access_token_id = t.id and r.workspace_id = m.workspace_id
where t.agent_name is not null and t.revoked_at is null and r.access_token_id is null
  and (t.expires_at is null or t.expires_at > now())
  and (t.workspace_ids is null or cardinality(t.workspace_ids) = 0 or m.workspace_id = any(t.workspace_ids));
```

## 9. Abbruchkriterien

| Wann | Kriterium | Folge |
| --- | --- | --- |
| vor dem Lauf | pgvector fehlt oder lässt sich nicht anlegen | nicht starten |
| vor dem Lauf | Sicherung fehlt oder ihr Restore ist nicht grün | nicht starten |
| vor dem Lauf | Produktion steht nicht auf dem angenommenen Schema | nicht starten, Plan prüfen |
| Migration | dreimal `lock timeout` | verschieben, alten Stand freigeben |
| Migration | anderer Fehler, Exit ≠ 0 | neuen Code nicht ausrollen |
| nach Migration | eine Abfrage aus Abschnitt 8 weicht ab | neuen Code nicht ausrollen |
| nach Rollout | `ready` ≠ 200 über 5 Minuten, oder Anmeldung oder Map öffnen scheitert | Code-Rollback |
| nach Rollout | Fehler über fehlende Spalten oder Tabellen | Code-Rollback |
| nach Rollout | Daten fehlen oder sind falsch | Schreiben anhalten, Max entscheidet über Restore |

`ready` = 200 belegt **nicht**, dass die Migration gelaufen ist. Dafür gilt Abschnitt 8.

## 10. Rollout Migration 024 (Prod, `bloommd-prod`)

Stand 19.12.2026. Ergänzt Abschnitte 2–9 für Migration 024 (`bloom_document_lineage`, PR #1094, Ticket #861).
Wo dieser Abschnitt von den Abschnitten 3 und 5 abweicht, gilt dieser Abschnitt für Prod.

**Wartungsfenster:** So 20.12.2026, 10:00–11:00 Uhr Berlin (von Max freigegeben).

**Harte Regeln**

- Auf Prod **nie** `db:verify` ausführen: Es legt Konten und Daten an und löscht sie.
- **Nie** SQL von Hand ausführen. Erlaubt sind nur die lesenden Abfragen aus Abschnitt 8 und der reguläre Befehl `db:migrate`.
- `SYNC_MAX_MESSAGE_BYTES` bleibt in Prod bei 1 MiB (Standard). Nicht ändern.
- Keine Zugangsdaten, Personendaten oder Befunde in Tickets, Chat oder Dateien dieses Repos.

### 10.1 Was 024 ändert

- Eine neue Tabelle `bloom_document_lineage` (Fremdschlüssel auf `bloom_documents`, `on delete cascade`). Quelle: `apps/app/db/024_document_lineage.sql`.
- Rein additiv und idempotent (`create table if not exists`). Kein Backfill, keine Änderung an bestehenden Tabellen.
- Nur der Sync-Server liest und schreibt die Tabelle. Fehlt sie, öffnet er den Raum wie bisher aus dem Markdown.
- Die Prüfung beim Start der App (`verifyMarketSchema`) und `GET /api/health/ready` kennen die Tabelle **nicht**.
  `ready` = 200 belegt 024 nicht. Dafür gilt die Abfrage aus Abschnitt 8.

### 10.2 Prod-Version vor dem Lauf prüfen (nur lesend)

Prod läuft auf `f74d817`. Dieser Stand enthält den Code für 018–023, aber nicht für 024. Das Repo hat **keine Tabelle für den
Migrationsstand**: `db:migrate` führt bei jedem Lauf alle Schema-Anweisungen aus. Welche Migrationen angewendet sind, zeigt
der lesende Befehl `db:schema-status` (er führt die Abfragen aus Abschnitt 8 in einer Nur-Lese-Transaktion aus).

1. `GET /api/version` notieren (erwartet: Stand von `f74d817`).
2. Stand lesen: `bun run --cwd apps/app db:schema-status` (als Job wie in 10.5, `DATABASE_URL` aus dem Secret der App, nur lesend).
   Erwartet für 018–023: `nachher`; für 024: `vorher`. Der Befehl prüft auch die Voraussetzungen von 024: die Eindeutigkeit
   `(id, workspace_id)` auf `bloom_documents` (aus Migration 005, der Fremdschlüssel von 024 braucht sie) und die Spalte
   `deleted_at`. Steht dort `FEHLT`, beginnt die Migration nicht. Dieselben Abfragen stehen in Abschnitt 8, falls der Befehl
   nicht läuft. Ausgabe: nur Schema-Fakten, keine Daten der Tabellen, keine Zugangsdaten.
3. Ist eine der Zeilen 018–023 noch „vorher“, holt `db:migrate` sie im selben Lauf nach. Dann gelten die Vorbedingungen und
   Sperrhinweise aus den Abschnitten 2 und 4 (insbesondere pgvector für 021), und das Fenster reicht ggf. nicht: Max entscheidet.
4. Diff prüfen: `git diff f74d817..<Release> -- apps/app/db apps/app/src/lib/db.ts`. Erwartet sind 024 und der Tausch der
   Prüfregeln aus #943 in je einer Anweisung. Andere Änderungen an Migrationen: Plan gilt nicht ungeprüft.

Nur lesende Abfragen, ausgeführt über den vorhandenen Weg der Betriebsumgebung (nicht über `db:verify`, nicht über Schreib-Skripte).

### 10.3 Reihenfolge

| # | Schritt | Weiter, wenn |
| --- | --- | --- |
| 1 | Prod-Version prüfen (10.2) | Ausgangsstand wie erwartet |
| 2 | Sicherung mit Restore-Probe (10.4) | Probe grün, Probe-Cluster entfernt |
| 3 | Migration als Kubernetes-Job mit dem Image des neuen Release (10.5) | Job `Complete`, Log `BloomMD database schema is up to date.` |
| 4 | Schema prüfen: `db:schema-status --erwarte-nachher` (Abschnitt 8, Zeile 024) | Exit 0, `ERGEBNIS: 018 bis 024 sind angewendet.` |
| 5 | Code ausrollen: Argo CD, Repo `bloommd-cluster` (App **und** Sync-Server auf dasselbe Release) | `GET /api/health/ready` = 200 |
| 6 | Prüfung nach dem Rollout (10.7) | alles grün |

**Erst migrieren, dann den Code ausrollen.** Läuft der neue Sync-Server vor der Migration, fällt er auf das Markdown zurück und
speichert keinen Verlauf. Das ist kein Fehler, aber der Zweck von 024 fehlt dann.

### 10.4 Sicherung mit Restore-Probe (CNPG)

Cluster `bloommd-postgres`, Namespace `bloommd-prod`, Sicherung über das barman-cloud-Plugin. Ersetzt die `pg_dump`-Schritte aus
Abschnitt 5; die Marker-Skripte aus Abschnitt 5 bleiben. Alle Namen in `<…>` vor dem Lauf aus dem Cluster lesen
(`kubectl -n bloommd-prod get cluster,objectstore`), nicht raten.

1. **Marker anlegen** (Skripte aus dem Release-Image, als Job wie in 10.5): `bun run --cwd apps/app db:restore-drill-marker seed`.
   Kennung notieren.
2. **On-Demand-Backup** (Backup-CR, `method: plugin`), Name mit Datum, z. B. `bloommd-postgres-vor-024`:

   ```yaml
   apiVersion: postgresql.cnpg.io/v1
   kind: Backup
   metadata:
     name: bloommd-postgres-vor-024
     namespace: bloommd-prod
   spec:
     method: plugin
     cluster:
       name: bloommd-postgres
     pluginConfiguration:
       name: barman-cloud.cloudnative-pg.io
   ```

   Weiter, wenn `kubectl -n bloommd-prod get backup bloommd-postgres-vor-024` die Phase `completed` zeigt.
3. **Restore in einen neuen, getrennten Cluster** `bloommd-postgres-probe` (eigener Name, 1 Instanz, kleiner Speicher, kein
   Zugriff der App darauf). `bootstrap.recovery` mit `source: bloommd-postgres` und `externalClusters` über das Plugin
   (`barmanObjectName: <ObjectStore>`, `serverName: bloommd-postgres`), Zielzeit = Backup. Weiter, wenn der Cluster `healthy` ist.
4. **Probe:** `db:verify-restore` gegen den Probe-Cluster (`RESTORE_DATABASE_URL` aus dem Secret des Probe-Clusters,
   `RESTORE_EXPECT_EVENT_ID` = Kennung), als Job. Grün heißt: Exit 0, `markerVerified`, `exportVerified`, `deletionVerified`,
   `agentRightsVerified` = `true`.
5. **Probe-Cluster entfernen:** erst prüfen, dass der Name `bloommd-postgres-probe` lautet (nicht `bloommd-postgres`), dann
   `kubectl -n bloommd-prod delete cluster bloommd-postgres-probe`. Das Backup-Objekt und die Sicherung bleiben bis nach dem Rollout.
6. **Marker in Prod entfernen:** `RESTORE_DRILL_EVENT_ID="<Kennung>" bun run --cwd apps/app db:restore-drill-marker cleanup`.

Ist die Probe nicht grün, beginnt die Migration nicht (Abschnitt 9).

### 10.5 Migration als Kubernetes-Job

- Befehl: `bun run --cwd apps/app db:migrate` (regulärer Migrationsbefehl, Abschnitt 3). Kein anderer Weg.
- Image: das des neuen Release (Tag aus dem Release-Commit, nicht `latest`). Namespace `bloommd-prod`.
- `DATABASE_URL` mit `?lock_timeout=5000` (Abschnitt 3) aus dem vorhandenen Secret der App; Werte nie ausgeben.
- `backoffLimit: 0`, `activeDeadlineSeconds: 300`. Der Prozess endet etwa 20 Sekunden nach der Erfolgsmeldung (Abschnitt 3).
- Schreibzugriffe vorher anhalten (Abschnitt 3, Schritt 2): App und Sync-Server stoppen oder sperren.
- Erfolg: Job `Complete`, Log enthält `BloomMD database schema is up to date.`. Danach Abschnitt 8 prüfen.
- Bei `canceling statement due to lock timeout`: blockierende Transaktion suchen, Job neu starten (idempotent). Nach dreimal
  verschieben (Abschnitt 9). Den Job danach löschen (`ttlSecondsAfterFinished` oder von Hand nach Prüfung des Logs).

### 10.6 Rückweg für 024

024 ist rein additiv und idempotent (siehe `apps/app/db/024_document_lineage.sql`).

| Lage | Weg | Datenverlust |
| --- | --- | --- |
| Job bricht ab oder Lock-Timeout | Neuen Code **nicht** ausrollen. Ursache beheben, Job wiederholen. | keiner |
| Neuer Code zeigt Fehler, Daten korrekt | **Code-Rollback** auf `f74d817` (App und Sync-Server, Argo CD, Repo `bloommd-cluster`). Die Tabelle `bloom_document_lineage` **bleibt**. | keiner |
| Daten falsch oder fehlend | **Restore** aus dem Backup von 10.4 in einen neuen Cluster (Entscheidung Max), App danach umstellen | alles seit dem Backup |

- `f74d817` kennt die Tabelle nicht und nutzt sie nicht. Die leere oder gefüllte Tabelle stört den alten Stand nicht; ihr
  Fremdschlüssel löscht Verlaufszeilen mit dem Dokument mit (`on delete cascade`).
- Die Tabelle wird **nicht** von Hand entfernt (keine SQL von Hand). Sie bleibt für den nächsten Rollout.
- Ein Restore ist für 024 allein nicht nötig: Die Migration ändert keine Daten. Er gilt nur bei Schäden, die nicht von 024 stammen.
- Verlust beginnt mit dem ersten Schreibzugriff nach dem Backup. Bleibt das Wartungsfenster bis nach Schritt 4 offen, geht bis dahin nichts verloren.
- Vor dem Restore App und Sync-Server stoppen und in einen neuen Cluster spielen, nicht über den migrierten (Abschnitt 6).

### 10.7 Prüfung nach dem Rollout (nur lesend)

1. `GET /api/health/ready` = 200 und `GET /api/version` zeigt das neue Release.
2. `db:schema-status --erwarte-nachher`: Exit 0 (Zeile 024 `nachher`; entspricht Abschnitt 8: `t`, 8).
3. Prüfliste aus Abschnitt 7 (Anmeldung, Map öffnen, Sync, Suche, Export), Logs von App und Sync-Server ohne
   `relation "bloom_document_lineage" does not exist`.
4. Ergebnis in Ticket #861 festhalten, Backup-Objekt aus 10.4 nach Freigabe Max aufbewahren oder entfernen.

Abbruch und Folge: wie Abschnitt 9. Zusätzlich: Abfrage `024` weicht ab → neuen Code nicht ausrollen.

## Offen: am Testsystem noch durchzuspielen

Lokal durchgespielt wurde nur mit erfundenen Daten ([Nachweis](nachweise/t943.md)). Am Testsystem fehlt:

- [ ] ganzer Ablauf aus Abschnitt 3 mit Ausgangsstand `v0.7.0`
- [ ] Erweiterung `vector` bereitstellen und anlegen
- [ ] `lock_timeout` in der Verbindungs-URL wirkt dort (`show lock_timeout;`)
- [ ] Laufzeit bei einer Datenmenge nahe der Produktion
- [ ] Sicherung und Restore mit dem Verfahren, das die Produktion wirklich nutzt
- [ ] Prüfliste im Browser (Anmeldung, Map öffnen, Sync, Suche, Export)
- [ ] Live-Sync: Schreiben mit v0.8.0; Code-Rollback; Verhalten verbundener Clients nach einem Restore
- [ ] Zeit bis zur Wiederherstellung messen (Zielwerte: [Betrieb, Abschnitt 10](BETRIEB-UND-ADMINISTRATION.md))

## Freigabe

**Freigabe Max steht aus.** Sie braucht: Testsystem-Durchlauf grün, Entscheidung zu Vorbedingung 6, Zeitfenster.
