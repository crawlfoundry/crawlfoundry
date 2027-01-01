# Keyword-Recherche über MCP und API

Ein [verbundenes Programm](mcp.md) startet eine [Keyword-Recherche](keyword-discovery.md), liest die Funde und übernimmt gute Keywords in die Keyword-Tabelle. Es liest auch die gespeicherten Suchergebnisse. Lesen und Starten kosten nichts. Weitere Daten zu kaufen braucht ein eigenes Recht. Ergebnisseiten beliebiger Begriffe, ihr Verlauf und der Vergleich mit den ersten zehn Treffern stehen unter [Ergebnisseiten](mcp-serps.md).

Wähle bei `research_get` die Ansicht `keyword`. Unter `origins` findest du beim Wettbewerber seinen Platz (`position`) und seine öffentliche Seite (`page`). Der Platz am Keyword selbst gehört weiterhin deiner Website. In `keyword`, `keywords` und `research_metrics` kannst du auch `serpLinks` und `additionalIntents` sehen. Dafür gelten dieselben Freigaben wie für die übrigen [Keyword-Zahlen](mcp-keywords.md).

Mit `filter.question=true` wählst du in `research_get` unter `keywords` Fragen aus. `filter.questionWords` grenzt sie etwa auf `womit` ein. `?` steht für ein Fragezeichen ohne erkanntes Fragewort. [Gespeicherte Keywords](mcp-keywords.md) nutzen dieselbe Regel.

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

Mit `research_ideas` und `view: towns` findest du gespeicherte Ortscodes für Suchvolumen. Für Suchergebnisse nutze [`local_businesses`](mcp-local.md) mit `view: places`. Zum Laden einer fehlenden Liste brauchst du `run`.

Startet ein Programm innerhalb von zehn Minuten zweimal mit denselben Begriffen, ist es dieselbe Recherche. Eine Recherche mit eigenen Suchanfragen braucht auch das Leserecht für die Search Console.

## Fragen über Connect

Nutze `research_ideas` mit `view: "question_sources"` oder `GET /api/v1/sites/{siteId}/research/question-sources`. Du brauchst Leserechte für die Recherche. Die Abfrage ist kostenlos. Für KI-Fragen ergänze `ai: true` (REST `?ai=true`). Dafür brauchst du auch Leserechte für die KI-Sichtbarkeit.

- `googleQuestions` zeigt dir, ob du Google-Fragen mit mehr als null Suchen auswählen kannst.
- `aiMarkets` nennt Land (`market`), Sprache (`language`) und Plattformen (`platforms`, Werte `google` oder `chat_gpt`) für KI-Fragen mit dem Filter „Nur mit Anfragen“. Ohne `ai` bleibt die Liste leer.

Bei älteren Verbindungen oder ohne Freigabe für deine Organisation erhältst du `{"googleQuestions":false,"aiMarkets":[]}`. Biete nur die gemeldeten Kombinationen an. Die Liste bleibt auch leer, wenn Connect die Länder für KI-Fragen nicht laden konnte. Die Abfrage nennt keinen Preis und gibt keinen Kauf frei.

## Eine Recherche ordnen

In REST und MCP nutzt du dieselben Filter. Verwende in `filter.starts` und in jedem Eintrag von `filter.include` mindestens einen Buchstaben oder eine Zahl. Wähle mit `filter.tab` einen Schnellfilter wie `chances`, `new`, `questions`, `fanout`, `easy` oder `volume`. Setze `filter.topics` auf `[null]` für Keywords ohne Thema. Mit `filter.except` nimmst du einzelne vollständige Suchbegriffe aus der Auswahl.

Ergänze eine Recherche mit `research_start`, `action: extend`, `run` und neuen Begriffen in `seeds`. Für ein eigenes Thema nutze `research_save` mit `action: topic_add`, `run`, `topicName` und entweder `phrases` oder `filter`. Mit `action: topic_rename` benennst du das Thema um.

