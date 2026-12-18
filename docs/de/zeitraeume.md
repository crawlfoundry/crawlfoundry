# Zeiträume

Jede Seite und jede Quelle nutzt eine einzige Definition eines Zeitraums. Sie steht in `packages/contracts/src/monitoring.ts` (`periodSteps`, `periodWindow`, `windowEnding`, `nearestStep`).

## Die sechs Stufen

| Beschriftung | Tage |
| ------------ | ---- |
| 7 T          | 7    |
| 1 M          | 30   |
| 3 M          | 90   |
| 6 M          | 180  |
| 12 M         | 365  |
| 16 M         | 480  |

Eine Stufe zählt immer feste Tage zurück. Kalendermonate gibt es nicht: Ein Monat sind 30 Tage, im Februar wie im August. Tage sind UTC-Tage.

## Fenster und Vergleich

- `periodWindow(stufe, jetzt)` endet **gestern**, am letzten vollständigen Tag, und beginnt so viele Tage früher, wie die Stufe lang ist.
- Der Vergleich ist das gleich lange Fenster direkt davor.
- Jeder Quellenbericht nutzt genau dieses Fenster: Search Console, Umami und das eingebaute Tracking, GA4, Matomo, Plausible und Cloudflare. Besucher und Search Console zeigen deshalb dieselben Daten. Der laufende Tag gehört nie zu einem Quellenbericht. Seine Zahlen stehen nur in der Live-Kachel der Besucherübersicht.
- Search Console liefert endgültige Tage etwa drei Tage später. Das Fenster bleibt gleich. Diese Tage sind offen (`availableTo` nennt den letzten gelieferten Tag): Ein Chart beendet seine Linie dort und nennt die Tage „Noch nicht geliefert“, ein Zeichen neben dem Kartentitel sagt „Daten bis“ zu diesem Tag, und nichts wird als null gezeichnet oder addiert. Das Fenster davor wird über dieselbe Zahl gelieferter Tage gelesen, damit die Veränderung fair bleibt.
- Die eine Ausnahme: Eigene Messungen einer Website wie Ranking-Prüfungen, lokale Messungen, Content- und Wettbewerber-Prüfungen und Importe zeigen zusätzlich den laufenden Tag. Eine Messung ist ein Zeitpunkt, und ein frisches Ergebnis muss sofort sichtbar sein. Der Beginn ihres Fensters ist derselbe.
- Eine längere Stufe als der gespeicherte Bericht zeigt die gespeicherten Tage als Teilabdeckung und lädt den Rest nach.

## Wo die Auswahl sitzt

Der Zeitraum ist eine Segment-Leiste im Seitenkopf direkt vor den Aktionen. Das Site Audit führt ihn in den Verlaufskarten. Seiten ohne zeitabhängige Zahlen zeigen keine Auswahl. Standard ist 1 M (Rankings: 3 M) und steht nicht in der Adresse. Eine Adresse aus einer älteren Version öffnet die nächste Stufe, die mindestens so lang ist: 28 wird zu 30, 60 und 84 zu 90, `4w` zu `1m` und `12w` zu `3m`.

## Gespeicherte Berichte

Berichte aus der Zeit vor dieser Definition umfassten Kalendermonate. Sie bleiben gespeichert. Ein gespeicherter Bericht steht nur dann für seine Stufe, wenn er genau so viele Tage umfasst, sonst wird das Fenster neu geladen (`period_days.sql`).

Berichte aus der Zeit, als ein Quellenbericht noch am laufenden Tag endete, bei Search Console drei Tage zurück, bleiben ebenfalls gespeichert. Sie gehören zum früheren Endtag und werden von selbst neu geladen, sobald die Quelle für das neue Fenster berichtet hat. Bis dahin zeigt die Seite das Gespeicherte als Teilabdeckung, nie eine leere Karte (`source_window_end.sql`).

GA4 zählt Tage in der Zeitzone der Property. Bei einer Property westlich von UTC kann der gestrige Tag in den ersten Stunden des UTC-Tages noch laufen.

## Dashboard und Organisationsseite

Beide zeigen sofort die beste gespeicherte Abdeckung des gewählten Fensters, je Website und Quelle: den Bericht der Stufe selbst, sonst einen längeren gespeicherten Bericht auf das Fenster zugeschnitten (6 M aus den gespeicherten 12 M), sonst den längsten kürzeren als Teilabdeckung. Ein Bericht zählt mit seinen Tagen in dem Fenster, das am neuesten Tag der Quelle endet. Ein alter Bericht zählt also weniger.

Fehlt der Bericht der gewählten Stufe oder ist er veraltet, lädt er sich im Hintergrund selbst: nur für eine verbundene Quelle, nur wenn die Person abrufen darf, einmal je gespeichertem Stand, zwei Websites gleichzeitig und nach 20 Sekunden erneut, solange die Quelle belegt ist. Nichts davon ist ein bezahlter Abruf. Zeichen neben dem Kartentitel sagen, was gerade gilt (lädt, Daten ab einem Datum, älterer Stand, Summe der Tagesbesuche, fehlgeschlagener Abruf). Karten, Werkzeugzeile und Spalten bleiben in jeder Stufe gleich. Eindeutige Besucher gibt es nur für ein exakt gespeichertes Fenster. Ein Zuschnitt addiert die Besuche je Tag und kennzeichnet die Karte, statt sie umzubenennen.
