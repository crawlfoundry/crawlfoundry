# Domains über MCP und API

Ein [verbundenes Programm](mcp.md) liest, wofür eine Domain rankt, wie sie sich entwickelt und wo ihre Chancen liegen. Das geht für deine Website und für jede andere Domain mit gespeicherten Daten. Gelesen wird aus gespeicherten Daten, das ist kostenlos.

Traffic und sein Wert sind Schätzungen. Eine Antwort nennt den Tag ihrer Daten und jeden Teil, den sie weglässt, mit dem Grund.

## So fragst du

- „Wie steht unsere Domain da und was sollten wir zuerst tun?“
- „Warum ist unser Traffic seit September gefallen?“
- „Wofür rankt example.com in den Top 10? Speichere die zehn besten Keywords in der Liste Ideen.“

## Werkzeuge

| Werkzeug           | Was es tut                                                                                                                                                                                                                                                                                                                                                               | Recht   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| `domains_get`      | `summary` für den Einstieg, `overview` für Zahlen mit Veränderung, `opportunities` für Chancen, `rankings` nach Position, `market` für Themen und Suchabsicht, `history` nach Monat, `status` für fehlende oder veraltete Daten. `pages` listet die stärksten Seiten, `rivals` die Domains mit denselben Keywords, `second_source` die Zahlen des zweiten Datenanbieters | `read`  |
| `domains_keywords` | `list` mit Filtern für Position, Volumen, Bewegung und Seite, `page` für eine Seite, `history` für ein Keyword                                                                                                                                                                                                                                                           | `read`  |
| `domains_history`  | `trends` als Zeitreihe, `changes` zwischen zwei Tagen, `timeline` mit früheren Abrufen, `snapshots` und `snapshot` für gespeicherte Listen                                                                                                                                                                                                                               | `read`  |
| `domains_compare`  | `figures` stellt Domains nebeneinander, `saved` listet die Domains mit Daten                                                                                                                                                                                                                                                                                             | `read`  |
| `domains_save`     | `keywords` übernimmt Keywords, einzeln benannt oder alle Treffer eines Filters. `check` speichert eine [Massenprüfung](mcp-evaluations.md) aus vorhandenen Werten                                                                                                                                                                                                        | `write` |
| `domains_preview`  | `data` zeigt, was frische Zahlen, Keywords, Verlauf, Seiten und Wettbewerber einer Domain kosten, `check` den Preis einer [Massenprüfung](mcp-evaluations.md). Kauft nichts                                                                                                                                                                                              | `buy`   |

`domains_get` mit `history` zeigt den Jahresvergleich, `domains_history` mit `changes` die Änderungen zwischen zwei Tagen.

Für Rankings fragen wir bis zu 18 volle Monate an. Die Preisvorschau berücksichtigt bereits vorhandene Monate und die Grenze des Anbieters. Kürzere Verläufe kannst du weiter lesen.

Ohne `domain` meint ein Werkzeug die Website selbst. Ohne `market` und `language` gelten Land und Sprache der Website. Gib beide an oder keines.

## Verschiedene Zahlen für dasselbe

Jede gespeicherte Liste behält die Zahlen ihres Tages. Volumen, Schwierigkeit und Absicht in `domains_keywords` können deshalb von `research_metrics` abweichen, das die neuesten gespeicherten nennt. Der Traffic einzelner Seiten stammt aus einer eigenen Liste und ergibt zusammen nicht zwingend den Traffic der Domain. `domains_compare` nimmt auch eine Domain auf, von der nur eine Keyword- oder Seitenliste gespeichert ist, und `missing` nennt die Felder, die sich damit nicht füllen lassen.

## Neue und verlorene Keywords

Ein Keyword gilt nur als neu oder verloren, wenn beide Listen vollständig sind. Das sagt `proof`. Bei `earlier_partial` oder `later_partial` ist eine davon ein Auszug, dann beweist ein fehlendes Keyword nichts.

## Gekaufte Daten

Gekaufte Listen erreichen ein Programm nur, wenn die Vereinbarung mit dem Datenlieferanten es einschließt. Sonst antwortet es mit `not_shared` und die Liste bleibt in der App sichtbar. `domains_preview` zeigt den Preis neuer Daten Position für Position. `purchases_confirm` kauft genau das innerhalb [des Budgets](mcp.md#budget-und-einkäufe) oder fragt dich. Kennzahlen für bis zu 1.000 Domains und Seiten auf einmal holt die [Massenprüfung](mcp-evaluations.md#massenprüfungen).

`second_source` zeigt, was SE Ranking über eine Domain weiß, neben deinen Hauptzahlen: Keywords und Traffic, die ersten Keywords mit Position, Suchvolumen und Seite, die Mitbewerber und die Monate. Ein Monat ohne Zahlen nennt das in `missing`. `total` zählt alle Zeilen, `skipped` die unlesbar oder doppelt gelieferten. Die beiden Anbieter zählen verschieden, addiere sie deshalb nie. Gekauft werden diese Daten nur in der App.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                                      | Inhalt                                                                    |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `GET /domains`, `/domains/compare`                                                        | Domains mit Daten, mehrere Domains nebeneinander                          |
| `GET /domains/{domain}`, darunter `/overview`, `/status`, `/opportunities`                | Einstieg, Zahlen, Stand der Daten, Chancen                                |
| `GET /domains/{domain}/rankings`, `/market`, `/history`, `/trends`, `/timeline`           | Positionen, Themen, Monate, Zeitreihen, Abrufe                            |
| `GET /domains/{domain}/keywords`, `/keywords/{phrase}`, `/pages`, `/pages/keywords`       | Keywords, ein Keyword über die Zeit, Seiten                               |
| `GET /domains/{domain}/rivals`, `/changes`                                                | Domains mit denselben Keywords, was sich geändert hat                     |
| `GET /domains/{domain}/second-source`                                                     | Zahlen des zweiten Datenanbieters                                         |
| `POST /domains/{domain}/keywords/bulk`                                                    | Keywords speichern                                                        |
| `GET /domains/{domain}/export`                                                            | Keywords, Chancen, Seiten, Wettbewerber, Monate oder Änderungen als Datei |
| `POST /domains/{domain}/previews`                                                         | Preis für frische Daten                                                   |
| `GET /domain-snapshots`, `GET` und `DELETE /domain-snapshots/{id}`, `POST …/{id}/restore` | Gespeicherte Listen, 30 Tage Papierkorb und zurück                        |
