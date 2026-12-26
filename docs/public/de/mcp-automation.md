# Zeitpläne, Läufe, Dateien und Papierkorb über MCP und API

Ein [verbundenes Programm](mcp.md) sieht, was von allein läuft, richtet Zeitpläne ein und lässt dich benachrichtigen, wenn sich etwas ändert. Es verfolgt auch laufende Arbeiten, erstellt Dateien und legt Dinge in den Papierkorb. Geld kosten nur Zeitpläne, die etwas messen lassen. Deren Preis siehst du vorher.

## So fragst du

- „Sag mir Bescheid, wenn die Klicks von Google um mehr als 20 Prozent fallen oder keine Zahlen mehr kommen.“
- „Miss meine Rankings jede Woche für höchstens 5 € im Monat und sag mir Bescheid, wenn etwas um mehr als fünf Plätze fällt.“
- „Halte Suchvolumen und Klickpreise meiner Keywords aktuell.“
- „Was läuft auf meinen Websites von allein, was kostet es diesen Monat, und was ist zuletzt gescheitert?“

## Werkzeuge

| Werkzeug            | Was es tut                                                                                                                                        | Recht    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `schedules_list`    | Zeitpläne, ihre Läufe, Kalender, Kosten, Vorschläge und mögliche Empfänger                                                                        | `read`   |
| `schedules_preview` | Zeigt, was ein Zeitplan für Rankings, Kennzahlen, Backlinks oder KI-Antworten kostet. Kauft nichts                                                | `buy`    |
| `schedules_save`    | `create` legt kostenlose Zeitpläne an, `change` ändert Zeitpläne und ihre Benachrichtigungen, `set_state` pausiert bis zu 100 oder setzt sie fort | `write`  |
| `schedules_run`     | Startet einen zusätzlichen Lauf innerhalb der Grenzen des Zeitplans                                                                               | `run`    |
| `alerts_delete`     | Löscht eine Benachrichtigung endgültig                                                                                                            | `delete` |
| `runs_get`          | Stand, Fortschritt, Kosten und Ergebnis von Crawls, Bestellungen, Messungen, Fragen an KI-Systeme und Agenten                                     | `read`   |
| `runs_cancel`       | Hält an, was noch nicht gesendet ist                                                                                                              | `run`    |
| `exports_create`    | Schreibt eine ganze Liste als CSV, Excel oder JSON                                                                                                | `read`   |
| `items_delete`      | Legt bis zu 100 Dinge einer Art in den Papierkorb, mit einem Ergebnis je Eintrag                                                                  | `delete` |
| `items_restore`     | Zeigt den Papierkorb und holt Dinge innerhalb von 30 Tagen zurück                                                                                 | `write`  |

`items_delete` mit `kind: "automation.schedule"` und `ids` beendet Zeitpläne. Domain-Pläne und Raster mit laufender Messung enden ohne Papierkorb (`ended`). Gelöschte Raster holt `items_restore` mit `local.grid` zurück.

Die ersten sechs brauchen ihr Recht bei **Zeitpläne**. Bei Läufen, Dateien und Papierkorb zählt das Recht im Bereich der Sache: Wer nur Website-Prüfungen lesen darf, sieht hier nur Website-Prüfungen. Sein letztes Ergebnis zeigt ein Zeitplan nur einer Verbindung, die den gemessenen Bereich lesen darf.

`runs_get` mit `view: one` nennt die Kosten eines Laufs. `chargedCents` geht vom Guthaben ab. `supplierUsd` rechnet ein Datenanbieter direkt mit deinem eigenen Konto ab: `maximum`, wenn es vorher feststand, und `actual`, sobald jeder Beleg da ist. Für Personen ohne Kaufrecht bleibt es leer.

## Kostenlose Zeitpläne

| `kind`           | Was er tut                                                                         |
| ---------------- | ---------------------------------------------------------------------------------- |
| `audit`          | Crawlt die Website                                                                 |
| `reports`        | Erstellt einen Bericht                                                             |
| `search_console` | Wertet die Indexprüfungen der beobachteten Seiten aus                              |
| `watch`          | Sieht sich täglich gespeicherte Messwerte an und meldet nur. Er misst selbst nicht |

`watch` meldet weniger Klicks oder Besuche innerhalb von sieben Tagen, eine Quelle ohne neue Daten, ein lokales Raster, in dem du seltener gefunden wirst, und Aufgaben, die auf einen Menschen warten. Du erfährst es einmal, wenn etwas beginnt, und erst wieder, nachdem es vorbei war.

## Zeitpläne, die Geld kosten

| `kind`          | Was er kauft                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------- |
| `rankings`      | Die Plätze der beobachteten Keywords, üblich jede Woche                                      |
| `keywords`      | Suchvolumen und andere Kennzahlen neu, sobald gekaufte Werte zu alt sind, üblich jeden Monat |
| `backlinks`     | Die Liste der Domains, die auf die Website verweisen                                         |
| `ai_visibility` | Antworten von KI-Systemen auf die beobachteten Fragen                                        |

Ein solcher Zeitplan ist ein Kauf in zwei Schritten:

