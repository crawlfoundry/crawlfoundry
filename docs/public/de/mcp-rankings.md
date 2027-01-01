# Rankings über MCP und API

Ein [verbundenes Programm](mcp.md) liest die gemessenen Positionen deiner beobachteten Keywords, grenzt ein, warum ein Ranking gefallen ist, und legt fest, welche Keywords beobachtet werden. Lesen ist kostenlos. Es kann auch jetzt messen, nach einer Vorschau mit dem Preis.

## So fragst du

- „Wie haben sich unsere Rankings in den letzten drei Monaten entwickelt und wer hat uns überholt?“
- „Warum ist _Gartenhaus_ Anfang Dezember gefallen?“
- „Miss meine Top-20-Keywords jetzt neu.“
- „Beobachte diese fünf Keywords und sag mir, was die nächste Messung kostet.“

## Werkzeuge

Bei `rankings_keywords` zeigt `absolute` den Platz unter allen Ergebnissen. In `above` siehst du der Reihe nach, was auf der ersten Seite darüber stand. Eine leere Liste heißt, dass nichts darüber stand. Fehlt die Seite oder der Platz, bleibt der Wert `null`.

| Werkzeug              | Was es tut                                                                                                                                                                                                                                                       | Recht   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `rankings_get`        | `summary` Stand, `timeline` Verlauf, `movers` Gewinner und Verlierer, `groups` nach Seite, Verzeichnis, Thema, Liste oder Tag, `cannibalization` konkurrierende eigene Seiten, Wettbewerber in vier Ansichten, `heatmap`, `scatter`, Elemente der Ergebnisseiten | `read`  |
| `rankings_keywords`   | `table` filtert und sortiert, `keyword` zeigt eines ganz, `history` seinen Verlauf, `diagnosis`, was einen Verlust erklären kann, mit datierten Belegen, Gegenbelegen und fehlenden Daten, `suggestions` lohnende Keywords, `saved_views` gespeicherte Ansichten | `read`  |
| `rankings_track`      | `add`, `change`, `bulk` und `stop` für die Beobachtung, mit Zielseite, Tags, Listen, Thema und Priorität. `import` übernimmt eine ältere Messung, zum Beispiel aus einem anderen Werkzeug                                                                        | `write` |
| `rankings_preview`    | Zeigt, was eine Messung beobachteter Keywords jetzt kostet. Kauft nichts                                                                                                                                                                                         | `buy`   |
| `rankings_views_save` | Speichert einen Filter der Tabelle als Ansicht                                                                                                                                                                                                                   | `write` |

In `fields` akzeptiert nur `suggestions` das Feld `tracked`. In `table` ist es ein Filter. `exports_create` für `rankings.keywords` akzeptiert `filter.tracked` oder `filter.filter.tracked` einmal. Für einmalige Daten zu beliebigen Begriffen nimm `keyword_data_preview`.

Die Ansicht `diagnosis` nimmt ein Keyword als Text, ein gespeichertes Keyword oder eine Seite deiner Website. Sie nennt mögliche Ursachen, nie eine sichere. Zu jeder gehört der nächste Schritt, mit dem du sie prüfst. Es ist dieselbe Antwort wie im Reiter **Rückgänge** der App.

Mit `from` und `to` sucht es den größten Rückgang zwischen zwei Tagen, mit `changeDate` rund um einen Tag. Für ein einzelnes Keyword enthält die Antwort auch `course`: die Tage, an denen sich der Platz geändert hat, die anderen Websites, Seitentitel, Wörter und Elemente der Ergebnisseite. `firstSeen` und `lastSeen` sind Tage von Prüfungen, eine Änderung liegt also dazwischen. `estimatedVisits` ist eine gerundete Schätzung aus Suchvolumen und üblichen Klickraten. Zeigen gespeicherte Listen, dass Domains nicht mehr auf die Seite verlinken, nennt die Ursache `linksLost` sie. Fehlen solche Listen, steht das unter `gaps`. `pagesAhead` vergleicht mit den Seiten davor und bleibt `null`, bis jemand diesen kostenlosen Vergleich angefordert hat.

Fehlen Klicks, nennt die Antwort den Grund. Die Search Console ist nicht verbunden, hat für diese Tage nichts gespeichert oder nennt keine eigene Zeile für diese Suchanfrage. Seltene Suchanfragen lässt Google weg.

