# Ergebnisseiten über MCP und API

Ein [verbundenes Programm](mcp.md) schlägt die Suchergebnisse beliebiger Begriffe nach, auch wenn niemand den Begriff als Keyword gespeichert hat. Es liest, wie sich eine Ergebnisseite über zwölf Monate verändert hat, und vergleicht eine Seite der Website mit den ersten zehn Treffern.

Die Suche bei Google kann bis zu 260 Sekunden dauern, wenn Google weiterleitet. Die Zieladressen werden ohne Aufpreis ermittelt. In `serp_get` nennt `unknown` die Plätze, für die keine Website feststeht. Fehlt deine Website, kann sie auf einem dieser Plätze stehen. Auch bei leerer Liste `results` kannst du vorhandene Fragen, ähnliche Suchen und Trefferarten lesen.

Bei Connect aktualisierst du zuerst die Vermittlung und dann die verbundenen Installationen. Eine ältere Vermittlung lehnt die neue Suchoption vor dem Versand an den Anbieter ab.

## So fragst du

- „Wer steht in München bei _Gartenhaus Baugenehmigung_ vorn, und was behandeln diese Seiten, das bei uns fehlt?“
- „Wie stabil waren die ersten zehn Treffer für unsere wichtigsten Begriffe im letzten Jahr?“
- „Vergleiche unsere Gartenhaus-Seite mit den ersten zehn Treffern und nenne die Lücken.“

## Werkzeuge

| Werkzeug                                    | Was es tut                                                                                                               | Recht  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------ |
| `research_preview` mit `serp_pages`         | Preis aktueller Ergebnisseiten für bis zu 100 Begriffe nach Land, Sprache, Gerät und Ort                                 | `buy`  |
| `research_preview` mit `serp_history`       | Preis der ersten zehn Treffer jedes der letzten zwölf Monate für bis zu 100 Begriffe                                     | `buy`  |
| `serp_get` mit `lookups` und `lookup`       | Alle nachgeschlagenen Seiten, und eine davon mit Treffern, Fragen und verwandten Suchen                                  | `read` |
| `serp_get` mit `history`                    | Verlauf eines gespeicherten Keywords oder eines beliebigen Begriffs, und wie stabil die ersten zehn sind                 | `read` |
| `serp_get` mit `course`                     | Platz jeder Website unter den ersten zehn, Monat für Monat, die eigene zuerst                                            | `read` |
| `serp_benchmark`                            | Vergleicht eine Seite der Website mit den ersten zehn Treffern oder zeigt nur diese, bevor es eine Seite gibt. Kostenlos | `run`  |
| `serp_get` mit `benchmarks` und `benchmark` | Alle Vergleiche, und einer davon mit Seitenart, Median, Lücken und fehlenden Themen                                      | `read` |

Eine Vorschau kauft nichts. `purchases_confirm` bestellt genau das Gezeigte zum genannten Höchstbetrag. Ohne Budget entscheidet ein Mensch.

## Was Geld kostet

- Eine Ergebnisseite zählt je Begriff und je zehn Treffer. Tiefe 20 kostet doppelt so viel wie Tiefe 10.
- Seiten, die jünger als ein Tag sind, und Verläufe, die jünger als 30 Tage sind, werden kostenlos wiederverwendet. Das gilt auch für Seiten gespeicherter Keywords. Sie noch einmal zu kaufen, muss ein Mensch freigeben.
- Der Verlauf hat je Begriff eine Obergrenze von 60 gespeicherten Ergebnisseiten. Berechnet werden nur gelieferte Seiten, der Rest wird freigegeben.
- Geht eine Antwort verloren, wird nichts ein zweites Mal bestellt. Der Betrag bleibt reserviert, bis der Beleg geklärt ist.
- Der Inhalt einer Seite bleibt 400 Tage, ihre Position, Verläufe und Vergleiche drei Jahre.

Ein Programm sieht gekaufte Seiten nur, wenn die Vereinbarung mit dem Lieferanten Programme einschließt. Sonst lautet die Antwort `not_shared`. Betreiber finden die Einstellung unter [Ausgabe gekaufter Daten](market-export.md).

## Verlauf über zwölf Monate

Monate aus einem gekauften Verlauf tragen `from: archive`. Sie gelten für das ganze Land und nennen kein Gerät. Eigene Messungen tragen `from: measured`. Gibt es für denselben Zeitraum beides, zählt die eigene.

`serp_get` mit `course` nennt dieselben Monate als Platz je Website, höchstens zwölf Monate zurück. `measuredAt: null` heißt, dass für diesen Monat keine Ergebnisseite gespeichert ist. `unknown` nennt unlesbare Plätze unter den ersten zehn. Steht in diesem Monat bei einer Website `null` in `positions`, bleibt ihr Platz unbekannt. Die CSV zeigt dafür `unknown`. Bei vollständig lesbaren Monaten bedeutet `null`, dass die Website nicht unter den ersten zehn stand.

