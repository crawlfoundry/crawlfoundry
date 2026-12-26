# Websites und Neues über MCP und API

Mit diesen Werkzeugen findet sich ein [verbundenes Programm](mcp.md) zurecht: Welche Websites gibt es, wie steht es um sie, was ist neu und was wartet auf dich. Alles ist kostenlos.

## So fragst du

- „Wie steht es um meine Websites, und was soll ich als Nächstes tun?“
- „Was ist seit gestern passiert?“
- „Leg die Website neuer-kunde.example an.“

## Werkzeuge

| Werkzeug          | Was es tut                                                                                      | Recht   |
| ----------------- | ----------------------------------------------------------------------------------------------- | ------- |
| `sites_list`      | Websites, Kunde und Rechte der Verbindung                                                       | `read`  |
| `sites_overview`  | Kennzahlen je Bereich, mit `next` der nächste sinnvolle Schritt samt Link                       | `read`  |
| `project_context` | Marke, Ziele, Regeln und vorhandene Daten einer Website                                         | `read`  |
| `updates_list`    | `events` Neues seit dem letzten Mal, `notifications` Meldungen, `approvals` was auf dich wartet | `read`  |
| `sites_save`      | Website anlegen, Website oder Kunden umbenennen                                                 | `write` |

`updates_list` liefert einen `mark`. Beim nächsten Mal als `since` geschickt, geht es genau dort weiter. Ein Programm sieht nur Neues aus Bereichen, die es lesen darf. `markRead` setzt Meldungen auf gelesen und braucht `write`.

Eine neue Website gehört zum Kunden der Verbindung. Das Programm selbst kann sie erst nutzen, wenn du sie unter **Einstellungen → Verbundene Agenten** hinzufügst. Neue Kunden, einen Wechsel zu einem anderen Kunden, Archivieren und Löschen erledigst du in der App.

## REST-Pfade

| Pfad unter `/api/v1/sites/{siteId}`  | Inhalt                                               |
| ------------------------------------ | ---------------------------------------------------- |
| `GET` und `PATCH` ohne weiteren Pfad | Name, Kunde, Bereiche und Verbindungen einer Website |
| `GET /overview`, `/context`          | Kennzahlen je Bereich, Einstieg für Programme        |

| Pfad unter `/api/v1/organizations/{organizationId}` | Inhalt                             |
| --------------------------------------------------- | ---------------------------------- |
| `POST /sites`, `PATCH /sites/{website}`             | Website anlegen, ändern            |
| `GET /customers`, `PATCH /customers/{customerId}`   | Kunde der Verbindung, umbenennen   |
| `GET /events`, `/approvals`, `/notifications`       | Neues, offene Freigaben, Meldungen |
| `POST /notifications/read`                          | Meldungen als gelesen markieren    |

`GET /api/v1/sites` listet die Websites der Verbindung, `GET /api/v1/me` nennt Kunde, Rechte, Restbudget und Ablauf des Schlüssels. `budget` ist `null`, wenn jeder Kauf einen Menschen fragt.
