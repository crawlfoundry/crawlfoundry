# KI-Sichtbarkeit über MCP und API

Ein [verbundenes Programm](mcp.md) liest, wie KI-Assistenten über deine Marke sprechen, welche Seiten sie verlinken und wo nur Wettbewerber genannt werden. Es pflegt Fragen, Themen und Markennamen. Lesen und Ändern sind kostenlos. Es kann die Assistenten auch jetzt fragen, nach einer Vorschau mit dem Preis.

Wähle bei `ai_checks_get` die Ansicht `check`. Bei der Prüfung von Erwähnungen gehört unter `mentions.gaps` jeder Wert in `months` zum Monat an derselben Stelle in `monthKeys` (JJJJ-MM). Bei `null` ist der Monat unbekannt. Fehlende Monate lässt du als Lücke stehen. Ältere Prüfungen haben keine Monatsangaben.

## So fragst du

- „Wie sichtbar sind wir in ChatGPT, Gemini und Perplexity im Vergleich zu unseren Wettbewerbern?“
- „Bei welchen Fragen fehlen wir und welche Seiten verlinken die Antworten dort?“
- „Frag ChatGPT und Gemini meine zehn wichtigsten Fragen.“
- „Leg unter dem Thema Gartenhäuser zehn Fragen an.“

## Werkzeuge

| Werkzeug             | Was es tut                                                                                                                                                                                                                                                                                                          | Recht   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `ai_visibility_get`  | `summary` Überblick, `share_of_voice` Anteil gegenüber Wettbewerbern, `results` jede Frage gegen jeden Assistenten, `changes` Veränderungen, `topics` Themen, `brand`, `competitors`, `providers` Assistenten, `brand_report`                                                                                       | `read`  |
| `ai_prompts_list`    | Fragen mit ihrem neuesten Ergebnis, eine Frage (`prompt`) mit ihrem Verlauf, `suggestions` für neue                                                                                                                                                                                                                 | `read`  |
| `ai_visibility_save` | `prompt_add`, `prompt_change` und `prompt_bulk` für Fragen, `topic_rename` und `topic_mark` für Themen, `answer_add` für eine Antwort, die jemand in einem Assistenten gelesen hat, `brand` für Schreibweisen deiner Marke, `competitor_adopt` zählt bestätigte Wettbewerber mit, `competitor_change` benennt einen | `write` |
| `ai_answers`         | Antworten mit Auszug, eine `answer` im Wortlaut, frühere Einzelfragen als `explorations`. Seiten (`cited_pages`) und Domains (`cited_domains`), die Antworten verlinken, und die Fragen dahinter (`cited_questions`)                                                                                                | `read`  |
| `ai_checks_get`      | Gekaufte Einzelprüfungen beliebiger Domains, Marken oder Fragen                                                                                                                                                                                                                                                     | `read`  |
| `ai_preview`         | Zeigt, was gespeicherte Fragen (`questions`) jetzt oder eine neue Einzelfrage (`check`) kosten. Kauft nichts                                                                                                                                                                                                        | `buy`   |

Ein laufender bezahlter Zeitplan stellt, was gerade beobachtet wird. Um eine solche Frage in die Beobachtung aufzunehmen oder herauszunehmen, braucht ein Programm deshalb `buy`. Die Antwort nennt die Kosten des nächsten Laufs und die bestätigte Grenze.

`topics` nennt zu jedem Thema, wie viel es zählt und wie oft Menschen danach suchen. `weightPercent` ist sein Anteil an allen gezählten Antworten. `searchesPerMonth` zählt die Suchvolumen der gespeicherten Keywords mit demselben Thema zusammen. Es ist null, solange keines bekannt ist, und ändert nie das Gewicht. `worthWorkFor` sagt, warum sich bei einem schwachen Anteil Arbeit lohnt: viele Antworten (`answers`), viele Suchen (`searches`) oder beides. `interval` ergänzt den Verlauf.

`important` steht bei Themen, die jemand als wichtig markiert hat. Als Filter zeigt `topics` damit nur diese. `topic_mark` setzt die Markierung oder nimmt sie weg und nennt in `changed`, wo sich etwas geändert hat. Gewicht, Anteil und `worthWorkFor` bleiben davon unberührt.

Eine Änderung an einem Thema gibt `promptIds` zurück, die umgezogenen Fragen. Mit `prompt_bulk` in `ai_visibility_save` bekommen sie ihr altes Thema wieder.

In `results` wählt `state` Fragen aus, und jeder Assistent einer solchen Frage bleibt stehen. Mit `not_mentioned` findest du Fragen, die mindestens ein Assistent ohne dich beantwortet, während ein anderer dich nennen kann. Zu jedem Assistenten stehen die genannten Wettbewerber und die verlinkten Seiten.

`origin` sagt, woher eine Antwort kommt. Eine Antwort über die Schnittstelle eines Modells ist nicht das, was Menschen in der App sehen.

## Jetzt fragen

