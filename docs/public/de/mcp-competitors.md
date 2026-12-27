# Wettbewerb über MCP und API

Ein [verbundenes Programm](mcp.md) pflegt deine Liste der Wettbewerber, vergleicht deine Website mit ihnen und macht aus Lücken Keywords oder Aufgaben. Jede Antwort stammt aus gespeicherten Daten und ist kostenlos. Geld kostet nur ein Kauf, den du bestätigst oder mit einem Budget erlaubst.

## So fragst du

- „Wer liegt vor uns und bei welchen Themen?“
- „Für welche Keywords ranken unsere Wettbewerber und wir nicht? Mach aus den besten fünf Aufgaben.“
- „Wer verlinkt zwei unserer Wettbewerber, aber nicht uns?“

## Werkzeuge

| Werkzeug              | Was es tut                                                                                                                                                                                                                                                                                                            | Recht   |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `competitors_get`     | `list` zeigt bestätigte, vorgeschlagene oder ausgeblendete Wettbewerber, `one` einen einzelnen. `overview` im Ganzen, `topics` nach Thema, `keywords` nebeneinander, `history` nach Monat, `duel` für zwei Domains. `gaps`: Keywords, für die sie ranken und du nicht, `link_gaps`: Domains, die dich nicht verlinken | `read`  |
| `competitors_save`    | `add` fügt hinzu, `change` ändert, `set` ändert mehrere, `remove` entfernt. `gap_keywords` speichert Lücken als Keywords, macht Aufgaben daraus oder blendet sie aus. `gap_links` markiert verlinkende Domains als wichtig oder ignoriert. `gap_link_tasks` legt je fehlender Domain eine Aufgabe an                  | `write` |
| `competitors_preview` | Zeigt, was frische Zahlen, Keyword-Lücken und Link-Lücken kosten. Kauft nichts                                                                                                                                                                                                                                        | `buy`   |

Aufgaben gehören zum Action Center, deshalb braucht ein Programm auch dort das Schreibrecht. Dasselbe Keyword und dieselbe Domain ergeben nie eine zweite Aufgabe.

Vergleiche nutzen die bestätigten Wettbewerber. Ein Vorschlag zählt erst mit, wenn ihn jemand bestätigt.

`counts` in `list` zählt alle Wettbewerber je Status, `page.total` nur die des gewählten Status. `overlap` und `visibility` sind Anteile von 0 bis 1: an den Keywords, für die du rankst, und an den Klicks, die überall Platz 1 brächte. In `duel` nennt `before` die Plätze vor dem Wechsel der Führung, und `asOf` ist der Tag der neuesten Messung.

In `keywords`, `duel` und `gaps` nennt `volumeMeasured`, wer das Suchvolumen wann gemessen hat, wie bei den [Rankings](mcp-rankings.md).

Kennzahlen in `gaps` gehören zur gekauften Liste und ihrem Tag. Nennt `research_metrics` für denselben Begriff andere, gelten diese.

## Fehlende Daten

`unknown` nennt Wettbewerber ohne gespeicherte Daten für den Vergleich. Sie liegen weder vorn noch hinten. Gemessene Positionen stammen aus dem [Rank Tracking](rankings.md), Traffic und Links sind Schätzungen.

Gekaufte Listen erreichen ein Programm nur, wenn die Vereinbarung mit dem Datenlieferanten es einschließt. Sonst antwortet es mit `not_shared`.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                             | Inhalt                                                                         |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `GET` und `POST /competitors`, `GET`, `PATCH` und `DELETE /competitors/{domain}` | Auflisten, hinzufügen, ansehen, ändern und entfernen                           |
| `POST /competitors/bulk`                                                         | Mehrere bestätigen, ausblenden oder entfernen                                  |
| `GET /competitors/overview`, `/competitors/topics`, `/competitors/keywords`      | Nebeneinander im Ganzen, nach Thema, nach Keyword                              |
| `GET /competitors/history`, `/competitors/{domain}/duel`                         | Monate, zwei Domains im Detail                                                 |
| `GET /keyword-gaps`, `POST /keyword-gaps/bulk`                                   | Fehlende Keywords, speichern oder Aufgaben anlegen                             |
| `GET /link-gaps`, `POST /link-gaps/bulk`                                         | Fehlende verlinkende Domains, bewerten                                         |
| `POST /link-gaps/tasks`                                                          | Aufgaben für fehlende verlinkende Domains                                      |
| `POST /competitors/previews`                                                     | Preis für Zahlen und Lücken                                                    |
| `GET /competitors/export`                                                        | Zahlen, Monate, Lücken, Themen, Positionen je Keyword oder ein Duell als Datei |
