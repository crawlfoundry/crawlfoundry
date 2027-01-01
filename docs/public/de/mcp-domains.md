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

`domains_get` mit `history` zeigt alle Kalendermonate, die dein Zeitraum berührt. Bei täglichen Linkzahlen und Änderungen zählen der erste und letzte Tag mit. Der Jahresvergleich bleibt davon unabhängig. `domains_history` mit `changes` zeigt die Änderungen zwischen zwei Tagen.

Für Rankings fragen wir bis zu 18 volle Monate an. Die Preisvorschau berücksichtigt bereits vorhandene Monate und die Grenze des Anbieters. Kürzere Verläufe kannst du weiter lesen.

Ohne `domain` meint ein Werkzeug die Website selbst. Ohne `market` und `language` gelten Land und Sprache der Website. Gib beide an oder keines.

Durchsuche den kostenlosen Bestand mit `domains_site_read`, `view: library` und `selection` (`POST /domains/library/search`). Speichere einen Treffer mit `domains_site_write` und `action: take_market` oder `POST /domains/library`. Sende dieselbe `selection`, die gewählte `reference`, `maximumCents: 0` und `confirmed: true`.

## Letzte Domains und Vorschläge

Mit `domains_compare` und `view: "recent"` oder `GET /domains/recent` siehst du die letzten 20 Domains, die die Person hinter der Verbindung auf dieser Website geöffnet hat. Mit `view: "modules"` oder `GET /domains/modules` übergibst du bis zu 20 Namen in `domains`. Beide zeigen Datum und Aktualität der gespeicherten Teile. Besuche und die letzten zwölf verfügbaren Monatswerte stammen aus gespeicherten Profilen. Den Preis für eine Domain siehst du mit Kaufrecht über `domains_preview` oder `POST /domains/{domain}/previews`. Dabei kaufst du nichts.

## Verschiedene Zahlen für dasselbe

Jede gespeicherte Liste behält die Zahlen ihres Tages. Volumen, Schwierigkeit und Absicht in `domains_keywords` können deshalb von `research_metrics` abweichen, das die neuesten gespeicherten nennt. Der Traffic einzelner Seiten stammt aus einer eigenen Liste und ergibt zusammen nicht zwingend den Traffic der Domain. `domains_compare` nimmt auch eine Domain auf, von der nur eine Keyword- oder Seitenliste gespeichert ist, und `missing` nennt die Felder, die sich damit nicht füllen lassen.

## Neue und verlorene Keywords

Für den kostenlosen Vergleich nutzt du `domains_keywords` mit `view=list` und `state=lost`. Für Anzeigen wählst du `kind=paid`. Gib bei `domains_preview` mit `action=data` oder bei `POST /domains/{domain}/previews` ausdrücklich `paid_keywords` oder `lost_keywords` in `parts` an. Sonst bleiben beide aus. Die gekaufte Verlustliste liest du über `domains_history` mit `snapshots` und danach `snapshot`. Jede Zeile enthält `phrase`, `position` und `url`. Unbekannte Positionen und Adressen bleiben `null`. Fragst du über Connect nur `lost_keywords` an, erhältst du `not_configured` (409). Bei einer gemischten Vorschau nennt `unsuited.part` die ausgelassene Liste und `unsuited.reason` den Grund `not_configured`. Nur die übrigen Teile zählen für Preis und Kauf.

Ein Keyword gilt nur als neu oder verloren, wenn beide Listen vollständig sind und Quelle, Markt, Tiefe und Sortierung übereinstimmen. Fehlt eine passende frühere Liste, steht in `proof` der Wert `no_earlier`. Bei `earlier_partial` oder `later_partial` ist eine davon ein Auszug, dann beweist ein fehlendes Keyword nichts.

## Gekaufte Daten

Gekaufte Listen erreichen ein Programm nur, wenn die Vereinbarung mit dem Datenlieferanten es einschließt. Sonst antwortet es mit `not_shared` und die Liste bleibt in der App sichtbar. `domains_preview` zeigt den Preis neuer Daten Position für Position. `purchases_confirm` kauft genau das innerhalb [des Budgets](mcp.md#budget-und-einkäufe) oder fragt dich. Kennzahlen für bis zu 1.000 Domains und Seiten auf einmal holt die [Massenprüfung](mcp-evaluations.md#massenprüfungen).

`second_source` zeigt, was SE Ranking über eine Domain weiß, neben deinen Hauptzahlen: Keywords und Traffic, die ersten Keywords mit Position, Suchvolumen und Seite, die Mitbewerber und die Monate. Ein Monat ohne Zahlen nennt das in `missing`. `total` zählt alle Zeilen, `skipped` die unlesbar oder doppelt gelieferten. Die beiden Anbieter zählen verschieden, addiere sie deshalb nie. Gekauft werden diese Daten nur in der App.

Mit `domains_site_read` erhältst du eine Datei. Wähle `view: export` für eine Momentaufnahme oder `view: check_export` für eine Prüfung. Zum Löschen nutze `domains_site_delete` mit `action: delete_snapshot` oder `action: check_delete`. Zum Wiederherstellen nutze `domains_site_write` mit `action: restore_snapshot` oder `action: check_restore`.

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
