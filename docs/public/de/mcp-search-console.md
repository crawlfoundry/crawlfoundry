# Search Console und Google-Index über MCP und API

Ein [verbundenes Programm](mcp.md) liest deine echten Klicks und Impressionen, findet Chancen und Verluste und sagt dir, welche Seiten Google nicht aufgenommen hat.

Alles hier kostet nichts. Die Antworten kommen aus gespeicherten Berichten. Google wird nur gefragt, wenn das Programm abruft oder prüft. Die Zahlen von Bing bleiben getrennt. `bing_performance` stellt sie mit `view: compare` neben Google, siehe [Bing Webmaster Tools verbinden](bing.md).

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

## Zeiträume und Lücken

In der Übersicht kannst du weitere Zeilen für den gewählten Bericht abrufen. Tabelle, Details und Export nennen für beide Zeiträume jeweils den letzten Tag, den Google geliefert hat.

`period` zählt vom letzten Tag mit Daten zurück, denn Google liefert zwei bis drei Tage später. `known` und `days` sagen, wie viele Tage des Zeitraums vorliegen. Mit `interval` nennt eine Woche oder ein Monat mit fehlenden Tagen ein eigenes `known`, damit die kleinere Summe nicht wie ein Einbruch aussieht. Suchanfragen und Seiten gibt es für Zeiträume, die am Stück abgerufen wurden. Fehlt einer, steht unter `missing` der Grund `not_measured` und `search_sync` mit `action: google` und demselben `period` holt ihn.

Mit `compare` stellt die Antwort einen anderen Zeitraum daneben, zum Beispiel `year`. Ist für diese Tage nichts gespeichert, sind `before` und `change` `null`, und `missing` nennt `no_comparison`.

Die Ansicht `movers` listet entweder Verlierer oder Gewinner. `difference` zählt nur diese zusammen, und nur unter den Suchanfragen oder Seiten, die Google nennt. Die Veränderung der ganzen Website steht in `search_performance`.

Verbinden kann nur eine Person. `search_console_save` mit `action: connect` liefert den Link dafür.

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