1. `schedules_preview` zeigt Umfang und Termine und die Höchstbeträge je Lauf, je Monat und insgesamt samt Ende. Nötig ist nur `kind`. Was niemand nennt, wählt der Server, und `plan.chosen` zählt es auf. Ohne genanntes Ende endet der Zeitplan mit dem Budget der Verbindung, sonst nach zwölf Monaten.
2. `purchases_confirm` richtet ihn ein. Passt der ganze Betrag ins [Budget der Verbindung](mcp.md), läuft er sofort. Sonst bekommst du einen Link und gibst ihn frei. Danach fragt niemand mehr, bis er endet.

So sieht das Budget einen Zeitplan: Jeder Lauf zählt wie ein Kauf und muss unter die Grenze je Kauf passen. Die Grenze je Monat muss ins Budget für 30 Tage passen und der ganze Betrag in das, was insgesamt übrig ist. Ein täglicher Zeitplan über 45 € startet deshalb auch bei 2 € je Kauf ohne Rückfrage, solange das Budget 45 € hergibt. Reicht das Guthaben nicht für alle Läufe, nennt `missingCents` den fehlenden Betrag. Ein Lauf ohne Guthaben fällt aus. `runsPerMonth.planned` nennt die höchste Laufzahl in einem Kalendermonat bis zum Planende, `covered` die davon bezahlbaren Läufe.

`step` nennt nach der Vorschau das nächste Werkzeug. Bei `change_request` sagt `plan.problems` oder `purchase.state`, was fehlt. `nothing_to_measure` bei `keywords` heißt, dass noch keine Kennzahlen gekauft wurden. Das geht zuerst mit `keyword_data_preview`.

Umbenennen, pausieren, Grenzen senken und Benachrichtigungen ändern geht immer mit `schedules_save`. Einen Zeitplan, den die Verbindung selbst eingerichtet hat, setzt sie auch fort und startet ihn zusätzlich. Was teurer werden kann, und das Fortsetzen von Zeitplänen anderer, beantwortet `use_schedules_preview`: Dann ruft das Programm `schedules_preview` mit `scheduleId` auf und bestätigt den neuen Preis. Setzt ein Mensch den Zeitplan in der App fort, gehört er ihm und belastet das Budget nicht mehr. Ein gelöschter Zeitplan, den ein Programm zurückholt, bleibt pausiert. Kostet er Geld, braucht er außerdem eine neue Vorschau und Bestätigung.

## Dateien

`exports_create` mit `view` gleich `kinds` nennt jede Liste und was sie braucht, zusammen mit `kind` auch die Felder ihres Filters. Ohne Zeitraum gelten die letzten drei Monate. Die Datei bleibt 24 Stunden. Nur die Person hinter der Verbindung kann sie öffnen, angemeldet bei Crawl Foundry im Browser. Ein Programm mit REST-Schlüssel kann sie auch mit demselben Schlüssel holen. Eine Liste mit gekauften Daten wird nur zur Datei, wenn die [Vereinbarung mit dem Lieferanten](market-export.md) es erlaubt.

## REST-Wege

Diese Wege liegen unter `/api/v1/sites/{siteId}`.

| Weg                                                                              | Inhalt                                                   |
| -------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `GET`, `POST` und `DELETE /schedules`, `GET` und `PATCH /schedules/{scheduleId}` | Auflisten, anlegen, löschen, lesen und ändern            |
| `POST /schedules/preview`, danach `POST /purchases`                              | Preis eines bezahlten Zeitplans zeigen, dann einrichten  |
| `POST /schedules/state`, `/schedules/{scheduleId}/pause`, `/resume`              | Pausieren und fortsetzen, viele oder einen               |
| `GET` und `POST /schedules/{scheduleId}/runs`                                    | Bisherige Läufe, jetzt einen starten                     |
| `POST /schedules/{scheduleId}/alerts`, `PATCH` und `DELETE …/alerts/{alertId}`   | Benachrichtigungen                                       |
| `GET /schedules/calendar`, `/schedules/budget`, `/schedules/recommendations`     | Termine, Kosten je Monat, Vorschläge                     |
| `GET /notification-recipients`                                                   | Personen, die benachrichtigt werden können               |
| `GET /runs`, `/runs/{runId}`, `POST /runs/{runId}/cancel`                        | Läufe verfolgen und anhalten                             |
| `POST /exports`, `GET /exports/kinds`, `GET /exports/{id}`                       | Datei erstellen, was sich exportieren lässt, Datei holen |
| `GET` und `POST /trash`, `GET /trash/summary`, `POST /trash/restore`             | Papierkorb, was je Bereich und von wem darin liegt       |

Unter `/api/v1/organizations/{organizationId}` gibt es `/schedules`, `/schedules/calendar`, `/schedules/budget`, `/schedules/state`, `/runs` und `/exports` für alle Websites der Verbindung.

`GET /runs/{runId}` mit `waitSeconds` bis 25 antwortet, sobald der Lauf endet. Sonst nennt `next.afterSeconds`, wann sich die nächste Frage lohnt.
