# Backlinks über MCP und API

Beim Blättern in der App bleiben die bisherigen Backlinks sichtbar, bis die nächste Seite eintrifft.

Unter **Chancen → Zurückholen** siehst du die Verluste zum gewählten Stand. Fehlende Domains im Wettbewerbsvergleich siehst du nur beim neuesten Stand. Bei **Eigene Seiten** übernimmt der Export deine Suche und Sortierung über alle Seiten hinweg. Ist der Export für eine Liste nicht verfügbar, kannst du im Anbieterfilter zu einer anderen gespeicherten Liste wechseln.

Für `domains`, `links`, `anchors` und `pages` wählen `backlinks_list` und die entsprechenden REST-Aufrufe mit `at` den letzten Stand bis einschließlich dieses Tages. Das gilt auch für den Export. Mit `span` legst du fest, welche Links und Domains als neu zählen, etwa `7d` für sieben Tage. Ohne Angabe gelten 90 Tage. Verwende `origin` und `allSources` nur ohne `at`, da die eigenen Quellen den aktuellen Stand zeigen.

Ist eine Liste deiner Website gekürzt, öffnet **Ganze Liste holen** die Domainprüfung. Wähle bis zu 50.000 Zeilen und prüfe den Höchstpreis. Die Prüfung zählt zum Budget deiner Website. Vor der Bestätigung kannst du kostenlos abbrechen. Mit **Daten übernehmen** kopierst du die gespeicherten Listen der Prüfung in deine Website. Verlorene Links bleiben in der Prüfung. Die Lieferung kann kürzer ausfallen. Hast du das Fenster geschlossen, findest du das Ergebnis unter den früheren Prüfungen.

Wähle auf deiner Website Domains oder einzelne Links aus und öffne **Disavow-Datei**, bei wenig Platz unter **Mehr**. Prüfe die angezeigten Domains. Nach der Freigabe für den Export erhältst du eine Textdatei mit einer Zeile je Domain. Auch bei einzelnen Links gilt der Ausschluss für die ganze angezeigte Domain. Nutze die Datei nur bei einer manuellen Maßnahme von Google wegen unnatürlicher Links. Wenn du sie bei Google hochlädst, ersetzt sie deine bisherige Liste. Crawl Foundry lädt nichts hoch.

Ein [verbundenes Programm](mcp.md) liest, wer eine Domain verlinkt, was dazukam und wegfiel, und prüft kostenlos, ob gespeicherte Links noch stehen. Es liest auch Linkberichte der Search Console ein und übernimmt Prüfungen anderer Domains.

Importierst du für denselben Tag erneut Dateien aus der Search Console, ersetzt du nur die mitgelieferten Dateiarten. Enthält eine Datei nur deine eigene Domain, kannst du für denselben Tag weitere Dateien importieren. Liegt der Import im Papierkorb, stelle ihn zuerst wieder her.

Unter **Backlinks** vergleicht die App bis zu 5.000 Seiten aus dem gespeicherten Suchbericht für den gewählten Zeitraum mit bekannten Linkzielen. Nur Seiten mit Klicks zählen. Ist die Liste unvollständig, kann eine Seite auch ohne bekannten Backlink verlinkt sein.

Startest du die Prüfung in einer Domainzeile, werden bis zu 100 Links dieser Domain geprüft. Du kannst für bis zu 20 verlorene Domains auf einmal Aufgaben anlegen. Die übrigen Domains bleiben ausgewählt.

Ein fehlender Link oder eine fehlende Domain zählt nur dann als verloren, wenn die neuere Liste vollständig ist. Wiederholungen auf mehreren Seiten zählen einmal. Die Linkstärke nutzt nur gemessene Werte. Fehlen alle, siehst du einen Strich. Bei kürzerem Verlauf siehst du, wie viele Tage die Summen abdecken.

Trage beim Import aus der Search Console ganze Zahlen ab 0 ein. Lass unbekannte optionale Angaben leer. Zeilen mit ungültigen Zahlen werden übersprungen. Wiederholst du dieselbe Seitenzahl für dieselbe Website in einem Bericht, zählt sie einmal.

## So fragst du

- „Welche starken Links haben wir in diesem Quartal verloren und stehen die übrigen noch?“
- „Welche unserer Seiten haben Links, antworten aber mit einem Fehler?“
- „Übernimm die Prüfung von example.com in diese Website.“

## Werkzeuge

