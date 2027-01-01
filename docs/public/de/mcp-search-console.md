# Search Console und Google-Index über MCP und API

Ein [verbundenes Programm](mcp.md) liest deine echten Klicks und Impressionen, findet Chancen und Verluste und sagt dir, welche Seiten Google nicht aufgenommen hat.

Diese Aufrufe sind kostenlos. `index_status` mit `view: overview` zeigt die Aufnahme in den Google-Index. Für [Bing](bing.md) bietet `bing_performance` die Ansichten `compare`, `course` und `links`. Die Zahlen von Google und Bing bleiben getrennt.

## So fragst du

- „Welche Suchanfragen haben im letzten Monat Klicks verloren?“
- „Wo stehe ich knapp vor den ersten Plätzen?“
- „Welche Seiten fehlen im Google-Index und warum?“

## Werkzeuge

| Werkzeug               | Was es tut                                                                                                                                                 | Recht    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `search_performance`   | Summen mit Vergleich und Verlauf, Suchanfragen, Seiten, Paare aus beiden, Geräte, Länder, Sitemaps und die Verbindung                                      | `read`   |
| `search_opportunities` | Suchanfragen mit Luft nach oben, dazu Gewinner und Verlierer                                                                                               | `read`   |
| `index_status`         | Der Google-Index im Überblick, je Seite und im Verlauf                                                                                                     | `read`   |
| `search_sync`          | `google` holt neue Tage, auf Wunsch einen ganzen Zeitraum. `index` fragt Google sofort nach bis zu 25 Adressen. `bing` holt neue Werte von [Bing](bing.md) | `run`    |
| `search_console_save`  | Link zum Verbinden, Property, täglicher Abruf und Beobachtung des Index                                                                                    | `write`  |
| `search_disconnect`    | Trennt die Search Console (`google`) oder Bing (`bing`) und löscht die gespeicherten Werte                                                                 | `delete` |

`search_performance` zeigt Zahlen und Verlauf, `search_opportunities` ordnet Chancen nach Potenzial.

Suchanfragen stehen nur in Antworten von Verbindungen, die diesen Bereich lesen dürfen.

Klicks und Impressionen in `search_opportunities` gelten für die ganze Suchanfrage. `pageImpressions` sind die der genannten Seite allein.

Prüfe mit `search_performance` und `view: connection` den Zugang. `view: query_pages` zeigt Paare aus Suchanfrage und Seite.

- `search_console_site_read` bietet `view: series`, `index_page_by_id` mit `pageId`, `export` und `index_export`.
- `search_console_site_write` startet die Indexüberwachung mit `POST /index`.
- `search_console_site_run` aktualisiert lokale Klicks mit `POST /search/local-clicks`. Dazu brauchst du auch Leserechte für `local`.

## Google-KI-Antworten

Frage im Chat oder über MCP nach Klicks und Einblendungen in Google-KI-Antworten. Nutze dafür `search_performance` mit der Ansicht `summary`. Auch in REST findest du `searchAi` in der Übersicht und im Verlauf. Du erhältst die letzten 28 abgeschlossenen Tage, die 28 Tage davor und bis zu zehn Seiten nach Einblendungen. Beachte die Datumsangaben je Zeitraum. Mit `interval` bekommst du Tageswerte für den gewählten Zeitraum. Die Seitenliste und die Seitendetails enthalten passende Seitenwerte. Auch beim Export nach Tagen und Seiten sind die KI-Zahlen dabei.

Die Werte sind in den Gesamtzahlen enthalten. Zähle sie nie dazu. Es gibt keine KI-Position oder Aufteilung nach Suchanfrage. Google kann Seiten auslassen. Eine erfolgreiche Messung ohne Treffer zählt als null. Fehlt das Feld oder die Seite oder steht dort `unknown`, fehlt die Messung. Bei `unsupported` liefert Google die Zahlen für diese Website noch nicht. Die ersten möglichen Werte stammen vom 18. Mai 2026.

