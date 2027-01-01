# Wettbewerb über MCP und API

Ein [verbundenes Programm](mcp.md) pflegt deine Liste der Wettbewerber, vergleicht deine Website mit ihnen und macht aus Lücken Keywords oder Aufgaben. Gespeicherte Daten kannst du kostenlos lesen. Geld kostet nur ein Kauf, den du bestätigst oder mit einem Budget erlaubst.

## So fragst du

- „Wer liegt vor uns und bei welchen Themen?“
- „Für welche Keywords ranken unsere Wettbewerber und wir nicht? Mach aus den besten fünf Aufgaben.“
- „Wer verlinkt zwei unserer Wettbewerber, aber nicht uns?“

## Werkzeuge

| Werkzeug              | Was es tut                                                                                                                                                                                                                                                                                                          | Recht   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `competitors_get`     | `list` zeigt bestätigte, vorgeschlagene oder ausgeblendete Wettbewerber, `one` einen einzelnen. `overview` im Ganzen, `topics` nach Thema, `keywords` nebeneinander, `history` nach Monat, `duel` für zwei Domains. `gaps`: gespeicherte Keyword-Listen vergleichen, `link_gaps`: Domains, die dich nicht verlinken | `read`  |
| `competitors_save`    | `add` fügt hinzu, `change` ändert, `set` ändert mehrere, `remove` entfernt. `gap_keywords` speichert Lücken als Keywords, macht Aufgaben daraus oder blendet sie aus. `gap_links` markiert verlinkende Domains als wichtig oder ignoriert. `gap_link_tasks` legt je fehlender Domain eine Aufgabe an                | `write` |
| `competitors_preview` | Zeigt, was frische Zahlen, Keyword-Lücken und Link-Lücken kosten. Kauft nichts                                                                                                                                                                                                                                      | `buy`   |

Aufgaben gehören zum Action Center, deshalb braucht ein Programm auch dort das Schreibrecht. Dasselbe Keyword und dieselbe Domain ergeben nie eine zweite Aufgabe.

Vergleiche nutzen die bestätigten Wettbewerber. Ein Vorschlag zählt erst mit, wenn ihn jemand bestätigt.

`counts` in `list` zählt alle Wettbewerber je Status, `page.total` nur die des gewählten Status. `overlap` und `visibility` sind Anteile von 0 bis 1: an den Keywords, für die du rankst, und an den Klicks, die überall Platz 1 brächte. In `duel` nennt `before` die Plätze vor dem Wechsel der Führung, und `asOf` ist der Tag der neuesten Messung.

In `keywords`, `duel` und `gaps` nennt `volumeMeasured`, wer das Suchvolumen wann gemessen hat, wie bei den [Rankings](mcp-rankings.md).

Kennzahlen in `gaps` gehören zur gekauften Liste und ihrem Tag. Nennt `research_metrics` für denselben Begriff andere, gelten diese.

Mit `competitors_get`, `view: brand` und `domain` oder `GET /competitors/brand/lookup?domain=garten.example` schlägst du den gespeicherten Namen nach. Dadurch fügst du keinen Wettbewerber hinzu.

## Einen Wettbewerber ändern

Jede Änderung gilt sofort. Du kannst bis zu zehn Domains bestätigen und Namen mit bis zu 80 Zeichen vergeben. Sende bei `competitors_save` und über REST zum Ändern oder Entfernen den letzten Wert von `updatedAt` als `expectedUpdatedAt`. Mit `null` fügst du eine Domain nur hinzu, wenn sie noch fehlt. War jemand schneller, erhältst du `409 conflict`. Lies den Eintrag erneut, bevor du entscheidest. Zum Rückgängigmachen sendest du die umgekehrte Änderung mit der neuen Zeitangabe.

## Keywords vergleichen

Für einen bestimmten Markt gibst du `market` und `language` zusammen an. Mit `device` und `location` grenzt du den Vergleich auf ein Gerät und einen Ort ein. Bei gespeicherten Listen kannst du mit `difficultyMin` und `difficultyMax` beide Grenzen der Schwierigkeit setzen. Beide Werte zählen mit. Die Filter gelten auch für den Export über `GET /competitors/export`.

„Nur du“ bezieht sich bei beobachteten Keywords auf die Messung und bei gespeicherten Listen auf alle Seiten, auch über 10.000 Zeilen hinaus. Deine eigenen Treffer zählen nie für einen Wettbewerber. Je Wettbewerber und Keyword zählt die beste Position einschließlich seiner Subdomains. Das gilt auch für neu berechnete Tagessummen. Frühere Summen zählen nur den damaligen Host. Beim Wechsel können sich Werte ohne neue Platzierung ändern.

Wähle für beobachtete Keywords in `competitors_get` die Ansicht `view: "keywords"` und `relation: "onlyUs"`. Unter `relations.onlyUs` siehst du, bei wie vielen Keywords nur du in den gemessenen Treffern erscheinst. Treffer auf Subdomains zählen zum jeweiligen Wettbewerber. Mit `intent` filterst du in `overview`, `topics`, `keywords` und `duel` nach der gespeicherten Suchabsicht. In den Rankings nutzt du `filter.intent`. Das kostet nichts.

