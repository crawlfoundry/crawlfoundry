# DataForSEO · SEO data purchases · SEO-Dateneinkauf

[Deutsch](#deutsch) · [Configuration / Konfiguration](#configuration--konfiguration) · [Tariffs / Tarife](#tariffs--tarife)

## English

Crawl Foundry uses **DataForSEO** for purchased SEO data. Domain overview and competition share one Ranked Keywords snapshot. Backlinks has a separate order. Single modules in Domain overview and Backlinks use the Labs and Backlinks endpoints in the table and are saved as `domainReport` or `linkReport`. Paid keywords use Ranked Keywords with paid results and are saved as a separate `domainSnapshot`. Keyword Overview supplies metrics. Search results and ranking checks use standard Google Organic tasks. Website analytics, Search Console, imported files and local suggestions have their own sources.

### Approve the account

The simplest way is **Settings → Instance → Providers** ([Providers](providers.md)). The operator enters the API login, password, enabled areas and limits there, without a file or restart. For a self-hosted installation the file profile below stays the fallback. Local development uses only the saved setting.

1. Use the organization's authorized self-hosted API account. Verify that the customer and workspace may retain the results. Keep Cloud and Connect operator accounts separate. Do not collect customer API credentials in hosted UI, MCP calls, tickets or chat.
2. Check the [account rates](https://docs.dataforseo.com/v3/appendix/user_data/) against the table below. Supply the API login and [API password](https://docs.dataforseo.com/v3/auth/) only in a private file. The native integration fixes the HTTPS origin and paths. It never needs a proxy URL or bearer token.
3. For `corepack pnpm dev:local`, store the account under **Settings → Instance → Providers** or with `corepack pnpm providers:import`. A leftover `dataforseo.json` is no longer read. For a self-hosted installation, save the same JSON as `DIR/market-supplier.json` and enable `external` and `marketSupplier` in the [complete selection](../deploy/templates/providers.md). Use UTF-8, up to 16 KiB, mode 0600 or a private Windows ACL. Keep files outside the repository. Restart after a local change. In Docker reapply the selection and check the market service.
4. Use the actual organization, workspace and customer IDs, and a distinct UUID for the storage grant. Keep these and the API login stable during password rotation. Configure only the permitted modules. Omit unused ones. Set `keywords` to true only for authorized metrics, organic searches and scheduled rankings. Row limits are 1–1000 per new market order and act as a cap. Ranked keywords default to 500 rows, other lists to 100. `domainSnapshot.rows` also caps every domain module including paid keywords. `marketLinks.rows` caps every link module. Totals use one row. Each history month is one row. A history defaults to twelve months and is also capped by the completed months since October 2020 for domains or January 2019 for links. Modules and a chosen row count require this direct profile or the simulation. The service never fetches a second paid page automatically.

### Read the quote and receipt

Use saved results or the [licensed catalogue](market-library.md) first. Live market data requires a date range including today in UTC and a domain without www. Ranked Keywords uses national organic data in the desktop view. Backlink data is global. The selected market records the context. A verified global backlink result for the same domain and date can be reused across markets within the authorized workspace. Imports retain their original scope. The link excerpt contains at most one representative link per referring page.

Previewing a purchase reserves no money. A new quote lasts at most five minutes and expires with the tariff. Confirm only after checking the base fee, unit rate, quantity, USD estimate, available local budget and payer. The operator sets `eurPerUsd` in euros per dollar. The budget reserves the estimated total in euro cents rounded up once. The platform wallet charge is zero. The local allowance is separate from the vendor's prepaid balance. The external account pays the actual USD invoice. The provider does not accept a per-request price cap. A refresh can cost the full amount even if values are unchanged. Recheck rates before extending a tariff, increase `priceVersion` when revising it and disable a mismatched profile until the tariff is corrected. A schedule needs separate consent for the per-run maximum and the total over a finite number of runs.

The app tracks orders, receipts and reusable results separately for each module, each gap comparison domain and paid keywords. Module data never replaces a snapshot series. Schedules cover only the standard domain snapshot, weekly or monthly with 2 to 12 runs before `validUntil`. Managers can pause or end a schedule at any time. Resuming needs fresh consent. Sent requests may still be invoiced.

The worker checks the [current account tariff](https://docs.dataforseo.com/v3/appendix/user_data/) and prepaid balance immediately before dispatch. A mismatch or unavailable check stops the order before any paid request. The day's shared limit uses UTC. Keyword orders also have a rolling 24-hour risk limit based on approved maxima. A cheaper invoice can free daily budget while this second check still limits a new order.

The Google Organic [page limit](https://dataforseo.com/help-center/what-is-max-crawl-pages-and-how-does-it-work) is one page at depth 10 and ten at depth 100. A page may contain fewer organic results. The interface shows the observed depth. Repeated reads of the same accepted task can repeat the invoice amount. Count it once.

Open **All orders** after an interruption. Reuse the original order ID. The worker reconciles by tag and fetches known organic results by task ID. It never resends the paid request. Live responses from Labs and Backlinks cannot be downloaded again. If only a receipt survives, the invoice remains visible and the delivery is marked failed. An order stopped before dispatch costs zero. If dispatch is possible and a receipt is missing, the charge remains unknown and the original budget stays committed. After 24 hours it remains blocked for review. The market worker continues checking eligible late receipts hourly for up to 30 days from dispatch. It never debits a released wallet. Reconcile the original ID before changing the grant or replacing a purchase. After restore configure the authorized account separately. Do not copy credentials into backups or logs.

## Deutsch

Crawl Foundry bezieht alle eingekauften SEO-Daten von **DataForSEO**. Domain-Übersicht und Wettbewerb nutzen gemeinsam einen Stand aus Ranked Keywords. Backlinks haben einen eigenen Auftrag. Einzelne Module in Domain-Übersicht und Backlinks nutzen die Labs- und Backlinks-Endpunkte aus der Tabelle und werden als `domainReport` oder `linkReport` gespeichert. Anzeigen-Keywords stammen aus Ranked Keywords mit bezahlten Treffern und bilden einen eigenen `domainSnapshot`. Keyword Overview liefert Keyword-Kennzahlen. Suchergebnisse und Rankings kommen aus der organischen Google-Suche. Für Webanalyse, Search Console, eigene Importe und lokale Vorschläge gelten die jeweiligen eigenen Datenquellen.

### Konto freigeben

Am einfachsten geht es unter **Einstellungen → Instanz → Anbieter** ([Anbieter](providers.md)). Der Betreiber trägt dort API-Login, Passwort, freigegebene Bereiche und Limits ein, ohne Datei und ohne Neustart. Im Eigenbetrieb bleibt das Dateiprofil unten der Rückfall. Die lokale Entwicklung nutzt nur die gespeicherte Einstellung.

1. Verwende im Eigenbetrieb das autorisierte API-Konto der Organisation. Kläre vorab, ob der Kunde und der Workspace die Ergebnisse speichern dürfen. Cloud und Connect verwenden getrennte Betreiberkonten. Kundenzugänge gehören weder in die gehostete Oberfläche noch in MCP-Anfragen, Tickets oder Chats.
2. Vergleiche den [Kontotarif](https://docs.dataforseo.com/v3/appendix/user_data/) mit der Tabelle unten. Trage den API-Login und das [API-Passwort](https://docs.dataforseo.com/v3/auth/) ausschließlich in die private Datei ein. Die direkte Anbindung verwendet feste HTTPS-Adressen. Ein Proxy oder ein Bearer-Token ist dafür überflüssig.
3. Für `corepack pnpm dev:local` speicherst du das Konto unter **Einstellungen → Instanz → Anbieter** oder mit `corepack pnpm providers:import`. Eine alte `dataforseo.json` wird nicht mehr gelesen. Im Eigenbetrieb per Docker liegt dieselbe Konfiguration in `DIR/market-supplier.json`. Aktiviere `external` und `marketSupplier` in der [vollständigen Anbieterauswahl](../deploy/templates/providers.md). Verwende UTF-8, maximal 16 KiB und Modus 0600 oder private Windows-Zugriffsrechte. Halte die Datei außerhalb des Repositorys. Starte die lokale App bei Änderungen neu. Wende in Docker die Auswahl erneut an und prüfe den Dienst `market`.
4. Trage die tatsächlichen IDs der Organisation, des Workspace und des Kunden sowie eine eigene UUID für die Speicherfreigabe ein. Behalte diese IDs und den Login bei einem Passwortwechsel bei. Lass nicht freigegebene Module aus der Datei weg. `keywords` schaltet Kennzahlen, organische Suchen und Ranking-Zeitpläne frei. Pro Marktauftrag sind 1 bis 1000 Zeilen möglich. Der Wert ist eine Obergrenze. Ranked Keywords bestellen standardmäßig 500 Zeilen, andere Listen 100. `domainSnapshot.rows` begrenzt auch jedes Domain-Modul einschließlich Anzeigen-Keywords. `marketLinks.rows` begrenzt jedes Link-Modul. Gesamtwerte belegen eine Zeile. Jeder Verlaufsmonat zählt als Zeile. Ein Verlauf umfasst standardmäßig zwölf Monate und höchstens die abgeschlossenen Monate seit Oktober 2020 bei Domains oder Januar 2019 bei Links. Module und eine frei gewählte Zeilenzahl gibt es nur mit diesem direkten Profil oder in der Simulation. Weitere kostenpflichtige Seiten werden nie automatisch nachgeladen.

### Angebot und Beleg lesen

Prüfe zuerst gespeicherte Stände und den [freigegebenen Katalog](de/marktkatalog.md). Für einen aktuellen Abruf muss der heutige UTC-Tag im Zeitraum liegen. Verwende die Domain ohne www. Ranked Keywords liefert landesweite organische Daten in der Desktop-Ansicht. Backlinks beziehen sich weltweit auf die Domain. Der gewählte Markt hält den Kontext fest. Im selben berechtigten Workspace lässt sich ein bestätigter weltweiter Linkbestand für dieselbe Domain und denselben Tag auch in anderen Märkten nutzen. Bei Importen gilt der ursprüngliche Geltungsbereich. Der Ausschnitt enthält höchstens einen repräsentativen Link je verweisender Seite.

Die Vorschau reserviert kein Geld. Ein Angebot gilt bis zu fünf Minuten und endet spätestens mit dem Tarif. Prüfe Grundpreis, Stückpreis, Menge, USD-Schätzung, verfügbares lokales Budget und Zahler vor der Bestätigung. Der Betreiber legt mit `eurPerUsd` fest, wie viele Euro einem US-Dollar entsprechen. Die Reservierung rundet den Gesamtbetrag einmal auf ganze Eurocent auf. Das Plattformguthaben bleibt unberührt. Das lokale Budget und das externe Kontoguthaben sind getrennt. Das eigene API-Konto zahlt den tatsächlich belegten USD-Betrag. Der Anbieter unterstützt keine Preisobergrenze je Anfrage. Eine Aktualisierung kann auch bei unveränderten Daten den vollen Betrag kosten. Prüfe die Preise vor einer Verlängerung und erhöhe bei Änderungen `priceVersion`. Deaktiviere das Profil bei abweichenden Preisen bis zur Tarifkorrektur. Ein Zeitplan erfordert eine eigene Freigabe mit Höchstbetrag pro Lauf, Laufanzahl und Gesamtgrenze.

Jedes Modul, jede Vergleichsdomain einer Keyword-Lücke und die Anzeigen-Keywords haben einen eigenen offenen Auftrag, Beleg und kostenlose Wiederverwendung. Moduldaten ersetzen keine Messreihe. Zeitpläne gibt es nur für den Standard-Domainstand, wöchentlich oder monatlich mit 2 bis 12 Läufen vor `validUntil`. Manager können einen Zeitplan jederzeit pausieren oder beenden. Das Fortsetzen braucht eine neue Freigabe. Bereits versandte Abrufe können noch berechnet werden.

Unmittelbar vor dem Versand prüft der Worker den [aktuellen Kontotarif](https://docs.dataforseo.com/v3/appendix/user_data/) und das Anbieterguthaben. Weicht der Tarif ab, reicht das Guthaben nicht oder schlägt die Prüfung fehl, stoppt der Auftrag vor dem kostenpflichtigen Abruf. Das gemeinsame Tagesbudget richtet sich nach UTC. Bei Keywords begrenzt zusätzlich ein gleitendes 24-Stunden-Limit die Summe der freigegebenen Höchstbeträge. Ein günstigerer Beleg kann Tagesbudget freigeben, während diese zweite Grenze noch greift.

Für Google Organic gilt ein [Seitenlimit](https://dataforseo.com/help-center/what-is-max-crawl-pages-and-how-does-it-work) von einer Seite bei Tiefe 10 und zehn Seiten bei Tiefe 100. Eine Seite kann weniger organische Treffer enthalten. Dann zeigt die Oberfläche die tatsächlich gemessene Tiefe. Wiederholte Lesezugriffe auf dieselbe angenommene Aufgabe können den ursprünglichen Preis erneut anzeigen. Dieser Betrag zählt einmal.

Öffne nach einer Unterbrechung **Alle Aufträge** und prüfe die ursprüngliche Auftrags-ID. Der Worker sucht über die Versandkennung nach dem Beleg und lädt bekannte organische Ergebnisse über die Aufgaben-ID. Er wiederholt keinen bezahlten Versand. Live-Ergebnisse von Labs und Backlinks lassen sich nach Verlust der Antwort nicht erneut herunterladen. Ist nur der Beleg verfügbar, bleibt der Betrag sichtbar und die Lieferung gilt als fehlgeschlagen. Stoppt der Auftrag vor dem Versand, kostet er nichts. War ein Versand möglich und fehlt der Beleg, bleiben die Kosten offen und das Budget in voller Höhe gebunden. Nach 24 Stunden bleibt der Einkauf zur Klärung gesperrt. Der Markt-Worker prüft nachträgliche Belege stündlich bis zu 30 Tage nach Versand. Bereits freigegebenes Guthaben wird dabei nie nachbelastet. Kläre die ursprüngliche ID, bevor du die Freigabe wechselst oder einen Ersatzauftrag auslöst. Richte das Konto nach einer Wiederherstellung separat ein. Halte Zugangsdaten aus Sicherungen und Protokollen heraus.

## Configuration / Konfiguration

Fictional values only. Replace every ID, credential, date and budget. `validUntil` is an exclusive UTC Unix timestamp in milliseconds.

Fiktives Beispiel. Ersetze alle IDs, Zugangsdaten, das Datum und das Budget. Ab `validUntil` in UTC-Unix-Millisekunden sind neue Aufträge gesperrt.

```json
{
  "provider": "dataforseo",
  "organizationId": "adfb6cb7-e54b-4ff7-ab5c-c8d457b82bd2",
  "workspaceId": "0cc954fd-1368-4507-8cb1-a218357bbb96",
  "customerId": "f83fb15f-1516-4777-a2d5-83527c2556e6",
  "grantId": "c0d0a246-5166-46ef-a3dc-502ad98dbf81",
  "keepCopy": true,
  "login": "operator@example.invalid",
  "password": "replace-locally",
  "priceVersion": 1,
  "validUntil": 1798761600000,
  "dailyBudgetCents": 500,
  "eurPerUsd": "0.95",
  "keywords": true,
  "domainSnapshot": { "rows": 50 },
  "marketLinks": { "rows": 50 }
}
```

## Tariffs / Tarife

Standard USD rates checked on 2026-12-15. Standardpreise in USD, geprüft am 15.12.2026.

| API                                                                                                                                                                             | Base / Grundpreis | Unit / Einheit                                              | Example / Beispiel |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------: | ----------------------------------------------------------- | -----------------: |
| [Ranked Keywords](https://docs.dataforseo.com/v3/dataforseo_labs/google/ranked_keywords/live/) · [Labs](https://dataforseo.com/pricing/dataforseo-labs/dataforseo-google-api)   |             0.012 | 0.00012 / row, Zeile                                        |       50 × → 0.018 |
| [Backlinks](https://docs.dataforseo.com/v3/backlinks/backlinks/live/) · [Pricing](https://dataforseo.com/pricing/backlinks/backlinks)                                           |             0.024 | 0.000036 / row, Zeile                                       |      50 × → 0.0258 |
| [Keyword Overview](https://docs.dataforseo.com/v3/dataforseo_labs/google/keyword_overview/live/) · [Labs](https://dataforseo.com/pricing/dataforseo-labs/dataforseo-google-api) |             0.012 | 0.00012 / keyword                                           |      10 × → 0.0132 |
| [Google Organic](https://docs.dataforseo.com/v3/serp/google/organic/task_post/) · [Standard](https://dataforseo.com/pricing/serp/google-organic-serp-api)                       |                 0 | 0.0006 page 1, Seite 1, 0.00045 each further / jede weitere |      100 → 0.00465 |

Module rates follow the [app catalogue](../packages/core/src/providers/dataforseo-products.ts). Compare them with the account tariff before enabling modules. Modulpreise folgen dem App-Katalog. Vergleiche sie vor der Freigabe mit dem Kontotarif.

| Module / Modul                                                              | Endpoint                                                                      | Base / Grundpreis | Unit / Einheit          | Example / Beispiel       |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------: | ----------------------- | ------------------------ |
| Totals / Gesamtwerte                                                        | Labs Domain Rank Overview                                                     |             0.012 | 0.00012 / row, Zeile    | 1 → 0.01212              |
| Monthly history / Monatsverlauf                                             | Labs Historical Rank Overview                                                 |              0.12 | 0.0012 / month, Monat   | 12 → 0.1344 · 60 → 0.192 |
| Top pages, competitors, gap, paid / Top-Seiten, Wettbewerb, Lücke, Anzeigen | Labs Relevant Pages, Competitors Domain, Domain Intersection, Ranked Keywords |             0.012 | 0.00012 / row, Zeile    | 50 → 0.018               |
| Link totals / Linkprofil gesamt                                             | Backlinks Summary                                                             |             0.024 | 0.000036 / row, Zeile   | 1 → 0.024036             |
| Link history / Linkverlauf                                                  | Backlinks Timeseries Summary                                                  |             0.024 | 0.000036 / month, Monat | 12 → 0.024432            |
| Anchors, referrers, link targets / Anker, Verweise, Linkziele               | Backlinks Anchors, Referring Domains, Domain Pages                            |             0.024 | 0.000036 / row, Zeile   | 50 → 0.0258              |

No Clickstream add-on, search operators or extra paid parameters. Keine kostenpflichtigen Zusätze wie Clickstream oder Suchoperatoren. See [account funding](https://dataforseo.com/pricing), [task history](https://dataforseo.com/help-center/export-dataforseo-tasks-with-id-list-endpoint) and [retention](https://dataforseo.com/help-center/how-long-do-you-keep-results).

[Architecture decision / Architekturentscheidung](adr/0005-seo-purchases.md)

## Existing gateway / Bisheriges Gateway

The following custom gateway format is retained for existing installations and synthetic deployments. DataForSEO credentials belong only in the native profile above.

Das folgende eigene Gateway-Format bleibt für bestehende Installationen und Simulationen erhalten. Verwende Zugangsdaten von DataForSEO ausschließlich im direkten Profil oben.

## market-supplier.json

```json
{
  "organizationId": "adfb6cb7-e54b-4ff7-ab5c-c8d457b82bd2",
  "workspaceId": "0cc954fd-1368-4507-8cb1-a218357bbb96",
  "customerId": "f83fb15f-1516-4777-a2d5-83527c2556e6",
  "grantId": "c0d0a246-5166-46ef-a3dc-502ad98dbf81",
  "keepCopy": true,
  "origin": "https://market.example",
  "bearer": "REPLACE_WITH_RANDOM_PRIVATE_TOKEN",
  "simulated": false,
  "priceVersion": 4,
  "validUntil": 1893456000000,
  "dailyBudgetCents": 500,
  "domainSnapshot": { "maximumCents": 75, "rows": 200 },
  "marketLinks": { "maximumCents": 52, "rows": 100 }
}
```

## HTTPS · JSON

Use the order UUID from the JSON field `id` as `Idempotency-Key`. Keep that UUID for every attempt of the same order.

Verwende die Auftrags-UUID aus dem JSON-Feld `id` als `Idempotency-Key`. Behalte diese UUID für jeden Versuch desselben Auftrags bei.

```http
POST /v1/market/orders HTTP/1.1
Authorization: Bearer <secret>
Idempotency-Key: <order UUID>
Content-Type: application/json

{
  "id": "063994fc-a22f-4e31-b012-cbc41827cc77",
  "kind": "domainSnapshot",
  "domain": "shop.example",
  "market": { "engine": "google", "market": "AT", "language": "de", "device": "mobile", "location": "Wien" },
  "from": "2025-03-01",
  "to": "2025-03-31",
  "keepCopy": true,
  "priceVersion": 4,
  "maximumCents": 75,
  "rows": 200
}
```

```http
GET /v1/market/orders/063994fc-a22f-4e31-b012-cbc41827cc77 HTTP/1.1
Authorization: Bearer <secret>
```

### HTTP 2xx · [DomainSnapshot](../packages/contracts/src/market-snapshots.ts) / [MarketLinks](../packages/contracts/src/documents.ts)

Return one strict JSON object. The snapshot must match the requested module, domain, market and inclusive dates through today UTC. Omit `delivery`. Keep the saved snapshot within 2 MiB. Declare partial coverage. Use whole EUR cents within the approved maximum.

Liefere ein einzelnes JSON-Objekt ohne Zusatzfelder. Modul, Domain, Markt und Zeitraum einschließlich der Grenztage bis heute (UTC) müssen passen. Lasse `delivery` weg. Der gespeicherte Stand darf höchstens 2 MiB umfassen. Kennzeichne Teildaten und berechne ganze Eurocent innerhalb der bestätigten Obergrenze.

```json
{ "id": "063994fc-a22f-4e31-b012-cbc41827cc77", "state": "pending" }
```

```json
{ "id": "063994fc-a22f-4e31-b012-cbc41827cc77", "state": "failed", "chargedCents": 0 }
```

```json
{
  "id": "063994fc-a22f-4e31-b012-cbc41827cc77",
  "state": "complete",
  "chargedCents": 57,
  "priceVersion": 4,
  "keepCopy": true,
  "body": {
    "kind": "domainSnapshot",
    "domain": "shop.example",
    "market": {
      "engine": "google",
      "market": "AT",
      "language": "de",
      "device": "mobile",
      "location": "Wien"
    },
    "date": "2025-03-31",
    "origin": "snapshot",
    "source": "Example",
    "depth": 10,
    "partial": true,
    "total": 7,
    "rows": [{ "phrase": "Rosen", "organic": [{ "position": 3, "url": "https://shop.example/rosen" }] }]
  }
}
```