Für CSV nutze `serp_get` mit `view: course_export` oder `POST /serp-course/export`. Sende die Suche in `subject`, etwa `{"subject":{"phrase":"roses","market":"DE","language":"de","device":"desktop","location":null}}`. Lies `items[].line` über alle Seiten in der gelieferten Reihenfolge. Die erste Zeile nennt die Monate.

`serp_get` mit `lookups` und `newest: true` nennt je Begriff, Land, Sprache, Gerät und Ort nur die neueste Seite.

## Vergleich mit den Treffern

Der eigene Crawler öffnet die eigene Seite und die ersten zehn Treffer, je Website eine Seite nach der anderen. Er beachtet robots.txt. Vergleichen lassen sich nur Adressen aus einer gespeicherten Ergebnisseite, je Website bis zu 1.000 Seiten am Tag. Gespeichert werden Zahlen, Überschriften und einzelne Wörter, nie der Text einer Seite. Solange keine eigene Seite rankt und du keine nennst, öffnet er nur die Treffer. Ihr Median und ihre Themen zeigen dann, was eine neue Seite braucht.

- `kind` nennt die Seitenart: `offer` für Produkt oder Kategorie, `guide` für Ratgeber, `home` für die Startseite und `other` für alles ohne eindeutiges Merkmal. `sign` nennt, woran sie erkannt wurde, etwa `product_data` für Produktdaten im Quelltext oder `path_words` für ein Wort in der Adresse. Widersprechen sich die Merkmale, lautet die Art `other` und das Merkmal `mixed`.
- Der Median kommt aus Seiten derselben Art wie die eigene, weil ein Ratgeber und eine Produktseite zusammen keinen brauchbaren Mittelwert ergeben. Ist die eigene Art unbekannt oder teilen sie weniger als drei Treffer, zählen alle. `basis` nennt, was gilt, und `basisReason` den Grund. Mit `basis=all` zählen immer alle.
- `measures` nennt für Wörter, Überschriften, interne Links, externe Links und Autorität den eigenen Wert, den Median und den Abstand dazu.
- `topics` sind Wörter, die mindestens die Hälfte dieser Seiten nutzt und die eigene nicht. Dafür braucht es mindestens drei gelesene Seiten. `missingTopics` zählt sie für jede Seite.
- Die Autorität stammt aus gespeicherten [Linkdaten](mcp-backlinks.md) und braucht das Leserecht für Backlinks. Fehlt sie, nennt `missing` den Grund.
- Eine Seite, die sich nicht lesen ließ, nennt den Grund, etwa `robots` oder `status`.

Die Zahlen beschreiben die Seiten, die heute vorn stehen. Sie sind kein Ziel und versprechen keine Position.

Mit `serp_get` und `view: course_export` erhältst du die monatlichen Positionen als Datei. Für gespeicherte Ergebnisse, Vergleiche und Trends erfährst du in der [Keyword-Recherche](mcp-research.md), wie du Einträge löschst und zurückholst.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                    | Inhalt                                                                 |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `POST /serp-lookups/preview`, `/serp-history/preview`                   | Preise, danach bestätigt `POST /purchases`                             |
| `GET /serp-lookups`, `/serp-lookups/{lookupId}`                         | Nachgeschlagene Seiten                                                 |
| `GET /serp-lookups/export`                                              | Nachgeschlagene Seiten als CSV, Excel oder JSON, eine Zeile je Treffer |
| `DELETE /serp-lookups/{lookupId}` und `POST …/restore`                  | 30 Tage Papierkorb und zurück                                          |
| `GET /serp-history?phrase=…&market=DE&language=de`                      | Verlauf eines beliebigen Begriffs. Mit `keywordId` der eines Keywords  |
| `GET /serp-course?phrase=…&market=DE&language=de`                       | Platz jeder Website je Monat. Mit `keywordId` für ein Keyword          |
| `POST` und `GET /serp-benchmarks`, `GET /serp-benchmarks/{benchmarkId}` | Vergleiche starten, auflisten und lesen                                |
| `GET /serp-benchmarks/{benchmarkId}/export`                             | Ein Vergleich als Datei                                                |
| `DELETE /serp-benchmarks/{benchmarkId}` und `POST …/restore`            | 30 Tage Papierkorb und zurück                                          |

`serp_get` mit `page`, `pages`, `changes` und `competitors` liest die Ergebnisseiten gespeicherter Keywords. Sie stehen unter [Keyword-Recherche](mcp-research.md).
