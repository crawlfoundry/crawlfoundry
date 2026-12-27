# Besucher und Verhalten über MCP und API

Ein [verbundenes Programm](mcp.md) liest deine Besucherzahlen, Besuche aus KI-Diensten, Abschlüsse, Web Vitals und das Verhalten auf einzelnen Seiten.

Bei Google Analytics kann dir `visitors` in `summary` für einen genau passenden gespeicherten Zeitraum sowie in `breakdown` und `events` den Hinweis `subjectToThresholding` liefern. Bei `true` galt für mindestens einen Teil des Berichts eine Datenschutzschwelle. Einzelne Zahlen können fehlen. Ohne Angabe ist das unbekannt.

Alles hier kostet nichts. Es gibt nur Summen, nie einzelne Besuche oder Personen.

## So fragst du

- „Woher kamen letzten Monat meine Besucher und was hat sich geändert?“
- „Wie viele Besuche bringt mir ChatGPT und auf welche Seiten?“
- „Auf welchen Seiten klicken Besucher vergeblich?“
- „Welcher Kanal bringt Woche für Woche die meisten Ziele je 100 Besuche?“
- „Zähl die Newsletter-Anmeldung als Ziel und nenn sie Newsletter.“

## Werkzeuge

| Werkzeug                    | Was es tut                                                                                                                                                                                                                                                       | Recht    |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `visitors`                  | Summen, Kanäle, Seiten, Länder, Ereignisse, KI-Dienste, Ziele, Abschlüsse, Umsatz, Suche auf der Website, Web Vitals und die verbundene Quelle. `live` zeigt, wer gerade auf der Website ist, `behavior`, wie weit Besucher kommen und wo Klicks ins Leere gehen | `read`   |
| `visitors_sync`             | Holt neue Werte, prüft den Zählcode oder misst Web Vitals einer Seite                                                                                                                                                                                            | `run`    |
| `visitor_source_save`       | Link zum Verbinden, Property, täglicher Abruf und was als Ziel zählt                                                                                                                                                                                             | `write`  |
| `visitor_source_disconnect` | Trennt die Quelle und löscht die gespeicherten Berichte                                                                                                                                                                                                          | `delete` |

Nicht jede Quelle misst alles. Abschlüsse, Umsatz und die Suche auf der Website kennt nur Google Analytics, das Verhalten nur der eigene Zähler. Was fehlt, steht unter `missing` mit dem Grund `not_delivered`. `next` sagt dort, was die Quelle stattdessen kennt. Die Ansicht `ai` listet bis zu 50 Seiten, `withoutPage` zählt die übrigen Besuche. Besucher mehrerer Tage lassen sich nicht zusammenzählen. Deshalb gibt es sie nur für Zeiträume, die `visitors_sync` am Stück geholt hat. Mit `interval` sagt eine Woche oder ein Monat mit fehlenden Tagen in `known`, wie viele Tage zählen. Die kleinere Summe ist dann kein Einbruch.

## Ziele

Fehlt ein Ereignis in einer vollen Liste des Vergleichszeitraums, bleibt der frühere Wert unbekannt. In der Besucheransicht siehst du dafür einen Strich. Gespeicherte Besucherzahlen zeigen den Stand beim Abruf. Bei Ländern und Geräten erscheint ein unbekannter Anteil ab einem Prozent.

Ein Ziel ist ein Ereignis, das dir wichtig ist. Von selbst zählen Käufe und die Ereignisse, die du in Google Analytics als Schlüsselereignis markiert hast. Mit `visitor_source_save` und der Aktion `goals` zählst du weitere Ereignisse mit, nimmst eines heraus oder gibst ihm einen verständlichen Namen. In Google Analytics ändert sich dadurch nichts, und Google muss dafür kein weiteres Recht geben.

Die Ansicht `goals` von `visitors` liefert Ziele, Käufe, Umsatz und Besuche je Tag oder Woche, jeweils mit denselben Tagen einen Zeitraum davor, dazu den Weg vom Kanal zur Einstiegsseite. Mit `from` und `to` gilt alles für einen Abschnitt, mit `channel` für einen Kanal. `goal_pages` listet die Einstiegsseiten, `goal_events` die Ereignisse. Nach einer neuen Auswahl steht `outdated` auf `true`, bis `visitors_sync` den Zeitraum neu gelesen hat.

Google Analytics zählt nichts bei Besuchern, die nicht einwilligen. Alle Zahlen sind deshalb Mindestwerte. Es zählt jedes Mal, wenn ein Ereignis eintritt, auch wenn Google es nur einmal je Besuch zählt.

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
