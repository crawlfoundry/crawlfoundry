# Marktdaten importieren

[English](../market-import.md) · [Backlinks prüfen](backlinks.md) · [Domain-Übersicht](domain-uebersicht.md) · [Freigegebene Marktdaten](marktkatalog.md)

Öffne **Domain-Übersicht** oder **Backlinks** in der Website, bei der du die Ergebnisse ablegen möchtest. Suche die Domain und wähle Land, Sprache, Gerät und Standort. Stelle den Zeitraum in der Kopfzeile so ein, dass er den Messtag enthält. Öffne den Import und füge Text ein oder wähle eine UTF-8-Datei aus. Prüfe vor dem Speichern Messtag, Quelle, Website und Anzahl der Zeilen. Der Import erzeugt einen eigenen Messstand. Wer das zugehörige Modul der Website lesen darf, kann ihn einsehen. Importiere nur Daten, die du verwenden und teilen darfst.

Der Import löst weder einen Einkauf noch einen Seitenabruf aus. Bestehende Tracking-Einstellungen bleiben erhalten. Geschätzter Traffic und gemessene Klicks stehen getrennt. Externe Kosten bleiben unbekannt. Wähle für eine einzelne Messung **Einzelmessung**, für einen Wert aus einer historischen Reihe **Historischer Stand**. Kennzeichne Stichproben, gekürzte oder auf mehrere Dateien verteilte Exporte als Teilbestand. Der automatische Vergleich verwendet den jüngsten früheren vollständigen Stand im Zeitraum mit gleicher Domain, gleichem Markt, gleicher Quelle, Version, Herkunft und Prüftiefe. Ein Teilbestand belegt keinen Linkverlust.

## Treffer prüfen und Keywords übernehmen

Fehlt deine Domain in einer Liste mit zwei Treffern bei Prüftiefe 20, zeigt **Ergebnis offen**, dass sich ihre Position nicht bestimmen lässt. **Kein Treffer** setzt eine ausdrücklich leere Liste oder alle 20 geprüften Positionen voraus. Das gilt getrennt für organische und bezahlte Treffer. Im Direktvergleich zählen für Lücken und Überschneidungen nur Keywords mit bekannten Ergebnissen für beide Domains. Eine exklusive Platzierung erfordert bekannte Ergebnisse für alle ausgewählten Domains.

Öffne **Rankings** oder **Chancen** in der Domain-Übersicht. Markiere bis zu 200 Keywords und wähle **Keywords übernehmen**. Prüfe Zielwebsite, Markt, Gerät und Standort. Es werden nur die ausgewählten Begriffe vorgeschlagen. Die Positionen und Messwerte der untersuchten Domain bleiben im Import.

Mit **Vorschau** und **Auswahl speichern** legst du die Begriffe in der Keyword-Datenbank ab. Aktiviere zuvor **Position beobachten**, wenn die Begriffe unter **Rankings** erscheinen sollen. Vorhandene Beobachtungen bleiben erhalten. Der Vorgang ist kostenlos. Einen neuen Abruf oder eine regelmäßige Kampagne bestätigst du gesondert.

## Wettbewerber vergleichen

Im Überblick kannst du bis zu 20 Wettbewerber aus den organischen Treffern auswählen. **Auswahl vergleichen** öffnet die Wettbewerbsanalyse mit demselben Markt, Gerät, Standort, Zeitraum und Messstand. Der lokale Link enthält die ausgewählten öffentlichen Domainnamen. Vertrauliche Suchbegriffe bleiben außerhalb des Links.

Die Vorschläge zählen belegte Lücken, wenn ein Wettbewerber rankt und deine Domain im geprüften Bereich fehlt. Öffne unter **Anteile** einen Prozentwert oder eine Zahl bei **Gemeinsam** oder **Lücken**. Dort kannst du nach Suchabsicht filtern und die Trefferseiten aufrufen. **Vergleichen mit** legt die Bezugsdomain für gemeinsame Keywords und Lücken fest. **Exklusiv in der Gruppe** setzt voraus, dass alle anderen gewählten Domains nachweislich fehlen. Bei unvollständigen Listen bleibt ihr Ergebnis offen. Die Anteile beschreiben die Treffer in der Stichprobe. Daraus lässt sich kein Marktanteil ableiten.

