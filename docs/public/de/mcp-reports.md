# Berichte über MCP und API

Ein [verbundenes Programm](mcp.md) erstellt Kundenberichte aus deinen gespeicherten Daten, schreibt die Texte, teilt sie per Link und verschickt sie per Mail. Wer Post bekommt, entscheidest du.

Erstellen, Teilen und Versenden kosten nichts. Ein Bericht kauft nie Daten.

## So fragst du

- „Erstell den Monatsbericht für Oktober mit meinem Logo, schreib eine kurze Zusammenfassung für den Kunden und schick ihn an die üblichen Empfänger.“
- „Hat der Kunde den letzten Bericht geöffnet?“
- „Mach aus diesem Bericht eine Vorlage nur mit Rankings und Google-Suche.“

## Werkzeuge

| Werkzeug        | Was es tut                                                                                                                                                                                                                                                                                                                                                                          | Recht   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `reports_get`   | Berichte (`list`), Vorlagen (`templates`) und Empfänger (`recipients`). Ein Bericht mit Texten und Zahlen (`content`), seine Links (`links`), sein Versand (`deliveries`) und Kundenzugang (`release`), eine Vorlage (`template`). Vor einem neuen zeigt `options`, welche Kapitel im Zeitraum Daten haben, `preview` alle Zahlen mit den üblichen Empfängern, `brand` das Branding | `read`  |
| `reports_save`  | Erstellt einen Bericht, ändert einen Entwurf oder kopiert einen Bericht. Speichert auch Vorlagen und das Branding der Website und schlägt ein Branding aus der Website vor. Schlägt Empfänger vor oder entfernt sie                                                                                                                                                                 | `write` |
| `reports_share` | Erstellt einen öffentlichen Link, widerruft Links und beendet den Kundenzugang                                                                                                                                                                                                                                                                                                      | `write` |
| `reports_send`  | Verschickt einen Bericht jetzt oder später, sagt eine geplante Mail ab, legt Empfänger geplanter Berichte fest                                                                                                                                                                                                                                                                      | `write` |

In den Papierkorb kommen Berichte mit `items_delete`, zurück mit `items_restore`. Dateien wie PDF kommen von `exports_create`, regelmäßige Berichte von `schedules_save`.

## Was ein Programm schreiben kann

Es wählt Kapitel, Reihenfolge, Layout und Schwerpunkt und schreibt Einleitung, Überschriften, Zusammenfassungen und Empfehlungen. Die Zahlen kommen immer von Crawl Foundry und lassen sich nicht ändern. Ein fertiger Bericht ändert sich nur als Kopie.

Die automatischen Texte richten sich an deinen Kunden. Sie sprechen niemanden direkt an und passen deshalb zu du und Sie.

Ein Kapitel, das leer bleibt, steht mit seinem Grund in `missing`, bei `options`, `preview` und nach dem Erstellen: Niemand hat gemessen, zum Vergleichen gibt es erst eine Messung, nichts hat sich verändert oder die gewählte Tiefe lässt es weg. `search.previous` steht für Zahlen ohne Vergleich, `search.table` für ein Kapitel ohne seine Tabelle, denn Suchanfragen und Kanäle sind nur für Zeiträume gespeichert, die als Ganzes gelesen wurden.

Klicks und Besuche vergleichen mit dem gleich langen Zeitraum davor, ein regelmäßiger Monatsbericht mit dem Kalendermonat davor. Die Zahlen sind für dieselben Tage die von `search_performance`, `visitors`, `rankings_get` und `sites_overview`. `depth: changes` zeigt nur Zahlen, die sich gegenüber vorher verändert haben.

Hat die Installation keinen Druckdienst, wird ein PDF mit `not_configured` abgelehnt. Den Bericht gibt es als HTML, CSV, XLSX und JSON.

Ohne Zeitraum gilt der letzte volle Monat. Dein Branding ist von selbst dabei. Das Standard-Branding aller Kunden ändern nur Menschen, ein Programm nur das seiner Website.

## Versenden braucht zwei Schritte

`reports_save` verwaltet Adressen mit `propose_recipients` und `remove_recipient`. Der erste Aufruf von `reports_send` mit `send` für freigegebene Adressen verschickt nichts. Er zeigt Empfänger, Betreff und Bericht und liefert in `confirm` einen Code. Das Programm zeigt dir das und wiederholt den Aufruf mit dem Code erst nach deinem Ja. Der Code endet, sobald sich Bericht, Empfänger oder Text ändern.

Nur bestätigte Adressen bekommen Post. Eine neue Adresse wartet, bis ein Mensch sie einmal auf der Berichtsseite erlaubt. Die Antwort enthält den Link dorthin.

Nennst du niemanden, geht der Bericht an die Empfänger der letzten Mail. Vor der ersten Mail geht er an die bestätigten Adressen, wenn es höchstens fünf sind.

## Links

Ein öffentlicher Link endet nach 90 Tagen, wenn du nichts anderes wählst. Seine Adresse steht einmal in der Antwort, die ihn erstellt. Crawl Foundry speichert sie nicht und kann sie nicht noch einmal zeigen. Ist sie verloren, erstelle einen neuen Link. Den Kundenzugang zu einem Bericht öffnet nur ein Mensch.

## Gekaufte Daten

Ein Bericht kann gekaufte Daten enthalten, zum Beispiel gemessene Rankings oder Backlinks. Ein Programm sieht sie nur, wenn deine Vereinbarung mit dem Datenlieferanten verbundene Programme einschließt. Sonst stehen diese Kapitel in `missing` mit dem Grund `not_shared`. Sie fehlen dann auch in neuen Berichten und Dateien, die ein Programm erstellt. Einen öffentlichen Link kann es für einen Bericht mit solchen Kapiteln nicht erstellen. Berichte aus der App bleiben vollständig.

Gekaufte Backlinks kommen erst in einen Bericht, wenn der Betreiber der Installation sie für Berichte an Kunden freigegeben hat, auch in der App. Bis dahin lautet der Grund `not_shared`, und ein weiterer Kauf ändert daran nichts. Danach zeigt das Kapitel die verweisenden Domains am neuesten gespeicherten Tag des Zeitraums gegenüber dem Stand davor, den größten Verlust zuerst.

Neue Kapitel brauchen außerdem das Leserecht des Bereichs, aus dem ihre Daten kommen. Sonst lautet der Grund `no_right`.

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
