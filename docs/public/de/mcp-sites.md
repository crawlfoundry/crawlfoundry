# Websites und Neues über MCP und API

Mit diesen Werkzeugen findet sich ein [verbundenes Programm](mcp.md) zurecht: Welche Websites gibt es, wie steht es um sie, was ist neu und was wartet auf dich. Alles ist kostenlos.

Lies zuerst `sites_card` oder `GET /api/v1/sites/{siteId}`. Ändere diese Website mit `sites_site_write` und `action: update` oder `PATCH /api/v1/sites/{siteId}`. Bei `sites_save` gibst du `action: update` und `website` an. Sende bei Änderungen von `market` oder `language` die aktuelle `revision`. Hat sie sich geändert, lies die Website erneut.

Mit `tracking` legst du die Vorgaben für neue Keywords fest. Schicke die eigene `revision` von `tracking`, `device` (`desktop`, `mobile` oder `both`), `place` (bis 64 Zeichen, etwa `Köln,Nordrhein-Westfalen,Deutschland`, oder `null` für das ganze Land), `depth` (10 bis 100 in Zehnerschritten) und `excludeTerms` (bis zu 100 Texte mit je 80 Zeichen). Das löst keinen Kauf aus. Bestehende Messungen bleiben unverändert.

Mit `sites_save` und `action: update` oder mit `PATCH` kannst du die Domain nicht ändern. Für eine andere Domain kannst du eine neue Website anlegen. Prüfe anschließend Zugriff und Kaufrechte für die neue Website.

## So fragst du

- „Wie steht es um meine Websites, und was soll ich als Nächstes tun?“
- „Was ist seit gestern passiert?“
- „Leg die Website neuer-kunde.example an.“

## Werkzeuge

| Werkzeug            | Was es tut                                                                                      | Recht   |
| ------------------- | ----------------------------------------------------------------------------------------------- | ------- |
| `sites_list`        | Websites, Kunden und Rechte der Verbindung                                                      | `read`  |
| `sites_card`        | Eine Website mit Einstellungen und Verbindungen prüfen                                          | `read`  |
| `sites_connections` | Verbundene Websites und letzten Erfolg je Dienst prüfen                                         | `read`  |
| `sites_figures`     | Zahlen aller Websites vergleichen, die du über die Verbindung lesen darfst                      | `read`  |
| `sites_overview`    | Kennzahlen je Bereich, mit `next` der nächste sinnvolle Schritt samt Link                       | `read`  |
| `project_context`   | Marke, Ziele, Regeln und vorhandene Daten einer Website                                         | `read`  |
| `updates_list`      | `events` Neues seit dem letzten Mal, `notifications` Meldungen, `approvals` was auf dich wartet | `read`  |
| `sites_save`        | Website anlegen, Vorgaben ändern oder Website und Kunden umbenennen                             | `write` |

Nutze `updates_list` mit `view: events` für Neuigkeiten aus lesbaren Bereichen. Sende den erhaltenen `mark` beim nächsten Mal als `since`. In `view: notifications` braucht `markRead: true` zusätzlich `write`. `view: approvals` zeigt offene Entscheidungen für eine Person.

Mit `kinds` zählen nur die ausgewählten Ereignisse zur Seitengröße. Behalte den Filter bei, wenn du ab der letzten Stelle weiterliest. In der Liste ungelesener Meldungen markiert `markRead` nur die Meldungen der angezeigten Seite als gelesen.

Mit `project_context` und `view: sources` liest du die bevorzugten Datenquellen. Mit `view: purchases` prüfst du, welche Daten du kostenlos erneut nutzen kannst. Um einen Kunden umzubenennen, nutze `sites_save` mit `action: update_client`, `customerId` und dem neuen Namen in `client`.

Ein Schlüssel oder eine Anmeldung über `/mcp` kann ausgewählte, alle heutigen oder alle heutigen und künftigen Websites einer Organisation umfassen. Du kannst einzelne Websites mit ganzen Kunden und deren künftigen Websites kombinieren. „Alle, auch künftige“ umfasst auch neue Kunden und übernommene Websites. Ältere Verbindungen für einen Kunden und `/mcp/<kunde>` bleiben auf diesen Kunden beschränkt.

Nutze `project_context` mit `view: search` oder `GET /api/v1/sites/{siteId}/search`. Sende in `text` 2 bis 100 Zeichen. `perKind` erlaubt 1 bis 4. Du erhältst Keywords, Seiten, Aufgaben und Berichte im Rahmen deiner Rechte. Unter `incomplete` stehen Gruppen, für die die Zeit nicht gereicht hat. Die Suche hinterlässt keinen Verlauf.

Zum Blättern nutze `project_context` mit `view: search_pages`, `text: "Rosen"` und `page: 1`. Mit `kind` wählst du bei Bedarf `keyword`, `page`, `task` oder `report`. Ohne `kind` erhältst du dieselbe Seite für jede erlaubte Art. `items` enthält bis zu acht Treffer je Art. Blättere bis zum letzten Treffer laut `total`, höchstens bis Seite 10.000. Liegt `total` für eine Art über 80.000, grenze die Suche ein.

Die Suche braucht `read` für `sites`. Für Keywords brauchst du zusätzlich Leserechte für `keywords`, für gecrawlte Seiten für `keywords` und `content`, für Aufgaben für `actions` und für Berichte für `reports`. Bei gesperrtem Modul oder fehlendem Recht fehlt die Gruppe. Die Suche findet Berichtstitel und kennzeichnet Entwürfe. Berichte im Papierkorb bleiben verborgen.

