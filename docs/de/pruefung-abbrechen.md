# Eine Prüfung abbrechen

[English](../cancel-audit.md)

Öffne den aktuellen Lauf im **Site Audit**. Ältere Läufe findest du unter **Aufträge**. Wähle **Prüfung abbrechen**, prüfe Website und Organisation und bestätige den Abbruch. **Weiterlaufen lassen** und die Escape-Taste schließen den Dialog, ohne einen Abbruch anzufordern.

Nur die Person, die den Lauf gestartet hat, kann ihn abbrechen. Sie braucht weiterhin dieselbe Berechtigung, Prüfungen für diese Website zu starten. Lesezugriff, API-Schlüssel und MCP-Freigaben erlauben keinen Abbruch.

| Anzeige                 | Was passiert                                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Wartet**              | Beim Abbruch werden Reservierung und Platz für einen parallelen Lauf sofort frei. Eine verspätete Zustellung startet diesen Lauf nicht mehr.                                                            |
| **Abbruch angefordert** | Der Worker ruft keine weiteren Seiten ab und beendet den aktuellen Versuch. Eine bereits versendete HTTP-Prüfung zählt weiter zum Tageslimit für Aufträge.                                              |
| **Abgleich läuft**      | Eine Anfrage wurde möglicherweise schon angenommen. Der Worker fragt nur den Status ab. Bis zur Bestätigung oder zum Ablauf von 24 Stunden bleibt der Betrag reserviert.                                |
| **Abgebrochen**         | Frühere Ergebnisse und Arbeitspakete bleiben erhalten. Teilergebnisse werden nicht veröffentlicht. Bestätige eine neue Prüfung separat. Für eine Nachprüfung öffnest du das ursprüngliche Arbeitspaket. |
| **Ungeklärt beendet**   | Nach 24 Stunden wird die Reservierung freigegeben. Ein späterer Beleg bleibt zur Prüfung verfügbar. Er löst weder eine automatische Kundenbelastung noch die Veröffentlichung eines Ergebnisses aus.    |

Eine technische Unterbrechung erscheint als **Fehlgeschlagen** mit dem Grund `interrupted`. Wenn du den Browser schließt, läuft die Prüfung weiter.

## Anfrage aus dem Browser

Sende `POST /api/v1/workspaces/{workspaceId}/operations/{operationId}/cancel` mit der aktuellen Sitzung vom selben Ursprung, `X-Crawl-Session`, `X-Crawl-Access` und dem JSON-Inhalt `{"confirmed":true}`. Der Server liefert den aktuellen Auftrag mit `200`. Seine ID legt den Abbruch eindeutig fest. Eine Wiederholung nach verlorener Antwort kann weder einen späteren Lauf abbrechen noch die Reservierung zweimal freigeben. War der Lauf bereits vor dem Abbruch beendet, antwortet der Server mit `409`. Rufe dann das aktuelle Ergebnis ab.

Auftrag, Dashboard und Verlauf liefern `canCancel` und `cancelRequested`. Prüfe zusätzlich den Status, da ein Abgleich noch laufen kann. Verwende für einen neuen Lauf einen neuen Startschlüssel.
