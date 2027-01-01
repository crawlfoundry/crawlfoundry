# Berichte über MCP und API

Ein [verbundenes Programm](mcp.md) erstellt Berichte aus gespeicherten Daten. Es kann Texte schreiben, einen Link teilen und bei eingerichtetem Versand E-Mails senden. Neue Adressen bestätigst du selbst.

Erstellen, Teilen und Versenden kosten nichts. Ein Bericht kauft nie Daten.

## Antworten der Kunden

Mit Leserecht für Berichte nutzt du `reports_get` mit `view: answers` und `reportId` oder `GET /api/v1/sites/{siteId}/reports/{reportId}/answers`. Du siehst Person, Ausgabe, Zeitpunkt und Art der Antwort. REST liefert auch den Fragetext. Über MCP bleibt er mit `null` leer, damit keine Frage an ein Modell geht. Das gilt auch für den Export `reports.list` der Organisation. Nur Kunden mit eigenem Zugang können [auf einen freigegebenen Bericht antworten](account.md).

## So fragst du

- „Erstell den Monatsbericht für Oktober mit meinem Logo, schreib eine kurze Zusammenfassung für den Kunden und schick ihn an die üblichen Empfänger.“
- „Hat der Kunde den letzten Bericht geöffnet?“
- „Mach aus diesem Bericht eine Vorlage nur mit Rankings und Google-Suche.“

## Werkzeuge

Wähle `work` in `chapters` für **Erledigte Arbeit**. Mit `rows: 24` liest du die ganze angezeigte Tabelle über REST oder MCP. Sie enthält im Zeitraum erledigte Aufgaben und weiterhin offene Schritte, die bis zum Ende des Zeitraums angelegt wurden. Du siehst Nummer, Thema, eine betroffene Seite und vorhandene Ergebnisse. Namen, interne Texte und Kosten bleiben privat. Ohne Einträge entfällt das Kapitel. Für jede Aufgabe brauchst du auch Zugriff auf ihre Belege. Fehlt der Zugriff später, bleibt das gespeicherte Kapitel verborgen oder die Freigabe endet.

Bei einer Messung siehst du je Aufgabe die Google-Klicks in den 28 Tagen davor und danach. Ist einer der Zeiträume unvollständig, siehst du den Grund. Fertige Ergebnisse zählen zum Zeitraum, in dem sie vorlagen. Da mehrere Aufgaben dieselbe Seite betreffen können, gibt es keine Summe über alle Aufgaben.

| Werkzeug        | Was es tut                                                                                                                                                                                                                                                                                                                                                                          | Recht   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `reports_get`   | Berichte (`list`), Vorlagen (`templates`) und Empfänger (`recipients`). Ein Bericht mit Texten und Zahlen (`content`), seine Links (`links`), sein Versand (`deliveries`) und Kundenzugang (`release`), eine Vorlage (`template`). Vor einem neuen zeigt `options`, welche Kapitel im Zeitraum Daten haben, `preview` alle Zahlen mit den üblichen Empfängern, `brand` das Branding | `read`  |
| `reports_save`  | Erstellt einen Bericht, ändert einen Entwurf oder kopiert einen Bericht. Speichert auch Vorlagen und das Branding der Website und schlägt ein Branding aus der Website vor. Schlägt Empfänger vor oder entfernt sie                                                                                                                                                                 | `write` |
| `reports_share` | Erstellt einen öffentlichen Link, widerruft Links und beendet den Kundenzugang                                                                                                                                                                                                                                                                                                      | `write` |
| `reports_send`  | Verschickt einen Bericht jetzt oder später, sagt eine geplante Mail ab, legt Empfänger geplanter Berichte fest                                                                                                                                                                                                                                                                      | `write` |

In den Papierkorb kommen Berichte mit `items_delete`, zurück mit `items_restore`. Dateien wie PDF kommen von `exports_create`, regelmäßige Berichte von `schedules_save`.

Mit `reports_save` und `action: copy` kopierst du einen Bericht. `suggest_brand` schlägt eine Gestaltung vor, `reset_brand` setzt sie zurück. Mit `reports_share` und `action: end_client` beendest du den Kundenzugriff. Nur eine Person kann ihn erneut freigeben.

## Was ein Programm schreiben kann

Es wählt Kapitel, Reihenfolge, Layout und Schwerpunkt und schreibt Einleitung, Überschriften, Zusammenfassungen und Empfehlungen. Die Zahlen kommen immer von Crawl Foundry und lassen sich nicht ändern. Ein fertiger Bericht ändert sich nur als Kopie.