Wo ein einzelnes Keyword gemeint ist, genügt sein Text statt der Kennung. Passt der Text auf mehrere Keywords, etwa für Mobil und Desktop, nennt der Fehler jedes mit seiner Kennung.

Neben einem Suchvolumen steht `volumeMeasured`, neben einem Klickpreis `cpcMeasured`. `by` nennt, wer gemessen hat: `dataforseo`, `seranking`, `entered` für eingetragene oder importierte Werte oder `research` für Werte aus einer Keyword-Recherche, die keinen Anbieter speichert. `at` ist der Zeitpunkt. Ist die Herkunft nicht bekannt, fehlen beide. In `table` fragst du es mit `fields` ab.

Veränderungen vergleichen mit dem Stand zu Beginn des Zeitraums. Ein erst später gemessenes Keyword zählt als neu. Bei `7d` oder mit `baseline=previous` vergleichen sie mit der vorletzten Messung. Beginnen die Messungen erst im Zeitraum, macht `movers` das ebenso. `movers` und die Tabelle nennen den benutzten Vergleich. Der Satz von `summary` zählt Gewinner und Verlierer mit `sinceStart`. `sinceLast` zählt sie gegen die vorletzte Messung und nennt deren Tag.

Alle diese Ansichten zählen nur beobachtete Keywords. Eine einzelne Messung eines anderen Keywords ändert keine der Kennzahlen. `filter` mit `tracked: false` liest die übrigen.

Mit `band=unranked` erhältst du alle gemessenen Keywords ohne Treffer. `notFound` wählt davon nur Messungen bis Platz 100 aus, `beyond` nur kürzere.

`compared` enthält Sichtbarkeit und Durchschnittsposition vorher und jetzt für dieselben Keywords und sagt, wie viele das sind. Ein später dazugekommenes Keyword sieht deshalb nie wie ein Gewinn aus. `averageOf` ist die Zahl der Keywords mit Platz, auf denen eine Durchschnittsposition beruht. Gesuchte und nicht gefundene Keywords zählt `notFound`, und ein Wettbewerber ohne gespeicherte Ergebnisliste ist `null`.

In `rankings_get` zeigt `view: serp_features` die Arten von Suchergebnissen. Wähle `view: serp_keywords` und `type` für die zugehörigen Keywords. Mit `changed` grenzt du die Treffer ein.

## Jetzt messen

