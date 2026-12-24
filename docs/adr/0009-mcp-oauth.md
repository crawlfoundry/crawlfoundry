# ADR 0009: OAuth 2.1 for MCP Access

Status: Accepted. The consent page follows [ADR 0010](0010-addresses.md) and opens at `/oauth/consent`.

## English

### Context

Crawl Foundry already supports static durable reader keys (`cfk_*`) bound to `app.access_grant` rows (ADR 0007). While static Bearer keys work well for automated scripts and custom integrations, MCP clients such as Claude, ChatGPT, and Cursor support one-click connection through OAuth 2.1 with Protected Resource Metadata, Authorization Server Metadata, Dynamic Client Registration, and PKCE S256 so users do not have to manually copy tokens or configure headers.

### Decision

Implement OAuth 2.1 for `/mcp` alongside existing static durable reader keys without weakening PostgreSQL row-level authority enforcement or changing durable key behavior:

1. **Metadata and discovery**: Expose `/.well-known/oauth-protected-resource/mcp` (with root fallback `/.well-known/oauth-protected-resource`) and `/.well-known/oauth-authorization-server`. Unauthorized requests to `POST /mcp` return `401` with `WWW-Authenticate` pointing to the protected resource metadata endpoint while preserving the existing `Problem` JSON error contract.
2. **Dynamic Client Registration and PKCE S256**: Support RFC 7591 registration at `POST /oauth/register` for public (`none`) and confidential (`client_secret_post`, `client_secret_basic`) clients, requiring strict HTTPS or loopback/custom-scheme redirect URIs. `GET /oauth/authorize` enforces `response_type=code`, mandatory PKCE `S256`, exact `redirect_uri` matching, and resource binding to `<origin>/mcp`.
3. **Interactive consent**: Short-lived pending requests are referenced via a hash fragment (`/#/oauth/authorize?request=...`) stripped into memory on load. Only authenticated organization owners can approve a connection in the SPA, selecting the organization, target website, validity (`until revoked` or 30/90/365 days), optional `market:read`, and optional measurement features (`googleSearch`, `monitoring`, `visibility`, `content`).
4. **Short-lived access tokens and rotating refresh tokens**: Authorization codes (60s TTL, single-use) exchange at `POST /oauth/token` for resource-bound access tokens (`cfoa_*`, 900s) and rotating refresh tokens (`cfor_*`, 30d). Refresh-token or authorization-code replay immediately revokes the entire token family and underlying `app.access_grant` row in a committed transaction. All client secrets, request tickets, codes, refresh tokens, and access tokens are persisted solely as SHA-256 hashes.
5. **Unified grant model**: Every approved OAuth connection creates an `app.access_grant` row linked 1-to-1 with `app.oauth_connection`. `app.identity()` checks both static keys and OAuth tokens, enforcing live `owner` membership, matching epoch, resource indicator, expiry, and revocation. Owner revocation via `revokeReader`, trigger-based `app.invalidate_grants()` cascades (role/membership/assignment/workspace/policy changes), the 20-grant limit, `touch_reader`, and the 300 requests/min rate limit apply uniformly across refreshes, without requiring the `X-Crawl-Client` header for OAuth connections.

### Consequences

- MCP clients can connect via OAuth 2.1 with zero manual key copying or `X-Crawl-Client` header configuration.
- Existing `cfk_*` and legacy 64-hex API and MCP keys remain fully supported and unchanged.
- Any OAuth connection appears alongside static keys in the site's Access settings with `lastUsed` and immediate revocation.

---

## Deutsch

### Kontext

Crawl Foundry unterstützt bereits dauerhafte statische Leseschlüssel (`cfk_*`), die an Zeilen in `app.access_grant` gebunden sind (ADR 0007). Statische Bearer-Schlüssel eignen sich für Skripte und eigene Integrationen, doch MCP-Clients wie Claude, ChatGPT und Cursor nutzen OAuth 2.1 mit Protected Resource Metadata, Authorization Server Metadata, Dynamic Client Registration und PKCE S256 für eine Verbindung mit einem Klick ohne manuelles Kopieren von Tokens oder Headern.

### Entscheidung

OAuth 2.1 wird für `/mcp` zusätzlich zu den bestehenden dauerhaften Leseschlüsseln umgesetzt, ohne die PostgreSQL-Rechteprüfung abzuschwächen oder bestehende Schlüssel zu verändern:

1. **Metadaten und Discovery**: Bereitstellung von `/.well-known/oauth-protected-resource/mcp` (mit Fallback `/.well-known/oauth-protected-resource`) sowie `/.well-known/oauth-authorization-server`. Unautorisierte Aufrufe von `POST /mcp` liefern `401` samt `WWW-Authenticate`-Verweis auf die Ressourcen-Metadaten bei unverändertem `Problem`-JSON-Format.
2. **Dynamische Client-Registrierung und PKCE S256**: `POST /oauth/register` unterstützt RFC 7591 für öffentliche (`none`) und vertrauliche (`client_secret_post`, `client_secret_basic`) Clients mit strenger Prüfung der Redirect-URIs (HTTPS, Loopback-HTTP oder zulässige App-Schemas). `GET /oauth/authorize` erzwingt `response_type=code`, PKCE `S256`, exakten Abgleich der `redirect_uri` sowie Ressourcenbindung auf `<origin>/mcp`.
3. **Zustimmungsseite in der App**: Kurzlebige Anfragetickets werden über ein URL-Fragment (`/#/oauth/authorize?request=...`) in den Arbeitsspeicher übernommen. Nur authentifizierte Organisations-Eigentümer können eine Verbindung freigeben und wählen dabei Organisation, Website, Gültigkeit, optional `market:read` sowie optionale Messbereiche.
4. **Kurzlebige Access-Tokens und rotierende Refresh-Tokens**: Einmalige Autorisierungscodes (60 s) werden unter `POST /oauth/token` gegen ressourcengebundene Access-Tokens (`cfoa_*`, 900 s) und rotierende Refresh-Tokens (`cfor_*`, 30 Tage) getauscht. Eine Wiederverwendung eines bereits eingelösten Refresh-Tokens oder Autorisierungscodes widerruft sofort die gesamte Token-Kette inklusive `app.access_grant` und wird festgeschrieben. Alle Geheimnisse, Codes und Tokens werden ausschließlich als SHA-256-Hash gespeichert.
5. **Einheitliches Berechtigungsmodell**: Jede OAuth-Verbindung besitzt eine Zeile in `app.access_grant`, verknüpft mit `app.oauth_connection`. `app.identity()` prüft sowohl statische Schlüssel als auch OAuth-Tokens inklusive aktiver `owner`-Mitgliedschaft, Epoche, Ressource, Ablauf und Widerruf. Sofortiger Widerruf, Kaskadenwiderruf über `app.invalidate_grants()` bei Rollen-, Mitgliedschafts-, Zuweisungs-, Website- oder Richtlinienänderungen, das 20-Verbindungen-Limit, `touch_reader` und die Ratenbegrenzung von 300 Anfragen/Minute gelten einheitlich über Token-Erneuerungen hinweg, ohne dass `X-Crawl-Client` erforderlich ist.

### Folgen

- MCP-Clients verbinden sich per OAuth 2.1 ohne Schlüssel-Kopie oder `X-Crawl-Client`-Header.
- Vorhandene `cfk_*`- und ältere 64-Hex-Schlüssel arbeiten unverändert weiter.
- OAuth-Verbindungen erscheinen gemeinsam mit statischen Schlüsseln in der Verbindungsliste unter `Zugriff` mit letzter Nutzung und Widerruf.
