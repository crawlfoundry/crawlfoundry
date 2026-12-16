# MCP-Clients per OAuth 2.1 oder Leseschlüssel verbinden

Crawl Foundry stellt den schreibgeschützten MCP-Endpunkt unter `<deine-origin>/mcp` bereit. Kompatible MCP-Clients lassen sich entweder interaktiv per **OAuth 2.1** ohne Kopieren von Schlüsseln oder klassisch mit einem **statischen Leseschlüssel** verbinden.

## Variante 1: Mit einem Klick per OAuth 2.1 verbinden (Empfohlen)

Clients nach der MCP-Autorisierungsspezifikation (z. B. Claude, ChatGPT und Cursor) erkennen die OAuth-Konfiguration automatisch über `/mcp`.

1. Kopiere unter **Einstellungen -> Zugriff** die **MCP-Serveradresse (OAuth 2.1)** (`https://<dein-host>/mcp`).
2. Hinterlege die URL im MCP-Client ohne eigene Header.
3. Der Client liest die Metadaten unter `/.well-known/oauth-protected-resource/mcp` und `/.well-known/oauth-authorization-server`, registriert sich automatisch über `/oauth/register` und öffnet die Zustimmungsseite in Crawl Foundry.
4. Melde dich mit einem Eigentümer-Konto an, wähle **Organisation**, **Website**, **Gültigkeit** sowie optionale Freigaben (`market:read` und Messwerte) und bestätige mit **Verbindung erlauben**.
5. Der Header `X-Crawl-Client` ist für OAuth-Verbindungen nicht erforderlich.

### Sicherheitsmerkmale

- Authorization-Code-Verfahren mit verpflichtendem PKCE `S256` und exakter Prüfung der `redirect_uri`.
- Tokens sind fest an die Ressource `<deine-origin>/mcp` gebunden und werden bei fremden Ressourcen oder Endpunkten abgewiesen.
- Access-Tokens gelten 15 Minuten (`900` Sekunden) und werden im Hintergrund über rotierende Refresh-Tokens (`cfor_*`) erneuert.
- Wird ein bereits eingelöstes Refresh-Token erneut verwendet, sperrt der Server sofort die gesamte Token-Kette samt Verbindung.
- Ein Widerruf in **Einstellungen -> Zugriff** sowie der Entzug von Rolle oder Mitgliedschaft beenden jeden Zugriff unmittelbar.

## Variante 2: Statischer Leseschlüssel

Für Skripte oder Clients ohne OAuth-Unterstützung:

1. Wähle unter **Einstellungen -> Zugriff** die Schnittstelle **MCP · Streamable HTTP**, vergib einen exakten **Client-Namen** (`[A-Za-z0-9._-]+`), lege Berechtigungen und Gültigkeit fest und erstelle den Schlüssel.
2. Konfiguriere den Client mit:
   - URL: `<deine-origin>/mcp`
   - Header `Authorization: Bearer <cfk_...>`
   - Header `X-Crawl-Client: <Client-Name>` (muss bei `initialize` zu `clientInfo.name` passen)
