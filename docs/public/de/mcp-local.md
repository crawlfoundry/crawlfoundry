# Lokale Rankings über MCP und API

Ein [verbundenes Programm](mcp.md) liest die Raster, die Google-Suche oder Google Maps an vielen Punkten eines Orts messen, und bereitet neue vor. Lesen ist kostenlos. Ein Raster, das ein Programm anlegt, ist ein Entwurf und misst nichts, bis der Preis bestätigt ist. Es kann einen Ort auch jetzt messen, nach einer Vorschau mit dem Preis.

## So fragst du

- „In welchem Teil von Berlin findet man uns schlecht und wer steht dort vorn?“
- „Sind wir auf Google Maps seit der letzten Messung besser geworden?“
- „Zeig mir, wo mein Laden in Hamburg sichtbar ist, im Raster 5 mal 5.“
- „Leg für _Gartenhaus_ ein Raster mit 7 mal 7 Punkten um unseren Laden an.“

## Werkzeuge

Mit `local_businesses` und `view: profiles` siehst du in `hours` die Öffnungszeiten, in `weeklyHours` die Stunden pro Woche und in `attributes` die angegebenen Merkmale. Von 00:00 bis 00:00 zählt ein Tag mit 24 Stunden. Überschneidungen zählen nur einmal. Fehlende Angaben bleiben `null`. In `comparedAttributes` stehen nur Merkmale, die mindestens eines der ausgewählten Profile nennt.

| Werkzeug           | Was es tut                                                                                                                                                                                                                                                         | Recht   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| `local_get`        | `summary` je Ort, `timeline` Verlauf, `measurements` Messungen, eine `measurement` mit `points`, `competitors` und `compare`, gespeicherte `grids`, ein `grid` und seine `runs`                                                                                    | `read`  |
| `local_businesses` | Gespeicherte Unternehmen, eines davon mit seinen Rastern, frühere Suchen und ihre Treffer. `locations` findet den Mittelpunkt eines Rasters, `places` sucht Ortscodes                                                                                              | `read`  |
| `local_save`       | `business_add` speichert ein Unternehmen aus langer Maps-Adresse, CID oder Place ID, `business_change` ändert es. `grid_add` legt einen Entwurf an, `grid_change` ändert ein Raster. `import` übernimmt ein älteres Raster der Google-Suche, nicht von Google Maps | `write` |
| `local_preview`    | Zeigt den Preis einer Messung (`grid`), einer Messreihe (`schedule`) oder einer Suche (`search`), dazu [`profiles` und `reviews`](mcp-evaluations.md) gespeicherter Unternehmen. Kauft nichts                                                                      | `buy`   |

