# Gebietsmessung

[English](../area-tracking.md)

Öffne **Lokale Rankings** für die gewünschte Website und wähle den Zeitraum in der Kopfzeile. Klicke auf **Import**. Füge JSON ein oder wähle eine UTF-8-Datei aus. Prüfe die Vorschau und speichere die Messung. Eine Datei enthält ein Keyword für ein Gerät und einen Messzeitpunkt. Übernimm alle geplanten Koordinaten, auch wenn Ergebnisse fehlen.

Die Karte zeigt die importierten Koordinaten und ihre Entfernungen vom Mittelpunkt. Eine [Hintergrundkarte](betrieb.md#karten-für-lokale-rankings) ist optional. Kostenpflichtige Kartenbilder erfordern eine eigene Bestätigung. Der Import ruft keine Treffer-URLs auf, löst weder Käufe noch Kampagnen aus und verändert die normalen Rankings nicht. Ein Local Pack in einer einzelnen Suche sagt nichts über das übrige Gebiet aus.

## Messungen planen

Für eine einmalige Messung setze **Max. Termine** auf **1** und lasse **Später starten** ausgeschaltet. Ein Begriff auf einem Gerät im kleinsten Raster ergibt neun Abfragen. Prüfe den Preis und bestätige die Aktivierung. **Standort speichern** legt nur einen Entwurf an. Der Status **Abgeschlossen** bedeutet, dass alle Termine zugelassen wurden. Prüfe anschließend die gespeicherten Treffer je Messpunkt.

Eine Preisvorschau gilt höchstens fünf Minuten und endet spätestens mit dem Tarif. Die Zustimmung gilt einmalig für diese Sitzung, Auswahl, Preisberechnung und Kontoverbindung. Nach Ablauf, einer Änderung oder einem Konflikt die Vorschau erneut prüfen und bestätigen. Zum Fortsetzen den Dialog dafür neu öffnen. Ältere Clients ohne Angebotskennung müssen vor einer kostenpflichtigen Aktivierung oder Fortsetzung aktualisiert werden. Bestehende Zeitpläne lassen sich weiterhin pausieren oder beenden.

Im Eigenbetrieb mit direkt angebundenem DataForSEO-Konto wählst du **Messung planen**. Lege Keywords, Geräte, Raster und Termine fest. Prüfe den Preis je Termin und für die gesamte Serie. Jeder Messpunkt zählt einmal pro Keyword und Gerät. Die Abfrage misst organische Google-Ergebnisse am jeweiligen Standort. Für Google Maps gelten diese Werte nicht.

Der Worker prüft vor dem Einkauf Konto, Tarif, Rechte und Budget. Bei **Tarif nicht verfügbar** prüfe die Kontoeinstellungen und bestätige den aktuellen Preis unter **Standorte & Zeitpläne** erneut. Das gilt nach dem Update auch für zuvor aktive Pläne ohne gespeicherte Kontobindung. Bis zur neuen Bestätigung ruhen diese Pläne.

Bei einer unterbrochenen Übermittlung sucht der Worker nach dem ursprünglichen Beleg. Derselbe Auftrag wird nicht erneut gekauft. Bleibt der Ausgang unklar, zählt der reservierte Höchstbetrag weiter gegen das Budget. Fehlende Messpunkte bleiben im Messstand erkennbar.

## Dateiformat

Dieses fiktive Beispiel veranschaulicht das [Importformat](../../packages/contracts/src/area-measurement.ts). Ersetze die Angaben durch eigene Messungen, die du mit deinem Team teilen darfst. Der Beispielzeitpunkt ist der 30. März 2026 um 12 Uhr UTC.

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

- `domain` muss der Website entsprechen. Trage unter `rivals` bis zu vier Vergleichsdomains ein. Eine Domain schließt ihre Subdomains ein. Die Domains dürfen sich nicht überschneiden.
- Verwende Land und Sprache aus den [Website-Einstellungen](../../packages/contracts/src/settings.ts), `google`, `mobile` oder `desktop` sowie den Gebietsnamen unter `location`. Gib die Quelle und ihre Version einheitlich an. Die Messzeit `observedAt` ist ein UTC-Unix-Zeitstempel in Millisekunden und darf nicht in der Zukunft liegen.
- Gib Breitengrade von −90 bis 90 und Längengrade von −180 bis unter 180 in Dezimalgrad an. Setze den Längengrad an den Polen auf null. Der Radius beträgt 1 bis 100.000 Meter. Plane 1 bis 225 verschiedene Punkte im Kreis oder auf seinem Rand ein. Die Karte berechnet Entfernungen auf einer Kugel.
- Die geplante Prüftiefe liegt zwischen 1 und 100. Trage je Messpunkt die verschiedenen öffentlichen HTTP(S)-URLs lückenlos ab Platz 1 bis zum letzten geprüften Rang ein. Lasse Zugangsdaten, Ports, Abfrageparameter und Fragmente weg. Bei einer fehlenden Messung steht unter `urls` der Wert `null`. Eine leere oder lückenhafte Liste belegt keine Abwesenheit. Datei und normalisierter Inhalt dürfen jeweils höchstens 1.000.000 UTF-8-Bytes umfassen.

## Karte und Verlauf lesen

Wähle Gebiet, Keyword, Gerät, Zeitpunkt, Domain und Entfernung vom Mittelpunkt. Öffne einen Punkt auf der Karte oder über die Auswahlliste. Dort stehen die Koordinaten, die geprüfte Tiefe und alle Treffer in ihrer Reihenfolge. Eine gestrichelte Umrandung kennzeichnet unvollständige oder fehlende Messungen. `>5` bedeutet, dass die Domain bis Platz 5 fehlt. Ein Strich bedeutet, dass keine auswertbare Messung vorliegt.

Die Abdeckung zeigt den Anteil der vollständig geprüften Punkte an allen geplanten Punkten. Für die Top 3 und Top 10 zählen jeweils nur Standorte, die mindestens bis Platz 3 beziehungsweise 10 geprüft wurden. Sind acht Punkte bis Platz 10 geprüft und zwei ausgefallen, ergeben drei Treffer in den Top 3 und sechs in den Top 10 die Anteile **3/8**, **6/8** und **8/10** Messabdeckung. Eine zusätzliche Teilmessung bis Platz 3 verändert nur den Top-3-Anteil. Nach einem Entfernungsfilter werden alle Bezugsgrößen neu berechnet.

Der Verlauf berücksichtigt dasselbe Gebiet, dieselbe Quelle und Version, dieselbe Prüftiefe und denselben Suchkontext. Die Gegenüberstellung vergleicht nur identische Koordinaten mit ausreichender Tiefe an beiden Terminen. Ein fehlender Punkt belegt keinen Verlust. Katalog und lange Verläufe zeigen jeweils 25 Messungen pro Seite, die neuesten zuerst.

Wer auf der Website auf das Keyword-Modul zugreifen darf, kann auch die URLs und Koordinaten lesen. Mit Bearbeitungsrechten kannst du importieren. Zum Löschen brauchst du Verwaltungsrechte. Gespeicherte Messungen bleiben unverändert. Lösche für eine Korrektur den ursprünglichen Stand und importiere die korrigierte Datei als neue Messung.