`rankings_preview` nennt den Preis für alle beobachteten Keywords, für eine Auswahl wie die besten 20, für benannte Keywords oder für das, was ein früherer Lauf nicht geliefert hat. Es kauft nichts. `purchases_confirm` bestellt genau das innerhalb [des Budgets](mcp.md#budget-und-einkäufe) oder fragt dich.

- Ein Keyword, das innerhalb des letzten Tages gemessen wurde, wird kostenlos wiederverwendet. Eine erneute Messung mit `fresh` braucht immer die Freigabe eines Menschen.
- Mit `maxCents` nennst du, was es höchstens kosten darf. Die Vorschau zeigt dann die größte Messung dafür, erst mit weniger Tiefe, dann mit weniger Keywords. `fitted` sagt, wie viele übrig sind.
- `maximumCents` hält eine zweite Messung für Keywords zurück, die plötzlich ihren Platz verlieren. `expectedCents` ist der Preis ohne sie. Was nicht gebraucht wird, ist wieder frei.
- Was schon unterwegs ist, steht in `running` und wird nicht doppelt bestellt.
- `second_measurement` legt Geld für Keywords zurück, deren Position zweifelhaft aussieht. Sie werden noch einmal gemessen. Was davon nicht gebraucht wird, wird wieder frei.
- Weniger Ergebnisse je Suche mit `depth` kosten weniger und übersehen eine Website weiter hinten.

## Beobachten kostet beim nächsten Lauf Geld

Ein laufender bezahlter Zeitplan misst, was gerade beobachtet wird. Deshalb nennt jede Antwort von `rankings_track` die beobachteten Keywords, die Kosten des nächsten Laufs vorher und nachher und die von dir bestätigte Grenze.

- Ohne laufenden bezahlten Zeitplan genügt das Recht `write`.
- Liest ein laufender bezahlter Zeitplan die Keywords, braucht das Programm auch `buy`. Sonst wird es abgelehnt, und die Antwort nennt den Zeitplan.
- Eine Änderung über die bestätigte Grenze hinaus wird im Ganzen mit `limit_reached` abgelehnt. Die Antwort sagt, wie viele Keywords noch passen.

Auch Priorität, Listen und Themen können Keywords in einen Zeitplan bringen, der danach filtert. Kommt ein Lauf dadurch über seine Grenze, fällt er aus, kostet nichts und steht in der Historie des Zeitplans.

## Längere Verläufe und Google-Updates

Mit `from` und `to` wählst du bis zu 732 Tage einschließlich beider Daten. Für **24 Monate** wie in der App nutze die Daten aus [Rankings](periods.md). Für `period` gibt es keine Auswahl `24m`. Das gilt auch für den Export des Verlaufs. Wähle bei großen Dateien weniger Keywords, Wochen oder Monate. Pro Datei sind bis zu 100 MiB möglich. Die Belege für die ersten zehn Plätze reichen weiter 400 Tage zurück.

REST und MCP liefern in `timeline`, `competitor_timeline` und der Keyword-Ansicht `history` auch `googleUpdates`. `googleUpdateCoverage.from` nennt den Beginn der Liste und `asOf` den Stand der letzten Prüfung. Die Liste wird mit neuen Versionen gepflegt und kann Lücken haben. Für passende Einträge siehst du Name, Quelle, Beginn und Ende. Bei laufenden Updates steht `to` auf `null`, bei geschätztem Ende `approximateEnd` auf `true`. Die zeitliche Nähe allein belegt keine Ursache.

## Fehlende Daten

Ein Tag ohne Messung bleibt leer und ist nie ein Verlust. `missing` nennt jede Lücke mit ihrem Grund. `not_shared` heißt, dass die Vereinbarung mit dem Datenlieferanten Programme nicht einschließt. In der App siehst du diese Positionen trotzdem.

Nutze `rankings_site_read` mit `view: results`, `measurements`, `measurement` oder `export`. Mit `rankings_site_run` brichst du eine Messung ab. Bereits gesendete Abfragen zählen weiter. Einen übernommenen Messwert oder eine Ansicht löschst du mit `rankings_site_delete` und `action: reading_delete` oder `view_delete`. Zum Wiederherstellen nutze `rankings_site_write` mit `action: reading_restore` oder `view_restore`.

## REST-Pfade

Die Pfade der Tabelle beginnen mit `/api/v1/sites/{siteId}/rankings`. Für die Kaufbestätigung gilt der angegebene vollständige Pfad.

| Pfad                                                                                       | Inhalt                                                                              |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `GET /summary`, `/timeline`, `/movers`, `/groups`, `/cannibalization`                      | Stand, Verlauf, Gewinner und Verlierer, Gruppen, konkurrierende Seiten              |
| `GET` und `POST /keywords`, `GET`, `PATCH` und `DELETE /keywords/{keywordId}`              | Finden, beobachten, lesen, ändern und Beobachtung beenden                           |
| `POST /keywords/bulk`                                                                      | Viele ändern                                                                        |
| `GET /keywords/{keywordId}/history`, `/keywords/{keywordId}/serp`                          | Verlauf, gespeicherte Ergebnisseite eines Tages                                     |
| `GET /diagnosis`, `/suggestions`, `/heatmap`, `/scatter`                                   | Ursachen eines Verlusts, Ideen, Positionen nebeneinander und nach Suchvolumen       |
| `GET /competitors`, `/competitors/timeline`, `/competitors/overlap`, `/competitors/matrix` | Andere Websites in denselben Ergebnissen                                            |
| `GET /serp-features`, `/serp-features/keywords`                                            | Elemente der Ergebnisseiten                                                         |
| `POST /readings`, `DELETE /readings/{keywordId}` und `POST …/restore`                      | Ältere Messung übernehmen, Papierkorb und zurück                                    |
| `GET` und `POST /views`, `PATCH` und `DELETE /views/{viewId}` und `POST …/restore`         | Gespeicherte Ansichten                                                              |
| `GET /measurements`, `/measurements/{runId}`, `POST …/cancel`                              | Läufe mit Fortschritt und Kosten                                                    |
| `POST /measurements/preview`                                                               | Preis einer Messung jetzt, danach bestätigt `POST /api/v1/sites/{siteId}/purchases` |
| `GET /export`                                                                              | Eine Auswahl als Datei                                                              |
