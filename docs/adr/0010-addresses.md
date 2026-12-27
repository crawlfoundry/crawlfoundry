# Addresses · Adressen

Status: Accepted

## English

### Context

The app uses hash addresses such as `#/audit?site=<uuid>&report=<uuid>&ansicht=links`. Members of a team can share them, and a foreign or unknown target is denied in PostgreSQL. They do not show the organization or workspace, they expose UUIDs, they cannot address a single customer report and they offer no public report link. The server serves the app only at `/`. Bundled assets are sent with `no-store` and without compression. Agencies need readable, shareable and permanent addresses, and the owner wants one scheme for cloud, self-hosting and later custom domains.

### Decision

1. **Real paths.** Browser history replaces hash history. The server returns the app shell for every `GET` outside `/api`, `/assets`, `/mcp`, `/oauth`, `/.well-known`, `/health` and `/api/website-analytics`, without a database call. `/api/*` keeps answering JSON.
2. **Scheme.** `/o/<org>/w/<workspace>/<area>/<view>/<object>`. `w` means workspace. A workspace has one website today, and the scheme must not rely on that. Organization pages omit `/w/`. Personal and installation pages (`/`, `/jobs`, `/jobs/schedules`, `/new`, `/account`, `/admin`, `/invite`, `/oauth/consent`) omit `/o/`. A self-hosted installation with one organization uses the same scheme and `/` redirects to it.
3. **English path words.** The language follows the account and never appears in the path.
4. **Identifiers.** Organization slug from the name: `[a-z0-9-]`, 3–40 characters, starts with a letter, no leading, trailing or double hyphen, unique per installation, not a reserved word. Workspace slug from the domain of its website: lowercase, punycode, without `www.`, dots become hyphens, 1–100 characters, unique per organization, suffix `-2` on collision. Runs are numbered per workspace, jobs per organization, schedules, reports, packages, documents and campaigns per owning scope, assigned in the same transaction as the object. Rules use their code. Pages use their path with each segment encoded, `page/` for the home page, an encoded query in the last segment, `@host/` for another host and `~<urlId>` beyond 1,500 characters. Numbers are not secrets. Every number resolves to a UUID only after the owner scope is authorized.
5. **Path or query.** The path holds what a bookmark must reopen: organization, workspace, area, view and object, including objects shown in a modal. The query holds presentation: `period`, `device` (default mobile), `filter`, `status`, `kind`, `q`, `sort`, `dir`, `page`, `market`, `lang`, `engine` and audit lenses. A looked-up domain stands in the query, so its folder or page stays beside it as `scope` and `under`. Selection, drafts, scroll state and the back target stay out of the address. Secrets stay in the fragment.
6. **History and canonical form.** Every rename records the previous slug. An old organization slug is reserved forever. An old workspace slug stays reserved in its organization, including after a transfer. A redirect is issued only when the caller may see the target. The app replaces non-canonical addresses with `history.replaceState`. Unknown, foreign, deleted and expired targets look the same.
7. **Resolution.** Slugs come with the session and dashboard payload, run numbers with the run lists. The browser resolves them from in-memory maps without a request. Only an unknown or historical slug, or a user with more than 2,000 workspaces, triggers one authenticated, rate-limited `GET /api/v1/resolve`, cached for the session and cleared when access changes.
8. **Generated links.** Servers build links for e-mails, reports, exports and MCP only through `appUrl(organization, path)`. MCP responses also carry the UUIDs. The browser builds addresses only through `apps/web/src/paths.ts`, which owns the route table, `toPath`, `fromPath` and the translation of old hash addresses.
9. **Public report links.** `/r/<link-id>#<secret>`. The link ID has 12 random characters and serves lookup, counting and revocation. The secret has 32 random bytes in base64url, travels only in the fragment and in a POST body, and is stored as a SHA-256 digest. A small separate entry renders a frozen report release. Default expiry 90 days, optional password with rate limits, immediate revocation, several links per report, `private, no-store`, `X-Robots-Tag: noindex, nofollow`, `no-referrer`, a strict CSP and no access to the app. Disabling reports, transferring or deleting the workspace revokes every link.
10. **Custom domains later.** Paths stay identical on every domain. App code uses no absolute addresses. The exact-origin check will later read verified domains per organization, with host-only cookies and per-domain OAuth and MCP resources.
11. **Old hash addresses** are translated on start for at least two releases. Invitation and OAuth tokens move into the fragment.

