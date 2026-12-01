# Markdown ohne Knoten-ID-Kommentare / Markdown without node-ID comments

Umsetzung zu [#559](https://github.com/moellenbeck-digital/BloomMD/issues/559).
Entscheidung des Owners: **Nur IDs entfernen, Zusatzdaten behalten.**

## Deutsch

Überschriften benötigen keine automatisch eingefügten `<!-- bloommd:id=… -->`-Kommentare.
Neue Speicherungen schreiben keine solchen Kommentare; ältere Dateien bleiben lesbar und werden
erst beim nächsten tatsächlichen Speichern umgestellt. Codebeispiele und fremde Kommentare werden
von der Obsidian-Entfernung nicht angefasst. Frontmatter (einschließlich Dokument-ID), Knotentypen,
Querverbindungen und Layout bleiben bestehen. Diese Änderung erzeugt keine Begleitdateien.

Intern braucht die Anwendung weiterhin IDs für Auswahl, Undo und Zusammenarbeit. Der Parser
leitet sie aus Text und Struktur ab. Während einer Sitzung bleiben sie bei eindeutig zuordenbaren
Änderungen erhalten. Ein eigener erfolgreicher Schreibvorgang liefert dafür einen sicheren Bezug;
bei externen Änderungen genügt die Reihenfolge der Überschriften ausdrücklich nicht.

Bewusst angelegte Verbindungen speichern statt einer Knoten-ID eine Textadresse mit Titel,
übergeordneten Titeln und gegebenenfalls einem Fingerabdruck des Inhalts. Ein eindeutiger
unveränderter Inhalt kann eine umbenannte Überschrift wiedererkennen. Sind mehrere Ziele möglich
oder fehlt das Ziel, bleibt die Adresse ungelöst erhalten und wird im Verbindungsbereich angezeigt.
Es wird kein Ersatzknoten geraten. Alte nicht auflösbare IDs bleiben ebenfalls erhalten.

Grenzen: Gleichzeitiges externes Umbenennen und Umschreiben, identische Überschriften sowie
dateiübergreifende Verweise auf alte IDs lassen sich nicht zuverlässig zuordnen. Auch Ansicht und
Lernfortschritt, die bereits an IDs hängen, können nach erneutem Öffnen ihre Zuordnung verlieren.
Das bedeutet nicht, dass die gespeicherten Fortschrittsdaten gelöscht werden.

Interne RPC- und Cloud-Snapshots behalten ihre IDs über `serializeForTransport`; echte Dateien und
Markdown-Exporte verwenden `serializeToMarkdown`. Das verhindert einen Identitätswechsel mitten
in einer laufenden Zusammenarbeit. Nach einem Neustart einer dateibasierten Sync-Instanz können
alte Offline-Daten trotzdem eine andere Identitätsgeneration haben. In diesem Fall stoppt der
Server das automatische Zusammenführen und der Client fordert zum Exportieren der Offline-Kopie
vor dem Neuladen auf. Beide Stände bleiben unverändert. Ein automatisches Zusammenführen beliebig
extern bearbeiteter Versionen ist damit ausdrücklich nicht garantiert.

## English

Headings no longer need automatically inserted `<!-- bloommd:id=… -->` comments. New saves omit
them; legacy files remain readable and migrate on their next actual save, never merely by opening
them. Obsidian's removal leaves code examples and unrelated comments intact. Frontmatter (including
the document ID), node types, explicit connections and layout stay. No new sidecar files are created.

Selection, undo and collaboration still use internal IDs. The parser derives them from text and
structure. Unambiguous edits retain session identity; a successful own write proves the mapping,
while heading position alone never establishes identity after an external edit.

Explicit connections store a text address containing the title, ancestor titles and optionally a
content fingerprint. Unique unchanged content can identify a renamed heading. Missing or ambiguous
targets remain unresolved and visible in the connections area; they are never assigned to a guessed
replacement. Unresolved legacy IDs are preserved too.

Simultaneous external renames and content changes, identical headings and cross-file links to old
IDs may break the assignment. Existing view or learning state keyed by IDs can also lose its
assignment after reopening; this does not delete the saved learning data.

Internal RPC/cloud snapshots keep IDs through `serializeForTransport`; real files and Markdown
exports use `serializeToMarkdown`. A restarted file-backed sync instance can have a different
identity generation from an older offline client. Automatic merging then stops, with an instruction
to export the offline copy before reloading. Neither version is overwritten. Arbitrary external
edits are not guaranteed to merge automatically.
