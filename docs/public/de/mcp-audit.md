# Site Audit über MCP und API

Ein [verbundenes Programm](mcp.md) erklärt dir die Befunde des [Site Audits](site-audit.md), vergleicht zwei Läufe, startet einen neuen Crawl und zeigt zu einer Seite alles auf einmal. An deiner Website ändert es nichts.

Lesen kostet nichts. Auch Crawls sind kostenlos, außer dein Anbieter berechnet sie.

## So fragst du

- „Warum ist mein Health Score gefallen?“
- „Welche Seiten haben Klicks verloren und haben neue Fehler?“
- „Welche Seite ist zu tief verlinkt und hat trotzdem Impressionen?“

## Werkzeuge

| Werkzeug              | Was es tut                                                                                                                                                                                                            | Recht   |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `page_details`        | Alles zu einer Seite: Befunde mit Behebung, Links, Suchanfragen, Index, Besuche, Verhalten, Keywords und Rankings                                                                                                     | `read`  |
| `audit_overview`      | Health Score mit Gründen, Kennzahlen, Ladezeiten, Trends, Läufe, Fortschritt und Einstellungen. `compare`, `compare_findings`, `compare_pages` und `compare_links` zeigen, was sich zwischen zwei Läufen geändert hat | `read`  |
| `audit_findings`      | Befunde nach Schwere, die Seiten zu einer Regel und angenommene Befunde                                                                                                                                               | `read`  |
| `audit_pages`         | Seiten filtern, Ordner, strukturierte Daten und Laborwerte                                                                                                                                                            | `read`  |
| `audit_links`         | Interne Links, Ankertexte, Klicktiefe und externe Links mit Status                                                                                                                                                    | `read`  |
| `audit_preview`       | Umfang und Höchstpreis eines Crawls vor dem Start                                                                                                                                                                     | `read`  |
| `audit_start`         | Startet einen Crawl oder prüft einzelne Seiten nach. `chrome_speed` holt die Ladezeiten echter Chrome-Nutzer, `competitor_pages` liest wenige Seiten der Website und ihrer Wettbewerber                               | `run`   |
| `audit_settings_save` | Ändert Crawl-Einstellungen, Profile, Hinweise und angenommene Befunde                                                                                                                                                 | `write` |

`page_details` antwortet kurz. Mit `sections` lädt es einen Teil ausführlich nach, etwa `["links_in"]`. Suchanfragen, Besuche, Keywords und Rankings brauchen das Leserecht ihres eigenen Bereichs. Fehlt es, steht unter `missing` der Grund `no_right`. Gekaufte Werte erscheinen nur, wenn die Vereinbarung mit dem Datenlieferanten verbundene Programme einschließt, sonst steht dort `not_shared`.

`audit_overview` nennt zu jedem Befund unter `fixFirst` und `worse` bis zu drei Seiten. `audit_pages` zeigt `clicks`, `clicksBefore` und `impressions` aus 30 Tagen, wenn du sie unter `fields` nennst, und mit `minClicks` bleiben nur Seiten mit so vielen Klicks. Beides braucht die Search Console und das Recht, sie zu lesen.

