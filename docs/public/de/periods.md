# Zeiträume und Vergleiche

Wähle **Zeitraum**, um Zahlen für dieselben Tage zu vergleichen. Die folgende Auswahl zählt in der App volle Tage.

| Auswahl | Tage |
| ------- | ---- |
| 7 T     | 7    |
| 1 M     | 30   |
| 3 M     | 90   |
| 6 M     | 180  |
| 12 M    | 365  |
| 16 M    | 480  |

Unter **Rankings** gibt es zusätzlich **2 M** (60 Tage) und **24 M** (730 Tage). Die Messungen von heute kommen hinzu. Rankings öffnet mit **Ohne Vergleich**.

- Eine Stufe zählt immer feste Tage zurück, nie Kalendermonate. Die Tage richten sich nach UTC.
- Der Zeitraum endet gestern, am letzten vollständigen Tag. Der heutige Tag erscheint nur im Livewert der Besucherübersicht und bei Messungen zu einem Zeitpunkt, etwa Rankings, lokalen Messungen, Inhaltsprüfungen und Importen.
- Die Übersicht öffnet mit einem Monat, Rankings und die Domain-Übersicht mit drei Monaten. Seiten ohne Werte für einen Zeitraum zeigen keine Auswahl.

In [REST](rest-api.md) und [MCP](mcp.md) zählt `period=1m` vom Enddatum einen Kalendermonat zurück. Endet der Zeitraum etwa am 31. März, beginnt er am 1. März. Für genau dieselben Tage wie in der App gib `from` und `to` an. Nutze für 24 Monate im [Ranking-Verlauf](mcp-rankings.md) die beiden Daten.

## Vergleich wählen

Öffne **Vergleich**, um die Optionen zu sehen. Zeige auf das Symbol, um deine aktuelle Wahl zu prüfen.

| Auswahl        | Womit verglichen wird                        |
| -------------- | -------------------------------------------- |
| Zeitraum davor | Gleich viele Kalendertage direkt davor       |
| Vorjahr        | Dieselben Tage ein Jahr davor                |
| Ohne Vergleich | Nichts, du siehst nur den gewählten Zeitraum |

Wählst du unter **Rankings** die **7 T**, siehst du sieben volle Tage und heute. Mit **Zeitraum davor** vergleichst du diese acht Tage mit den acht Tagen direkt davor.

- Die Wahl gilt für die ganze Seite und steht in der Adresse. Ein Lesezeichen oder ein geteilter Link öffnet sie wieder.
- Fehlen Daten für das Vorjahr, ist der Eintrag gesperrt und nennt den Monat, ab dem es geht, soweit er bekannt ist.
- Für einzelne Zeilen der Google-Suche kannst du bis zu 90 Tage mit dem Vorjahr vergleichen. Bei gespeicherten Summen sind auch längere Vergleiche möglich, wenn die Daten vorliegen.
- Einzelne Werte ohne Vorjahr zeigen keine Veränderung. Das betrifft die Zeilen der Tabellen, Ziele und Besuche über KI-Assistenten.
- Seiten ohne frühere Werte zeigen das Symbol nicht.

## Wenn Tage fehlen

- Die Search Console liefert endgültige Werte etwa drei Tage später. Bis dahin endet das Diagramm früher und nennt diese Tage **Noch nicht geliefert**. Sie zählen nie als null und der Vergleich nutzt gleich viele Tage.
- Google Analytics zählt Tage in der Zeitzone der Property. Ein Tag kann deshalb einige Stunden lang unvollständig sein.
- Ist nur ein kürzerer Bericht gespeichert, siehst du ihn als teilweise Abdeckung, während der Rest lädt. Werte aus deinen eigenen Quellen zu laden, kostet nichts.
- Eindeutige Besucher gibt es nur für Zeiträume, die die Quelle selbst gezählt hat. Aus einzelnen Tagen lassen sie sich nicht addieren.
