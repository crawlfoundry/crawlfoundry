# Ausgaben und Aktivität über MCP und API

Ein [verbundenes Programm](mcp.md) sagt dir, was deine Websites gekostet haben und wer wann was getan hat. Es sieht nur die Websites, die zur Verbindung gehören. Alles hier ist nur lesend und kostenlos.

## So fragst du

- „Was hat garten.example diesen Monat gekostet, verglichen mit dem letzten?“
- „Welche Crawls und Messungen sind letzte Woche fehlgeschlagen?“
- „Wer kann diese Aufgabe übernehmen?“

## Werkzeuge

| Werkzeug        | Ansichten                                                                                     | Recht  |
| --------------- | --------------------------------------------------------------------------------------------- | ------ |
| `team_spending` | `spending` Summen und Verlauf, `purchases` einzelne Aufträge, `balance`, `limits`, `invoices` | `read` |
| `team_activity` | `days` je Tag, `timeline` einzeln, `members` Personen mit ihren Websites                      | `read` |

- Guthaben, Rechnungen und die Grenzen der ganzen Organisation sieht nur eine Verbindung, die in mindestens einem Bereich kaufen darf. Sonst nennt `missing` den Grund `no_right`.
- Die Person hinter der Verbindung braucht für Ausgaben ein Finanzrecht und für die Aktivität die Rolle Admin oder Inhaber, wie in der App.
- Was ein Programm ändert, steht unter dem Namen seiner Verbindung, zusammen mit der Person, deren Zugang es nutzt. Deine Aktivität in der App zeigt dasselbe. Diese Einträge stammen aus dem Protokoll der Verbindung, das 90 Tage aufbewahrt wird.
- E-Mail-Adressen und alte oder neue Werte von Einstellungen werden nie ausgegeben. Grenzen, Guthaben und Personen änderst du in der App, Rechnungen lädst du dort als PDF.
- Beträge sind Cent in Euro. `providerUsd` ist der Betrag, den ein Datenanbieter direkt mit deinem eigenen Konto abrechnet. Bei Käufen vom Guthaben und über Connect sowie für eine Verbindung ohne Kaufrecht ist er `null`.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/organizations/{organizationId}`.

| Pfad                                                  | Inhalt                           |
| ----------------------------------------------------- | -------------------------------- |
| `GET /spending`, `/spending/jobs`, `/spending/export` | Summen, einzelne Aufträge, Datei |
| `GET /balance`, `/limits`, `/invoices`                | Guthaben, Grenzen, Rechnungen    |
| `GET /activity`, `/activity/days`, `/activity/export` | Einträge, Summen je Tag, Datei   |
| `GET /members`                                        | Personen mit Rolle und Websites  |
