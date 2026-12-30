# Remote-MCP: BloomMD-Wissen für Claude, Cursor und eigene Agenten (Ticket 1301)

Die Cloud ist selbst ein MCP-Server: `<App-URL>/mcp`, Streamable HTTP, zustandslos. Es braucht keine lokale CLI.
Du bekommst genau die Werkzeuge des lokalen Wissens-MCP im Cloud-Modus (`bloommd-wiki agent mcp --cloud`), mit denselben
Rechten wie über die REST-API: Der Server setzt Rechte, Vorschläge (`propose`) und das Änderungsprotokoll durch.
Einen Vorschlag sieht der Owner unter **Freigabe**; ein Recht, das fehlt, gilt als `kein`.

Du brauchst:

- die App-URL, zum Beispiel `https://bloommd.app` (der Endpunkt ist `<App-URL>/mcp`)
- ein **Agent-Token** (Konto → „Desktop- und Agenten-Zugriff“; der Owner setzt die Rechte je Bereich, wie bei REST)
- optional die Workspace-ID im Header `X-BloomMD-Workspace-ID`; ohne Header gilt der Workspace des Tokens

Nur Agent-Tokens werden angenommen. Das Token steht nur im Header, nie in der URL.

## Einrichtung

### Claude (Claude Code)

```bash
claude mcp add --transport http bloommd https://bloommd.app/mcp \
  --header "Authorization: Bearer <Agent-Token>" \
  --header "X-BloomMD-Workspace-ID: <Workspace-ID>"
```

### Cursor

In `~/.cursor/mcp.json` (oder `.cursor/mcp.json` im Projekt) eintragen:

```json
{ "mcpServers": { "bloommd": { "url": "https://bloommd.app/mcp", "headers": { "Authorization": "Bearer <Agent-Token>", "X-BloomMD-Workspace-ID": "<Workspace-ID>" } } } }
```

### Eigene Agenten

POST mit JSON-RPC an die URL, Antwort als `application/json` (`initialize`, `tools/list`, `tools/call`).
Header: `Authorization: Bearer <Agent-Token>`, `X-BloomMD-Workspace-ID: <Workspace-ID>`, `Content-Type: application/json`.
```bash
curl -s https://bloommd.app/mcp -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Verhalten

| Antwort | Wann |
| --- | --- |
| 200 | Anfrage beantwortet (auch ein Werkzeugfehler, etwa fehlendes Schreibrecht: `isError: true`, es wird nichts geschrieben) |
| 202 | Benachrichtigung ohne Antwort (`notifications/…`) |
| 401 + `WWW-Authenticate: Bearer` | Token fehlt, ist ungültig, widerrufen oder abgelaufen |
| 403 | Kein Agent-Token, fremder Workspace im Header oder `kein` in jedem Bereich |
| 405 | GET (SSE) und DELETE (Sitzung): es gibt weder Streams noch Sitzungen |
| 429 + `Retry-After` | Mehr als 60 Anfragen pro Minute und Token |

- **Aufrufbegrenzung:** 60 Anfragen pro Minute und Token, einstellbar mit `BLOOMMD_MCP_RATE_LIMIT`.
- **Größenlimit:** Eine Werkzeugantwort über 512 KiB wird nicht ausgeliefert; es kommt ein Werkzeugfehler, der rät, enger zu
  suchen oder zu lesen (`bloommd_search` mit `area`/`tag`/`status`, einzelne Knoten mit `bloommd_get_node`).
  Einstellbar mit `BLOOMMD_MCP_MAX_RESPONSE_BYTES` (Bytes).
- **Zustandslos:** Jede Anfrage steht für sich. Eine `loop`-ID der lesenden Werkzeuge zählt deshalb nur innerhalb einer Anfrage (Batch).
- **Nur im Vault:** Werkzeuge mit `target: "vault"` lehnen ab (kein lokaler Ordner); das Ziel ist immer `cloud`.

## Betrieb (Server)

| Umgebungsvariable | Wirkung | Standard |
| --- | --- | --- |
| `BLOOMMD_MCP_RATE_LIMIT` | Anfragen pro Minute und Token | 60 |
| `BLOOMMD_MCP_MAX_RESPONSE_BYTES` | größte Werkzeugantwort in Bytes | 524288 |
| `BLOOMMD_MCP_SELF_URL` | Adresse der eigenen REST-API für die Werkzeugaufrufe | `http://127.0.0.1:$PORT`, sonst die Adresse der Anfrage |
| `BLOOMMD_MCP_STATE_DIR` | Ordner für den Zustand des Wissensdienstes (je Token und Workspace ein Unterordner) | `<tmp>/bloommd-remote-mcp` |

Rechte, Vorschläge und Protokoll liegen in der Datenbank des Servers, nicht im Zustandsordner; er darf verloren gehen.