### Consequences

- Migrations add slugs, slug history and counters additively with backfill before uniqueness constraints. Contracts expose slugs and numbers. APIs and MCP stay on UUIDs and the existing access helpers, so tenant isolation does not change.
- Budget: route matching plus slug and number resolution under 1 ms per navigation (measured 3.9 µs with 77 routes, 500 organizations and 40 workspaces each), zero extra requests between views, a deep link costs the same requests as `/` plus the area chunk. The shell is sent with `no-cache` and an ETag. Hashed assets are sent with `public, max-age=31536000, immutable` and compression.
- Tests before the change: complete cross-tenant HTTP coverage including `crawls`, `crawl`, `sample`, `balance` and `report-schedules`, a header contract and a permanent cross-tenant matrix. With the change: identical answers for unknown and foreign slugs, redirects only for authorized callers, no slug reuse, transfers, return paths (`//host`, `/\host`, `javascript:`, double encoding), public links, hash translation without tokens in path or query and JSON for `/api/*`.
- A guard test compares the route table in `paths.ts` with the scheme and fails on hand-built `#/` or `/o/` strings outside the address module and on UUID path segments in visible addresses.

### Implementation notes (2026-12-17)

- `address_slugs.sql` adds the slugs, `app.slug_history`, `app.address_counter` and number columns for runs, jobs, schedules, work packages and documents. Triggers assign them, so no writer changes. `public_report_links.sql` adds `app.public_report_link`.
- A page inside a run always uses `~<urlId>`. Path-encoded page addresses are left for later.
- `/tools/<tool>` stays a personal page. Workspace schedules open as `/o/<org>/schedules?site=<workspace>`.
- `GET /api/v1/resolve` also accepts `operation=<uuid>` so that a job opened from a list gets its number without a list contract change.
- A public link freezes the report body when it is created. It does not require a customer release.
- The dashboard lists websites and clients. `/o/<org>` therefore redirects to `/` and stays reserved. One client opens as `/o/<org>/clients?client=<uuid>` until clients have a number.
- The pages of the operator open as `/admin/<section>` inside the settings. `/operator`, `/betreiber` and their sections lead there.
- `settings/access` of a website lists every program and key that reaches it. The former `settings/agents` leads there and `settings/notifications` to `settings/crawler`.
- An invitation to take over a website opens as `/#handover=<code>`. The code stays in the fragment, and the app removes it from the address once it has read it.
- `/connect/<request>` is the only path that shows a UUID as an object. The request of a self-hosted installation belongs to no organization until somebody approves it, so no scope can number it. A short number could be guessed and would show the requests of others. The address is valid for 15 minutes, nobody bookmarks it, and the guard test exempts only this path.

## Deutsch

### Kontext

Die App nutzt Hash-Adressen wie `#/audit?site=<uuid>&report=<uuid>&ansicht=links`. Mitglieder eines Teams können sie teilen, ein fremdes oder unbekanntes Ziel lehnt PostgreSQL ab. Sie zeigen weder Organisation noch Workspace, enthalten UUIDs, können keinen einzelnen Kundenbericht ansprechen und bieten keinen öffentlichen Berichtslink. Der Server liefert die App nur unter `/` aus. Gebündelte Dateien gehen mit `no-store` und ohne Kompression hinaus. Agenturen brauchen lesbare, teilbare und dauerhafte Adressen. Der Inhaber will ein Schema für Cloud, Eigenbetrieb und spätere eigene Domains.

### Entscheidung