`ai_preview` nennt den Preis, bevor etwas gekauft wird. `purchases_confirm` bestellt genau das innerhalb [des Budgets](mcp.md#budget-und-einkäufe) oder fragt dich.

- `questions` stellt gespeicherte Fragen: benannte, ein Thema, alle beobachteten oder das, was ein früherer Lauf ohne Antwort ließ. `providers` wählt die Assistenten. `ai_visibility_get` mit `view: providers` nennt sie mit Preis, Währung und Zahler.
- Die Posten nennen den üblichen Preis einer Antwort. `longer_answers` hält zurück, was längere Antworten zusätzlich kosten können. Alle Posten zusammen ergeben `maximumCents`, und `expectedCents` ist der Preis ohne diese Reserve. Was davon nicht gebraucht wird, wird wieder frei.
- `maxCents` ist der höchste Betrag. Die Vorschau zeigt dann, wie viele der Fragen hineinpassen.
- `check` stellt eine neue Frage, ohne sie zu speichern. Die Prüfung gehört zu dieser Website, und deren Grenzen gelten.
- Eine Antwort auf eine gespeicherte Frage wird einen Tag lang kostenlos wiederverwendet, eine vollständige Prüfung sieben Tage. `project_context` nennt in der Ansicht `purchases` beides und bis wann es aktuell ist. Erneut fragen mit `fresh` braucht immer die Freigabe eines Menschen.
- Mit eigenem Konto bei einem Anbieter stehen die Preise in US-Dollar, und der Anbieter stellt die Rechnung.

Nicht jeder Assistent spricht jede Sprache. Die Vorschau lehnt dann mit `language_not_offered` ab. Ist gar keine Quelle eingerichtet, lautet die Antwort [`not_configured`](errors.md).

## Seiten hinter den Antworten

Mit `mentioned=false` zeigt `ai_answers` mit `view: cited_pages` nur die Seiten hinter Antworten, die deine Marke auslassen. Über diese Seiten kann sie hineinkommen.

## Fehlende Daten

Antworten haben vier Herkünfte: die Apps, die Suche, die Schnittstellen der Modelle und eigene Einträge ohne bekannte Quelle. Nur die Ansicht `measurements` zählt sie gemeinsam. Ohne `origin` bekommst du die mit den meisten Antworten.

Bei einem Datenlieferanten gekaufte Antworten, darunter die der Apps und von Google, erreichen ein Programm nur, wenn die Vereinbarung es einschließt. Sonst steht in `missing` `not_shared` mit den betroffenen Assistenten. Nach einer Änderung an den Schreibweisen zählt `waiting` die gespeicherten Antworten, die noch neu gezählt werden.

## REST-Pfade

Alle Pfade außer denen der Prüfungen stehen unter `/api/v1/sites/{siteId}/ai`.

| Pfad                                                                                                        | Inhalt                                                          |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `GET /summary`, `/share-of-voice`, `/results`, `/changes`, `/topics`, `/providers`                          | Zahlen und Assistenten                                          |
| `GET` und `PATCH /brand`, `GET /brand-report`                                                               | Eigene Marke, jedes Modell zu einer Marke                       |
| `GET` und `POST /competitors`, `PATCH` und `DELETE /competitors/{competitorId}` und `POST …/restore`        | Mitgezählte Wettbewerber                                        |
| `GET` und `POST /prompts`, `GET`, `PATCH` und `DELETE /prompts/{promptId}` und `POST …/restore`             | Fragen                                                          |
| `GET /prompts/suggestions`, `POST /prompts/bulk`                                                            | Ideen, viele ändern                                             |
| `PATCH` und `DELETE /topics/{topic}`, `PATCH /topics`                                                       | Thema umbenennen oder auflösen, als wichtig markieren           |
| `GET` und `POST /answers`, `GET` und `DELETE /answers/{answerId}` und `POST …/restore`, `GET /explorations` | Antworten                                                       |
| `GET /citations`, `/citations/domains`, `/citations/questions`                                              | Verlinkte Seiten und Domains                                    |
| `GET /runs`, `/runs/{runId}`, `POST …/cancel`                                                               | Läufe mit Fortschritt und Kosten                                |
| `POST /runs/preview`, `POST /checks/preview`                                                                | Preis einer Befragung jetzt, danach bestätigt `POST /purchases` |
| `GET /export`                                                                                               | Eine Auswahl als Datei                                          |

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

Während eines Laufs zeigt `measured_questions` jede Antwort, sobald sie da ist. `state` ist `waiting`, `asking`, `counting`, `answered`, `failed` oder `unresolved`, und `reason` nennt den Grund einer fehlenden Antwort, etwa `balance`, wenn das Guthaben beim Anbieter aufgebraucht ist. Frage dafür nicht erneut, sondern lies später noch einmal. `provisional` kennzeichnet Antworten eines Laufs, der noch nicht fertig ist.

Für neue Fragen gibst du bei `ai_preview` mit `action=questions` oder POST `/ai/runs/preview` neben `providers` eine Liste `drafts` mit je `id` (neue UUID), `text`, `brand`, `market`, `language`, `tracked` und optional `topic` an. Du brauchst Schreib- und Kaufrecht. Erst die bestätigte Bestellung speichert die Fragen. Gibt es eine Frage schon, nennt `duplicate` ihre `id` in `fields`. Ein laufender bezahlter Zeitplan fragt neue beobachtete Fragen ab seinem nächsten Lauf mit, bis zu seinem bestätigten Limit. Wiederhole `purchases_confirm` nur mit derselben `previewId`. Bei einem höheren Preis zeigt `preview_outdated` den neuen Höchstbetrag in `newMaximumCents`.
