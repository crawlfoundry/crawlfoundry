# Zeitpläne, Läufe, Dateien und Papierkorb über MCP und API

Ein [verbundenes Programm](mcp.md) sieht, was von allein läuft, richtet Zeitpläne ein und lässt dich benachrichtigen, wenn sich etwas ändert. Es verfolgt auch laufende Arbeiten, erstellt Dateien und legt Dinge in den Papierkorb. Geld kosten nur Zeitpläne, die etwas messen lassen. Deren Preis siehst du vorher.

Nur wenn deine Verbindung für Zeitpläne kaufen darf, siehst du deren Preisgrenzen, Schätzungen und Kosten. Das gilt auch im Kalender und im Monatsbudget.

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

Bei einer Domainprüfung zeigt dir `cancellable`, ob du sie über die Laufliste stoppen kannst. Dafür braucht deine Verbindung im jeweiligen Bereich das Recht `run`.

Mit `agentId` filterst du `runs_get` bei `view: list` oder `GET /runs` nach einem Agenten. Seine Läufe nennen diese Kennung. Kosten siehst du nur mit dem passenden Recht.

Für Aufträge deiner eigenen Verbindung gib bei `runs_get` mit `view: list` die `id` aus `sites_connection_read` als `connectionId` an. Das gilt auch für `runs_organization_read` mit `view: organization_list`. Du brauchst Leserechte für `sites` und den jeweiligen Bereich. Fremde und unbekannte Kennungen ergeben `not_found`, auch bei gleichem Namen. Wenn sich die Verbindung oder ihre Rechte ändern, beginne wieder auf der ersten Seite.

Mit `origin` filterst du nach Auslöser (`manual`, `schedule` oder `automatic`). Mit `mine=true` siehst du nur die Aufträge der Person, für die die Verbindung arbeitet. Beide Filter gelten auch für die Liste der Organisation.

Das Dashboard zählt einen Auftrag mit mehreren Teilen einmal. Eine Domainprüfung ohne Website erscheint einmal in deiner Organisation. In der Auftragsliste und den Zählern gilt der Zeitraum für den Start aller Auftragsarten. Der Anfang zählt mit, das Ende nicht. Ändert sich ein Lauf, während du die Liste öffnest, lädt sie den aktuellen Stand automatisch.

Mit einer Verbindung übernommene Aufgaben erscheinen auch ohne eigenen Agenten. Recherchekosten siehst du nur mit Kaufrecht. Mit Schreibrecht für die Website und Zugriff auf Backlinks kannst du auch Linkprüfungen anderer Personen stoppen.

Ein Abbruch stoppt weitere Anfragen. Bei der Recherche zahlst du nur für beantwortete Anfragen. Für andere Aufträge gelten die bestätigten Bedingungen. Ist die Zahl versandter Anfragen unbekannt, bleibt sie leer.

`runs_get` mit `view: one` nennt die Kosten eines Laufs. Bei Marktdaten zeigt `chargedCents` je nach Kauf die Abbuchung vom Guthaben oder den Budgetverbrauch in Eurocent. In der Cloud zahlt deine Organisation, mit Connect das Guthaben bei Crawl Foundry. Bei eigenem Zugang ist der Budgetverbrauch keine zusätzliche Abbuchung. `supplierUsd` rechnet ein Datenanbieter direkt mit deinem eigenen Konto ab: `maximum`, wenn es vorher feststand, und `actual`, sobald jeder Beleg da ist. Für Personen ohne Kaufrecht bleibt es leer.

## Kostenlose Zeitpläne

| `kind`           | Was er tut                                                                         |
| ---------------- | ---------------------------------------------------------------------------------- |
| `audit`          | Crawlt die Website                                                                 |
| `reports`        | Erstellt einen Bericht                                                             |
| `search_console` | Wertet die Indexprüfungen der beobachteten Seiten aus                              |
| `watch`          | Sieht sich täglich gespeicherte Messwerte an und meldet nur. Er misst selbst nicht |

`watch` meldet weniger Klicks oder Besuche innerhalb von sieben Tagen, eine Quelle ohne neue Daten, ein lokales Raster, in dem du seltener gefunden wirst, und Aufgaben, die auf einen Menschen warten. Du erfährst es einmal, wenn etwas beginnt, und erst wieder, nachdem es vorbei war.