Für die kostenlose Suche nach einem [Mittelpunkt](area-tracking.md#einen-standort-anlegen) nutze `local_businesses` mit `view: "locations"` und `q: "40822 Mettmann"`. Die bis zu 20 Treffer in `items` nennen Herkunft (`source`) und Mittelpunkt (`center`). Lass dir den Punkt bestätigen. Frage bei `suggestion: true` „Meintest du …?“ und wähle nie einen Ersatzort. Ohne Treffer ist `reason` gleich `nothing_found`, bei unlesbarer Liste `unavailable`. Zeige `attribution` an der Karte.

Mit `research_ideas` und `view: towns` findest du gespeicherte Ortscodes für Suchvolumen. Für Suchergebnisse nutze `local_businesses` mit `view: places`, `search` und `market`. Mit dem Recht `run` kann das Programm eine fehlende Liste kostenlos laden. Steht `state` auf `requested`, frage nach einer Minute erneut. Zum Aktualisieren nutze `local_site_run` mit `market` oder `POST /local/places/refresh` unter der Website.

Prüfe einen Karteneintrag vor dem Speichern. Nutze `local_businesses` mit `view: resolve` oder `POST /local/businesses/resolve` unter der Website. Gib in `reference` einen Google-Maps-Link, eine CID oder eine Place ID an. Bei Kurzlinks fragt Crawl Foundry Google. Prüfe `result`, bevor du das Unternehmen speicherst.

Mit einem Unternehmen misst ein Raster Google Maps, ohne misst es die Google-Suche für die Website. Wer ein Raster mit laufendem Zeitplan ändert, hält diesen an, bis jemand den neuen Preis bestätigt. Die Antwort sagt es mit `stoppedSchedule`. Während eine Messung läuft, zählt `done` in `runs` die bisher beantworteten Abfragen.

`averagePosition` zählt nur die Punkte, an denen du gefunden wurdest. Der Wert kann besser werden, wenn ein Punkt ganz wegfällt. Deshalb steht daneben mit `notFound`, an wie vielen Punkten du nicht gefunden wurdest.

## Ein Raster lesen

Mit `local_get`, `progress` und `gridId` liest du den Stand je Punkt. `days` nimmt `surface` und bis zu 366 Tage an, auf Wunsch mit `location`, `device`, `market` und `businessId`. Jeder Messtag zeigt den neuesten Stand je Suchbegriff, Ort und Gerät aus den letzten 35 Tagen. `renewed` nennt, wie viele der `series` an dem Tag gemessen wurden. Unterbrich die Linie bei `keywordsChanged` oder `gridChanged`.

`clicks` und `impressions` stammen aus der Search Console und zählen die ganze Website, nie den Ort. `clicks.scope` ist nur dann `country`, wenn alle Impressionen nachweislich aus einem Land kamen, sonst `all`. `clicks.loaded` nennt, für wie viele der `keywords` Werte gespeichert sind, und `clicks.reason` erklärt, warum es keine gibt. Jeder Suchbegriff zählt über Orte und Geräte hinweg einmal. Fehlende Werte lädt kostenlos, wer die Website verwaltet und in der App **Lokale Rankings** öffnet.

`suggestions` nimmt `source` (`rankings`, `lists`, `domain`), `list` und `search` an. Jeder Begriff behält alle sichtbaren Quellen. `competitors` kennzeichnet Portale mit `portal`. Mit `local_save`, `task` und `measurementId` legst du einmalig eine Aufgabe an. Dafür brauchst du auch Schreibrechte im Action Center.

## Jetzt messen

`local_preview` nennt den Preis, bevor etwas gekauft wird. `purchases_confirm` bestellt genau das innerhalb [des Budgets](mcp.md#budget-und-einkäufe) oder fragt dich.

- `grid` misst ein gespeichertes Raster einmal oder einen Ort, den du nennst. Der Kauf speichert einen neuen Ort als Raster. Jedes Keyword zählt an jedem Punkt und für jedes Gerät.
- `search` findet ein Unternehmen nach seinem Namen in einem Ort. Danach speichert es `local_save`.
- Ein Suchbegriff wird kostenlos wiederverwendet, wenn für jedes gewählte Gerät eine vollständige Messung aus den letzten 24 Stunden vorliegt. Groß- und Kleinschreibung spielen keine Rolle. Eine erneute Messung mit `fresh` braucht immer die Freigabe eines Menschen.
- `maxCents` ist der höchste Betrag. Die Vorschau zeigt dann das größte Raster dafür.
- Ein Ort wird nur einmal gleichzeitig gemessen. Eine laufende Messung steht in `running`.

Wer die Verbindung angelegt hat, muss die Website verwalten dürfen. Das gilt für Messungen wie in der App.

Das Profil eines gespeicherten Unternehmens auf Google Maps und seine [Rezensionen](mcp-evaluations.md#rezensionen) haben eine eigene Seite.

## Messreihe planen

1. Speichere ein Raster mit `local_save` und `grid_add`. Wähle mit `cadence` täglich, wöchentlich oder monatlich (`daily`, `weekly`, `monthly`) und mit `maximumRuns` 2 bis 366 Messungen. Setze `firstAt` in UTC bis zu 90 Tage im Voraus. Ohne Termin startet die Reihe nach der Bestätigung.
2. Rufe `local_preview` mit `action: schedule`, `gridId` und der gespeicherten `version` auf. Über REST nutzt du `POST /grids/{gridId}/preview`. Du siehst den nächsten Termin, die ausstehenden Messungen und den Höchstbetrag je Messung, für 30 Tage und insgesamt. Jeder Lauf misst das ganze Raster neu. Die Freigabe endet um Mitternacht UTC nach dem letzten geplanten Termin. Nach jeder Abrechnung wird der ungenutzte Betrag für diese Messung wieder frei. Würde die nächste Messung wegen einer Verspätung den Höchstbetrag für 30 Tage überschreiten, stoppt die Reihe vor dem Kauf.
3. Übergib die `previewId` an `purchases_confirm`. Die Verbindung braucht das Kaufrecht für lokale Daten. Ihr Budget muss lokale Rankings und Zeitpläne umfassen. Andernfalls muss ein Mensch die Reihe freigeben. Mit `approvals_request` und `action: withdraw` ziehst du eine offene Bitte zurück. Vor jedem Lauf werden Rechte, Preis und Guthaben erneut geprüft. Widerrufst du die Verbindung, enden weitere Käufe.

Zum Anhalten nutzt du `schedules_save` mit `action: set_state`, `scheduleIds: [gridId]` und `state: paused`. Über REST nutzt du `POST /api/v1/sites/{siteId}/schedules/state`. Zum Fortsetzen liest du die aktuelle Version mit `local_get`, holst mit `resume: true` eine neue Vorschau und bestätigst sie. Verpasste Termine entfallen. Änderst du das Raster mit `grid_change`, wird es wieder zum Entwurf. Die Laufzahl schließt bisherige Messungen ein. Bestätige die neue Reihe ohne `resume`.

## Fehlende Daten

Hat ein erfolgreicher Abruf keine Rezensionen geliefert, bleibt die ungefilterte Liste leer. Der Hinweis `not_measured` entfällt.

Ein Punkt, an dem das Unternehmen nicht unter den Ergebnissen war, ist ein Befund und zählt als nicht gefunden. Ein Punkt ohne Antwort ist eine Lücke, zählt nirgends mit und steht in `missing`. `not_shared` heißt, dass die Vereinbarung mit dem Datenlieferanten Programme nicht einschließt. Es steht auch an Messungen aus dem eigenen Lieferantenkonto, die gekauft wurden, bevor ein Update das zahlende Konto mitspeicherte.

Für Dateien nutze `local_site_read` mit `view: export`, `profiles_export` oder `reviews_export`. Ein Raster löschst du mit `local_site_delete` und `action: grid_delete`. Mit `local_site_write` und `action: grid_restore` stellst du es wieder her. Das gleiche Muster gilt für `business`, `measurement` und `reading`.

Für Unternehmen, Messungen und einzelne Werte nutzt du `local_site_delete` mit `action: business_delete`, `measurement_delete` oder `reading_delete`. Mit `local_site_write` und `business_restore`, `measurement_restore` oder `reading_restore` holst du sie zurück. Gib je nach Auswahl `businessId`, `measurementId` oder `readingId` an.

## REST-Pfade

Die Pfade der Tabelle beginnen mit `/api/v1/sites/{siteId}/local`. Für die Kaufbestätigung gilt der angegebene vollständige Pfad.

| Pfad                                                                                                    | Inhalt                                                                                         |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET /summary`, `/timeline`                                                                             | Stand je Ort, Verlauf je Keyword                                                               |
| `GET /measurements`, `/measurements/{measurementId}`, `…/points`, `…/competitors`                       | Messungen mit Urteil, Himmelsrichtungen, Punkten und Führenden                                 |
| `GET /measurements/compare`                                                                             | Zwei Messungen nebeneinander                                                                   |
| `POST /measurements/preview`, `POST /business-searches/preview`                                         | Preis einer Messung oder Suche jetzt, danach bestätigt `POST /api/v1/sites/{siteId}/purchases` |
| `POST /measurements`, `DELETE /measurements/{measurementId}` und `POST …/restore`                       | Messung übernehmen, Papierkorb und zurück                                                      |
| `GET` und `POST /grids`, `GET`, `PATCH` und `DELETE /grids/{gridId}` und `POST …/restore`               | Raster                                                                                         |
| `GET /days`, `GET /suggestions`                                                                         | Tageswerte und Suchbegriffe                                                                    |
| `GET /grids/{gridId}/progress`                                                                          | Punkte der laufenden Messung                                                                   |
| `POST /measurements/{measurementId}/task`                                                               | Aufgabe im Action Center anlegen                                                               |
| `GET /grids/{gridId}/runs`                                                                              | Läufe mit Fortschritt und Kosten                                                               |
| `GET` und `POST /businesses`, `GET`, `PATCH` und `DELETE /businesses/{businessId}` und `POST …/restore` | Unternehmen                                                                                    |
| `GET /business-searches`, `/business-searches/{searchId}`                                               | Frühere Suchen nach Unternehmen                                                                |
| `POST /businesses/resolve`                                                                              | Karteneintrag erkennen, ohne ihn zu speichern                                                  |
| `GET /locations?q=Mettmann`                                                                             | Mittelpunkt über Ort, Postleitzahl oder Koordinaten finden                                     |
| `GET /places`, `POST /places/refresh`                                                                   | Ort finden, Ortsliste eines Landes laden                                                       |
| `GET /export`                                                                                           | Eine Auswahl als Datei                                                                         |
