# Websites und Neues über MCP und API

Mit diesen Werkzeugen findet sich ein [verbundenes Programm](mcp.md) zurecht: Welche Websites gibt es, wie steht es um sie, was ist neu und was wartet auf dich. Alles ist kostenlos.

## So fragst du

- „Wie steht es um meine Websites, und was soll ich als Nächstes tun?“
- „Was ist seit gestern passiert?“
- „Leg die Website neuer-kunde.example an.“

## Werkzeuge

| Werkzeug          | Was es tut                                                                                      | Recht   |
| ----------------- | ----------------------------------------------------------------------------------------------- | ------- |
| `sites_list`      | Websites, Kunden und Rechte der Verbindung                                                      | `read`  |
| `sites_overview`  | Kennzahlen je Bereich, mit `next` der nächste sinnvolle Schritt samt Link                       | `read`  |
| `project_context` | Marke, Ziele, Regeln und vorhandene Daten einer Website                                         | `read`  |
| `updates_list`    | `events` Neues seit dem letzten Mal, `notifications` Meldungen, `approvals` was auf dich wartet | `read`  |
| `sites_save`      | Website anlegen, Website oder Kunden umbenennen                                                 | `write` |

`updates_list` liefert einen `mark`. Beim nächsten Mal als `since` geschickt, geht es genau dort weiter. Ein Programm sieht nur Neues aus Bereichen, die es lesen darf. `markRead` setzt Meldungen auf gelesen und braucht `write`.

Ein Schlüssel oder eine Anmeldung über `/mcp` kann ausgewählte, alle heutigen oder alle heutigen und künftigen Websites einer Organisation umfassen. Du kannst einzelne Websites mit ganzen Kunden und deren künftigen Websites kombinieren. „Alle, auch künftige“ umfasst auch neue Kunden und übernommene Websites. Ältere Verbindungen für einen Kunden und `/mcp/<kunde>` bleiben auf diesen Kunden beschränkt.

Mit `sites_list` oder `GET /api/v1/sites` siehst du die Websites und ihre Kunden. Bei einer Verbindung für mehrere Kunden gilt jeder andere Aufruf für genau einen Kunden. Sind mehrere Websites erreichbar, gib jedes Mal die Domain oder ID in `site` an. Bei doppelter Domain nimm die ID. Bei REST steht die ID im Websitepfad oder bei anderen Pfaden im Parameter `?site=…`.

Nur angemeldete Inhaber können den Zugriff ändern. Du kannst Ausnahmen beim Verbinden festlegen oder Websites und Kunden später aus- und wieder einschalten. Schlüssel und Anmeldung bleiben gültig. Wechselst du zur Auswahl, gelten sofort nur die neuen Regeln. Die Liste zeigt dir für jede sichtbare Website, warum ein Programm Zugriff hat. Nur Inhaber sehen das gemeinsame Budget.

Bei „Alle, auch künftige“ kommen Websites aus dem Archiv und nach einer abgebrochenen oder abgelaufenen Übergabe zurück. Eine Website aus dem Papierkorb bleibt aus, bis du sie einschaltest. Ausgeschaltete Websites bleiben auch nach einem Kundenwechsel aus. Schaltest du einen Kunden aus, gilt das auch für seine neuen Websites. Wechselt eine Website von einem ausgeschalteten Kunden zu einem anderen, bleibt sie als einzelne Ausnahme aus. Beide „Alle“-Varianten folgen einem Kundenwechsel, soweit keine Ausnahme greift. Eine Einzelauswahl endet beim Wechsel. Ändert sich die Domain oder verlässt die Website die Organisation, fällt sie heraus.

Das Budget gilt nur für die Websites, die du mit dem Budget bestätigt hast. Käufe für andere Websites brauchen eine Freigabe. Schaltest du eine bereits bestätigte Website wieder ein, gelten die bisherigen Grenzen. War eine Website bei einer anderen Organisation oder hat sie eine neue Domain, braucht sie eine neue Bestätigung.

## REST-Pfade

| Pfad unter `/api/v1/sites/{siteId}`  | Inhalt                                               |
| ------------------------------------ | ---------------------------------------------------- |
| `GET` und `PATCH` ohne weiteren Pfad | Name, Kunde, Bereiche und Verbindungen einer Website |
| `GET /overview`, `/context`          | Kennzahlen je Bereich, Einstieg für Programme        |

| Pfad unter `/api/v1/organizations/{organizationId}` | Inhalt                             |
| --------------------------------------------------- | ---------------------------------- |
| `POST /sites`, `PATCH /sites/{website}`             | Website anlegen, ändern            |
| `GET /customers`, `PATCH /customers/{customerId}`   | Gewählten Kunden anzeigen, ändern  |
| `GET /events`, `/approvals`, `/notifications`       | Neues, offene Freigaben, Meldungen |
| `POST /notifications/read`                          | Meldungen als gelesen markieren    |

`GET /api/v1/sites` listet die Websites der Verbindung, `GET /api/v1/me` nennt Kunde, Rechte, Restbudget und Ablauf des Schlüssels. `budget` ist `null`, wenn jeder Kauf einen Menschen fragt.