Für einen kostenlosen Website-Crawl nutzt du `schedules_save` oder REST mit `kind: "audit"`. Mit `"scope": {"mode":"list","maxPages":2,"urls":["/eins","/zwei"],"assets":false}` prüfst du nur diese beiden Pfade. Nutze höchstens 200 verschiedene Pfade dieser Website innerhalb des Seitenlimits. Bei `standard` und `sitemap` kannst du ab zwei Seiten mit `include` und `exclude` jeweils bis zu 20 Ordner wählen. Die Startseite bleibt der Ausgangspunkt. Beim Ändern bleiben ausgelassene Felder erhalten. Mit einer leeren Liste entfernst du beim Wechsel einen vorhandenen Filter oder die bisherige URL-Liste. Du kannst im Zeitplan weder Skripte auf jeder Seite erzwingen noch `sample` wählen. Ungültige Angaben werden vor dem Speichern und vor dem Start abgelehnt.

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

Je Website gibt es für dieselbe Länderauswahl und dasselbe Mindestalter (`market` und `olderThanDays`) nur einen aktiven oder pausierten Kennzahlen-Zeitplan. Bei `already_bought` findest du ihn mit `schedules_list` und kannst ihn ändern. Für ein anderes Land oder Mindestalter kannst du einen zweiten Zeitplan anlegen.

`step` nennt nach der Vorschau das nächste Werkzeug. Bei `change_request` sagt `plan.problems` oder `purchase.state`, was fehlt. `nothing_to_measure` bei `keywords` heißt, dass noch keine Kennzahlen gekauft wurden. Das geht zuerst mit `keyword_data_preview`.

Umbenennen, pausieren, Grenzen senken und Benachrichtigungen ändern geht immer mit `schedules_save`. Einen Zeitplan, den die Verbindung selbst eingerichtet hat, setzt sie auch fort und startet ihn zusätzlich. Was teurer werden kann, und das Fortsetzen von Zeitplänen anderer, beantwortet `use_schedules_preview`: Dann ruft das Programm `schedules_preview` mit `scheduleId` auf und bestätigt den neuen Preis. Setzt ein Mensch den Zeitplan in der App fort, gehört er ihm und belastet das Budget nicht mehr. Ein gelöschter Zeitplan, den ein Programm zurückholt, bleibt pausiert. Kostet er Geld, braucht er außerdem eine neue Vorschau und Bestätigung.

### Hinweise zu Backlinks

Dein Zeitplan behält seinen bisherigen Umfang, bis du eine Änderung bestätigst. Soll er auch bei gekürzten Listen Verluste prüfen, setze in `schedules_preview` den Wert `scope.lostLinks` auf `true`. Gib bei einem bestehenden Zeitplan seine `scheduleId` an. Prüfe Zeilenzahl und Höchstpreis beider Listen unter `plan.linkLists`. Bestätige mit `purchases_confirm`. Mit `false` schaltest du den Zusatzkauf wieder aus.

Beide Listen müssen in deine Grenzen je Lauf, je Monat und insgesamt passen. Reicht das Geld nur für eine, kauft der Lauf keine. Bereits vorhandene Listen vom selben Tag sind kostenlos. Ist die erste Liste vollständig, wird der zweite Betrag wieder frei. Nur bei einer gekürzten Liste ruft der Lauf zusätzlich die verlorenen Links ab.

Reicht dein bestätigter Gesamtbetrag für den nächsten Kauf nicht mehr, pausiert der Zeitplan auch bei einer offenen Bestellung. Du erhältst einen Hinweis. Zum Fortsetzen setze in `schedules_preview` mit deiner `scheduleId` den Wert `resume` auf `true`. Prüfe den Gesamtbetrag und bestätige ihn erneut. Schaltest du die Verlustliste erst nach ihrer Bestellung aus, siehst du beide gelieferten Listen und ihre Kosten im Verlauf.

Wähle `links_lost` für Verluste oder `links_gained` für Zugänge. Mit `value` legst du die Mindestzahl der Domains fest. Jede verweisende Domain zählt einmal. Sie braucht eine Autorität ab 30, einen Spam-Wert unter 60 und darf nicht nur mit Nofollow verlinken. Neue Domains erkennst du nur mit zwei vollständigen Listen.