1. **Echte Pfade.** Browser-History ersetzt die Hash-History. Der Server liefert die App-Hülle für jeden `GET` außerhalb von `/api`, `/assets`, `/mcp`, `/oauth`, `/.well-known`, `/health` und `/api/website-analytics`, ohne Datenbankzugriff. `/api/*` antwortet weiter mit JSON.
2. **Schema.** `/o/<org>/w/<workspace>/<bereich>/<ansicht>/<objekt>`. `w` steht für Workspace. Ein Workspace hat heute eine Website, das Schema darf sich darauf nicht verlassen. Organisationsseiten ohne `/w/`. Persönliche und installationsweite Seiten (`/`, `/jobs`, `/jobs/schedules`, `/new`, `/account`, `/admin`, `/invite`, `/oauth/consent`) ohne `/o/`. Eine Installation im Eigenbetrieb mit einer Organisation nutzt dasselbe Schema, `/` leitet dorthin weiter.
3. **Englische Pfadwörter.** Die Sprache folgt dem Konto und steht nie im Pfad.
4. **Kennungen.** Organisations-Slug aus dem Namen: `[a-z0-9-]`, 3–40 Zeichen, beginnt mit Buchstaben, kein Bindestrich am Anfang, am Ende oder doppelt, eindeutig je Installation, kein reserviertes Wort. Workspace-Slug aus der Domain seiner Website: klein, Punycode, ohne `www.`, Punkte werden Bindestriche, 1–100 Zeichen, eindeutig je Organisation, bei Kollision Suffix `-2`. Läufe werden je Workspace nummeriert, Aufträge je Organisation, Zeitpläne, Berichte, Pakete, Dokumente und Kampagnen je Besitzbereich, vergeben in derselben Transaktion wie das Objekt. Regeln nutzen ihren Code. Seiten nutzen ihren Pfad mit kodierten Segmenten, `page/` für die Startseite, kodierter Query im letzten Segment, `@host/` für einen anderen Host und `~<urlId>` über 1 500 Zeichen. Nummern sind keine Geheimnisse. Jede Nummer wird erst nach der Prüfung des Besitzbereichs zu einer UUID.
5. **Pfad oder Query.** Der Pfad enthält, was ein Lesezeichen wieder öffnen muss: Organisation, Workspace, Bereich, Ansicht und Objekt, auch Objekte im Modal. Die Query enthält die Darstellung: `period`, `device` (Standard Mobile), `filter`, `status`, `kind`, `q`, `sort`, `dir`, `page`, `market`, `lang`, `engine` und Audit-Linsen. Eine nachgeschlagene Domain steht in der Query, deshalb bleiben ihr Ordner oder ihre Seite als `scope` und `under` daneben. Auswahl, Entwürfe, Scrollposition und Rücksprungziel gehören nicht in die Adresse. Geheimnisse stehen nur im Fragment.
6. **Historie und kanonische Form.** Jede Umbenennung speichert den alten Slug. Ein alter Organisations-Slug bleibt für immer reserviert. Ein alter Workspace-Slug bleibt in seiner Organisation reserviert, auch nach einer Übertragung. Eine Weiterleitung gibt es nur, wenn der Aufrufer das Ziel sehen darf. Die App ersetzt nicht kanonische Adressen per `history.replaceState`. Unbekannte, fremde, gelöschte und abgelaufene Ziele sehen gleich aus.
7. **Auflösung.** Slugs kommen mit Sitzung und Dashboard, Laufnummern mit den Lauflisten. Der Browser löst sie aus Maps im Speicher ohne Request auf. Nur ein unbekannter oder alter Slug oder ein Nutzer mit über 2 000 Workspaces löst einen angemeldeten, ratenbegrenzten `GET /api/v1/resolve` aus. Das Ergebnis gilt für die Sitzung und verfällt bei Rechteänderung.
8. **Erzeugte Links.** Server bauen Links für E-Mails, Berichte, Exporte und MCP nur über `appUrl(organisation, pfad)`. MCP-Antworten enthalten zusätzlich die UUIDs. Der Browser baut Adressen nur über `apps/web/src/paths.ts`. Dort liegen Routentabelle, `toPath`, `fromPath` und die Übersetzung alter Hash-Adressen.
9. **Öffentliche Berichtslinks.** `/r/<link-id>#<secret>`. Die Link-ID hat 12 zufällige Zeichen und dient zum Auffinden, Zählen und Widerrufen. Das Geheimnis hat 32 zufällige Bytes in Base64url, steht nur im Fragment und im POST-Body und wird als SHA-256-Hash gespeichert. Ein kleiner eigener Einstieg zeigt einen eingefrorenen Berichtsstand. Ablauf standardmäßig nach 90 Tagen, optionales Passwort mit Ratenlimit, sofortiger Widerruf, mehrere Links je Bericht, `private, no-store`, `X-Robots-Tag: noindex, nofollow`, `no-referrer`, strenge CSP und kein Zugang zur App. Abschalten der Berichte, Übertragung oder Löschung des Workspace entzieht alle Links.
10. **Eigene Domains später.** Pfade bleiben auf jeder Domain gleich. App-Code nutzt keine absoluten Adressen. Die Prüfung der Origin liest später verifizierte Domains je Organisation, mit Cookies nur für den Host und OAuth- und MCP-Ressourcen je Domain.
11. **Alte Hash-Adressen** werden beim Start mindestens zwei Releases lang übersetzt. Einladungs- und OAuth-Token wandern ins Fragment.

