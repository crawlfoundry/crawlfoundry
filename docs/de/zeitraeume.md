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