Die automatischen Texte richten sich an deinen Kunden. Sie sprechen niemanden direkt an und passen deshalb zu du und Sie.

Ein Kapitel, das leer bleibt, steht mit seinem Grund in `missing`, bei `options`, `preview` und nach dem Erstellen: Niemand hat gemessen, zum Vergleichen gibt es erst eine Messung, nichts hat sich verändert oder die gewählte Tiefe lässt es weg. `search.previous` steht für Zahlen ohne Vergleich, `search.table` für ein Kapitel ohne seine Tabelle, denn Suchanfragen und Kanäle sind nur für Zeiträume gespeichert, die als Ganzes gelesen wurden.

Standardmäßig vergleichst du Klicks und Besuche mit dem gleich langen Zeitraum davor. Eine Vorlage aus einem Bericht behält auch die Auswahl „Vorjahr“ oder „Kein Vergleich“. Regelmäßige Monatsberichte vergleichen mit dem Kalendermonat davor. Fehlen für den gewählten Vergleich passende Werte zu Suchanfragen, Seiten oder Kanälen, steht bei der Änderung ein Strich. Die Zahlen sind für dieselben Tage die von `search_performance`, `visitors`, `rankings_get` und `sites_overview`. `depth: changes` zeigt nur Zahlen, die sich gegenüber vorher verändert haben.

Hat die Installation keinen Druckdienst, wird ein PDF mit `not_configured` abgelehnt. Den Bericht gibt es als HTML, CSV, XLSX und JSON.

### E-Mail-Versand

