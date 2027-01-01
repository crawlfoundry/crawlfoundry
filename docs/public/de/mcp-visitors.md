# Besucher und Verhalten über MCP und API

Ein [verbundenes Programm](mcp.md) liest deine Besucherzahlen, Besuche aus KI-Diensten, Abschlüsse, Web Vitals und das Verhalten auf einzelnen Seiten.

Bei Google Analytics kann dir `visitors` in `summary` für einen genau passenden gespeicherten Zeitraum sowie in `breakdown` und `events` den Hinweis `subjectToThresholding` liefern. Bei `true` galt für mindestens einen Teil des Berichts eine Datenschutzschwelle. Einzelne Zahlen können fehlen. Ohne Angabe ist das unbekannt.

Alles hier kostet nichts. Es gibt nur Summen, nie einzelne Besuche oder Personen.

Bei `summary` vergleichst du mit `compare: previous` den Zeitraum davor und mit `compare: year` mit dem Vorjahr. Fehlen die Werte, nennt `missing` den Grund `no_comparison`. `availableFrom` nennt den ersten gespeicherten Tag, soweit bekannt. Besuche und Aufrufe lassen sich über Tage addieren. Für einzelne Besucher brauchst du einen Bericht für den ganzen Zeitraum.

## So fragst du

- „Woher kamen letzten Monat meine Besucher und was hat sich geändert?“
- „Wie viele Besuche bringt mir ChatGPT und auf welche Seiten?“
- „Auf welchen Seiten klicken Besucher vergeblich?“
- „Welcher Kanal bringt Woche für Woche die meisten Ziele je 100 Besuche?“
- „Zähl die Newsletter-Anmeldung als Ziel und nenn sie Newsletter.“

## Werkzeuge

| Werkzeug                    | Was es tut                                                                                                                                                                                                                                 | Recht    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| `visitors`                  | Summen, Kanäle, Seiten, Länder, Ereignisse, KI-Dienste, Ziele, Abschlüsse, Umsatz, Suche auf der Website, Web Vitals und die verbundene Quelle. `live` zeigt die aktuelle Besucherzahl, `behavior` die Scrolltiefe und Klicks ohne Wirkung | `read`   |
| `visitors_sync`             | Holt neue Werte, prüft den Zählcode oder misst Web Vitals einer Seite                                                                                                                                                                      | `run`    |
| `visitor_source_save`       | Link zum Verbinden, Property, täglicher Abruf und was als Ziel zählt                                                                                                                                                                       | `write`  |
| `visitor_source_disconnect` | Trennt die Quelle und löscht die gespeicherten Berichte                                                                                                                                                                                    | `delete` |

