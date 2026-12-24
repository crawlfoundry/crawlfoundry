# Lokale Rankings auf der Karte

Lokale Rankings zeigt, wo deine Website bei Google an mehreren Punkten eines Gebiets steht, zum Beispiel in einer ganzen Stadt. Gemessen werden normale Suchergebnisse. Rankings in Google Maps gehören nicht dazu. [Karten als Hintergrund](installation.md#karten-für-lokale-rankings) sind optional.

## Eine Messung planen

1. Öffne **Lokale Rankings** und wähle **Messung planen**. Wähle Ort, Keywords, Geräte, Raster und Termine.
2. Prüfe den Preis je Lauf und insgesamt. Jeder Punkt zählt einmal je Keyword und Gerät. Ein Keyword auf einem Gerät im kleinsten Raster sind neun Abrufe.
3. Bestätige. **Standort speichern** allein legt einen Entwurf an und kauft nichts.

Setze für eine einzelne Messung **Max. Termine** auf 1 und lass **Später starten** aus. Ein Preis gilt höchstens fünf Minuten. Ändert sich später der Tarif oder das Konto, hält der Zeitplan mit **Tarif nicht verfügbar** an. Prüfe den Preis dann unter **Standorte & Zeitpläne** erneut und bestätige ihn. Bricht eine Lieferung ab, bleibt der Höchstbetrag reserviert, bis der ursprüngliche Beleg gefunden ist. Nichts wird doppelt bestellt.

## Die Karte lesen

Eine Markierung wie `>5` heißt, dass deine Website bis Position 5 nicht vorkam. Eine gestrichelte Markierung steht für eine unvollständige oder fehlende Messung, ein Strich für gar keine. Wähle einen Punkt, um die ursprünglichen Treffer der Reihe nach zu sehen.

Ein Anteil wie 3/8 zählt nur Punkte, die tief genug geprüft wurden. Der Verlauf vergleicht nur dieselben Koordinaten mit gleichem Gebiet, gleicher Quelle und gleicher Tiefe. Ein fehlender Punkt zählt nie als Verlust.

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
