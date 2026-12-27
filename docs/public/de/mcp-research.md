# Keyword-Recherche über MCP und API

Ein [verbundenes Programm](mcp.md) startet eine [Keyword-Recherche](keyword-discovery.md), liest die Funde und übernimmt gute Keywords in die Keyword-Tabelle. Es liest auch die gespeicherten Suchergebnisse. Lesen und Starten kosten nichts. Weitere Daten zu kaufen braucht ein eigenes Recht. Ergebnisseiten beliebiger Begriffe, ihr Verlauf und der Vergleich mit den ersten zehn Treffern stehen unter [Ergebnisseiten](mcp-serps.md).

Wähle bei `research_get` die Ansicht `keyword`. Unter `origins` findest du beim Wettbewerber seinen Platz (`position`) und seine öffentliche Seite (`page`). Der Platz am Keyword selbst gehört weiterhin deiner Website. In `keyword`, `keywords` und `research_metrics` kannst du auch `serpLinks` und `additionalIntents` sehen. Dafür gelten dieselben Freigaben wie für die übrigen [Keyword-Zahlen](mcp-keywords.md).

## So fragst du

- „Finde Themen rund um _Gartenhaus_ und schlag für jedes eine Seite vor.“
- „Welche Fragen stellen Leute zu Gartenhäusern, und welche davon beantworten wir noch nicht?“
- „Wer steht bei unseren zehn wichtigsten Keywords vorn, und was hat sich seit der letzten Messung geändert?“

## Werkzeuge

| Werkzeug           | Was es tut                                                                                                                                                                                                     | Recht   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `research_ideas`   | Schnelle Vorschläge, Fragen, eigene Suchanfragen mit Potenzial, bekannte Wettbewerber und Städte. Speichert nichts                                                                                             | `read`  |
| `research_start`   | Startet eine Recherche zu bis zu 20 Begriffen oder erweitert eine. Nach etwa einer Minute ist sie fertig                                                                                                       | `run`   |
| `research_get`     | Listet Recherchen und liest Keywords, Themen, Fragen, Suchen der KI-Modelle, Vergleiche und Käufe                                                                                                              | `read`  |
| `research_metrics` | Bekannte Kennzahlen zu bis zu 700 Begriffen aus gespeicherten Keywords und früheren Recherchen                                                                                                                 | `read`  |
| `research_save`    | `save` übernimmt Keywords in die Keyword-Tabelle, nach Begriff oder Filter, und braucht auch `write` für Keywords. `mark` blendet Unpassendes aus oder ordnet es eigenen Themen zu, `run` setzt Name und Notiz | `write` |
| `research_preview` | Nennt den Preis von Daten vor dem Kauf: `research` weitere Daten für eine Recherche, `serp_pages` und `serp_history` [Ergebnisseiten](mcp-serps.md), `trends` [Suchen seit 2019](mcp-evaluations.md)           | `buy`   |
| `serp_get`         | Gespeicherte Ergebnisseiten der Keywords, Veränderungen, Stabilität und die stärksten Domains                                                                                                                  | `read`  |

`research_ideas` mit `towns` findet gespeicherte Ortscodes für Suchvolumen. Für Suchergebnisse oder zum Laden der Ortsliste nutze `local_businesses` mit `places`.

Startet ein Programm innerhalb von zehn Minuten zweimal mit denselben Begriffen, ist es dieselbe Recherche. Eine Recherche mit eigenen Suchanfragen braucht auch das Leserecht für die Search Console.

## Eine Recherche ordnen

Bei Keywords ist `change` die Änderung in Prozent zum gleichen Monat des Vorjahres. Reicht die Reihe nur zwölf Monate zurück, zählt der Monat danach. Fehlen beide oder ist der Ausgangswert null, ist der Wert `null`. Sortiere mit `trend` oder `-trend` und filtere mit `trendMin` und `trendMax`. Wenn du einen Ort auswählst, gelten dessen Werte.

- **Ausblenden:** `research_save` mit `action: mark` und `hidden: true` nimmt Unpassendes aus Listen, Zahlen, Dateien und Käufen dieser Recherche. Der Filter `hidden` zeigt es wieder, und `hidden: false` holt es zurück.
- **Eigene Themen:** Neben den berechneten Themen kann eine Recherche bis zu 200 eigene haben. Sie bleiben, wenn die Recherche wächst. Ein gelöschtes Thema liegt 30 Tage im Papierkorb. Bis es zurückkommt, haben seine Keywords wieder ihr berechnetes Thema.
- **Notiz:** `note` hält fest, wofür die Recherche war. `keep` behält sie dauerhaft.