## Zeiträume und Lücken

In der Übersicht kannst du weitere Zeilen für den gewählten Bericht abrufen. Tabelle, Details und Export nennen für beide Zeiträume jeweils den letzten Tag, den Google geliefert hat.

`period` zählt vom letzten Tag mit Daten zurück, denn Google liefert zwei bis drei Tage später. `known` und `days` sagen, wie viele Tage des Zeitraums vorliegen. Mit `interval` nennt eine Woche oder ein Monat mit fehlenden Tagen ein eigenes `known`, damit die kleinere Summe nicht wie ein Einbruch aussieht. Suchanfragen und Seiten gibt es für Zeiträume, die am Stück abgerufen wurden. Fehlt einer, steht unter `missing` der Grund `not_measured` und `search_sync` mit `action: google` und demselben `period` holt ihn.

Mit `compare: previous` vergleichst du mit dem Zeitraum davor. Mit `compare: year` vergleichst du gleich viele Tage ab dem Startdatum im Vorjahr. Nur für einzelne Suchzeilen gilt die Grenze von 90 Tagen. Fehlen diese Daten, bleiben `before` und `change` leer und `missing` nennt `no_comparison`. `availableFrom` nennt den ersten gespeicherten Tag, soweit bekannt.

Die Ansicht `movers` listet entweder Verlierer oder Gewinner. `difference` zählt nur diese zusammen, und nur unter den Suchanfragen oder Seiten, die Google nennt. Die Veränderung der ganzen Website steht in `search_performance`.

Verbinden kann nur eine Person. `search_console_save` mit `action: connect` liefert den Link dafür.

Nach der Anmeldung wählst du mit `search_console_save` und `action: property` oder `PATCH /search-console` eine andere Property oder änderst den täglichen Abruf. Mit `action: index` änderst du die Indexüberwachung.

Wenn du ein `interval` wählst, liefern `search_performance` und der REST-Verlauf auch `googleUpdates` für den gewählten Zeitraum. `googleUpdateCoverage.from` nennt den Beginn der Liste und `asOf` den Stand der letzten Prüfung. Die Liste wird mit neuen Versionen gepflegt und kann Lücken haben. Für passende Einträge siehst du Name, Quelle, Beginn und Ende. Bei laufenden Updates steht `to` auf `null`, bei geschätztem Ende `approximateEnd` auf `true`. Die zeitliche Nähe allein belegt keine Ursache.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                                  | Inhalt                                     |
| ------------------------------------------------------------------------------------- | ------------------------------------------ |
| `GET /search-console/summary`, `/search-console/series`                               | Summen und Verlauf                         |
| `GET /search-console/queries`, `/search-console/pages`, `/search-console/query-pages` | Suchanfragen, Seiten und Paare             |
| `GET /search-console/breakdowns`, `/search-console/sitemaps`                          | Geräte, Länder, Darstellung und Sitemaps   |
| `GET /search-console/opportunities`, `/search-console/movers`                         | Chancen, Gewinner und Verlierer            |
| `GET`, `PATCH` und `DELETE /search-console`                                           | Verbindung lesen, ändern und trennen       |
| `GET /search-console/properties`, `POST /search-console/connect-link`                 | Mögliche Properties und Link zum Verbinden |
| `POST /search-console/runs`                                                           | Neue Werte abrufen                         |
| `GET /index`, `/index/pages`, `/index/pages/by-url`, `/index/pages/{pageId}`          | Google-Index im Überblick und je Seite     |
| `GET /index/history`                                                                  | Aufgenommene und verlorene Seiten je Tag   |
| `POST` und `PATCH /index`, `POST /index/checks`                                       | Beobachtung schalten und sofort prüfen     |
| `GET /search-console/export`, `/index/export`                                         | Als CSV, Excel oder JSON                   |