Im **Streudiagramm** steht jeder Punkt für eine oder mehrere Domains mit denselben Werten. Die waagerechte Achse zeigt die Anzahl der Keywords mit einem Treffer der jeweiligen Domain. Die senkrechte Achse zeigt, bei wie vielen dieser Keywords auch die Bezugsdomain erscheint. Die Tabelle nennt die auswertbaren Keywords je Domain und für das Paar. Die Überschneidung bezieht sich nur auf Keywords mit bekannten Ergebnissen für beide und mindestens einem Treffer. Die Werte beschreiben die aktuelle Auswahl, bei gespeicherten Suchergebnissen die angezeigte Seite.

Öffne **Zeitmatrix**, um frühere und aktuelle Platzierungen nebeneinander zu prüfen. Ein Strich steht für einen geprüften Bereich ohne Treffer, ein Fragezeichen für ein offenes Ergebnis. **Nur Seitenwechsel** zeigt Keywords, bei denen zwei vergleichbare Messungen unterschiedliche beste URLs derselben Domain belegen. Öffne **Seitenwechsel** für beide URLs. Ein Wechsel der Zielseite allein ist kein Beleg für einen Positionsverlust.

## CSV oder TSV

Die Vorlage enthält alle Spalten. Verwende eine Kopfzeile, Komma, Semikolon oder Tabulator als Trennzeichen und einen Dezimalpunkt. Setze Felder mit dem Trennzeichen in doppelte Anführungszeichen. Unbekannte Werte bleiben leer. Verwende nur öffentliche URLs ohne Zugangsdaten, Suchparameter oder Fragmente.

```csv
keyword,position,url,absolute,volume,paid_position,paid_url,ai
rosen,9,https://shop.example/rosen,11,220,1,https://other.example/,own
tulpen,-,,,0,,,unknown
```

Erfasse jedes Keyword in einer eigenen Zeile. Trage Position und URL ein oder `-`, wenn bis zur Prüftiefe kein Ergebnis vorlag. Gib organische und bezahlte Treffer getrennt an. Die absolute Position zählt auch andere Elemente der Suchergebnisseite. Für KI-Übersichten, Snippets und lokale Ergebnisse sind `own` (eigene Domain), `other` (andere Domain), `present` (Zuordnung offen), `absent` (nicht vorhanden) und `unknown` (unbekannt) zulässig.

```csv
from,to,anchor,follow,first,lost,platform,status,authority_name,authority_value,authority_max
https://blog.example/artikel,https://shop.example/rosen,Rosen,1,2026-03-15,,Blog,200,Index,6.5,10
```

Das Linkziel muss zur ausgewählten Domain oder einer ihrer Subdomains gehören. Verwende das Datumsformat JJJJ-MM-TT, für Follow `1` und für Nofollow `0`. Der HTTP-Status bezieht sich auf das Linkziel. Gib die Bewertung der verweisenden Seite zusammen mit dem Namen der Kennzahl und ihrem Höchstwert an.

## JSON

JSON enthält die Angaben zum Messstand. Ersetze das Beispieldatum durch den tatsächlichen Messtag. Sortiere mehrere Treffer je Gruppe nach aufsteigender Position. Eine leere Liste steht für eine geprüfte Gruppe ohne Treffer. Eine ausgelassene Gruppe bleibt unbekannt.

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

Die genauen Formate findest du unter [Domain-Daten](../../packages/contracts/src/market-snapshots.ts) und [Linkdaten](../../packages/contracts/src/documents.ts). Die Grenze liegt bei 2.000 Datensätzen pro Datei. Für CSV und TSV gelten 524.288 UTF-16-Codeeinheiten. Die Eingabe und die gesamte Speicheranfrage dürfen jeweils höchstens 1.900.000 UTF-8-Bytes umfassen. Für einen überprüften leeren Bestand verwende JSON mit `total: 0` und einer leeren Liste unter `rows` oder `links`.