Wenn die Verlustliste fehlt, bleibt der letzte brauchbare Vergleichstag erhalten. Auch im ersten Auszug nach einer vollständigen Domainliste zählen Verluste mit einem Datum nach deren Messtag. Domains aus der aktuellen Domainliste fallen weg. Beide Listen können Lücken haben. Die Abschlussmeldung nennt gekürzte oder fehlende Listen und sagt dir, wenn kein Vergleich möglich war. [So vergleichst du die Listen](domain-overview.md).

Prüfe mit `automation_site_read` oder `GET /orders/attention` auf der Website fehlende Bestellungen und bekannte Kosten. Prüfe `outage` und die Gründe in `groups`. Fehlt ein Beleg, kläre die ursprüngliche Bestellung vor einem neuen Kauf.

## Dateien

Mit `exports_create` und `view: kinds` listest du die Exporte auf. Ergänze `kind` für die Filterfelder. Mit `view: file` erstellst du die Datei. Ohne Zeitraum gelten die letzten drei Monate. Die `url` gilt 24 Stunden für die angemeldete Person hinter der Verbindung oder denselben REST-Schlüssel. Für gekaufte Daten brauchst du die [Exportfreigabe](market-export.md).

Für alle freigegebenen Websites nutze `automation_organization_read` mit `view: organization_list`, `organization_calendar` oder `organization_budget`. Mit `automation_organization_write` änderst du den Status ihrer Zeitpläne. Für eine Website nutze `automation_site_write` mit `action: schedules_pause`, `schedules_resume`, `alerts_add` oder `alerts_change`. Mit `automation_site_delete` löschst du einen Zeitplan.

## REST-Wege

Diese Wege liegen unter `/api/v1/sites/{siteId}`.

| Weg                                                                                                  | Inhalt                                                   |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `GET`, `POST` und `DELETE /schedules`, `GET` und `PATCH /schedules/{scheduleId}`                     | Auflisten, anlegen, löschen, lesen und ändern            |
| `POST /schedules/preview`, danach `POST /purchases`                                                  | Preis eines bezahlten Zeitplans zeigen, dann einrichten  |
| `POST /schedules/state`, `POST /schedules/{scheduleId}/pause`, `POST /schedules/{scheduleId}/resume` | Pausieren und fortsetzen, viele oder einen               |
| `GET` und `POST /schedules/{scheduleId}/runs`                                                        | Bisherige Läufe, jetzt einen starten                     |
| `POST /schedules/{scheduleId}/alerts`, `PATCH` und `DELETE …/alerts/{alertId}`                       | Benachrichtigungen                                       |
| `GET /schedules/calendar`, `/schedules/budget`, `/schedules/recommendations`                         | Termine, Kosten je Monat, Vorschläge                     |
| `GET /notification-recipients`                                                                       | Personen, die benachrichtigt werden können               |
| `GET /runs`, `/runs/{runId}`, `POST /runs/{runId}/cancel`                                            | Läufe verfolgen und anhalten                             |
| `POST /exports`, `GET /exports/kinds`, `GET /exports/{id}`                                           | Datei erstellen, was sich exportieren lässt, Datei holen |
| `GET` und `POST /trash`, `GET /trash/summary`, `POST /trash/restore`                                 | Papierkorb, was je Bereich und von wem darin liegt       |

Unter `/api/v1/organizations/{organizationId}` nutzt du `GET /schedules`, `GET /schedules/calendar`, `GET /schedules/budget`, `POST /schedules/state` und `POST /exports`. Es zählen nur freigegebene Websites des gewählten Kunden. Bei mehreren Kunden [wählst du eine Website](mcp-sites.md) mit `?site=…`.

Unter derselben Adresse liefert `GET /runs` die Liste und `GET /runs/{runId}` einen Lauf. In MCP nutzt du `runs_organization_read` mit `view: organization_list` oder `view: organization_get`. Mit `POST /runs/{runId}/cancel` oder `runs_organization_run` und `runId` forderst du den Abbruch an.

`GET /runs/{runId}` mit `waitSeconds` bis 25 antwortet, sobald der Lauf endet. Sonst nennt `next.afterSeconds`, wann sich die nächste Frage lohnt.
