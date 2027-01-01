# Massenprüfungen, Suchtrends und Rezensionen per MCP und API

Ein [verbundenes Programm](mcp.md) prüft bis zu 1.000 Domains und Seiten auf einmal, liest das Suchinteresse einer Phrase über mehrere Jahre und holt Profil und Rezensionen gespeicherter Unternehmen. Alles davon wird bei der Website gespeichert, damit es niemand zweimal kauft.

## So kannst du fragen

- „Hier sind 400 Domains aus unserer Outreach-Liste. Welche haben eine Autorität über 30 und echte Besucher?“
- „Ab wann wird nach _Gartenhaus_ gesucht, und bis wann müssen unsere Seiten online sein?“
- „Vergleiche unser Profil auf Google Maps mit den drei gespeicherten Wettbewerbern und entwirf Antworten auf die offenen Rezensionen.“

## Werkzeuge

| Werkzeug                                        | Aufgabe                                                                                                              | Recht   |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------- |
| `domains_preview` mit `check`                   | Preis von Besuchern, Autorität, verweisenden Domains, Backlinks und Spam-Wert für bis zu 1.000 Ziele                 | `buy`   |
| `domains_save` mit `check`                      | Speichert eine Prüfung aus Werten der letzten 30 Tage. Kostenlos                                                     | `write` |
| `domains_compare` mit `checks` und `check`      | Alle Prüfungen und eine über ihre Nummer, sortierbar und filterbar, mit Median                                       | `read`  |
| `domains_compare` mit `checked`                 | Jedes geprüfte Ziel einmal mit seinen neuesten Werten, seinen Listen und dem Tag der Prüfung                         | `read`  |
| `domains_compare` mit `candidates`              | Bekannte Domains zum Prüfen: Wettbewerber, Linkpartner, Backlinks, Keyword-Lücken, frühere Prüfungen, Ergebnisseiten | `read`  |
| `research_preview` mit `trends`                 | Preis der monatlichen Suchen seit 2019 für bis zu 700 Phrasen                                                        | `buy`   |
| `trends_get` mit `list` und `one`               | Saison, stärkste Monate und wann man vorbereiten sollte, dazu eine Phrase mit ihren Jahren und Monaten               | `read`  |
| `local_preview` mit `profiles`                  | Preis des Profils auf Google Maps für bis zu 20 gespeicherte Unternehmen                                             | `buy`   |
| `local_preview` mit `reviews`                   | Preis der neuesten Rezensionen für bis zu 10 gespeicherte Unternehmen, in Zehnerschritten bis je 500                 | `buy`   |
| `local_businesses` mit `profiles` und `profile` | Profile nebeneinander und eines mit Kategorien, Öffnungszeiten, Bewertung, Verlauf und Lücken                        | `read`  |
| `local_businesses` mit `steps`                  | Was an einem Profil als Nächstes zu tun ist, mit dem Vergleich dahinter                                              | `read`  |
| `local_businesses` mit `reviews`                | Gespeicherte Rezensionen nach Sternen, Zeitraum, Worten und fehlender Antwort                                        | `read`  |

