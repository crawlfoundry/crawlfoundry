# Wettbewerber-Pool

Jede Website hat genau einen Wettbewerber-Pool. Rankings, Wettbewerbsanalyse und Keyword-Recherche lesen und schreiben dieselben Einträge. Ein im Rank-Tracking verfolgter Wettbewerber steht also auch in der Wettbewerbsanalyse und umgekehrt.

## Zustände und Herkunft

Jeder Host steht einmal je Website, kleingeschrieben und ohne `www.`. Die eigene Domain und ihre Subdomains sind nie Wettbewerber.

- **Im Pool** (`confirmed`): von einer Person gewählt. Diese Hosts sind die festen Wettbewerber der Rankings, höchstens 10 je Website. Der Dienst prüft die Grenze, die Datenbank prüft sie noch einmal.
- **Vorschlag** (`suggested`): in den Suchergebnissen getrackter Keywords gefunden oder anderswo genannt und noch nicht entschieden. Plattformen wie Videoportale, soziale Netzwerke, Marktplätze und Lexika erscheinen nicht als Vorschlag.
- **Ausgeblendet** (`hidden`): verworfen. Die Erkennung holt einen ausgeblendeten Host nie zurück. Er fehlt auch in den Vergleichsvorschlägen der Wettbewerbsanalyse.

Die Herkunft hält fest, wer einen Host genannt hat: `tracking`, `analysis`, `research` oder `manual`. Ein Host behält jede Herkunft, die er einmal bekommen hat.

## Erkennung und Belege

Nachdem der Worker die Host-Summen des neuesten Messtags berechnet hat (siehe [Rankings-Lesemodell](rankings-lesemodell.md)), erneuert er die Vorschläge der Website. Er liest die Ansicht und das Segment mit den meisten Hosts an diesem Tag und behält bis zu 40 Hosts mit mindestens zwei Keywords. Jeder Eintrag trägt:

- **Keywords**: getrackte Keywords, in deren neuester Ergebnisliste der Host steht.
- **Gemeinsam**: davon die Keywords, auf denen auch die eigene Website rankt.
- **Top 10**: Keywords mit dem Host unter den ersten zehn.
- **Überschneidung**: Anteil der eigenen rankenden Keywords, auf denen der Host auch rankt.
- **Sichtbarkeit**: geschätzte Klicks des Hosts auf den getrackten Keywords, gemessen an Position 1 auf jedem Keyword.

Ein Vorschlag, den nur das Tracking genannt hat und der aus den neuesten Ergebnislisten fällt, verlässt den Pool. Hosts im Pool oder ausgeblendete Hosts behalten ihren Zustand, ihre Belege werden geleert.

Eine gespeicherte Wettbewerbsanalyse legt ihre Domain in den Pool. Ein neuer Host wird bestätigt, solange Platz ist, sonst wartet er als Vorschlag.

Wer einen Host aus dem Pool nimmt, macht ihn wieder zum Vorschlag, wenn getrackte Ergebnislisten ihn noch zeigen. Sonst wird der Eintrag gelöscht. Das Wiederherstellen eines ausgeblendeten Hosts folgt derselben Regel.

## Schnittstelle

Jede Route braucht die App-Header `X-Crawl-Session` und `X-Crawl-Access`, nimmt einen JSON-Körper und keine Query. Lesen braucht das Keyword-Modul, Ändern braucht Schreibrechte für die Website. Unbekannte und fremde Websites antworten gleich.

| Methode und Pfad                                     | Körper                                                                                                   | Antwort                                                                                                   |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/workspaces/{id}/competitors/pool/list` | `{ state?: 'confirmed' \| 'suggested' \| 'hidden', page?: number }`                                      | `CompetitorPool`: eine Seite mit 10 Einträgen, die Zahlen aller drei Zustände, die Grenze und `canManage` |
| `PUT /api/v1/workspaces/{id}/competitors/pool`       | `{ domain, state, source?: 'tracking' \| 'analysis' \| 'research' \| 'manual', label?: string \| null }` | `PoolResult` mit dem Eintrag. Ein voller Pool antwortet 409 `limit_reached`                               |
| `DELETE /api/v1/workspaces/{id}/competitors/pool`    | `{ domain }`                                                                                             | `PoolResult`. Ein unbekannter Host antwortet 404                                                          |

Die Schemas liegen in `@crawlfoundry/contracts/competitors`, der Browser-Client in `apps/web/src/competitor-pool-api.ts`. Die bisherigen Rankings-Routen `GET`, `PUT` und `DELETE /rankings/competitors/fixed` bleiben und lesen und schreiben die bestätigten Einträge des Pools.

## Upgrade

Das Upgrade übernimmt zuerst die festen Wettbewerber der Rankings in den Pool, in der Reihenfolge ihres Hinzufügens und mit ihren Namen. Danach ergänzt es die Domains gespeicherter Wettbewerbsanalysen und berechnet die Vorschläge aus den gespeicherten Host-Summen. Ein zweiter Lauf ändert nichts. Die bisherige Tabelle der festen Wettbewerber bleibt für den Datenbankeigentümer lesbar und nimmt keine Schreibzugriffe der App mehr an.
