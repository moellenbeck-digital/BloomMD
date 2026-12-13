# Lokale Testumgebung

Wegwerf-Umgebung mit Postgres, Sync und App in Docker. Alles hört nur auf `127.0.0.1`, freie Ports ab 33100.
Braucht Docker, Bun (`bun install` im Repo) und etwa 4 GB freien Speicher in der Docker-VM.

```bash
deploy/local/testenv.sh up       # bauen, starten, Testdaten anlegen; zeigt URL und Ports
deploy/local/testenv.sh status   # Container und URL erneut zeigen
deploy/local/testenv.sh down     # stoppen; Container, Volumes, eigene Images und Zustand entfernen
```

**URL:** `http://localhost:33100` (bei belegtem Port der nächste freie; `up` nennt ihn).
**Testzugang (nur hier gültig):** `test@bloommd.invalid` / `Wegwerf-Testzugang-1`

Testdaten: ein Konto, zwei Maps in „My Workspace“ (öffnen über den Datei-Browser, Cmd+O). Zusätzlich ein Test-Vault unter
`~/.cache/bloommd-testenv/vault` für die Agenten-Werkzeuge. App und Vault sind **nicht** verbunden:
Die Änderungsabfrage (`agent changed`) gibt es bisher nur für Vaults.

`up` zieht Basis-Images anonym (eigene Docker-Konfiguration im Zustandsordner), damit kein
Schlüsselbund-Dialog den Start blockiert.

Die App läuft als `next dev` (kein Produktions-Build). Die erste Seite braucht deshalb etwas länger.
Weniger als 4 GB frei: `up` startet nichts. Bewusst trotzdem: `TESTENV_MIN_FREE_MIB=<MiB>`.

## Durchlauftest für den Scribe

```bash
deploy/local/testenv.sh test
```

Braucht kein Docker. Legt Vault und Wiki in einem Temp-Ordner an, ändert eine Map von Hand und eine als
Agent, prüft die Änderungsabfrage und lässt den Skill `bloommd-scribe` zweimal laufen. Der Modelllauf nutzt
die lokale Claude CLI mit deren Anmeldung (verbraucht Kontingent); API-Schlüssel werden nicht weitergegeben.
Anderes Modell: `TESTENV_MODEL=…`. Ordner behalten: `TESTENV_KEEP=1`.