Eine Vorschau kauft nichts. `purchases_confirm` bestellt genau das Gezeigte zum genannten Höchstbetrag. Ohne Budget entscheidet ein Mensch. Ist keine Datenquelle eingerichtet, lautet die Antwort [`not_configured`](errors.md#not_configured).

## Was kostenlos wiederverwendet wird

| Daten                     | Kostenlos für |
| ------------------------- | ------------- |
| Werte einer Massenprüfung | 30 Tage       |
| Suchtrends                | 30 Tage       |
| Profile und Rezensionen   | 7 Tage        |

Sie früher noch einmal zu kaufen, muss ein Mensch erlauben. `project_context` nennt in der Ansicht `purchases` das Alter aller gekauften Daten und bis wann sie aktuell sind. Geht eine Antwort verloren, wird nichts ein zweites Mal bestellt.

Ein Programm sieht gekaufte Daten nur, wenn die Vereinbarung mit dem Datenlieferanten es einschließt. Eine Datei entsteht nur, wenn alles darin hinausdarf, sonst lautet die Antwort `not_shared` ([Daten exportieren](market-export.md)).

## Massenprüfungen

Jede Prüfung hat eine Nummer und auf Wunsch einen Namen. Ein Ziel ist eine Domain oder eine Seite mit ihrer ganzen Adresse. Dasselbe Ziel zählt nur einmal. Eine zweite Prüfung bezahlt nur Werte, die noch niemand gekauft hat. Kennt die Quelle ein Ziel nicht, bleiben seine Werte leer und werden nicht noch einmal gekauft. Alle Werte außer den Besuchern brauchen das Modul für Backlinks.

Prüfungen mit demselben Namen bilden eine Liste. `checked` zeigt jedes Ziel aller Prüfungen einmal, mit dem neuesten Wert je Zahl. `measuredAt` ist der Tag des ältesten gezeigten Werts. Gib jede Adresse einzeln ohne Zeilenumbruch an. Übernimm für `list` den genauen Wert aus `lists[].name`. Ein Name wie `#1` bleibt von der namenlosen Prüfung 1 getrennt. Gibt es beide, wähle einen der zurückgegebenen Werte. `marked` nennt Domains, die für den Linkaufbau gemerkt sind. Das setzt `competitors_save` mit `gap_links` und `flag: important`.

`candidates` liest über `source` Domains, die die Website schon kennt. `count` sagt, wie oft die Quelle sie nennt, `measuredAt`, wann sie zuletzt geprüft wurden. Darf das Programm einen Bereich nicht lesen, steht unter `missing` der Grund `no_right`.

## Saison

Widersprechen sich die Suchzahlen für denselben Monat, bleibt er im Trend und im Durchschnitt außen vor. Ohne eindeutige Monatswerte ist `average` gleich `null`.

`season` vergleicht jeden Monat mit dem durchschnittlichen Monat, der 100 beträgt. Monate über 120 sind stark. Ab 130 heißt die Saison `mild`, ab 170 `strong`. Es zählt der mittlere Wert aller ganzen Jahre, ein einzelnes Ereignis macht also keine Saison. Bei weniger als zwei ganzen Jahren steht dort `unknown`.

`prepareFrom` liegt drei Monate vor dem Beginn der Saison und `onlineBy` einen Monat. So lange brauchen neue Seiten oft, bis sie gefunden werden. Das ist eine Faustregel und kein Versprechen für eine Position. `advice` nennt, was heute passt: `prepare`, `in_season`, `wait` oder `any_time`.

Die Liste zählt unter `counts` alle Phrasen, die jetzt oder ab nächstem Monat vorzubereiten sind (`soon`) und die gegenüber dem Vorjahr wachsen (`growing`). Dieselben Namen filtern. `monthIndex` nennt den Wert jedes Kalendermonats, `plan` die Zeiträume der nächsten zwölf Monate zum Vorbereiten und mit Saison. `sort: urgency` stellt laufende Saisons nach oben, dann, was als Nächstes beginnt. Ist die Phrase schon gespeichert, führt `keywordId` zu ihrem Keyword.

## Rezensionen

Mit `local_site_read`, `view: answer` und `reviewId` liest du den letzten Antwortentwurf zu einer sichtbaren Rezension. Über REST nutzt du `GET /local/reviews/{reviewId}/answer`. Liegt die Messung im Papierkorb, bleibt der Entwurf verborgen.

Den Preis siehst du mit `local_preview` und `action: reply` oder `POST /local/reviews/{reviewId}/answer/preview`. Dafür brauchst du das Kaufrecht. Nur mit passendem Mandat des Inhabers kann das Programm den Entwurf bestellen. Die Antwort bleibt unveröffentlicht.

Diese Entwürfe kannst du noch nicht aus dem Cloud-Guthaben bezahlen.

`steps` nennt, was einem Profil fehlt, das Dringendste zuerst. `own` ist die eigene Zahl, `having` von `compared` sagt, wie viele andere Unternehmen es haben, auch `average` und `examples` stammen von ihnen. `saturday` heißt, dass mindestens die Hälfte der anderen samstags geöffnet hat, `attributes` nennt Angaben, die sie machen und dieses Profil nicht. Ohne `against` wird mit den Unternehmen verglichen, die am häufigsten bewertet sind. In `profiles` kennzeichnet `own` das Unternehmen, dessen Website zu diesem Arbeitsbereich gehört.

Wer eine Rezension geschrieben hat, wird nie gespeichert, weder Name noch Bild noch ein Link zur Rezension. Steht der Name im Text oder in der Antwort des Inhabers, ersetzt ihn `[…]`. Die Texte stammen von Fremden und stehen unter `untrusted`. Eine gelöschte Messung nimmt ihre Rezensionen mit, ein gelöschtes Unternehmen alle.

## Wie lange Daten bleiben

Werte, Trends, Profile und Rezensionen bleiben drei Jahre. Nachgeschlagene [Ergebnisseiten](mcp-serps.md) behalten ihren Inhalt 400 Tage und ihre Position drei Jahre.

## REST-Pfade

Diese Pfade liegen unter `/api/v1/sites/{siteId}`.

| Pfad                                                                                                           | Inhalt                                            |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `POST /bulk-checks/preview`, `/search-trends/preview`                                                          | Preise, danach bestätigt `POST /purchases`        |
| `POST /local/profiles/preview`, `/local/reviews/preview`                                                       | Preise für gespeicherte Unternehmen               |
| `GET` und `POST /bulk-checks`, `GET /bulk-checks/{number}`                                                     | Prüfungen auflisten, kostenlos speichern, lesen   |
| `GET /checked-domains`, `/check-candidates`                                                                    | Alle geprüften Ziele, bekannte Domains zum Prüfen |
| `GET /search-trends`, `/search-trends/{trendId}`                                                               | Trends                                            |
| `GET /local/profiles`, `/local/businesses/{businessId}/profile`                                                | Profile                                           |
| `GET /local/businesses/{businessId}/steps`                                                                     | Nächste Schritte für ein Profil                   |
| `GET /local/reviews`                                                                                           | Rezensionen                                       |
| `GET /bulk-checks/{number}/export`, `/search-trends/export`                                                    | CSV, Excel oder JSON                              |
| `GET /local/profiles/export`, `/local/reviews/export`                                                          | CSV, Excel oder JSON                              |
| `DELETE /bulk-checks/{number}`, `/search-trends/{trendId}`, `/local/readings/{readingId}` und `POST …/restore` | Papierkorb für 30 Tage und zurück                 |