Für gespeicherte Listen wählst du `view: "gaps"` oder `GET /keyword-gaps`. Ohne Angabe zeigt `kind` die Lücken mit `missing`. Dort erscheinen nur Wettbewerber. Mit `shared` siehst du gemeinsame Keywords, mit `weaker` den Vorsprung des besten Wettbewerbers und mit `stronger` deinen Vorsprung.

Mit `kind: "exclusive"` findest du Keywords deiner Liste, bei denen kein ausgewählter Wettbewerber erscheint. In jeder Zeile steht unter `own` deine Position. Danach kannst du sortieren. `rivals` bleibt leer und `minRivals` spielt keine Rolle. Dafür brauchst du deine gespeicherte Rangliste und für jeden gewählten Wettbewerber eine vollständige Liste desselben Markts. Ein Ausschnitt deiner eigenen Liste belegt nur die enthaltenen Keywords.

Steht bei `intentCounts` der Wert `null`, zeige einen Strich. Den Grund findest du unter `unavailable`. Bei `no_rivals` fehlen Wettbewerber. Bei `missing_list` nennt `unknown` die Websites ohne Liste. Bei `partial_list` erkennst du unvollständige Wettbewerberlisten in `compared` an `whole: false`. Ohne Freigabe der Kennzahlen meldet der Filter nach Suchabsicht `not_shared`.

Im Duell exportierst du die beobachteten Keywords beider Domains für den gewählten Zeitraum. Zusätzliche Begriffe aus gekauften Lückenlisten exportierst du im Keyword-Vergleich unter **Lücke**. Wählst du dort Wettbewerber aus, gilt die Auswahl auch für Aufgaben aus diesen Lücken. Dafür brauchst du Schreibrecht im aktiven Action Center.

Sobald du mindestens einen Wettbewerber vergleichen kannst, enthält der Export die belegten Treffer. Für `missing` reicht ein Lückenbericht. Für `shared`, `weaker` und `stronger` brauchst du die Ranglisten deiner Website und mindestens eines Wettbewerbers. Für „Nur du“ (`exclusive`) brauchst du deine Liste und vollständige Listen aller gewählten Wettbewerber. Ist kein Vergleich möglich, erhältst du `conflict` (409) mit dem Grund und keine Datei.

Die Antwort nennt unter `missingLists` die Websites ohne Liste, auch wenn dein Filter alle Treffer ausblendet. Bei REST und MCP findest du das Feld unter `data`. Nutze bei MCP `exports_create` mit `view: "file"` und `kind: "competitors.keyword_gaps"`.

Mit `rivals` wählst du Wettbewerber, mit `search` einen Teil des Suchbegriffs und mit `intents` eine oder mehrere Suchabsichten. `intentCounts` zählt alle gefilterten Treffer vor dem Blättern nach `informational`, `navigational`, `commercial`, `transactional` und `unknown`. Behalte beim Blättern die Filter und die Sortierung bei.

Mit Schreibrecht nutzt du `competitors_save` mit `action: "gap_keywords"` oder `POST /keyword-gaps/bulk`. Wähle einzelne `phrases` oder einen `filter` mit Ausnahmen unter `except`. Mit `change` kannst du speichern (`save`), ausblenden (`hide`), einblenden (`show`) oder Aufgaben anlegen (`task`). Für ausgeblendete Treffer setzt du im Filter `hidden: true`. Aufgaben brauchen eine belegte Lücke. Für eine Datei nutzt du `GET /competitors/export` mit `type` gleich `keyword_gaps`, `keywords` oder `duel` und denselben Filtern.

## Fehlende Daten

Fehlen Platzierungen für eine Gruppe, bleibt die Verteilung offen. Die Gesamtzahl der Keywords siehst du weiterhin. Für eine Lücke ohne gemessenes Suchvolumen erhältst du `null`. Bei gemessenen null Suchanfragen oder einer Gruppe ohne Lücken erhältst du `0`.

Für eine Aufgabe aus einer Keyword-Lücke braucht dein Programm Schreibrechte für Wettbewerber und das Action Center. Fehlt eines der Rechte oder ist das Action Center ausgeschaltet, erhält es `forbidden`. Sind beide Rechte vorhanden, aber die Vereinbarung mit dem Datenlieferanten schließt diesen Zugriff aus, erhält es `not_shared`.

`unknown` nennt Wettbewerber ohne gespeicherte Daten für den Vergleich. Sie liegen weder vorn noch hinten. Gemessene Positionen stammen aus dem [Rank Tracking](rankings.md), Traffic und Links sind Schätzungen.

Gekaufte Listen erreichen ein Programm nur, wenn die Vereinbarung mit dem Datenlieferanten es einschließt. Sonst antwortet es mit `not_shared`.