In den Listen der Domains und Zielseiten zählt `broken` die defekten Links. Übersicht und Filter berücksichtigen gemeldete defekte Links auch dann, wenn der Seitenstatus fehlt. Fehlt die Zahl, steht dort `null`. Für eine fehlende eigene Seite schlägt `redirectTo` eine erreichbare Seite mit ähnlichem Pfad aus der letzten Prüfung vor. Die genaue Domain einschließlich der Subdomain, kurze Ordner und Sprachkürzel wie `de-AT` müssen übereinstimmen. Bei Gleichstand gibt es keinen Vorschlag. Ohne Zugriff auf die Prüfung steht in `missing` für `items.redirectTo` der Grund `no_right`. Bei 404 oder 410 kannst du eine Weiterleitung planen. Bei anderen Fehlern legst du eine Aufgabe an, um die Seite zu prüfen.

| Werkzeug            | Was es tut                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Recht   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `backlinks_get`     | `summary` mit Zahlen und nächsten Schritten, `history` und `composition` des Profils, `fetches`, `imports`, `verifications`, `domain_checks` und `domain_check` für frühere Arbeit, `second_source` für die Links, die der zweite Datenanbieter kennt                                                                                                                                                                                                                              | `read`  |
| `backlinks_list`    | `domains`, `links`, `anchors`, `pages`, `changes`, `sources`, `unlinked` für Seiten ohne Links, `fetched` für eine gespeicherte Liste, `verified` für das Ergebnis einer Linkprüfung, `checked` für eine Domainprüfung                                                                                                                                                                                                                                                             | `read`  |
| `backlinks_save`    | `flag` markiert verlinkende Domains als wichtig oder ignoriert, mit Notiz. `import` liest einen exportierten Linkbericht der Search Console ein, der erste Aufruf zählt nur. `check_adopt` kopiert die Listen einer Domainprüfung in die Website, `check_cancel` stoppt eine laufende. `lost_tasks` legt je verlorener Domain eine Aufgabe im Action Center an, mit den Seiten, die verlinkt haben. Dieselbe Domain ergibt nie eine zweite. Das braucht dort auch das Schreibrecht | `write` |
| `backlinks_verify`  | Prüft im Hintergrund, ob gespeicherte Links noch stehen                                                                                                                                                                                                                                                                                                                                                                                                                            | `run`   |
| `backlinks_preview` | `data` zeigt, was frische Linklisten einer Domain kosten, `check`, was die Prüfung einer beliebigen Domain mit langen Listen kostet, oder weitere Zeilen für eine vorhandene. Kauft nichts                                                                                                                                                                                                                                                                                         | `buy`   |

`ignored` ändert nichts im Web. Es hält eine Domain nur aus deinem Profil und deinen Lücken heraus.

Jede Zeile von `backlinks_list` beginnt mit ihren wichtigsten Feldern, damit eine Antwort kurz bleibt. `fields` nennt die, die du brauchst, zum Beispiel `domain`, `spam` und `first`. `fields` mit `all` liefert alle. Über REST gilt dasselbe.

Das Profil in `backlinks_get` zählt alle Links, die der Datenlieferant kennt. `backlinks_list` enthält die gespeicherten Zeilen, das können weniger sein oder welche aus mehreren Quellen. Weichen die Zahlen ab, sagt `note` in der Antwort, was mitzählt. Verlorene Links nennen Quelle und Zielseite, wo beides gespeichert ist. `changes` im Profil vergleicht dieselben zwei Listen wie die Ansicht `changes` von `backlinks_list`, solange kein täglicher Verlauf gespeichert ist, und nennt beide Tage.

Nutze `backlinks_site_read` mit `view: library` und `selection` (`POST /backlinks/library/search`). Speichere einen kostenlosen Treffer mit `backlinks_site_write` und `action: take_market` oder `POST /backlinks/library`. Sende dieselbe `selection`, die gewählte `reference`, `maximumCents: 0` und `confirmed: true`.

Für eine neue Prüfung zeigt `backlinks_get` mit `view: check_terms` Zahler und Einzelpreise. Den verbindlichen Preis liefert `backlinks_preview`.

## Pakete und gespeicherte Listen

Mit `backlinks_get` und `view: packages` siehst du Stand, Zustand und Preis je Paket. Der Stand ist das Datum des ältesten gespeicherten Teils. Sind alle Teile aktuell, ist das Paket frisch (`fresh`). Fehlen alle, wurde es noch nie geholt (`never`). Gibt es aktuelle Listen, die deine Verbindung nicht sehen darf, steht dort `not_shared`. Sonst ist es veraltet (`stale`). Schlug die letzte Bestellung eines Teils fehl, nennt `failure` den Grund.

