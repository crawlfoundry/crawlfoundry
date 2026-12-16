# Revocable daily reports

## English

An explicit consent schedules one read-only report per connection at a fixed UTC time. PostgreSQL stores the consent and latest attempt. A bounded pg-boss delivery contains only a random ID. The worker marks the matching due record ready. Only the server process has the installation's connection key. It checks the current site, membership, module, account and epoch on each request, including Google token exchange. This does not create a user session or give workers access to account secrets.

A claim advances to the next UTC slot and shares the normal 90-second measurement lease. Missing days coalesce into the latest slot. A stopped request cannot publish. After a crash the UI shows an interruption and the same slot stays consumed. Replacing a connection or restoring a backup clears consent. Losing actual access invalidates the consent even after re-entry. Changes to unrelated modules or site assignments leave it valid.

## Deutsch

Eine ausdrückliche Freigabe erlaubt pro Verbindung täglich einen lesenden Abruf zu einer festen UTC-Zeit. PostgreSQL speichert die Freigabe und den letzten Versuch. Die begrenzte Zustellung über pg-boss enthält nur eine zufällige Kennung. Der Hintergrunddienst markiert den fälligen Datensatz. Nur der Server besitzt den Schlüssel für die Verbindungen. Vor jeder Anfrage einschließlich des Google-Tokenaustauschs prüft er Website, Mitgliedschaft, Modul, Konto und Installation. Er erzeugt keine Benutzersitzung. Der Hintergrunddienst erhält keine Zugangsdaten.

Beim Start wird der nächste UTC-Termin eingetragen. Die gemeinsame Sperre für manuelle und automatische Messungen gilt 90 Sekunden. Versäumte Termine werden zusammengefasst. Ein abgebrochener Abruf kann keine Ergebnisse mehr speichern. Nach einem Absturz zeigt die Oberfläche die Unterbrechung an. Der Termin wird nicht erneut ausgeführt. Ein Austausch der Verbindung oder die Wiederherstellung eines Backups löscht die Freigabe. Ein tatsächlicher Rechteverlust macht die Freigabe auch nach Wiedereintritt ungültig. Änderungen an anderen Modulen oder der Zuordnung anderer Websites lassen sie bestehen.
