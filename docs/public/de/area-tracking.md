# Lokale Rankings auf der Karte

Lokale Rankings zeigt, wo deine Website bei Google an mehreren Punkten eines Gebiets steht, zum Beispiel in einer ganzen Stadt. Der Reiter **Organisch** zeigt normale Suchergebnisse, der Reiter **Google Maps** die Plätze deines Unternehmens in Google Maps. [Karten als Hintergrund](installation.md#karten-für-lokale-rankings) sind optional.

## Eine Messung planen

1. Öffne **Lokale Rankings** und wähle **Messung planen**. Wähle Ort, Keywords, Geräte, Raster und Termine.
2. Prüfe den Preis je Lauf und insgesamt. Jeder Punkt zählt einmal je Keyword und Gerät. Ein Keyword auf einem Gerät im kleinsten Raster sind neun Abrufe. Auch Punkte und Suchen ohne Treffer werden berechnet.
3. Bestätige. **Standort speichern** allein legt einen Entwurf an und kauft nichts.

Setze für eine einzelne Messung **Max. Termine** auf 1 und lass **Später starten** aus. Ein Preis gilt höchstens fünf Minuten. Ändert sich später der Tarif oder das Konto, hält der Zeitplan mit **Tarif nicht verfügbar** an. Prüfe den Preis dann unter **Standorte & Zeitpläne** erneut und bestätige ihn. Bricht eine Lieferung ab, bleibt der Höchstbetrag reserviert, bis der ursprüngliche Beleg gefunden ist. Nichts wird doppelt bestellt.

## Neu messen

Die Leiste unter der Karte misst ein gespeichertes Raster neu, unabhängig vom Zeitplan. Wähle Keywords und Gerät. Neben dem Knopf stehen Menge, Einzelpreis, Zahler, verfügbares Guthaben und wie lange der Preis gilt. **Für höchstens … messen** kauft genau das, ohne weitere Rückfrage. Der Zeitplan bleibt, wie er ist.

Während der Messung zeigt die Leiste den Fortschritt. Du kannst die Seite verlassen. Nicht gemessene Punkte werden nicht berechnet. Von einem Raster läuft immer nur eine Messung.

## Die Karte lesen

Eine Markierung wie `>5` heißt, dass deine Website bis Position 5 nicht vorkam. Eine gestrichelte Markierung steht für eine unvollständige oder fehlende Messung, ein Strich für gar keine. Wähle einen Punkt, um die ursprünglichen Treffer der Reihe nach zu sehen.

Ein Anteil wie 3/8 zählt nur Punkte, die tief genug geprüft wurden. Der Verlauf vergleicht nur dieselben Koordinaten mit gleichem Gebiet, gleicher Quelle und gleicher Tiefe. Ein fehlender Punkt zählt nie als Verlust.

## Google Maps messen

1. Öffne den Reiter **Google Maps** und wähle **Messung planen**.
2. Wähle dein Unternehmen. Füge dafür die lange Adresse aus Google Maps ein, das ist kostenlos. Du kannst auch einen Eintrag aus einer vorhandenen Messung übernehmen oder kostenpflichtig nach Namen und Ort suchen.
3. Prüfe Raster und Keywords, danach Preis und Höchstbetrag, und bestätige.

Das Raster liegt um dein Unternehmen herum. Koordinaten, Markt, Gerät und Höchstbeträge findest du unter **Weitere Einstellungen**. Je Punkt werden bis zu 20 Einträge geprüft.

`>20` heißt, dass dein Unternehmen nicht unter den 20 gelieferten Einträgen war. Solche Punkte zählen nicht als Treffer und nicht im Durchschnitt. Deshalb steht daneben, an wie vielen Punkten es gefunden wurde. Ein Strich steht für einen Punkt ohne Ergebnis und zählt nirgends mit.

Wähle einen Punkt, um die Einträge dort zu sehen. Unter **Vergleich mit anderen Unternehmen** stehen die Unternehmen, die in derselben Messung vorne lagen. Dafür fallen keine weiteren Kosten an.

**Letzter Lauf** unter **Standorte & Zeitpläne** zeigt, ob eine Messung geklappt hat, warum nicht und was sie gekostet hat.

## Profile vergleichen und Rezensionen beantworten

Der Reiter **Profile** stellt dein Profil auf Google Maps neben bis zu vier andere Unternehmen: Bewertung, Fotos, Kategorien, Öffnungszeiten und was fehlt.

- **Nächste Schritte** nennt, was zuerst zu tun ist. Jeder Schritt sagt, warum, zum Beispiel mit der Zahl kritischer Rezensionen ohne Antwort.
- **Darüber schreiben Kunden** zeigt die Wörter, die Google in den Rezensionen am häufigsten findet. Ein Klick zeigt die geladenen Rezensionen, in denen eines vorkommt.
- **Antworten** öffnet eine Rezension mit Platz für deine Antwort an den Kunden. **Kopieren und bei Google öffnen** kopiert den Text und öffnet das Profil. Crawl Foundry veröffentlicht dort nichts.
- **Vorschlag schreiben** entwirft diese Antwort in der Sprache der Rezension, mit Marke, Ton und Regeln, die du unter **Wissen** bestätigt hast. Ein Text, der eine Erstattung, einen Rabatt oder einen Betrag verspricht, den du nicht bestätigt hast, wird verworfen. Der Höchstpreis und wer zahlt stehen neben dem Knopf. Vom Guthaben wird nur ein brauchbarer Text berechnet. Beim eigenen KI-Zugang berechnet der Anbieter auch einen Versuch ohne brauchbaren Text. Dein eigener Text kommt mit **Rückgängig** zurück. Lies den Vorschlag immer, bevor du ihn veröffentlichst.

**Aktualisieren** lädt Profile und die neuesten Rezensionen zu einem Preis mit Höchstbetrag. Werte der letzten 7 Tage sind kostenlos.

## Eine Messung importieren

Mit **Import** fügst du ein Keyword auf einem Gerät zu einem Zeitpunkt hinzu. Der Import kauft nichts und ruft keine der Adressen auf. Behalte jeden geplanten Punkt in der Datei.

```json
{
  "kind": "areaMeasurement",
  "domain": "shop.example",
  "rivals": ["market.example"],
  "phrase": "Blumenladen",
  "market": {
    "engine": "google",
    "market": "DE",
    "language": "de",
    "device": "mobile",
    "location": "Mitte"
  },
  "observedAt": 1774872000000,
  "source": "Export",
  "sourceVersion": "1",
  "center": { "lat": 52.51, "lon": 13.4 },
  "radiusM": 1000,
  "depth": 3,
  "points": [
    {
      "lat": 52.513,
      "lon": 13.4,
      "urls": ["https://market.example/", "https://shop.example/", "https://other.example/"]
    },
    { "lat": 52.507, "lon": 13.4, "urls": null }
  ]
}
```

- `domain` muss zur Website passen. In `rivals` passen bis zu vier weitere Domains. Subdomains gehören zu ihrer Domain.
- `observedAt` ist der Zeitpunkt in UTC-Millisekunden und liegt in der Vergangenheit. `device` ist `mobile` oder `desktop`.
- `radiusM` umfasst 1 bis 100.000 Meter mit 1 bis 225 verschiedenen Punkten im Kreis. `depth` ist 1 bis 100.
- `urls` nennt die öffentlichen Treffer ab Position 1 ohne Lücken, ohne Parameter und Anker. `null` heißt, dass keine Messung vorliegt.
- Die Datei darf bis zu 1.000.000 Byte groß sein.

Eine gespeicherte Messung lässt sich nicht ändern. Zum Korrigieren löscht ein Verwalter sie und du importierst die berichtigte Datei.
