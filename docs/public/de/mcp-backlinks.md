# Backlinks über MCP und API

Ein [verbundenes Programm](mcp.md) liest, wer eine Domain verlinkt, was dazukam und wegfiel, und prüft kostenlos, ob gespeicherte Links noch stehen. Es liest auch Linkberichte der Search Console ein und übernimmt Prüfungen anderer Domains.

## So fragst du

- „Welche starken Links haben wir in diesem Quartal verloren und stehen die übrigen noch?“
- „Welche unserer Seiten haben Links, antworten aber mit einem Fehler?“
- „Übernimm die Prüfung von example.com in diese Website.“

## Werkzeuge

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

## Kaufen

Eine Vorschau listet jede Position mit ihrem Preis und was schon kostenlos da ist. `purchases_confirm` kauft genau das innerhalb [des Budgets](mcp.md#budget-und-einkäufe) oder fragt dich. Zweimal bestätigen kauft nie doppelt.

## Links des zweiten Datenanbieters

`second_source` zeigt Profil, Links, Domains, Linktexte und Monate von SE Ranking. `part` wählt eine Liste, `skip` setzt sie fort. `skipped` zählt unlesbar oder doppelt gelieferte Zeilen. `alsoFirst` sagt, dass deine Hauptdaten denselben Link schon enthalten. `inlinkRank` geht von 0 bis 100 auf der Skala von SE Ranking und lässt sich nicht mit dem Rang der Hauptdaten vergleichen. Gekauft werden diese Daten nur in der App.

## Ergebnisse einer Linkprüfung

| Ergebnis  | Bedeutung                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `present` | Der Link steht wie gespeichert                                                                                                                                                             |
| `changed` | Er hat ein anderes Ziel, einen anderen Text oder ein anderes Follow-Attribut                                                                                                               |
| `gone`    | Die Seite enthält den Link nicht mehr oder es gibt sie nicht mehr                                                                                                                          |
| `unknown` | Niemand weiß es. Beim Grund `incomplete` fehlt der gespeicherten Adresse der Teil nach dem Fragezeichen, die Prüfung hat also vielleicht eine andere Seite gesehen. Sieh dort selbst nach. |

## Prüfungen anderer Domains

Prüfungen gehören der Organisation. Ein Programm sieht die der Website, mit der es verbunden ist, und die der Organisation, die zu seinem Kunden gehören. Eine Prüfung gehört zu einem Kunden, wenn du ihn vor dem Start auswählst oder sobald sie in eine seiner Websites übernommen wurde. Alle anderen bleiben für Programme unsichtbar.

## REST-Pfade

Die Pfade stehen unter `/api/v1/sites/{siteId}`. Die mit `/domain-checks` gibt es auch unter `/api/v1/organizations/{organizationId}`, außer dem Übernehmen und der Datei.

| Pfad                                                                                                                       | Inhalt                                             |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `GET /backlinks/overview`, `/history`, `/composition`                                                                      | Profil heute, über die Zeit, nach Art              |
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