Die Wettbewerbsanalyse vergleicht Platzierungen für den gewählten Markt, die Sprache, das Gerät und auf Wunsch den Standort. Im Duell zählen alle gemessenen Keywords. Am Diagramm siehst du, wie viele Punkte es zeigt. Bei unvollständigen Lückenberichten siehst du, wie viele Treffer gespeichert sind. Ausgeblendete Keywords, ignorierte Linkgeber und Keywords, für die deine Seite inzwischen gefunden wurde, entfallen.

Im Vergleich siehst du standardmäßig bis zu 18 volle Monate für Domains und 12 für Links. Liefert der Anbieter weniger Daten oder hast du eine niedrigere Grenze gesetzt, siehst du entsprechend weniger Monate.

Du kannst die Zahlen für deine Website nach 14 Tagen neu abrufen, für andere Domains nach 30 Tagen und für Links nach 7 Tagen. Monatswerte kannst du im Folgemonat erneuern. Im Kauffenster siehst du Alter und Preis. Wähle die Berichte aus und prüfe die eigene Vorschau. Erst wenn du den Höchstbetrag bestätigst, kaufst du die Berichte. Für denselben Bericht zahlst du am selben Tag nur einmal.

Mit `competitors_site_read` erhältst du den Vergleich als Datei.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                             | Inhalt                                                                         |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `GET` und `POST /competitors`, `GET`, `PATCH` und `DELETE /competitors/{domain}` | Auflisten, hinzufügen, ansehen, ändern und entfernen                           |
| `POST /competitors/bulk`                                                         | Mehrere bestätigen, ausblenden oder entfernen                                  |
| `GET /competitors/overview`, `/competitors/topics`, `/competitors/keywords`      | Nebeneinander im Ganzen, nach Thema, nach Keyword                              |
| `GET /competitors/history`, `/competitors/{domain}/duel`                         | Monate, zwei Domains im Detail                                                 |
| `GET /keyword-gaps`, `POST /keyword-gaps/bulk`                                   | Listen vergleichen, speichern, aus- oder einblenden                            |
| `GET /link-gaps`, `POST /link-gaps/bulk`                                         | Fehlende verlinkende Domains, bewerten                                         |
| `POST /link-gaps/tasks`                                                          | Aufgaben für fehlende verlinkende Domains                                      |
| `POST /competitors/previews`                                                     | Preis für Zahlen und Lücken                                                    |
| `GET /competitors/export`                                                        | Zahlen, Monate, Lücken, Themen, Positionen je Keyword oder ein Duell als Datei |

## Tiefenanalyse

Beginne mit [einem bestätigten Wettbewerber](competitor-study.md). Ein Programm braucht die freigegebenen Quellen und die Rechte für die jeweilige Aktion. Die Analyse ist kostenlos.

| Werkzeug                      | Auswahl                                                                                                | Recht   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------ | ------- |
| `competitors_get`             | `study_plan`, `study_list`, `study_detail`, `study_pages`, `study_notices`, `study_watch_state`        | `read`  |
| `competitors_study`           | `start` liest öffentliche Seiten, `cancel` stoppt weitere Abrufe                                       | `run`   |
| `competitors_save`            | `study_target` bindet eine eigene Seite, `study_watch` und `study_seen` gelten nur für deine Meldungen | `write` |
| `competitors_wording_preview` | Preis für die Formulierung in einer Sprache mit eigenem KI-Zugang                                      | `buy`   |

Unter `/api/v1/sites/{siteId}/competitors/studies` liest du mit GET die Liste mit `host`, mit `/{id}` einen Lauf und mit `/{id}/pages` seine Seiten. Listen unterstützen `fields`, `cursor` und `limit`. Bei langen Antworten liest du den Rest mit `study_detail` und den Paaren aus `section` und `offset` unter `remaining`. Für GET `/plan` und `/watch` gib `host`, `market`, `language`, `device`, `from`, `to` und gewünschte Filter einzeln an. GET `/notices` zeigt ungelesene Meldungen.

POST auf die Grundadresse startet mit `scope` aus `host`, `market`, `period` und `filter` sowie einer neuen `requestId`. Bei einem erneuten Sendeversuch behältst du dieselbe ID. Für eine Wiederholung gib `repeatOf` an. Weitere POST-Wege sind `/{id}/cancel`, `/{id}/target` mit `idea` und `page`, `/watch` mit `scope` und `enabled`, `/{id}/seen` und `/{id}/wording-preview` mit `language`.

Für Aufgaben übergib `ref` als `suggestion` an `actions_save` mit `action: create`. Für Dateien wähle `competitors.export` mit `type: study` und `id`. Fehlende Listen holst du über die bisherigen Preisvorschauen. Käufe laufen über `purchases_confirm`. Außerhalb des vom Eigentümer gesetzten Budgets braucht es deine Freigabe. Ein Programm darf das Budget nicht erweitern.