Bei Keywords ist `change` die Änderung in Prozent zum gleichen Monat des Vorjahres. Reicht die Reihe nur zwölf Monate zurück, zählt der Monat danach. Fehlen beide oder ist der Ausgangswert null, ist der Wert `null`. Sortiere mit `trend` oder `-trend` und filtere mit `trendMin` und `trendMax`. Wenn du einen Ort auswählst, gelten dessen Werte.

- **Ausblenden:** `research_save` mit `action: mark` und `hidden: true` nimmt Unpassendes aus Listen, Zahlen, Dateien und Käufen dieser Recherche. Der Filter `hidden` zeigt es wieder, und `hidden: false` holt es zurück.
- **Eigene Themen:** Neben den berechneten Themen kann eine Recherche bis zu 200 eigene haben. Sie bleiben, wenn die Recherche wächst. Ein gelöschtes Thema liegt 30 Tage im Papierkorb. Bis es zurückkommt, haben seine Keywords wieder ihr berechnetes Thema.
- **Notiz:** `note` hält fest, wofür die Recherche war. `keep` behält sie dauerhaft.

## Fragen gruppieren

Für `research_get` in der Ansicht `keywords` und für `GET /research-runs/{run}/keywords` wählst du `filter.groupedQuestions=true`. Die Antwort zählt Gruppen vor dem Blättern. `items[].group` und `groups` verwenden in dieser Reihenfolge `demand`, `unknown`, `low` und `unrelated`. Unter `variants` hat jede Variante eigene Zahlen und Quellen. Ein Filter zum Speichern gilt für alle passenden Varianten. Für einzelne Fragen gibst du die genauen Texte an. `rejected` an der Recherche zählt verworfene Eingaben je Grund.

Bei `research_preview` oder `POST /research-runs/{run}/orders/preview` wählst du `data: questions`. `emptyCents` ist der Höchstbetrag für eine gültige leere Antwort. Sie bleibt 30 Tage kostenlos wiederverwendbar. Bei `metrics` meldet `omitted.reason=length` zu lange Fragen. `lengthCount` zählt sie, der übrige Teil von `count` überschreitet die Kaufgrenze.

## Weitere Daten kaufen

`research_preview` mit `action: research` nennt den Preis, bevor etwas gekauft wird. Es braucht das Recht `buy`.

| `data`         | Was du bekommst                                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `metrics`      | Suchvolumen, Schwierigkeit und Klickpreis für bis zu 700 Keywords einer Recherche                                             |
| `questions`    | Google-Fragen, bis zu 100 je Begriff                                                                                          |
| `related`      | Weitere Keywords rund um die Startbegriffe oder um ausgewählte                                                                |
| `competitor`   | Keywords, zu denen eine andere Domain rankt, mit `gap` nur die, die deiner Website fehlen                                     |
| `ai_searches`  | Wonach KI-Modelle suchen, um Fragen zu deinem Thema zu beantworten                                                            |
| `local_volume` | Suchvolumen einer Stadt für bis zu 1.000 Keywords zu einem festen Preis. `place` kommt aus `research_ideas` mit `view: towns` |

Die Vorschau zeigt Höchstpreis, kostenlose Wiederverwendung, laufende Aufträge und ob das Budget der Verbindung reicht. Prüfe `expiresAt`. Bestätige mit `purchases_confirm` und der gespeicherten `previewId`. Ohne Budget muss zuerst eine Person zustimmen. Lies die Ergebnisse mit `research_get`.

Bei zwei eigenen Zugängen kannst du für `related` und `questions` in `research_preview` oder `POST /research-runs/{run}/orders/preview` den Anbieter mit `supplier` wählen. Erlaubt sind `dataforseo` und `seranking`. Ohne Angabe bleibt die Voreinstellung. Für beide holst du je eine Vorschau und bestätigst jede einzeln mit `purchases_confirm` oder `POST /purchases`. Prüfe vor dem zweiten Kauf den verbleibenden Platz und das Budget. Jede Freigabe gilt nur für den jeweiligen Auftrag.

