# Desktop: Electrobun 2.x (Ticket #896)

Die Desktop-App wird mit Electrobun 2.0.8 gebaut (vorher 1.18.1). Für Benutzer ändert sich nichts.
Dieses Dokument hält fest, was an der Toolchain anders ist und was der Update-Pfad für installierte 1.x-Apps bedeutet.

## Toolchain

- Das npm-Paket `electrobun` 2.x enthält keine SDK-Dateien, sondern nur einen Bootstrap. Er lädt beim ersten Aufruf
  Hutch aus dem GitHub-Release derselben Version, prüft Größe und SHA-256 gegen `hutch-artifacts.json` des Releases und
  startet den Build darüber. Hutch lädt den Electrobun-Core und eine Bun-Toolchain (1.4.4) nach `~/.hutch` und projiziert
  das SDK nach `packages/desktop/.hutch/devkit` (nicht eingecheckt).
- `electrobun` steht exakt (`2.0.8`, kein `^`) in `packages/desktop/package.json`.
- **Prüfsummen:** `packages/desktop/electrobun-pins.json` hält die SHA-256 der Hutch-Archive aller sechs Plattformen
  und des Electrobun-Cores. `bun scripts/verify-hutch-pins.ts pre` vergleicht vor dem Download den Index des Releases mit den
  Pins, `post` danach den vom Bootstrap protokollierten Archivwert und den Core aus `.hutch/dependencies.lock`.
  `bun run prepare:toolchain` führt beides um `electrobun sync` aus; Typecheck, alle Builds und `dev` rufen es auf.
  Die CI cacht `~/.hutch` (Schlüssel aus der Pin-Datei) und prüft auch den Cache.
  Version erhöhen = `electrobun`-Version und alle Werte der Pin-Datei gemeinsam ändern (Core-Werte stehen im Log von
  `prepare:toolchain`, wenn der Pin fehlt).
- **Patch entfällt:** `patches/electrobun@1.18.1.patch` (`@ts-ignore` für bun:ffi-Typen in `native.ts`) ist weg. Das SDK
  liegt jetzt im Devkit, und der Typecheck von `packages/desktop` ist ohne Ersatz grün.
- **Typen und Vite:** `tsconfig.json` bildet `electrobun`, `electrobun/bun` und `electrobun/view` per `paths` auf das Devkit
  ab (das mitgelieferte `tsconfig.json` des Devkits nutzt `baseUrl`, das TypeScript 7 nicht mehr kennt), `declaration` ist
  aus, `@types/bun` ist Dev-Abhängigkeit. `vite.config.ts` nutzt `electrobunViteAliases` aus dem Devkit.
- **Build-Hooks:** Hutch importiert das Hook-Modul und ruft dessen Default-Export auf; `import.meta.main` ist dort falsch.
  `scripts/prepare-macos-bundle.ts` exportiert deshalb `runBuildHook`. Ohne das lief die Hook still ins Leere und
  `package-app` (Pacman) fehlte.
- **Unverändert:** Umgebungsvariablen der Hooks (`ELECTROBUN_*`), Build-Ordner `build/stable-<os>-<arch>`, Layout von
  `package-app` (`bin/launcher`, `bin/bun`, `Resources/main.js`), Signier-Variablen (`ELECTROBUN_DEVELOPER_ID` …).
- **Geändert:** Der macOS-Installer heißt `macos-<arch>-BloomMD.dmg` statt `stable-macos-<arch>-BloomMD.dmg`.
  `scripts/normalize-artifacts.ts` (aus `build:stable`) stellt den alten Namen her, den Download-Seite, Update-Proxy,
  Release-Workflow und `verify-*` verwenden. Update-Dateien werden nie umbenannt.
- Der native Updater von 2.x wirft, wenn er nicht konfiguriert werden kann (z. B. im root-eigenen Pacman-Verzeichnis).
  `getUrl()` und der Update-Zustand fangen das ab, damit das Hauptfenster trotzdem öffnet.

## Updater: installierte 1.x-Apps

Quelle der Aussagen: Quelltext des 1.18.1-Updaters (`Updater.ts`), Migrationsanleitung von Electrobun 2.x und die
Artefakte des CI-Laufs von #935. Stand der Update-Quelle `https://bloommd.io/_desktop-updates` am 13.12.2026:
nur `stable-macos-arm64-update.json` (Version 0.7.0, Hash `1x9dofspvlrp0`, 1.x-Format); Linux ist dort nicht veröffentlicht.
Installiert sind also höchstens macOS-arm64-Apps mit Electrobun 1.18.1 (Tag v0.7.0).

| Frage | Befund |
| --- | --- |
| Update-Host, Pfad | unverändert `release.baseUrl` = `https://bloommd.io/_desktop-updates` (HTTPS, wie 2.x verlangt) |
| Manifest | 1.18.1 liest aus `stable-macos-arm64-update.json` nur `hash` (und vergleicht ihn mit dem lokalen). 2.x schreibt dieselbe Datei mit zusätzlichen Feldern (`schemaVersion`, `identifier`, `channel`, `artifact.file`); unbekannte Felder stören den 1.x-Client nicht. Es gibt kein `*-update-v2.json` |
| Download | 1.18.1 holt `stable-macos-arm64-BloomMD.app.tar.zst` und `stable-macos-arm64-<alter Hash>.patch`. Der CI-Lauf erzeugt genau diese Namen, darunter `stable-macos-arm64-1x9dofspvlrp0.patch` — das Delta vom live liegenden 1.x-Hash (`generatePatch` bleibt aktiv, Hutch lädt den Vorgänger von der Update-Quelle) |
| Neue Datei | `stable-macos-arm64-checksum.json` (Hash, SHA-256 und Größe des Tars). Der Update-Proxy in `apps/marketing` liefert sie noch nicht aus (Muster kennen nur update.json, .patch, .tar.zst, .dmg); 1.x-Clients lesen sie nicht, 2.x-Clients fallen bei 404 auf den alten Ablauf ohne Tar-Prüfsumme zurück |
| Voraussetzungen der Brücke | `app.name` und `app.identifier` unverändert (ja), gleiche `baseUrl` (ja), Build mit `--env=stable` (ja), den ganzen `artifacts/`-Ordner ohne Umbenennen veröffentlichen, Manifest nach den Archiven |
| Nach dem Update | erster Start der 2.x-App übernimmt den physischen `stable`-State-Ordner; Nutzerdaten ziehen nicht um |

**Nicht belegt** (nur auf einem Mac mit installierter 0.7.0 prüfbar): dass der 1.18.1-Client das Delta wirklich anwendet und
die 2.x-App danach startet. Vor einer Veröffentlichung einmal manuell prüfen (Hinweis in `docs/M1-UI-QA-MATRIX.md`-Stil:
0.7.0 installieren, Testkanal mit dem Kandidaten als Update-Quelle, „Nach Updates suchen“, Neustart). Spätere Updates
innerhalb von 2.x laufen über den neuen nativen Updater; auch dieser Weg ist nur auf einem Mac prüfbar.
