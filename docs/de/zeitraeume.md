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
- Ein Quellenbericht endet am letzten Tag, den die Quelle gemeldet hat (`windowEnding(letzterTag, stufe)`). Search Console liefert endgültige Tage etwa drei Tage später, Besucherquellen melden auch den laufenden Tag.
- Eigene Messungen einer Website wie Ranking-Prüfungen, Importe und lokale Messungen zeigen zusätzlich den laufenden Tag, damit ein frisches Ergebnis sofort sichtbar ist. Der Beginn ihres Fensters ist derselbe.
- Ein Tag, den eine Quelle noch nicht geliefert hat, ist offen und nie null. Eine längere Stufe als der gespeicherte Bericht zeigt die gespeicherten Tage als Teilabdeckung und lädt den Rest nach.

## Wo die Auswahl sitzt

Der Zeitraum ist eine Segment-Leiste im Seitenkopf direkt vor den Aktionen. Das Site Audit führt ihn in den Verlaufskarten. Seiten ohne zeitabhängige Zahlen zeigen keine Auswahl. Standard ist 1 M (Rankings: 3 M) und steht nicht in der Adresse. Eine Adresse aus einer älteren Version öffnet die nächste Stufe, die mindestens so lang ist: 28 wird zu 30, 60 und 84 zu 90, `4w` zu `1m` und `12w` zu `3m`.

## Gespeicherte Berichte

Berichte aus der Zeit vor dieser Definition umfassten Kalendermonate. Sie bleiben gespeichert. Ein gespeicherter Bericht steht nur dann für seine Stufe, wenn er genau so viele Tage umfasst, sonst wird das Fenster neu geladen (`period_days.sql`).

## Dashboard und Organisationsseite

Beide zeigen sofort die beste gespeicherte Abdeckung des gewählten Fensters, je Website und Quelle: den Bericht der Stufe selbst, sonst einen längeren gespeicherten Bericht auf das Fenster zugeschnitten (6 M aus den gespeicherten 12 M), sonst den längsten kürzeren als Teilabdeckung. Ein Bericht zählt mit seinen Tagen in dem Fenster, das am neuesten Tag der Quelle endet. Ein alter Bericht zählt also weniger.

Fehlt der Bericht der gewählten Stufe oder ist er veraltet, lädt er sich im Hintergrund selbst: nur für eine verbundene Quelle, nur wenn die Person abrufen darf, einmal je gespeichertem Stand, zwei Websites gleichzeitig und nach 20 Sekunden erneut, solange die Quelle belegt ist. Nichts davon ist ein bezahlter Abruf. Zeichen neben dem Kartentitel sagen, was gerade gilt (lädt, Daten ab einem Datum, älterer Stand, Summe der Tagesbesuche, fehlgeschlagener Abruf). Karten, Werkzeugzeile und Spalten bleiben in jeder Stufe gleich. Eindeutige Besucher gibt es nur für ein exakt gespeichertes Fenster. Ein Zuschnitt addiert die Besuche je Tag und kennzeichnet die Karte, statt sie umzubenennen.