## Weitere Daten kaufen

`research_preview` mit `action: research` nennt den Preis, bevor etwas gekauft wird. Es braucht das Recht `buy`.

| `data`         | Was du bekommst                                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `metrics`      | Suchvolumen, Schwierigkeit und Klickpreis für bis zu 700 Keywords einer Recherche                                             |
| `related`      | Weitere Keywords rund um die Startbegriffe oder um ausgewählte                                                                |
| `competitor`   | Keywords, zu denen eine andere Domain rankt, mit `gap` nur die, die deiner Website fehlen                                     |
| `ai_searches`  | Wonach KI-Modelle suchen, um Fragen zu deinem Thema zu beantworten                                                            |
| `local_volume` | Suchvolumen einer Stadt für bis zu 1.000 Keywords zu einem festen Preis. `place` kommt aus `research_ideas` mit `view: towns` |

Die Vorschau zeigt den Höchstbetrag, was schon gespeichert oder unterwegs ist und ob das Budget der Verbindung reicht. Sie kauft nichts. `purchases_confirm` bestellt mit der `previewId` innerhalb von fünf Minuten. Ohne Budget wird zuerst ein Mensch gefragt. Die Ergebnisse stehen in `research_get`.

Liefert SE Ranking die Keyword-Ideen zuerst, kauft `related` dort: eine Position `second_source` in Euro und eine Bestätigung. Dürfen Programme es nicht nutzen, lehnt die Vorschau mit `not_shared` ab und nennt die fehlende Zusage. Niemand springt dafür ein. `origin` nennt in den Antworten einer Recherche, wer zuerst liefert.

Gespeicherte Keywords eines Wettbewerbers aus der Domain-Übersicht kosten nichts. Die Vorschau übernimmt sie sofort in die Recherche.

Das Suchinteresse einer Phrase über mehrere Jahre und ihre [Saison](mcp-evaluations.md#saison) brauchen keine Recherche.

## Gekaufte Daten

Kennzahlen, verwandte Keywords, Keywords von Wettbewerbern und Ergebnisseiten werden bei einem Datenlieferanten gekauft. Ein Programm sieht sie nur, wenn die Vereinbarung mit dem Lieferanten Programme einschließt. Sonst nennt `missing` den Grund `not_shared`, und Keywords, die nur ein Kauf gefunden hat, fehlen. Vorschläge, eigene Suchanfragen und die Suchen der KI-Modelle sind immer lesbar. Betreiber finden die Einstellung unter [Ausgabe gekaufter Daten](market-export.md).

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`. `{run}` ist die Nummer der Recherche.

| Pfad                                                                                          | Inhalt                                                          |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `GET /research/ideas`, `/questions`, `/starts`, `/competitors`, `/models`, `/towns`           | Bevor eine Recherche beginnt                                    |
| `GET` und `POST /research-runs`, `GET` und `PATCH /research-runs/{run}`                       | Recherchen auflisten, starten, lesen, benennen, behalten, Notiz |
| `POST /research-runs/{run}/seeds`                                                             | Begriffe ergänzen                                               |
| `GET /research-runs/{run}/keywords`, `/topics`, `/questions`, `/fanouts`                      | Was sie gefunden hat                                            |
| `PATCH /research-runs/{run}/keywords`                                                         | Keywords ausblenden, einblenden oder einem Thema geben          |
| `POST /research-runs/{run}/topics`, `PATCH` und `DELETE …/topics/{topicId}`, `POST …/restore` | Eigene Themen anlegen, umbenennen, löschen und zurückholen      |
| `GET /research-runs/{run}/compare`, `/orders`                                                 | Gegen eine ältere Recherche, Käufe der Recherche                |
| `POST /research-runs/{run}/keywords/bulk`                                                     | Keywords in die Keyword-Tabelle übernehmen                      |
| `DELETE /research-runs/{run}` und `POST …/restore`                                            | 30 Tage Papierkorb und zurück                                   |
| `GET /research-runs/{run}/export`                                                             | Keywords als CSV, Excel oder JSON                               |
| `POST /research-runs/{run}/orders/preview`                                                    | Preis weiterer Daten                                            |
| `POST /keyword-metrics/lookup`                                                                | Bekannte Kennzahlen zu Begriffen                                |
| `GET /serps`, `/serps/{keywordId}`, `/serps/changes`                                          | Ergebnisseiten und was sich darauf geändert hat                 |
| `GET /serp-history`, `/serp-competitors`                                                      | Wie stabil eine Seite ist, stärkste Domains                     |