`visitor_source_save` mit `action: connect` liefert einen Link zur Einrichtung. Bei der [Messung über Connect](connect.md#besucher-mit-connect-messen) bestätigt eine Person mit Verwaltungsrecht für die Website die externe Speicherung in der App. Die Einwilligung der Besucher regelst du separat auf der Website.

**Vor dem Trennen** solltest du benötigte Auswertungen sichern. `visitor_source_disconnect` löscht den lokalen Verlauf endgültig. Bei Connect löst der Befehl auch die Löschung der Messdaten auf dem Messserver aus. Entferne das Skript sofort von der Website. Ist Connect nicht erreichbar, kann die Messung weiterlaufen, bis der Löschauftrag dort eintrifft.

`behavior` und `behavior_page` nutzen die gespeicherten Klick- und Scrollzahlen des lokalen Zählers oder von Connect. Ein Aufruf von `live` durch ein Programm holt keine neuen Klick- und Scrollzahlen von Connect. Verwende dafür `visitors_sync` mit `action: refresh`.

Abschlüsse, Umsatz und die Suche auf der Website liefert nur Google Analytics. Was fehlt, steht unter `missing` mit dem Grund `not_delivered`. `next` sagt dort, was die Quelle stattdessen kennt. Die Ansicht `ai` listet bis zu 50 Seiten, `withoutPage` zählt die übrigen Besuche. Besucher mehrerer Tage lassen sich nicht zusammenzählen. Deshalb gibt es sie nur für Zeiträume, die `visitors_sync` am Stück geholt hat. Wenn du `interval` verwendest, prüfe bei niedrigeren Wochen- oder Monatssummen zuerst unter `known`, wie viele Tage erfasst wurden.

Ändere die Quelle mit `visitor_source_save`, `action: change` und `sourceId` (`PATCH /visitor-sources/{sourceId}`). Prüfe vor dem Speichern `target`, `account` und `dailyFetch`.

Nutze `visitors` mit `view: site_search` für Suchen auf der Website, `web_vitals` für Ladezeiten und Reaktionen oder `web_vital_pages` für Seiten je `metric`. Bei `visitors_site_read` wählst du `view: series` für `GET /visitors/series` und `view: export` für `GET /visitors/export`.

## Ziele

Fehlt ein Ereignis in einer vollen Liste des Vergleichszeitraums, bleibt der frühere Wert unbekannt. In der Besucheransicht siehst du dafür einen Strich. Gespeicherte Besucherzahlen zeigen den Stand beim Abruf. Bei Ländern und Geräten erscheint ein unbekannter Anteil ab einem Prozent.

Ein Ziel ist ein Ereignis, das dir wichtig ist. Von selbst zählen Käufe und die Ereignisse, die du in Google Analytics als Schlüsselereignis markiert hast. Mit `visitor_source_save` und der Aktion `goals` zählst du weitere Ereignisse mit, nimmst eines heraus oder gibst ihm einen verständlichen Namen. In Google Analytics ändert sich dadurch nichts, und Google muss dafür kein weiteres Recht geben.

Die Ansicht `goals` von `visitors` liefert Ziele, Käufe, Umsatz und Besuche je Tag oder Woche, jeweils mit denselben Tagen einen Zeitraum davor, dazu den Weg vom Kanal zur Einstiegsseite. Mit `from` und `to` gilt alles für einen Abschnitt, mit `channel` für einen Kanal. `goal_pages` listet die Einstiegsseiten, `goal_events` die Ereignisse. Nach einer neuen Auswahl steht `outdated` auf `true`, bis `visitors_sync` den Zeitraum neu gelesen hat.

Crawl Foundry zählt für diese Ziele jedes von Google Analytics gemeldete Ereignis (Google-Kennzahl `eventCount`). Mehrere Ereignisse im selben Besuch können also mehrfach zählen. Aus den Summen lässt sich nicht ablesen, wer eingewilligt hat.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                                        | Inhalt                                             |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `GET /visitors/summary`, `/visitors/series`                                                 | Summen und Verlauf                                 |
| `GET /visitors/breakdowns`, `/visitors/events`, `/visitors/pages/by-url`                    | Aufteilungen, Ereignisse und eine Seite            |
| `GET /visitors/ai-visits`                                                                   | Besuche aus KI-Diensten                            |
| `GET /visitors/conversions`, `/visitors/ecommerce`, `/visitors/site-searches`               | Abschlüsse, Umsatz und Suche auf der Website       |
| `GET /visitors/goals`, `/visitors/goals/pages`                                              | Ziele, ihr Verlauf und Einstiegsseiten             |
| `GET` und `PATCH /visitors/goals/events`                                                    | Ereignisse und welche davon als Ziel zählen        |
| `GET /visitors/live`                                                                        | Besucher jetzt                                     |
| `GET /web-vitals`, `/web-vitals/pages`, `POST /web-vitals/runs`                             | Web Vitals lesen und für eine Seite abrufen        |
| `GET /behavior`, `/behavior/pages/by-url`                                                   | Verhalten auf Seiten                               |
| `GET /visitor-sources`, `/visitor-sources/properties`, `POST /visitor-sources/connect-link` | Quelle, mögliche Properties und Link zum Verbinden |
| `PATCH` und `DELETE /visitor-sources/{sourceId}`                                            | Quelle ändern und trennen                          |
| `POST /visitor-sources/{sourceId}/runs`, `/visitor-sources/{sourceId}/verify`               | Werte abrufen und Zählcode prüfen                  |
| `GET /visitors/export`                                                                      | Als CSV, Excel oder JSON                           |