- `overview` enthält Summen, den Tagesverlauf mit neuen und verlorenen Links und bis zu 24 Monate Verlauf.
- `links` enthält verweisende Domains, einzelne Links, den stärksten Link je Domain, Linktexte, Zielseiten und verlorene Links. Die Vorgabe liegt bei 1.000 Zeilen je Liste. Die Grenze deiner Installation gilt weiterhin. Die stärksten einzelnen Links kommen zuerst.
- `competition` zeigt das monatliche Wachstum und fehlende Domains für bis zu vier bestätigte Wettbewerber deiner Website.

Für einen gemeinsamen Höchstpreis gibst du die gewählten Namen in `packages` an `backlinks_preview` mit `action: data`. Aktuelle und schon bestellte Listen kosten nichts zusätzlich. Prüfe Preis und Budget, bevor du den Kauf bestätigst.

Die Vorschau prüft den Gesamtpreis aller ausgewählten Listen, auch wenn du das Restbudget nicht siehst. Überschreitet die Summe eine Grenze, bleibt die gesamte Bestellung gesperrt.

Mit `backlinks_list`, `view: links` und `referrer` blätterst du durch die Links einer Domain. `anchor` findet stattdessen einen genauen Linktext und `target` eine einzelne Seite. Ein leerer `anchor` findet Links ohne Text. In `referrer` siehst du, wie viele aktive Links die Domainliste nennt (`reported`) und wie viele gespeichert sind (`saved`). Eine fehlende Liste, ein Auszug oder abweichende Zahlen erklären die Differenz.

Die Links einer einzelnen Domain holst du, indem du `referrer` an `backlinks_preview` mit `action: data` gibst. Das sind höchstens 1.000 Zeilen. In `backlinks_list` zeigt `fetched` danach Datum und Größe dieser Liste und ob sie unvollständig (`partial`) ist. Sie ersetzt nie die volle Liste.

`domains` und `links` filterst du zusätzlich nach Autorität (`authorityMin`, `authorityMax`), Art des Links (`linkKind`) und Platz auf der Seite (`place`). `groups` in der Antwort zählt, wie viele Zeilen jeder weitere Filter übrig lässt. Jede Domain nennt in `target` und `targets`, wohin ihre gespeicherten Links zeigen. Ist `savedLinks` leer (`null`), sind ihre Links noch nicht geholt. Bei der eigenen Website ergänzt `allSources` Domains, die nur die Search Console oder deine Besucher kennen, und `origin` zeigt nur die einer Quelle.

Mit `view: gaps`, `minRivals` und `authorityMin` filterst du dieselben fehlenden Domains wie in der Wettbewerbsanalyse.

## Kaufen

