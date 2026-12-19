# Rollout-Plan v0.8.0 (Migrationen 018–023)

Ticket: #943. Stand des Plans: 16.12.2026, geprüft gegen `main` `1939c9cf`.

**Freigabe Max steht aus.** Dieser Plan führt nichts aus. Ohne Freigabe in `FREIGABEN.md` startet kein Schritt an der
Produktion.

## 1. Kurzfassung

| Frage | Antwort |
| --- | --- |
| Was ändert sich an der Datenbank? | Sechs Migrationen. Sie ergänzen Spalten, Tabellen, Trigger und Prüfregeln. Sie löschen keine Daten. |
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
```

| Nr. | vorher (`v0.7.0`) | nachher |
| --- | --- | --- |
| 018 | `f`, 2 | `t`, 2 |
| 019 | `f` | `t` |
| 020 | `f` | `t` |
| 021 | `f`, 0 | `t`, 2 |
| 022 | `'propose'::text` | `'kein'::text` |
| 023 | 0 | 2 |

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
