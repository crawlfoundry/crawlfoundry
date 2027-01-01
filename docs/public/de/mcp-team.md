# Ausgaben und Aktivität über MCP und API

Ein [verbundenes Programm](mcp.md) sagt dir, was deine Websites gekostet haben und wer wann was getan hat. Es sieht nur die Websites, die zur Verbindung gehören. Alles hier ist nur lesend und kostenlos.

Fehlt deiner Verbindung das Kaufrecht für den Bereich eines Auftrags, bleiben Kosten, reservierter Betrag und Rechnung des Anbieters leer. Das gilt auch für Dateien und für Summen, die diesen Auftrag enthalten. Die Zahl der Aufträge siehst du weiterhin.

## So fragst du

- „Was hat garten.example diesen Monat gekostet, verglichen mit dem letzten?“
- „Welche Crawls und Messungen sind letzte Woche fehlgeschlagen?“
- „Wer kann diese Aufgabe übernehmen?“

## Werkzeuge

| Werkzeug        | Ansichten                                                                                                | Recht  |
| --------------- | -------------------------------------------------------------------------------------------------------- | ------ |
| `team_spending` | `spending` Summen und Verlauf, `purchases` einzelne Aufträge, `balance`, `limits`, `invoices`, `billing` | `read` |
| `team_activity` | `days` je Tag, `timeline` einzeln, `members` Personen mit ihren Websites                                 | `read` |

- Guthaben und Grenzen der ganzen Organisation sieht eine Verbindung mit Kaufrecht. Für Rechnungen und Monatsausgaben je Person musst du die ganze Organisation freigeben. Steht im Namen eine E-Mail-Adresse, bleibt der Name in den Monatsausgaben leer.
- Entfernst du eine Website aus der Verbindung, sieht das Programm deren Aufrufe und Änderungen auch rückwirkend nicht mehr unter `/me/activity`. In der App bleibt dein Protokoll erhalten.
- Die Person hinter der Verbindung braucht für Ausgaben ein Finanzrecht und für die Aktivität die Rolle Admin oder Inhaber, wie in der App.
- Was ein Programm ändert, steht unter dem Namen seiner Verbindung, zusammen mit der Person, deren Zugang es nutzt. Deine Aktivität in der App zeigt dasselbe. Diese Einträge stammen aus dem Protokoll der Verbindung, das 90 Tage aufbewahrt wird.
- In der Aktivitätsliste siehst du keine E-Mail-Adressen und keine alten oder neuen Einstellungen. Grenzen, Guthaben und Personen änderst du in der App.
- Beträge sind Cent in Euro. `providerUsd` ist der Betrag, den ein Datenanbieter direkt mit deinem eigenen Konto abrechnet. Bei Käufen vom Guthaben und über Connect sowie für eine Verbindung ohne Kaufrecht ist er `null`.

Mit `group=customer` gruppierst du die Ausgaben nach der heutigen Zuordnung der freigegebenen Websites. `key` ist die Kundennummer oder `none`. Bei `view=limits` enthält `items` nur die Grenzen der Organisation und der Websites. In der eigenen Liste `customers` steht unter `customer` die Kundennummer vollständig freigegebener Kunden. Du kannst diese Grenzen hier nur lesen.

Ohne Kaufrecht siehst du hier keine Geldbudgets und keinen Geldverbrauch für Websites und Kunden. Die Grenzen für Aufträge und Seiten bleiben sichtbar.

Beim Herunterladen von Ausgaben und Aktivitäten prüfen wir deine Rechte für die Organisation und die Websites erneut. Haben sich deine Rechte geändert, erstelle die Datei für die Websites neu, die du noch sehen darfst. Erstelle auch Dateien neu, die vor dieser Prüfung entstanden sind.

Wähle für eine Datei mit Ausgaben oder Aktivität `team_organization_read` mit `view: spending_export` oder `activity_export`. Für eine Liste über die freigegebenen Websites nutzt du `exports_organization_read` oder `POST /exports` unter der Organisation. Wähle in `kind` einen Export der Organisation wie `team.spending` oder `automation.runs`.

## Die ganze Organisation

Für Rechnungen, Ausgaben je Person, Module, verbundene Installationen und laufende Schließungen brauchst du Leserechte für `team`. Als Inhaber wählst du alle Websites ohne Ausnahmen. Wählst du nur die aktuellen Websites, endet dieser Zugriff, sobald eine weitere hinzukommt. Du erhältst dann wie bei einem unbekannten Ziel `not_found`.

Mit `team_spending` und `view: invoices` listest du Rechnungen auf. In `team_organization_read` wählst du `view: invoice_file`, `member_spending`, `modules`, `installations` oder `closures`. Sende für ein PDF die `invoiceId`. Dekodiere jeden Abschnitt `content` aus Base64 und füge die Bytes der Reihe nach zusammen. Sende `nextOffset` als `offset`, bis `nextOffset` den Wert `null` hat.

### Monatsabrechnung je Kunde

Wähle in `team_spending` die Ansicht `view: billing` und gib `customerId` und `month` an, etwa `2026-04` (UTC). Jeder Auftrag bleibt beim damaligen Kunden, auch wenn du die Website später neu zugeordnet hast. Ohne `markupBps` gilt der aktuell gespeicherte Aufschlag. Mit `1250` rechnest du mit 12,5 %, mit `0` ohne Aufschlag. Das ändert nur diese Berechnung.

Die Verbindung braucht Leserechte für `team` in der ganzen Organisation und Kaufrechte für alle enthaltenen Kosten. Für Marktdaten brauchst du die Rechte für Domains und Backlinks. Fehlt ein Recht, erhältst du keine Abrechnung. Auf jeder Seite stehen der Grundbetrag `baseCents` und der Endbetrag `totalCents` für den ganzen Monat. Posten ohne Preis und Kosten für ausgebliebene Lieferungen (`undeliveredCents`) bleiben außen vor. Mit `page.next` als `cursor` liest du weitere Posten. Wenn sich die Verbindung oder ihre Rechte ändern, beginne wieder auf der ersten Seite.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/organizations/{organizationId}`.

| Pfad                                                  | Inhalt                           |
| ----------------------------------------------------- | -------------------------------- |
| `GET /spending`, `/spending/jobs`, `/spending/export` | Summen, einzelne Aufträge, Datei |
| `GET /spending/billing-report`                        | Monatsabrechnung je Kunde        |
| `GET /balance`, `/limits`, `/invoices`                | Guthaben, Grenzen, Rechnungen    |
| `GET /activity`, `/activity/days`, `/activity/export` | Einträge, Summen je Tag, Datei   |
| `GET /members`                                        | Personen mit Rolle und Websites  |
| `GET /invoices/{invoiceId}/file`                      | Rechnung als PDF                 |
| `GET /spending/members`, `/active-modules`            | Ausgaben je Person, Module       |
| `GET /connected-installations`, `/pending-closures`   | Installationen, Schließungen     |