### Folgen

- Migrationen ergänzen Slugs, Slug-Historie und Zähler additiv mit Backfill vor eindeutigen Constraints. Verträge liefern Slugs und Nummern. API und MCP bleiben bei UUIDs und den bestehenden Zugriffshelfern, die Mandantentrennung ändert sich nicht.
- Budget: Routenabgleich plus Auflösung von Slugs und Nummern unter 1 ms je Navigation (gemessen 3,9 µs mit 77 Routen, 500 Organisationen und je 40 Workspaces), kein zusätzlicher Request zwischen Ansichten, ein Deep Link kostet dieselben Requests wie `/` plus den Chunk des Bereichs. Die Hülle geht mit `no-cache` und ETag hinaus, gehashte Dateien mit `public, max-age=31536000, immutable` und Kompression.
- Tests vor dem Umbau: vollständige HTTP-Abdeckung für fremden Zugriff einschließlich `crawls`, `crawl`, `sample`, `balance` und `report-schedules`, ein Header-Vertrag und eine dauerhafte Matrix für fremden Zugriff. Mit dem Umbau: gleiche Antworten für unbekannte und fremde Slugs, Weiterleitung nur für Berechtigte, keine Wiederverwendung von Slugs, Übertragungen, Rücksprungpfade (`//host`, `/\host`, `javascript:`, doppelte Kodierung), öffentliche Links, Übersetzung der Hash-Adressen ohne Token in Pfad oder Query und JSON für `/api/*`.
- Ein Wächtertest vergleicht die Routentabelle in `paths.ts` mit dem Schema und schlägt bei handgebauten `#/`- oder `/o/`-Zeichenketten außerhalb des Adressbausteins sowie bei UUID-Segmenten in sichtbaren Adressen fehl.

### Umsetzungshinweise (17.12.2026)

- `address_slugs.sql` ergänzt die Slugs, `app.slug_history`, `app.address_counter` und Nummernspalten für Läufe, Aufträge, Zeitpläne, Arbeitspakete und Dokumente. Trigger vergeben sie, kein Schreiber ändert sich. `public_report_links.sql` ergänzt `app.public_report_link`.
- Eine Seite innerhalb eines Laufs nutzt immer `~<urlId>`. Seitenadressen aus dem kodierten Pfad folgen später.
- `/tools/<werkzeug>` bleibt eine persönliche Seite. Zeitpläne eines Workspace öffnen als `/o/<org>/schedules?site=<workspace>`.
- `GET /api/v1/resolve` nimmt zusätzlich `operation=<uuid>`, damit ein aus einer Liste geöffneter Auftrag seine Nummer ohne Änderung des Listenvertrags erhält.
- Ein öffentlicher Link friert den Berichtsinhalt beim Erzeugen ein. Eine Kundenfreigabe ist nicht nötig.
- Das Dashboard listet Websites und Kunden. `/o/<org>` leitet deshalb nach `/` und bleibt reserviert. Ein Kunde öffnet als `/o/<org>/clients?client=<uuid>`, bis Kunden eine Nummer haben.
- Die Seiten des Betreibers öffnen als `/admin/<section>` in den Einstellungen. `/operator`, `/betreiber` und ihre Abschnitte leiten dorthin.
- `settings/access` einer Website nennt alle Programme und Schlüssel, die sie erreichen. Das frühere `settings/agents` leitet dorthin und `settings/notifications` zu `settings/crawler`.
- Die Einladung, eine Website zu übernehmen, öffnet als `/#handover=<code>`. Der Code bleibt im Fragment, und die App entfernt ihn aus der Adresse, sobald sie ihn gelesen hat.
- `/connect/<anfrage>` ist der einzige Pfad, der eine UUID als Objekt zeigt. Die Anfrage einer selbst gehosteten Installation gehört bis zur Zustimmung zu keiner Organisation, deshalb kann kein Besitzbereich sie nummerieren. Eine kurze Nummer ließe sich erraten und würde Anfragen anderer zeigen. Die Adresse gilt 15 Minuten, niemand speichert sie als Lesezeichen, und der Wächtertest nimmt nur diesen Pfad aus.