Prüfe `way` in der Vorschau, der Empfängerliste oder im Versandverlauf. Bei `connect` verschickt [Connect](connect.md#kundenberichte) den Link erst nach Zustimmung des Empfängers. Dafür muss die öffentliche Adresse deiner Installation bestätigt sein. Bei `smtp` hat dein eigener Mailserver Vorrang und du kannst eine Notiz oder ein PDF mitsenden. In Listen bedeutet `null`, dass kein Versand möglich ist.

Für eine einzelne geplante E-Mail gilt auf beiden Wegen die Ortszeit deines Browsers. Entfällt die Uhrzeit bei der Zeitumstellung, wähle eine andere.

### PDF mit eigenem Mailserver anhängen

Wähle **PDF anhängen** schon beim Erstellen, beim späteren Versand oder wenn du die Empfänger neuer Ausgaben festlegst. Du siehst den Schalter nur, wenn du Berichte drucken kannst. Den Link kannst du zurückziehen, ein verschicktes PDF nicht.

Setze bei `reports_send` für `send` oder `editions` oder in der passenden REST-Anfrage `pdf: true`. Gib die Auswahl bei `confirm` erneut an. Wenn du sie änderst, musst du noch einmal bestätigen. Nur `pdf: true` braucht den Druckdienst. Fehlt er, erhältst du `not_configured`. Bei `editions` behältst du die bisherige Auswahl, wenn du `pdf` weglässt. Mit `pdf: false` schaltest du den Anhang aus.

Die Mail enthält immer den Link zur freigegebenen Fassung. Änderst du danach den Bericht, geht nur der Link raus. Das gilt auch, wenn der Druck scheitert, die Freigabe für das PDF fehlt, das PDF größer als 7 MB ist oder der Mailserver die Nachricht wegen ihrer Größe ablehnt. Sperrst du eine Adresse vor dem Versand, erhalten die anderen freigegebenen Empfänger ihre Mail weiterhin. Im Versandverlauf steht der Grund je Adresse unter `pdfFailure` (`print_failed`, `not_shared` oder `too_large`). Ziehst du den Link vor dem Versand zurück, geht die Mail nicht raus. Ist die Zustellung unklar, frag vor dem erneuten Versand beim Empfänger nach.

Ohne Zeitraum gilt der letzte volle Monat. Dein Branding ist von selbst dabei. Das Standard-Branding aller Kunden ändern nur Menschen, ein Programm nur das seiner Website.

Lange Kurven zeigen den Tagesdurchschnitt der gemessenen Tage. Fehlen einzelne Besuchszahlen, bleibt eine Lücke. Fehlen sie im ganzen Zeitraum, zeigt die Kurve stattdessen Seitenaufrufe. Unter gekürzten Tabellen steht, wie viele Zeilen du siehst. Eine Kopie behält Logo, Farben und Einstellungen.

Regelmäßige Ausgaben behalten den gewählten Wettbewerber. Gibt es ihn nicht mehr, nennt der Bericht den Wechsel zum zuletzt bearbeiteten Wettbewerber.

## Versenden braucht zwei Schritte

`reports_save` verwaltet Adressen mit `propose_recipients` und `remove_recipient`. Der erste Aufruf von `reports_send` mit `send` für freigegebene Adressen verschickt nichts. Er zeigt Empfänger, Betreff und Bericht und liefert in `confirm` einen Code. Das Programm zeigt dir das und wiederholt den Aufruf mit dem Code erst nach deinem Ja. Der Code endet, sobald sich Bericht, Empfänger oder Text ändern.

Nur bestätigte Adressen bekommen Post. Eine neue Adresse wartet, bis ein Mensch sie einmal auf der Berichtsseite erlaubt. Die Antwort enthält den Link dorthin.

Nennst du niemanden, geht der Bericht an die Empfänger der letzten Mail. Vor der ersten Mail geht er an die bestätigten Adressen, wenn es höchstens fünf sind.

Wenn du Berichte verwaltest, kannst du Links erstellen, einzelne E-Mails senden und die Empfänger regelmäßiger Berichte festlegen. Den Rhythmus kannst du schon mit Bearbeitungsrecht einstellen. Verlierst du dieses Recht, stoppt der Versand für deinen Zeitplan. Ohne gültigen Link geht keine E-Mail hinaus.

Sind gekaufte Daten im Zeitraum gesperrt, darf der Überblick nur Zahlen aus sichtbaren Kapiteln wiederholen. Eigene Texte, Notizen und nächste Schritte im Überblick verhindern dann das Teilen. Den automatischen Überblick kannst du teilen, wenn sich Zahlen und Text aus sichtbaren Kapiteln ableiten lassen.

Unter **Ausgaben** siehst du den Versandstand und den Grund für eine Ablehnung. Ohne eingerichteten E-Mail-Versand wartet eine Ausgabe bis zu einem Tag. Bei vollem Postausgang versucht Crawl Foundry den geplanten Versand automatisch erneut. Der Versandverlauf zeigt, welche Adressen noch warten oder keine E-Mail bekommen haben. Nach einem Verbindungsfehler kannst du den Versand im selben Fenster erneut versuchen. Dieselbe Bestätigung zeigt bei einer Ablehnung wieder den Grund und löst keine zweite E-Mail aus.

## Links

Mit `reports_share` und `action: end_client` oder `DELETE /reports/{reportId}/release` entfernst du den Bericht aus dem Kundenzugang. Nur eine Person kann ihn erneut freigeben. Einen öffentlichen Link widerrufst du getrennt mit `action: revoke`.

Aktive Links stehen zuerst. Falls du den Link von Hand kopieren musst, siehst du einen Hinweis. Wenn du ihn widerrufst, verschwindet er aus dem Kopierfeld. Ältere Links zeigen weiter die ursprünglichen Tabellen ohne Gesamtzahl der Zeilen. Scheitert das Öffnen, versuche es direkt auf der Seite erneut. Nach zu vielen Passwortversuchen siehst du die Wartezeit.

Ein öffentlicher Link endet nach 90 Tagen, wenn du nichts anderes wählst. Seine Adresse steht einmal in der Antwort, die ihn erstellt. Crawl Foundry speichert sie nicht und kann sie nicht noch einmal zeigen. Ist sie verloren, erstelle einen neuen Link. Den Kundenzugang zu einem Bericht öffnet nur ein Mensch.

## Gekaufte Daten

Ein Bericht kann gekaufte Daten enthalten, zum Beispiel gemessene Rankings oder Backlinks. Ein Programm sieht sie nur, wenn deine Vereinbarung mit dem Datenlieferanten verbundene Programme einschließt. Sonst stehen diese Kapitel in `missing` mit dem Grund `not_shared`. Sie fehlen dann auch in neuen Berichten und Dateien, die ein Programm erstellt. Einen öffentlichen Link kann es für einen Bericht mit solchen Kapiteln nicht erstellen. Berichte aus der App bleiben vollständig.

Mit einer gültigen Vereinbarung für Kundenberichte kannst du gekaufte Rankings mit dem Kunden dieser Website teilen. Neue Links gelten für diesen Kunden. Gib sie nur an ihn weiter. Jede E-Mail-Adresse muss freigegeben sein und zu einer Person mit Kundenzugriff auf diese Website gehören. Beim Öffnen prüfen wir den Zugriff erneut. Alte Links zu gekauften Daten ohne Kundenzuordnung bleiben gesperrt. Der Überblick darf nur Zahlen aus den enthaltenen Kapiteln zeigen.

Eine geänderte Einleitung, geänderte Kapitel und Abschnitte mit **Eigener Text** können gekaufte Zahlen enthalten. Als eigener Text zählen auch geänderte Titel, E-Mail-Notizen und ältere Texte, deren Herkunft sich am gespeicherten Bericht nicht prüfen lässt. Konnte der Bericht gekaufte Daten dieser Website aus dem Berichtszeitraum verwenden, muss die Vereinbarung für den Kunden alle diese Daten abdecken. Anonyme Links und E-Mails an andere Empfänger sind dann gesperrt. Ohne solche Daten kannst du eigene Texte frei teilen. Abgelehnte Sendungen siehst du auch beim Sofortversand im Verlauf. Für angemeldete Kunden gelten die bisherigen Regeln.

Gekaufte Backlinks kommen erst in einen Bericht, wenn der Betreiber der Installation sie für Berichte an Kunden freigegeben hat, auch in der App. Bis dahin lautet der Grund `not_shared`, und ein weiterer Kauf ändert daran nichts. Danach zeigt das Kapitel die verweisenden Domains am neuesten gespeicherten Tag des Zeitraums gegenüber dem Stand davor, den größten Verlust zuerst.

Neue Kapitel brauchen außerdem das Leserecht des Bereichs, aus dem ihre Daten kommen. Sonst lautet der Grund `no_right`.

Mit `reports_site_read` erhältst du eine Datei. Mit `reports_site_delete` löschst du einen Bericht und mit `reports_site_write` stellst du ihn wieder her. Für das Team bietet `reports_organization_read` die Auswahl `view: team_list`, `team_templates` und `team_template`. Bei `reports_organization_write` wählst du `action: team_create_template`, `team_update_template` oder `team_restore_template`. Mit `reports_organization_delete` löschst du eine Teamvorlage.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                                                  | Inhalt                                             |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `GET /reports`, `GET /reports/{reportId}`                                                             | Berichte auflisten und lesen                       |
| `GET /reports/options`, `POST /reports/preview`                                                       | Kapitel mit Daten und eine Vorschau                |
| `POST /reports`, `PATCH /reports/{reportId}`, `POST /reports/{reportId}/copies`                       | Erstellen, einen Entwurf ändern, kopieren          |
| `DELETE /reports/{reportId}`, `POST /reports/{reportId}/restore`                                      | 30 Tage Papierkorb und zurück                      |
| `GET /reports/{reportId}/export`                                                                      | Als PDF, HTML, CSV, Excel oder JSON                |
| `GET` und `POST /reports/{reportId}/links`, `DELETE /reports/{reportId}/links/{linkId}`               | Öffentliche Links auflisten, erstellen, widerrufen |
| `GET` und `DELETE /reports/{reportId}/release`                                                        | Kundenzugang lesen und beenden                     |
| `GET` und `POST /reports/{reportId}/deliveries`, `DELETE /reports/{reportId}/deliveries/{deliveryId}` | Mails auflisten, versenden und geplante absagen    |
| `PUT /reports/{reportId}/editions`                                                                    | Wer die geplanten Ausgaben bekommt                 |
| `GET` und `POST /report-recipients`, `DELETE /report-recipients/{recipientId}`                        | Empfänger auflisten, vorschlagen und entfernen     |
| `GET` und `POST /report-templates`, `GET` und `PATCH /report-templates/{templateId}`                  | Vorlagen auflisten, erstellen, lesen und ändern    |
| `GET`, `PATCH` und `DELETE /report-brand`, `POST /report-brand/suggestions`                           | Branding der Website und ein Vorschlag dafür       |

`GET /reports` und `/report-templates` gibt es auch unter `/api/v1/organizations/{organizationId}`. Vorlagen löschen und zurückholen geht dort.

- `reports_site_read` mit `view: plan` und `reportId` liest `GET /reports/{reportId}/plan`.
- `view: schedule` und `reportId` zeigen mit `GET /reports/{reportId}/schedule` den Zeitplan und die letzten 50 Ausgaben mit Zeitraum, Stand und bei entsprechender Berechtigung dem Versandstand. Mit `documentId` öffnest du die fertige Ausgabe.
- `view: shared` listet `GET /reports/shared` ab `page: 1` auf. Nutze `view: shared_report` und den gewählten `key` für `GET /reports/shared/{key}`.
- Mit `reports_send`, `action: cancel`, `reportId` und `deliveryId` sagst du einen geplanten Versand ab. Bereits verschickte E-Mails kannst du nicht zurückholen.