Eine Vorschau listet jede Position mit ihrem Preis und was schon kostenlos da ist. `purchases_confirm` kauft genau das innerhalb [des Budgets](mcp.md#budget-und-einkäufe) oder fragt dich. Zweimal bestätigen kauft nie doppelt.

## Links des zweiten Datenanbieters

`second_source` zeigt Profil, Links, Domains, Linktexte und Monatswerte der zweiten Quelle. `part` wählt eine Liste, `skip` setzt sie fort. `skipped` zählt unlesbar oder doppelt gelieferte Zeilen. `alsoFirst` sagt, dass deine Hauptdaten denselben Link schon enthalten. `inlinkRank` geht von 0 bis 100 auf einer eigenen Skala und lässt sich nicht mit dem Rang der Hauptdaten vergleichen. Gekauft werden diese Daten nur in der App.

Für eine Datei nutze `GET /backlinks/export` oder `backlinks_site_read` mit `view: export`. Wähle als `type` den Wert `second_source` und als `part` eine Liste aus `links`, `domains`, `anchors` oder `history`. Für das ursprüngliche Konto brauchst du die Freigabe für den gewählten Zugang über API oder MCP. Bei jedem Abruf prüft Crawl Foundry die Verbindung und die Freigabe erneut, auch im Browser. Die Datei enthält alle gespeicherten Treffer deiner Suche mit `search`. Sortiere mit `sort` nach `name`, `rank` (Links), `links` (Domains oder Ankertexte) oder `first` (Links oder Domains). Mit `descending` auf `false` sortierst du aufsteigend.

Jede Seite einer Backlink-Tabelle trägt eine `listId`. Bei der zweiten Quelle kannst du diese Kennung beim Export angeben, um genau den angezeigten Stand zu erhalten. Wechselt der Stand während des Exports, bekommst du `conflict`. Lade die Liste neu und versuche es noch einmal.

## Ergebnisse einer Linkprüfung

| Ergebnis  | Bedeutung                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `present` | Der Link steht wie gespeichert                                                                                                                                                             |
| `changed` | Er hat ein anderes Ziel, einen anderen Text oder ein anderes Follow-Attribut                                                                                                               |
| `gone`    | Die Seite enthält den Link nicht mehr oder es gibt sie nicht mehr                                                                                                                          |
| `unknown` | Niemand weiß es. Beim Grund `incomplete` fehlt der gespeicherten Adresse der Teil nach dem Fragezeichen, die Prüfung hat also vielleicht eine andere Seite gesehen. Sieh dort selbst nach. |

## Prüfungen anderer Domains

Prüfungen gehören der Organisation. Ein Programm sieht die der Website, mit der es verbunden ist, und die der Organisation, die zu seinem Kunden gehören. Eine Prüfung gehört zu einem Kunden, wenn du ihn vor dem Start auswählst oder sobald sie in eine seiner Websites übernommen wurde. Alle anderen bleiben für Programme unsichtbar.

Für Dateien nutze `backlinks_site_read` mit `view: export` oder `export_domain_check`. Mit `backlinks_site_write` und `action: flag_domain` bewertest du eine Domain. Zum Löschen einer Prüfung oder eines Imports nutze `backlinks_site_delete` mit `action: delete_check`, `delete_domain_check` oder `delete_import`. Zum Wiederherstellen nutze `backlinks_site_write` mit `action: restore_check`, `restore_domain_check` oder `restore_import`.

Mit `backlinks_organization_buy` prüfst du den Preis für das Team. Dabei kaufst du nichts. Nutze `backlinks_organization_read` mit `view: organization_domain_checks`, `organization_domain_check` oder `organization_domain_check_rows`. Bei `backlinks_organization_write` wählst du `action: organization_cancel_domain_check` oder `organization_restore_domain_check`. Mit `backlinks_organization_delete` löschst du eine Prüfung.

## REST-Pfade

Die Pfade stehen unter `/api/v1/sites/{siteId}`. Unter `/api/v1/organizations/{organizationId}/domain-checks` kannst du Prüfungen auch auflisten, lesen, stoppen, löschen und zurückholen. Für `POST /domain-checks/previews` unter der Organisation gibst du bei mehreren Websites `websiteId` an. Preise lesen, Listen übernehmen und Dateien exportieren kannst du unter der Website.

| Pfad                                                                                                                       | Inhalt                                             |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `GET /backlinks/overview`, `/history`, `/composition`                                                                      | Profil heute, über die Zeit, nach Art              |
| `GET /backlinks/packages`, `GET /backlinks/gaps`                                                                           | Paketpreise und fehlende Domains                   |
| `GET /backlinks/second-source`                                                                                             | Links des zweiten Datenanbieters                   |
| `GET /backlinks/domains`, `/links`, `/anchors`, `/pages`, `/changes`, `/sources`, `/unlinked-pages`                        | Listen mit Filtern                                 |
| `PATCH /backlinks/domains/{domain}`, `POST /backlinks/domains/bulk`                                                        | Eine oder mehrere verlinkende Domains bewerten     |
| `GET` und `POST /backlinks/verifications`, `GET /backlinks/verifications/{id}`                                             | Linkprüfung starten, auflisten und lesen           |
| `GET /backlinks/checks`, `GET` und `DELETE /backlinks/checks/{id}`, `POST …/{id}/restore`                                  | Gespeicherte Listen, 30 Tage Papierkorb und zurück |
| `GET` und `POST /backlinks/imports`, `DELETE /backlinks/imports/{id}`, `POST …/{id}/restore`                               | Linkberichte der Search Console                    |
| `GET /domain-checks`, `GET` und `DELETE /domain-checks/{check}`, `/rows`, `/export`, `POST …/cancel`, `/adopt`, `/restore` | Prüfungen anderer Domains                          |
| `POST /backlinks/lost/tasks`                                                                                               | Aufgaben für verlorene Domains                     |
| `POST /backlinks/previews`, `POST /domain-checks/previews`                                                                 | Preis für Linklisten, Preis einer Prüfung          |
| `GET /backlinks/export`                                                                                                    | Eine Liste als Datei                               |

Gekürzte Pfade einer Zeile setzen den ersten fort.
