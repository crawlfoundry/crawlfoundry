# KI-Sichtbarkeit über MCP und API

[Google-Fragen in der Keyword-Recherche](keyword-discovery.md#fragen-finden) zeigen Suchen bei Google. KI-Suchanfragen sind die Suchen eines Modells beim Antworten.

Ein [verbundenes Programm](mcp.md) liest, wie KI-Assistenten über deine Marke sprechen, welche Seiten sie verlinken und wo nur Wettbewerber genannt werden. Es pflegt Fragen, Themen und Markennamen. Lesen und Ändern sind kostenlos. Es kann die Assistenten auch jetzt fragen, nach einer Vorschau mit dem Preis.

Wähle bei `ai_checks_get` die Ansicht `check`. Bei der Prüfung von Erwähnungen gehört unter `mentions.gaps` jeder Wert in `months` zum Monat an derselben Stelle in `monthKeys` (JJJJ-MM). Bei `null` ist der Monat unbekannt. Fehlende Monate lässt du als Lücke stehen. Ältere Prüfungen haben keine Monatsangaben.

Mit `ai_visibility_save` und `action=from_keywords` oder `POST /api/v1/sites/{siteId}/ai/prompts/from-keywords` beobachtest du 1 bis 200 `keywordIds` aus `keywords_list` mit `filter.question=true`. Gib für neue Fragen `brand` an, wenn keine eigene Marke bekannt ist. `topic` ist optional. Du brauchst `read` für Keywords und `write` für KI-Sichtbarkeit. Ein laufender bezahlter Zeitplan erfordert zusätzlich `buy`.

Es startet keine Messung. `done` und `same` nennen neue und bereits beobachtete Fragen. `refused` nennt `keywordId` und `reason`. `watched`, `limit` und `schedules` zeigen Anzahl, Grenze und Kosten je Lauf vor und nach der Änderung. Mit beiden Leserechten liefert `ai_prompts_list` in der Ansicht `prompt` bei einem Treffer `keyword` mit `id` und `lists`.

## So fragst du

- „Wie sichtbar sind wir in ChatGPT, Gemini und Perplexity im Vergleich zu unseren Wettbewerbern?“
- „Bei welchen Fragen fehlen wir und welche Seiten verlinken die Antworten dort?“
- „Frag ChatGPT und Gemini meine zehn wichtigsten Fragen.“
- „Leg unter dem Thema Gartenhäuser zehn Fragen an.“

## Werkzeuge

| Werkzeug                   | Was es tut                                                                                                                                                                                                                                                                                                          | Recht   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `ai_visibility_get`        | `summary` Überblick, `share_of_voice` Anteil gegenüber Wettbewerbern, `results` jede Frage gegen jeden Assistenten, `changes` Veränderungen, `topics` Themen, `brand`, `competitors`, `providers` Assistenten, `brand_report`                                                                                       | `read`  |
| `ai_prompts_list`          | Fragen mit ihrem neuesten Ergebnis, eine Frage (`prompt`) mit ihrem Verlauf, `suggestions` für neue                                                                                                                                                                                                                 | `read`  |
| `ai_visibility_save`       | `prompt_add`, `prompt_change` und `prompt_bulk` für Fragen, `topic_rename` und `topic_mark` für Themen, `answer_add` für eine Antwort, die jemand in einem Assistenten gelesen hat, `brand` für Schreibweisen deiner Marke, `competitor_adopt` zählt bestätigte Wettbewerber mit, `competitor_change` benennt einen | `write` |
| `ai_answers`               | Antworten mit Auszug, eine `answer` im Wortlaut, frühere Einzelfragen als `explorations`. Seiten (`cited_pages`) und Domains (`cited_domains`), die Antworten verlinken, und die Fragen dahinter (`cited_questions`)                                                                                                | `read`  |
| `ai_checks_get`            | Gekaufte Einzelprüfungen beliebiger Domains, Marken oder Fragen                                                                                                                                                                                                                                                     | `read`  |
| `ai_preview`               | Zeigt den Preis für gespeicherte Fragen (`questions`), eine neue Prüfung (`check`) oder eine Einzelfrage an eigene Modelle (`exploration`). Kauft nichts.                                                                                                                                                           | `buy`   |
| `ai_exploration_reconcile` | Prüft den Beleg einer Einzelfrage anhand der Auftragsnummer.                                                                                                                                                                                                                                                        | `buy`   |

Ein laufender bezahlter Zeitplan stellt, was gerade beobachtet wird. Um eine solche Frage in die Beobachtung aufzunehmen oder herauszunehmen, braucht ein Programm deshalb `buy`. Die Antwort nennt die Kosten des nächsten Laufs und die bestätigte Grenze.

`topics` nennt zu jedem Thema, wie viel es zählt und wie oft Menschen danach suchen. `weightPercent` ist sein Anteil an allen gezählten Antworten. `searchesPerMonth` zählt die Suchvolumen der gespeicherten Keywords mit demselben Thema zusammen. Es ist null, solange keines bekannt ist, und ändert nie das Gewicht. `worthWorkFor` sagt, warum sich bei einem schwachen Anteil Arbeit lohnt: viele Antworten (`answers`), viele Suchen (`searches`) oder beides. `interval` ergänzt den Verlauf.

`important` steht bei Themen, die jemand als wichtig markiert hat. Als Filter zeigt `topics` damit nur diese. `topic_mark` setzt die Markierung oder nimmt sie weg und nennt in `changed`, wo sich etwas geändert hat. Gewicht, Anteil und `worthWorkFor` bleiben davon unberührt.

Eine Änderung an einem Thema gibt `promptIds` zurück, die umgezogenen Fragen. Mit `prompt_bulk` in `ai_visibility_save` bekommen sie ihr altes Thema wieder.

In `results` wählt `state` Fragen aus, und jeder Assistent einer solchen Frage bleibt stehen. Mit `not_mentioned` findest du Fragen, die mindestens ein Assistent ohne dich beantwortet, während ein anderer dich nennen kann. Zu jedem Assistenten stehen die genannten Wettbewerber und die verlinkten Seiten.

Gib bei `answer_add` oder `POST /ai/answers` die sichtbare Antwort in `text` ein. Bei `visible_text_required` kopiere den Antworttext erneut.

`origin` sagt, woher eine Antwort kommt. Eine Antwort über die Schnittstelle eines Modells ist nicht das, was Menschen in der App sehen.

Lies die Preise mit `ai_visibility_get`, `view: check_terms` und `checkKind`. Die verbindliche Vorschau liefert `ai_preview`. Für Wettbewerber und Antworten nutzt du `ai_visibility_site_delete` mit `action: competitor_delete` oder `answer_delete`. Mit `ai_visibility_site_write`, `competitor_restore` oder `answer_restore` und derselben `competitorId` oder `answerId` holst du sie zurück.

## Jetzt fragen

Für ein Thema nutzt du `ai_preview` mit `action=topic`, `topic` und `rows` (1 bis 100) oder `POST /ai/topics/preview` unter der Website. Ohne `market` und `language` gelten Land und Sprache der Website. Prüfe vor der Bestätigung Grundpreis und Preis je Antwort. Die Nummer findest du über `ai_checks_get` mit `view=list` und `kind=mentions`. Die Liste und `GET /ai-checks` zeigen alle Prüfungen, die deine Verbindung für den gewählten Kunden lesen darf. Mit `websiteId` grenzt du die Liste auf eine Website ein. Nutze dann `view=questions` mit der Nummer in `check` oder `GET /ai-checks/{check}/questions` unter der Organisation. Für die nächste Seite übergibst du `page.next` als `cursor`. Jede Zeile enthält `question`, `platform`, monatliches `volume`, `cited` und bis zu zehn `sources`. Unbekanntes Suchvolumen und Verweise ohne Quellen bleiben `null`.

Bei einer einzelnen Frage gilt für einen Assistenten ohne Antwort `answered=false` und `cited=null`. Bei geprüfter Domain bedeutet `cited=false`, dass er geantwortet hat, ohne die Domain als Quelle zu nennen.

### Eigene Modelle einmal fragen

Mit Kaufrecht (`buy`) nutzt du `ai_preview` mit `action=exploration` oder `POST /ai/explorations/preview` unter der Website. Gib die Frage als `text`, die Marke als `brand` und die Modelle als `providers` an, etwa `["openai","gemini"]`. Land und Sprache kommen von der Website, wenn du sie weglässt. Wähle je Auftrag nur einen Zahler. Vorschau und Freigabe zeigen dir unter `exploration` die Frage, die Marke, das Land, die Sprache und die Modelle in der Reihenfolge der Preiszeilen. Prüfe den Preis und übergib die gespeicherte `previewId` an `purchases_confirm` oder `POST /purchases`. Der Auftrag braucht ein passendes Budget oder deine Zustimmung. Die Frage bleibt im Verlauf der Aufträge. Sie kommt weder in die gespeicherten Fragen noch in einen Zeitplan.

Die erste Nummer in `runs` ist die `explorationId`. Mit Leserecht (`read`) findest du frühere Nummern und Modelle über `ai_answers` mit `view=explorations` oder `GET /ai/explorations`. Solange die Modelle antworten, siehst du `running=true` und eine leere Liste `results`.

Lies eine Antwort mit `ai_answers`, `view=exploration`, `explorationId` und `provider` oder über `GET /ai/explorations/{explorationId}/{provider}`. Für mehr Text übergibst du `textNext` als `textFrom`, für weitere Zitate und Quellen `linksNext` als `linksFrom`. Bei `null` bist du jeweils am Ende. Fehlt die Freigabe zur Weitergabe, erhältst du `not_shared`.

Bei `unresolved` prüfst du mit Kaufrecht den Beleg über `ai_exploration_reconcile` mit `explorationId` oder `POST /ai/explorations/{explorationId}/reconcile` mit einem leeren Objekt. Nur der ursprüngliche Auftrag wird geprüft. Die bestehende Reservierung kann dabei einmal abgerechnet werden. Fehlt der Nachweis weiterhin, bleibt der Beleg offen. Bestelle nicht erneut.

`ai_preview` nennt den Preis, bevor etwas gekauft wird. `purchases_confirm` bestellt genau das innerhalb [des Budgets](mcp.md#budget-und-einkäufe) oder fragt dich.

- `questions` stellt gespeicherte Fragen: benannte, ein Thema, alle beobachteten oder das, was ein früherer Lauf ohne Antwort ließ. `providers` wählt die Assistenten. `ai_visibility_get` mit `view: providers` nennt sie mit Preis, Währung und Zahler.
- Die Posten nennen den üblichen Preis einer Antwort. `longer_answers` hält zurück, was längere Antworten zusätzlich kosten können. Alle Posten zusammen ergeben `maximumCents`, und `expectedCents` ist der Preis ohne diese Reserve. Was davon nicht gebraucht wird, wird wieder frei.
- `maxCents` ist der höchste Betrag. Die Vorschau zeigt dann, wie viele der Fragen hineinpassen.
- `check` stellt eine neue Frage, ohne sie zu speichern. Die Prüfung gehört zu dieser Website, und deren Grenzen gelten.
- Eine Antwort auf eine gespeicherte Frage wird einen Tag lang kostenlos wiederverwendet, eine vollständige Prüfung sieben Tage. `project_context` nennt in der Ansicht `purchases` beides und bis wann es aktuell ist. Erneut fragen mit `fresh` braucht immer die Freigabe eines Menschen.
- Mit eigenem Konto bei einem Anbieter stehen die Preise in US-Dollar, und der Anbieter stellt die Rechnung.

Nicht jeder Assistent spricht jede Sprache. Die Vorschau lehnt dann mit `language_not_offered` ab. Ist gar keine Quelle eingerichtet, lautet die Antwort [`not_configured`](errors.md#not_configured).

## Seiten hinter den Antworten

Mit `mentioned=false` zeigt `ai_answers` mit `view: cited_pages` nur die Seiten hinter Antworten, die deine Marke auslassen. Über diese Seiten kann sie hineinkommen.

## Fehlende Daten

Antworten haben vier Herkünfte: die Apps, die Suche, die Schnittstellen der Modelle und eigene Einträge ohne bekannte Quelle. Nur die Ansicht `measurements` zählt sie gemeinsam. Ohne `origin` bekommst du die mit den meisten Antworten.

Bei einem Datenlieferanten gekaufte Antworten, darunter die der Apps und von Google, erreichen ein Programm nur, wenn die Vereinbarung es einschließt. Sonst steht in `missing` `not_shared` mit den betroffenen Assistenten. Nach einer Änderung an den Schreibweisen zählt `waiting` die gespeicherten Antworten, die noch neu gezählt werden.

Nutze `ai_visibility_site_read` mit `view: runs`, `run` oder `export`. Mit `ai_visibility_site_run` brichst du einen Lauf ab. Eine Frage löschst du mit `ai_visibility_site_delete` und `action: prompt_delete`. Mit `ai_visibility_site_write` und `action: prompt_restore` stellst du sie wieder her. Das gleiche Muster gilt für `answer` und `competitor`. Mit `ai_visibility_site_delete` und `action: topic_clear` entfernst du ein Thema von allen Fragen. Fragen und Antworten bleiben erhalten.

Eine Prüfung des Teams brichst du mit `ai_visibility_organization_run` ab. Mit `ai_visibility_organization_delete` löschst du sie und mit `ai_visibility_organization_write` stellst du sie wieder her.

## REST-Pfade

Die Pfade der Tabelle beginnen mit `/api/v1/sites/{siteId}/ai`. Für die Kaufbestätigung gilt der angegebene vollständige Pfad.

| Pfad                                                                                                        | Inhalt                                                                                |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /summary`, `/share-of-voice`, `/results`, `/changes`, `/topics`, `/providers`                          | Zahlen und Assistenten                                                                |
| `GET` und `PATCH /brand`, `GET /brand-report`                                                               | Eigene Marke, jedes Modell zu einer Marke                                             |
| `GET` und `POST /competitors`, `PATCH` und `DELETE /competitors/{competitorId}` und `POST …/restore`        | Mitgezählte Wettbewerber                                                              |
| `GET` und `POST /prompts`, `GET`, `PATCH` und `DELETE /prompts/{promptId}` und `POST …/restore`             | Fragen                                                                                |
| `GET /prompts/suggestions`, `POST /prompts/bulk`                                                            | Ideen, viele ändern                                                                   |
| `PATCH /topics/{from}`, `DELETE /topics/{topic}`, `PATCH /topics`                                           | Thema umbenennen oder auflösen, als wichtig markieren                                 |
| `GET` und `POST /answers`, `GET` und `DELETE /answers/{answerId}` und `POST …/restore`, `GET /explorations` | Antworten                                                                             |
| `GET /explorations/{explorationId}/{provider}`                                                              | Text und Quellen einer Antwort in Seiten                                              |
| `POST /explorations/preview`, `POST /explorations/{explorationId}/reconcile`                                | Preis für eigene Modelle oder Beleg zum Auftrag prüfen                                |
| `GET /citations`, `/citations/domains`, `/citations/questions`                                              | Verlinkte Seiten und Domains                                                          |
| `GET /runs`, `/runs/{runId}`, `POST …/cancel`                                                               | Läufe mit Fortschritt und Kosten                                                      |
| `POST /runs/preview`, `POST /checks/preview`                                                                | Preis einer Befragung jetzt, danach bestätigt `POST /api/v1/sites/{siteId}/purchases` |
| `GET /export`                                                                                               | Eine Auswahl als Datei                                                                |

Prüfungen gehören zur Organisation, deshalb beginnen ihre Pfade mit `/api/v1/organizations/{organizationId}/ai-checks`. `GET` listet sie auf, `GET /{check}` öffnet eine über ihre Nummer, `POST /{check}/cancel` stoppt sie, `DELETE /{check}` und `POST /{check}/restore` führen in den Papierkorb und zurück, `GET /{check}/export` macht eine Datei.

## Vorauswahl und gemeinsame Messungen

Mit `ai_visibility_get` liest du `defaults` und `measurements`. Für `measurements` begrenzt `days` den Zeitraum und `rowLimit` jede Liste auf 1 bis 100 Einträge. `total` nennt die volle Zahl. Die Anteile je Assistent und Marke gehören zur aktuellen Messung, mit `split=all` zu jeder. `current` nennt diese Messung, `comparison` die eine frühere für alle Veränderungen. `asked` und `answers` zeigen Lücken. Antworten, die in der App bleiben müssen, stehen in `missing`. `ai_visibility_save` mit `action=defaults` und `providers` speichert die Vorauswahl. Eine leere Liste setzt sie zurück. Über die API nutzt du GET und PUT auf `/ai/defaults` sowie GET auf `/ai/measurements`.

Vier weitere Ansichten lesen dieselbe Messung:

| Ansicht              | GET                          | Inhalt                                                                                                                                                                                                |
| -------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `measured_questions` | `/ai/measurements/questions` | Jede Frage bei jedem Assistenten mit Stand, neuester Antwort, Platz und Vergleich. `show` filtert nach `missing`, `won`, `lost` und `open`. `promptId` mit `course=true` ergänzt jede frühere Antwort |
| `measured_topics`    | `/ai/measurements/topics`    | Anteil, Veränderung, führende Marke und Suchen je Thema. `topic` ergänzt den Verlauf jeder Marke                                                                                                      |
| `measured_sources`   | `/ai/measurements/sources`   | Seiten oder mit `level=domains` Websites mit Anteil und Veränderung. Filter: `owner`, `kind`, `assistant`, `domain` und `search`                                                                      |
| `measured_source`    | `/ai/measurements/source`    | Die Fragen und Antworten hinter der Seite oder Website in `item`                                                                                                                                      |

Für die Quellen der letzten Messung nutze `ai_visibility_get` mit `view: export_sources` oder `POST /ai/measurements/sources/export` unter der Website. Für Seiten über 30 Tage sende `{"selection":{"days":30,"view":"pages"}}`. Übergib `page.next` als `cursor` für die nächste Seite.

Während eines Laufs zeigt `measured_questions` jede Antwort, sobald sie da ist. `state` ist `waiting`, `asking`, `counting`, `answered`, `failed` oder `unresolved`, und `reason` nennt den Grund einer fehlenden Antwort, etwa `balance`, wenn das Guthaben beim Anbieter aufgebraucht ist. Frage dafür nicht erneut, sondern lies später noch einmal. `provisional` kennzeichnet Antworten eines Laufs, der noch nicht fertig ist.

Für neue Fragen gibst du bei `ai_preview` mit `action=questions` oder POST `/ai/runs/preview` neben `providers` eine Liste `drafts` mit je `id` (neue UUID), `text`, `brand`, `market`, `language`, `tracked` und optional `topic` an. Du brauchst Schreib- und Kaufrecht. Erst die bestätigte Bestellung speichert die Fragen. Gibt es eine Frage schon, nennt `duplicate` ihre `id` in `fields`. Ein laufender bezahlter Zeitplan fragt neue beobachtete Fragen ab seinem nächsten Lauf mit, bis zu seinem bestätigten Limit. Wiederhole `purchases_confirm` nur mit derselben `previewId`. Bei einem höheren Preis zeigt `preview_outdated` den neuen Höchstbetrag in `newMaximumCents`.

## Themenprüfung für die Recherche

Nutze `ai_preview` mit `action=topic` oder `POST /ai/topics/preview`. Ergänze `research` mit der Nummer einer Recherche dieser Website und optional `engine` mit `google` oder `chatgpt`. Ohne `engine` gilt ein Abruf für beide. Du brauchst `buy` für `research` und `ai_visibility`. Land und Sprache müssen zur Recherche passen. Bei diesen Abfragen sind 1 bis 250 Zeilen möglich. `fresh=true` ist ausgeschlossen. Ohne `research` und ohne `engine` sind höchstens 100 Zeilen möglich.

`emptyCents` nennt den Preis bei null Treffern. Bestätige über `purchases_confirm` mit derselben `previewId`. Die gleiche Abfrage ist 30 Tage kostenlos. `volumeKind` unterscheidet `google_searches` und `ai_estimate` bei einzelnen Antworten. Ältere Themenprüfungen führen die Zahl beider Arten unter `volume`.

Bei `state=check_unavailable` gibt es keinen Kauf zu bestätigen. Unter `existingCheck.reason` steht der Grund. Bei `running` wartest du und rufst die Vorschau später erneut auf. Bei `not_shared` bitte den Inhaber, die Freigabe zu prüfen. Mit Leserecht siehst du die Nummer unter `existingCheck.number`. Unter `running` findest du mit Leserecht die Kennung des laufenden Auftrags. Kauft jemand dieselben Fragen, während du auf Freigabe wartest, meldet `purchases_confirm` den Grund `already_bought` und kauft sie nicht erneut.

Die Fragenliste zeigt mit `answerTruncated=true` einen gekürzten Antworttext und mit `sourcesTruncated=true` eine gekürzte Quellenliste an. Bei älteren Lieferungen können beide Angaben fehlen. Die Fragenliste zählt unlesbare und doppelte Zeilen unter `skipped`. Bei teilweise lesbaren Lieferungen zahlst du für die gelieferten Zeilen.

Bei einem gekürzten Text nutze `ai_checks_get` mit `view: page`, `check`, `module` und `page`. Beginne mit Seite 1. Für eine einzelne Frage gilt `module: promptAnswers`. Den REST-Pfad findest du unter [Werkzeuge](tools.md).

[Content-Vergleiche mit MCP und API](mcp-content.md)