Liefert SE Ranking die Keyword-Ideen zuerst, kauft `related` dort: eine Position `second_source` in Euro und eine Bestätigung. Dürfen Programme es nicht nutzen, lehnt die Vorschau mit `not_shared` ab und nennt die fehlende Zusage. Niemand springt dafür ein. `origin` nennt in den Antworten einer Recherche, wer zuerst liefert.

Gespeicherte Keywords eines Wettbewerbers aus der Domain-Übersicht kosten nichts. Die Vorschau übernimmt sie sofort in die Recherche.

Das Suchinteresse einer Phrase über mehrere Jahre und ihre [Saison](mcp-evaluations.md#saison) brauchen keine Recherche.

## Gekaufte Daten

Mit Kaufrecht (`buy`) gibst du die `id` des Kaufs als `orderId` bei `research_get` mit `view: orders` oder bei `GET /research-runs/{run}/orders` an. Du erhältst den einzelnen Kauf mit Beleg. Bei älteren Belegen kann die Liste `receipt.lines` leer sein.

Kennzahlen, verwandte Keywords, Keywords von Wettbewerbern und Ergebnisseiten werden bei einem Datenlieferanten gekauft. Ein Programm sieht sie nur, wenn die Vereinbarung mit dem Lieferanten Programme einschließt. Sonst nennt `missing` den Grund `not_shared`, und Keywords, die nur ein Kauf gefunden hat, fehlen. Vorschläge, eigene Suchanfragen und die Suchen der KI-Modelle sind immer lesbar. Betreiber finden die Einstellung unter [Ausgabe gekaufter Daten](market-export.md).

Mit `research_site_read` und `view: export`, `lookups_export`, `benchmark_export` oder `trends_export` erhältst du eine Datei. Eine Recherche löschst du mit `research_site_delete` und `action: delete`. Mit `research_site_write` und `action: restore` stellst du sie wieder her. Für ein Thema heißen die Aktionen `topic_delete` und `topic_restore`. Das gleiche Muster gilt für `lookup`, `benchmark` und `trend`.

Für ein gespeichertes Suchergebnis, einen Vergleich oder einen Trend nutzt du `research_site_delete` mit `action: lookup_delete`, `benchmark_delete` oder `trend_delete`. Mit `research_site_write` und `lookup_restore`, `benchmark_restore` oder `trend_restore` holst du den Eintrag zurück. Die zugehörigen Felder heißen `lookupId`, `benchmarkId` und `trendId`.

`starts` nennt eigene Suchanfragen mit Potenzial. Mit `market` und `language` erscheinen nur Suchanfragen auf Platz 4 bis 20, deren Rankings in diesem Markt noch nicht beobachtet werden.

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

## KI-Fragen als Quelle

Mit `research_get` und `view=summary` oder `GET /research-runs/{run}` findest du unter `sources` den Eintrag mit `source=ai_answers`. Das optionale Feld `omitted` zählt neue Fragen der letzten Lieferung, die wegen der Grenze von 5.000 Vorschlägen keinen Platz hatten. Vorhandene Fragen behalten ihre Quellen. Meldet die Vorschau für Google-Fragen `unavailable`, versuche es später erneut. Die kostenlose Prüfung hat keinen Kauf ausgelöst.

`research_ideas` mit `view=question_sources` und `ai=true` oder `GET /research/question-sources?ai=true` liefert `aiMarkets`. Nutze nur angebotene Kombinationen. `chat_gpt` heißt beim [Kauf](mcp-ai-visibility.md) `chatgpt`. Bei `aiUnavailable=unavailable` versuche es später erneut. `research_get` mit `view=keywords` und `filter.sources=["ai_answers"]` zeigt die Ergebnisse. `filter.groupedQuestions=true` erhält die Werte jeder Variante. `volume` zählt Suchen bei Google. `aiRequests` nennt die Schätzung für ChatGPT. Bei `research_get` und `keywords_list` siehst du sie auch ohne `fields`. Für den Grund einer fehlenden Zahl nimm `aiRequestsReason` in `fields` auf. `citations` enthält je Zitat `engine`, `place` und `observedAt`.