Mit `sites_list` oder `GET /api/v1/sites` siehst du die Websites und ihre Kunden.

Für die Spalten unter **Dienste** findest du in den Bereichen Rankings, KI-Sichtbarkeit, Content, Backlinks und Berichte die Werte `top10`, `answers_naming_brand` (Prozent), `pages_to_improve`, `linking_domains` und `ready_reports`. Fertige Berichte schließen Entwürfe und den Papierkorb aus.

Mit `sites_figures` oder `GET /api/v1/organizations/{organizationId}/sites/figures` vergleichst du bis zu zehn Websites pro Seite. Wähle mit `areas` die Bereiche und gib den Zeitraum an wie bei `sites_overview`. Mit `limit` wählst du eine kleinere Seite. Gib `page.next` als `cursor` weiter, bis der Wert leer ist. Jede Website und jeder Bereich nennt bei fehlenden Zahlen den Grund. Bei `no_right` fehlt der Zugriff, bei `not_measured` die Messung. Bei `unavailable` versuche es noch einmal oder wähle einen kürzeren Zeitraum. Der Abruf kauft keine Daten.

Wähle für Website-Aufrufe in `site` die Domain oder ID. Nimm bei doppelter Domain die ID. REST nutzt `siteId` im Pfad. Bei anderen Aufrufen wählst du den Kunden mit `?site=…`, sofern OpenAPI `site` nennt. `sites_list`, `sites_figures` und die eigenen Verbindungsdaten umfassen die erlaubten Kunden. [Aufrufe für die ganze Organisation](mcp-team.md) können vollständigen Zugriff erfordern.

Nur angemeldete Inhaber können den Zugriff ändern. Du kannst Ausnahmen beim Verbinden festlegen oder Websites und Kunden später aus- und wieder einschalten. Schlüssel und Anmeldung bleiben gültig. Wechselst du zur Auswahl, gelten sofort nur die neuen Regeln. Die Liste zeigt dir für jede sichtbare Website, warum ein Programm Zugriff hat. Nur Inhaber sehen das gemeinsame Budget.

Bei „Alle, auch künftige“ kommen Websites aus dem Archiv und nach einer abgebrochenen oder abgelaufenen Übergabe zurück. Eine Website aus dem Papierkorb bleibt aus, bis du sie einschaltest. Ausgeschaltete Websites bleiben auch nach einem Kundenwechsel aus. Schaltest du einen Kunden aus, gilt das auch für seine neuen Websites. Wechselt eine Website von einem ausgeschalteten Kunden zu einem anderen, bleibt sie als einzelne Ausnahme aus. Beide „Alle“-Varianten folgen einem Kundenwechsel, soweit keine Ausnahme greift. Eine Einzelauswahl endet beim Wechsel. Ändert sich die Domain oder verlässt die Website die Organisation, fällt sie heraus.

Das Budget gilt nur für die Websites, die du mit dem Budget bestätigt hast. Käufe für andere Websites brauchen eine Freigabe. Schaltest du eine bereits bestätigte Website wieder ein, gelten die bisherigen Grenzen. War eine Website bei einer anderen Organisation oder hat sie eine neue Domain, braucht sie eine neue Bestätigung.

Mit `sites_save`, `action: create` und `domain` legst du eine Website an. Prüfe danach den Zugriff. `sites_organization_read` listet Kunden auf. `sites_organization_write` markiert Meldungen als gelesen.

Lies unter der Website `GET /data-sources`. Wähle die Quelle mit `sites_site_write`, `action: choose_source`, `kind` und `supplier` oder `PUT /data-sources`. Mit `supplier: null` gilt wieder die Voreinstellung.

## REST-Pfade

| Pfad unter `/api/v1/sites/{siteId}`  | Inhalt                                                |
| ------------------------------------ | ----------------------------------------------------- |
| `GET` und `PATCH` ohne weiteren Pfad | Name, Kunde, Bereiche und Verbindungen einer Website  |
| `GET /overview`, `/context`          | Kennzahlen je Bereich, Einstieg für Programme         |
| `GET /search?text=Rosen&perKind=2`   | Treffer auf dieser Website                            |
| `GET /search/pages`                  | Treffer nach Art und Seite                            |
| `GET /data-sources`                  | Bevorzugte Datenquellen der Website                   |
| `GET /context/purchases`             | Gekaufte Daten, Alter und kostenlose Wiederverwendung |

| Pfad unter `/api/v1/organizations/{organizationId}` | Inhalt                                        |
| --------------------------------------------------- | --------------------------------------------- |
| `POST /sites`, `PATCH /sites/{website}`             | Website anlegen, ändern                       |
| `GET /connection-overview`                          | Verbindungen je Dienst und Website            |
| `GET /customers`, `PATCH /customers/{customerId}`   | Kunden auflisten oder einen Kunden umbenennen |
| `GET /events`, `/approvals`, `/notifications`       | Neues, offene Freigaben, Meldungen            |
| `POST /notifications/read`                          | Meldungen als gelesen markieren               |

## Deine Verbindung

- `sites_connection_read` oder `GET /api/v1/me` zeigt Rechte, Umfang, Restbudget und Ablauf.
- `sites_my_records` mit `view: activity` oder `GET /api/v1/me/activity` zeigt Änderungen und tägliche Lesezugriffe der letzten 90 Tage. `view: budget` oder `GET /api/v1/me/budget` liefert `daily` und `budget`. Bei `budget: null` sind keine automatischen Käufe erlaubt.
- `sites_connection_delete` oder `DELETE /api/v1/me` braucht `delete` für `sites`. Damit widerrufst du diese Verbindung sofort.
