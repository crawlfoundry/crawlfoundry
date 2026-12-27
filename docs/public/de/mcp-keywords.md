# Keywords über MCP und API

Ein [verbundenes Programm](mcp.md) liest die gespeicherten Keywords einer Website, findet, was sich lohnt, und hält Listen, Status und Notizen aktuell. Lesen und Ändern kosten nichts. Den Preis fehlender Kennzahlen nennt `keyword_data_preview`, bevor etwas gekauft wird.

In `keywords_list` zeigen dir `rows` und `details` unter `serpLinks` die Durchschnittswerte der ersten zehn Treffer. `links` zählt Links und `domains` verweisende Domains. Wenn vorhanden, zählt `follow` die Follow-Links. `rank` und `domainRank` geben die Stärke von Seite und Domain auf einer Skala von 0 bis 1.000 an. `additionalIntents` nennt weitere Suchabsichten, etwa `local` für die Suche vor Ort. Beim Filtern zählt weiter die Hauptabsicht `intent`. Fehlt eine Angabe, ist sie unbekannt.

## So fragst du

- „Welche Seiten sollte ich zuerst überarbeiten?“
- „Zeig mir Keywords auf Position 8 bis 20 mit mehr als 200 Suchen und leg sie auf eine Liste.“
- „Wie haben wir uns zu _Gartenhaus_ seit Januar entwickelt?“

## Werkzeuge

| Werkzeug              | Was es tut                                                                                                                                                                                                                                                                                                              | Recht   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `keywords_list`       | `chances` nennt, was sich jetzt lohnt, `rows` die Keywords nach Filter, `summary` Summen und Offenes, `overlaps` konkurrierende Seiten, `groups` Themen und Listen. `details` und `history` zeigen ein Keyword über Begriff oder ID mit Kennzahlen, Notiz und Verlauf, `lookup`, welche Begriffe schon gespeichert sind | `read`  |
| `keywords_save`       | Legt bis zu 200 Keywords an, ändert eines oder viele, trägt eigene Messwerte ein                                                                                                                                                                                                                                        | `write` |
| `keyword_groups_list` | Listen, Tags, Themen, Status und gespeicherte Ansichten                                                                                                                                                                                                                                                                 | `read`  |
| `keyword_groups_save` | Legt sie an, ändert sie und benennt Themen um                                                                                                                                                                                                                                                                           | `write` |

Für `keywords_list` nutze `filter.listId` mit der Listen-ID aus `keyword_groups_list` oder `filter.list` mit dem Namen. Für beobachtete Keywords mit Verlauf nutze `rankings_preview`.

`write` entscheidet nicht, welche Keywords beobachtet werden. Beobachtete Keywords misst ein bezahlter Zeitplan, deshalb gibt es dafür ein eigenes Recht. Auch ein Keyword, das ein Programm aus dem Papierkorb holt, wird nicht beobachtet.

Ein Thema entsteht, sobald ein Keyword es bekommt. Tags und Themen lassen sich löschen und 30 Tage lang zurückholen. Dann stehen auch die Zuordnungen wieder da. Hat ein Keyword inzwischen ein anderes Thema, behält es das neue.

Einen Tag bekommen Keywords über `tag` in `keywords_save`. Gibt es ihn noch nicht, wird er dabei angelegt. `keyword_groups_save` mit `tag_add` legt nur einen leeren Tag an, den noch kein Keyword hat.

`search` findet einen Teil des Keywords. Es steht neben `filter`, wie in allen anderen Werkzeugen.

## Gekaufte Kennzahlen

Suchvolumen, Schwierigkeit und Positionen kommen von einem Datenlieferanten. Ein Programm sieht sie nur, wenn die Vereinbarung mit dem Lieferanten Programme einschließt. Sonst sind die Felder `null`, und `missing` nennt `not_shared`. In der App siehst du sie immer. Betreiber finden die Einstellung unter [Ausgabe gekaufter Daten](market-export.md).

`keyword_data_preview` nennt den Preis für gespeicherte Keywords oder für beliebige `phrases`. Neue Begriffe brauchen keinen Schritt davor. Sie werden erst mit dem Kauf zu Keywords, die Vorschau speichert nichts. `newKeywords` sagt, wie viele das sind. Dafür braucht ein Programm auch `write` für Keywords.

Mit einem [zweiten Datenanbieter](providers.md#verbundene-programme) kann die Vorschau eine Position `second_source` enthalten: Kennzahlen von SE Ranking für Keywords ohne Suchvolumen oder für alle, wenn SE Ranking zuerst kommt. Eine Bestätigung kauft beide Positionen, das Budget zählt beide, und `runs` nennt für jede einen Lauf. Der Preis der zweiten Position deckt die Lücken, die bleiben können. Gekauft werden nur die, die wirklich bleiben. Kommt SE Ranking zuerst und dürfen Programme es nicht nutzen, lehnt die Vorschau mit `not_shared` ab und kauft nichts.

## REST-Pfade

Alle Pfade stehen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                                       | Inhalt                                                             |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `GET` und `POST /keywords`, `GET` und `PATCH /keywords/{keywordId}`                        | Keywords finden, anlegen, lesen und ändern                         |
| `POST /keywords/bulk`, `/keywords/lookup`                                                  | Mehrere ändern, prüfen, welche Begriffe es gibt                    |
| `GET /keywords/insights/…`                                                                 | `chances`, `summary`, `overlaps`, `groups`, `compare` und weitere  |
| `GET /keywords/{keywordId}/history`, `/results`, `/moves`                                  | Verlauf, gespeicherte Ergebnisseite und was sich darauf bewegt hat |
| `POST /keywords/{keywordId}/readings`                                                      | Einen eigenen Messwert eintragen                                   |
| `GET /keywords/target-pages`                                                               | Zielseiten mit ihren Keywords                                      |
| `/keywords/lists`, `/tags`, `/topics`, `/stages`, `/views`                                 | Gruppen lesen, anlegen und ändern                                  |
| `DELETE /keywords/{keywordId}` und `POST …/restore`, ebenso für Listen, Tags und Ansichten | 30 Tage Papierkorb und zurück                                      |
| `DELETE /keywords/topics?topic=…` und `POST /keywords/topics/restore`                      | Ein Thema löschen und zurückholen                                  |
| `GET /keywords/export`                                                                     | Eine Auswahl als CSV, Excel oder JSON                              |

Statt `{keywordId}` kannst du den Begriff schreiben. Gibt es ihn für mehrere Länder oder Geräte, nennt die Antwort sie. Breite Listen antworten mit einer kurzen Auswahl der Spalten, die für die meisten Fragen reicht. Mit `fields` nennst du die Spalten selbst, etwa `phrase,cpc,lists`, und `all` liefert alle.