Die Rechte im Bereich Audit gelten auch für die [Ladezeiten echter Chrome-Nutzer](site-audit.md#echte-ladezeiten-bei-chrome-nutzern) mit `chrome_speed`, für den [Vergleich von Seiten mit Wettbewerbern](site-audit.md#seiten-mit-wettbewerbern-vergleichen) und für [Meldungen an Suchmaschinen](index-now.md) mit `index_now`.

## Einen Crawl starten

Zuerst `audit_preview`, dann `audit_start`. Die Antwort nennt eine `runId`, mit der `audit_overview` und `view: progress` zeigt, ob der Lauf wartet, läuft oder fertig ist. Ein fertiger nennt seine `auditId`. Schick eine eigene `requestId` mit, dann startet eine wiederholte Anfrage keinen zweiten Crawl. Mit `recheck` prüfst du nach einer Korrektur nur die betroffenen Seiten. Daraus wird ein eigenes, kleines Audit.

`startIn` in der Vorschau sagt, wie es weitergeht:

- `here`: Der Crawl ist kostenlos. `audit_start` startet ihn.
- `purchase`: Der Crawl kostet bei deinem Anbieter etwas. Die Vorschau enthält Posten, Höchstpreis und eine `previewId`. `purchases_confirm` kauft und startet ihn, innerhalb [des Budgets](mcp.md#budget-und-einkäufe) oder nach deiner Freigabe. Dafür braucht die Verbindung das Recht `buy` für das Site Audit.
- `app`: Die Verbindung darf ihn nicht starten oder nicht kaufen. Du startest den Crawl in der App.

Ist `ready` gleich false, nennt `notReady` den Grund: Bei `no_address` hat die Website keine öffentliche Adresse, bei `crawler_offline` muss der Betreiber der Installation den Crawler starten.

Eine Aufgabe aus einem Befund enthält den Grund, die Belege und wann sie erledigt ist, zum Beispiel die kaputte Adresse und die Seiten, die darauf verlinken.

`audit_start` startet nie einen Crawl, der Geld kostet. Es antwortet `conflict` mit dem Grund `needs_purchase`. Ein kostenloses erstes Audit deines Anbieters startest du in der App.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`. `{auditId}` ist die ID eines Audits, seine Nummer aus der App oder `latest`.

| Pfad                                                                                                 | Inhalt                                                             |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `GET /audits`, `/audits/{auditId}`, `/audits/{auditId}/overview`                                     | Läufe, ein Lauf, Health Score mit Gründen                          |
| `GET /audits/{auditId}/statistics`, `…/performance`, `…/performance/pages`, `…/performance/devices`  | Kennzahlen und Ladezeiten                                          |
| `GET /audits/trends`                                                                                 | Entwicklung über alle Läufe                                        |
| `GET /audits/{auditId}/findings`, `…/findings/{rule}`                                                | Befunde und ihre Seiten                                            |
| `GET /audits/{auditId}/pages`, `…/pages/by-url`, `…/pages/{pageId}`                                  | Seiten, eine Seite über Adresse oder ID                            |
| `GET …/pages/{pageId}/links`, `…/resources`, `…/history`                                             | Links, Dateien und Verlauf einer Seite                             |
| `GET /audits/{auditId}/tree`, `…/structured-data`                                                    | Ordner und strukturierte Daten                                     |
| `GET /audits/{auditId}/links`, `…/links/summary`, `…/anchors`, `…/repeated`, `…/depth`, `…/external` | Links aus jedem Blickwinkel                                        |
| `GET /audits/compare`, `…/findings`, `…/pages`, `…/links`                                            | Vergleich zweier Läufe                                             |
| `POST /audits/preview`, `POST /audits/runs`                                                          | Vorschau und Start                                                 |
| `POST /audits/{auditId}/rechecks/preview`, `POST /audits/{auditId}/rechecks`                         | Vorschau und Start einer Nachprüfung                               |
| `POST /audits/imports`                                                                               | Bis zu 25 HTML-Dateien prüfen, höchstens 1 MB                      |
| `GET /audits/{runId}/progress`, `POST /audits/{runId}/cancel`                                        | Fortschritt und Abbruch                                            |
| `GET /audits/{auditId}/log`, `…/timeline`                                                            | Abgerufene Adressen und zeitlicher Ablauf                          |
| `GET` und `PATCH /audit-settings`, `/audit-alerts`                                                   | Einstellungen und Hinweise                                         |
| `GET` und `POST /audit-profiles`, `PATCH` und `DELETE /audit-profiles/{profileId}`                   | Crawl-Profile, höchstens fünf                                      |
| `GET` und `POST /audit-exceptions`, `GET`, `PATCH` und `DELETE /audit-exceptions/{exceptionId}`      | Angenommene Befunde                                                |
| `POST /audit-exceptions/{exceptionId}/restore`                                                       | Eine Ausnahme aus dem Papierkorb holen                             |
| `GET` und `POST /site-comparison`                                                                    | Neuester Vergleich von Seiten mit Wettbewerbern oder einen starten |
| `DELETE /site-comparison/{comparisonId}`, `POST /site-comparison/{comparisonId}/restore`             | Einen Vergleich in den Papierkorb legen und zurückholen            |
| `GET /audits/{auditId}/export`                                                                       | Befunde, Seiten oder Links als CSV, Excel oder JSON                |

Ohne Website stehen `GET /api/v1/audit-rules`, `/api/v1/audit-rules/{rule}` und `GET /api/v1/organizations/{organizationId}/audits`.
