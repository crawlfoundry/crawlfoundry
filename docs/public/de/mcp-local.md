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
| `local_businesses` | Gespeicherte Unternehmen, eines davon mit seinen Rastern, frühere Suchen und ihre Treffer. `places` findet den Ort, über den ein Raster gelegt wird                                                                                                                | `read`  |
| `local_save`       | `business_add` speichert ein Unternehmen aus langer Maps-Adresse, CID oder Place ID, `business_change` ändert es. `grid_add` legt einen Entwurf an, `grid_change` ändert ein Raster. `import` übernimmt ein älteres Raster der Google-Suche, nicht von Google Maps | `write` |
| `local_preview`    | Zeigt, was eine Messung (`grid`) oder die Suche nach einem Unternehmen (`search`) kostet, dazu [`profiles` und `reviews`](mcp-evaluations.md) gespeicherter Unternehmen. Kauft nichts                                                                              | `buy`   |

Für die kostenlose Suche nach einem [Mittelpunkt](area-tracking.md#einen-standort-anlegen) nutze `local_businesses` mit `view: "locations"` und `q: "40822 Mettmann"`. Die bis zu 20 Treffer in `items` nennen Herkunft (`source`) und Mittelpunkt (`center`). Lass dir den Punkt bestätigen. Frage bei `suggestion: true` „Meintest du …?“ und wähle nie einen Ersatzort. Ohne Treffer ist `reason` gleich `nothing_found`, bei unlesbarer Liste `unavailable`. Zeige `attribution` an der Karte.

`research_ideas` mit `towns` findet gespeicherte Ortscodes für Suchvolumen. Für Suchergebnisse oder zum Laden der Ortsliste nutze `local_businesses` mit `places`.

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
- Ein Keyword, das innerhalb des letzten Tages an allen Punkten gemessen wurde, wird kostenlos wiederverwendet. Eine erneute Messung mit `fresh` braucht immer die Freigabe eines Menschen.
- `maxCents` ist der höchste Betrag. Die Vorschau zeigt dann das größte Raster dafür.
- Ein Ort wird nur einmal gleichzeitig gemessen. Eine laufende Messung steht in `running`.

Wer die Verbindung angelegt hat, muss die Website verwalten dürfen. Das gilt für Messungen wie in der App.

Das Profil eines gespeicherten Unternehmens auf Google Maps und seine [Rezensionen](mcp-evaluations.md#rezensionen) haben eine eigene Seite.

## Fehlende Daten

Ein Punkt, an dem das Unternehmen nicht unter den Ergebnissen war, ist ein Befund und zählt als nicht gefunden. Ein Punkt ohne Antwort ist eine Lücke, zählt nirgends mit und steht in `missing`. `not_shared` heißt, dass die Vereinbarung mit dem Datenlieferanten Programme nicht einschließt. Es steht auch an Messungen aus dem eigenen Lieferantenkonto, die gekauft wurden, bevor ein Update das zahlende Konto mitspeicherte.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}/local`.

| Pfad                                                                                                    | Inhalt                                                                   |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /summary`, `/timeline`                                                                             | Stand je Ort, Verlauf je Keyword                                         |
| `GET /measurements`, `/measurements/{measurementId}`, `…/points`, `…/competitors`                       | Messungen mit Urteil, Himmelsrichtungen, Punkten und Führenden           |
| `GET /measurements/compare`                                                                             | Zwei Messungen nebeneinander                                             |
| `POST /measurements/preview`, `POST /business-searches/preview`                                         | Preis einer Messung oder Suche jetzt, danach bestätigt `POST /purchases` |
| `POST /measurements`, `DELETE /measurements/{measurementId}` und `POST …/restore`                       | Messung übernehmen, Papierkorb und zurück                                |
| `GET` und `POST /grids`, `GET`, `PATCH` und `DELETE /grids/{gridId}` und `POST …/restore`               | Raster                                                                   |
| `GET /days`, `GET /suggestions`                                                                         | Tageswerte und Suchbegriffe                                              |
| `GET /grids/{gridId}/progress`                                                                          | Punkte der laufenden Messung                                             |
| `POST /measurements/{measurementId}/task`                                                               | Aufgabe im Action Center anlegen                                         |
| `GET /grids/{gridId}/runs`                                                                              | Läufe mit Fortschritt und Kosten                                         |
| `GET` und `POST /businesses`, `GET`, `PATCH` und `DELETE /businesses/{businessId}` und `POST …/restore` | Unternehmen                                                              |
| `GET /business-searches`, `/business-searches/{searchId}`                                               | Frühere Suchen nach Unternehmen                                          |
| `GET /locations?q=Mettmann`                                                                             | Mittelpunkt über Ort, Postleitzahl oder Koordinaten finden               |
| `GET /places`, `POST /places/refresh`                                                                   | Ort finden, Ortsliste eines Landes laden                                 |
| `GET /export`                                                                                           | Eine Auswahl als Datei                                                   |
