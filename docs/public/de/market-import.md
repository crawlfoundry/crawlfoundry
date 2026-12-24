# Marktdaten importieren

Hast du Rankings oder Linkdaten aus einem anderen Werkzeug, kannst du sie für eine Website importieren. Ein Import kauft nichts, ruft keine der Adressen auf und ändert kein beobachtetes Keyword. Sehen kann ihn jeder, der denselben Bereich der Website lesen darf. Importiere nur Daten, die du speichern und teilen darfst.

## Eine Datei importieren

Die Knöpfe **Domain-Daten importieren** und **Linkdaten importieren** stehen in der Ansicht eines gespeicherten Messstands. Öffne unter **Aktivität** einen Auftrag und dort sein Ergebnis. Links aus der Search Console haben einen eigenen Import auf der Seite **Backlinks**, ebenso [lokale Rankings](area-tracking.md#eine-messung-importieren).

1. Wähle die Domain sowie Land, Sprache, Gerät und Ort. Sie müssen zur Datei passen. Der Zeitraum im Seitenkopf muss den Messtag enthalten.
2. Füge die Daten ein oder wähle eine Datei in CSV, TSV oder JSON. Die **CSV-Vorlage** enthält alle Spalten.
3. Trage Quelle, Messtag und Prüftiefe ein. Wähle **Einzelmessung** für einen einzelnen Tag und **Historischer Stand** für einen Punkt aus einer älteren Reihe. Kennzeichne Auszüge und aufgeteilte Dateien als **Teilbestand**.
4. Prüfe die Vorschau und wähle **Messstand speichern**. Jeder Import wird ein eigener Messstand.

Eine unvollständige Liste belegt nie, dass ein Ranking oder ein Link verschwunden ist. Fehlt deine Domain in einer Liste mit zwei Treffern bei einer Tiefe von 20, bleibt ihre Position unbekannt. Nur eine leere Liste oder alle 20 Positionen belegen, dass es keinen Treffer gab.

## CSV und TSV

Als Trennzeichen gelten Komma, Semikolon und Tabulator. Verwende eine Kopfzeile und einen Dezimalpunkt und setze Felder, die das Trennzeichen enthalten, in doppelte Anführungszeichen. Unbekannte Werte bleiben leer. Adressen sind öffentlich und enthalten keine Zugangsdaten, Parameter oder Anker.

```csv
keyword,position,url,absolute,volume,paid_position,paid_url,ai
rosen,9,https://shop.example/rosen,11,220,1,https://other.example/,own
tulpen,-,,,0,,,unknown
```

- Eine Zeile je Keyword. `-` als Position heißt geprüft und ohne Treffer.
- `absolute` zählt auch andere Elemente der Ergebnisseite.
- KI-Antworten, Snippets und lokale Ergebnisse verwenden `own` (eigene Domain), `other` (andere), `present` (Besitz unklar), `absent` (nicht vorhanden) oder `unknown` (unbekannt).

```csv
from,to,anchor,follow,first,lost,platform,status,authority_name,authority_value,authority_max
https://blog.example/artikel,https://shop.example/rosen,Rosen,1,2026-03-15,,Blog,200,Index,6.5,10
```

- `to` gehört zur Domain oder einer ihrer Subdomains. `status` ist ihr HTTP-Status.
- Daten haben die Form `JJJJ-MM-TT`. `follow` ist `1` oder `0`.
- Eine Bewertung der verlinkenden Seite braucht ihren Namen und ihren höchstmöglichen Wert.

## JSON

JSON enthält die Angaben zum Messstand selbst. Sortiere mehrere Treffer eines Keywords nach Position. Eine leere Liste heißt geprüft und ohne Treffer, eine fehlende heißt unbekannt.

```json
{
  "kind": "domainSnapshot",
  "domain": "shop.example",
  "market": {
    "engine": "google",
    "market": "DE",
    "language": "de",
    "device": "desktop",
    "location": null
  },
  "date": "2026-03-30",
  "origin": "history",
  "source": "Export",
  "sourceVersion": "1",
  "partial": true,
  "depth": 20,
  "rows": [
    {
      "phrase": "rosen",
      "organic": [
        { "position": 2, "url": "https://other.example/" },
        { "position": 9, "absolute": 11, "url": "https://shop.example/rosen" }
      ],
      "paid": []
    }
  ]
}
```

Linkdaten verwenden `"kind": "marketLinks"`, kein `depth` und statt `rows` eine Liste `links`.

```json
{
  "from": "https://blog.example/artikel",
  "to": "https://shop.example/rosen",
  "anchor": "Rosen",
  "follow": true,
  "first": "2026-03-15",
  "lost": null
}
```

Ein Messstand umfasst bis zu 2.000 Zeilen und 1.900.000 Byte, eine CSV- oder TSV-Datei bis zu 524.288 Zeichen. Teile größere Dateien auf und kennzeichne die Teile als Teilbestand. Verwende für eine Prüfung ohne Treffer eine leere Liste und `"total": 0`.
