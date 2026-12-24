# Eigene Marktdaten bereitstellen

Wer als Betreiber Ranking- und Linkdaten schon gekauft oder lizenziert hat, kann sie einer Website anbieten. Ein Mitglied speichert mit einem Klick eine Kopie. Das kostet nichts und kontaktiert niemanden. Die Möglichkeit erscheint nur bei Websites, für die du Daten freigegeben hast.

## Für Mitglieder

Wähle in der Ansicht eines gespeicherten Messstands **Domain-Daten abrufen** oder **Linkdaten abrufen**. Prüfe Quelle, Stichtag und Umfang und wähle **Messstand übernehmen**. Mit **Passende Linkdaten suchen** ergänzt du die Links derselben Domain, desselben Marktes und desselben Tages. **Vom Betreiber bereitgestellt** kennzeichnet diese Stände, damit sie von [importierten Dateien](market-import.md) getrennt bleiben.

## Den Katalog vorbereiten

Verwende nur Daten, die für diese Website dauerhaft gespeichert werden dürfen, auch für Mitglieder, die später dazukommen. Das Ende einer Freigabe verhindert neue Kopien. Gespeicherte Kopien bleiben, bis jemand sie löscht.

Lege im Ordner der Installation `market-library.json` als UTF-8 ohne BOM an, lesbar nur für dich (Modus 0600). Die IDs sind Beispiele. Gib jeder Freigabe eine eigene UUID. `expiresAt` ist das Ende in UTC-Millisekunden, `keepCopy` bestätigt das Recht zur dauerhaften Speicherung.

```json
[
  {
    "grantId": "c0d0a246-5166-46ef-a3dc-502ad98dbf81",
    "organizationId": "adfb6cb7-e54b-4ff7-ab5c-c8d457b82bd2",
    "workspaceId": "0cc954fd-1368-4507-8cb1-a218357bbb96",
    "customerId": "f83fb15f-1516-4777-a2d5-83527c2556e6",
    "keepCopy": true,
    "expiresAt": 1893456000000,
    "bodies": [
      {
        "kind": "domainSnapshot",
        "domain": "shop.example",
        "date": "2026-10-12",
        "origin": "snapshot",
        "market": {
          "market": "AT",
          "language": "de",
          "engine": "google",
          "device": "mobile",
          "location": "Wien"
        },
        "source": "Index A",
        "sourceVersion": "1",
        "depth": 20,
        "partial": true,
        "total": 42,
        "rows": [
          {
            "phrase": "Rosen",
            "organic": [{ "position": 9, "url": "https://shop.example/rosen" }]
          }
        ]
      }
    ]
  }
]
```

`bodies` verwendet die [JSON-Formate des Imports](market-import.md#json). Eine Datei umfasst bis zu 500 Messstände und 32 MiB, ein Messstand bis zu 2.000 Zeilen und 2 MiB. Zwei Stände mit gleicher Quelle, Version, Domain, gleichem Markt, gleicher Tiefe und gleichem Tag werden abgewiesen. Eine gelöschte Kopie wird nicht noch einmal angeboten.

## Einschalten

Ergänze `"marketLibrary": true` in deiner [Auswahl der Quellen](providers.md#quellen-mit-einer-privaten-datei-wählen) und wende sie erneut an. Der Befehl ersetzt immer die ganze Auswahl. Ist der Katalog deine einzige Quelle, genügt das:

```sh
printf '%s' '{"marketLibrary":true}' | node dist/cf.mjs providers --home "$HOME/crawl/instance"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

Die Installation arbeitet mit einer Kopie und öffnet keine Verbindung nach außen. Wende die Auswahl nach jeder Änderung der Datei erneut an. Zum Abschalten wendest du die Auswahl ohne den Katalog an.

## Eine lizenzierte Quelle anbinden

Statt einer Datei kannst du einen Dienst anbinden, der gespeicherte Messstände über HTTPS liefert. Er darf für eine Anfrage nichts berechnen und muss dauerhafte Kopien erlauben. Setze `gateway` neben `bodies` oder an dessen Stelle und in der Auswahl zusätzlich `"external": true`.

```json
{
  "gateway": {
    "origin": "https://archive.example",
    "bearer": "REPLACE_WITH_RANDOM_PRIVATE_TOKEN",
    "kinds": ["domainSnapshot", "marketLinks"],
    "maximumCents": 0
  }
}
```

Verwende je Website und Art eine Adresse und für jede Freigabe ein eigenes zufälliges Token. Der Dialog nennt den Host. Erst **Domain-Daten für 0 € abrufen und speichern** oder **Linkdaten für 0 € abrufen und speichern** sendet Domain, Markt und Zeitraum. Antworten, die Geld kosten, werden abgewiesen.

Der Dienst beantwortet `POST /v1/market/latest` mit dem Kopf `Authorization: Bearer <token>`.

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
  "from": "2026-01-01",
  "to": "2026-01-31",
  "maximumCents": 0
}
```

Er liefert `{"maximumCents":0,"body":…}` mit dem neuesten passenden Messstand oder `null`, höchstens 2 MiB. Anfragen tragen einen `Idempotency-Key`. Der Quelltext enthält einen kleinen Beispieldienst, `tools/market-source.ts`. Er liefert Dateien aus dem Ordner in `CF_MARKET_SOURCE_DIR`, je Domain eine wie `shop.example.json`, an alle mit dem Token in `CF_MARKET_SOURCE_TOKEN`. Er lauscht auf `127.0.0.1:8787`, setze also einen Reverse-Proxy mit HTTPS davor.
